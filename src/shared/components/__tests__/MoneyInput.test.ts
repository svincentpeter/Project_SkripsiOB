import { describe, expect, it } from 'vitest';
import { formatAutoNumeric, formatMoneyNumber } from '../MoneyInput';

describe('formatAutoNumeric', () => {
  it('formats positive integers with Indonesian thousand separators', () => {
    expect(formatAutoNumeric('1500000')).toEqual({ display: '1.500.000', numeric: 1500000, hasValue: true });
    expect(formatAutoNumeric('Rp 2.750.000')).toEqual({ display: '2.750.000', numeric: 2750000, hasValue: true });
    expect(formatAutoNumeric('')).toEqual({ display: '', numeric: 0, hasValue: false });
  });

  it('supports negative values only when allowNegative is enabled', () => {
    expect(formatAutoNumeric('-500000', { allowNegative: false })).toEqual({ display: '500.000', numeric: 500000, hasValue: true });
    expect(formatAutoNumeric('-500000', { allowNegative: true })).toEqual({ display: '-500.000', numeric: -500000, hasValue: true });
    expect(formatAutoNumeric('-', { allowNegative: true })).toEqual({ display: '-', numeric: 0, hasValue: false });
  });

  it('supports live Indonesian decimal formatting and international paste', () => {
    expect(formatAutoNumeric('677873,75', { allowDecimal: true })).toEqual({
      display: '677.873,75',
      numeric: 677873.75,
      hasValue: true,
    });
    expect(formatAutoNumeric('1250000,', { allowDecimal: true })).toEqual({
      display: '1.250.000,',
      numeric: 1250000,
      hasValue: true,
    });
    expect(formatAutoNumeric('123456.78', { allowDecimal: true })).toEqual({
      display: '123.456,78',
      numeric: 123456.78,
      hasValue: true,
    });
    expect(formatAutoNumeric('12.345.678,9012', { allowDecimal: true, maxDecimals: 2 })).toEqual({
      display: '12.345.678,90',
      numeric: 12345678.9,
      hasValue: true,
    });
  });

  it('formats numeric values cleanly for display', () => {
    expect(formatMoneyNumber(0)).toBe('');
    expect(formatMoneyNumber(0, { showZero: true })).toBe('0');
    expect(formatMoneyNumber(-1500000)).toBe('-1.500.000');
    expect(formatMoneyNumber(677873.75, { allowDecimal: true })).toBe('677.873,75');
  });
});
