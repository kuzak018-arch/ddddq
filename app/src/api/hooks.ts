import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { api, backendImage } from './client';
import type {
  BanSuggestion,
  BuildsResponse,
  DraftRequest,
  EvaluateResponse,
  GamePlan,
  Health,
  Hero,
  HeroPage,
  LaneOffLane,
  LaneOpponentsResponse,
  LaneResponse,
  MeSummary,
  MetaSource,
  Profile,
  Settings,
  SuggestResponse,
  TierList,
  TopVs,
  VsItem,
} from './types';

// Stable selector: all portraits share a cached index even while the draft changes focus.
function indexHeroes(d: { positions_source: string; heroes: Hero[] }) {
  return { ...d, byId: new Map(d.heroes.map((h) => [h.id, h])) };
}

export function useHeroes() {
  return useQuery({
    queryKey: ['heroes'],
    queryFn: () => api<{ positions_source: string; heroes: Hero[] }>('/heroes'),
    staleTime: Infinity,
    select: indexHeroes,
  });
}

export function useHealth() {
  return useQuery({ queryKey: ['health'], queryFn: () => api<Health>('/health'), refetchInterval: 30_000 });
}

export function useSettings() {
  return useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings'), staleTime: Infinity });
}

// Saves run one after another and only the last one's answer is applied: a slider sends one save
// per step, and answers arriving out of order must not put an older value back.
let saveChain: Promise<unknown> = Promise.resolve();
let saveSeq = 0;
const SETTINGS_SIGNAL = 'drafter-settings-saved';

export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: Settings) => {
      const seq = ++saveSeq;
      const run = saveChain.then(() => api<Settings>('/settings', { method: 'PUT', body: s }));
      saveChain = run.catch(() => undefined);
      return run.then((saved) => ({ saved, seq }));
    },
    onSuccess: ({ saved, seq }) => {
      if (seq !== saveSeq) return;
      qc.setQueryData(['settings'], saved);
      qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'settings' && q.queryKey[0] !== 'heroes' });
      try {
        localStorage.setItem(SETTINGS_SIGNAL, String(Date.now()));   // the other window (overlay) reloads them
      } catch {
        /* no storage: the other window picks them up on its next start */
      }
    },
  });
}

/** Settings saved in the other window (the main window's Settings → the overlay): reload them and
 * everything computed with them. Both windows share localStorage, whose `storage` event fires only
 * in the window that didn't write. */
export function useSettingsFromOtherWindow() {
  const qc = useQueryClient();
  useEffect(() => {
    const on = (e: StorageEvent) => {
      if (e.key !== SETTINGS_SIGNAL) return;
      qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'heroes' });
    };
    window.addEventListener('storage', on);
    return () => window.removeEventListener('storage', on);
  }, [qc]);
}

const draftKey = (d: DraftRequest) => [d.allies, d.enemies, d.bans, d.pos, d.side, d.use_comfort, d.comfort_weight];

export function useEvaluate(d: DraftRequest) {
  return useQuery({
    queryKey: ['evaluate', ...draftKey(d)],
    queryFn: () => api<EvaluateResponse>('/draft/evaluate', { body: d }),
    placeholderData: keepPreviousData,
  });
}

export function useSuggest(d: DraftRequest) {
  return useQuery({
    queryKey: ['suggest', ...draftKey(d)],
    queryFn: () => api<SuggestResponse>('/draft/suggest', { body: d }),
    placeholderData: keepPreviousData,
  });
}

export function useBans(d: DraftRequest) {
  return useQuery({
    queryKey: ['bans', ...draftKey(d)],
    queryFn: () => api<{ pos: number; bans: BanSuggestion[] }>('/draft/bans', { body: d }),
    placeholderData: keepPreviousData,
  });
}

export function useTierList(pos: number | null, tiers: number[] | null, days: number | null, source: MetaSource = 'opendota') {
  const qs = new URLSearchParams();
  if (pos) qs.set('pos', String(pos));
  if (tiers?.length) qs.set('tiers', tiers.join(','));
  if (days) qs.set('days', String(days));
  if (source !== 'opendota') qs.set('source', source);
  return useQuery({
    queryKey: ['tierlist', source, pos, tiers, days],
    queryFn: () => api<TierList>(`/meta/tierlist?${qs}`),
    placeholderData: keepPreviousData,
  });
}

export function useRefreshTierList() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ source, pos, tiers, days }: { source: MetaSource; pos: number | null; tiers: number[] | null; days: number | null }) => {
      const qs = new URLSearchParams({ source, force: 'true' });
      if (pos) qs.set('pos', String(pos));
      if (tiers?.length) qs.set('tiers', tiers.join(','));
      if (days) qs.set('days', String(days));
      return api<TierList>(`/meta/tierlist?${qs}`);
    },
    onSuccess: (data, vars) => {
      qc.setQueryData(['tierlist', vars.source, vars.pos, vars.tiers, vars.days], data);
    },
  });
}

export function useHeroPage(id: number | null) {
  return useQuery({ queryKey: ['hero', id], queryFn: () => api<HeroPage>(`/heroes/${id}`), enabled: !!id });
}

/** Builds for a hero; polls while matches are loading. fallback: a position the hero is barely
 * played on is replaced by its main one (response.requested_pos tells). */
export function useBuild(hero: number | null, pos: number, enemies: number[], fallback = false, mode: 'all' | 'specialists' = 'all') {
  return useQuery({
    queryKey: ['build', hero, pos, enemies, fallback, mode],
    enabled: !!hero,
    retry: false,
    refetchInterval: (q) => (q.state.data?.build.status === 'loading' ? 1500 : false),
    queryFn: async () => {
      if (enemies.length)
        return api<{ build: BuildsResponse; vs: VsItem[] }>(`/builds/${hero}/vs`, { body: { enemies, pos, fallback, mode } });
      return { build: await api<BuildsResponse>(`/builds/${hero}?pos=${pos}&fallback=${fallback}&mode=${mode}`), vs: [] as VsItem[] };
    },
  });
}

export function useRetryBuild() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ hero, pos, mode }: { hero: number; pos: number; mode: 'all' | 'specialists' }) =>
      api<BuildsResponse>(`/builds/${hero}?pos=${pos}&mode=${mode}&force=true`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['build'] });
    },
  });
}

/** Top players' build against this enemy draft, from the cached «Игры топов» matches of the hero
 * (loads them in the background; polls while it does). Needs 3+ known enemies. */
/** When top players finish each item on the hero (won games of this patch, a good game's pace). */
export function useTopTimings(hero: number | null, pos: number | null) {
  return useQuery({
    queryKey: ['top-timings', hero, pos],
    enabled: !!hero,
    staleTime: 10 * 60_000,
    retry: false,
    queryFn: () =>
      api<{ games: number; wins_only: boolean; loading: boolean; items: Record<string, { minute: number; n: number }> }>(
        `/top-games/${hero}/timings${pos ? `?pos=${pos}` : ''}`,
      ),
  });
}

export function useTopVs(hero: number | null, pos: number, enemies: number[]) {
  return useQuery({
    queryKey: ['top-vs', hero, pos, enemies],
    // the whole draft from 3 enemies; before that, the lane's heroes alone
    enabled: !!hero && enemies.length >= 1,
    retry: false,
    refetchInterval: (q) => (q.state.data?.loading || q.state.data?.lane?.loading ? 4000 : false),
    queryFn: () => api<TopVs>('/top-games/vs', { body: { hero, enemies, pos } }),
  });
}

/** The overlay's «План»: timing windows, how to play and finish, who to kill (backend gameplan.py).
 * In a match the backend adds GSI's minute; the plan is asked again every minute then. */
export function usePlan(allies: number[], enemies: number[], me: number | null, inGame: boolean) {
  return useQuery({
    queryKey: ['plan', allies, enemies, me, inGame],
    enabled: allies.length > 0 || enemies.length > 0,
    retry: false,
    refetchInterval: inGame ? 60_000 : false,
    queryFn: () => api<GamePlan>('/game/plan', { body: { allies, enemies, me } }),
  });
}

export function useProfile() {
  return useQuery({ queryKey: ['me'], queryFn: () => api<Profile>('/me'), retry: false });
}

export function useMeSummary() {
  return useQuery({ queryKey: ['me', 'summary'], queryFn: () => api<MeSummary>('/me/summary'), retry: false });
}

/** The Steam avatar, served by the backend (the window's CSP blocks the Steam CDN). */
export function useAvatar(path: string | null | undefined, version?: number) {
  const q = useQuery({
    queryKey: ['avatar', path, version],
    queryFn: () => backendImage(path!),
    enabled: !!path,
    staleTime: Infinity,
    retry: false,
  });
  return q.data ?? null;
}

/** Lane matchup; the minute-by-minute part loads in the background, so poll while it does. */
export function useLane(hero: number | null, pos: number, enemy: number | null, enemyPos?: number | null, fallback = true) {
  return useQuery({
    queryKey: ['lane', hero, pos, enemy, enemyPos, fallback],
    enabled: !!hero && !!enemy && hero !== enemy,
    retry: false,
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.status === 'loading' ? 3000 : false),
    queryFn: () =>
      api<LaneResponse | LaneOffLane>(`/lane?hero=${hero}&pos=${pos}&enemy=${enemy}${enemyPos ? `&enemy_pos=${enemyPos}` : ''}&fallback=${fallback}`),
  });
}

export function useLaneOpponents(pos: number, enemies: number[], hero: number | null) {
  return useQuery({
    queryKey: ['lane-opponents', pos, enemies, hero],
    enabled: enemies.length > 0,
    staleTime: Infinity,
    queryFn: () => api<LaneOpponentsResponse>('/lane/opponents', { body: { pos, enemies, hero } }),
  });
}
