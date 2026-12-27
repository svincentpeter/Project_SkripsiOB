import { ServiceCategoryItem, ServiceMasterItem } from '../../../shared/types';

export const SERVICE_CATEGORY_ORDER: readonly string[] = [
  'SPOORING',
  'BALANCING',
  'BONGKAR_PASANG',
  'PERBAIKAN_BAN',
  'NITROGEN',
  'SERVICE',
  'GOODS',
  'CUSTOM',
  'GANTI_OLI',
  'JASA_MANUAL',
];

export interface ServiceCategoryMeta {
  code: string;
  label: string;
  description?: string;
}

export interface ServiceCategoryGroup {
  code: string;
  label: string;
  description?: string;
  items: ServiceMasterItem[];
}

function humanizeCategoryCode(code: string): string {
  const cleaned = code.replace(/[_-]+/g, ' ').trim();
  if (!cleaned) return 'Lainnya';
  return cleaned
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function resolveServiceCategoryMeta(
  rawCode?: string | null,
  categories: readonly ServiceCategoryItem[] = [],
): ServiceCategoryMeta {
  const normalized = (rawCode ?? '').trim().toUpperCase() || 'LAINNYA';
  const match = categories.find((cat) => (cat.code || '').trim().toUpperCase() === normalized);
  if (match && match.name?.trim()) {
    return {
      code: normalized,
      label: match.name.trim(),
      description: match.description?.trim() || undefined,
    };
  }
  return {
    code: normalized,
    label: humanizeCategoryCode(normalized),
  };
}

function categorySortRank(code: string): number {
  const idx = SERVICE_CATEGORY_ORDER.indexOf(code);
  return idx === -1 ? SERVICE_CATEGORY_ORDER.length : idx;
}

export function sortServiceCategoryGroups<T extends { code: string; label: string }>(
  groups: T[],
): T[] {
  return [...groups].sort((a, b) => {
    const rankDiff = categorySortRank(a.code) - categorySortRank(b.code);
    if (rankDiff !== 0) return rankDiff;
    return a.label.localeCompare(b.label, 'id', { sensitivity: 'base', numeric: true });
  });
}

/**
 * Mengelompokkan layanan jasa aktif berdasarkan kategori dengan urutan bengkel yang konsisten,
 * lalu mengurutkan item secara alfabetis-numerik di dalam masing-masing kategori.
 */
export function groupServicesByCategory(
  services: readonly ServiceMasterItem[],
  categories: readonly ServiceCategoryItem[] = [],
): ServiceCategoryGroup[] {
  const bucket = new Map<string, ServiceCategoryGroup>();

  for (const service of services) {
    const meta = resolveServiceCategoryMeta(service.category, categories);
    let group = bucket.get(meta.code);
    if (!group) {
      group = {
        code: meta.code,
        label: meta.label,
        description: meta.description,
        items: [],
      };
      bucket.set(meta.code, group);
    }
    group.items.push(service);
  }

  const sortedGroups = sortServiceCategoryGroups(Array.from(bucket.values()));
  for (const group of sortedGroups) {
    group.items.sort((a, b) => {
      const nameDiff = a.service_name.localeCompare(b.service_name, 'id', {
        sensitivity: 'base',
        numeric: true,
      });
      if (nameDiff !== 0) return nameDiff;
      return a.service_code.localeCompare(b.service_code, 'id', {
        sensitivity: 'base',
        numeric: true,
      });
    });
  }

  return sortedGroups;
}
