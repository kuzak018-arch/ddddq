/** Profile → «Статистика»: the user's ranked history with visual glass cards, winrate bars,
 * rating area chart, searchable heroes table, 4-way matchups and clickable teammates. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Download, Clock, Flame, Gamepad2, HeartHandshake, Search, Shield, Sparkles, Swords, TrendingUp, Trophy, Users, type LucideIcon } from './glyphs';
import { useMemo, useState } from 'react';

import { api } from '../api/client';
import { useHeroes } from '../api/hooks';
import { RoleIcon } from './DotaIcons';
import { useMyPos } from '../state/myPos';
import { useNav } from '../state/nav';
import { useUi } from '../state/ui';
import { Ti } from './Icons';
import { Empty, ErrorBox, fmtPct, HeroIcon, HowTo, Loading, plural, Segmented } from './ui';

interface Row {
  games: number;
  wins: number;
  wr: number | null;
}
interface HeroRow extends Row {
  hero: number;
  k: number;
  d: number;
  a: number;
  kda: number;
  last: number;
  recent_games: number;
  recent_wr: number | null;
  trend: number | null;
  minutes: number;
}
interface PeriodRow {
  games: number;
  wins: number;
  losses: number;
  wr: number | null;
  mmr_est: number;
  kda: number | null;
  avg_k?: number;
  avg_d?: number;
  avg_a?: number;
  streak: number;
  streak_win: boolean | null;
  form: { hero: number; win: boolean }[];
  top_hero: { hero: number; games: number; wins: number; wr: number | null } | null;
}
interface ClimbHero {
  hero: number;
  tier: string;
  meta_wr: number;
  pick_rate?: number;
  my_games: number;
  my_wins?: number;
  my_wr: number | null;
}
interface ClimbData {
  pos: number;
  source: string;
  best: ClimbHero[];
  learn: ClimbHero[];
}
interface Stats {
  games: number;
  wins?: number;
  wr?: number | null;
  first?: number;
  last?: number;
  periods?: Record<'today' | 'week' | 'month' | 'all', PeriodRow>;
  heroes?: HeroRow[];
  when?: {
    hours: (Row & { hour: number })[];
    blocks: (Row & { label: string })[];
    days: (Row & { day: string })[];
    lengths: (Row & { label: string })[];
    best_block: (Row & { label: string }) | null;
    worst_block: (Row & { label: string }) | null;
  };
  tilt?: {
    after_loss: (Row & { streak: number })[];
    after_win: (Row & { streak: number })[];
    session: (Row & { game: number })[];
    advice: string | null;
  };
  party?: {
    solo: Row;
    party: Row;
    peers: (Row & { account_id: number; name: string | null; last: number | null })[];
  };
  matchups?: {
    hard: (Row & { hero: number })[];
    easy: (Row & { hero: number })[];
    with_best: (Row & { hero: number })[];
    with_worst: (Row & { hero: number })[];
  };
  records?: {
    win_streak: number;
    loss_streak: number;
    kills: { value: number; hero: number; match: number };
    longest: { minutes: number; hero: number; match: number; win: boolean };
    avg_minutes: number;
  };
  has_peers?: boolean;
}

type SortKey = 'games' | 'wr' | 'kda' | 'recent_games' | 'last';

const wrCls = (wr: number | null, base = 0.5) => (wr == null ? 'muted' : wr >= base + 0.02 ? 'c-good' : wr <= base - 0.02 ? 'c-bad' : '');
const date = (t: number | null | undefined) => (t ? new Date(t * 1000).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '—');
const ago = (t: number) => {
  const d = Math.floor((Date.now() / 1000 - t) / 86400);
  return d <= 0 ? 'сегодня' : d === 1 ? 'вчера' : d < 31 ? `${d} дн. назад` : date(t);
};

export function MyStats({ onAnalyze }: { onAnalyze?: (matchId: number) => void }) {
  const q = useQuery({ queryKey: ['me', 'stats'], queryFn: () => api<Stats>('/me/stats'), retry: false });
  const s = q.data;
  if (q.isLoading) return <Loading>Считаю статистику…</Loading>;
  if (q.error) return <ErrorBox error={q.error} />;
  if (!s || !s.games) return <Empty>Рейтинговых игр в истории пока нет.</Empty>;
  const base = s.wr ?? 0.5;
  return (
    <div className="mys">
      {s.periods && <PeriodsCard periods={s.periods} />}
      <ClimbCard />
      <Overview s={s} onAnalyze={onAnalyze} />
      <Ratings onAnalyze={onAnalyze} />
      <HeroesTable rows={s.heroes ?? []} base={base} />
      <div className="mys__grid">
        {s.when && <When w={s.when} base={base} />}
        {s.tilt && <Tilt t={s.tilt} base={base} />}
        {s.matchups && <Matchups m={s.matchups} base={base} />}
        {s.party && <Party p={s.party} base={base} hasPeers={!!s.has_peers} />}
      </div>
      <HowTo>
        <p>
          Все рейтинговые матчи All Pick из истории OpenDota. Время — по часам этого компьютера. Тренд — винрейт за последние 30 дней против
          более раннего, когда в обоих периодах хотя бы по 5 игр. Сессия — игры с перерывом меньше полутора часов; серия обрывается на
          перерыве. Матчапы — как часто ты выигрываешь, когда этот герой у врагов или у союзников (от 8 игр).
        </p>
      </HowTo>
    </div>
  );
}

function PeriodsCard({ periods }: { periods: Record<'today' | 'week' | 'month' | 'all', PeriodRow> }) {
  const [span, setSpan] = useState<'today' | 'week' | 'month' | 'all'>(() =>
    periods.today.games > 0 ? 'today' : periods.week.games > 0 ? 'week' : 'month',
  );
  const heroes = useHeroes().data;
  const openHero = useUi((u) => u.openHero);
  const p = periods[span];
  const mmrCls = p.mmr_est > 0 ? 'c-good' : p.mmr_est < 0 ? 'c-bad' : '';
  const mmrText = p.mmr_est > 0 ? `+${p.mmr_est}` : p.mmr_est < 0 ? `−${Math.abs(p.mmr_est)}` : '0';

  return (
    <section className="mys__card glass glass--inset">
      <div className="mys__card-head">
        <h3 className="section-title">
          <Ti icon={Clock} />
          Итоги за период
        </h3>
        <Segmented
          small
          value={span}
          onChange={setSpan}
          options={[
            { value: 'today', label: `Сегодня · ${periods.today.games}` },
            { value: 'week', label: `7 дней · ${periods.week.games}` },
            { value: 'month', label: `30 дней · ${periods.month.games}` },
            { value: 'all', label: 'Всё время' },
          ]}
        />
      </div>
      {!p.games ? (
        <p className="muted small">За этот период рейтинговых матчей пока не было — переключи на 7 или 30 дней.</p>
      ) : (
        <>
          <div className="mys__period-kpis">
            <div className="mys__pkpi">
              <span className="small muted">Матчи и винрейт</span>
              <b className={`display ${wrCls(p.wr)}`}>
                {p.wins}W – {p.losses}L · {fmtPct(p.wr)}
              </b>
              <span className="mys__wrbar">
                <i style={{ transform: `scaleX(${p.wr ?? 0.5})` }} />
              </span>
            </div>
            <div className="mys__pkpi">
              <span className="small muted">Примерно MMR</span>
              <b className={`display ${mmrCls}`}>{mmrText}</b>
              <small className="muted">по ±25 за игру</small>
            </div>
            <div className="mys__pkpi">
              <span className="small muted">Средний KDA</span>
              <b className="display">{p.kda?.toFixed(2) ?? '—'}</b>
              {p.avg_k != null && (
                <small className="muted mono">
                  {p.avg_k} / {p.avg_d} / {p.avg_a}
                </small>
              )}
            </div>
            {p.top_hero && (
              <button className="mys__pkpi mys__pkpi--hero" onClick={() => openHero(p.top_hero!.hero)}>
                <span className="small muted">Главный герой</span>
                <span className="mys__pkpi-hrow">
                  <HeroIcon id={p.top_hero.hero} size="sm" />
                  <span>
                    <b>{heroes?.byId.get(p.top_hero.hero)?.name ?? `#${p.top_hero.hero}`}</b>
                    <small className={wrCls(p.top_hero.wr)}>
                      {p.top_hero.games} {plural(p.top_hero.games, 'игра', 'игры', 'игр')} · {fmtPct(p.top_hero.wr, 0)}
                    </small>
                  </span>
                </span>
              </button>
            )}
          </div>
          {p.form.length > 0 && (
            <div className="mys__pform">
              <span className="small muted">
                Последние:
                {p.streak >= 2 && (
                  <b className={`mys__streak ${p.streak_win ? 'c-good' : 'c-bad'}`}>
                    {' '}
                    · серия {p.streak} {p.streak_win ? plural(p.streak, 'победа', 'победы', 'побед') : plural(p.streak, 'поражение', 'поражения', 'поражений')}
                  </b>
                )}
              </span>
              <div className="mys__pform-icons">
                {p.form.map((f, idx) => (
                  <button key={idx} className={`mys__pdot ${f.win ? 'is-win' : 'is-loss'}`} onClick={() => openHero(f.hero)} title={`${heroes?.byId.get(f.hero)?.name ?? f.hero} · ${f.win ? 'Победа' : 'Поражение'}`}>
                    <HeroIcon id={f.hero} size="xs" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function ClimbCard() {
  const [myPos] = useMyPos();
  const [pos, setPos] = useState<number>(myPos || 1);
  const heroes = useHeroes().data;
  const openHero = useUi((u) => u.openHero);
  const q = useQuery({
    queryKey: ['me', 'climb', pos],
    queryFn: () => api<ClimbData>(`/me/climb?pos=${pos}`),
    staleTime: 120_000,
    retry: false,
  });
  const d = q.data;
  return (
    <section className="mys__card glass glass--inset">
      <div className="mys__card-head">
        <h3 className="section-title">
          <Ti icon={TrendingUp} />
          Кем апать MMR
        </h3>
        <Segmented
          small
          value={pos}
          onChange={setPos}
          options={[1, 2, 3, 4, 5].map((n) => ({
            value: n,
            label: (
              <>
                <RoleIcon pos={n} size={13} className="seg-role" />
                {n}
              </>
            ),
          }))}
        />
      </div>
      {q.isPending ? (
        <Loading inline>Сверяю твой пул с метой…</Loading>
      ) : !d || (!d.best.length && !d.learn.length) ? (
        <p className="muted small">Для этой позиции пока мало совпадений твоего пула с текущей метой.</p>
      ) : (
        <div className="climb__cols">
          <div className="climb__col">
            <span className="label">
              <Ti icon={Sparkles} />
              Бери и побеждай (твои сильные в текущей мете)
            </span>
            {d.best.length ? (
              <div className="climb__list">
                {d.best.map((h) => (
                  <button key={h.hero} className="climb__item" onClick={() => openHero(h.hero)}>
                    <span className={`tier-badge tier--${h.tier}`}>{h.tier}</span>
                    <HeroIcon id={h.hero} size="sm" />
                    <span className="climb__who">
                      <b>{heroes?.byId.get(h.hero)?.name ?? `#${h.hero}`}</b>
                      <small className="muted">
                        мета <b className="c-good">{fmtPct(h.meta_wr)}</b>
                      </small>
                    </span>
                    <span className="climb__mine">
                      <b className="c-good">{fmtPct(h.my_wr, 0)}</b>
                      <small className="muted">{h.my_games} игр</small>
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="muted small">Пока нет героев с 5+ играми и винрейтом от 50% на этой позиции в мете.</p>
            )}
          </div>
          {d.learn.length > 0 && (
            <div className="climb__col">
              <span className="label">
                <Ti icon={Trophy} />
                Стоит потренить (топ меты, мало игр)
              </span>
              <div className="climb__list">
                {d.learn.map((h) => (
                  <button key={h.hero} className="climb__item" onClick={() => openHero(h.hero)}>
                    <span className={`tier-badge tier--${h.tier}`}>{h.tier}</span>
                    <HeroIcon id={h.hero} size="sm" />
                    <span className="climb__who">
                      <b>{heroes?.byId.get(h.hero)?.name ?? `#${h.hero}`}</b>
                      <small className="muted">
                        мета <b className="c-good">{fmtPct(h.meta_wr)}</b>
                      </small>
                    </span>
                    <span className="climb__mine">
                      <small className="muted">{h.my_games ? `${h.my_games} игр` : 'новый'}</small>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function Overview({ s, onAnalyze }: { s: Stats; onAnalyze?: (id: number) => void }) {
  const heroes = useHeroes().data;
  const r = s.records;
  const wins = s.wins ?? 0;
  const losses = s.games - wins;
  const wrPct = s.wr != null ? Math.round(s.wr * 1000) / 10 : 50;
  const name = (h: number) => heroes?.byId.get(h)?.name ?? '';
  return (
    <div className="mys__over">
      <Stat icon={Gamepad2} label="Матчей" value={s.games.toLocaleString('ru')} sub={`${date(s.first)} – ${date(s.last)}`} />
      <Stat
        icon={Trophy}
        label="Победы"
        value={fmtPct(s.wr ?? null)}
        sub={`${wins} – ${losses}`}
        cls={wrCls(s.wr ?? null)}
        bar={wrPct}
      />
      {r && <Stat icon={Clock} label="Средняя игра" value={`${r.avg_minutes} мин`} sub="длительность матча" />}
      {r && <Stat icon={Flame} label="Лучшая серия" value={`${r.win_streak} побед`} sub={`худшая — ${r.loss_streak} поражений`} />}
      {r && (
        <Stat
          icon={Swords}
          label="Рекорд убийств"
          value={String(r.kills.value)}
          sub={name(r.kills.hero)}
          hero={r.kills.hero}
          onClick={onAnalyze ? () => onAnalyze(r.kills.match) : undefined}
        />
      )}
      {r && (
        <Stat
          icon={Activity}
          label="Самая долгая"
          value={`${r.longest.minutes} мин`}
          sub={`${name(r.longest.hero)} · ${r.longest.win ? 'победа' : 'поражение'}`}
          hero={r.longest.hero}
          onClick={onAnalyze ? () => onAnalyze(r.longest.match) : undefined}
        />
      )}
    </div>
  );
}

function Stat({
  icon,
  label,
  value,
  sub,
  cls,
  bar,
  hero,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  sub?: string;
  cls?: string;
  bar?: number;
  hero?: number;
  onClick?: () => void;
}) {
  return (
    <div
      className={`mys__stat glass glass--inset ${onClick ? 'is-link' : ''}`}
      onClick={onClick}
      title={onClick ? 'Открыть разбор этого матча' : undefined}
    >
      <span className="mys__label">
        <Ti icon={icon} />
        {label}
      </span>
      <div className="mys__stat-val">
        <b className={cls}>{value}</b>
        {hero != null && <HeroIcon id={hero} size="sm" />}
      </div>
      {bar != null && (
        <div className="mys__wrbar" aria-hidden>
          <i style={{ transform: `scaleX(${Math.min(100, Math.max(0, bar)) / 100})` }} />
        </div>
      )}
      {sub && <span className="muted small">{sub}</span>}
    </div>
  );
}

function HeroesTable({ rows, base }: { rows: HeroRow[]; base: number }) {
  const heroes = useHeroes().data;
  const openHero = useUi((s) => s.openHero);
  const [sort, setSort] = useState<SortKey>('games');
  const [filter, setFilter] = useState('');
  const [all, setAll] = useState(false);
  const sorted = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const r = rows.filter((x) => {
      if (!q) return true;
      const h = heroes?.byId.get(x.hero);
      return (
        h?.name.toLowerCase().includes(q) ||
        h?.ru.some((alias) => alias.toLowerCase().includes(q)) ||
        String(x.hero) === q
      );
    });
    r.sort((a, b) => ((b[sort] as number | null) ?? -1) - ((a[sort] as number | null) ?? -1));
    return r;
  }, [rows, sort, filter, heroes]);
  const shown = all || filter.trim() ? sorted : sorted.slice(0, 15);
  const maxGames = Math.max(1, ...rows.map((r) => r.games));
  const th = (key: SortKey, text: string, title?: string) => (
    <th className={`is-sortable ${sort === key ? 'is-sorted' : ''}`} aria-sort={sort === key ? 'descending' : undefined}>
      <button className="sort-label" onClick={() => setSort(key)} title={title}>{text} {sort === key && <Download size={11} />}</button>
    </th>
  );
  return (
    <section className="mys__card glass glass--inset">
      <div className="mys__card-head">
        <h3 className="section-title">
          <Ti icon={Shield} />
          Герои · {rows.length}
        </h3>
        <div className="mys__filter">
          <Ti icon={Search} />
          <input
            className="input"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Найти героя…"
          />
        </div>
      </div>
      <div className="table-wrap">
        <table className="table mys__heroes">
          <thead>
            <tr>
              <th>Герой</th>
              {th('games', 'Матчи')}
              {th('wr', 'Победы')}
              {th('kda', 'KDA', 'Убийства + помощь на смерть; рядом — средние у/с/п')}
              {th('recent_games', '30 дней', 'Матчи и винрейт за последние 30 дней')}
              <th title="Винрейт за 30 дней против более раннего">Тренд</th>
              <th>Длина</th>
              {th('last', 'Последний')}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.hero} onClick={() => openHero(r.hero)}>
                <td className="table__hero">
                  <span className="mys__hero">
                    <HeroIcon id={r.hero} size="sm" />
                    {heroes?.byId.get(r.hero)?.name}
                  </span>
                </td>
                <td>
                  <span className="mys__bar">
                    <i style={{ width: `${(r.games / maxGames) * 100}%` }} />
                    <span>{r.games}</span>
                  </span>
                </td>
                <td>
                  <span className="mys__wr-cell">
                    <b className={wrCls(r.wr, base)}>{fmtPct(r.wr)}</b>
                    <span className="mys__mini-track" aria-hidden>
                      <i className={wrCls(r.wr, base)} style={{ width: `${Math.min(100, Math.max(0, (r.wr ?? 0.5) * 100))}%` }} />
                    </span>
                  </span>
                </td>
                <td>
                  <b>{r.kda.toFixed(2)}</b>
                  <small className="muted">
                    {' '}
                    {r.k}/{r.d}/{r.a}
                  </small>
                </td>
                <td>
                  {r.recent_games ? (
                    <>
                      {r.recent_games} <small className={wrCls(r.recent_wr, base)}>{fmtPct(r.recent_wr, 0)}</small>
                    </>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td className={r.trend == null ? 'muted' : r.trend >= 0 ? 'c-good' : 'c-bad'}>
                  {r.trend == null ? '—' : `${r.trend >= 0 ? '▲' : '▼'} ${Math.abs(r.trend * 100).toFixed(0)}%`}
                </td>
                <td className="muted">{r.minutes} мин</td>
                <td className="muted">{ago(r.last)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!filter.trim() && rows.length > 15 && (
        <button className="btn btn--sm btn--ghost" onClick={() => setAll((v) => !v)}>
          {all ? 'Свернуть до 15' : `Показать всех (${rows.length})`}
        </button>
      )}
    </section>
  );
}

/** Win rate by hour: a column per hour, its height the games, its colour the win rate. */
function When({ w, base }: { w: NonNullable<Stats['when']>; base: number }) {
  const max = Math.max(1, ...w.hours.map((h) => h.games));
  return (
    <section className="mys__card glass glass--inset">
      <h3 className="section-title">
        <Ti icon={Clock} />
        Когда ты играешь
      </h3>
      <div className="mys__hours">
        {w.hours.map((h) => (
          <span
            key={h.hour}
            className={`mys__hour ${h.games >= 8 ? wrCls(h.wr, base) : 'muted'}`}
            title={`${h.hour}:00–${h.hour + 1}:00 · ${h.games} матчей${h.wr != null ? ` · ${fmtPct(h.wr)} побед` : ''}`}
          >
            <i style={{ height: `${Math.max(4, (h.games / max) * 100)}%` }} />
          </span>
        ))}
      </div>
      <div className="mys__hours-axis muted small">
        <span>00:00</span>
        <span>06:00</span>
        <span>12:00</span>
        <span>18:00</span>
        <span>24:00</span>
      </div>
      <div className="mys__days">
        {w.days.map((d) => {
          const cls = d.games >= 8 ? wrCls(d.wr, base) : 'muted';
          return (
            <span key={d.day} className={`mys__day ${cls}`} title={`${d.games} матчей`}>
              <small className="muted">{d.day}</small>
              <b className={cls}>{d.games ? fmtPct(d.wr, 0) : '—'}</b>
            </span>
          );
        })}
      </div>
      <table className="table mys__mini">
        <tbody>
          {w.blocks.map((b) => (
            <MiniRow key={b.label} label={b.label} r={b} base={base} />
          ))}
          {w.lengths.map((b) => (
            <MiniRow key={b.label} label={`игра ${b.label}`} r={b} base={base} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Tilt({ t, base }: { t: NonNullable<Stats['tilt']>; base: number }) {
  const lbl = (n: number, one: string, many: string) => (n >= 3 ? `после 3+ ${many}` : n === 2 ? `после 2 ${many}` : `после ${one}`);
  return (
    <section className="mys__card glass glass--inset">
      <h3 className="section-title">
        <Ti icon={Flame} />
        Серии и тильт
      </h3>
      <table className="table mys__mini">
        <thead>
          <tr>
            <th>Следующая игра</th>
            <th>Матчи</th>
            <th>Победы</th>
          </tr>
        </thead>
        <tbody>
          {t.after_loss.map((r) => (
            <MiniRow key={`l${r.streak}`} label={lbl(r.streak, 'поражения', 'поражений')} r={r} base={base} />
          ))}
          {t.after_win.map((r) => (
            <MiniRow key={`w${r.streak}`} label={lbl(r.streak, 'победы', 'побед')} r={r} base={base} />
          ))}
          {t.session.map((r) => (
            <MiniRow key={`s${r.game}`} label={r.game >= 4 ? '4-я и дальше за сессию' : `${r.game}-я за сессию`} r={r} base={base} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Matchups({ m, base }: { m: NonNullable<Stats['matchups']>; base: number }) {
  const heroes = useHeroes().data;
  const openHero = useUi((s) => s.openHero);
  const [side, setSide] = useState<'foes' | 'allies'>('foes');
  const list = (rows: (Row & { hero: number })[]) =>
    rows.map((r) => (
      <li key={r.hero} className="is-clickable" onClick={() => openHero(r.hero)}>
        <HeroIcon id={r.hero} size="sm" />
        <span>{heroes?.byId.get(r.hero)?.name}</span>
        <b className={wrCls(r.wr, base)}>{fmtPct(r.wr, 0)}</b>
        <small className="muted">{r.games}</small>
      </li>
    ));
  if (!m.hard.length && !m.easy.length && !m.with_best.length && !m.with_worst.length) return null;
  return (
    <section className="mys__card glass glass--inset">
      <div className="mys__card-head">
        <h3 className="section-title">
          <Ti icon={side === 'foes' ? Swords : HeartHandshake} />
          Матчапы
        </h3>
        <Segmented
          small
          value={side}
          onChange={setSide}
          options={[
            { value: 'foes', label: 'Враги' },
            { value: 'allies', label: 'Союзники' },
          ]}
        />
      </div>
      <div className="mys__mu">
        {side === 'foes' ? (
          <>
            <div>
              <span className="mys__label">Тяжело против</span>
              <ul>{list(m.hard.slice(0, 6))}</ul>
            </div>
            <div>
              <span className="mys__label">Легко против</span>
              <ul>{list(m.easy.slice(0, 6))}</ul>
            </div>
          </>
        ) : (
          <>
            <div>
              <span className="mys__label">Лучше всего с</span>
              <ul>{list(m.with_best.slice(0, 6))}</ul>
            </div>
            <div>
              <span className="mys__label">Тяжело вместе с</span>
              <ul>{list(m.with_worst.slice(0, 6))}</ul>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function Party({ p, base, hasPeers }: { p: NonNullable<Stats['party']>; base: number; hasPeers: boolean }) {
  const setNav = useNav((s) => s.set);
  const tot = (p.solo.games || 0) + (p.party.games || 0) || 1;
  const soloPct = Math.round((p.solo.games / tot) * 100);
  const openPeer = (id: number) => setNav({ profileTab: 'search', playerQuery: String(id) });
  return (
    <section className="mys__card glass glass--inset">
      <h3 className="section-title">
        <Ti icon={Users} />
        Соло и пати
      </h3>
      <div className="mys__split">
        <div className="mys__split-nums">
          <span>
            Соло: <b>{p.solo.games}</b> · <b className={wrCls(p.solo.wr, base)}>{fmtPct(p.solo.wr)}</b>
          </span>
          <span>
            Пати: <b>{p.party.games}</b> · <b className={wrCls(p.party.wr, base)}>{fmtPct(p.party.wr)}</b>
          </span>
        </div>
        <div className="mys__split-bar" title={`Соло ${soloPct}% · Пати ${100 - soloPct}%`}>
          <i style={{ width: `${soloPct}%` }} />
        </div>
      </div>
      {p.peers.length ? (
        <table className="table mys__mini">
          <thead>
            <tr>
              <th>С кем играешь</th>
              <th>Матчи</th>
              <th>Победы</th>
            </tr>
          </thead>
          <tbody>
            {p.peers.map((x) => (
              <MiniRow
                key={x.account_id}
                label={x.name ?? String(x.account_id)}
                r={x}
                base={base}
                onClick={() => openPeer(x.account_id)}
              />
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted small">{hasPeers ? 'Нет игроков, с кем сыграно 3+ матча.' : 'Список тиммейтов появится после «Обновить историю».'}</p>
      )}
    </section>
  );
}

function MiniRow({ label, r, base, onClick }: { label: string; r: Row; base: number; onClick?: () => void }) {
  const cls = r.games >= 8 ? wrCls(r.wr, base) : 'muted';
  return (
    <tr className={onClick ? 'is-clickable' : undefined} onClick={onClick} title={onClick ? 'Открыть профиль игрока' : undefined}>
      <td className="table__hero">{label}</td>
      <td>{r.games}</td>
      <td>
        <span className="mys__wr-cell">
          <b className={cls}>{r.games ? fmtPct(r.wr) : '—'}</b>
          {r.games > 0 && r.wr != null && (
            <span className="mys__mini-track" aria-hidden>
              <i className={cls} style={{ width: `${Math.min(100, Math.max(0, r.wr * 100))}%` }} />
            </span>
          )}
        </span>
      </td>
    </tr>
  );
}

interface RatingRow {
  match: number;
  t: number | null;
  hero: number;
  rating: number;
  win: boolean | null;
  tag?: 'ruiner' | 'weakest' | 'mvp' | 'unlucky' | 'carried' | null;
  parsed: boolean;
}

/** My rating of «Кто заруинил» over the games: smooth area curve + clickable match dots. */
function Ratings({ onAnalyze }: { onAnalyze?: (id: number) => void }) {
  const qc = useQueryClient();
  const heroes = useHeroes().data;
  const q = useQuery({ queryKey: ['me', 'ratings'], queryFn: () => api<{ matches: RatingRow[]; backfill: number }>('/me/ratings') });
  const fill = useMutation({
    mutationFn: async () => {
      let job = await api<{ id: string; status: string; log: string[]; error: string | null }>('/me/ratings/backfill', { method: 'POST' });
      while (job.status === 'running') {
        await new Promise((r) => setTimeout(r, 1500));
        job = await api(`/jobs/${job.id}`);
        qc.invalidateQueries({ queryKey: ['me', 'ratings'] });
      }
      if (job.status === 'failed') throw new Error(job.error ?? 'не получилось');
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['me', 'ratings'] }),
  });
  const rows = (q.data?.matches ?? []).slice(-50);
  const W = 640;
  const H = 120;
  const x = (i: number) => (rows.length < 2 ? W / 2 : 10 + (i / (rows.length - 1)) * (W - 20));
  const y = (r: number) => H - 8 - (r / 100) * (H - 16);
  const avg = rows.length ? Math.round(rows.reduce((a, r) => a + r.rating, 0) / rows.length) : null;
  const ruined = rows.filter((r) => r.tag === 'ruiner').length;
  const mvp = rows.filter((r) => r.tag === 'mvp').length;
  const linePts = rows.map((r, i) => `${x(i)},${y(r.rating)}`).join(' ');
  const areaPts = rows.length > 1 ? `${x(0)},${H - 8} ${linePts} ${x(rows.length - 1)},${H - 8}` : '';
  return (
    <section className="mys__card glass glass--inset">
      <div className="mys__card-head">
        <h3 className="section-title">
          <Ti icon={Activity} />
          Твой рейтинг по играм · «Кто заруинил»
        </h3>
        <button className="btn btn--sm" disabled={fill.isPending} onClick={() => fill.mutate()}>
          {fill.isPending ? 'Разбираю матчи…' : `Посчитать последние ${q.data?.backfill ?? 20}`}
        </button>
      </div>
      {rows.length ? (
        <>
          <div className="mys__rating-pills">
            <span className="pill">Средний: <b>{avg}</b></span>
            <span className="pill">Матчей: <b>{rows.length}</b></span>
            <span className="pill">MVP: <b className="c-good">{mvp}</b></span>
            <span className="pill">Заруинил: <b className={ruined ? 'c-bad' : ''}>{ruined}</b></span>
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} className="mys__rating" preserveAspectRatio="none" role="img" aria-label="Рейтинг по матчам">
            <defs>
              <linearGradient id="mys-rating-grad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--accent, #7aa8ff)" stopOpacity="0.34" />
                <stop offset="100%" stopColor="var(--accent, #7aa8ff)" stopOpacity="0" />
              </linearGradient>
            </defs>
            <line x1="0" x2={W} y1={y(50)} y2={y(50)} className="mys__rating-mid" />
            {areaPts && <polygon points={areaPts} fill="url(#mys-rating-grad)" />}
            <polyline points={linePts} className="mys__rating-line" />
            {rows.map((r, i) => (
              <circle
                key={r.match}
                cx={x(i)}
                cy={y(r.rating)}
                r={r.tag === 'ruiner' || r.tag === 'mvp' ? 5 : 3.5}
                className={`mys__rating-dot ${r.win ? 'is-win' : 'is-loss'} ${r.tag ? `is-${r.tag}` : ''}`}
                onClick={() => onAnalyze?.(r.match)}
              >
                <title>
                  {`${heroes?.byId.get(r.hero)?.name ?? ''} · ${r.rating} · ${r.win ? 'победа' : 'поражение'}${r.tag === 'ruiner' ? ' · заруинил' : r.tag === 'mvp' ? ' · MVP' : ''}${r.parsed ? '' : ' · без разбора записи'}`}
                </title>
              </circle>
            ))}
          </svg>
        </>
      ) : (
        <p className="muted small">После каждой игры программа сама разбирает матч и записывает сюда твой рейтинг. Можно посчитать и прошлые.</p>
      )}
      {fill.error && <ErrorBox error={fill.error} />}
    </section>
  );
}
