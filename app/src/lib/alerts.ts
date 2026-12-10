/**
 * Pure, deterministic in-match alert timing engine for the floating «Над скиллами» widget (`w-alerts`).
 * Computes exact patch 7.42a spawn & pull windows directly from the monotonic match clock so alerts
 * never flicker, skip 0:00, jump backwards, or double-chime.
 */
import type { AlertEventKey } from '../state/ui';

export interface AlertPill {
  id: string;
  label: string;
  time: string;
  color: string;
  urgent?: boolean;
  /** Sort priority (lower = shown first). */
  priority: number;
}

export interface AlertInputs {
  clock: number;
  daytime: boolean | null;
  paused: boolean;
  tormentor?: {
    source: 'mark' | 'none';
    state: 'alive' | 'dead';
    in: number | null;
    side: 'radiant' | 'dire';
  } | null;
}

export function fmtMmss(s: number): string {
  const total = Math.round(Math.abs(s));
  return `${s < 0 ? '-' : ''}${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

interface PeriodicEvent {
  key: AlertEventKey;
  label: string;
  first: number;
  period: number;
  until: number | null;
  warnSec: number;
  urgentSec: number;
  nowSec: number;
  color: string;
}

// Patch 7.42a map timings (exact seconds)
const PERIODIC_EVENTS: PeriodicEvent[] = [
  { key: 'water', label: 'Руна воды', first: 120, period: 120, until: 240, warnSec: 18, urgentSec: 6, nowSec: 3, color: '#4fb3ff' },
  { key: 'power', label: 'Руна силы', first: 360, period: 120, until: null, warnSec: 18, urgentSec: 6, nowSec: 3, color: '#c77dff' },
  { key: 'bounty', label: 'Руны богатства', first: 0, period: 180, until: null, warnSec: 18, urgentSec: 6, nowSec: 3, color: '#f2c14e' },
  { key: 'wisdom', label: 'Руна мудрости', first: 420, period: 420, until: null, warnSec: 25, urgentSec: 8, nowSec: 4, color: '#7ee08a' },
  { key: 'lotus', label: 'Лотосы', first: 180, period: 180, until: null, warnSec: 18, urgentSec: 6, nowSec: 3, color: '#ff8fc8' },
];

// Patch 7.42a neutral tiers that unlock mid-match (Tier 1 unlocks at 0:00 — never spam at horn)
const NEUTRAL_UNLOCKS: { tier: number; at: number }[] = [
  { tier: 2, at: 15 * 60 },
  { tier: 3, at: 30 * 60 },
  { tier: 4, at: 50 * 60 },
];

export function computeAlerts(input: AlertInputs, allow: (k: AlertEventKey) => boolean): AlertPill[] {
  if (input.paused || !Number.isFinite(input.clock)) return [];
  const clock = input.clock;
  const out: AlertPill[] = [];

  // 1. Periodic map spawns (water, power, bounty, wisdom, lotus)
  for (const ev of PERIODIC_EVENTS) {
    if (!allow(ev.key)) continue;
    // Next upcoming spawn at or after clock
    let nextAt: number;
    if (clock <= ev.first) {
      nextAt = ev.first;
    } else {
      const k = Math.ceil((clock - ev.first) / ev.period);
      nextAt = ev.first + k * ev.period;
    }
    // Most recent spawn at or before clock (for the brief «сейчас!» window)
    let prevAt: number | null = null;
    if (clock >= ev.first) {
      const kPrev = Math.floor((clock - ev.first) / ev.period);
      prevAt = ev.first + kPrev * ev.period;
      if (ev.until != null && prevAt > ev.until) prevAt = null;
    }

    if (prevAt != null && clock - prevAt >= 0 && clock - prevAt <= ev.nowSec) {
      out.push({
        id: `${ev.key}-${prevAt}`,
        label: ev.label,
        time: 'сейчас!',
        color: ev.color,
        urgent: true,
        priority: 0,
      });
      continue;
    }

    if (ev.until != null && nextAt > ev.until) continue;
    const left = nextAt - clock;
    if (left > 0 && left <= ev.warnSec) {
      const leftSec = Math.ceil(left);
      out.push({
        id: `${ev.key}-${nextAt}`,
        label: ev.label,
        time: fmtMmss(leftSec),
        color: ev.color,
        urgent: leftSec <= ev.urgentSec,
        priority: leftSec <= ev.urgentSec ? 10 + leftSec : 30 + leftSec,
      });
    }
  }

  // 2. Day / Night transition (every 5:00 starting at 5:00)
  if (allow('night') && clock >= 60) {
    const nextFlip = (Math.floor(clock / 300) + 1) * 300;
    const left = nextFlip - clock;
    if (left > 0 && left <= 15) {
      const leftSec = Math.ceil(left);
      const flipIdx = Math.round(nextFlip / 300);
      const becomingNight = flipIdx % 2 === 1;
      out.push({
        id: `night-${nextFlip}`,
        label: becomingNight ? 'Скоро ночь' : 'Скоро день',
        time: fmtMmss(leftSec),
        color: '#9db4ff',
        urgent: leftSec <= 5,
        priority: 40 + leftSec,
      });
    }
  }

  // 3. Neutral tiers 2 / 3 / 4 (15:00, 30:00, 50:00 in 7.42a)
  if (allow('neutral')) {
    for (const nt of NEUTRAL_UNLOCKS) {
      const diff = nt.at - clock;
      if (diff > 0 && diff <= 20) {
        const leftSec = Math.ceil(diff);
        out.push({
          id: `nt-soon-${nt.tier}`,
          label: `Тир ${nt.tier} нейтралок`,
          time: fmtMmss(leftSec),
          color: '#59d7c8',
          urgent: leftSec <= 6,
          priority: 25 + leftSec,
        });
      } else if (diff <= 0 && diff >= -18) {
        out.push({
          id: `nt-open-${nt.tier}`,
          label: `Тир ${nt.tier} открыт`,
          time: 'бери',
          color: '#59d7c8',
          urgent: true,
          priority: 5,
        });
      }
    }
  }

  // 4. Tormentor (single source of truth from objectives — no duplicate 15:00 alert)
  if (allow('tormentor') && input.tormentor) {
    const torm = input.tormentor;
    if (torm.state === 'dead' && torm.in != null) {
      const leftSec = Math.ceil(torm.in);
      if (leftSec > 0 && leftSec <= 25) {
        const target = Math.round(clock + torm.in);
        const bucket = Math.round(target / 60);
        out.push({
          id: `torm-${bucket}`,
          label: `Терзатель (${torm.side === 'radiant' ? 'Свет' : 'Тьма'})`,
          time: fmtMmss(leftSec),
          color: '#ff8a8a',
          urgent: leftSec <= 8,
          priority: leftSec <= 8 ? 12 + leftSec : 32 + leftSec,
        });
      }
    } else if (torm.state === 'alive' && clock >= 15 * 60 && clock <= 15 * 60 + 5) {
      out.push({
        id: 'torm-15',
        label: 'Терзатель',
        time: 'вышел!',
        color: '#ff8a8a',
        urgent: true,
        priority: 3,
      });
    }
  }

  // 5. Camp stacking pull timing (1:40..35:00): warn :43..:52, active pull window :53..:55 -> «тяни!»
  if (allow('stack') && clock >= 100 && clock < 35 * 60) {
    const whole = Math.floor(clock);
    const minute = Math.floor(whole / 60);
    const sec = whole % 60;
    if (sec >= 43 && sec <= 55) {
      const pullNow = sec >= 53;
      const toPull = 53 - sec;
      out.push({
        id: `stack-${minute}`,
        label: 'Стак кемпа',
        time: pullNow ? 'тяни!' : fmtMmss(toPull),
        color: '#ffd166',
        urgent: sec >= 51,
        priority: pullNow ? 2 : 20 + toPull,
      });
    }
  }

  out.sort((a, b) => a.priority - b.priority);
  return out.slice(0, 3);
}
