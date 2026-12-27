import { describe, expect, it } from 'vitest';
import { collectUniqueRings, formatRingLabel, normalizeRingCode } from '../ringFormat';

describe('ringFormat', () => {
  it('normalizes ring values by stripping leading R and uppercasing', () => {
    expect(normalizeRingCode('15')).toBe('15');
    expect(normalizeRingCode('R15')).toBe('15');
    expect(normalizeRingCode(' r15 ')).toBe('15');
    expect(normalizeRingCode('R20+')).toBe('20+');
    expect(normalizeRingCode('')).toBe('');
    expect(normalizeRingCode(null)).toBe('');
  });

  it('formats ring display labels consistently with R prefix', () => {
    expect(formatRingLabel('15')).toBe('R15');
    expect(formatRingLabel('R15')).toBe('R15');
    expect(formatRingLabel('r16')).toBe('R16');
    expect(formatRingLabel('R20+')).toBe('R20+');
  });

  it('deduplicates mixed 15/R15 ring entries and sorts numerically', () => {
    expect(collectUniqueRings(['15', 'R15', 'r14', '13', 'R17', '16', '15', '', undefined])).toEqual([
      '13',
      '14',
      '15',
      '16',
      '17',
    ]);
  });
});
