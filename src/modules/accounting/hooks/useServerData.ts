import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clearServerDataCache,
  deleteServerDataCacheKey,
  fetchWithServerDataCache,
  inspectServerDataCache,
  type SwrOptions,
} from './serverDataCache';

export { clearServerDataCache };

interface ServerDataState<T> {
  data: T | null;
  loading: boolean;
  /** True saat data cache (stale) sudah tampil namun sedang disegarkan diam-diam di background. */
  revalidating: boolean;
  error: string | null;
}

export interface ServerDataOptions extends Omit<SwrOptions, 'force'> {
  /** Kunci cache in-memory (Stale-While-Revalidate + deduplikasi StrictMode). */
  cacheKey?: string;
  /** Jika false, permintaan ditunda (lazy-load) sampai true. Default: true. */
  enabled?: boolean;
}

/**
 * Muat data server dengan pola Stale-While-Revalidate (SWR):
 * - Fresh (< 15 dtk): tampil instan dari cache (0 request).
 * - Stale (15 dtk – 5 mnt): tampil instan dari cache sambil menyegarkan angka terbaru di latar belakang
 *   (cocok untuk skenario multi-user Kasir + Owner agar data tetap selalu mutakhir).
 * - Deduplikasi otomatis saat request yang sama masih berjalan (in-flight).
 */
export function useServerData<T>(
  load: () => Promise<T>,
  deps: unknown[],
  options?: ServerDataOptions,
): ServerDataState<T> & { reload: () => void } {
  const enabled = options?.enabled ?? true;
  const cacheKey = options?.cacheKey;
  const freshMs = options?.freshMs;
  const staleMs = options?.staleMs ?? options?.ttlMs;

  const [attempt, setAttempt] = useState(0);
  const forceRefreshRef = useRef(false);

  const [state, setState] = useState<ServerDataState<T>>(() => {
    if (!enabled) return { data: null, loading: false, revalidating: false, error: null };
    const decision = inspectServerDataCache<T>(cacheKey);
    if (decision.hasCached) {
      return {
        data: decision.cachedData,
        loading: false,
        revalidating: decision.isBackgroundRevalidation,
        error: null,
      };
    }
    return { data: null, loading: true, revalidating: false, error: null };
  });

  useEffect(() => {
    if (!enabled) {
      setState((prev) => (prev.loading || prev.revalidating ? { ...prev, loading: false, revalidating: false } : prev));
      return;
    }

    const force = forceRefreshRef.current;
    forceRefreshRef.current = false;

    const decision = inspectServerDataCache<T>(cacheKey, { force });

    if (decision.hasCached && !decision.shouldFetch) {
      setState({ data: decision.cachedData, loading: false, revalidating: false, error: null });
      return;
    }

    let active = true;

    if (decision.hasCached && decision.isBackgroundRevalidation) {
      // Stale-While-Revalidate: tampilkan data cache langsung, segarkan diam-diam di background.
      setState({ data: decision.cachedData, loading: false, revalidating: true, error: null });
    } else {
      setState((prev) => ({ ...prev, loading: true, revalidating: false, error: null }));
    }

    fetchWithServerDataCache(cacheKey, load, { freshMs, staleMs, force })
      .then((data) => {
        if (active) setState({ data, loading: false, revalidating: false, error: null });
      })
      .catch((err: unknown) => {
        if (!active) return;
        // Jika gagal saat revalidasi background, pertahankan data cache yang sudah tampil.
        if (decision.hasCached) {
          setState((prev) => ({ ...prev, loading: false, revalidating: false }));
          return;
        }
        setState({
          data: null,
          loading: false,
          revalidating: false,
          error: err instanceof Error ? err.message : 'Gagal memuat data dari server.',
        });
      });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled, cacheKey, attempt]);

  const reload = useCallback(() => {
    if (cacheKey) {
      deleteServerDataCacheKey(cacheKey);
    }
    forceRefreshRef.current = true;
    setAttempt((n) => n + 1);
  }, [cacheKey]);

  return { ...state, reload };
}
