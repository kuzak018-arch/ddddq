/** Keep the last nonzero level while muted so unmute restores it, even after dragging to zero. */
export interface MusicLevel {
  percent: number;
  muted: boolean;
}

export function musicVolumeAvailable(scope?: string, volume?: number): boolean {
  return scope === 'app' && volume != null && Number.isFinite(volume) && volume >= 0 && volume <= 1;
}

export function adjustMusic(level: MusicLevel, action: number | 'up' | 'down' | 'toggle'): MusicLevel {
  const audible = level.muted ? 0 : level.percent;
  if (action === 'toggle') return { percent: level.percent || 5, muted: audible > 0 };
  const next = typeof action === 'number' ? action : audible + (action === 'up' ? 5 : -5);
  const percent = Math.max(0, Math.min(100, Math.round(next)));
  return { percent: percent || level.percent, muted: percent === 0 };
}

export const secondsLeft = (seconds: number, elapsed: number) => Math.max(0, Math.ceil(seconds - elapsed));

/** Match backend/drafter/ingame.py NEUTRAL_TIERS (0, 15, 30 and 50 minutes). */
export function neutralPeriod(next: number | null): number | null {
  return next === 4 ? 1200 : next === 2 || next === 3 ? 900 : null;
}

/** React Query retains the previous suggestions while the draft is changing. */
export function overlayPicks<T extends { hero: number; p_win: number }>(
  data: { main: T[]; offrole: T[] } | undefined, pool: number[], onlyPool: boolean, taken: Set<number>,
): T[] {
  if (!data) return [];
  const rows = onlyPool && pool.length
    ? [...data.main, ...data.offrole].filter((r) => pool.includes(r.hero)).sort((a, b) => b.p_win - a.p_win)
    : data.main;
  return rows.filter((r) => !taken.has(r.hero)).slice(0, 5);
}
