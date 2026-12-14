// 前端 JSON 缓存（2026-10-09 省额度）：官方音效索引（/api/sounds、/api/tree）和公开设置一小时内很少变，
// 存进 localStorage 带时间戳，有效期内不发请求；过期才取；取失败时退回旧数据（断网也能看列表）。

import { describe, expect, it, vi } from 'vitest';
import { cachedFetchJson, invalidateCachedJson } from '@/lib/cachedJson';

function memStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}

describe('cachedFetchJson', () => {
  it('首次取并存；有效期内第二次不再请求；过期后重新取', async () => {
    const storage = memStorage();
    let now = 1_000_000;
    const fetcher = vi.fn(async () => ({ v: Date.now() }));
    const opts = { storage, now: () => now, ttlMs: 60_000, fetcher };
    const a = await cachedFetchJson<{ v: number }>('/api/sounds', opts);
    const b = await cachedFetchJson<{ v: number }>('/api/sounds', opts);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(b).toEqual(a);
    now += 60_001;
    await cachedFetchJson('/api/sounds', opts);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('取失败：有旧数据 → 退回旧数据；没有 → 抛错', async () => {
    const storage = memStorage();
    let now = 0;
    const fetcher = vi.fn<() => Promise<unknown>>().mockResolvedValueOnce({ ok: 1 }).mockRejectedValue(new Error('offline'));
    const opts = { storage, now: () => now, ttlMs: 10, fetcher };
    await cachedFetchJson('/api/tree', opts);
    now = 100;
    expect(await cachedFetchJson('/api/tree', opts)).toEqual({ ok: 1 });
    await expect(cachedFetchJson('/api/other', opts)).rejects.toThrow('offline');
  });

  it('坏缓存 / 存储不可用都当没有缓存；invalidate 后重新取', async () => {
    const storage = memStorage({ 'osl-json:/api/sounds': '{bad' });
    const fetcher = vi.fn(async () => ({ fresh: true }));
    const opts = { storage, now: () => 0, ttlMs: 1000, fetcher };
    expect(await cachedFetchJson('/api/sounds', opts)).toEqual({ fresh: true });
    invalidateCachedJson('/api/sounds', storage);
    await cachedFetchJson('/api/sounds', opts);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {},
    };
    expect(await cachedFetchJson('/api/sounds', { ...opts, storage: broken })).toEqual({ fresh: true });
  });
});
