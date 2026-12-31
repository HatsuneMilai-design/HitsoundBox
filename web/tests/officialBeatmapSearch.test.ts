import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfficialBeatmapHit, OfficialBeatmapSearchPage } from '@/types';

const h = vi.hoisted(() => ({
  query: 'electronic', account: null as number | null, session: 0,
  cursor: 0, refCursor: 0, memoCursor: 0, effectCursor: 0,
  values: [] as unknown[], refs: [] as { current: unknown }[],
  memos: [] as { deps: unknown[]; fn: unknown }[],
  effects: [] as { deps: unknown[]; cleanup?: () => void }[], jobs: [] as (() => void)[], fetch: vi.fn(),
}));
vi.mock('react', () => ({
  useState: (initial: unknown) => { const i = h.cursor++; if (!(i in h.values)) h.values[i] = initial; return [h.values[i], (value: unknown) => { h.values[i] = typeof value === 'function' ? (value as (previous: unknown) => unknown)(h.values[i]) : value; }]; },
  useRef: (initial: unknown) => h.refs[h.refCursor++] ??= { current: initial },
  useCallback: (fn: unknown, deps: unknown[]) => { const i = h.memoCursor++; if (!h.memos[i] || deps.some((v, j) => v !== h.memos[i].deps[j])) h.memos[i] = { fn, deps }; return h.memos[i].fn; },
  useEffect: (fn: () => void | (() => void), deps: unknown[]) => { const i = h.effectCursor++, previous = h.effects[i]; if (previous && deps.every((v, j) => v === previous.deps[j])) return; h.jobs.push(() => { previous?.cleanup?.(); const cleanup = fn(); h.effects[i] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined }; }); },
}));
vi.mock('@shared/lib/api', () => ({ apiSessionVersion: () => h.session, searchOfficialBeatmapsApi: h.fetch }));
import { useOfficialBeatmapSearch } from '@/components/useOfficialBeatmapSearch';

const page = (ids: number[], nextCursor: string | null = null): OfficialBeatmapSearchPage => ({
  beatmaps: ids.map(id => ({ beatmapset_id: id, title: 'Public map ' + id } as OfficialBeatmapHit)), nextCursor,
});
// eslint-disable-next-line react-hooks/rules-of-hooks -- 手动驱动已模拟的 hook 生命周期。
function renderHook() { h.cursor = h.refCursor = h.memoCursor = h.effectCursor = 0; const state = useOfficialBeatmapSearch(h.query, h.account); h.jobs.splice(0).forEach(job => job()); return state; }
async function settle() { for (let i = 0; i < 12; i++) await Promise.resolve(); return renderHook(); }
function deferred() { let resolve!: (value: OfficialBeatmapSearchPage) => void, reject!: (error: Error) => void; const promise = new Promise<OfficialBeatmapSearchPage>((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; }
beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(h, { query: 'electronic', account: null, session: 0, values: [], refs: [], memos: [], effects: [], jobs: [] });
  h.fetch.mockReset().mockResolvedValue(page([1]));
});
afterEach(() => { h.effects.forEach(effect => effect.cleanup?.()); vi.useRealTimers(); });

describe('独立官网谱面搜索', () => {
  it('500ms防抖，只依赖完整搜索词及账号，不向官网传入音效筛选或站内offset', async () => {
    renderHook(); await vi.advanceTimersByTimeAsync(499); expect(h.fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.fetch).toHaveBeenCalledExactlyOnceWith('electronic', null, { signal: expect.any(AbortSignal) });
    renderHook(); renderHook(); await vi.advanceTimersByTimeAsync(1000);
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });
  it('防抖期间切词只查询最终词，清空不查询且取消待执行任务', async () => {
    renderHook(); await vi.advanceTimersByTimeAsync(300); h.query = 'rock'; renderHook();
    await vi.advanceTimersByTimeAsync(499); expect(h.fetch).not.toHaveBeenCalled();
    h.query = ''; expect(renderHook()).toMatchObject({ beatmaps: [], loading: false, error: null });
    await vi.advanceTimersByTimeAsync(1000); expect(h.fetch).not.toHaveBeenCalled();
  });
  it('切词立即取消请求，旧成功或旧失败都不能覆盖新词结果', async () => {
    const old = deferred(); h.fetch.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page([2]));
    renderHook(); await vi.advanceTimersByTimeAsync(500); const signal = h.fetch.mock.calls[0][2].signal as AbortSignal;
    h.query = 'rock'; expect(renderHook().beatmaps).toEqual([]); expect(signal.aborted).toBe(true);
    old.resolve(page([1])); await settle(); expect(renderHook().beatmaps).toEqual([]);
    await vi.advanceTimersByTimeAsync(500); expect((await settle()).beatmaps.map(map => map.beatmapset_id)).toEqual([2]);
  });
  it('账号与session变化均清空旧卡片并取消请求，旧身份迟到失败不污染匿名结果', async () => {
    const old = deferred(); h.account = 7; h.fetch.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page([2]));
    renderHook(); await vi.advanceTimersByTimeAsync(500); const signal = h.fetch.mock.calls[0][2].signal as AbortSignal;
    h.account = null; h.session++; expect(renderHook().beatmaps).toEqual([]); expect(signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(500); old.reject(new Error('旧账号失败'));
    expect(await settle()).toMatchObject({ error: null, beatmaps: page([2]).beatmaps });
    h.session++; expect(renderHook().beatmaps).toEqual([]); await vi.advanceTimersByTimeAsync(500);
    expect(h.fetch).toHaveBeenCalledTimes(3);
  });
  it('首轮失败独立重试，成功空结果有loaded状态', async () => {
    h.fetch.mockRejectedValueOnce(new Error('官网暂不可用')).mockResolvedValueOnce(page([]));
    renderHook(); await vi.advanceTimersByTimeAsync(500); const failed = await settle();
    expect(failed).toMatchObject({ loaded: false, loading: false, error: '官网暂不可用', beatmaps: [] });
    await failed.loadMore(); expect(await settle()).toMatchObject({ loaded: true, loading: false, error: null, beatmaps: [], nextCursor: null });
    expect(h.fetch.mock.calls.map(call => call[1])).toEqual([null, null]);
  });
  it('官网游标失败保留已有卡片，重复点击合并请求，重试同游标并按set去重', async () => {
    const pending = deferred();
    h.fetch.mockResolvedValueOnce(page([1, 1], 'cursor-a')).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(page([1, 2]));
    renderHook(); await vi.advanceTimersByTimeAsync(500); const loaded = await settle();
    expect(loaded.beatmaps).toHaveLength(1); void loaded.loadMore(); void loaded.loadMore();
    expect(h.fetch).toHaveBeenCalledTimes(2); pending.reject(new Error('下一页断网'));
    const failed = await settle(); expect(failed).toMatchObject({ nextCursor: 'cursor-a', error: '下一页断网', beatmaps: page([1]).beatmaps });
    await failed.loadMore(); expect((await settle()).beatmaps).toEqual(page([1, 2]).beatmaps);
    expect(h.fetch.mock.calls.map(call => call[1])).toEqual([null, 'cursor-a', 'cursor-a']);
  });
  it('清空与卸载取消官网分页，不让迟到成功恢复结果', async () => {
    const old = deferred(); h.fetch.mockResolvedValueOnce(page([1], 'cursor-a')).mockReturnValueOnce(old.promise);
    renderHook(); await vi.advanceTimersByTimeAsync(500); void (await settle()).loadMore();
    const signal = h.fetch.mock.calls[1][2].signal as AbortSignal;
    h.query = ''; renderHook(); expect(signal.aborted).toBe(true);
    old.resolve(page([2])); expect((await settle()).beatmaps).toEqual([]);
    h.query = 'next'; h.fetch.mockReturnValueOnce(new Promise(() => {})); renderHook(); await vi.advanceTimersByTimeAsync(500);
    const lastSignal = h.fetch.mock.calls.at(-1)![2].signal as AbortSignal;
    h.effects.forEach(effect => effect.cleanup?.()); expect(lastSignal.aborted).toBe(true);
  });
  it('A到B再到A不会显示旧A卡片，旧渲染的翻页回调也不能请求新A', async () => {
    h.fetch.mockResolvedValueOnce(page([1], 'old-a')).mockResolvedValueOnce(page([2])).mockResolvedValueOnce(page([3]));
    renderHook(); await vi.advanceTimersByTimeAsync(500); const oldA = await settle();
    h.query = 'rock'; renderHook(); await vi.advanceTimersByTimeAsync(500); await settle();
    h.query = 'electronic'; expect(renderHook().beatmaps).toEqual([]);
    await oldA.loadMore(); expect(h.fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(500); expect((await settle()).beatmaps).toEqual(page([3]).beatmaps);
  });
  it('循环官网游标显示可重试错误，不无限翻页或丢失已加载卡片', async () => {
    h.fetch.mockResolvedValueOnce(page([1], 'cursor-a')).mockResolvedValueOnce(page([2], 'cursor-a'));
    renderHook(); await vi.advanceTimersByTimeAsync(500); await (await settle()).loadMore();
    expect(await settle()).toMatchObject({ error: '官网分页游标未前进，请重试', nextCursor: 'cursor-a', beatmaps: page([1]).beatmaps });
  });
});
