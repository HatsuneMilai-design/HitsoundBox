import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfileBeatmap, ProfileBeatmapsPage, ProfileBeatmapType } from '@/types';

const h = vi.hoisted(() => ({
  osuId: 7, type: 'ranked' as ProfileBeatmapType,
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
vi.mock('@shared/lib/profileBeatmaps', async (original) => ({ ...await original<typeof import('@shared/lib/profileBeatmaps')>(), fetchProfileBeatmapCountsApi: h.fetch, fetchProfileBeatmapsApi: h.fetch }));
import { useProfileBeatmapCounts, useProfileBeatmaps } from '@/lib/useProfileBeatmaps';

const beatmap = (id: number): ProfileBeatmap => ({ beatmapset_id: id, beatmap_id: null, title: `Map ${id}`, artist: 'Artist', mapper: 'Mapper', difficulty: null, background: null, preview_url: null, bpm: 120, stars: null, osu_url: `https://osu.ppy.sh/beatmapsets/${id}`, status: 'ranked' });
const page = (ids: number[], nextOffset: number | null = null): ProfileBeatmapsPage => ({ beatmaps: ids.map(beatmap), nextOffset });
// eslint-disable-next-line react-hooks/rules-of-hooks -- 手动驱动已模拟的 hook 生命周期。
function renderHook() { h.cursor = h.refCursor = h.memoCursor = h.effectCursor = 0; const state = useProfileBeatmaps(h.osuId, h.type); h.jobs.splice(0).forEach((job) => job()); return state; }
async function settle() { for (let i = 0; i < 12; i++) await Promise.resolve(); return renderHook(); }
function deferred() {
  let resolve!: (value: ProfileBeatmapsPage) => void, reject!: (error: Error) => void;
  const promise = new Promise<ProfileBeatmapsPage>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
beforeEach(() => { Object.assign(h, { osuId: 7, type: 'ranked', values: [], refs: [], memos: [], effects: [], jobs: [] }); h.fetch.mockReset().mockResolvedValue(page([1])); });

describe('本人/公开个人主页的官网谱面分页', () => {
  it('请求使用查看者对应的 osu ID 和分类，空结果明确完成', async () => {
    h.fetch.mockResolvedValue(page([])); renderHook();
    expect(h.fetch).toHaveBeenCalledWith(7, 'ranked', 0, expect.any(AbortSignal));
    expect(await settle()).toMatchObject({ beatmaps: [], loaded: true, loading: false, error: null, nextOffset: null });
  });
  it('初始失败可重试，不伪装成空结果', async () => {
    h.fetch.mockRejectedValueOnce(new Error('官网暂不可用')); renderHook();
    const failed = await settle(); expect(failed).toMatchObject({ error: '官网暂不可用', loaded: false, loading: false });
    await failed.loadMore(); expect(renderHook().beatmaps).toEqual(page([1]).beatmaps);
  });
  it('加载更多失败保留已加载卡片，重试相同页并对重复谱面集去重', async () => {
    h.fetch.mockResolvedValueOnce(page([1, 2], 12)).mockRejectedValueOnce(new Error('断网')).mockResolvedValueOnce(page([2, 3]));
    renderHook(); await (await settle()).loadMore(); const failed = renderHook();
    expect(failed.beatmaps.map((map) => map.beatmapset_id)).toEqual([1, 2]); expect(failed.nextOffset).toBe(12);
    await failed.loadMore(); expect(renderHook().beatmaps.map((map) => map.beatmapset_id)).toEqual([1, 2, 3]);
    expect(h.fetch.mock.calls.map((call) => call[2])).toEqual([0, 12, 12]);
  });
  it('快速重复加载只发送一份下一页请求', async () => {
    const pending = deferred(); h.fetch.mockResolvedValueOnce(page([1], 12)).mockReturnValueOnce(pending.promise);
    renderHook(); const state = await settle(); void state.loadMore(); void state.loadMore();
    expect(h.fetch).toHaveBeenCalledTimes(2); pending.resolve(page([2])); expect((await settle()).beatmaps).toHaveLength(2);
  });
  it('切换个人主页立即隐藏旧卡片并取消旧请求，迟到响应不混入新用户', async () => {
    const pending = deferred(); h.fetch.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(page([8]));
    renderHook(); const oldSignal = h.fetch.mock.calls[0][3] as AbortSignal;
    h.osuId = 8; expect(renderHook().beatmaps).toEqual([]); expect(oldSignal.aborted).toBe(true);
    pending.resolve(page([7])); expect((await settle()).beatmaps.map((map) => map.beatmapset_id)).toEqual([8]);
  });
  it('A 到 B 再到 A，第一轮 A 的迟到失败不能覆盖最新结果', async () => {
    const pending = deferred(); h.fetch.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(page([8])).mockResolvedValueOnce(page([9]));
    renderHook(); h.osuId = 8; renderHook(); await settle(); h.osuId = 7; renderHook(); await settle();
    pending.reject(new Error('旧身份请求失败')); const state = await settle();
    expect(state.error).toBeNull(); expect(state.beatmaps.map((map) => map.beatmapset_id)).toEqual([9]);
  });
  it('切换类型也隔离旧内容与在途结果', async () => {
    renderHook(); await settle(); h.type = 'graveyard'; expect(renderHook().beatmaps).toEqual([]);
    expect(h.fetch).toHaveBeenLastCalledWith(7, 'graveyard', 0, expect.any(AbortSignal));
  });
  it('卸载取消请求且不更新已卸载状态', async () => {
    const pending = deferred(); h.fetch.mockReturnValueOnce(pending.promise); renderHook();
    h.effects.forEach((effect) => effect.cleanup?.()); const before = h.values[0]; pending.resolve(page([2])); await settle();
    expect((h.fetch.mock.calls[0][3] as AbortSignal).aborted).toBe(true); expect(h.values[0]).toBe(before);
  });
  it('官网过滤后的空页自动继续到作品，结束空结果可隐藏', async () => {
    h.fetch.mockResolvedValueOnce(page([], 12)).mockResolvedValueOnce(page([], 24)).mockResolvedValueOnce(page([3]));
    renderHook(); expect((await settle()).beatmaps.map((map) => map.beatmapset_id)).toEqual([3]);
    expect(h.fetch.mock.calls.map((call) => call[2])).toEqual([0, 12, 24]);
  });
  it('连续空页只自动读取四页，仍有下一页时保留继续查找入口', async () => {
    h.fetch.mockImplementation((_id: number, _type: string, offset: number) => Promise.resolve(page([], offset + 12)));
    renderHook(); const state = await settle();
    expect(h.fetch).toHaveBeenCalledTimes(4); expect(state).toMatchObject({ beatmaps: [], nextOffset: 48, loading: false, loaded: true });
  });
  it('空页继续查询失败时重试失败页，不重新扫描之前页面', async () => {
    h.fetch.mockResolvedValueOnce(page([], 12)).mockRejectedValueOnce(new Error('临时故障')).mockResolvedValueOnce(page([]));
    renderHook(); const state = await settle(); expect(state.nextOffset).toBe(12); await state.loadMore();
    expect(h.fetch.mock.calls.map((call) => call[2])).toEqual([0, 12, 12]); expect(renderHook()).toMatchObject({ loaded: true, error: null, nextOffset: null });
  });
  it('分页游标不前进时显示错误，避免重复或无限请求', async () => {
    h.fetch.mockResolvedValueOnce(page([], 0)); renderHook();
    expect((await settle()).error).toBe('谱面分页数据无效，请重试'); expect(h.fetch).toHaveBeenCalledTimes(1);
  });
});

function renderCounts(id: number, enabled = true) {
  h.cursor = h.effectCursor = h.refCursor = h.memoCursor = 0;
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Manually drive the mocked hook lifecycle.
  const counts = useProfileBeatmapCounts(id, enabled);
  h.jobs.splice(0).forEach(job => job());
  return counts;
}
describe('profile beatmap counts hook', () => {
  it('loads counts, clears immediately on switch and returns null on failure', async () => {
    const counts = { ranked: 8, pending: 0, guest: null, graveyard: 1 };
    h.fetch.mockResolvedValueOnce(counts).mockRejectedValueOnce(new Error('offline'));
    expect(renderCounts(7)).toBeNull();
    await Promise.resolve();
    expect(renderCounts(7)).toEqual(counts);
    expect(renderCounts(8)).toBeNull();
    expect(h.fetch.mock.calls[0][1].aborted).toBe(true);
    await Promise.resolve();
    expect(renderCounts(8)).toBeNull();
  });
  it('skips disabled and invalid ids and aborts on unmount', () => {
    expect(renderCounts(7, false)).toBeNull();
    expect(renderCounts(-1)).toBeNull();
    expect(h.fetch).not.toHaveBeenCalled();
    h.fetch.mockReturnValue(new Promise(() => {}));
    renderCounts(7);
    h.effects.forEach(effect => effect.cleanup?.());
    expect(h.fetch.mock.calls[0][1].aborted).toBe(true);
  });
});
