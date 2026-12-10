import assert from 'node:assert/strict';
import test from 'node:test';

import { orderGuideItems, orderStatBuild } from '../src/lib/buildOrder.ts';

test('orderGuideItems keeps exact Dota guide order (Bottle -> Wand -> Null -> Arcane Boots -> Veil)', () => {
  const out = orderGuideItems([
    { key: 'bottle', name: 'Bottle', minute: null },
    { key: 'magic_wand', name: 'Magic Wand', minute: null },
    { key: 'null_talisman', name: 'Null Talisman', minute: null },
    { key: 'arcane_boots', name: 'Arcane Boots', minute: null },
    { key: 'veil_of_discord', name: 'Veil of Discord', minute: null },
  ]);
  assert.deepEqual(
    out.map((x) => x.key),
    ['bottle', 'magic_wand', 'null_talisman', 'arcane_boots', 'veil_of_discord'],
  );
});

test('orderGuideItems hoists Bottle before Arcane Boots even if boots were listed first', () => {
  const out = orderGuideItems([
    { key: 'arcane_boots', name: 'Arcane Boots', minute: null },
    { key: 'bottle', name: 'Bottle', minute: null },
    { key: 'witch_blade', name: 'Witch Blade', minute: null },
  ]);
  assert.deepEqual(
    out.map((x) => x.key),
    ['bottle', 'arcane_boots', 'witch_blade'],
  );
});

test('orderStatBuild places Bottle and Wand before Arcane Boots and core items by purchase minute', () => {
  const out = orderStatBuild({
    early: [
      { key: 'bottle', name: 'Bottle', minute: 2.0, share: 0.72 },
      { key: 'magic_wand', name: 'Magic Wand', minute: 4.0, share: 0.65 },
      { key: 'orb_of_corrosion', name: 'Orb', minute: 6.0, share: 0.15 },
    ],
    boots: { key: 'arcane_boots', name: 'Arcane Boots', minute: 8.5, share: 0.8 },
    core: [
      { key: 'veil_of_discord', name: 'Veil of Discord', minute: 11.0, share: 0.7 },
      { key: 'witch_blade', name: 'Witch Blade', minute: 15.0, share: 0.6 },
    ],
  });
  assert.deepEqual(
    out.map((x) => x.key),
    ['bottle', 'magic_wand', 'arcane_boots', 'veil_of_discord', 'witch_blade'],
  );
});

test('orderStatBuild keeps late Travel Boots after earlier core items', () => {
  const out = orderStatBuild({
    boots: { key: 'travel_boots', name: 'Boots of Travel', minute: 18.0, share: 0.5 },
    core: [
      { key: 'bottle', name: 'Bottle', minute: 2.0, share: 0.8 },
      { key: 'witch_blade', name: 'Witch Blade', minute: 12.0, share: 0.7 },
      { key: 'black_king_bar', name: 'Black King Bar', minute: 22.0, share: 0.6 },
    ],
  });
  assert.deepEqual(
    out.map((x) => x.key),
    ['bottle', 'witch_blade', 'travel_boots', 'black_king_bar'],
  );
});
