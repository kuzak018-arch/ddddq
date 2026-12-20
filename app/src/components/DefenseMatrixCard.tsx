/**
 * Defense Matrix & 1v1 Mid Matchup card:
 * - BKB-piercing disables/ultimates (live 7.42a Valve data)
 * - Linken's Sphere breaker count + verdict + 1-click «+ В план»
 * - Tree-breakers (always highlighted for Monkey King, compact warning otherwise)
 * - 1v1 Mid Matchup (0–10 min): pick the enemy midlaner from the 5 enemies -> exact skill order,
 *   mandatory early items, and laning plan.
 */
import { useQuery } from '@tanstack/react-query';

import { api } from '../api/client';
import { Check, Shield } from './glyphs';
import { Ti } from './Icons';
import { HeroIcon, ItemIcon } from './ui';
import { togglePinnedItem } from '../overlay/live';
import { useUi } from '../state/ui';

export interface DefenseMatrixResp {
  bkb_pierce: {
    hero: number;
    hero_name: string;
    ability: string;
    ability_name: string;
    ultimate: boolean;
    unit_target: boolean;
    tags: string[];
  }[];
  linken_breakers: {
    hero: number;
    hero_name: string;
    ability: string;
    ability_name: string;
    ultimate: boolean;
    pierces_bkb: boolean;
  }[];
  linken_count: number;
  linken_verdict: {
    grade: 'great' | 'good' | 'ok' | 'weak' | 'none';
    label: string;
    detail: string;
  };
  tree_breakers: {
    hero: number;
    hero_name: string;
    reason: string;
  }[];
  is_monkey_king: boolean;
  non_pierce_disables: number;
  recommended_save: { key: string; name: string; why: string } | null;
  mid_plan: {
    hero: number;
    opp: number;
    opp_name: string;
    matchup: 'favored' | 'even' | 'hard';
    matchup_label: string;
    skills: string;
    early_items: string;
    plan: string;
  } | null;
  lane_opp: number | null;
}

const EMPTY_PINS: { key: string; name: string }[] = [];

export function DefenseMatrixCard({
  hero,
  pos,
  enemies,
  laneOpp,
  onPickLaneOpp,
  compact = false,
}: {
  hero: number | null;
  pos: number;
  enemies: number[];
  laneOpp: number | null;
  onPickLaneOpp?: (id: number | null) => void;
  compact?: boolean;
}) {
  const pinned = useUi((s) => s.overlay.pinnedItems) ?? EMPTY_PINS;
  const activeOpp = laneOpp && enemies.includes(laneOpp) ? laneOpp : null;

  const q = useQuery({
    queryKey: ['game-defense', hero ?? 0, pos, [...enemies].sort((a, b) => a - b).join(','), activeOpp ?? 0],
    enabled: enemies.length > 0,
    staleTime: 60_000,
    queryFn: () =>
      api<DefenseMatrixResp>('/game/defense', {
        method: 'POST',
        body: { hero, pos, enemies, lane_opp: activeOpp },
      }),
  });

  if (!enemies.length) return null;
  const d = q.data;
  if (!d) return null;

  const rec = d.recommended_save;
  const recPinned = rec ? pinned.some((p) => p.key === rec.key) : false;
  const lvCls =
    d.linken_verdict.grade === 'great' || d.linken_verdict.grade === 'good'
      ? 'is-good'
      : d.linken_verdict.grade === 'weak'
        ? 'is-bad'
        : 'is-mid';

  return (
    <section className={`ov-card def-mat ${compact ? 'def-mat--compact' : ''}`}>
      <div className="def-mat__head">
        <span className="kicker def-mat__kicker">
          <Ti icon={Shield} />
          Матрица сейва
        </span>
        {rec && (
          <button
            type="button"
            className={`ov-pin ${recPinned ? 'is-on' : ''}`}
            title={`${rec.name}: ${rec.why}`}
            onClick={() => togglePinnedItem(rec.key, rec.name)}
          >
            <ItemIcon k={rec.key} size={15} />
            {recPinned ? (
              <>
                <Check size={11} /> {rec.name}
              </>
            ) : (
              <>+ {rec.name}</>
            )}
          </button>
        )}
      </div>

      <div className="def-mat__rows">
        <div className="def-mat__row">
          <span className="def-mat__lbl">Сквозь BKB</span>
          <div className="def-mat__val">
            {d.bkb_pierce.length > 0 ? (
              d.bkb_pierce.slice(0, 4).map((x) => (
                <span key={`${x.hero}-${x.ability}`} className="def-pill is-bad" title={`${x.hero_name}: ${x.ability_name}`}>
                  <HeroIcon id={x.hero} size="xs" />
                  <b>{x.ability_name}</b>
                </span>
              ))
            ) : (
              <span className="small c-good">Нет контролей сквозь BKB — BKB полностью спасает</span>
            )}
          </div>
        </div>

        <div className="def-mat__row">
          <span className="def-mat__lbl">Линка</span>
          <div className="def-mat__val">
            <span className={`def-pill ${lvCls}`} title={d.linken_verdict.detail}>
              <b>{d.linken_verdict.label}</b>
              <small>· {d.linken_count} сбивов</small>
            </span>
            <span className="small muted def-mat__note">{d.linken_verdict.detail}</span>
          </div>
        </div>

        {(d.is_monkey_king || d.tree_breakers.length >= 2) && (
          <div className="def-mat__row">
            <span className="def-mat__lbl">Деревья{d.is_monkey_king ? ' (MK)' : ''}</span>
            <div className="def-mat__val">
              {d.tree_breakers.length > 0 ? (
                d.tree_breakers.slice(0, 4).map((t) => (
                  <span key={t.hero} className={`def-pill ${d.is_monkey_king ? 'is-warn' : 'is-mid'}`} title={t.reason}>
                    <HeroIcon id={t.hero} size="xs" />
                    <span>{t.hero_name}</span>
                  </span>
                ))
              ) : (
                <span className="small c-good">Нет жёстких ломателей деревьев — играй от Tree Dance</span>
              )}
            </div>
          </div>
        )}
      </div>

      {(pos === 2 || onPickLaneOpp) && hero && (
        <div className="def-mat__mid">
          <div className="def-mat__mid-head">
            <span className="kicker">Мид 1х1 (0–10 мин)</span>
            {onPickLaneOpp && (
              <div className="def-mat__opps" title="Выбери врага на твоей линии">
                {enemies.map((eid) => {
                  const sel = (activeOpp ?? d.lane_opp) === eid;
                  return (
                    <button
                      key={eid}
                      type="button"
                      className={`def-opp ${sel ? 'is-on' : ''}`}
                      onClick={() => onPickLaneOpp(sel ? null : eid)}
                    >
                      <HeroIcon id={eid} size="xs" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {d.mid_plan ? (
            <div className={`def-mid-plan is-${d.mid_plan.matchup}`}>
              <div className="def-mid-plan__top">
                <b>vs {d.mid_plan.opp_name}</b>
                <span className={`def-pill is-${d.mid_plan.matchup === 'hard' ? 'bad' : d.mid_plan.matchup === 'favored' ? 'good' : 'mid'}`}>
                  {d.mid_plan.matchup_label}
                </span>
              </div>
              <p className="small"><b>Скиллы 1–6:</b> {d.mid_plan.skills}</p>
              <p className="small"><b>Закуп до 5-й:</b> {d.mid_plan.early_items}</p>
              <p className="small muted">{d.mid_plan.plan}</p>
            </div>
          ) : (
            <p className="small muted def-mat__hint">Кликни иконку вражеского мидера справа — покажу раскачку 1–6 и план на 0–10 мин.</p>
          )}
        </div>
      )}
    </section>
  );
}
