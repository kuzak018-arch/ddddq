/**
 * Honest personal «Утечки MMR» audit card (GET /me/audit): analyzes the player's own last
 * 50–150 ranked matches to expose real hero leaks, climbing heroes, death discipline,
 * early-vs-late winrate, and time-of-day winrate. Zero generic fluff.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { api } from '../api/client';
import { useUi } from '../state/ui';
import { Activity, TrendingDown, TrendingUp } from './glyphs';
import { Ti } from './Icons';
import { fmtPct, HeroIcon, Segmented } from './ui';

interface AuditHero {
  hero: number;
  name: string;
  games: number;
  wins: number;
  wr: number;
  net: number;
  mmr_est: number;
  avg_deaths: number;
  kda: number;
}

interface AuditBucket {
  key: string;
  label: string;
  games: number;
  wins: number;
  wr: number | null;
}

interface AuditData {
  available: boolean;
  reason?: string;
  games?: number;
  wins?: number;
  wr?: number;
  mmr_net_est?: number;
  avg_deaths_win?: number;
  avg_deaths_loss?: number;
  high_death_games?: number;
  high_death_wr?: number | null;
  solo?: { games: number; wr: number | null };
  party?: { games: number; wr: number | null };
  durations?: AuditBucket[];
  time_of_day?: AuditBucket[];
  climbers?: AuditHero[];
  leakers?: AuditHero[];
  leaks?: { kind: string; title: string; detail: string; severity: 'high' | 'mid' | 'low' | 'good' }[];
}

export function MmrAuditCard() {
  const [limit, setLimit] = useState<number>(80);
  const openHero = useUi((s) => s.openHero);
  const q = useQuery({
    queryKey: ['me', 'audit', limit],
    placeholderData: keepPreviousData,
    queryFn: () => api<AuditData>(`/me/audit?limit=${limit}`),
    staleTime: 60_000,
    retry: false,
  });

  const d = q.data;
  if (!d) return q.isError ? <button className="btn btn--sm" onClick={() => void q.refetch()}>Повторить загрузку аудита MMR</button> : null;

  return (
    <section className="mmr-audit glass glass--inset" aria-busy={q.isFetching}>
      <div className="mmr-audit__head">
        <div>
          <h3>
            <Ti icon={Activity} />
            Разбор ошибок и утечек MMR
          </h3>
          <p className="small muted">{q.isFetching ? 'Обновляю выборку…' : 'Рейтинговые матчи'}</p>
        </div>
        <Segmented
          small
          value={limit}
          onChange={setLimit}
          options={[
            { value: 50, label: '50 игр' },
            { value: 80, label: '80 игр' },
            { value: 150, label: '150 игр' },
          ]}
        />
      </div>

      {!d.available ? (
        <p className="muted small">{d.reason || 'Для разбора пока мало матчей.'}</p>
      ) : <>
      <div className="mmr-audit__kpis">
        <div className="mmr-kpi">
          <span>Счёт</span>
          <b>
            {d.wins}W–{(d.games ?? 0) - (d.wins ?? 0)}L
          </b>
          <small className="muted">из {d.games} игр</small>
        </div>
        <div className="mmr-kpi">
          <span>Винрейт</span>
          <b className={(d.wr ?? 0) >= 0.5 ? 'c-good' : 'c-bad'}>{fmtPct(d.wr ?? 0)}</b>
          <small className="muted">ранговые</small>
        </div>
        <div className="mmr-kpi">
          <span>Баланс MMR</span>
          <b className={(d.mmr_net_est ?? 0) >= 0 ? 'c-good' : 'c-bad'}>
            {(d.mmr_net_est ?? 0) >= 0 ? '+' : ''}
            {d.mmr_net_est}
          </b>
          <small className="muted">оценка (±25/игра)</small>
        </div>
        <div className="mmr-kpi">
          <span>Смерти в среднем</span>
          <b>
            <span className="c-good">{d.avg_deaths_win ?? '—'}</span> / <span className="c-bad">{d.avg_deaths_loss ?? '—'}</span>
          </b>
          <small className="muted">победы / поражения</small>
        </div>
      </div>

      {d.leaks && d.leaks.length > 0 && (
        <div className="mmr-audit__leaks">
          {d.leaks.map((l, i) => (
            <div key={i} className={`mmr-leak is-${l.severity}`}>
              <b>{l.title}</b>
              <p className="small muted">{l.detail}</p>
            </div>
          ))}
        </div>
      )}

      <div className="mmr-audit__cols">
        {d.climbers && d.climbers.length > 0 && (
          <div className="mmr-audit__col">
            <span className="label c-good">
              <Ti icon={TrendingUp} />
              Герои, на которых апаешь MMR
            </span>
            <ul className="mmr-audit__heroes">
              {d.climbers.map((h) => (
                <li key={h.hero}><button type="button" onClick={() => openHero(h.hero)}>
                  <HeroIcon id={h.hero} size="xs" />
                  <span className="mmr-audit__hname">{h.name}</span>
                  <small className="muted">
                    {h.wins}W–{h.games - h.wins}L ({Math.round(h.wr * 100)}%)
                  </small>
                  <b className="c-good">+{h.mmr_est}</b>
                </button></li>
              ))}
            </ul>
          </div>
        )}
        {d.leakers && d.leakers.length > 0 && (
          <div className="mmr-audit__col">
            <span className="label c-bad">
              <Ti icon={TrendingDown} />
              Герои, на которых сливаешь MMR
            </span>
            <ul className="mmr-audit__heroes">
              {d.leakers.map((h) => (
                <li key={h.hero}><button type="button" onClick={() => openHero(h.hero)}>
                  <HeroIcon id={h.hero} size="xs" />
                  <span className="mmr-audit__hname">{h.name}</span>
                  <small className="muted">
                    {h.wins}W–{h.games - h.wins}L ({Math.round(h.wr * 100)}%)
                  </small>
                  <b className="c-bad">{h.mmr_est}</b>
                </button></li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="mmr-audit__splits">
        {d.durations && (
          <div className="mmr-audit__strip">
            <span className="label">По длине катки</span>
            <div className="mmr-audit__pills">
              {d.durations.map((b) => (
                <span key={b.key} className="mmr-pill">
                  <small>{b.label}</small>
                  <b className={b.wr == null ? '' : b.wr >= 0.5 ? 'c-good' : 'c-bad'}>
                    {b.wr != null ? `${Math.round(b.wr * 100)}%` : '—'}
                  </b>
                  <small className="muted">({b.games})</small>
                </span>
              ))}
            </div>
          </div>
        )}
        {d.time_of_day && (
          <div className="mmr-audit__strip">
            <span className="label">По времени суток</span>
            <div className="mmr-audit__pills">
              {d.time_of_day.map((b) => (
                <span key={b.key} className="mmr-pill">
                  <small>{b.label}</small>
                  <b className={b.wr == null ? '' : b.wr >= 0.5 ? 'c-good' : 'c-bad'}>
                    {b.wr != null ? `${Math.round(b.wr * 100)}%` : '—'}
                  </b>
                  <small className="muted">({b.games})</small>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
      </>}
    </section>
  );
}
