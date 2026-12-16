import assert from 'node:assert/strict';
import test from 'node:test';

import { computeAlerts, fmtMmss } from '../src/lib/alerts.ts';

const allOn = () => true;

test('one alert identity per objective before and after the spawn, including pre-horn and pauses', () => {
  const at = (clock: number, paused = false) => computeAlerts({
    clock, paused, daytime: true,
    tormentor: { source: 'none', state: clock < 900 ? 'dead' : 'alive', in: clock < 900 ? 900 - clock : null, side: 'dire' },
  }, (k) => k === 'neutral' || k === 'tormentor').map(a => a.id).sort();
  assert.deepEqual(at(899.9), at(900));
  assert.deepEqual(at(899, true), []);
  assert.equal(computeAlerts({ clock: -0.5, paused: false, daytime: true }, allOn)[0]?.time, '0:01');
});

test('fmtMmss handles rounding boundaries without producing 0:00 at 59.6s', () => {
  assert.equal(fmtMmss(59.6), '1:00');
  assert.equal(fmtMmss(60), '1:00');
  assert.equal(fmtMmss(0), '0:00');
  assert.equal(fmtMmss(5.2), '0:05');
  assert.equal(fmtMmss(-12), '-0:12');
});

test('water rune alerts before 2:00 and 4:00, shows сейчас! at spawn, and stops after 4:03', () => {
  const pre = computeAlerts({ clock: 108, daytime: true, paused: false }, (k) => k === 'water');
  assert.equal(pre.length, 1);
  assert.equal(pre[0]!.label, 'Руна воды');
  assert.equal(pre[0]!.time, '0:12');
  assert.equal(pre[0]!.id, 'water-120');

  const now = computeAlerts({ clock: 121.2, daytime: true, paused: false }, (k) => k === 'water');
  assert.equal(now.length, 1);
  assert.equal(now[0]!.time, 'сейчас!');
  assert.equal(now[0]!.urgent, true);
  assert.equal(now[0]!.id, 'water-120');

  const late = computeAlerts({ clock: 350, daytime: true, paused: false }, (k) => k === 'water');
  assert.equal(late.length, 0);
});

test('camp stack counts down to :53 and holds тяни! through :53..:55 with stable minute id', () => {
  const warn = computeAlerts({ clock: 2 * 60 + 48, daytime: true, paused: false }, (k) => k === 'stack');
  assert.equal(warn.length, 1);
  assert.equal(warn[0]!.time, '0:05');
  assert.equal(warn[0]!.id, 'stack-2');

  for (const sec of [53, 54, 55]) {
    const pull = computeAlerts({ clock: 2 * 60 + sec, daytime: true, paused: false }, (k) => k === 'stack');
    assert.equal(pull.length, 1);
    assert.equal(pull[0]!.time, 'тяни!');
    assert.equal(pull[0]!.urgent, true);
    assert.equal(pull[0]!.id, 'stack-2');
  }

  const after = computeAlerts({ clock: 2 * 60 + 56, daytime: true, paused: false }, (k) => k === 'stack');
  assert.equal(after.length, 0);
});

test('neutral tier alert skips Tier 1 at 0:00 and fires cleanly for Tier 2 at 15:00', () => {
  assert.equal(computeAlerts({ clock: 5, daytime: true, paused: false }, (k) => k === 'neutral').length, 0);
  const pre = computeAlerts({ clock: 15 * 60 - 12, daytime: true, paused: false }, (k) => k === 'neutral');
  assert.equal(pre.length, 1);
  assert.equal(pre[0]!.label, 'Тир 2 нейтралок');
  const open = computeAlerts({ clock: 15 * 60 + 4, daytime: true, paused: false }, (k) => k === 'neutral');
  assert.equal(open.length, 1);
  assert.equal(open[0]!.time, 'бери');
});
