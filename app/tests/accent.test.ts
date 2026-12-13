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
  assert.equal(cobalt.ink, '#ffffff');
  assert.ok(APP_ACCENTS.length >= 8);
});
