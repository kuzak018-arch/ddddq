/** Keep the highlighted option, keyboard navigation and Enter in sync as the draft changes. */
export function heroResultIndex(
  results: readonly { id: number }[],
  unavailable: ReadonlySet<number> | undefined,
  active: number,
  step: -1 | 0 | 1 = 0,
): number {
  const available = (i: number) => !unavailable?.has(results[i].id);
  if (step) {
    for (let i = active + step; i >= 0 && i < results.length; i += step) {
      if (available(i)) return i;
    }
  }
  for (let i = Math.max(0, active); i < results.length; i++) {
    if (available(i)) return i;
  }
  return results.findIndex((_, i) => available(i));
}

/** Anchor the portal by its nearest edge so shorter result sets still sit next to the field. */
export function heroSearchPlacement(
  field: Pick<DOMRect, 'left' | 'width' | 'top' | 'bottom'>,
  viewportWidth: number,
  viewportHeight: number,
) {
  const inset = 8;
  const gap = 6;
  const width = Math.min(Math.max(280, Math.round(field.width)), viewportWidth - inset * 2);
  const left = Math.max(inset, Math.min(Math.round(field.left), viewportWidth - width - inset));
  const above = Math.round(field.top) - gap - inset;
  const below = viewportHeight - Math.round(field.bottom) - gap - inset;
  const flip = below < 300 && above > below;
  return {
    left, width,
    top: flip ? undefined : Math.round(field.bottom) + gap,
    bottom: flip ? viewportHeight - Math.round(field.top) + gap : undefined,
    maxHeight: Math.max(0, Math.min(420, flip ? above : below)),
  };
}
