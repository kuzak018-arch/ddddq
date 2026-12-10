import { Ban, BookOpen, Hammer, HeartHandshake, Percent, Shield, Star, Swords, ThumbsDown, TrendingUp, User, type LucideIcon } from '../components/glyphs';
import type { CSSProperties } from 'react';
import { useState } from 'react';

import { asset } from '../api/client';
import { useBuild, useHeroes, useHeroPage, useProfile } from '../api/hooks';
import type { HeroPage as HeroPageData, Matchup } from '../api/types';
import { heroArt } from '../components/Chrome';
import { BuildView } from '../components/BuildView';
import { HeroModel, useHeroModel } from '../components/HeroModel';
import { Panel } from '../components/Glass';
import { AttrIcon, RoleIcon } from '../components/DotaIcons';
import { HeroAbilities, HeroDotaBar } from '../components/HeroAbilities';
import { HeroModeSwitch } from '../components/HeroModeSwitch';
import { Ti } from '../components/Icons';
import { HeroSearch } from '../components/HeroSearch';
import { SteamGuides } from '../components/SteamGuides';
import { ErrorBox, fmtPct, fmtSigned, HeroIcon, Loading, Segmented } from '../components/ui';
import { useMyPos } from '../state/myPos';
import { useUi } from '../state/ui';

export function HeroPage() {
  const id = useUi((s) => s.heroPageId);
  const openHero = useUi((s) => s.openHero);
  const page = useHeroPage(id);
  const p = page.data;
  const [myPos] = useMyPos();
  const [choice, setChoice] = useState<{ hero: number | null; pos: number } | null>(null);
  const pos = choice && choice.hero === id ? choice.pos : null;
  const bestPos = p ? p.positions.indexOf(Math.max(...p.positions)) + 1 : 1;
  // my position when the hero is played there, else the hero's own main one
  const auto = p?.builds_for_positions.includes(myPos) ? myPos : p?.builds_for_positions.includes(bestPos) ? bestPos : p?.builds_for_positions[0] ?? bestPos;
  const buildPos = pos ?? auto;
  const build = useBuild(p ? id : null, buildPos, []);

  return (
    <div className={`hero-page ${id ? '' : 'is-empty'}`}>
      <Panel className={`hero-page__head ${p ? 'has-hero' : ''}`} refracting>
        <div className="hero-page__bar">
          <HeroModeSwitch />
          <HeroSearch placeholder="Найти героя…" onPick={(h) => openHero(h.id)} compact />
        </div>
        {!id && <HeroPicks onPick={openHero} />}
        {id && page.isPending && <Loading>Загружаю героя…</Loading>}
        {page.error && <ErrorBox error={page.error} />}
        {p && (
          <>
            <HeroHeader p={p} />
            <HeroDotaBar hero={p.hero.id} />
          </>
        )}
      </Panel>

      {p && (
        <>
          <Panel className="hero-page__matchups" refracting>
            <section className="hero-page__dota">
              <h3 className="section-title">
                <Ti icon={Swords} />
                Подробности способностей
              </h3>
              {id && <HeroAbilities hero={id} heroKey={p.hero.key} />}
            </section>
            <MatchupList icon={Swords} title="Хорош против" rows={p.matchups.counters} />
            <MatchupList icon={Shield} title="Его контрят" rows={p.matchups.countered_by} />
            <MatchupList icon={HeartHandshake} title="Лучшие союзники" rows={p.matchups.synergy} />
            <MatchupList icon={ThumbsDown} title="Плохо сочетается" rows={p.matchups.anti_synergy} />
          </Panel>
          <Panel className="hero-page__build" refracting>
            <div className="panel__head">
              <h2>
                <Ti icon={Hammer} />
                Билд
              </h2>
              <Segmented
                small
                value={buildPos}
                onChange={(pos) => setChoice({ hero: id, pos })}
                options={[1, 2, 3, 4, 5].map((n) => ({
                  value: n,
                  label: (
                    <>
                      <RoleIcon pos={n} size={13} className="seg-role" />
                      {n}
                    </>
                  ),
                  title: `Позиция ${n}${p.builds_for_positions.includes(n) ? '' : ': на ней почти не играют'}`,
                }))}
              />
            </div>
            {build.isPending && <Loading>Собираю билд…</Loading>}
            {build.error && <ErrorBox error={build.error} />}
            {build.data && <BuildView r={build.data.build} vs={[]} />}
            <section className="build__group">
              <h4>
                <Ti icon={BookOpen} />
                Руководства Steam
              </h4>
              {id && <SteamGuides hero={id} />}
            </section>
          </Panel>
        </>
      )}
    </div>
  );
}

const ROLES_RU: Record<string, string> = {
  Carry: 'Керри', Support: 'Саппорт', Nuker: 'Нюкер', Disabler: 'Контроль', Jungler: 'Лесник',
  Durable: 'Живучий', Escape: 'Побег', Pusher: 'Пушер', Initiator: 'Инициатор',
};
const ATTR_RU: Record<string, string> = { str: 'Сила', agi: 'Ловкость', int: 'Интеллект', all: 'Универсальный' };

/** The hero's header across the page: the model over its scene in the hero's colour, the name,
 * the roles, the numbers and the positions, and shortcuts to its builds and top players' games. */
function HeroHeader({ p }: { p: HeroPageData }) {
  const color = useHeroModel(p.hero.key).color;
  const best = p.positions.indexOf(Math.max(...p.positions)) + 1;
  return (
    <div className="hero-hdr" style={{ '--glow': color ?? 'var(--accent)' } as CSSProperties}>
      <div className="hero-hdr__scene" style={{ backgroundImage: `url("${heroArt(p.hero.key)}")` }} aria-hidden />
      <div className="hero-hdr__tint" aria-hidden />
      <HeroModel className="hero-hdr__art" heroKey={p.hero.key} heroId={p.hero.id} fallback={asset(p.hero.icon)} animated />
      <div className="hero-hdr__info">
        <p className="hero-hdr__kicker">
          <AttrIcon attr={p.hero.attr} size={18} />
          {ATTR_RU[p.hero.attr]} · {p.hero.attack === 'Melee' ? 'ближний бой' : 'дальний бой'}
        </p>
        <h1 className="hero-hdr__name">{p.hero.name}</h1>
        <p className="muted">{p.hero.ru.slice(0, 3).join(' · ')}</p>
        <div className="hero-hdr__roles">
          {p.hero.roles.map((r) => (
            <span key={r} className="hero-hdr__role">
              {ROLES_RU[r] ?? r}
            </span>
          ))}
        </div>
        <div className="stats hero-hdr__stats">
          <Stat icon={Percent} label="Винрейт в мете" value={fmtPct(p.meta_wr)} good={p.meta_wr >= 0.5} />
          <Stat icon={TrendingUp} label="Пикрейт" value={fmtPct(p.pick_rate)} />
          {p.bans && (
            <Stat
              icon={Ban}
              label="Доля банов"
              value={`${fmtPct(p.bans.share)}${p.bans.place ? ` · ${p.bans.place}-й` : ''}`}
              title={
                p.bans.place
                  ? `${p.bans.place}-й по банам из ${p.bans.of} героев на твоём ранге (Stratz). Доля от всех банов, а не процент матчей.`
                  : 'Этого героя на твоём ранге не банят (Stratz)'
              }
            />
          )}
          {p.me && p.me.games > 0 && (
            <Stat icon={User} label="Мои игры" value={`${p.me.games} · ${fmtPct(p.me.wins / p.me.games, 0)}`} good={p.me.wins / p.me.games >= 0.5} />
          )}
        </div>
      </div>
      <div className="hero-hdr__side">
        <span className="label">Позиции</span>
        <div className="posbars">
          {p.positions.map((s, i) => (
            <div key={i} className={`posbar ${i + 1 === best ? 'is-best' : ''}`} title={`Позиция ${i + 1}: ${fmtPct(s)} игр`}>
              <small>{Math.round(s * 100)}%</small>
              <div className="posbar__fill" style={{ height: `${Math.max(4, s * 100)}%` }} />
              <span>
                <RoleIcon pos={i + 1} size={15} />
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Stat({ icon, label, value, good, title }: { icon: LucideIcon; label: string; value: string; good?: boolean; title?: string }) {
  return (
    <div className="stat" title={title}>
      <span className="stat__label">
        <Ti icon={icon} />
        {label}
      </span>
      <span className={`stat__value ${good === undefined ? '' : good ? 'c-good' : 'c-bad'}`}>{value}</span>
    </div>
  );
}

function MatchupList({ icon, title, rows }: { icon: LucideIcon; title: string; rows: Matchup[] }) {
  const openHero = useUi((s) => s.openHero);
  const heroes = useHeroes().data;
  return (
    <section className="matchups">
      <h3 className="section-title">
        <Ti icon={icon} />
        {title}
      </h3>
      <ul className="matchups__rows">
        {rows.map((r) => (
          <li key={r.hero} onClick={() => openHero(r.hero)} title={`${r.games.toLocaleString('ru')} игр`}>
            <HeroIcon id={r.hero} size="sm" />
            <span className="matchups__name">{heroes?.byId.get(r.hero)?.name}</span>
            <small className="muted">{r.games.toLocaleString('ru')}</small>
            <b className={r.delta >= 0 ? 'c-good' : 'c-bad'}>{fmtSigned(r.delta)}%</b>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Empty hero page: the user's most played heroes, then every hero by attribute, one click away. */
function HeroPicks({ onPick }: { onPick: (id: number) => void }) {
  const pool = useProfile().data?.heroes.slice(0, 8) ?? [];
  const heroes = useHeroes().data;
  const groups: { attr: string; name: string }[] = [
    { attr: 'str', name: 'Сила' },
    { attr: 'agi', name: 'Ловкость' },
    { attr: 'int', name: 'Интеллект' },
    { attr: 'all', name: 'Универсальные' },
  ];
  return (
    <div className="hero-picks">
      {pool.length > 0 && (
        <>
          <h3 className="section-title">
            <Ti icon={Star} />
            Твои герои
          </h3>
          <div className="hero-picks__list">
            {pool.map((h) => (
              <button key={h.hero} className="hero-picks__item tilt" data-tilt="8" onClick={() => onPick(h.hero)}>
                <HeroIcon id={h.hero} size="sm" />
                <span>{heroes?.byId.get(h.hero)?.name}</span>
                <small className="muted">{h.games}</small>
              </button>
            ))}
          </div>
        </>
      )}
      <div className="all-heroes">
        {groups.map((g) => (
          <section key={g.attr}>
            <h3 className="section-title">
              <AttrIcon attr={g.attr} size={18} className="title-attr" />
              {g.name}
            </h3>
            <div className="all-heroes__grid">
              {heroes?.heroes
                .filter((h) => h.attr === g.attr)
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((h) => (
                  <button key={h.id} className="all-heroes__item tilt" data-tilt="14" onClick={() => onPick(h.id)} title={h.name}>
                    <HeroIcon id={h.id} size="md" />
                  </button>
                ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
