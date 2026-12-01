import { ProductBatch } from '../shared/types';

/**
 * Kalkulator PPN faktur supplier untuk penerimaan barang, mengikuti ProjectOmahBan
 * (resources/js/reports-v2/stock-monthly/receipt-cart.js).
 *
 * Toko non-PKP: PPN pembelian tidak dikreditkan, jadi ikut menjadi modal persediaan.
 * Harga faktur diketik apa adanya (boleh 2 desimal); modal per unit yang ditampilkan dibulatkan ke rupiah:
 *   - "exclude": faktur belum termasuk PPN, modal = faktur + PPN sesuai tarif persen (default 11%)
 *   - "include": faktur sudah termasuk PPN, modal = faktur
 * Yang dibukukan server adalah total faktur (invoiceSummary().total); pembulatan diserap modal batch FIFO.
 *
 * Hitungan memakai sen & basis poin (bilangan bulat) supaya 0,5 tidak meleset akibat floating point.
 */
export type PpnMode = 'exclude' | 'include';

export const DEFAULT_PPN_PERCENT = 11;

export interface InvoiceSummary {
  mode: PpnMode;
  dpp: number;
  ppn: number;
  total: number;
}

const toCents = (price: number): number => Math.max(0, Math.round((Number(price) || 0) * 100));

/** Normalisasi tarif PPN ke rentang 0–100% (maksimal 2 desimal). */
export const normalizePpnPercent = (rate?: number | string | null): number => {
  if (rate === undefined || rate === null || rate === '') return DEFAULT_PPN_PERCENT;
  const n = typeof rate === 'string' ? parseFloat(rate.replace(',', '.')) : Number(rate);
  if (!Number.isFinite(n)) return DEFAULT_PPN_PERCENT;
  return Math.min(100, Math.max(0, Math.round(n * 100) / 100));
};

/** Format tarif PPN sebagai persen Indonesia, mis. 11 -> "11%", 10.5 -> "10,5%", 0 -> "0%". */
export const formatPpnPercent = (rate?: number | null): string => {
  const pct = normalizePpnPercent(rate);
  return `${new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(pct)}%`;
};

const toRateBps = (ppnPercent: number): number => Math.round(normalizePpnPercent(ppnPercent) * 100);

export const roundInvoicePrice = (price: number): number => toCents(price) / 100;

/** Harga faktur format Indonesia ("677.873,75", "Rp 1.250.000") → angka, dibulatkan 2 desimal. */
export const parseInvoicePrice = (text: string): number => {
  const clean = text.replace(/[^0-9,]/g, '').replace(',', '.');
  return roundInvoicePrice(parseFloat(clean));
};

export const formatInvoicePrice = (price: number): string =>
  new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(price);

/** Modal per unit dari harga faktur menurut mode & tarif PPN (%), dibulatkan ke rupiah. */
export const costFromInvoice = (
  unitPrice: number,
  mode: PpnMode,
  ppnPercent: number = DEFAULT_PPN_PERCENT
): number => {
  const sen = toCents(unitPrice);
  const bps = toRateBps(ppnPercent);
  return mode === 'include' || bps === 0
    ? Math.round(sen / 100)
    : Math.round((sen * (10000 + bps)) / 1000000);
};

/** Kebalikan costFromInvoice: harga faktur yang menghasilkan modal tersebut. */
export const invoicePriceFromCost = (
  cost: number,
  mode: PpnMode,
  ppnPercent: number = DEFAULT_PPN_PERCENT
): number => {
  const modal = Math.max(0, Math.round(Number(cost) || 0));
  const bps = toRateBps(ppnPercent);
  return mode === 'include' || bps === 0
    ? modal
    : Math.round((modal * 1000000) / (10000 + bps)) / 100;
};

/**
 * Ringkasan faktur agar bisa dicocokkan dengan baris DPP / PPN / total di nota supplier.
 * Jumlah faktur dibulatkan ke rupiah dulu, lalu PPN dihitung dari total DPP (seperti faktur).
 */
export const invoiceSummary = (
  quantity: number,
  unitPrice: number,
  mode: PpnMode,
  ppnPercent: number = DEFAULT_PPN_PERCENT
): InvoiceSummary => {
  const qty = Math.max(0, Math.round(Number(quantity) || 0));
  const faktur = Math.round((qty * toCents(unitPrice)) / 100);
  const bps = toRateBps(ppnPercent);

  if (bps === 0) {
    return { mode, dpp: faktur, ppn: 0, total: faktur };
  }

  if (mode === 'include') {
    const dpp = Math.round((faktur * 10000) / (10000 + bps));
    return { mode, dpp, ppn: faktur - dpp, total: faktur };
  }

  const ppn = Math.round((faktur * bps) / 10000);
  return { mode, dpp: faktur, ppn, total: faktur + ppn };
};

/**
 * Ringkasan faktur multi-item: total DPP seluruh baris dibulatkan ke rupiah dulu,
 * lalu PPN dihitung dari total DPP sesuai tarif persen yang dipilih.
 */
export const invoiceCartSummary = (
  items: { quantity: number; invoicePrice: number }[],
  mode: PpnMode,
  ppnPercent: number = DEFAULT_PPN_PERCENT
): InvoiceSummary => {
  const fakturSen = items.reduce((sum, item) => {
    const qty = Math.max(0, Math.round(Number(item.quantity) || 0));
    return sum + qty * toCents(item.invoicePrice);
  }, 0);
  const faktur = Math.round(fakturSen / 100);
  const bps = toRateBps(ppnPercent);

  if (bps === 0) {
    return { mode, dpp: faktur, ppn: 0, total: faktur };
  }

  if (mode === 'include') {
    const dpp = Math.round((faktur * 10000) / (10000 + bps));
    return { mode, dpp, ppn: faktur - dpp, total: faktur };
  }

  const ppn = Math.round((faktur * bps) / 10000);
  return { mode, dpp: faktur, ppn, total: faktur + ppn };
};

/** Modal batch aktif terbaru (tanggal masuk, lalu id terbesar); fallback ke product_cost. */
export const lastBatchCost = (product: { batches?: ProductBatch[]; product_cost?: number }): number => {
  let latest: ProductBatch | null = null;
  for (const b of product.batches ?? []) {
    if (
      !latest ||
      b.purchase_date > latest.purchase_date ||
      (b.purchase_date === latest.purchase_date && Number(b.id) > Number(latest.id))
    ) {
      latest = b;
    }
  }
  return Math.max(0, Math.round(Number(latest?.batch_cost ?? product.product_cost) || 0));
};

/** Selisih modal baru terhadap modal lama; null bila belum ada pembanding. */
export const costDelta = (newCost: number, previousCost: number): { diff: number; percent: number } | null => {
  const prev = Math.round(Number(previousCost) || 0);
  if (prev <= 0) return null;
  const diff = Math.round(Number(newCost) || 0) - prev;
  return { diff, percent: Math.round((diff / prev) * 1000) / 10 };
};
