import assert from 'node:assert/strict';
import test from 'node:test';
import { rebaseEdits, type SessionDto } from '../src/state/sessionEdits.ts';
import { useDraft } from '../src/state/draft.ts';

const board: SessionDto = {
  allies: [1, null, null, null, null], enemies: Array(5).fill(null), bans: [5],
  side: null, pos: null, comfort: null, my_hero: null, phase: 'draft', rev: 1, source: '',
};

test('a queued undo survives the PUT while remote picks, phase and bans are kept', () => {
  const local = { ...board, allies: Array(5).fill(null), bans: [7] };
  const remote = { ...board, enemies: [2, null, null, null, null], phase: 'game' as const, bans: [5, 6], rev: 3 };
  const merged = rebaseEdits(board, local, remote, 16);
  assert.deepEqual(merged, { ...remote, allies: local.allies, bans: [6, 7] });
});

test('moving an enemy to an ally slot removes a concurrent ban on that hero', () => {
  const local = { ...board, allies: [1, 2, null, null, null] };
  assert.deepEqual(rebaseEdits(board, local, { ...board, bans: [2, 5] }, 16).bans, [5]);
});

test('continued picking on a full team keeps focus inside its five slots', () => {
  useDraft.getState().reset();
  for (let hero = 1; hero <= 6; hero++) useDraft.getState().place(hero);
  assert.deepEqual(useDraft.getState().allies, [1, 2, 3, 4, 6]);
  assert.equal(useDraft.getState().focus.index, 4);
});
