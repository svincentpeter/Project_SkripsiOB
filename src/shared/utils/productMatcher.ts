import { ProductItem } from '../types';

/** Pecah teks menjadi token dasar, mempertahankan angka desimal seperti "7.50" atau "10.5". */
function words(value: unknown): string[] {
  const raw = String(value ?? '').toLowerCase();
  if (!raw) return [];
  return raw
    .split(/[^a-z0-9.]+/i)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);
}

/**
 * Pecah teks untuk mencocokkan bentuk gabungan seperti "M/T" -> "mt", "Eco-Plush" -> "ecoplush",
 * "MT-764" -> "mt764", "7.50-16" -> "75016".
 */
function compoundTokens(value: unknown): string[] {
  const raw = String(value ?? '').toLowerCase().trim();
  if (!raw) return [];

  const extra: string[] = [];
  for (const chunk of raw.split(/\s+/)) {
    const clean = chunk.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
    if (!clean) continue;

    // Contoh: "m/t" -> "mt", "a/t" -> "at", "x-mt" -> "xmt", "eco-plush" -> "ecoplush", "m/t-01" -> "mt01"
    if (/[/-]/.test(clean)) {
      const collapsed = clean.replace(/[^a-z0-9.]/g, '');
      if (collapsed) extra.push(collapsed);
      const collapsedNoDot = clean.replace(/[^a-z0-9]/g, '');
      if (collapsedNoDot) extra.push(collapsedNoDot);
    }

    // Contoh: "31x10.5" -> "31", "10.5", "105", "31x10.5", "31x105"
    const floatMatch = clean.match(/^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)(?:r?(\d+(?:\.\d+)?))?$/i);
    if (floatMatch) {
      const [, d, w, r] = floatMatch;
      const wNoDot = w.replace(/\./g, '');
      extra.push(d, w, wNoDot, `${d}x${w}`, `${d}x${wNoDot}`);
      if (r) {
        extra.push(r, `r${r}`, `${d}x${w}r${r}`, `${d}x${wNoDot}r${r}`);
      }
    }

    // Contoh: "7.50" -> "750"
    if (/^\d+\.\d+$/.test(clean)) {
      extra.push(clean.replace(/\./g, ''));
      const trimmed = clean.replace(/0+$/, '').replace(/\.$/, '');
      if (trimmed) extra.push(trimmed);
    }
  }

  return extra;
}

/** Ambil angka ring murni, mis. "R14" atau "14" -> "14". */
function cleanRingDigits(ring: unknown): string {
  return String(ring ?? '')
    .trim()
    .replace(/^r/i, '')
    .replace(/[^0-9.]/g, '');
}

/**
 * Daftar token pencarian produk yang fleksibel untuk toko ban (Omah Ban).
 * Mendukung:
 * - Metric slash/spasi/strip/rapat: "185/65/14", "185 65 14", "185-65-14", "18565r14", "1856514"
 * - Niaga/pickup tanpa rasio: "185r14", "185/14", "195r15c", "195/15"
 * - Offroad/Jeep flotasi: "31x10.5", "31 10.5 15", "31x10.5r15", "31/10.5/15", "33x12.5"
 * - Bias truk/jeep: "7.50-16", "7.50 16", "750 16", "75016", "7.50r16", "750r16"
 * - Merk, motif (termasuk "M/T", "X-MT", "Eco-Plush", "MT-764"), tahun ("2026" / "26" / "dot26"), kode SKU, dan barcode.
 */
export function productTokens(product: Partial<ProductItem>): string[] {
  const tokens: string[] = [
    ...words(product.product_name),
    ...compoundTokens(product.product_name),
    ...words(product.name),
    ...compoundTokens(product.name),
    ...words(product.brand),
    ...compoundTokens(product.brand),
    ...words(product.motif),
    ...compoundTokens(product.motif),
    ...words(product.product_code),
    ...compoundTokens(product.product_code),
    ...words(product.barcode),
    ...words(product.category),
  ];

  const rawSize = String(product.product_size ?? product.size ?? '').trim();
  const ringDigits = cleanRingDigits(product.ring);

  tokens.push(...words(rawSize), ...compoundTokens(rawSize));

  // Deteksi ring dari rawSize jika kolom ring kosong (contoh "185/65 R14", "195 R15C", "7.50-16")
  const sizeRingMatch = rawSize.match(/r\s*(\d+(?:\.\d+)?)/i) ?? rawSize.match(/-\s*(\d+(?:\.\d+)?)\s*$/);
  const effectiveRing = ringDigits || (sizeRingMatch ? sizeRingMatch[1] : '');

  if (effectiveRing) {
    tokens.push(effectiveRing, `r${effectiveRing}`);
  }

  // 1) Format metric slash: "185/65 R14" atau dari size_width / size_ratio
  const slashMatch = rawSize.match(/(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
  if (slashMatch) {
    const baseSize = `${slashMatch[1]}/${slashMatch[2]}`;
    tokens.push(baseSize.toLowerCase());
    if (effectiveRing) {
      const rapat = `${slashMatch[1]}${slashMatch[2]}`.replace(/\D/g, '');
      tokens.push(`${baseSize}/${effectiveRing}`.toLowerCase());
      tokens.push(`${baseSize}r${effectiveRing}`.toLowerCase());
      if (rapat) {
        tokens.push(`${rapat}r${effectiveRing}`.toLowerCase(), `${rapat}${effectiveRing}`.toLowerCase());
      }
    }
  } else if (product.size_width && product.size_ratio) {
    const baseSize = `${product.size_width}/${product.size_ratio}`;
    tokens.push(baseSize.toLowerCase());
    if (effectiveRing) {
      const rapat = `${product.size_width}${product.size_ratio}`.replace(/\D/g, '');
      tokens.push(`${baseSize}/${effectiveRing}`.toLowerCase());
      tokens.push(`${baseSize}r${effectiveRing}`.toLowerCase());
      if (rapat) {
        tokens.push(`${rapat}r${effectiveRing}`.toLowerCase(), `${rapat}${effectiveRing}`.toLowerCase());
      }
    }
  }

  // 2) Format flotasi Jeep/Offroad: "31x10.5 R15", "33x12.5 R15"
  const flotationMatch = rawSize.match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)/i);
  if (flotationMatch) {
    const diam = flotationMatch[1];
    const width = flotationMatch[2];
    const widthNoDot = width.replace(/\./g, '');
    tokens.push(diam, width, widthNoDot, `${diam}x${width}`, `${diam}x${widthNoDot}`);
    if (effectiveRing) {
      tokens.push(
        `${diam}x${width}/${effectiveRing}`,
        `${diam}x${width}r${effectiveRing}`,
        `${diam}x${widthNoDot}r${effectiveRing}`,
        `${diam}x${widthNoDot}${effectiveRing}`,
      );
    }
  }

  // 3) Format bias truk/jeep: "7.50-16", "8.25-16", "7.00-16"
  const biasMatch = rawSize.match(/^(\d+\.\d+)\s*[-]\s*(\d+(?:\.\d+)?)/);
  if (biasMatch) {
    const width = biasMatch[1];
    const widthNoDot = width.replace(/\./g, '');
    const rim = biasMatch[2];
    tokens.push(
      width,
      widthNoDot,
      rim,
      `r${rim}`,
      `${width}-${rim}`,
      `${widthNoDot}-${rim}`,
      `${width}/${rim}`,
      `${widthNoDot}/${rim}`,
      `${width}r${rim}`,
      `${widthNoDot}r${rim}`,
      `${widthNoDot}${rim}`,
    );
  }

  // 4) Format niaga/single width: "185 R14", "195 R15C", "155 R12"
  const singleWidthMatch = rawSize.match(/^(\d{3})\s*r\s*(\d+(?:\.\d+)?)(c?)/i);
  if (singleWidthMatch) {
    const width = singleWidthMatch[1];
    const rim = singleWidthMatch[2];
    const cSuffix = (singleWidthMatch[3] || '').toLowerCase();
    tokens.push(width, rim, `r${rim}`, `${width}r${rim}`, `${width}/${rim}`, `${width}${rim}`);
    if (cSuffix) {
      tokens.push(`r${rim}${cSuffix}`, `${width}r${rim}${cSuffix}`);
    }
  }

  if (product.product_year) {
    const yearStr = String(product.product_year).trim().toLowerCase();
    if (yearStr) {
      tokens.push(yearStr, `th${yearStr}`, `dot${yearStr}`);
      if (/^\d{4}$/.test(yearStr)) {
        const yy = yearStr.slice(-2);
        tokens.push(yy, `th${yy}`, `dot${yy}`);
      }
    }
  }

  return Array.from(new Set(tokens.filter(Boolean)));
}

/**
 * Pecah kueri pengguna menjadi token pencarian cerdas:
 * - "185/65/14" -> ["185", "65", "14"]
 * - "31x10.5 15" -> ["31x10.5", "15"]
 * - "m/t 31" -> ["mt", "31"] (tidak dipecah menjadi "m" dan "t")
 * - "eco-plush" -> ["ecoplush"]
 * - "7.50-16" -> ["7.50", "16"]
 */
export function queryTokens(query: string): string[] {
  const raw = String(query ?? '').toLowerCase().trim();
  if (!raw) return [];

  const result: string[] = [];
  for (const chunk of raw.split(/[\s,]+/)) {
    const clean = chunk.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
    if (!clean) continue;

    // Singkatan motif ber-slash (mis. "m/t", "a/t", "h/t", "m/t-01") -> gabung agar tidak pecah 1 huruf
    if (/^[a-z]\/[a-z](?:[-a-z0-9]*)?$/i.test(clean)) {
      result.push(clean.replace(/[^a-z0-9]/g, ''));
      continue;
    }

    // Format flotasi "31x10.5" atau "31x10.5r15" tetap utuh
    if (/^\d+(?:\.\d+)?x\d+(?:\.\d+)?(?:r\d+)?$/i.test(clean)) {
      result.push(clean);
      continue;
    }

    // Tahun singkat "'26"
    if (/^'\d{2}$/.test(clean)) {
      result.push(clean.slice(1));
      continue;
    }

    // Kata ber-strip (mis. "eco-plush", "mt-764", "x-mt") bila bukan rentang angka-angka
    if (/^[a-z]+-[a-z0-9]+$/i.test(clean)) {
      result.push(clean.replace(/-/g, ''));
      continue;
    }

    // Default: pecah di separator non-alfanumerik kecuali titik desimal ("7.50", "10.5")
    for (const part of words(clean)) {
      result.push(part);
    }
  }

  return result;
}

/**
 * Cocok bila SETIAP token kueri merupakan awalan dari salah satu token produk.
 */
export function matchesProductQuery(product: Partial<ProductItem>, query: string, precomputedTokens?: string[]): boolean {
  const wanted = queryTokens(query);
  if (wanted.length === 0) return true;
  const available = precomputedTokens ?? productTokens(product);
  return wanted.every((token) => available.some((candidate) => candidate.startsWith(token)));
}

/**
 * Bangun label ukuran ban yang bersih & konsisten tanpa duplikasi ring (mis. "185/65 R14", "31x10.5 R15", "7.50-16").
 */
export function formatTireDisplaySize(product: Partial<ProductItem>): string {
  const rawSize = String(product.product_size ?? product.size ?? '').trim();
  const ringDigits = cleanRingDigits(product.ring);

  if (rawSize) {
    // Jika rawSize sudah menyertakan ring (mis. "185/65 R14", "195 R15C", "7.50-16"), pakai apa adanya.
    if (/r\s*\d+/i.test(rawSize) || /-\s*\d+(?:\.\d+)?\s*$/.test(rawSize)) {
      return rawSize.replace(/\s+/g, ' ');
    }
    return ringDigits ? `${rawSize} R${ringDigits}` : rawSize;
  }

  if (product.size_width && product.size_ratio) {
    return `${product.size_width}/${product.size_ratio}${ringDigits ? ` R${ringDigits}` : ''}`;
  }

  return ringDigits ? `R${ringDigits}` : '';
}

/**
 * Bangun baris spesifikasi ringkas tanpa duplikasi ukuran, mis. "Ukuran 185/65 · Ring R14".
 */
export function formatProductSpecLine(product: Partial<ProductItem>): string {
  const rawSize = String(product.product_size ?? product.size ?? '').trim();
  const ringDigits = cleanRingDigits(product.ring);

  // Hapus sufiks ring dari rawSize bila kolom ring juga tersedia supaya tidak tertulis ganda.
  const sizeWithoutRing = rawSize.replace(/\s*r\s*\d+(?:\.\d+)?\s*$/i, '').trim();
  const embeddedRing = rawSize.match(/r\s*(\d+(?:\.\d+)?)/i)?.[1] ?? '';
  const finalRing = ringDigits || embeddedRing;

  const parts: string[] = [];
  if (sizeWithoutRing) {
    parts.push(`Ukuran ${sizeWithoutRing}`);
  }
  if (finalRing) {
    parts.push(`Ring R${finalRing}`);
  }
  if (parts.length === 0 && rawSize) {
    parts.push(rawSize);
  }
  return parts.join(' · ');
}
