/**
 * «Профиль → Найти игрока»: any player by Friend ID, Steam ID64 or a profile link (Steam, Dotabuff,
 * Stratz, OpenDota). Rich visual dossier: header card with W/L bar, recent form & streak strip,
 * KPI tiles (KDA, GPM/XPM, damage, IMP), role distribution bars, KDA/IMP performance chart,
 * signature hero cards, and detailed filterable recent matches with item builds.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ChartLine,
  Clock,
  ExternalLink as LinkIcon,
  Flame,
  LayoutGrid,
  Percent,
  RefreshCw,
  Search,
  Swords,
  Trophy,
} from './glyphs';
import { useEffect, useMemo, useState } from 'react';

import { api } from '../api/client';
import { useHeroes } from '../api/hooks';
import { rankName } from '../lib/ranks';
import { useNav } from '../state/nav';
import { useUi } from '../state/ui';
import { PlusBadge, RankMedal, RoleIcon } from './DotaIcons';
import { ExternalLink } from './ExternalLink';
import { Ti } from './Icons';
import { Empty, ErrorBox, fmtPct, HeroIcon, ItemIcon, plural, Segmented } from './ui';

interface PlayerMatch {
  id: number;
  hero: number | null;
  win: boolean;
  k: number | null;
  d: number | null;
  a: number | null;
  duration: number | null;
  start: number | null;
  gpm: number | null;
  xpm: number | null;
  lh: number | null;
  dmg?: number | null;
  tdmg?: number | null;
  nw?: number | null;
  imp?: number | null;
  radiant?: boolean | null;
  items?: string[];
  neutral?: string | null;
  pos: number | null;
  ranked: boolean;
}

interface PlayerSummary {
  games: number;
  wins: number;
  wr: number;
  streak: { kind: 'win' | 'loss'; count: number };
  avg_k: number | null;
  avg_d: number | null;
  avg_a: number | null;
  avg_kda: number | null;
  avg_gpm: number | null;
  avg_xpm: number | null;
  avg_lh: number | null;
  avg_dmg: number | null;
  avg_imp: number | null;
  avg_minutes: number | null;
  positions: { pos: number; games: number; wins: number; wr: number; share: number }[];
  side: {
    radiant: { games: number; wins: number; wr: number | null };
    dire: { games: number; wins: number; wr: number | null };
  } | null;
  ranked_games: number;
  ranked_wr: number | null;
}

interface Player {
  account_id: number;
  name: string | null;
  avatar: string | null;
  rank_tier: number | null;
  leaderboard: number | null;
  plus: boolean;
  country?: string | null;
  smurf: number | null;
  wins: number | null;
  losses: number | null;
  games: number;
  winrate: number | null;
  first?: number | null;
  last?: number | null;
  summary?: PlayerSummary | null;
  heroes: { hero: number; games: number; wins: number; last?: number | null }[];
  matches: PlayerMatch[];
  sources: { opendota: boolean; stratz: boolean };
  closed: boolean;
  closed_note?: string;
  found: boolean;
  links: Record<'dotabuff' | 'stratz' | 'opendota' | 'steam', string>;
  errors: string[];
}

type MatchFilter = 'all' | 'win' | 'loss' | 'ranked';

const RECENT_KEY = 'player-search-recent';
const POS = ['', 'Керри', 'Мид', 'Оффлейн', 'Четвёрка', 'Пятёрка'];
const fmtDur = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '');
const fmtDate = (t: number | null) =>
  t ? new Date(t * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
const fmtK = (n: number | null | undefined) => (n == null ? '—' : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

export function loadRecent(): { q: string; name: string | null }[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
  } catch {
    return [];
  }
}

export function PlayerSearch() {
  const qc = useQueryClient();
  const heroes = useHeroes().data;
  const openHero = useUi((s) => s.openHero);
  const [text, setText] = useState('');
  const [q, setQ] = useState<string | null>(null);
  const [recent, setRecent] = useState(loadRecent);
  const [matchFilter, setMatchFilter] = useState<MatchFilter>('all');
  const [refreshing, setRefreshing] = useState(false);

  const res = useQuery({
    queryKey: ['player', q],
    queryFn: () => api<Player>(`/players/lookup?q=${encodeURIComponent(q!)}`),
    enabled: !!q,
    retry: false,
    staleTime: 10 * 60_000,
  });
  const p = res.data;

  useEffect(() => {
    if (!p) return;
    setMatchFilter('all');
    setRecent((list) => {
      const next = [{ q: String(p.account_id), name: p.name }, ...list.filter((r) => r.q !== String(p.account_id))].slice(0, 8);
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        // private mode
      }
      return next;
    });
  }, [p]);

  const go = (value: string) => {
    const v = value.trim();
    if (!v) return;
    setText(v);
    setQ(v);
  };

  // a player asked from Ctrl+K or clickable teammate in Stats
  const asked = useNav((s) => s.playerQuery);
  useEffect(() => {
    if (!asked) return;
    go(asked);
    useNav.getState().set({ playerQuery: null });
  }, [asked]);

  const name = (id: number | null) => (id ? heroes?.byId.get(id)?.name ?? `#${id}` : '?');
  const maxHeroGames = useMemo(() => Math.max(1, ...(p?.heroes ?? []).map((h) => h.games)), [p]);
  const shownMatches = useMemo(() => {
    const ms = p?.matches ?? [];
    if (matchFilter === 'win') return ms.filter((m) => m.win);
    if (matchFilter === 'loss') return ms.filter((m) => !m.win);
    if (matchFilter === 'ranked') return ms.filter((m) => m.ranked);
    return ms;
  }, [p, matchFilter]);

  const s = p?.summary;

  return (
    <div className="psearch">
      <form
        className="psearch__bar"
        onSubmit={(e) => {
          e.preventDefault();
          go(text);
        }}
      >
        <input
          className="input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Friend ID или ссылка на профиль Steam, Dotabuff, Stratz, OpenDota"
          spellCheck={false}
        />
        <button className="btn btn--accent" type="submit" disabled={!text.trim() || res.isFetching}>
          <Ti icon={Search} />
          {res.isFetching ? 'Ищу…' : 'Найти'}
        </button>
      </form>
      {!q && (
        <p className="hint">
          Friend ID — число в профиле Доты («Друзья → Добавить» или под ником). Подойдёт и ссылка на профиль Steam
          (steamcommunity.com/id/… или /profiles/…), Dotabuff, Stratz или OpenDota. Данные — с OpenDota и Stratz; у Dotabuff нет
          открытого API, поэтому он — ссылкой. Ищутся только те, кого ты ввёл сам.
        </p>
      )}
      {!!recent.length && (
        <div className="psearch__recent">
          <span className="muted small">Недавно:</span>
          {recent.map((r) => (
            <button key={r.q} className="chip-btn" onClick={() => go(r.q)} title={r.q}>
              {r.name ?? r.q}
            </button>
          ))}
        </div>
      )}
      {res.error && <ErrorBox error={res.error} />}

      {p && (
        <div className="psearch__result">
          {/* Header card */}
          <div className="psearch__head glass glass--inset">
            {p.avatar ? <img className="psearch__avatar" src={p.avatar} alt="" /> : <div className="psearch__avatar" />}
            <RankMedal tier={p.rank_tier} leaderboard={p.leaderboard} size={64} />
            <div className="psearch__who">
              <h3>
                {p.name ?? `Игрок ${p.account_id}`}
                {p.plus && <PlusBadge size={20} />}
                {!!p.smurf && p.smurf > 0 && (
                  <span className="pill warn" title="Флаг Stratz: возможный смурф / бустер">
                    смурф?
                  </span>
                )}
              </h3>
              <p className="muted small">
                {rankName(p.rank_tier)}
                {p.leaderboard ? ` · #${p.leaderboard} в таблице лидеров` : ''}
                {p.country ? ` · ${p.country}` : ''} · ID {p.account_id}
              </p>
              {p.games > 0 && (
                <div className="psearch__overall">
                  <div className="psearch__overall-text">
                    <b className={(p.winrate ?? 0) >= 0.5 ? 'c-good' : 'c-bad'}>{fmtPct(p.winrate)}</b> побед ·{' '}
                    <span className="muted">
                      {p.wins?.toLocaleString('ru')} – {p.losses?.toLocaleString('ru')} ({p.games.toLocaleString('ru')} игр)
                    </span>
                  </div>
                  <div className="mys__wrbar" aria-hidden>
                    <i style={{ width: `${Math.min(100, Math.max(0, (p.winrate ?? 0.5) * 100))}%` }} />
                  </div>
                </div>
              )}
            </div>
            <div className="psearch__links">
              <ExternalLink className="btn btn--sm" href={p.links.dotabuff}>
                <Ti icon={LinkIcon} />
                Dotabuff
              </ExternalLink>
              <ExternalLink className="btn btn--sm" href={p.links.stratz}>
                <Ti icon={LinkIcon} />
                Stratz
              </ExternalLink>
              <ExternalLink className="btn btn--sm" href={p.links.opendota}>
                <Ti icon={LinkIcon} />
                OpenDota
              </ExternalLink>
              <ExternalLink className="btn btn--sm" href={p.links.steam}>
                <Ti icon={LinkIcon} />
                Steam
              </ExternalLink>
              <button
                className="btn btn--sm btn--ghost"
                disabled={refreshing}
                onClick={() => {
                  setRefreshing(true);
                  api<Player>(`/players/lookup?q=${p.account_id}&refresh=true`)
                    .then((d) => qc.setQueryData(['player', q], d))
                    .finally(() => setRefreshing(false));
                }}
              >
                <Ti icon={RefreshCw} />
                {refreshing ? 'Обновляю…' : 'Обновить'}
              </button>
            </div>
          </div>

          {!p.found && !p.closed_note && <p className="warn small">Такого игрока ни OpenDota, ни Stratz не знают.</p>}
          {p.closed_note && <p className="warn small">{p.closed_note}</p>}
          {p.errors.map((e) => (
            <p key={e} className="muted small">
              {e}
            </p>
          ))}

          {/* Visual KPI dashboard from recent matches */}
          {s && (
            <>
              <div className="psearch__kpis">
                <div className="mys__stat glass glass--inset">
                  <span className="mys__label">
                    <Ti icon={Trophy} />
                    Форма ({s.games} игр)
                  </span>
                  <div className="mys__stat-val">
                    <b className={s.wr >= 0.5 ? 'c-good' : 'c-bad'}>{fmtPct(s.wr, 0)}</b>
                    <span className={`pill ${s.streak.kind === 'win' ? 'is-good' : 'is-bad'}`}>
                      <Ti icon={Flame} />
                      {s.streak.count} {s.streak.kind === 'win' ? plural(s.streak.count, 'победа', 'победы', 'побед') : plural(s.streak.count, 'луз', 'луза', 'лузов')}
                    </span>
                  </div>
                  <div className="mys__wrbar" aria-hidden>
                    <i style={{ width: `${Math.min(100, Math.max(0, s.wr * 100))}%` }} />
                  </div>
                  <span className="muted small">
                    {s.wins} – {s.games - s.wins}
                    {s.ranked_games > 0 ? ` · рейтинг ${fmtPct(s.ranked_wr, 0)}` : ''}
                  </span>
                </div>

                {s.avg_kda != null && (
                  <div className="mys__stat glass glass--inset">
                    <span className="mys__label">
                      <Ti icon={Swords} />
                      Средний KDA
                    </span>
                    <b>{s.avg_kda.toFixed(2)}</b>
                    <span className="muted small">
                      {s.avg_k} / {s.avg_d} / {s.avg_a}
                    </span>
                  </div>
                )}

                {s.avg_gpm != null && (
                  <div className="mys__stat glass glass--inset">
                    <span className="mys__label">
                      <Ti icon={Activity} />
                      Фарм (GPM / XPM)
                    </span>
                    <b>
                      {Math.round(s.avg_gpm)} <span className="muted">/</span> {Math.round(s.avg_xpm ?? 0)}
                    </b>
                    <span className="muted small">
                      {s.avg_lh != null ? `~${Math.round(s.avg_lh)} крипов за игру` : 'в среднем за матч'}
                    </span>
                  </div>
                )}

                <div className="mys__stat glass glass--inset">
                  <span className="mys__label">
                    <Ti icon={ChartLine} />
                    {s.avg_imp != null ? 'Урон · IMP Stratz' : 'Урон · Длина'}
                  </span>
                  <b>
                    {s.avg_dmg != null ? fmtK(s.avg_dmg) : `${s.avg_minutes ?? '—'} мин`}
                    {s.avg_imp != null && (
                      <small className={s.avg_imp >= 0 ? 'c-good' : 'c-bad'}>
                        {' '}
                        {s.avg_imp >= 0 ? '+' : ''}
                        {s.avg_imp} IMP
                      </small>
                    )}
                  </b>
                  <span className="muted small">
                    {s.avg_minutes != null ? `ср. игра ${s.avg_minutes} мин` : ''}
                    {s.side && (s.side.radiant.games > 0 || s.side.dire.games > 0)
                      ? ` · Свет ${fmtPct(s.side.radiant.wr, 0)} / Тьма ${fmtPct(s.side.dire.wr, 0)}`
                      : ''}
                  </span>
                </div>
              </div>

              {/* Form strip (oldest -> newest) */}
              <div className="psearch__card glass glass--inset">
                <div className="mys__card-head">
                  <h3 className="section-title">
                    <Ti icon={Activity} />
                    Лента последних {p.matches.length} матчей
                  </h3>
                  <span className="muted small">слева направо — от старых к новым</span>
                </div>
                <div className="form-strip">
                  {[...p.matches].reverse().map((m) => (
                    <button
                      key={m.id}
                      className={`form-strip__g ${m.win ? 'is-win' : 'is-loss'}`}
                      title={`${name(m.hero)} — ${m.win ? 'победа' : 'поражение'}, ${m.k}/${m.d}/${m.a}${m.imp != null ? `, IMP ${m.imp > 0 ? '+' : ''}${m.imp}` : ''}, ${fmtDur(m.duration)}`}
                      onClick={() => m.hero && openHero(m.hero)}
                    >
                      <HeroIcon id={m.hero} size="sm" />
                    </button>
                  ))}
                </div>
              </div>

              {/* Visual 2-col row: Roles + Performance chart */}
              <div className="psearch__viz">
                {s.positions.length > 0 && (
                  <section className="psearch__card glass glass--inset">
                    <h3 className="section-title">
                      <Ti icon={Percent} />
                      Позиции (последние {s.games})
                    </h3>
                    <div className="pos-wr">
                      {s.positions.map((r) => (
                        <div key={r.pos} className="pos-wr__row">
                          <span className="pos-wr__name">
                            <RoleIcon pos={r.pos} size={16} />
                            {POS[r.pos]}
                          </span>
                          <div className="pos-wr__bar">
                            <i style={{ width: `${Math.max(8, r.share * 100)}%` }} />
                          </div>
                          <span className="muted">{r.games}</span>
                          <b className={r.wr >= 0.5 ? 'c-good' : 'c-bad'}>{fmtPct(r.wr, 0)}</b>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {p.matches.length >= 3 && (
                  <section className="psearch__card glass glass--inset">
                    <h3 className="section-title">
                      <Ti icon={ChartLine} />
                      {s.avg_imp != null ? 'Динамика IMP (Stratz)' : 'Динамика KDA'}
                    </h3>
                    <PlayerPerfChart matches={[...p.matches].reverse()} useImp={s.avg_imp != null} name={name} />
                  </section>
                )}
              </div>
            </>
          )}

          {/* Top heroes grid */}
          {!!p.heroes.length && (
            <section className="psearch__card glass glass--inset">
              <h3 className="section-title">
                <Ti icon={LayoutGrid} />
                Главные герои · {p.heroes.length}
              </h3>
              <div className="psearch__heroes-grid">
                {p.heroes.map((h) => {
                  const wr = h.games ? h.wins / h.games : 0;
                  return (
                    <button key={h.hero} className="psearch__hcard" onClick={() => openHero(h.hero)} title={name(h.hero)}>
                      <HeroIcon id={h.hero} size="sm" />
                      <div className="psearch__hcard-info">
                        <b>{name(h.hero)}</b>
                        <div className="psearch__hcard-bar">
                          <i style={{ width: `${(h.games / maxHeroGames) * 100}%` }} />
                        </div>
                        <small className="muted">
                          {h.games} игр · <b className={wr >= 0.5 ? 'c-good' : 'c-bad'}>{fmtPct(wr, 0)}</b>
                        </small>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Detailed recent matches */}
          {!!p.matches.length && (
            <section className="psearch__card glass glass--inset">
              <div className="mys__card-head">
                <h3 className="section-title">
                  <Ti icon={Clock} />
                  Последние матчи · {shownMatches.length}
                </h3>
                <Segmented
                  small
                  value={matchFilter}
                  onChange={setMatchFilter}
                  options={[
                    { value: 'all', label: 'Все' },
                    { value: 'win', label: 'Победы' },
                    { value: 'loss', label: 'Поражения' },
                    { value: 'ranked', label: 'Рейтинг' },
                  ]}
                />
              </div>
              <ul className="mh__list">
                {shownMatches.map((m) => (
                  <li key={m.id} className={`mh__row psearch__mrow ${m.win ? 'is-win' : 'is-loss'}`}>
                    <span className="mh__hero" onClick={() => m.hero && openHero(m.hero)} style={{ cursor: m.hero ? 'pointer' : undefined }}>
                      {m.hero ? <HeroIcon id={m.hero} size="sm" /> : null}
                    </span>
                    <div className="mh__main">
                      <div className="mh__line">
                        <b>{name(m.hero)}</b>
                        {m.pos && (
                          <span className="muted mh__pos">
                            <RoleIcon pos={m.pos} size={14} />
                            {POS[m.pos]}
                          </span>
                        )}
                        <span className={`pill ${m.win ? 'is-good' : 'is-bad'}`}>{m.win ? 'Победа' : 'Поражение'}</span>
                        {m.imp != null && (
                          <span className={`pill ${m.imp >= 5 ? 'is-good' : m.imp <= -5 ? 'is-bad' : ''}`} title="Stratz IMP — вклад в матч">
                            IMP {m.imp > 0 ? `+${m.imp}` : m.imp}
                          </span>
                        )}
                        <b className="psearch__kda">
                          {m.k}/{m.d}/{m.a}
                        </b>
                        {m.gpm != null && (
                          <span className="muted small">
                            {m.gpm}/{m.xpm} GPM/XPM
                          </span>
                        )}
                        {m.dmg != null && <span className="muted small">{fmtK(m.dmg)} ур.</span>}
                        <span className="muted small">{fmtDur(m.duration)}</span>
                        {!m.ranked && <span className="pill">не рейтинг</span>}
                        <span className="muted mh__date">{fmtDate(m.start)}</span>
                        <ExternalLink className="small" href={`https://stratz.com/matches/${m.id}`}>
                          Stratz ↗
                        </ExternalLink>
                      </div>
                      {!!m.items?.length && (
                        <div className="psearch__mitems">
                          {m.items.map((k, idx) => (
                            <ItemIcon key={`${k}-${idx}`} k={k} size={22} />
                          ))}
                          {m.neutral && (
                            <span className="psearch__mneutral" title="Нейтральный предмет">
                              <ItemIcon k={m.neutral} size={22} />
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {p.found && !p.closed && !p.matches.length && !p.heroes.length && <Empty>Матчей нет.</Empty>}
        </div>
      )}
    </div>
  );
}

function PlayerPerfChart({
  matches,
  useImp,
  name,
}: {
  matches: PlayerMatch[];
  useImp: boolean;
  name: (id: number | null) => string;
}) {
  const W = 420;
  const H = 104;
  const vals = matches.map((m) =>
    useImp ? (m.imp ?? 0) : Math.min(12, ((m.k ?? 0) + (m.a ?? 0)) / Math.max(1, m.d ?? 0)),
  );
  const lo = useImp ? Math.min(-15, ...vals) : 0;
  const hi = useImp ? Math.max(15, ...vals) : Math.max(5, ...vals);
  const span = Math.max(1, hi - lo);
  const x = (i: number) => (matches.length < 2 ? W / 2 : 10 + (i / (matches.length - 1)) * (W - 20));
  const y = (v: number) => H - 12 - ((v - lo) / span) * (H - 22);
  const mid = useImp ? y(0) : y(3);
  const pts = vals.map((v, i) => `${x(i)},${y(v)}`).join(' ');
  const area = `${x(0)},${H - 12} ${pts} ${x(vals.length - 1)},${H - 12}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mys__rating psearch__chart" preserveAspectRatio="none" role="img" aria-label="График формы игрока">
      <defs>
        <linearGradient id="ps-perf-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent, #7aa8ff)" stopOpacity="0.32" />
          <stop offset="100%" stopColor="var(--accent, #7aa8ff)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <line x1="0" x2={W} y1={mid} y2={mid} className="mys__rating-mid" />
      <polygon points={area} fill="url(#ps-perf-grad)" />
      <polyline points={pts} className="mys__rating-line" />
      {matches.map((m, i) => (
        <circle
          key={m.id}
          cx={x(i)}
          cy={y(vals[i]!)}
          r={3.8}
          className={`mys__rating-dot ${m.win ? 'is-win' : 'is-loss'}`}
        >
          <title>
            {`${name(m.hero)} · ${m.win ? 'победа' : 'поражение'} · ${m.k}/${m.d}/${m.a}${useImp ? ` · IMP ${vals[i]! > 0 ? '+' : ''}${vals[i]}` : ` · KDA ${vals[i]!.toFixed(2)}`}`}
          </title>
        </circle>
      ))}
    </svg>
  );
}
