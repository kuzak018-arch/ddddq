import assert from 'node:assert/strict';
import test from 'node:test';

import { APP_ACCENTS, computeAccentTokens, DEFAULT_ACCENT, hexToRgb, normalizeHex } from '../src/lib/accent.ts';

test('normalizeHex accepts 6-digit, 3-digit, and falls back safely', () => {
  assert.equal(normalizeHex('#4C8DFF'), '#4c8dff');
  assert.equal(normalizeHex('#abc'), '#aabbcc');
  assert.equal(normalizeHex('bad-color'), DEFAULT_ACCENT);
  assert.equal(normalizeHex(undefined), DEFAULT_ACCENT);
});

test('computeAccentTokens keeps bright colors readable in light theme and sets contrasting ink', () => {
  const darkSilver = computeAccentTokens('#dbe4f5', false);
  const lightSilver = computeAccentTokens('#dbe4f5', true);
  assert.equal(darkSilver.ink, '#10131c');
  // Light theme deepens very bright silver so text/pills stay legible on white glass
  const [dr] = hexToRgb(darkSilver.accent);
  const [lr] = hexToRgb(lightSilver.accent);
  assert.ok(lr < dr - 40, `expected light theme to deepen bright silver (${dr} -> ${lr})`);

  const cobalt = computeAccentTokens('#4c8dff', false);
  assert.equal(cobalt.accent, DEFAULT_ACCENT);
  assert.ok(APP_ACCENTS.length >= 8);
});

function luminance(hex: string) {
  const [r, g, b] = hexToRgb(hex).map(c => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('preset and custom colors contrast with the glass and their own labels', () => {
  for (const raw of [...APP_ACCENTS.map(a => a.hex), '#000', '#fff', '#0000ff', '#303030', '#777777']) {
    for (const light of [false, true]) {
      const { accent, ink } = computeAccentTokens(raw, light);
      for (const bg of [ink, light ? '#eef0f4' : '#202634']) {
        const [lo, hi] = [luminance(bg), luminance(accent)].sort((a, b) => a - b);
        assert.ok((hi + 0.05) / (lo + 0.05) >= 4.5, `${raw}: ${accent} on ${bg}`);
      }
    }
  }
});
