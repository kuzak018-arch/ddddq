import assert from 'node:assert/strict';
import test from 'node:test';

import { clampWidgetScale, WIDGET_KINDS, widgetScaleOf, widgetTargetWidth } from '../src/lib/widgets.ts';

test('widgetTargetWidth keeps every widget strictly bounded across all scales', () => {
  for (const kind of WIDGET_KINDS) {
    for (const s of [0.2, 0.6, 0.85, 1, 1.3, 3.0]) {
      const w = widgetTargetWidth(kind, s);
      assert.ok(w >= 214 && w <= 620, `${kind} @ ${s} -> ${w}`);
    }
    assert.ok(widgetTargetWidth(kind, 1.3) >= widgetTargetWidth(kind, 0.6));
  }
});

test('clampWidgetScale and widgetScaleOf resolve per-widget overrides and defaults', () => {
  assert.equal(clampWidgetScale(0.1), 0.6);
  assert.equal(clampWidgetScale(5), 1.3);
  assert.equal(widgetScaleOf({ widgetScale: 0.9, widgetScales: { timers: 0.75 } }, 'timers'), 0.75);
  assert.equal(widgetScaleOf({ widgetScale: 0.9 }, 'gold'), 0.9);
  assert.equal(widgetScaleOf(undefined, 'timers'), 0.85);
});
