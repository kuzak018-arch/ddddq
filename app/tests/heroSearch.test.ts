import assert from 'node:assert/strict';
import test from 'node:test';
import { heroResultIndex, heroSearchPlacement } from '../src/lib/heroSearch.ts';

const results = [1, 2, 3, 4, 5].map((id) => ({ id }));

test('hero search highlights the same available result that Enter selects', () => {
  const taken = new Set([1, 3, 5]);
  assert.equal(heroResultIndex(results, taken, 0), 1);
  assert.equal(heroResultIndex(results, taken, 1, 1), 3);
  assert.equal(heroResultIndex(results, taken, 3, -1), 1);
  assert.equal(heroResultIndex(results, taken, 3, 1), 3);
  assert.equal(heroResultIndex(results, taken, 1, -1), 1);
  assert.equal(heroResultIndex(results, taken, 4), 1);
  assert.equal(heroResultIndex([], taken, 0), -1);
  assert.equal(heroResultIndex(results, new Set([1, 2, 3, 4, 5]), 0), -1);
});

test('hero search fits a narrow field near the right edge and opens above low fields', () => {
  const low = heroSearchPlacement({ left: 860, top: 582, width: 184, bottom: 620 }, 1060, 700);
  assert.equal(low.bottom, 124);
  assert.equal(low.top, undefined);
  assert.equal(low.maxHeight, 420);
  assert.ok(low.width >= 260 && low.left + low.width <= 1052);
  const high = heroSearchPlacement({ left: 30, top: 42, width: 520, bottom: 80 }, 1060, 700);
  assert.equal(high.top, 86);
  assert.equal(high.left, 30);
  assert.equal(high.width, 520);
  const tiny = heroSearchPlacement({ left: -12, top: 118, width: 260, bottom: 150 }, 224, 252);
  assert.ok(tiny.left >= 8 && tiny.left + tiny.width <= 216);
  assert.ok((tiny.bottom ?? 0) + tiny.maxHeight <= 244);
});
