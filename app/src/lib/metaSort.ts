import type { MetaSource } from '../api/types';

export type SortKey = 'score' | 'wr' | 'pick_rate' | 'ban_share' | 'contest_rate' | 'trend_delta' | 'pos_wr';

export function visibleMetric(key: SortKey, source: MetaSource, pos: number | null): SortKey {
  if (key === 'contest_rate' && source !== 'pro') return 'score';
  if (key === 'pos_wr' && (!pos || source !== 'opendota')) return 'score';
  return key;
}

export function compareMetric(a: number | null | undefined, b: number | null | undefined, asc: boolean) {
  if (a == null || b == null) return Number(a == null) - Number(b == null);
  return asc ? a - b : b - a;
}

export function metaPeriods(days: number) {
  return [...new Set([7, days, 30])].sort((a, b) => a - b);
}
