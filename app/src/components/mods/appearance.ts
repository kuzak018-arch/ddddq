/** A missing response (or cached data after an error) cannot establish that the game is clean. */
export function modIndicator(
  status: { dota: string | null; error: string | null; dota_clean?: boolean } | undefined,
  failed: boolean,
  active: number,
  other: number,
) {
  if (!status && !failed) return { tone: 'pending', text: 'Проверяю моды…' };
  if (failed || !status?.dota || status.error) return { tone: 'warn', text: 'Проверка недоступна' };
  if (other) return { tone: 'warn', text: `Сторонних VPK — ${other}` };
  if (active) return { tone: 'active', text: `Активных модов — ${active}` };
  return status.dota_clean
    ? { tone: 'ok', text: 'Моды не найдены' }
    : { tone: 'warn', text: 'Проверь файлы игры' };
}

/** Downloads can change a mod's position between page requests. Keep its first position. */
export function catalogRows<T extends { id: string }>({ pages }: {
  pages: { items: T[]; total: number; stale: boolean }[];
}) {
  const rows = new Map<string, T>();
  for (const page of pages) {
    for (const item of page.items) rows.set(item.id, item);
  }
  return { items: [...rows.values()], total: pages[pages.length - 1]?.total ?? 0, stale: pages.some((page) => page.stale) };
}
