/**
 * Hero page → Official dota2.com-inspired Hero Panels styled in Liquid Glass:
 * 1) <HeroDotaBar />: Full-width 3-column Liquid Glass bar right under the animated hero header
 *    (Attributes + Portrait + HP/Mana bars | 3×3 Roles grid + Complexity | Attack/Defense/Mobility).
 * 2) <HeroAbilities />: Official dota2.com «Подробности способностей» panel in Liquid Glass:
 *    - Live official dota2.com ability preview video (.webm, auto-hidden when Valve has none)
 *    - Glass ability selector strip (Talent Tree · Innate hex · Q/W/E/D/F/R + Scepter/Shard · Aghanim)
 *    - Translucent Liquid Glass ability details card (behavior, damage type, BKB, dispel, mana/CD,
 *      values, Aghanim's Scepter & Shard crystal glass blocks, notes)
 *    - Liquid Glass Talent Tree (25 / 20 / 15 / 10)
 */
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';

import { api, asset } from '../api/client';
import type { AbilityInfo } from '../api/types';
import { AbilityIcon, TalentIcon } from './Ability';
import { AttrIcon } from './DotaIcons';
import { Clock, Footprints, Gem, Shield, Sparkles, Swords, Target, Wand, Zap } from './glyphs';
import { Ti } from './Icons';
import { ErrorBox, HeroIcon, ItemIcon, Loading } from './ui';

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

function useHeroDetails(hero: number) {
  return useQuery({
    queryKey: ['hero-abilities', hero],
    queryFn: () => api<Details>(`/heroes/${hero}/abilities`),
    staleTime: Infinity,
  });
}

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

/** Compact vital stats + collapsible full Attributes/Roles/Stats block for the HeroPage left sidebar. */
export function HeroSidebarStats({ hero }: { hero: number }) {
  const { data: d } = useHeroDetails(hero);
  const [open, setOpen] = useState(false);
  if (!d?.stats) return null;
  const s = d.stats;
  const attrs: { id: 'str' | 'agi' | 'int'; label: string; base: number; gain: number }[] = [
    { id: 'str', label: 'Сила', base: s.str, gain: s.str_gain },
    { id: 'agi', label: 'Ловкость', base: s.agi, gain: s.agi_gain },
    { id: 'int', label: 'Интеллект', base: s.int, gain: s.int_gain },
  ];
  return (
    <div className="hero-side__vitals">
      <div className="hero-side__kv">
        <span className="hero-side__hp" title={`Здоровье: ${s.hp} (+${s.hp_regen}/с)`}>
          <b>{s.hp}</b> HP
        </span>
        <span className="hero-side__mp" title={`Мана: ${s.mana} (+${s.mana_regen}/с)`}>
          <b>{s.mana}</b> MP
        </span>
        <span title="Урон">
          <Ti icon={Swords} />
          <b>{s.dmg_min}–{s.dmg_max}</b>
        </span>
        <span title="Броня">
          <Ti icon={Shield} />
          <b>{s.armor}</b>
        </span>
        <span title="Скорость передвижения">
          <Ti icon={Footprints} />
          <b>{s.ms}</b>
        </span>
        {d.complexity != null && (
          <span className="hero-side__cmplx" role="img" aria-label={`Сложность: ${d.complexity} из 3`} title={`Сложность: ${d.complexity} из 3`}>
            <span className="dhud__diamonds" aria-hidden>
              {[1, 2, 3].map((n) => (
                <i key={n} className={n <= d.complexity! ? 'is-on' : ''} />
              ))}
            </span>
          </span>
        )}
      </div>

      <button
        type="button"
        className={`hero-side__more ${open ? 'is-open' : ''}`}
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          setTimeout(() => window.dispatchEvent(new Event('glass-relayout')), 280);
        }}
      >
        <span>Характеристики и роли</span>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      <div className={`d2bar__drawer ${open ? 'is-open' : ''}`} aria-hidden={!open}>
        <div className="d2bar__drawer-in">
          <div className="hero-side__drawer-body">
            <div className="hero-side__attrs">
              {attrs.map((at) => {
                const prim = s.primary_attr === at.id || s.primary_attr === 'all';
                return (
                  <div key={at.id} className={`dstats__attr dstats__attr--${at.id} ${prim ? 'is-primary' : ''}`} title={`${at.label}: ${at.base} (+${at.gain})`}>
                    <AttrIcon attr={at.id} size={18} />
                    <b>{at.base}</b>
                    <small>+{at.gain}</small>
                  </div>
                );
              })}
            </div>
            <div className="hero-side__substats">
              <span>Интервал атаки <b>{s.attack_rate} с</b></span>
              <span>Дальность <b>{s.attack_range}</b></span>
              <span>Сопр. магии <b>{s.mr}%</b></span>
              <span>Обзор <b>{s.vision_day}/{s.vision_night}</b></span>
            </div>
            {d.role_levels && d.role_levels.length > 0 && (
              <div className="hero-side__roles-grid">
                {d.role_levels.filter((r) => r.level > 0).map((r) => (
                  <div key={r.key} className="d2bar__role is-lit">
                    <span>{r.label}</span>
                    <span className="d2bar__rtrack" aria-label={`${r.level} из 3`}>
                      <i style={{ width: `${Math.round((r.level / 3) * 100)}%` }} />
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Full-width dota2.com-inspired 3-column Hero Bar (Liquid Glass, smoothly collapsible):
 * Compact header shows quick vitals + complexity; expands into:
 * [АТРИБУТЫ: portrait + HP/Mana + STR/AGI/INT] | [РОЛИ: 3×3 progress bars + Complexity] | [ПОКАЗАТЕЛИ: Attack/Defense/Mobility]
 */
export function HeroDotaBar({ hero }: { hero: number }) {
  const { data: d } = useHeroDetails(hero);
  const [open, setOpen] = useState(false);
  if (!d?.stats) return null;
  const s = d.stats;
  const attrs: { id: 'str' | 'agi' | 'int'; label: string; base: number; gain: number }[] = [
    { id: 'str', label: 'Сила', base: s.str, gain: s.str_gain },
    { id: 'agi', label: 'Ловкость', base: s.agi, gain: s.agi_gain },
    { id: 'int', label: 'Интеллект', base: s.int, gain: s.int_gain },
  ];
  return (
    <div className={`d2bar-wrap glass glass--inset ${open ? 'is-open' : ''}`}>
      <button
        type="button"
        className="d2bar__toggle"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          setTimeout(() => window.dispatchEvent(new Event('glass-relayout')), 300);
        }}
        title={open ? 'Свернуть панель атрибутов и ролей' : 'Раскрыть атрибуты, роли, сложность и показатели'}
      >
        <span className="d2bar__toggle-title">
          <HeroIcon id={hero} size="xs" />
          <b>Атрибуты · Роли · Показатели</b>
        </span>
        <span className="d2bar__summary">
          <span className="d2bar__pill d2bar__pill--hp" title="Здоровье">{s.hp} HP</span>
          <span className="d2bar__pill d2bar__pill--mp" title="Мана">{s.mana} MP</span>
          <span className="d2bar__pill" title="Урон">
            <Ti icon={Swords} />
            {s.dmg_min}–{s.dmg_max}
          </span>
          <span className="d2bar__pill" title="Броня">
            <Ti icon={Shield} />
            {s.armor}
          </span>
          <span className="d2bar__pill" title="Скорость передвижения">
            <Ti icon={Footprints} />
            {s.ms}
          </span>
          {d.complexity != null && (
            <span className="d2bar__complex d2bar__complex--mini" title={`Сложность: ${d.complexity} из 3`}>
              <span className="dhud__diamonds" aria-hidden>
                {[1, 2, 3].map((n) => (
                  <i key={n} className={n <= d.complexity! ? 'is-on' : ''} />
                ))}
              </span>
            </span>
          )}
        </span>
        <span className="d2bar__chev" aria-hidden>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>

      <div className="d2bar__drawer" aria-hidden={!open}>
        <div className="d2bar__drawer-in">
          <div className="d2bar">
            {/* Column 1: Attributes + Portrait + HP/Mana */}
            <div className="d2bar__col d2bar__attrs-col">
              <div className="d2bar__col-title">Атрибуты</div>
              <div className="d2bar__attr-split">
                <div className="d2bar__vitals">
                  <HeroIcon id={hero} size="lg" />
                  <div className="dstats__bar dstats__bar--hp" title="Здоровье на 1-м уровне">
                    <b>{s.hp}</b>
                    <span>+{s.hp_regen}</span>
                  </div>
                  <div className="dstats__bar dstats__bar--mp" title="Мана на 1-м уровне">
                    <b>{s.mana}</b>
                    <span>+{s.mana_regen}</span>
                  </div>
                </div>
                <div className="d2bar__attr-list">
                  {attrs.map((at) => {
                    const prim = s.primary_attr === at.id || s.primary_attr === 'all';
                    return (
                      <div key={at.id} className={`dstats__attr dstats__attr--${at.id} ${prim ? 'is-primary' : ''}`} title={`${at.label}: ${at.base} (+${at.gain} за уровень)`}>
                        <AttrIcon attr={at.id} size={22} />
                        <b>{at.base}</b>
                        <small>+{at.gain}</small>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Column 2: Roles 3x3 Grid + Complexity Diamonds */}
            <div className="d2bar__col d2bar__roles-col">
              <div className="d2bar__col-head">
                <span className="d2bar__col-title">Роли</span>
                {d.complexity != null && (
                  <span className="d2bar__complex" title={`Сложность героя в Dota 2: ${d.complexity} из 3`}>
                    <small>Сложность</small>
                    <span className="dhud__diamonds" aria-hidden>
                      {[1, 2, 3].map((n) => (
                        <i key={n} className={n <= d.complexity! ? 'is-on' : ''} />
                      ))}
                    </span>
                  </span>
                )}
              </div>
              <div className="d2bar__roles">
                {(d.role_levels ?? []).map((r) => (
                  <div key={r.key} className={`d2bar__role ${r.level > 0 ? 'is-lit' : ''}`}>
                    <span>{r.label}</span>
                    <span className="d2bar__rtrack" aria-label={`${r.level} из 3`}>
                      <i style={{ width: `${Math.round((r.level / 3) * 100)}%` }} />
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Column 3: Stats (Attack / Defense / Mobility) */}
            <div className="d2bar__col d2bar__stats-col">
              <div className="d2bar__col-title">Показатели</div>
              <div className="dstats__grid">
                <div className="dstats__col">
                  <span className="dstats__col-h">
                    <Ti icon={Swords} />
                    Атака
                  </span>
                  <div><span>Урон</span><b>{s.dmg_min}–{s.dmg_max}</b></div>
                  <div><span>Интервал</span><b>{s.attack_rate} с</b></div>
                  <div><span>Дальность</span><b>{s.attack_range}</b></div>
                </div>
                <div className="dstats__col">
                  <span className="dstats__col-h">
                    <Ti icon={Shield} />
                    Защита
                  </span>
                  <div><span>Броня</span><b>{s.armor}</b></div>
                  <div><span>Сопр. магии</span><b>{s.mr}%</b></div>
                </div>
                <div className="dstats__col">
                  <span className="dstats__col-h">
                    <Ti icon={Footprints} />
                    Мобильность
                  </span>
                  <div><span>Скорость</span><b>{s.ms}</b></div>
                  <div><span>Обзор</span><b>{s.vision_day}/{s.vision_night}</b></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function HeroAbilities({ hero, heroKey }: { hero: number; heroKey?: string }) {
  const q = useHeroDetails(hero);
  const [sel, setSel] = useState<Selection | null>(null);
  const detailId = useId();

  const d = q.data;
  if (q.isLoading) return <Loading>Загружаю способности…</Loading>;
  if (!d) return <ErrorBox error={q.error ?? 'Не удалось загрузить способности'} />;
  if (!d.abilities.length && !d.talents.length && !d.facets?.length) {
    return <p className="muted small">Нет данных о способностях этого героя.</p>;
  }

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
  const selectedTab = activeAbility?.key ?? activeSel.kind;
  const tabProps = (id: string) => ({
    id: `${detailId}-${id}`,
    'aria-controls': detailId,
    'aria-selected': id === selectedTab,
    tabIndex: id === selectedTab ? 0 : -1,
  });

  return (
    <div className="dhud">
      <div className="dhud__stage">
        <div className="dhud__media">
          {d.hype && <p className="dhud__hype">{d.hype}</p>}

          {/* Glass Ability Selector Strip */}
          {(d.abilities.length > 0 || d.talents.length > 0) && (
          <div
            className="dhud__bar glass glass--inset"
            role="tablist"
            aria-label="Способности и улучшения"
            onKeyDown={(event) => {
              if (event.altKey || event.ctrlKey || event.metaKey) return;
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
              const index = tabs.indexOf(event.target as HTMLButtonElement);
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
              tabs[next]?.focus();
              tabs[next]?.click();
            }}
          >
            {d.talents.length > 0 && (
              <button
                type="button"
                role="tab"
                {...tabProps('talents')}
                className={`dhud__slot dhud__slot--talent ${activeSel.kind === 'talents' ? 'is-on' : ''}`}
                onClick={() => setSel({ kind: 'talents' })}
                title="Древо талантов (10 / 15 / 20 / 25)"
              >
                <TalentIcon size={26} />
                <small>Таланты</small>
              </button>
            )}

            {innate && (
              <button
                type="button"
                role="tab"
                {...tabProps(innate.key)}
                aria-label={`Врождённая способность — ${innate.name}`}
                className={`dhud__slot dhud__slot--innate ${activeSel.kind === 'ability' && activeAbility?.key === innate.key ? 'is-on' : ''}`}
                onClick={() => setSel({ kind: 'ability', key: innate.key })}
                title={`Врождённая: ${innate.name}`}
              >
                <span className="dhud__hex">
                  <AbilityIcon info={innate as unknown as AbilityInfo} name={innate.name} size={34} />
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
                    {...tabProps(a.key)}
                    aria-label={hk ? `${hk} — ${a.name}` : a.name}
                    className={`dhud__skill ${a.ultimate ? 'is-ult' : ''} ${on ? 'is-on' : ''}`}
                    onClick={() => setSel({ kind: 'ability', key: a.key })}
                    title={a.name}
                  >
                    {hk && <kbd className="dhud__key">{hk}</kbd>}
                    <AbilityIcon info={a as unknown as AbilityInfo} name={a.name} size={44} />
                    {(a.scepter || a.shard) && (
                      <span className="dhud__aghs-dots" aria-hidden>
                        {a.scepter && <Wand size={13} className="is-scepter" title="Улучшается Scepter" />}
                        {a.shard && <Gem size={13} className="is-shard" title="Улучшается Shard" />}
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
                {...tabProps('aghanim')}
                aria-label="Улучшения Аганима и Шарда"
                className={`dhud__slot dhud__slot--aghs ${activeSel.kind === 'aghanim' ? 'is-on' : ''}`}
                onClick={() => setSel({ kind: 'aghanim' })}
                title="Улучшения Aghanim's Scepter и Shard"
              >
                <ItemIcon k="ultimate_scepter" title="Aghanim's Scepter" size={24} />
                <small>Аганим</small>
              </button>
            )}
          </div>
          )}
        </div>

        {(d.abilities.length > 0 || d.talents.length > 0) && (
        <div className="dhud__detail" role="tabpanel" id={detailId} aria-labelledby={`${detailId}-${selectedTab}`} tabIndex={0}>
          {activeAbility && heroKey && (
            <AbilityVideoPreview key={`${heroKey}-${activeAbility.key}`} heroKey={heroKey} ability={activeAbility} />
          )}
          {activeSel.kind === 'ability' && activeAbility && (
            <DotaAbilityTooltip key={activeAbility.key} a={activeAbility} hotkey={hotkeys.get(activeAbility.key)} />
          )}
          {activeSel.kind === 'talents' && d.talents.length > 0 && <DotaTalentTree talents={d.talents} />}
          {activeSel.kind === 'aghanim' && <DotaAghanimCard abilities={aghsAbilities} />}
        </div>
        )}
      </div>

      {d.facets && d.facets.length > 0 && (
        <section>
          <h3 className="section-title"><Ti icon={Sparkles} />Аспекты</h3>
          <div className="dhud__facets">
            {d.facets.map((f) => (
              <div key={f.name || f.title} className={`dhud-facet glass glass--inset dhud-facet--c${f.color % 6}`}>
                <b>{f.title}</b>
                {f.desc && <p>{f.desc}</p>}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Compact Liquid Glass Talent Tree right below stage */}
      {activeSel.kind !== 'talents' && d.talents.length > 0 && <DotaTalentTree talents={d.talents} compact />}
    </div>
  );
}

/** Auto-playing official dota2.com ability preview clip framed in Liquid Glass; collapses cleanly if missing. */
function AbilityVideoPreview({ heroKey, ability }: { heroKey: string; ability: AbilityFull }) {
  const [status, setStatus] = useState<'loading' | 'ok' | 'none'>('loading');
  const src = asset(`/ability-video/${heroKey}/${ability.key}`);
  if (status === 'none') return null;
  return (
    <div className={`dhud__video glass glass--inset ${status === 'ok' ? 'is-ready' : ''}`}>
      <video
        src={src}
        autoPlay
        loop
        muted
        playsInline
        onLoadedData={() => setStatus('ok')}
        onError={() => setStatus('none')}
      />
      <span className="dhud__video-cap">
        <AbilityIcon info={ability as unknown as AbilityInfo} name={ability.name} size={22} />
        <b>{ability.name}</b>
      </span>
    </div>
  );
}

function DotaAbilityTooltip({ a, hotkey }: { a: AbilityFull; hotkey?: string }) {
  return (
    <article className={`dtip glass glass--inset ${a.ultimate ? 'is-ult' : ''} ${a.innate ? 'is-innate' : ''}`}>
      <header className="dtip__head">
        <div className="dtip__head-main">
          <AbilityIcon info={a as unknown as AbilityInfo} name={a.name} size={46} />
          <div className="dtip__title">
            <div className="dtip__name-row">
              {hotkey && <kbd className="dtip__key">{hotkey}</kbd>}
              <b>{a.name}</b>
            </div>
            <span className="dtip__type">
              {a.innate ? 'Врождённая способность' : a.ultimate ? 'Ультимейт' : a.behavior ?? 'Способность'}
            </span>
          </div>
        </div>
        {(a.cooldown || a.mana) && (
          <div className="dtip__res-top">
            {a.mana && (
              <span className="dtip__mana" title="Расход маны">
                <svg width="13" height="16" viewBox="0 0 16 20" fill="none" aria-hidden="true"><path d="M8 1 14 10 12 16 8 19 3 16 2 10Z" fill="currentColor"/><path d="m8 2-2 9 2 6 3-7Z" fill="#dcf7ff"/><path d="M3 10 6 11 8 17 4 15Z" fill="#277cb7"/></svg>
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

      {((a.behavior && (a.innate || a.ultimate)) || a.damage_type || a.pierces_bkb != null || a.dispel) && (
        <div className="dtip__meta">
          {a.behavior && (a.innate || a.ultimate) && (
            <span>
              <small>Применение</small> <b>{a.behavior}</b>
            </span>
          )}
          {a.damage_type && (
            <span>
              <Ti icon={{ physical: Swords, magical: Zap, pure: Gem }[a.damage_type.key]} /> <small>Тип урона</small>{' '}
              <b className={`dtip__dmg dtip__dmg--${a.damage_type.key}`}>{a.damage_type.label}</b>
            </span>
          )}
          {a.pierces_bkb != null && (
            <span>
              <Ti icon={Shield} /> <small>Сквозь невосприимчивость</small>{' '}
              <b className={a.pierces_bkb ? 'c-good' : 'muted'}>{a.pierces_bkb ? 'Да' : 'Нет'}</b>
            </span>
          )}
          {a.dispel && (
            <span>
              <Ti icon={Sparkles} /> <small>Развеивание</small> <b>{a.dispel}</b>
            </span>
          )}
        </div>
      )}

      <p className="dtip__desc">{a.desc}</p>

      {(a.values.length > 0 || a.range) && (
        <dl className="dtip__vals">
          {a.values.map((v) => (
            <div key={v.label}>
              <dt>{v.label}</dt>
              <dd>{v.value}</dd>
            </div>
          ))}
          {a.range && (
            <div>
              <dt><Ti icon={Target} /> Дальность применения</dt>
              <dd>{a.range}</dd>
            </div>
          )}
        </dl>
      )}

      {a.scepter && (
        <div className="dtip__aghs dtip__aghs--scepter">
          <ItemIcon k="ultimate_scepter" title="Aghanim's Scepter" size={26} />
          <div>
            <b>Aghanim&apos;s Scepter</b>
            <p>{a.scepter}</p>
          </div>
        </div>
      )}
      {a.shard && (
        <div className="dtip__aghs dtip__aghs--shard">
          <ItemIcon k="aghanims_shard" title="Aghanim's Shard" size={26} />
          <div>
            <b>Aghanim&apos;s Shard</b>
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
    <article className="dtip dtip--aghs glass glass--inset">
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
    <div className={`dtree glass glass--inset ${compact ? 'is-compact' : ''}`}>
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
