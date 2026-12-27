import { describe, expect, it } from 'vitest';
import { ServiceCategoryItem, ServiceMasterItem } from '../../../shared/types';
import { groupServicesByCategory, resolveServiceCategoryMeta } from '../components/serviceGrouping';

const makeService = (overrides: Partial<ServiceMasterItem>): ServiceMasterItem => ({
  id: '1',
  service_code: 'SRV-1',
  service_name: 'Layanan',
  category: 'SERVICE',
  standard_price: 25000,
  cost_price: 0,
  is_active: true,
  ...overrides,
});

const categories: ServiceCategoryItem[] = [
  { id: '1', code: 'SPOORING', name: 'Spooring 3D & Alignment', is_active: true },
  { id: '2', code: 'BALANCING', name: 'Balancing Roda', is_active: true },
  { id: '3', code: 'SERVICE', name: 'Jasa Bengkel & Pemasangan', is_active: true },
  { id: '4', code: 'GOODS', name: 'Suku Cadang Kecil & Pentil', is_active: true },
  { id: '5', code: 'CUSTOM', name: 'Jasa & Variasi Kustom', is_active: true },
];

describe('serviceGrouping', () => {
  it('groups services by category in workshop order and resolves category labels', () => {
    const services: ServiceMasterItem[] = [
      makeService({ id: '1', service_code: 'OB-035', service_name: 'Mur L Variasi', category: 'CUSTOM' }),
      makeService({ id: '2', service_code: 'OB-013', service_name: 'Dop Pentil', category: 'GOODS' }),
      makeService({ id: '3', service_code: 'OB-001', service_name: 'Bongkar Pasang Ban K', category: 'SERVICE' }),
      makeService({ id: '4', service_code: 'JASA-BAL', service_name: 'Jasa Balancing Roda Mobil', category: 'BALANCING' }),
      makeService({ id: '5', service_code: 'JASA-SPR', service_name: 'Jasa Spooring 3D', category: 'SPOORING' }),
      makeService({ id: '6', service_code: 'ZZ-1', service_name: 'Layanan Tambahan', category: 'OTHER_CAT' }),
    ];

    const groups = groupServicesByCategory(services, categories);

    expect(groups.map((g) => g.code)).toEqual([
      'SPOORING',
      'BALANCING',
      'SERVICE',
      'GOODS',
      'CUSTOM',
      'OTHER_CAT',
    ]);
    expect(groups[0].label).toBe('Spooring 3D & Alignment');
    expect(groups[2].label).toBe('Jasa Bengkel & Pemasangan');
    expect(groups[5].label).toBe('Other Cat');
  });

  it('sorts items inside each category with numeric-aware Indonesian collation', () => {
    const services: ServiceMasterItem[] = [
      makeService({ id: '1', service_code: 'OB-010', service_name: 'Tambal Tiptop 2 Kerusakan', category: 'SERVICE' }),
      makeService({ id: '2', service_code: 'OB-009', service_name: 'Tambal Tiptop 1 Kerusakan', category: 'SERVICE' }),
      makeService({ id: '3', service_code: 'OB-002', service_name: 'Balancing B', category: 'SERVICE' }),
      makeService({ id: '4', service_code: 'OB-012', service_name: 'Balancing (FREE)', category: 'SERVICE' }),
      makeService({ id: '5', service_code: 'OB-007', service_name: 'Balancing K', category: 'SERVICE' }),
    ];

    const [group] = groupServicesByCategory(services, categories);
    expect(group.items.map((s) => s.service_name)).toEqual([
      'Balancing (FREE)',
      'Balancing B',
      'Balancing K',
      'Tambal Tiptop 1 Kerusakan',
      'Tambal Tiptop 2 Kerusakan',
    ]);
  });

  it('handles empty or lowercase category codes cleanly', () => {
    expect(resolveServiceCategoryMeta('spooring', categories)).toEqual({
      code: 'SPOORING',
      label: 'Spooring 3D & Alignment',
      description: undefined,
    });
    expect(resolveServiceCategoryMeta('', categories)).toEqual({
      code: 'LAINNYA',
      label: 'Lainnya',
    });
  });
});
