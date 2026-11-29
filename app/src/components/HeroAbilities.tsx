/**
 * Hero page → Dota 2-style Hero Info HUD:
 * - Authentic Dota 2 skill bar (Talent Tree medallion · Innate hexagon · Q/W/E/D/F/R tiles with
 *   keycaps & Aghanim pips · Aghanim's Scepter / Shard button)
 * - In-game style beveled Dota ability tooltip (behavior, damage type, BKB pierce, dispel,
 *   Scepter/Shard blue callouts, mana & cooldown footer squares, gameplay notes)
 * - Golden Dota 2 Talent Tree (25 / 20 / 15 / 10)
 * - Dota 2 HP/Mana bars, STR/AGI/INT attributes (primary highlighted), Attack/Defense/Mobility
 *   combat stats, 3-pip role bars, complexity diamonds, and hero facets
 */
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { api } from '../api/client';
import type { AbilityInfo } from '../api/types';
import { AbilityIcon, TalentIcon } from './Ability';
import { AttrIcon } from './DotaIcons';
import { Clock, Footprints, Shield, Sparkles, Swords } from './glyphs';
import { Ti } from './Icons';
import { ItemIcon, Loading } from './ui';

interface AbilityFull {
  key: string;
  name: string;
  icon: string | null;
  innate: boolean;
  ultimate: boolean;
  behavior?: string;
  damage_type?: { key: 'physical' | 'magical' | 'pure'; label: string } | null;
  pierces_bkb?: boolean | null;
  dispel?: string | null;
  desc: string;
  notes: string[];
  scepter: string | null;
  shard: string | null;
  cooldown: string | null;
  mana: string | null;
  range: string | null;
  values: { label: string; value: string }[];
}

interface HeroBaseStats {
  primary_attr: 'str' | 'agi' | 'int' | 'all';
  hp: number;
  hp_regen: number;
  mana: number;
  mana_regen: number;
  str: number;
  str_gain: number;
  agi: number;
  agi_gain: number;
  int: number;
  int_gain: number;
  dmg_min: number;
  dmg_max: number;
  armor: number;
  mr: number;
  ms: number;
  attack_range: number;
  attack_rate: number;
  vision_day: number;
  vision_night: number;
}

interface Details {
  abilities: AbilityFull[];
  talents: { level: number; left: string | null; right: string | null }[];
  stats?: HeroBaseStats;
  complexity?: number;
  role_levels?: { key: string; label: string; level: number }[];
  hype?: string | null;
  facets?: { name: string; title: string; desc: string; color: number }[];
  source: 'valve' | 'opendota';
}

type Selection = { kind: 'ability'; key: string } | { kind: 'talents' } | { kind: 'aghanim' };

/** Assigns familiar Dota Q / W / E / D / F / R hotkeys to regular + ultimate abilities. */
function assignHotkeys(abilities: AbilityFull[]): Map<string, string> {
  const out = new Map<string, string>();
  const normals = abilities.filter((a) => !a.innate && !a.ultimate);
  const ults = abilities.filter((a) => !a.innate && a.ultimate);
  const keys = ['Q', 'W', 'E', 'D', 'F'];
  normals.forEach((a, i) => {
    if (i < keys.length) out.set(a.key, keys[i]!);
  });
  ults.forEach((a, i) => {
    out.set(a.key, i === 0 ? 'R' : '');
  });
  return out;
}

export function HeroAbilities({ hero }: { hero: number }) {
  const q = useQuery({
    queryKey: ['hero-abilities', hero],
    queryFn: () => api<Details>(`/heroes/${hero}/abilities`),
    staleTime: Infinity,
  });
  const [sel, setSel] = useState<Selection | null>(null);
  useEffect(() => setSel(null), [hero]);

  const d = q.data;
  if (q.isLoading) return <Loading>Загружаю способности и характеристики…</Loading>;
  if (!d) return null;

  const innate = d.abilities.find((a) => a.innate);
  const regular = d.abilities.filter((a) => !a.innate);
  const hotkeys = assignHotkeys(d.abilities);
  const aghsAbilities = d.abilities.filter((a) => a.scepter || a.shard);
  const defaultKey = regular[0]?.key ?? d.abilities[0]?.key;
  const activeSel: Selection =
    sel ?? (defaultKey ? { kind: 'ability', key: defaultKey } : { kind: 'talents' });
  const activeAbility =
    activeSel.kind === 'ability'
      ? d.abilities.find((a) => a.key === activeSel.key) ?? regular[0] ?? d.abilities[0]
      : null;

  return (
    <div className="dhud">
      {/* Dota 2 Hero Hype & Complexity */}
      {(d.hype || d.complexity) && (
        <div className="dhud__intro">
          {d.hype && <p className="dhud__hype">{d.hype}</p>}
          {d.complexity != null && (
            <div className="dhud__complex" title={`Сложность героя в Dota 2: ${d.complexity} из 3`}>
              <span>Сложность</span>
              <span className="dhud__diamonds" aria-hidden>
                {[1, 2, 3].map((n) => (
                  <i key={n} className={n <= d.complexity! ? 'is-on' : ''} />
                ))}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Facets (Аспекты) if present */}
      {d.facets && d.facets.length > 0 && (
        <div className="dhud__facets">
          {d.facets.map((f) => (
            <div key={f.name || f.title} className={`dhud-facet dhud-facet--c${f.color % 6}`}>
              <b>
                <Ti icon={Sparkles} />
                {f.title}
              </b>
              {f.desc && <p>{f.desc}</p>}
            </div>
          ))}
        </div>
      )}

      {/* Dota 2 In-Game / Loadout Skill Bar */}
      <div className="dhud__bar" role="tablist" aria-label="Панель способностей героя">
        {d.talents.length > 0 && (
          <button
            type="button"
            role="tab"
            aria-selected={activeSel.kind === 'talents'}
            className={`dhud__slot dhud__slot--talent ${activeSel.kind === 'talents' ? 'is-on' : ''}`}
            onClick={() => setSel({ kind: 'talents' })}
            title="Древо талантов (10 / 15 / 20 / 25)"
          >
            <TalentIcon size={34} />
            <small>Таланты</small>
          </button>
        )}

        {innate && (
          <button
            type="button"
            role="tab"
            aria-selected={activeSel.kind === 'ability' && activeAbility?.key === innate.key}
            className={`dhud__slot dhud__slot--innate ${activeSel.kind === 'ability' && activeAbility?.key === innate.key ? 'is-on' : ''}`}
            onClick={() => setSel({ kind: 'ability', key: innate.key })}
            title={`Врождённая: ${innate.name}`}
          >
            <span className="dhud__hex">
              <AbilityIcon info={innate as unknown as AbilityInfo} name={innate.name} size={42} />
            </span>
            <small>Врожд.</small>
          </button>
        )}

        <div className="dhud__skills">
          {regular.map((a) => {
            const hk = hotkeys.get(a.key);
            const on = activeSel.kind === 'ability' && activeAbility?.key === a.key;
            return (
              <button
                key={a.key}
                type="button"
                role="tab"
                aria-selected={on}
                className={`dhud__skill ${a.ultimate ? 'is-ult' : ''} ${on ? 'is-on' : ''}`}
                onClick={() => setSel({ kind: 'ability', key: a.key })}
                title={a.name}
              >
                {hk && <kbd className="dhud__key">{hk}</kbd>}
                <AbilityIcon info={a as unknown as AbilityInfo} name={a.name} size={50} />
                {(a.scepter || a.shard) && (
                  <span className="dhud__aghs-dots" aria-hidden>
                    {a.scepter && <i className="is-scepter" title="Улучшается Scepter" />}
                    {a.shard && <i className="is-shard" title="Улучшается Shard" />}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {aghsAbilities.length > 0 && (
          <button
            type="button"
            role="tab"
            aria-selected={activeSel.kind === 'aghanim'}
            className={`dhud__slot dhud__slot--aghs ${activeSel.kind === 'aghanim' ? 'is-on' : ''}`}
            onClick={() => setSel({ kind: 'aghanim' })}
            title="Улучшения Aghanim's Scepter и Shard"
          >
            <ItemIcon k="ultimate_scepter" title="Aghanim's Scepter" size={28} />
            <small>Аганим</small>
          </button>
        )}
      </div>

      {/* Selected Dota 2 Tooltip Panel */}
      {activeSel.kind === 'ability' && activeAbility && (
        <DotaAbilityTooltip a={activeAbility} hotkey={hotkeys.get(activeAbility.key)} />
      )}
      {activeSel.kind === 'talents' && d.talents.length > 0 && <DotaTalentTree talents={d.talents} />}
      {activeSel.kind === 'aghanim' && <DotaAghanimCard abilities={aghsAbilities} />}

      {/* Always-visible Dota 2 Talent Tree below ability card (unless already expanded above) */}
      {activeSel.kind !== 'talents' && d.talents.length > 0 && <DotaTalentTree talents={d.talents} compact />}

      {/* Dota 2 Base Stats, HP/Mana Bars, Attributes & Role Bars */}
      {d.stats && <DotaStatsBlock stats={d.stats} roles={d.role_levels ?? []} />}
    </div>
  );
}

function DotaAbilityTooltip({ a, hotkey }: { a: AbilityFull; hotkey?: string }) {
  return (
    <article className={`dtip ${a.ultimate ? 'is-ult' : ''} ${a.innate ? 'is-innate' : ''}`}>
      <header className="dtip__head">
        <AbilityIcon info={a as unknown as AbilityInfo} name={a.name} size={52} />
        <div className="dtip__title">
          <div className="dtip__name-row">
            {hotkey && <kbd className="dtip__key">{hotkey}</kbd>}
            <b>{a.name}</b>
          </div>
          <span className="dtip__type">
            {a.innate ? 'Врождённая способность' : a.ultimate ? 'Ультимейт' : a.behavior ?? 'Способность'}
          </span>
        </div>
        {(a.cooldown || a.mana) && (
          <div className="dtip__res-top">
            {a.mana && (
              <span className="dtip__mana" title="Расход маны">
                <i className="dtip__mana-sq" />
                {a.mana}
              </span>
            )}
            {a.cooldown && (
              <span className="dtip__cd" title="Перезарядка">
                <Ti icon={Clock} />
                {a.cooldown}
              </span>
            )}
          </div>
        )}
      </header>

      {/* Authentic Dota 2 Ability Metadata Strip */}
      {(a.behavior || a.damage_type || a.pierces_bkb != null || a.dispel) && (
        <div className="dtip__meta">
          {a.behavior && (
            <span>
              <small>Способность:</small> <b>{a.behavior}</b>
            </span>
          )}
          {a.damage_type && (
            <span>
              <small>Тип урона:</small>{' '}
              <b className={`dtip__dmg dtip__dmg--${a.damage_type.key}`}>{a.damage_type.label}</b>
            </span>
          )}
          {a.pierces_bkb != null && (
            <span>
              <small>Сквозь невосприимчивость:</small>{' '}
              <b className={a.pierces_bkb ? 'c-good' : 'muted'}>{a.pierces_bkb ? 'Да' : 'Нет'}</b>
            </span>
          )}
          {a.dispel && (
            <span>
              <small>Развеивание:</small> <b>{a.dispel}</b>
            </span>
          )}
        </div>
      )}

      <p className="dtip__desc">{a.desc}</p>

      {(a.values.length > 0 || a.range) && (
        <dl className="dtip__vals">
          {a.values.map((v) => (
            <div key={v.label}>
              <dt>{v.label}:</dt>
              <dd>{v.value}</dd>
            </div>
          ))}
          {a.range && (
            <div>
              <dt>Дальность применения:</dt>
              <dd>{a.range}</dd>
            </div>
          )}
        </dl>
      )}

      {a.scepter && (
        <div className="dtip__aghs dtip__aghs--scepter">
          <ItemIcon k="ultimate_scepter" title="Aghanim's Scepter" size={26} />
          <div>
            <b>Улучшение от Aghanim&apos;s Scepter</b>
            <p>{a.scepter}</p>
          </div>
        </div>
      )}
      {a.shard && (
        <div className="dtip__aghs dtip__aghs--shard">
          <ItemIcon k="aghanims_shard" title="Aghanim's Shard" size={26} />
          <div>
            <b>Улучшение от Aghanim&apos;s Shard</b>
            <p>{a.shard}</p>
          </div>
        </div>
      )}

      {a.notes.length > 0 && (
        <ul className="dtip__notes">
          {a.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </article>
  );
}

function DotaAghanimCard({ abilities }: { abilities: AbilityFull[] }) {
  const scepters = abilities.filter((a) => a.scepter);
  const shards = abilities.filter((a) => a.shard);
  return (
    <article className="dtip dtip--aghs">
      <header className="dtip__head">
        <ItemIcon k="ultimate_scepter" title="Aghanim's Scepter" size={44} />
        <div className="dtip__title">
          <b>Улучшения Аганима</b>
          <span className="dtip__type">Aghanim&apos;s Scepter &amp; Shard</span>
        </div>
      </header>
      <div className="dtip__aghs-list">
        {scepters.map((a) => (
          <div key={`s-${a.key}`} className="dtip__aghs dtip__aghs--scepter">
            <AbilityIcon info={a as unknown as AbilityInfo} name={a.name} size={36} />
            <div>
              <b>Scepter · {a.name}</b>
              <p>{a.scepter}</p>
            </div>
          </div>
        ))}
        {shards.map((a) => (
          <div key={`sh-${a.key}`} className="dtip__aghs dtip__aghs--shard">
            <AbilityIcon info={a as unknown as AbilityInfo} name={a.name} size={36} />
            <div>
              <b>Shard · {a.name}</b>
              <p>{a.shard}</p>
            </div>
          </div>
        ))}
      </div>
    </article>
  );
}

function DotaTalentTree({
  talents,
  compact,
}: {
  talents: { level: number; left: string | null; right: string | null }[];
  compact?: boolean;
}) {
  return (
    <div className={`dtree ${compact ? 'is-compact' : ''}`}>
      <div className="dtree__head">
        <TalentIcon size={20} />
        <span>Древо талантов</span>
      </div>
      <div className="dtree__rows">
        {talents.map((t) => (
          <div key={t.level} className="dtree__row">
            <span className="dtree__opt dtree__opt--l">{t.left ?? '—'}</span>
            <span className="dtree__lvl">{t.level}</span>
            <span className="dtree__opt dtree__opt--r">{t.right ?? '—'}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function DotaStatsBlock({
  stats,
  roles,
}: {
  stats: HeroBaseStats;
  roles: { key: string; label: string; level: number }[];
}) {
  const attrs: { id: 'str' | 'agi' | 'int'; label: string; base: number; gain: number }[] = [
    { id: 'str', label: 'Сила', base: stats.str, gain: stats.str_gain },
    { id: 'agi', label: 'Ловкость', base: stats.agi, gain: stats.agi_gain },
    { id: 'int', label: 'Интеллект', base: stats.int, gain: stats.int_gain },
  ];
  return (
    <div className="dstats">
      {/* Iconic Dota 2 Green HP & Blue Mana Bars */}
      <div className="dstats__bars">
        <div className="dstats__bar dstats__bar--hp" title="Здоровье на 1-м уровне">
          <b>{stats.hp}</b>
          <span>+{stats.hp_regen}</span>
        </div>
        <div className="dstats__bar dstats__bar--mp" title="Мана на 1-м уровне">
          <b>{stats.mana}</b>
          <span>+{stats.mana_regen}</span>
        </div>
      </div>

      {/* Attributes (STR / AGI / INT) + Combat Stats */}
      <div className="dstats__body">
        <div className="dstats__attrs">
          {attrs.map((at) => {
            const prim = stats.primary_attr === at.id || stats.primary_attr === 'all';
            return (
              <div key={at.id} className={`dstats__attr dstats__attr--${at.id} ${prim ? 'is-primary' : ''}`} title={`${at.label}: ${at.base} (+${at.gain} за уровень)`}>
                <AttrIcon attr={at.id} size={22} />
                <b>{at.base}</b>
                <small>+{at.gain}</small>
              </div>
            );
          })}
        </div>

        <div className="dstats__grid">
          <div className="dstats__col">
            <span className="dstats__col-h">
              <Ti icon={Swords} />
              Атака
            </span>
            <div><span>Урон</span><b>{stats.dmg_min}–{stats.dmg_max}</b></div>
            <div><span>Интервал</span><b>{stats.attack_rate} с</b></div>
            <div><span>Дальность</span><b>{stats.attack_range}</b></div>
          </div>
          <div className="dstats__col">
            <span className="dstats__col-h">
              <Ti icon={Shield} />
              Защита
            </span>
            <div><span>Броня</span><b>{stats.armor}</b></div>
            <div><span>Сопр. магии</span><b>{stats.mr}%</b></div>
          </div>
          <div className="dstats__col">
            <span className="dstats__col-h">
              <Ti icon={Footprints} />
              Мобильность
            </span>
            <div><span>Скорость</span><b>{stats.ms}</b></div>
            <div><span>Обзор</span><b>{stats.vision_day}/{stats.vision_night}</b></div>
          </div>
        </div>
      </div>

      {/* Dota 2 3-Segment Role Bars */}
      {roles.length > 0 && (
        <div className="dstats__roles">
          {roles.map((r) => (
            <div key={r.key} className="dstats__role">
              <span>{r.label}</span>
              <span className="dstats__pips" aria-label={`${r.level} из 3`}>
                {[1, 2, 3].map((n) => (
                  <i key={n} className={n <= r.level ? 'is-on' : ''} />
                ))}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
