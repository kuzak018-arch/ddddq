/**
 * Enemy-lineup counter-item recommendations: given the 1-5 enemy heroes in the current match
 * (by canonical Dota hero key) and the player's position, picks the top 3-4 highest-value
 * counter-items specifically tailored to THIS game's enemies.
 */

export interface HeroBrief {
  id: number;
  key: string;
  name: string;
}

export interface CounterRule {
  item: string;
  name: string;
  why: string;
  /** Preferred roles (1-5); still recommended on other roles when 2+ enemies match. */
  roles: number[];
  /** Hero keys (without npc_dota_hero_ prefix) directly countered by this item. */
  heroes: string[];
}

export interface CounterPick {
  item: string;
  name: string;
  why: string;
  targets: HeroBrief[];
  score: number;
}

export const COUNTER_RULES: CounterRule[] = [
  {
    item: 'silver_edge',
    name: 'Silver Edge',
    why: 'отключает ключевые пассивки',
    roles: [1, 2, 3],
    heroes: [
      'bristleback', 'phantom_assassin', 'spectre', 'huskar', 'shredder',
      'tidehunter', 'dragon_knight', 'viper', 'enchantress', 'medusa',
      'abaddon', 'skeleton_king', 'life_stealer', 'ursa', 'troll_warlord',
    ],
  },
  {
    item: 'nullifier',
    name: 'Nullifier',
    why: 'снимает сейвы, Ghost и баффы',
    roles: [1, 2, 3],
    heroes: [
      'necrolyte', 'pugna', 'windrunner', 'omniknight', 'ursa',
      'monkey_king', 'muerta', 'oracle', 'abaddon', 'dark_seer',
      'ember_spirit', 'dazzle', 'pugna',
    ],
  },
  {
    item: 'spirit_vessel',
    name: 'Spirit Vessel',
    why: 'режет огромный хил и реген',
    roles: [2, 3, 4, 5],
    heroes: [
      'alchemist', 'morphling', 'huskar', 'necrolyte', 'shredder',
      'wisp', 'bristleback', 'dragon_knight', 'life_stealer', 'pudge',
      'bloodseeker', 'abaddon', 'oracle', 'chen', 'enchantress', 'death_prophet',
    ],
  },
  {
    item: 'lotus_orb',
    name: 'Lotus Orb',
    why: 'отражает и развеивает направленные скиллы',
    roles: [3, 4, 5],
    heroes: [
      'bane', 'lion', 'shadow_shaman', 'doom_bringer', 'batrider',
      'bounty_hunter', 'slardar', 'skywrath_mage', 'silencer', 'spirit_breaker',
      'legion_commander', 'pudge', 'beastmaster', 'ogre_magi', 'lina',
    ],
  },
  {
    item: 'black_king_bar',
    name: 'Black King Bar',
    why: 'спасает от шквала магии и контроля',
    roles: [1, 2, 3],
    heroes: [
      'skywrath_mage', 'zuus', 'invoker', 'lion', 'shadow_shaman',
      'storm_spirit', 'leshrac', 'jakiro', 'earthshaker', 'sand_king',
      'disruptor', 'puck', 'tinker', 'lina', 'queenofpain', 'rubick', 'venomancer', 'bex',
    ],
  },
  {
    item: 'monkey_king_bar',
    name: 'Monkey King Bar',
    why: 'пробивает уклонение и промахи',
    roles: [1, 2, 3],
    heroes: [
      'phantom_assassin', 'windrunner', 'arc_warden', 'brewmaster',
      'troll_warlord', 'riki', 'hoodwink', 'tinker', 'keeper_of_the_light',
    ],
  },
  {
    item: 'force_staff',
    name: 'Force Staff',
    why: 'выводит из ловушек и привязок',
    roles: [3, 4, 5],
    heroes: [
      'riki', 'rattletrap', 'slark', 'ursa', 'life_stealer',
      'tusk', 'disruptor', 'mars', 'abyssal_underlord', 'skywrath_mage',
      'razor', 'viper', 'night_stalker',
    ],
  },
  {
    item: 'sphere',
    name: "Linken's Sphere",
    why: 'блокирует мгновенный инициаторский ульт',
    roles: [1, 2, 3],
    heroes: [
      'doom_bringer', 'batrider', 'legion_commander', 'beastmaster', 'bane',
      'spirit_breaker', 'bloodseeker', 'necrolyte', 'lina', 'pudge', 'morphling',
    ],
  },
  {
    item: 'orchid',
    name: 'Orchid / Bloodthorn',
    why: 'закрывает мобильных кастеров',
    roles: [1, 2, 3, 4],
    heroes: [
      'storm_spirit', 'puck', 'ember_spirit', 'void_spirit', 'queenofpain',
      'antimage', 'weaver', 'morphling', 'shredder', 'pangolier', 'slark', 'faceless_void',
    ],
  },
  {
    item: 'ghost',
    name: 'Ghost Scepter',
    why: 'сейв от мгновенного физ. урона',
    roles: [4, 5],
    heroes: [
      'phantom_assassin', 'ursa', 'clinkz', 'templar_assassin', 'sven',
      'juggernaut', 'legion_commander', 'riki', 'slardar', 'faceless_void', 'weaver',
    ],
  },
  {
    item: 'cyclone',
    name: "Eul's Scepter",
    why: 'снимает сало и сбивает инициацию',
    roles: [2, 3, 4, 5],
    heroes: [
      'axe', 'legion_commander', 'ursa', 'troll_warlord', 'abaddon',
      'skywrath_mage', 'death_prophet', 'silencer', 'puck', 'spirit_breaker', 'bloodseeker',
    ],
  },
  {
    item: 'pipe',
    name: 'Pipe of Insight',
    why: 'режет командный магический урон',
    roles: [3, 4, 5],
    heroes: [
      'zuus', 'leshrac', 'venomancer', 'sand_king', 'jakiro',
      'invoker', 'skywrath_mage', 'tinker', 'earthshaker', 'phoenix', 'disruptor', 'bex',
    ],
  },
];

/**
 * Pick top `limit` counter-items for the given enemy heroes and player role.
 * Never returns an item that matches 0 enemies.
 */
export function matchCounterItems(enemies: HeroBrief[], pos: number, limit = 3): CounterPick[] {
  if (!enemies.length) return [];
  const picks: CounterPick[] = [];
  for (const rule of COUNTER_RULES) {
    const set = new Set(rule.heroes);
    const targets = enemies.filter((e) => set.has(e.key));
    if (!targets.length) continue;
    const roleMatch = rule.roles.includes(pos);
    // Require either a role match or 2+ countered enemies so supports aren't told to buy MKB for 1 PA
    if (!roleMatch && targets.length < 2) continue;
    // BKB / Pipe need 2+ magic threats to avoid spamming them in every single match
    if ((rule.item === 'black_king_bar' || rule.item === 'pipe') && targets.length < 2) continue;
    const score = targets.length * 10 + (roleMatch ? 4 : 0) + (targets.length >= 3 ? 6 : 0);
    picks.push({ item: rule.item, name: rule.name, why: rule.why, targets, score });
  }
  return picks.sort((a, b) => b.score - a.score || b.targets.length - a.targets.length).slice(0, limit);
}
