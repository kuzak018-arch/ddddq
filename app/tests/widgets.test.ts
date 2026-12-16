import assert from 'node:assert/strict';
import test from 'node:test';

import { clampWidgetScale, WIDGET_KINDS, widgetResizeOrigin, widgetScaleOf, widgetTargetWidth } from '../src/lib/widgets.ts';

test('widgetTargetWidth keeps every widget strictly bounded across all scales', () => {
  for (const kind of WIDGET_KINDS) {
    for (const s of [0.2, 0.6, 0.85, 1, 1.3, 3.0]) {
      const w = widgetTargetWidth(kind, s);
      assert.ok(w >= 214 && w <= 620, `${kind} @ ${s} -> ${w}`);
    }
    assert.ok(widgetTargetWidth(kind, 1.3) >= widgetTargetWidth(kind, 0.6));
  }
});

test('invalid saved scale cannot send NaN to the native window', () => {
  for (const kind of WIDGET_KINDS) {
    assert.equal(widgetTargetWidth(kind, NaN), widgetTargetWidth(kind, 1));
  }
});

test('resize stays on a higher monitor and keeps the lower right edge fixed at fractional DPI', () => {
  const screen = { position: { x: -2560, y: -1440 }, size: { width: 2560, height: 1440 } };
  for (const dpi of [1, 1.25, 1.5]) {
    const old = { x: -310, y: -390, width: 300, height: 110 };
    const size = { width: Math.round(350 * dpi), height: Math.round(160 * dpi) };
    const origin = widgetResizeOrigin(old, size, screen, dpi);
    assert.equal(origin.y + size.height, -280);
    assert.equal(origin.x + size.width, -10);
    assert.deepEqual(widgetResizeOrigin({ ...origin, ...size }, old, screen, dpi), { x: old.x, y: old.y });
  }
});

test('resize keeps a free position, clamps the top of the current monitor and tolerates a disconnected monitor', () => {
  const screen = { position: { x: 100, y: 200 }, size: { width: 1440, height: 900 } };
  const old = { x: 127, y: 215, width: 300, height: 110 };
  const size = { width: 360, height: 140 };
  assert.deepEqual(widgetResizeOrigin(old, size, screen, 1), { x: 127, y: 200 });
  assert.deepEqual(widgetResizeOrigin(old, size, null, 1), { x: 127, y: 185 });
});

test('clampWidgetScale and widgetScaleOf resolve per-widget overrides and defaults', () => {
  assert.equal(clampWidgetScale(0.1), 0.6);
  assert.equal(clampWidgetScale(5), 1.3);
  assert.equal(widgetScaleOf({ widgetScale: 0.9, widgetScales: { timers: 0.75 } }, 'timers'), 0.75);
  assert.equal(widgetScaleOf({ widgetScale: 0.9 }, 'gold'), 0.9);
  assert.equal(widgetScaleOf(undefined, 'timers'), 0.85);
});
