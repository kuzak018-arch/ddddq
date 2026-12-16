import { Activity, Ban, CalendarDays, ChartColumnIncreasing, Crown, Layers, Percent, RefreshCw, Shield, Swords, Table2, TrendingUp, Trophy, type LucideIcon } from '../components/glyphs';
import { useMemo, useState } from 'react';

import { useHeroes, useRefreshTierList, useSettings, useTierList } from '../api/hooks';
import type { Hero, MetaSource, TierRow } from '../api/types';
import { AttrIcon, RankMedal, RoleIcon } from '../components/DotaIcons';
import { Panel } from '../components/Glass';
import { MetaModeSwitch } from '../components/HeroModeSwitch';
import { DEMO } from '../demo/api';
import { Ti } from '../components/Icons';
import { Tip } from '../components/Tip';
import { ErrorBox, fmtPct, fmtSigned, HeroIcon, Loading, Segmented, Sparkline } from '../components/ui';
import { useUi } from '../state/ui';

const RANKS = ['', 'Herald', 'Guardian', 'Crusader', 'Archon', 'Legend', 'Ancient', 'Divine', 'Immortal'];
const ROLE_NAMES = ['', 'Керри', 'Мид', 'Хард', 'Роумер', 'Саппорт'];
import { compareMetric, metaPeriods, visibleMetric, type SortKey } from '../lib/metaSort';

const SOURCE_OPTIONS: { value: MetaSource; label: string; title: string }[] = [
  { value: 'stratz', label: 'Stratz', title: 'Точная статистика Stratz по каждой из 5 позиций и дивизиону' },
  { value: 'immortal', label: 'Immortal · Топ MMR', title: 'Чистый Immortal по позициям (Stratz — аналог ProTracker)' },
  { value: 'opendota', label: 'OpenDota · Пабы', title: 'База ранговых матчей OpenDota по всем рангам с дневным трендом' },
  { value: 'pro', label: 'Про-сцена', title: 'Турнирные пики, баны и контест-рейт на про-сцене (OpenDota)' },
];

export function MetaPage() {
  const settings = useSettings().data;
  const [source, setSource] = useState<MetaSource>(DEMO ? 'opendota' : 'stratz');
  const [pos, setPos] = useState<number | null>(null);
  const [tier, setTier] = useState<number | null>(null);
  const [days, setDays] = useState<number | null>(null);
  const [view, setView] = useState<'tiers' | 'table'>('tiers');
  const [sort, setSort] = useState<SortKey>('score');
  const [ascending, setAscending] = useState(false);
  const metric = visibleMetric(sort, source, pos);
  const asc = metric === sort && ascending;
  const effDays = days ?? settings?.tier_days ?? 14;
  const showRanks = source === 'opendota' || source === 'stratz';
  const effTiers = tier && showRanks ? [tier] : null;
  const tl = useTierList(pos, effTiers, effDays, source);
  const refresh = useRefreshTierList();
  const heroes = useHeroes().data;
  const openHero = useUi((s) => s.openHero);
  const rows = useMemo(() => {
    const xs = [...(tl.data?.heroes ?? [])];
    return xs.sort((a, b) => compareMetric(a[metric], b[metric], asc));
  }, [tl.data, metric, asc]);
  const myTier = settings?.rank_tier ? Math.floor(settings.rank_tier / 10) : !tier ? tl.data?.tiers[0] : null;
  const showDays = source === 'opendota';

  return (
    <Panel className="meta" refracting>
      <div className="panel__head panel__head--wrap meta__filters">
        {DEMO ? (
          <h2>
            <Ti icon={ChartColumnIncreasing} />
            Мета
          </h2>
        ) : (
          <MetaModeSwitch />
        )}
        {!DEMO && (
          <Segmented
            value={source}
            onChange={(s) => {
              setSource(s);
              if (visibleMetric(sort, s, pos) !== sort) {
                setSort('score');
                setAscending(false);
              }
            }}
            options={SOURCE_OPTIONS.map((o) => ({
              value: o.value,
              title: o.title,
              label: (
                <>
                  {o.value === 'immortal' && <Ti icon={Crown} />}
                  {o.value === 'pro' && <Ti icon={Trophy} />}
                  {o.label}
                </>
              ),
            }))}
          />
        )}
        <Segmented
          value={pos}
          onChange={(v) => {
            setPos(v);
            if (!v && sort === 'pos_wr') {
              setSort('score');
              setAscending(false);
            }
          }}
          options={[{ value: null, label: 'Все' }, ...[1, 2, 3, 4, 5].map((p) => ({
            value: p,
            title: `Позиция ${p} · ${ROLE_NAMES[p]}`,
            label: (
              <>
                <RoleIcon pos={p} size={14} className="seg-role" />
                {p}
              </>
            ),
          }))]}
        />
        {showRanks && (
          <Segmented
            small
            value={tier}
            onChange={setTier}
            options={[{ value: null, label: myTier ? `Мой (${RANKS[myTier]})` : 'Мой ранг' }, ...[1, 2, 3, 4, 5, 6, 7].map((t) => ({
              value: t,
              title: RANKS[t],
              label: (
                <>
                  <RankMedal tier={t * 10} size={20} className="seg-medal" />
                  {RANKS[t]!.slice(0, 3)}
                </>
              ),
            }))]}
          />
        )}
        {showDays && (
          <Segmented small value={effDays} onChange={setDays}
            options={metaPeriods(settings?.tier_days ?? 14).map(value => ({
              value, label: <>{value === 7 && <Ti icon={CalendarDays} />}{value} дн</>,
            }))} />
        )}
        <Segmented small value={view} onChange={setView} options={[{ value: 'tiers', label: <><Ti icon={Layers} />Тиры</> }, { value: 'table', label: <><Ti icon={Table2} />Таблица</> }]} />
        {!DEMO && source !== 'opendota' && (
          <button
            className="btn btn--icon"
            aria-label="Обновить статистику"
            title="Обновить статистику с сервера сейчас"
            disabled={refresh.isPending || tl.isFetching}
            onClick={() => refresh.mutate({ source, pos, tiers: effTiers, days: effDays })}
          >
            <Ti icon={RefreshCw} />
          </button>
        )}
      </div>
      {tl.error && <ErrorBox error={tl.error} />}
      {tl.data && (
        <div className="meta__info">
          <p className="muted">
            <b>{tl.data.source_label ?? 'База матчей'}</b>
            {tl.data.matches > 0 && ` · ${tl.data.matches.toLocaleString('ru')} матчей`}
            {tl.data.until && ` · по ${tl.data.until}`}
            {source === 'opendota' && pos && tl.data.bracket && ' · винрейт на позиции и баны — Stratz'}
            {source === 'stratz' && pos && ` · точный срез позиции ${pos}`}
            {source === 'immortal' && ' · высокий MMR по позициям'}
            {tl.data.note && <span className="warn"> · {tl.data.note}</span>}
          </p>
          {/* a new filter keeps the old list on screen until the new one arrives: say so */}
          {(tl.isFetching || refresh.isPending) && !tl.isPending && <Loading inline>Обновляю…</Loading>}
        </div>
      )}
      {tl.isPending ? (
        <Loading>Считаю тир-лист…</Loading>
      ) : view === 'tiers' ? (
        <div className="tiers">
          {(['S', 'A', 'B', 'C', 'D'] as const).map((t) => (
            <div key={t} className="tier glass glass--inset">
              <span className={`tier__label tier--${t}`}>{t}</span>
              <div className="tier__heroes">
                {rows
                  .filter((r) => r.tier === t)
                  .sort((a, b) => b.score - a.score)
                  .map((r) => (
                    <Tip
                      key={r.hero}
                      content={<HeroMetaTip r={r} hero={heroes?.byId.get(r.hero)} heroes={heroes?.byId} source={source} pos={pos} />}
                    >
                      <button className="tier__hero" onClick={() => openHero(r.hero)}>
                        <HeroIcon id={r.hero} size="md" />
                        <small className={r.wr >= 0.5 ? 'c-good' : 'c-bad'}>{fmtPct(r.wr)}</small>
                      </button>
                    </Tip>
                  ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Герой</th>
                <th>Тир</th>
                {(
                  [
                    ['wr', 'Винрейт', Percent],
                    ['pick_rate', 'Пикрейт', TrendingUp],
                    ...(source === 'pro' ? [['contest_rate', 'Контест', Trophy]] : []),
                    ['ban_share', 'Доля банов', Ban],
                    ...(pos && source === 'opendota' ? [['pos_wr', `WR на поз ${pos}`, Percent]] : []),
                    ['trend_delta', 'Тренд 7 дн', Activity],
                  ] as [SortKey, string, LucideIcon][]
                ).map(([k, label, icon]) => (
                  <th
                    key={k}
                    className={`is-sortable ${sort === k ? 'is-sorted' : ''}`}
                    aria-sort={metric === k ? (asc ? 'ascending' : 'descending') : undefined}
                    title={
                      k === 'ban_share'
                        ? 'Доля героя среди всех банов (Stratz / OpenDota Pro).'
                        : k === 'contest_rate'
                          ? 'Доля про-матчей, где героя пикнули или забанили.'
                          : undefined
                    }
                  >
                    <button className="sort-label" onClick={() => {
                      setAscending(metric === k && !asc);
                      setSort(k);
                    }}>
                      <Ti icon={icon} />{label}
                      {metric === k && <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                        <path d={asc ? 'M2 8l4-4 4 4' : 'M2 4l4 4 4-4'} stroke="currentColor" fill="none" strokeWidth="1.6" />
                      </svg>}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.hero} onClick={() => openHero(r.hero)}>
                  <td className="table__hero">
                    <Tip content={<HeroMetaTip r={r} hero={heroes?.byId.get(r.hero)} heroes={heroes?.byId} source={source} pos={pos} />}>
                      <button className="meta__hero-cell">
                        <HeroIcon id={r.hero} size="sm" /> <AttrIcon attr={heroes?.byId.get(r.hero)?.attr ?? ''} size={14} />{' '}
                        {heroes?.byId.get(r.hero)?.name}
                      </button>
                    </Tip>
                  </td>
                  <td>
                    <span className={`tier-badge tier--${r.tier}`}>{r.tier}</span>
                  </td>
                  <td className={r.wr >= 0.5 ? 'c-good' : 'c-bad'}>{fmtPct(r.wr)}</td>
                  <td>{fmtPct(r.pick_rate)}</td>
                  {source === 'pro' ? <td>{fmtPct(r.contest_rate)}</td> : null}
                  <td>{fmtPct(r.ban_share)}</td>
                  {pos && source === 'opendota' ? <td>{fmtPct(r.pos_wr)}</td> : null}
                  <td className="table__trend">
                    <Sparkline values={r.trend.map((t) => t.wr)} />
                    {r.trend_delta != null && <small className={r.trend_delta >= 0 ? 'c-good' : 'c-bad'}>{(r.trend_delta * 100).toFixed(1)}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function HeroMetaTip({
  r,
  hero,
  heroes,
  source,
  pos,
}: {
  r: TierRow;
  hero?: Hero;
  heroes?: Map<number, Hero>;
  source: MetaSource;
  pos: number | null;
}) {
  const activePositions = (r.positions ?? []).filter((p) => p.share >= 0.05);
  return (
    <div className="meta-tip">
      <div className="meta-tip__head">
        <HeroIcon id={r.hero} size="sm" />
        <div className="meta-tip__title">
          <b>{hero?.name ?? `#${r.hero}`}</b>
          <small className="muted">
            {pos ? `Позиция ${pos} · ${ROLE_NAMES[pos]}` : 'Все позиции'}
            {' · '}
            {r.games.toLocaleString('ru')} игр
          </small>
        </div>
        <span className={`tier-badge tier--${r.tier}`}>{r.tier}</span>
      </div>

      <div className="meta-tip__grid">
        <div>
          <span className="muted">Винрейт</span>
          <b className={r.wr >= 0.5 ? 'c-good' : 'c-bad'}>{fmtPct(r.wr)}</b>
        </div>
        <div>
          <span className="muted">Пикрейт</span>
          <b>{fmtPct(r.pick_rate)}</b>
        </div>
        {source === 'pro' && r.contest_rate != null ? (
          <div>
            <span className="muted">Контест</span>
            <b>{fmtPct(r.contest_rate)}</b>
          </div>
        ) : (
          <div>
            <span className="muted">Доля банов</span>
            <b>{r.ban_share != null ? fmtPct(r.ban_share) : '—'}</b>
          </div>
        )}
        {r.trend_delta != null && (
          <div>
            <span className="muted">Тренд 7 дн</span>
            <b className={r.trend_delta >= 0 ? 'c-good' : 'c-bad'}>{fmtSigned(r.trend_delta * 100, 1)}%</b>
          </div>
        )}
      </div>

      {activePositions.length > 0 && (
        <div className="meta-tip__roles">
          <span className="meta-tip__sub">Позиции</span>
          <div className="meta-tip__role-list">
            {activePositions.map((p) => (
              <span key={p.pos} className={`meta-tip__role ${pos === p.pos ? 'is-active' : ''}`}>
                <RoleIcon pos={p.pos} size={12} />
                <span>{Math.round(p.share * 100)}%</span>
                {p.wr != null && <small className={p.wr >= 0.5 ? 'c-good' : 'c-bad'}>{fmtPct(p.wr, 0)}</small>}
              </span>
            ))}
          </div>
        </div>
      )}

      {r.pro && (
        <p className="meta-tip__pro">
          <Ti icon={Trophy} />
          Про-сцена: <b>{r.pro.picks}</b> пиков · <b>{r.pro.bans}</b> банов
          {r.pro.wr != null && (
            <>
              {' · '}
              <b className={r.pro.wr >= 0.5 ? 'c-good' : 'c-bad'}>{fmtPct(r.pro.wr, 0)}</b>
            </>
          )}
        </p>
      )}

      {(r.good_vs?.length || r.bad_vs?.length) ? (
        <div className="meta-tip__mu">
          {r.good_vs && r.good_vs.length > 0 && (
            <div className="meta-tip__mu-col">
              <span className="meta-tip__sub">
                <Ti icon={Swords} />
                Силён против
              </span>
              {r.good_vs.map((m) => (
                <span key={m.hero} className="meta-tip__mu-row">
                  <HeroIcon id={m.hero} size="sm" />
                  <span>{heroes?.get(m.hero)?.name ?? m.hero}</span>
                  <small className="c-good">{fmtSigned(m.delta, 1)}%</small>
                </span>
              ))}
            </div>
          )}
          {r.bad_vs && r.bad_vs.length > 0 && (
            <div className="meta-tip__mu-col">
              <span className="meta-tip__sub">
                <Ti icon={Shield} />
                Контрят
              </span>
              {r.bad_vs.map((m) => (
                <span key={m.hero} className="meta-tip__mu-row">
                  <HeroIcon id={m.hero} size="sm" />
                  <span>{heroes?.get(m.hero)?.name ?? m.hero}</span>
                  <small className="c-bad">{fmtSigned(m.delta, 1)}%</small>
                </span>
              ))}
            </div>
          )}
        </div>
      ) : null}

      <p className="tip__meta">Клик — открыть обзор и билд героя</p>
    </div>
  );
}
