import { describe, expect, it } from 'vitest';
import { formatProductSpecLine, formatTireDisplaySize, matchesProductQuery } from '../productMatcher';

const sampleProducts = [
  {
    id: '1',
    product_name: 'Bridgestone Ecopia EP150 185/65 R14',
    product_code: 'BRI-18565-14-0001',
    barcode: '8990000000001',
    brand: 'Bridgestone',
    motif: 'Ecopia EP150',
    product_size: '185/65 R14',
    ring: 'R14',
    product_year: 2025,
    category: 'BAN-MOBIL',
  },
  {
    id: '2',
    product_name: 'Accelera Eco-Plush 165/80 R13',
    product_code: 'ACC-16580-13-0005',
    brand: 'Accelera',
    motif: 'Eco-Plush',
    product_size: '165/80',
    ring: '13',
    product_year: 2024,
    category: 'BAN-MOBIL',
  },
  {
    id: '3',
    product_name: 'Accelera M/T-01 31x10.5 R15',
    product_code: 'ACC-31-15-0049',
    brand: 'Accelera',
    motif: 'M/T (Mud Terrain)',
    product_size: '31x10.5 R15',
    ring: '15',
    product_year: 2026,
    category: 'BAN-JEEP',
  },
  {
    id: '4',
    product_name: 'Swallow Jeep Service 7.50-16 8PR',
    product_code: 'SWA-75016-16-0060',
    brand: 'Swallow',
    motif: 'Jeep Service (bias)',
    product_size: '7.50-16',
    ring: '16',
    product_year: 2026,
    category: 'BAN-JEEP',
  },
  {
    id: '5',
    product_name: 'GT Radial Maxmiler Pro 195 R15C 8PR',
    product_code: 'GTR-195-15-0040',
    brand: 'GT',
    motif: 'Maxmiler Pro',
    product_size: '195 R15C',
    ring: '15',
    product_year: 2026,
    category: 'BAN-TRUCK',
  },
  {
    id: '6',
    product_name: 'Maxxis Bighorn MT-764 31x10.5 R15',
    product_code: 'MAX-31-15-0055',
    brand: 'Maxxis',
    motif: 'M/T (Mud Terrain)',
    product_size: '31x10.5 R15',
    ring: '15',
    product_year: 2026,
    category: 'BAN-JEEP',
  },
];

describe('productMatcher', () => {
  it('matches slash, space, hyphen, and compact size+ring formats', () => {
    expect(matchesProductQuery(sampleProducts[0], '185/65/14')).toBe(true);
    expect(matchesProductQuery(sampleProducts[0], '185 65 14')).toBe(true);
    expect(matchesProductQuery(sampleProducts[0], '185-65-14')).toBe(true);
    expect(matchesProductQuery(sampleProducts[0], '18565r14')).toBe(true);
    expect(matchesProductQuery(sampleProducts[0], '1856514')).toBe(true);
    expect(matchesProductQuery(sampleProducts[0], '8990000000001')).toBe(true);
  });

  it('matches prefix tokens across brand, motif, size, and year', () => {
    expect(matchesProductQuery(sampleProducts[0], 'bri eco 185')).toBe(true);
    expect(matchesProductQuery(sampleProducts[0], 'ecopia 2025')).toBe(true);
    expect(matchesProductQuery(sampleProducts[0], 'ecopia 25')).toBe(true);
    expect(matchesProductQuery(sampleProducts[0], 'dot25 185')).toBe(true);
    expect(matchesProductQuery(sampleProducts[1], 'acc 165/80/13')).toBe(true);
    expect(matchesProductQuery(sampleProducts[1], 'ecoplush')).toBe(true);
    expect(matchesProductQuery(sampleProducts[1], 'eco-plush')).toBe(true);
    expect(matchesProductQuery(sampleProducts[1], '185/65/14')).toBe(false);
  });

  it('matches flotation offroad, bias truck/jeep, and commercial single-width sizes', () => {
    expect(matchesProductQuery(sampleProducts[2], '31x10.5')).toBe(true);
    expect(matchesProductQuery(sampleProducts[2], '31x10.5r15')).toBe(true);
    expect(matchesProductQuery(sampleProducts[2], '31 10.5 15')).toBe(true);
    expect(matchesProductQuery(sampleProducts[2], '31/10.5/15')).toBe(true);
    expect(matchesProductQuery(sampleProducts[2], 'acc mt 31')).toBe(true);
    expect(matchesProductQuery(sampleProducts[2], 'm/t 31')).toBe(true);
    expect(matchesProductQuery(sampleProducts[2], 'm/t-01')).toBe(true);

    expect(matchesProductQuery(sampleProducts[3], '7.50-16')).toBe(true);
    expect(matchesProductQuery(sampleProducts[3], '7.50 16')).toBe(true);
    expect(matchesProductQuery(sampleProducts[3], '750 16')).toBe(true);
    expect(matchesProductQuery(sampleProducts[3], '75016')).toBe(true);
    expect(matchesProductQuery(sampleProducts[3], '750r16')).toBe(true);
    expect(matchesProductQuery(sampleProducts[3], 'swallow jeep 750')).toBe(true);

    expect(matchesProductQuery(sampleProducts[4], '195r15c')).toBe(true);
    expect(matchesProductQuery(sampleProducts[4], '195r15')).toBe(true);
    expect(matchesProductQuery(sampleProducts[4], '195/15')).toBe(true);
    expect(matchesProductQuery(sampleProducts[4], 'gt 195 8pr')).toBe(true);

    expect(matchesProductQuery(sampleProducts[5], 'mt764')).toBe(true);
    expect(matchesProductQuery(sampleProducts[5], 'mt-764')).toBe(true);
    expect(matchesProductQuery(sampleProducts[5], 'bighorn 31x10.5 2026')).toBe(true);
  });

  it('does not falsely match single-letter motif queries on unrelated products', () => {
    expect(matchesProductQuery(sampleProducts[0], 'm/t')).toBe(false);
    expect(matchesProductQuery(sampleProducts[1], 'm/t')).toBe(false);
  });

  it('formats spec line and tire display size cleanly without duplicating ring', () => {
    expect(formatProductSpecLine(sampleProducts[0])).toBe('Ukuran 185/65 · Ring R14');
    expect(formatProductSpecLine(sampleProducts[1])).toBe('Ukuran 165/80 · Ring R13');
    expect(formatTireDisplaySize(sampleProducts[0])).toBe('185/65 R14');
    expect(formatTireDisplaySize(sampleProducts[1])).toBe('165/80 R13');
    expect(formatTireDisplaySize(sampleProducts[2])).toBe('31x10.5 R15');
    expect(formatTireDisplaySize(sampleProducts[3])).toBe('7.50-16');
    expect(formatTireDisplaySize(sampleProducts[4])).toBe('195 R15C');
  });
});
