import assert from 'node:assert/strict';
import test from 'node:test';

import { readFileSync, readdirSync } from 'node:fs';
import { enemyCounters, enemyTags, matchCounterItems, ultimateBadge } from '../src/lib/counterItems.ts';

test('enemy plans are role aware, complement the summary and contain unique items', () => {
  const pa = { id: 44, key: 'phantom_assassin', name: 'Phantom Assassin' };
  assert.equal(enemyCounters(pa, 5)[0]?.item, 'ghost');
  const picks = enemyCounters(pa, 1, ['silver_edge']);
  assert.equal(picks[0]?.item, 'monkey_king_bar');
  assert.equal(picks.length, 1);
  assert.deepEqual(enemyCounters({ ...pa, key: 'phantom_lancer' }, 1)[0]?.item, 'mjollnir');
  assert.ok(enemyCounters({ ...pa, key: 'lion' }, 1).some(p => p.item === 'black_king_bar'));
  assert.deepEqual(enemyCounters({ ...pa, key: 'unknown' }, 1), []);
});

test('every shipped hero has a concrete response without retired items', () => {
  const retired = readFileSync(new URL('../../backend/drafter/data/constants.py', import.meta.url), 'utf8')
    .split('RETIRED_ITEMS = frozenset({')[1]!.split('})')[0]!;
  const keys = readdirSync(new URL('../../shared/hero-templates/', import.meta.url))
    .filter(x => x.endsWith('.jpg')).map(x => x.slice(0, -4));
  assert.ok(keys.length > 100);
  for (const key of [...keys, 'bex']) {
    for (const role of [1, 2, 3, 4, 5]) {
      const picks = enemyCounters({ id: 1, key, name: key }, role);
      assert.ok(picks.length >= 1 && picks.length <= 2, key);
      assert.equal(new Set(picks.map(p => p.item)).size, picks.length);
      assert.ok(picks.every(p => p.why && !retired.includes('"' + p.item + '"')), key);
    }
  }
});

test('ultimate badge keeps level order and only confirmed flags, no manual cooldown', () => {
  const ult = { ultimate: true, cooldown: '120 / 100 / 80', pierces: true, dispel: 'не развеивается' };
  const badge = ultimateBadge([{ ...ult, ultimate: false }, ult]);
  assert.equal(badge?.ability, ult);
  assert.equal(badge?.cooldown, '120/100/80 с');
  assert.deepEqual(badge?.flags, ['сквозь BKB', 'не развеивается']);
  assert.equal(ultimateBadge([]), null);
  assert.equal(ultimateBadge([{ ...ult, cooldown: null }])?.cooldown, null);
  assert.deepEqual(enemyTags('naga_siren', ['Carry'], []), ['Иллюзии', 'Керри']);
  assert.deepEqual(enemyTags('oracle', [], ['оглушение', 'оглушение']), ['Сейв', 'Контроль']);
});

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
