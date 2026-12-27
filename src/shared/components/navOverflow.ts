/**
 * Priority+ navigation layout calculator.
 *
 * Returns how many leading navigation tabs fit completely within `availableWidth`
 * without clipping. When all tabs fit, no overflow ("Lainnya") trigger is needed
 * and the full count is returned. Otherwise, space is reserved for the overflow
 * trigger so every visible tab renders in full and the rest move into the menu.
 */
export function computeVisibleNavCount(
  tabWidths: readonly number[],
  availableWidth: number,
  gapPx: number,
  overflowTriggerWidth: number,
): number {
  const totalTabs = tabWidths.length;
  if (totalTabs === 0) return 0;
  if (availableWidth <= 0) return totalTabs;

  const totalWidthAll =
    tabWidths.reduce((sum, width) => sum + Math.max(0, width), 0) +
    gapPx * Math.max(0, totalTabs - 1);

  if (totalWidthAll <= availableWidth) {
    return totalTabs;
  }

  const budget = availableWidth - Math.max(0, overflowTriggerWidth) - gapPx;
  if (budget <= 0) {
    return 0;
  }

  let used = 0;
  let visibleCount = 0;

  for (let i = 0; i < totalTabs; i++) {
    const nextWidth = Math.max(0, tabWidths[i]);
    const needed = used + (visibleCount > 0 ? gapPx : 0) + nextWidth;
    if (needed <= budget) {
      used = needed;
      visibleCount += 1;
    } else {
      break;
    }
  }

  return visibleCount;
}
