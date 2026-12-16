import assert from 'node:assert/strict';
import test from 'node:test';
import { compareMetric, metaPeriods, visibleMetric } from '../src/lib/metaSort.ts';

test('null statistics sort last in both directions, including negative trends', () => {
  for (const ascending of [false, true]) {
    assert.ok(compareMetric(-0.02, null, ascending) < 0);
    assert.ok(compareMetric(undefined, 0, ascending) > 0);
    assert.equal(compareMetric(null, undefined, ascending), 0);
    assert.equal(compareMetric(0.1, 0.2, ascending) < 0, ascending);
  }
});

test('hidden position and tournament columns cannot control the new table', () => {
  assert.equal(visibleMetric('pos_wr', 'opendota', null), 'score');
  assert.equal(visibleMetric('pos_wr', 'stratz', 3), 'score');
  assert.equal(visibleMetric('pos_wr', 'opendota', 3), 'pos_wr');
  assert.equal(visibleMetric('contest_rate', 'immortal', 1), 'score');
  assert.equal(visibleMetric('contest_rate', 'pro', null), 'contest_rate');
  assert.deepEqual(metaPeriods(7), [7, 30]);
  assert.deepEqual(metaPeriods(14), [7, 14, 30]);
  assert.deepEqual(metaPeriods(30), [7, 30]);
});
