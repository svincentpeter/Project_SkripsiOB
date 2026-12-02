import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearServerDataCache,
  fetchWithServerDataCache,
  inspectServerDataCache,
} from '../hooks/serverDataCache';

describe('serverDataCache (Stale-While-Revalidate)', () => {
  beforeEach(() => {
    clearServerDataCache();
  });

  it('serves fresh cache without re-fetching within freshMs', async () => {
    let now = 1_000;
    const loader = vi.fn().mockResolvedValue({ total: 100 });

    const first = await fetchWithServerDataCache('tb:2026-12', loader, { freshMs: 15_000, staleMs: 300_000 }, () => now);
    expect(first).toEqual({ total: 100 });
    expect(loader).toHaveBeenCalledTimes(1);

    now += 10_000; // masih dalam 15 detik (fresh)
    const decision = inspectServerDataCache<{ total: number }>('tb:2026-12', undefined, now);
    expect(decision).toEqual({
      hasCached: true,
      cachedData: { total: 100 },
      shouldFetch: false,
      isBackgroundRevalidation: false,
    });
  });

  it('returns stale cache immediately and requests background revalidation after freshMs', async () => {
    let now = 1_000;
    const loader = vi.fn().mockResolvedValue({ total: 100 });

    await fetchWithServerDataCache('tb:2026-12', loader, { freshMs: 15_000, staleMs: 300_000 }, () => now);

    now += 20_000; // lewat freshMs (15s), masih di bawah staleMs (5m)
    const decision = inspectServerDataCache<{ total: number }>('tb:2026-12', undefined, now);
    expect(decision).toEqual({
      hasCached: true,
      cachedData: { total: 100 },
      shouldFetch: true,
      isBackgroundRevalidation: true,
    });
  });

  it('expires cache after staleMs', async () => {
    let now = 1_000;
    await fetchWithServerDataCache('tb:2026-12', async () => ({ total: 100 }), { freshMs: 15_000, staleMs: 60_000 }, () => now);

    now += 65_000;
    const decision = inspectServerDataCache('tb:2026-12', undefined, now);
    expect(decision).toEqual({
      hasCached: false,
      cachedData: null,
      shouldFetch: true,
      isBackgroundRevalidation: false,
    });
  });

  it('deduplicates concurrent in-flight requests for the same key', async () => {
    let resolveLoad!: (v: { ok: boolean }) => void;
    const loader = vi.fn().mockImplementation(
      () => new Promise<{ ok: boolean }>((resolve) => {
        resolveLoad = resolve;
      }),
    );

    const p1 = fetchWithServerDataCache('calk:2026-12', loader);
    const p2 = fetchWithServerDataCache('calk:2026-12', loader);

    expect(loader).toHaveBeenCalledTimes(1);
    resolveLoad({ ok: true });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ ok: true });
    expect(r2).toEqual({ ok: true });
  });

  it('clears cache by prefix or globally', async () => {
    await fetchWithServerDataCache('accounting:tb', async () => 1);
    await fetchWithServerDataCache('reports:daily', async () => 2);

    clearServerDataCache('accounting:');
    expect(inspectServerDataCache('accounting:tb').hasCached).toBe(false);
    expect(inspectServerDataCache('reports:daily').hasCached).toBe(true);

    clearServerDataCache();
    expect(inspectServerDataCache('reports:daily').hasCached).toBe(false);
  });
});
