import type { DraftRequest, Term } from '../api/types';

export function validCandidates(ids: number[], req: DraftRequest): number[] {
  if (req.allies.length >= 5) return [];
  const taken = new Set([...req.allies, ...req.enemies, ...req.bans]);
  return ids.filter(id => !taken.has(id));
}

export function selectCandidate(ids: number[], hero: number): number[] {
  if (ids.includes(hero)) return ids.filter(id => id !== hero);
  return ids.length < 2 ? [...ids, hero] : ids;
}

export function comparisonWinner(left: number, right: number): 0 | 1 | null {
  const diff = Number((left * 100).toFixed(1)) - Number((right * 100).toFixed(1));
  return diff > 0 ? 0 : diff < 0 ? 1 : null;
}

/** Add this group's log-odds to the current draft alone, then convert to percentage points. */
export function factorChange(terms: Pick<Term, 'kind' | 'value'>[], kind: 'synergy' | 'counter' | 'comfort', base: number) {
  const group = terms.filter(t => t.kind === kind);
  if (!group.length || !(base > 0 && base < 1)) return null;
  const value = group.reduce((sum, t) => sum + t.value, 0);
  return (1 / (1 + (1 - base) / base * Math.exp(-value)) - base) * 100;
}

export function personalRecord(record?: { games: number; wins: number }) {
  return record && record.games > 0 ? { wr: record.wins / record.games, games: record.games } : null;
}
