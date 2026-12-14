import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudApi, CloudSaveList } from '@/editor/cloud/cloudApi';
const h = vi.hoisted(() => ({ cursor: 0, refCursor: 0, memoCursor: 0, effectCursor: 0, values: [] as unknown[], refs: [] as { current: unknown }[], memos: [] as { deps: unknown[]; fn: unknown }[], effects: [] as { deps: unknown[]; cleanup?: () => void }[], jobs: [] as (() => void)[], fetch: vi.fn(), userId: 1, fileKey: 'p1' as string | null }));
vi.mock('react', () => ({
  useState: (initial: unknown) => { const index = h.cursor++; if (!(index in h.values)) h.values[index] = initial; return [h.values[index], (value: unknown) => { h.values[index] = typeof value === 'function' ? (value as (previous: unknown) => unknown)(h.values[index]) : value; }]; },
  useRef: (initial: unknown) => h.refs[h.refCursor++] ??= { current: initial },
  useCallback: (fn: unknown, deps: unknown[]) => { const index = h.memoCursor++; if (!h.memos[index] || deps.some((value, i) => value !== h.memos[index].deps[i])) h.memos[index] = { fn, deps }; return h.memos[index].fn; },
  useEffect: (fn: () => void | (() => void), deps: unknown[]) => { const index = h.effectCursor++, previous = h.effects[index]; if (previous && deps.every((value, i) => value === previous.deps[i])) return; h.jobs.push(() => { previous?.cleanup?.(); const cleanup = fn(); h.effects[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined }; }); },
}));
import { useCloudVersions } from '@/editor/useCloudVersions';
const api = { listSaves: h.fetch } as unknown as CloudApi;
const page = (ids: string[], nextCursor: string | null = null): CloudSaveList => ({ saves: ids.map(id => ({ id, fileKey: h.fileKey!, name: id, createdAt: 1, size: 1 })), usedBytes: 0, capBytes: 100, nextCursor });
// eslint-disable-next-line react-hooks/rules-of-hooks -- 手动驱动已模拟的hook生命周期。
function renderHook() { h.cursor = h.refCursor = h.memoCursor = h.effectCursor = 0; const result = useCloudVersions(api, h.userId, h.fileKey); h.jobs.splice(0).forEach(job => job()); return result; }
const settle = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); return renderHook(); };
const deferred = () => { let resolve!: (page: CloudSaveList) => void; const promise = new Promise<CloudSaveList>(r => { resolve = r; }); return { promise, resolve }; };
beforeEach(() => { Object.assign(h, { values: [], refs: [], memos: [], effects: [], jobs: [], userId: 1, fileKey: 'p1' }); h.fetch.mockReset().mockResolvedValue(page(['latest'])); });
describe('历史菜单／发送窗口单文件版本分页', () => {
  it('关闭时不请求，打开后按文件读取；追加去重、下一页失败保留内容且可重试', async () => {
    h.fileKey = null; renderHook(); expect(h.fetch).not.toHaveBeenCalled();
    h.fileKey = 'p1'; h.fetch.mockResolvedValueOnce(page(['latest'], '100:10')).mockRejectedValueOnce(new Error('断网')).mockResolvedValueOnce(page(['latest', 'older']));
    renderHook(); await (await settle()).loadMore(); const failed = renderHook(); expect(failed.error).toBe('断网'); expect(failed.saves.map(save => save.id)).toEqual(['latest']);
    await failed.loadMore(); expect(renderHook().saves.map(save => save.id)).toEqual(['latest', 'older']);
  });
  it('快速重复加载合并；切账号或文件取消旧请求，迟到结果不串数据', async () => {
    const pending = deferred(); h.fetch.mockReturnValueOnce(pending.promise); renderHook(); const signal = h.fetch.mock.calls[0][1] as AbortSignal;
    void renderHook().loadMore(); expect(h.fetch).toHaveBeenCalledTimes(1);
    h.userId = 2; h.fileKey = 'p2'; h.fetch.mockResolvedValueOnce(page(['new'])); expect(renderHook().saves).toEqual([]);
    expect(signal.aborted).toBe(true); pending.resolve(page(['old'])); expect((await settle()).saves.map(save => save.id)).toEqual(['new']);
  });
  it('不前进的游标明确报错，保留上一页而非无限继续', async () => {
    h.fetch.mockResolvedValueOnce(page(['a'], '100:10')).mockResolvedValueOnce(page(['b'], '100:10'));
    renderHook(); await (await settle()).loadMore(); expect(renderHook().error).toContain('未前进'); expect(renderHook().saves.map(save => save.id)).toEqual(['a']);
  });
});
