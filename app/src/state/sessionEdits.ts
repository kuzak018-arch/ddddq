export interface SessionDto {
  allies: (number | null)[];
  enemies: (number | null)[];
  bans: number[];
  side: 'radiant' | 'dire' | null;
  pos: number | null;
  comfort: boolean | null;
  my_hero: number | null;
  phase: 'idle' | 'draft' | 'game';
  rev: number;
  source: string;
}

type Board = Pick<SessionDto, 'allies' | 'enemies' | 'bans' | 'side' | 'pos' | 'comfort'>;

/** Reapply edits made while a session PUT was in flight to the acknowledged board. */
export function rebaseEdits(sent: Board, local: Board, newest: SessionDto, maxBans: number): SessionDto {
  const slots = (team: 'allies' | 'enemies') =>
    local[team].map((h, i) => h === sent[team][i] ? newest[team][i] : h);
  const moved = new Set([...local.allies.filter((h, i) => h !== sent.allies[i]),
    ...local.enemies.filter((h, i) => h !== sent.enemies[i]), ...local.bans.filter(h => !sent.bans.includes(h))]);
  const teamSlots = (team: 'allies' | 'enemies') => slots(team).map((h, i) =>
    moved.has(h) && local[team][i] !== h ? null : h);
  const allies = teamSlots('allies'), enemies = teamSlots('enemies');
  const bans = [...new Set([...newest.bans.filter(h => !sent.bans.includes(h) || local.bans.includes(h)),
    ...local.bans.filter(h => !sent.bans.includes(h))])].filter(h => !allies.includes(h) && !enemies.includes(h));
  return { ...newest, allies, enemies, bans: bans.slice(0, maxBans),
    pos: sent.pos === local.pos ? newest.pos : local.pos,
    comfort: sent.comfort === local.comfort ? newest.comfort : local.comfort,
    side: sent.side === local.side ? newest.side : local.side };
}
