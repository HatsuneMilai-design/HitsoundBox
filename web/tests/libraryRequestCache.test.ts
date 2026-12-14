import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchLibraryDetail, resetApiSession, searchApi, invalidateLibraryMutation } from '@/lib/api';
import { useStore } from '@/store';
import type { LibraryDetail, User } from '@/types';

vi.hoisted(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function response(name: string): Response {
  return new Response(JSON.stringify({ library: { id: 5 }, files: [{
    filename: name, path: name, category: '', format: 'wav', size: 1, duration: 1,
  }] } satisfies Partial<LibraryDetail>), { status: 200 });
}
const user = (id: number) => ({ id, role: 'user', status: 'normal' } as User);

beforeEach(() => { resetApiSession(); useStore.setState({ user: user(100), communityFiles: {}, communityLibraries: [] }); });
afterEach(() => vi.unstubAllGlobals());

describe('完整库详情在途请求', () => {
  it('文件列表保留SHA-256和来源库，本库文件名与目录独立于来源', async () => {
    const source = { libraryId: 7, libraryName: '来源库', ownerId: 9, ownerName: '库主', ownerOsuId: 123, path: 'original/kick.wav' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ library: { id: 5 }, files: [{
      filename: 'renamed.wav', path: 'personal/renamed.wav', category: 'personal', format: 'wav', size: 10, duration: 1,
      sha256: 'a'.repeat(64), source,
    }] }))));
    await expect(useStore.getState().fetchCommunityFiles(5)).resolves.toMatchObject([{
      name: 'renamed.wav', path: 'personal/renamed.wav', category: 'personal', baseUrl: '/community/5', sha256: 'a'.repeat(64), source,
    }]);
  });
  it('版本发布／恢复前后失效文件清单，旧在途响应不能回填', async () => {
    const stale = deferred<Response>(); const fetcher = vi.fn().mockResolvedValueOnce(response('v1.wav')).mockReturnValueOnce(stale.promise).mockResolvedValue(response('v2.wav')); vi.stubGlobal('fetch', fetcher);
    await useStore.getState().fetchCommunityFiles(5); invalidateLibraryMutation('/api/libraries/5/versions');
    const old = useStore.getState().fetchCommunityFiles(5); invalidateLibraryMutation('/api/libraries/5/versions/1.0/restore');
    await expect(useStore.getState().fetchCommunityFiles(5)).resolves.toMatchObject([{ name: 'v2.wav' }]);
    stale.resolve(response('v1-late.wav')); await old;
    expect(useStore.getState().communityFiles[5]).toMatchObject([{ name: 'v2.wav' }]);
  });
  it('用户树、列表与其他消费者同时取同库详情只发一个请求；完成后不缓存API结果', async () => {
    const pending = deferred<Response>();
    const fetcher = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(response('new.wav'));
    vi.stubGlobal('fetch', fetcher);
    const direct = fetchLibraryDetail(5);
    const files = useStore.getState().fetchCommunityFiles(5);
    expect(fetcher).toHaveBeenCalledTimes(1);
    pending.resolve(response('a.wav'));
    await expect(direct).resolves.toMatchObject({ files: [{ filename: 'a.wav' }] });
    await expect(files).resolves.toMatchObject([{ name: 'a.wav' }]);
    await fetchLibraryDetail(5);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('失败释放在途项，下一次正常重试', async () => {
    const pending = deferred<Response>();
    const fetcher = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(response('retry.wav'));
    vi.stubGlobal('fetch', fetcher);
    const a = fetchLibraryDetail(5);
    const b = fetchLibraryDetail(5);
    const results = Promise.allSettled([a, b]);
    pending.reject(new Error('offline'));
    expect((await results).map((r) => r.status)).toEqual(['rejected', 'rejected']);
    await expect(fetchLibraryDetail(5)).resolves.toMatchObject({ files: [{ filename: 'retry.wav' }] });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('强刷不用旧在途，旧响应照常返回但不能覆盖新缓存或清掉新请求', async () => {
    const old = deferred<Response>();
    const fresh = deferred<Response>();
    const fetcher = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    vi.stubGlobal('fetch', fetcher);
    const previous = useStore.getState().fetchCommunityFiles(5);
    const refresh = useStore.getState().refreshCommunityFiles(5);
    expect(fetcher).toHaveBeenCalledTimes(2);
    old.resolve(response('old.wav'));
    await expect(previous).resolves.toMatchObject([{ name: 'old.wav' }]);
    expect(useStore.getState().communityFiles[5]).toBeUndefined();
    const joined = fetchLibraryDetail(5);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fresh.resolve(response('fresh.wav'));
    await Promise.all([refresh, joined]);
    expect(useStore.getState().communityFiles[5]).toMatchObject([{ name: 'fresh.wav' }]);
  });

  it('登录切换隔离在途与缓存，旧账户响应不能写回', async () => {
    const old = deferred<Response>();
    const fresh = deferred<Response>();
    const fetcher = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    vi.stubGlobal('fetch', fetcher);
    const previous = useStore.getState().fetchCommunityFiles(5);
    useStore.setState({ user: user(200) });
    const current = useStore.getState().fetchCommunityFiles(5);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fresh.resolve(response('current.wav'));
    await current;
    old.resolve(response('private-old.wav'));
    await expect(previous).resolves.toEqual([]);
    expect(useStore.getState().communityFiles[5]).toMatchObject([{ name: 'current.wav' }]);
    useStore.setState({ user: null });
    expect(useStore.getState().communityFiles).toEqual({});
  });
});

describe('库列表缓存与store回写', () => {
  it('短时页面切换复用同一份列表，显式force仍取得新列表', async () => {
    let calls = 0;
    const fetcher = vi.fn().mockImplementation(async () => Response.json({ libraries: [{ id: ++calls }] })); vi.stubGlobal('fetch', fetcher);
    await useStore.getState().fetchLibraries(); await useStore.getState().fetchLibraries();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await useStore.getState().fetchLibraries('', { force: true });
    expect(fetcher).toHaveBeenCalledTimes(2); expect(useStore.getState().communityLibraries).toMatchObject([{ id: 2 }]);
  });
  it('强刷后的迟到旧列表既不能覆盖store，也不能污染下一次读取', async () => {
    const old = deferred<Response>(), fresh = deferred<Response>();
    const fetcher = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise); vi.stubGlobal('fetch', fetcher);
    const previous = useStore.getState().fetchLibraries(), current = useStore.getState().fetchLibraries('', { force: true });
    fresh.resolve(Response.json({ libraries: [{ id: 2 }] })); await current;
    old.resolve(Response.json({ libraries: [{ id: 1 }] })); await previous;
    expect(useStore.getState().communityLibraries).toMatchObject([{ id: 2 }]);
    await useStore.getState().fetchLibraries(); expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('搜索请求范围与取消', () => {
  it('首页默认全部，编辑器可选择files并传入AbortSignal', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ files: [], libraries: [], users: [] })));
    vi.stubGlobal('fetch', fetcher);
    await searchApi('clap', { format: 'wav' });
    expect(fetcher.mock.calls[0][0]).toBe('/api/search?q=clap&format=wav');
    fetcher.mockResolvedValue(new Response(JSON.stringify({ files: [], libraries: [], users: [] })));
    const controller = new AbortController();
    await searchApi('clap', {}, { scope: 'files', signal: controller.signal });
    expect(fetcher.mock.calls[1]).toEqual(['/api/search?q=clap&scope=files', { signal: controller.signal }]);
  });
});
