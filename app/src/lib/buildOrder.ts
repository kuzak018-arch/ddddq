/**
 * Pure item purchase ordering for the in-game overlay & Gold widget.
 *
 * Ensures realistic Dota 2 progression instead of blindly putting boots at index 0:
 * - Bottle is ALWAYS bought first (before Arcane Boots / Treads / Phase / Tranquils).
 * - When syncing a Dota 2 guide (`order`), preserves the exact author order from the guide.
 * - For statistical / top-game builds, merges essential early items (Bottle, Magic Wand, etc.)
 *   with boots and core items and orders them by real purchase timing with sane Dota defaults.
 */

export interface OrderableItem {
  key: string;
  name: string;
  minute: number | null;
  share?: number;
  top?: boolean;
}

const UPGRADED_BOOTS = new Set([
  'power_treads',
  'phase_boots',
  'arcane_boots',
  'tranquil_boots',
]);

const LATE_BOOTS = new Set([
  'travel_boots',
  'travel_boots_2',
  'guardian_greaves',
  'boots_of_bearing',
]);

const ESSENTIAL_EARLY_THRESHOLDS: Record<string, number> = {
  bottle: 0.30,
  magic_wand: 0.55,
  soul_ring: 0.45,
  null_talisman: 0.55,
  bracer: 0.55,
  wraith_band: 0.55,
  falcon_blade: 0.45,
  urn_of_shadows: 0.45,
};

/** Fallback purchase minutes when a source has no timing for an item. */
const DEFAULT_MINUTE: Record<string, number> = {
  bottle: 1.8,
  magic_wand: 3.5,
  boots: 4.2,
  bracer: 4.5,
  null_talisman: 4.5,
  wraith_band: 4.5,
  soul_ring: 5.5,
  urn_of_shadows: 6.5,
  falcon_blade: 6.5,
  tranquil_boots: 7.0,
  phase_boots: 7.2,
  power_treads: 7.5,
  arcane_boots: 8.0,
  hand_of_midas: 8.5,
  travel_boots: 18.0,
  guardian_greaves: 21.0,
  boots_of_bearing: 23.0,
  travel_boots_2: 34.0,
};

function effectiveMinute(item: OrderableItem, fallbackIdx: number): number {
  if (item.key === 'bottle') {
    // Bottle is always the opening mid purchase (~1:30–2:30), never after finished boots
    return item.minute != null && item.minute > 0 ? Math.min(item.minute, 2.5) : 1.8;
  }
  if (item.minute != null && item.minute > 0) return item.minute;
  if (item.key in DEFAULT_MINUTE) return DEFAULT_MINUTE[item.key]!;
  // Keep unspecified core items strictly after early items and upgraded boots, preserving order
  return 12 + fallbackIdx * 3;
}

/** Preserve author order from a Dota 2 guide while guaranteeing Bottle precedes upgraded boots. */
export function orderGuideItems<T extends OrderableItem>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const it of items) {
    if (!it?.key || seen.has(it.key)) continue;
    seen.add(it.key);
    out.push(it);
  }
  const bottleIdx = out.findIndex((x) => x.key === 'bottle');
  if (bottleIdx > 0) {
    const firstBoot = out.findIndex((x) => UPGRADED_BOOTS.has(x.key) || LATE_BOOTS.has(x.key));
    if (firstBoot >= 0 && bottleIdx > firstBoot) {
      const [b] = out.splice(bottleIdx, 1);
      out.splice(firstBoot, 0, b!);
    }
  }
  return out;
}

/** Merge early essentials, boots, and core from a statistical build in real purchase order. */
export function orderStatBuild<T extends OrderableItem>({
  early = [],
  boots = null,
  core = [],
}: {
  early?: T[];
  boots?: T | null;
  core?: T[];
}): T[] {
  const seen = new Set<string>();
  const combined: { item: T; idx: number }[] = [];
  const push = (it: T | null | undefined) => {
    if (!it?.key || seen.has(it.key)) return;
    seen.add(it.key);
    combined.push({ item: it, idx: combined.length });
  };

  // Pick high-confidence early items (always Bottle on mids, plus high-share Wand/Null/Bracer/etc.)
  for (const it of early) {
    const minShare = ESSENTIAL_EARLY_THRESHOLDS[it.key];
    if (minShare != null && (it.share ?? 1) >= minShare) {
      push(it);
    }
  }
  push(boots);
  for (const it of core) push(it);

  // Sort by effective purchase minute (stable tie-breaker by original position)
  combined.sort((a, b) => {
    const ma = effectiveMinute(a.item, a.idx);
    const mb = effectiveMinute(b.item, b.idx);
    if (Math.abs(ma - mb) > 0.05) return ma - mb;
    return a.idx - b.idx;
  });

  // Never let late boot upgrades (BoT / Greaves) jump ahead of early items when timings are missing
  return orderGuideItems(combined.map((x) => x.item));
}
