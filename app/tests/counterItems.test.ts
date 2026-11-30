import assert from 'node:assert/strict';
import test from 'node:test';

import { matchCounterItems } from '../src/lib/counterItems.ts';

test('matchCounterItems prioritizes multi-enemy counter items by role', () => {
  const enemies = [
    { id: 99, key: 'bristleback', name: 'Bristleback' },
    { id: 44, key: 'phantom_assassin', name: 'Phantom Assassin' },
    { id: 36, key: 'necrolyte', name: 'Necrophos' },
    { id: 45, key: 'pugna', name: 'Pugna' },
    { id: 59, key: 'huskar', name: 'Huskar' },
  ];
  const corePicks = matchCounterItems(enemies, 1, 3);
  assert.ok(corePicks.length >= 2);
  assert.equal(corePicks[0]!.item, 'silver_edge');
  assert.equal(corePicks[0]!.targets.length, 3); // Bristleback, PA, Huskar

  // Support (pos 5) against heal-heavy lineup gets Spirit Vessel top
  const supPicks = matchCounterItems(enemies, 5, 3);
  assert.equal(supPicks[0]!.item, 'spirit_vessel');
  assert.ok(supPicks.every((p) => p.item !== 'monkey_king_bar'));
});

test('matchCounterItems returns empty for empty enemy list', () => {
  assert.deepEqual(matchCounterItems([], 1), []);
});
