import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { favoriteRequestRevision, favoriteTogglePending, fetchMyFavoritesApi, resetApiSession, soundLibraryId, toggleFavoriteApi } from '@/lib/api';
import { STABLE_BASE_URL } from '@/lib/officialStable';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const response = (body: unknown = {}) => new Response(JSON.stringify(body), { status: 200 });
beforeEach(() => resetApiSession());
afterEach(() => vi.unstubAllGlobals());

describe('收藏列表在途合并与身份/写入隔离', () => {
  it('真实stable静态卡片音源识别官方库，社区音源保持各自库身份', () => {
    expect(soundLibraryId({ baseUrl: STABLE_BASE_URL }, 2)).toBe(2);
    expect(soundLibraryId({ baseUrl: STABLE_BASE_URL }, null)).toBeNull();
    expect(soundLibraryId({ baseUrl: '/community/1' }, 2)).toBe(1);
    expect(soundLibraryId({ baseUrl: '/other/source' }, 2)).toBeNull();
  });
  it('同页同谱面多个按钮同时操作只发一个POST；完成后下次操作正常发出', async () => {
    const pending = deferred<Response>();
    const fetcher = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(response({ favorited: true, count: 1 }));
    vi.stubGlobal('fetch', fetcher);
    const first = toggleFavoriteApi('beatmap', '123', 7);
    expect(favoriteTogglePending('beatmap', '123')).toBe(true);
    expect(toggleFavoriteApi('beatmap', '123', 8)).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(1);
    pending.resolve(response({ favorited: false, count: 0 })); await first;
    expect(favoriteTogglePending('beatmap', '123')).toBe(false);
    await toggleFavoriteApi('beatmap', '123', 7);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('同类型同时取收藏只发一个请求，结果不长期缓存；不同类型独立', async () => {
    const pending = deferred<Response>();
    const fetcher = vi.fn().mockReturnValueOnce(pending.promise).mockImplementation(() => Promise.resolve(response({ file: [] })));
    vi.stubGlobal('fetch', fetcher);
    const first = fetchMyFavoritesApi();
    expect(fetchMyFavoritesApi()).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await fetchMyFavoritesApi('file');
    expect(fetcher).toHaveBeenCalledTimes(2);
    pending.resolve(response({ beatmap: [] })); await first;
    await fetchMyFavoritesApi();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('失败释放在途项，下次能够重试', async () => {
    const pending = deferred<Response>();
    const fetcher = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(response({ file: [] }));
    vi.stubGlobal('fetch', fetcher);
    const first = fetchMyFavoritesApi('file');
    const settled = Promise.allSettled([first, fetchMyFavoritesApi('file')]);
    pending.reject(new Error('offline'));
    expect((await settled).map((r) => r.status)).toEqual(['rejected', 'rejected']);
    await expect(fetchMyFavoritesApi('file')).resolves.toEqual({ file: [] });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('身份切换新请求不复用旧账号，旧请求完成也不会清掉新账号在途项', async () => {
    const old = deferred<Response>(); const fresh = deferred<Response>();
    const fetcher = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    vi.stubGlobal('fetch', fetcher);
    const previous = fetchMyFavoritesApi(); const revision = favoriteRequestRevision();
    resetApiSession();
    expect(favoriteRequestRevision()).toBeGreaterThan(revision);
    const current = fetchMyFavoritesApi();
    old.resolve(response({ library: [] })); await previous;
    expect(fetchMyFavoritesApi()).toBe(current);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fresh.resolve(response()); await current;
  });

  it.each([true, false])('收藏写入在开始与结束都作废旧列表，成功=%s；上传来源推荐ID传透', async (ok) => {
    const old = deferred<Response>(); const write = deferred<Response>(); const interim = deferred<Response>(); const fresh = deferred<Response>();
    const fetcher = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(write.promise).mockReturnValueOnce(interim.promise).mockReturnValueOnce(fresh.promise);
    vi.stubGlobal('fetch', fetcher);
    const before = fetchMyFavoritesApi(); const revision = favoriteRequestRevision();
    const toggle = toggleFavoriteApi('beatmap', '123', 7);
    const outcome = toggle.then(() => 'success', () => 'failure');
    expect(favoriteRequestRevision()).toBeGreaterThan(revision);
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ targetType: 'beatmap', targetId: '123', recommendationId: 7 });
    const during = fetchMyFavoritesApi(); const writingRevision = favoriteRequestRevision();
    write.resolve(ok ? response({ favorited: false, count: 0 }) : new Response(JSON.stringify({ error: 'failure' }), { status: 500 }));
    expect(await outcome).toBe(ok ? 'success' : 'failure');
    expect(favoriteRequestRevision()).toBeGreaterThan(writingRevision);
    const after = fetchMyFavoritesApi();
    old.resolve(response()); interim.resolve(response()); await Promise.all([before, during]);
    expect(fetchMyFavoritesApi()).toBe(after);
    expect(fetcher).toHaveBeenCalledTimes(4);
    fresh.resolve(response()); await after;
  });

  it('旧身份写入的迟到结果不作废新身份列表或改变其revision', async () => {
    const write = deferred<Response>(); const fresh = deferred<Response>();
    const fetcher = vi.fn().mockReturnValueOnce(write.promise).mockReturnValueOnce(fresh.promise);
    vi.stubGlobal('fetch', fetcher);
    const oldWrite = toggleFavoriteApi('library', '1');
    resetApiSession(); const revision = favoriteRequestRevision();
    const current = fetchMyFavoritesApi();
    write.resolve(response({ favorited: false, count: 0 })); await oldWrite;
    expect(favoriteRequestRevision()).toBe(revision);
    expect(fetchMyFavoritesApi()).toBe(current);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fresh.resolve(response()); await current;
  });
});

it('builds the signed-in favorite key cache when the response includes totals', async () => {
  const { useStore } = await import('@/store');
  const previous = useStore.getState().user;
  try {
    useStore.setState({ user: { id: 7 } as import('@/types').User, myFavoriteKeys: null });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      file: [{ target_type: 'file', target_id: '1:a.wav' }], counts: { library: 0, file: 40, beatmap: 0 },
    })));
    await useStore.getState().fetchMyFavoriteKeys();
    expect(useStore.getState().myFavoriteKeys).toEqual(new Set(['file:1:a.wav']));
  } finally { useStore.setState({ user: previous }); }
});

it('separates in-flight key and profile requests and retains the type filter', async () => {
  const fetcher = vi.fn().mockImplementation(() => Promise.resolve(response()));
  vi.stubGlobal('fetch', fetcher);
  const keys = fetchMyFavoritesApi();
  const profile = fetchMyFavoritesApi(undefined, { includeCounts: true });
  expect(fetchMyFavoritesApi(undefined, { includeCounts: true })).toBe(profile);
  await Promise.all([keys, profile, fetchMyFavoritesApi('file', { includeCounts: true })]);
  expect(fetcher.mock.calls.map(([url]) => String(url).split('/api/')[1])).toEqual([
    'favorites/mine', 'favorites/mine?include_counts=1', 'favorites/mine?type=file&include_counts=1',
  ]);
});
