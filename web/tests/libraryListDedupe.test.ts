// 社区库列表请求去重（2026-10-08 D1 读取量：编辑器打开时多个组件同时要库列表，原先连发 4 次 /api/libraries）。
// 同一身份按查询词合并在途请求并短时缓存；刷新、写入与身份变化显式失效。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchCommunityLibraries, fetchJson, resetApiSession } from '@/lib/api';

function deferredFetch() {
  const calls: { url: string; resolve: (body: unknown) => void }[] = [];
  const fn = vi.fn(
    (url: string) =>
      new Promise<Response>((resolve) => {
        calls.push({ url, resolve: (body) => resolve(new Response(JSON.stringify(body), { status: 200 })) });
      }),
  );
  return { fn, calls };
}

beforeEach(() => resetApiSession());
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('fetchCommunityLibraries 在途去重', () => {
  it('同一查询并发多次 → 只发一次请求，大家拿到同一份结果', async () => {
    const f = deferredFetch();
    vi.stubGlobal('fetch', f.fn);
    const a = fetchCommunityLibraries();
    const b = fetchCommunityLibraries('');
    const c = fetchCommunityLibraries('  ');
    expect(f.fn).toHaveBeenCalledTimes(1);
    f.calls[0].resolve({ libraries: [{ id: 1 }] });
    expect(await a).toEqual({ libraries: [{ id: 1 }] });
    expect(await b).toBe(await a);
    expect(await c).toBe(await a);
  });

  it('不同查询各发各的；30秒内再要命中缓存，到期才重新请求', async () => {
    let now = 1000; vi.spyOn(Date, 'now').mockImplementation(() => now);
    const f = deferredFetch();
    vi.stubGlobal('fetch', f.fn);
    const all = fetchCommunityLibraries();
    const q = fetchCommunityLibraries('drum');
    expect(f.fn).toHaveBeenCalledTimes(2);
    expect(f.calls[1].url).toContain('query=drum');
    f.calls[0].resolve({ libraries: [] });
    f.calls[1].resolve({ libraries: [] });
    await Promise.all([all, q]);
    expect(await fetchCommunityLibraries()).toEqual({ libraries: [] });
    expect(f.fn).toHaveBeenCalledTimes(2);
    now += 30_000;
    const again = fetchCommunityLibraries();
    expect(f.fn).toHaveBeenCalledTimes(3);
    f.calls[2].resolve({ libraries: [{ id: 2 }] });
    expect(await again).toEqual({ libraries: [{ id: 2 }] });
  });

  it('显式强刷跳过旧缓存，迟到的旧请求不能覆盖刷新结果', async () => {
    const f = deferredFetch(); vi.stubGlobal('fetch', f.fn);
    const old = fetchCommunityLibraries();
    const fresh = fetchCommunityLibraries('', { force: true });
    expect(f.fn).toHaveBeenCalledTimes(2);
    f.calls[1].resolve({ libraries: [{ id: 2 }] }); await fresh;
    f.calls[0].resolve({ libraries: [{ id: 1 }] }); await old;
    expect(await fetchCommunityLibraries()).toEqual({ libraries: [{ id: 2 }] }); expect(f.fn).toHaveBeenCalledTimes(2);
  });

  it('账号变化后不复用旧缓存，旧响应也不能填回新账号缓存', async () => {
    const f = deferredFetch(); vi.stubGlobal('fetch', f.fn);
    const old = fetchCommunityLibraries(); resetApiSession();
    const fresh = fetchCommunityLibraries(); f.calls[1].resolve({ libraries: [{ id: 2 }] }); await fresh;
    f.calls[0].resolve({ libraries: [{ id: 1 }] }); await old;
    expect(await fetchCommunityLibraries()).toEqual({ libraries: [{ id: 2 }] }); expect(f.fn).toHaveBeenCalledTimes(2);
  });

  it.each(['/api/libraries', '/api/libraries/5', '/api/libraries/5/versions', '/api/libraries/5/versions/1.0/restore', '/api/admin/review/5', '/api/admin/libraries/5/status', '/api/admin/files/replace', '/api/admin/backup/restore'])('库写入%s完成后立即失效，写入期间的旧查询不能留在缓存', async (url) => {
    const f = deferredFetch(); vi.stubGlobal('fetch', f.fn);
    const initial = fetchCommunityLibraries(); f.calls[0].resolve({ libraries: [{ id: 1 }] }); await initial;
    const writing = fetchJson(url, { method: 'POST' });
    const during = fetchCommunityLibraries(); expect(f.fn).toHaveBeenCalledTimes(3);
    f.calls[1].resolve({ ok: true }); await writing;
    f.calls[2].resolve({ libraries: [{ id: 1 }] }); await during;
    const fresh = fetchCommunityLibraries(); expect(f.fn).toHaveBeenCalledTimes(4);
    f.calls[3].resolve({ libraries: [{ id: 2 }] }); expect(await fresh).toEqual({ libraries: [{ id: 2 }] });
  });

  it('请求失败后不残留：下次重新请求', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    await expect(fetchCommunityLibraries()).rejects.toThrow();
    const f = deferredFetch();
    vi.stubGlobal('fetch', f.fn);
    const p = fetchCommunityLibraries();
    expect(f.fn).toHaveBeenCalledTimes(1);
    f.calls[0].resolve({ libraries: [] });
    await p;
  });
});
