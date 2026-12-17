/** In-match pieces of the overlay: the skill to take now, the neutral tier, Roshan and the
 * Tormentor (with kill buttons), the night note, the draft's win chance strip and «Враги». */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

import { api } from '../api/client';
import { useEvaluate, useHeroes, usePlan } from '../api/hooks';
import type { AbilityInfo, DraftRequest } from '../api/types';
import { AbilityIcon, TalentIcon } from '../components/Ability';
import { useNeutrals } from '../components/NeutralItems';
import { NeutralTip } from '../components/NeutralItems';
import { Tip } from '../components/Tip';
import { Check } from '../components/glyphs';
import { fmtPct, HeroIcon, ItemIcon } from '../components/ui';
import { fmtMmss } from '../lib/alerts';
import { enemyCounters, enemyTags, matchCounterItems, ultimateBadge } from '../lib/counterItems';
import { useUi } from '../state/ui';
import { togglePinnedItem } from './live';
import { ScanEnemies } from './ScanEnemies';

export const mmss = fmtMmss;

export interface SkillNext {
  key: string;
  at: number;
  points: number;
  now: boolean;
}
export interface NeutralTierNow {
  tier: number | null;
  ago: number | null;
  next: number | null;
  in: number | null;
}
export interface Objectives {
  roshan: { source: 'dota' | 'mark' | 'none'; state: 'alive' | 'maybe' | 'dead'; in?: number | null; aegis?: number | null; pit: 'top' | 'bottom' | null };
  tormentor: { source: 'mark' | 'none'; state: 'alive' | 'dead'; in: number | null; side: 'radiant' | 'dire' };
  night: boolean;
}

/** «Качай: Blink» when a point is free, else the next one by the build. */
export function SkillNow({ s, order, ab }: { s: SkillNext; order: { level: number; key: string; name: string }[]; ab: Record<string, AbilityInfo> }) {
  const lvl = order[s.at - 1]?.level ?? s.at;
  const info = ab[s.key];
  const name = s.key === 'talent' ? 'талант' : (info?.name ?? order[s.at - 1]?.name ?? s.key);
  return (
    <div className={`ov__skillnow ${s.now ? 'is-now' : ''}`}>
      {s.key === 'talent' ? <TalentIcon size={28} /> : <AbilityIcon info={info} name={name} size={28} />}
      <span>
        {s.now ? (
          <>
            <b>Качай: {name}</b>
            {s.points > 1 && <span className="muted small"> · свободных очков {s.points}</span>}
          </>
        ) : (
          <span className="small">
            Следующий скилл на {lvl} ур.: <b>{name}</b>
          </span>
        )}
      </span>
    </div>
  );
}

/** «Качай: …» that slides in when a point is free and, once the skill is taken, says so for a
 * moment and slides away (it used to pop in and vanish at once). */
export function SkillAnnounce({ s, order, ab }: { s: SkillNext | null | undefined; order: { level: number; key: string; name: string }[]; ab: Record<string, AbilityInfo> }) {
  const now = s?.now ? s : null;
  const last = useRef<SkillNext | null>(null);
  const [done, setDone] = useState<SkillNext | null>(null);
  useEffect(() => {
    if (now) {
      last.current = now;
      setDone(null);
      return;
    }
    if (last.current) {
      setDone(last.current);
      last.current = null;
      const t = setTimeout(() => setDone(null), 1300);
      return () => clearTimeout(t);
    }
  }, [now?.key, now?.at, !!now]);  // eslint-disable-line react-hooks/exhaustive-deps
  const show = now ?? done;
  const name = (k: SkillNext) => (k.key === 'talent' ? 'талант' : (ab[k.key]?.name ?? order[k.at - 1]?.name ?? k.key));
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          key={`${show.key}-${show.at}`}
          className={`ov__skillnow ${now ? 'is-now' : 'is-done'}`}
          initial={{ opacity: 0, y: 5, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -3, scale: 0.98, transition: { duration: 0.14 } }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
        >
          {show.key === 'talent' ? <TalentIcon size={28} /> : <AbilityIcon info={ab[show.key]} name={name(show)} size={28} />}
          <span>
            {now ? (
              <>
                <b>Качай: {name(show)}</b>
                {now.points > 1 && <span className="muted small"> · свободных очков {now.points}</span>}
              </>
            ) : (
              <b className="c-good ov__skill-confirm"><Check size={13} aria-hidden /> {name(show)}</b>
            )}
          </span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** The neutral tier: just opened (with the hero's popular items) or when the next one opens. */
export function NeutralTierLine({ t, hero, pos, held }: { t: NeutralTierNow; hero: number | null; pos: number; held: string | null }) {
  const d = useNeutrals(hero, pos).data;
  const fresh = t.tier != null && t.ago != null && t.ago < 120;
  const row = fresh ? d?.tiers.find((x) => x.tier === t.tier) : undefined;
  const pop = row?.items.filter((i) => i.popular) ?? [];
  const heldItem = held ? d?.tiers.flatMap((x) => x.items).find((i) => i.key === held) : undefined;
  return (
    <div className="ov__ntier small">
      {fresh ? (
        <b className="c-good">Открылся тир {t.tier} нейтралок</b>
      ) : t.next ? (
        <span className="muted">
          Тир {t.next} нейтралок через {mmss(t.in ?? 0)}
        </span>
      ) : (
        <span className="muted">Открыты все тиры нейтралок</span>
      )}
      {pop.length > 0 && (
        <span className="ov__ntier-items">
          {pop.map((it) => (
            <Tip key={it.key} content={<NeutralTip it={it} tierGames={row?.games} />}>
              <span tabIndex={0}>
                <ItemIcon k={it.key} size={18} />
              </span>
            </Tip>
          ))}
        </span>
      )}
      {held && (
        <span className="ov__ntier-held" title="В слоте нейтралки">
          {heldItem ? (
            <Tip content={<NeutralTip it={heldItem} />}>
              <span tabIndex={0}>
                <ItemIcon k={held} size={18} />
              </span>
            </Tip>
          ) : (
            <ItemIcon k={held} size={18} />
          )}
        </span>
      )}
    </div>
  );
}

/** Roshan and the Tormentor with «убит» buttons; Dota's own Roshan state when it sends one. */
export function ObjectivesRow({ o }: { o: Objectives }) {
  const qc = useQueryClient();
  const mark = useMutation({
    mutationFn: (body: { kind: 'roshan' | 'tormentor'; undo?: boolean }) => api('/game/mark', { body }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['game-live'] }),
  });
  const r = o.roshan;
  const t = o.tormentor;
  const pit = r.pit === 'top' ? 'верхнее логово' : r.pit === 'bottom' ? 'нижнее логово' : null;
  const rText =
    r.state === 'alive'
      ? `жив${pit ? ` · ${pit}` : ''}`
      : r.state === 'maybe'
        ? `может быть жив${r.in != null ? ` · точно через ${mmss(r.in)}` : ''}`
        : `мёртв${r.in != null ? ` · появится не раньше чем через ${mmss(r.in)}` : ''}`;
  const tText = t.state === 'alive' ? `жив · сторона ${t.side === 'radiant' ? 'Света' : 'Тьмы'}` : `через ${mmss(t.in ?? 0)} · сторона ${t.side === 'radiant' ? 'Света' : 'Тьмы'}`;
  return (
    <div className="ov__obj">
      <div className={`ov__obj-row ${r.state === 'alive' ? 'is-up' : ''}`}>
        <span className="small">
          <b>Рошан</b> {rText}
          {r.aegis != null && <span className="c-good"> · аегис ещё {mmss(r.aegis)}</span>}
          {r.source === 'dota' && <span className="muted"> · по Доте</span>}
        </span>
        {r.source !== 'dota' &&
          (r.source === 'mark' ? (
            <button className="ov-chip" onClick={() => mark.mutate({ kind: 'roshan', undo: true })} title="Отменить отметку">
              ×
            </button>
          ) : (
            <button className="ov-chip" onClick={() => mark.mutate({ kind: 'roshan' })} title="Отметить, что Рошана убили сейчас">
              убит
            </button>
          ))}
      </div>
      <div className={`ov__obj-row ${t.state === 'alive' ? 'is-up' : ''}`}>
        <span className="small">
          <b>Терзатель</b> {tText}
        </span>
        {t.source === 'mark' ? (
          <button className="ov-chip" onClick={() => mark.mutate({ kind: 'tormentor', undo: true })} title="Отменить отметку">
            ×
          </button>
        ) : (
          t.state === 'alive' && (
            <button className="ov-chip" onClick={() => mark.mutate({ kind: 'tormentor' })} title="Отметить, что Терзателя убили сейчас">
              убит
            </button>
          )
        )}
      </div>
    </div>
  );
}

// ---------- the enemies' abilities ---------------------------------------------------------------

export interface Threat {
  key: string;
  name: string;
  icon: string | null;
  ultimate: boolean;
  cooldown: string | null;
  pierces: boolean;
  dispel: string | null;
  tags: string[];
  desc: string;
}
export interface HeroThreats {
  hero: number;
  abilities: Threat[];
  night: boolean;
}

export function useThreats(ids: number[]) {
  const key = [...ids].sort((a, b) => a - b).join(',');
  return useQuery({
    queryKey: ['threats', key],
    enabled: ids.length > 0,
    staleTime: Infinity,
    queryFn: () => api<{ heroes: HeroThreats[] }>(`/heroes/threats?ids=${key}`),
  });
}

/** «Ночь через 0:40 — Night Stalker (враг) сильнее ночью». */
export function NightNote({ night, nightIn, me, enemies }: { night: boolean; nightIn: number | null; me: number | null; enemies: number[] }) {
  const heroes = useHeroes().data;
  const th = useThreats([...(me ? [me] : []), ...enemies]).data;
  const who = (th?.heroes ?? []).filter((h) => h.night);
  if (!who.length) return null;
  const names = who.map((h) => `${heroes?.byId.get(h.hero)?.name ?? ''}${h.hero === me ? ' (ты)' : ' (враг)'}`).join(', ');
  return (
    <p className={`small ${night ? 'c-bad' : nightIn != null && nightIn <= 60 ? 'c-gold' : 'muted'}`}>
      {night ? 'Сейчас ночь' : nightIn != null ? `Ночь через ${mmss(nightIn)}` : 'Днём'} — ночью сильнее: {names}
    </p>
  );
}

const EMPTY_PINS: { key: string; name: string }[] = [];

function PinCounter({ item, name }: { item: string; name: string }) {
  const pinned = useUi((s) => s.overlay.pinnedItems) ?? EMPTY_PINS;
  const on = pinned.some(p => p.key === item);
  const title = on ? 'Убрать из очереди виджета «Золото»' : 'Добавить в очередь виджета «Золото»';
  return (
    <button type="button" className={`ov-pin ${on ? 'is-on' : ''}`} aria-pressed={on}
      aria-label={`${title} — ${name}`} title={title} onClick={() => togglePinnedItem(item, name)}>
      {on ? <><Check size={11} /> В плане</> : '+ В план'}
    </button>
  );
}

function useCounterSummary(enemies: number[], pos: number, multiOnly: boolean) {
  const heroes = useHeroes().data;
  const briefs = enemies.flatMap(id => heroes?.byId.get(id) ?? []);
  return matchCounterItems(briefs, pos, 3).filter(p => !multiOnly || p.targets.length > 1);
}

export function MatchCountersCard({ enemies, pos, compact = false }: { enemies: number[]; pos: number; compact?: boolean }) {
  const picks = useCounterSummary(enemies, pos, !compact);
  if (!picks.length) return null;
  return (
    <section className={`ov-card ov-counters ${compact ? 'ov-counters--compact' : ''}`}>
      <span className="kicker">{compact ? 'Что купить в этой катке' : 'Против нескольких врагов'}</span>
      <ul className="ov-counters__list">
        {picks.map(p => (
          <li key={p.item} className="ov-counters__row">
            <ItemIcon k={p.item} title={p.name} size={22} />
            <b title={p.why}>{p.name}</b>
            <span className="ov-counters__targets" title={p.targets.map(t => t.name).join(', ')}>
              {p.targets.map(t => <HeroIcon key={t.id} id={t.id} size="xs" />)}
            </span>
            <PinCounter item={p.item} name={p.name} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function EnemiesMode({ enemies, pos = 1 }: { enemies: number[]; pos?: number }) {
  const heroes = useHeroes().data;
  const q = useThreats(enemies);
  const shared = useCounterSummary(enemies, pos, true).map(p => p.item);
  if (!enemies.length) return (
    <div className="ov__center">
      <p className="muted">Добавь врагов в драфт, чтобы увидеть угрозы и контр-предметы.</p>
      <ScanEnemies />
    </div>
  );
  return (
    <div className="ov__enemies">
      <MatchCountersCard enemies={enemies} pos={pos} />
      {q.isError && <button className="ov-chip" onClick={() => void q.refetch()}>Не удалось загрузить способности. Повторить</button>}
      {enemies.map(id => {
        const hero = heroes?.byId.get(id);
        const info = q.data?.heroes.find(h => h.hero === id);
        const abilities = info?.abilities ?? [];
        const ult = ultimateBadge(abilities);
        const tags = enemyTags(hero?.key ?? '', hero?.roles ?? [], abilities.flatMap(a => a.tags));
        if (info?.night && tags.length < 2) tags.push('Сильнее ночью');
        const items = hero ? enemyCounters(hero, pos, shared) : [];
        return (
          <section key={id} className="ov__enemy">
            <div className="ov__enemy-head">
              <HeroIcon id={id} size="sm" />
              <b title={hero?.name}>{hero?.name ?? 'Загружаю героя…'}</b>
              {tags.map(tag => <span className="ov-badge" key={tag}>{tag}</span>)}
            </div>
            {ult && (
              <Tip content={<>
                <b className="tip__title">{ult.ability.name}</b>
                <p>{ult.ability.desc}</p>
                {abilities.filter(a => a !== ult.ability).map(a => (
                  <p key={a.key} className="tip__meta">{a.name} · {[a.cooldown && a.cooldown + ' с', ...a.tags,
                    a.pierces && 'сквозь BKB', a.dispel].filter(Boolean).join(' · ')}</p>
                ))}
              </>}>
                <span className="ov-ultimate" tabIndex={0}>
                  <AbilityIcon info={{ ...ult.ability, innate: false }} size={18} />
                  <b>{ult.ability.name}</b>
                  {ult.cooldown && <strong>{ult.cooldown}</strong>}
                  {ult.flags.map(f => <span key={f}>{f}</span>)}
                </span>
              </Tip>
            )}
            {items.length > 0 && <div className="ov-break">
              <span>Чем ломать</span>
              {items.map(p => (
                <div key={p.item} className="ov-break__item">
                  <ItemIcon k={p.item} title={p.name} size={24} />
                  <div><b>{p.name}</b><small title={p.why}>{p.why}</small></div>
                  <PinCounter item={p.item} name={p.name} />
                </div>
              ))}
            </div>}
          </section>
        );
      })}
    </div>
  );
}

/** One line over every tab but «Драфт»: the draft's win chance and when we are stronger. */
export function WinStrip({ req, me, inGame }: { req: DraftRequest; me: number | null; inGame: boolean }) {
  const full = req.allies.length > 0 && req.enemies.length > 0;
  const ev = useEvaluate(req);
  const plan = usePlan(full ? req.allies : [], full ? req.enemies : [], me, inGame).data;
  if (!full || !ev.data) return null;
  const p = ev.data.p_win;
  const when =
    plan?.shape === 'early'
      ? `сильнее в начале${plan.cross ? `, до ~${plan.cross} мин` : ''}`
      : plan?.shape === 'late'
        ? `сильнее позже${plan.cross ? `, после ~${plan.cross} мин` : ''}`
        : plan?.shape === 'ahead'
          ? 'сильнее во всех фазах'
          : plan?.shape === 'behind'
            ? 'враги сильнее во всех фазах'
            : null;
  return (
    <div className={`ov__winstrip ${p >= 0.5 ? 'is-good' : 'is-bad'}`} title={`Оценка драфта: ${req.allies.length} на ${req.enemies.length}`}>
      <span>
        Ваш драфт <b>{fmtPct(p, 0)}</b>
      </span>
      {when && <span className="muted">· {when}</span>}
    </div>
  );
}
