import assert from 'node:assert/strict';
import test from 'node:test';
import { comparisonWinner, factorChange, personalRecord, selectCandidate, validCandidates } from '../src/lib/pickComparison.ts';

test('only two distinct, free candidates survive board changes', () => {
  const pair = selectCandidate(selectCandidate([], 5), 7);
  assert.deepEqual(pair, [5, 7]);
  assert.deepEqual(selectCandidate(pair, 9), pair);
  assert.deepEqual(selectCandidate(pair, 5), [7]);
  const draft = { allies: [1], enemies: [7], bans: [9] };
  assert.deepEqual(validCandidates(pair, draft), [5]);
  assert.deepEqual(validCandidates([1, 9], draft), []);
  assert.deepEqual(validCandidates(pair, { ...draft, allies: [1, 2, 3, 4, 6] }), []);
});

test('winner follows displayed team win probability and ignores rounding ties', () => {
  assert.equal(comparisonWinner(.535, .498), 0);
  assert.equal(comparisonWinner(.42, .5), 1);
  assert.equal(comparisonWinner(.5011, .5012), null);
  assert.equal(comparisonWinner(.5, .5), null);
});

test('synergy and counter are isolated effects at the current base, not sums of rounded percentages', () => {
  const terms = [
    { kind: 'synergy' as const, value: Math.log(2) },
    { kind: 'synergy' as const, value: -Math.log(2) },
    { kind: 'counter' as const, value: -Math.log(3) },
    { kind: 'comfort' as const, value: .4 },
  ];
  assert.equal(factorChange(terms, 'synergy', .5), 0);
  assert.ok(Math.abs(factorChange(terms, 'counter', .75)! + 25) < 1e-8);
  assert.equal(factorChange([], 'synergy', .5), null);
  assert.equal(factorChange(terms, 'counter', 1), null);
});

test('no games differs from a measured zero percent', () => {
  assert.equal(personalRecord(undefined), null);
  assert.equal(personalRecord({ wins: 0, games: 0 }), null);
  assert.deepEqual(personalRecord({ wins: 0, games: 7 }), { wr: 0, games: 7 });
  assert.deepEqual(personalRecord({ wins: 6, games: 10 }), { wr: .6, games: 10 });
});
