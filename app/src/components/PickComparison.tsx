import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { api } from '../api/client';
import { useHeroes, useLane, useLaneOpponents } from '../api/hooks';
import type { DraftRequest, LaneOpponent, Suggestion, SuggestResponse } from '../api/types';
import { comparisonWinner, factorChange, personalRecord } from '../lib/pickComparison';
import { HeroSearch } from './HeroSearch';
import { fmtPct, fmtSigned, HeroIcon, plural } from './ui';

function Points({ value }: { value: number | null }) {
  if (value == null) return <>—</>;
  const rounded = Number(value.toFixed(1));
  return <span className={rounded > 0 ? 'c-good' : rounded < 0 ? 'c-bad' : ''}>
    {rounded ? fmtSigned(rounded) : '0'} п.п.
  </span>;
}

function LaneStrength({ hero, pos, opponent }: { hero: number; pos: number; opponent: LaneOpponent }) {
  const q = useLane(hero, pos, opponent.hero, opponent.pos, false);
  const lane = q.isPlaceholderData ? undefined : q.data;
  if (!lane || lane.off_lane || !lane.outcome?.enough) {
    return <>{q.isFetching || lane?.status === 'loading' ? 'Загрузка…' : 'Мало данных'}</>;
  }
  const o = lane.outcome;
  return <span title={`Победы ${fmtPct(o.win_share)}, ничьи ${fmtPct(o.draw_share)}, поражения ${fmtPct(o.loss_share)}. Всего линий — ${o.rated}`}>
    <Points value={o.edge * 100} />
  </span>;
}

function Pair({ req, rows, base, onPick }: {
  req: DraftRequest; rows: [Suggestion, Suggestion]; base: number; onPick: (id: number) => void;
}) {
  const heroes = useHeroes().data;
  const pos = req.pos ?? 1;
  const lanes = useLaneOpponents(pos, req.enemies, null);
  const opponents = lanes.data?.opponents.filter(o => o.on_lane) ?? [];
  const winner = comparisonWinner(rows[0].p_win, rows[1].p_win);
  const name = (id: number) => heroes?.byId.get(id)?.name ?? `#${id}`;
  const personal = rows.map(r => {
    const record = personalRecord(r.personal);
    if (!record) return null;
    return `${fmtPct(record.wr)} · ${record.games} ${plural(record.games, 'игра', 'игры', 'игр')}`;
  });
  const heading = (i: 0 | 1) => (
    <th scope="col" className={winner === i ? 'is-winner' : ''}>
      <span className="pick-pair__hero"><HeroIcon id={rows[i].hero} size="sm" />{name(rows[i].hero)}</span>
      <strong>{fmtPct(rows[i].p_win)}</strong> <Points value={rows[i].delta * 100} />
      {winner === i && <span className="pick-pair__leader">Выше шанс</span>}
    </th>
  );
  const take = (i: 0 | 1) => (
    <button type="button" className={`btn btn--sm ${winner === i ? 'btn--accent' : ''}`}
      aria-label={`Взять в драфт — ${name(rows[i].hero)}`} onClick={() => onPick(rows[i].hero)}>Взять в драфт</button>
  );
  const factors = [
    ['synergy', 'Синергия', req.allies.length],
    ['counter', 'Контрпики', req.enemies.length],
    ['comfort', 'Твой опыт', rows.some(r => r.terms.some(t => t.kind === 'comfort'))],
  ] as const;
  return (
    <table className="pick-pair" aria-label="Сравнение двух героев">
      <colgroup><col /><col className="pick-pair__label" /><col /></colgroup>
      <thead>
        <tr>
          {heading(0)}
          <th scope="col">Шанс победы<small>Сейчас {fmtPct(base)}</small></th>
          {heading(1)}
        </tr>
      </thead>
      <tbody>
        {factors.map(([kind, label, show]) => show ? (
          <tr key={kind}>
            <td><Points value={factorChange(rows[0].terms, kind, base)} /></td>
            <th scope="row" title="Влияние фактора на исходный шанс, если учитывать только его">{label}</th>
            <td><Points value={factorChange(rows[1].terms, kind, base)} /></td>
          </tr>
        ) : null)}
        {opponents.map(o => (
          <tr key={o.hero}>
            <td><LaneStrength hero={rows[0].hero} pos={pos} opponent={o} /></td>
            <th scope="row" title="Доля выигранных линий минус доля проигранных">Линия против {name(o.hero)}</th>
            <td><LaneStrength hero={rows[1].hero} pos={pos} opponent={o} /></td>
          </tr>
        ))}
        <tr>
          <td>{rows[0].composition || '—'}</td>
          <th scope="row">Что даёт команде</th>
          <td>{rows[1].composition || '—'}</td>
        </tr>
        {personal.some(Boolean) && <tr>
          <td>{personal[0] ?? '—'}</td>
          <th scope="row">Твой винрейт</th>
          <td>{personal[1] ?? '—'}</td>
        </tr>}
      </tbody>
      <tfoot>
        <tr>
          <td>{take(0)}</td>
          <td>Поз. {pos}</td>
          <td>{take(1)}</td>
        </tr>
      </tfoot>
    </table>
  );
}

export function PickComparison({ req, selected, onSelect, onReset, onPick }: {
  req: DraftRequest; selected: number[]; onSelect: (id: number) => void; onReset: () => void; onPick: (id: number) => void;
}) {
  const heroes = useHeroes().data;
  const anchor = useRef<HTMLElement>(null);
  const pair = selected.length === 2;
  const query = useQuery({
    queryKey: ['suggest', 'compare', req, selected],
    queryFn: () => api<SuggestResponse>('/draft/suggest', { body: { ...req, candidates: selected } }),
    enabled: pair,
    retry: false,
  });
  const results = query.data ? [...query.data.main, ...query.data.offrole] : [];
  const [a, b] = selected.map(id => results.find(r => r.hero === id));
  const first = selected[0]!;
  useEffect(() => {
    anchor.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [pair]);
  return (
    <section ref={anchor} className="pick-compare" aria-label="Сравнение пиков">
      <div className="pick-compare__head">
        <b>{pair ? 'Сравнение пиков' : 'С кем сравнить?'}</b>
        <button type="button" className="link-btn" onClick={onReset}>Сбросить сравнение</button>
      </div>
      {!pair ? <div className="pick-compare__search">
        <HeroIcon id={first} size="sm" />
        <b>{heroes?.byId.get(first)?.name}</b>
        <HeroSearch compact placeholder="Выбери второго героя…"
          unavailable={new Set([...req.allies, ...req.enemies, ...req.bans, first])}
          onPick={hero => onSelect(hero.id)} />
      </div> : query.isPending ? <p role="status">Сравниваю героев…</p>
        : query.data && a && b ? <Pair req={req} rows={[a, b]} base={query.data.p_win_now} onPick={onPick} />
        : <button type="button" className="link-btn" onClick={() => void query.refetch()}>Не удалось сравнить. Повторить</button>}
    </section>
  );
}
