import assert from 'node:assert/strict';
import test from 'node:test';
import { adjustMusic, musicVolumeAvailable, neutralPeriod, overlayPicks, secondsLeft } from '../src/lib/hud.ts';

test('overlay and collapsed pick respect the active pool, skip stale taken picks and never silently use off-pool heroes', () => {
  const rows = { main: [{ hero: 1, p_win: 0.6 }, { hero: 2, p_win: 0.5 }], offrole: [{ hero: 3, p_win: 0.55 }] };
  assert.deepEqual(overlayPicks(rows, [1], true, new Set([1])), []);
  assert.deepEqual(overlayPicks(rows, [2, 3], true, new Set()).map(r => r.hero), [3, 2]);
  assert.deepEqual(overlayPicks(rows, [], true, new Set([1])).map(r => r.hero), [2]);
  assert.deepEqual(overlayPicks(rows, [3], false, new Set()).map(r => r.hero), [1, 2]);
});

test('volume commands keep the last audible level through zero, mute and rapid wheel changes', () => {
  const active = { percent: 62, muted: false };
  const muted = adjustMusic(active, 0);
  assert.deepEqual(muted, { percent: 62, muted: true });
  assert.deepEqual(adjustMusic(muted, 'toggle'), active);
  assert.deepEqual(adjustMusic(adjustMusic(active, 24), 'toggle'), { percent: 24, muted: true });
  assert.deepEqual(adjustMusic(muted, 'up'), { percent: 5, muted: false });
  assert.deepEqual(adjustMusic(muted, 'down'), muted);
  assert.deepEqual(adjustMusic({ percent: 0, muted: false }, 'toggle'), { percent: 5, muted: false });
  assert.deepEqual(adjustMusic({ percent: 98, muted: false }, 'up'), { percent: 100, muted: false });
});

test('never offer master volume or unknown audio sessions as music', () => {
  for (const scope of ['system', 'none', undefined]) assert.equal(musicVolumeAvailable(scope, 0.7), false);
  assert.equal(musicVolumeAvailable('app', NaN), false);
  assert.equal(musicVolumeAvailable('app', 0), true);
});

test('timer does not announce a spawn half a second early and neutral rings use current tier durations', () => {
  assert.equal(secondsLeft(1, 0.95), 1);
  assert.equal(secondsLeft(0, 0.95), 0);
  assert.equal(secondsLeft(60, 1), 59);
  assert.equal(neutralPeriod(2), 900);
  assert.equal(neutralPeriod(3), 900);
  assert.equal(neutralPeriod(4), 1200);
  assert.equal(neutralPeriod(null), null);
});
