import { describe, expect, it } from 'vitest';
import { computeVisibleNavCount } from '../navOverflow';

describe('computeVisibleNavCount', () => {
  it('shows all tabs when total width fits within available width', () => {
    const widths = [100, 110, 140, 100, 105];
    // total = 555 + 4 * 6 = 579
    expect(computeVisibleNavCount(widths, 579, 6, 100)).toBe(5);
    expect(computeVisibleNavCount(widths, 900, 6, 100)).toBe(5);
  });

  it('moves only non-fitting tail tabs to overflow when space is tight', () => {
    const widths = [100, 110, 140, 100, 105, 145, 130, 115, 105];
    // totalAll = 1050 + 8*6 = 1098
    // At availableWidth = 1050, budget for tabs = 1050 - 96 - 6 = 948
    // Cumulative with 6px gap:
    // 1: 100
    // 2: 216
    // 3: 362
    // 4: 468
    // 5: 579
    // 6: 730
    // 7: 866
    // 8: 987 (> 948) -> fits 7 tabs cleanly, 2 tabs go to "Lainnya"
    expect(computeVisibleNavCount(widths, 1050, 6, 96)).toBe(7);
  });

  it('never clips a tab even when available width is very narrow', () => {
    const widths = [100, 110, 140];
    // budget = 220 - 96 - 6 = 118 -> fits only 1 tab (100 <= 118, 100+6+110=216 > 118)
    expect(computeVisibleNavCount(widths, 220, 6, 96)).toBe(1);
  });

  it('returns 0 when even the first tab plus overflow button cannot fit', () => {
    const widths = [120, 110];
    // budget = 180 - 96 - 6 = 78 < 120
    expect(computeVisibleNavCount(widths, 180, 6, 96)).toBe(0);
  });

  it('returns 0 for empty tabs and falls back to all tabs when container width is unmeasured (<= 0)', () => {
    expect(computeVisibleNavCount([], 500, 6, 96)).toBe(0);
    expect(computeVisibleNavCount([100, 110], 0, 6, 96)).toBe(2);
  });

  it('handles single tab fitting or overflowing cleanly', () => {
    expect(computeVisibleNavCount([100], 100, 6, 96)).toBe(1);
    expect(computeVisibleNavCount([120], 100, 6, 96)).toBe(0);
  });
});
