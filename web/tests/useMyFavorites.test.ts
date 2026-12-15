import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FavoriteGroups } from '@/types';
const h = vi.hoisted(() => ({ userId: 7 as number | null, session: 0, revision: 0, cursor: 0, values: [] as unknown[], refs: [] as { current: number }[], refCursor: 0, memoCursor: 0, memos: [] as { deps: unknown[]; fn: unknown }[], effectCursor: 0, effects: [] as { deps: unknown[]; cleanup?: () => void }[], jobs: [] as (() => void)[], fetch: vi.fn() }));
vi.mock('react', () => ({
  useState: (initial: unknown) => { const i = h.cursor++; if (!(i in h.values)) h.values[i] = initial; return [h.values[i], (value: unknown) => { h.values[i] = typeof value === 'function' ? (value as (previous: unknown) => unknown)(h.values[i]) : value; }]; },
  useRef: (initial: number) => h.refs[h.refCursor++] ??= { current: initial },
  useCallback: (fn: unknown, deps: unknown[]) => { const i = h.memoCursor++; if (!h.memos[i] || deps.some((v, j) => v !== h.memos[i].deps[j])) h.memos[i] = { fn, deps }; return h.memos[i].fn; },
  useEffect: (fn: () => void | (() => void), deps: unknown[]) => { const i = h.effectCursor++, previous = h.effects[i]; if (previous && deps.every((v, j) => v === previous.deps[j])) return; h.jobs.push(() => { previous?.cleanup?.(); const cleanup = fn(); h.effects[i] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined }; }); },
}));
vi.mock('@/lib/api', () => ({ apiSessionVersion: () => h.session, favoriteRequestRevision: () => h.revision, fetchMyFavoritesApi: h.fetch }));
vi.mock('@/store', () => ({ useStore: Object.assign((fn: (s: unknown) => unknown) => fn({ user: h.userId === null ? null : { id: h.userId } }), { getState: () => ({ user: h.userId === null ? null : { id: h.userId } }) }) }));
import { useMyFavorites } from '@/lib/useMyFavorites';
const groups = { file: [{ id: 1, user_id: 7, target_type: 'file', target_id: '3:clap.wav' }], beatmap: [] } as unknown as FavoriteGroups;
// eslint-disable-next-line react-hooks/rules-of-hooks -- 本测试手动驱动已模拟的hook生命周期。
function renderHook() { h.cursor = h.refCursor = h.memoCursor = h.effectCursor = 0; const state = useMyFavorites(); h.jobs.splice(0).forEach((job) => job()); return state; }
async function settle() { for (let i = 0; i < 12; i++) await Promise.resolve(); return renderHook(); }
function deferred() { let resolve!: (value: FavoriteGroups) => void; const promise = new Promise<FavoriteGroups>((r) => { resolve = r; }); return { promise, resolve }; }
beforeEach(() => { Object.assign(h, { userId: 7, session: 0, revision: 0, values: [], refs: [], memos: [], effects: [], jobs: [] }); h.fetch.mockReset().mockResolvedValue(groups); });

describe('收藏列表读取与操作', () => {
  it('加载失败显式呈现，重试可以恢复列表', async () => {
    h.fetch.mockRejectedValueOnce(new Error('离线'));
    renderHook(); const failed = await settle();
    expect(failed.error).toBe('离线'); expect(failed.loading).toBe(false);
    await failed.refresh(); const loaded = renderHook();
    expect(loaded.groups).toEqual(groups); expect(loaded.error).toBeNull();
  });
  it('换号时立刻隐藏旧收藏，旧请求晚到不能写进新身份', async () => {
    const old = deferred(); h.fetch.mockReturnValueOnce(old.promise);
    renderHook(); h.userId = 8; h.session++;
    expect(renderHook().groups).toBeNull(); await settle(); old.resolve({ file: [], beatmap: [] });
    expect((await settle()).groups).toEqual(groups);
  });
  it('换号前已加载内容也不会闪给下一账号', async () => {
    renderHook(); await settle(); h.userId = 8; h.session++;
    expect(renderHook().groups).toBeNull();
  });
  it('同账号权限变化导致session更新时重新读取，不挂在加载状态', async () => {
    renderHook(); await settle(); h.session++;
    h.fetch.mockResolvedValue({ file: [], beatmap: [] });
    expect(renderHook().groups).toBeNull();
    const fresh = await settle(); expect(fresh.groups?.file).toEqual([]); expect(fresh.loading).toBe(false);
  });
  it('取消成功立即移除目标，晚到 GET 不能复活', async () => {
    renderHook(); const state = await settle(); const old = deferred(); h.fetch.mockReturnValueOnce(old.promise).mockResolvedValue({ file: [], beatmap: [] });
    void state.refresh(); h.revision++; state.changed('file', '3:clap.wav', false);
    expect(renderHook().groups?.file).toEqual([]); await settle(); old.resolve(groups);
    expect((await settle()).groups?.file).toEqual([]);
  });
  it('并行写入使 GET 过期时重新读取，加载状态不会挂住', async () => {
    const old = deferred(); h.fetch.mockReturnValueOnce(old.promise).mockResolvedValue({ file: [], beatmap: [] });
    renderHook(); h.revision++; old.resolve(groups); const state = await settle();
    expect(state.groups?.file).toEqual([]); expect(state.loading).toBe(false); expect(h.fetch).toHaveBeenCalledTimes(2);
  });
  it('卸载后请求不再更新列表', async () => {
    const old = deferred(); h.fetch.mockReturnValueOnce(old.promise); renderHook(); h.effects.forEach((effect) => effect.cleanup?.()); old.resolve(groups); await settle(); expect(renderHook().groups).toBeNull();
  });
});

it('decrements the full file count once on optimistic removal', async () => {
  h.fetch.mockResolvedValue({ ...groups, counts: { library: 2, file: 40, beatmap: 5 } });
  renderHook();
  const state = await settle();
  expect(h.fetch).toHaveBeenCalledWith(undefined, { includeCounts: true });
  state.changed('file', '3:clap.wav', false);
  expect(renderHook().groups?.counts).toEqual({ library: 2, file: 39, beatmap: 5 });
  state.changed('file', '3:clap.wav', false);
  expect(renderHook().groups?.counts?.file).toBe(39);
});
