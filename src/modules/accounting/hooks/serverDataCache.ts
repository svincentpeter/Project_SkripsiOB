export interface CacheEntry {
  data: unknown;
  updatedAt: number;
  freshUntil: number;
  expiresAt: number;
}

export interface SwrOptions {
  /** Data dianggap benar-benar segar (0 request jaringan). Default: 15 detik. */
  freshMs?: number;
  /** Batas maksimum data stale boleh ditampilkan sambil disegarkan di latar belakang. Default: 5 menit. */
  staleMs?: number;
  /** Alias kompatibilitas untuk staleMs. */
  ttlMs?: number;
  /** Lewati cache dan paksa muat ulang dari server. */
  force?: boolean;
}

export interface SwrDecision<T> {
  hasCached: boolean;
  cachedData: T | null;
  shouldFetch: boolean;
  isBackgroundRevalidation: boolean;
}

export const DEFAULT_FRESH_MS = 15_000;
export const DEFAULT_STALE_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 80;

const dataCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, { promise: Promise<unknown>; token: symbol }>();

const pruneIfNeeded = (): void => {
  while (dataCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = dataCache.keys().next().value;
    if (oldestKey === undefined) break;
    dataCache.delete(oldestKey);
  }
};

/** Hapus cache data laporan (dipanggil saat logout, jurnal baru dibukukan, atau tombol segarkan). */
export const clearServerDataCache = (prefix?: string): void => {
  if (!prefix) {
    dataCache.clear();
    inFlight.clear();
    return;
  }
  for (const key of dataCache.keys()) {
    if (key.startsWith(prefix)) dataCache.delete(key);
  }
  for (const key of inFlight.keys()) {
    if (key.startsWith(prefix)) inFlight.delete(key);
  }
};

export const deleteServerDataCacheKey = (key: string): void => {
  dataCache.delete(key);
  inFlight.delete(key);
};

/**
 * Evaluasi status cache untuk sebuah kunci (Stale-While-Revalidate):
 * - Fresh (< freshMs): tampilkan langsung tanpa request ke server.
 * - Stale (freshMs..staleMs): tampilkan langsung (0 ms) sambil menyegarkan diam-diam di background.
 * - Miss / Expired (> staleMs): muat penuh dari server.
 */
export const inspectServerDataCache = <T>(
  key: string | undefined,
  options?: Pick<SwrOptions, 'force'>,
  now: number = Date.now(),
): SwrDecision<T> => {
  if (!key || options?.force) {
    return { hasCached: false, cachedData: null, shouldFetch: true, isBackgroundRevalidation: false };
  }
  const entry = dataCache.get(key);
  if (!entry) {
    return { hasCached: false, cachedData: null, shouldFetch: true, isBackgroundRevalidation: false };
  }
  if (now >= entry.expiresAt) {
    dataCache.delete(key);
    return { hasCached: false, cachedData: null, shouldFetch: true, isBackgroundRevalidation: false };
  }
  // Pindahkan ke posisi terbaru (LRU sederhana).
  dataCache.delete(key);
  dataCache.set(key, entry);

  const isFresh = now < entry.freshUntil;
  return {
    hasCached: true,
    cachedData: entry.data as T,
    shouldFetch: !isFresh,
    isBackgroundRevalidation: !isFresh,
  };
};

/**
 * Jalankan fetch dengan deduplikasi in-flight (mencegah request ganda dari StrictMode / tab paralel)
 * lalu simpan hasilnya ke cache SWR.
 */
export const fetchWithServerDataCache = <T>(
  key: string | undefined,
  load: () => Promise<T>,
  options?: SwrOptions,
  nowProvider: () => number = () => Date.now(),
): Promise<T> => {
  const staleMs = options?.staleMs ?? options?.ttlMs ?? DEFAULT_STALE_MS;
  const freshMs = Math.min(options?.freshMs ?? DEFAULT_FRESH_MS, staleMs);

  if (key && !options?.force) {
    const existing = inFlight.get(key);
    if (existing) {
      return existing.promise as Promise<T>;
    }
  }

  const reqToken = Symbol();
  const promise = load().then((result) => {
    if (key && inFlight.get(key)?.token === reqToken) {
      const ts = nowProvider();
      dataCache.delete(key);
      dataCache.set(key, {
        data: result,
        updatedAt: ts,
        freshUntil: ts + freshMs,
        expiresAt: ts + staleMs,
      });
      pruneIfNeeded();
    }
    return result;
  });

  if (key) {
    inFlight.set(key, { promise, token: reqToken });
    const cleanup = () => {
      if (inFlight.get(key)?.token === reqToken) {
        inFlight.delete(key);
      }
    };
    promise.then(cleanup, cleanup);
  }

  return promise;
};
