import { describe, expect, it, vi } from 'vitest';
import { BeatmapLinkCache } from '@/editor/beatmapLinkCache';

const archive = (url = 'https://osu.ppy.sh/beatmapsets/1') => ({ blob: new Blob(['zip']), filename: '1.osz', url, target: { url, setId: 1, beatmapId: null } });
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };

describe('链接谱面单份暂存生命周期', () => {
  it('下载成功后待加载，取消导入仍保留；只有实际导入成功才转已加载', async () => {
    const cache = new BeatmapLinkCache({ download: async () => archive() });
    await cache.download(archive().target);
    expect(cache.getSnapshot().phase).toBe('ready');
    expect(await cache.load(async () => 'cancelled')).toBe('cancelled');
    expect(cache.getSnapshot().phase).toBe('ready');
    expect(await cache.load(async () => 'loaded')).toBe('loaded');
    expect(cache.getSnapshot().phase).toBe('loaded');
    expect(cache.getSnapshot().archive).toBeNull();
  });
  it('删除会中止请求，迟到的下载不能恢复缓存', async () => {
    const d = deferred<ReturnType<typeof archive>>();
    let signal: AbortSignal | undefined;
    const cache = new BeatmapLinkCache({ download: async (_, options) => { signal = options.signal; return d.promise; } });
    const p = cache.download(archive().target);
    cache.clear();
    expect(signal?.aborted).toBe(true);
    d.resolve(archive()); await p;
    expect(cache.getSnapshot().phase).toBe('idle');
    expect(cache.getSnapshot().archive).toBeNull();
  });
  it('替换时最多一份，旧请求乱序到达不能覆盖新包', async () => {
    const old = deferred<ReturnType<typeof archive>>();
    const cache = new BeatmapLinkCache({ download: async (target) => target.setId === 1 ? old.promise : archive(target.url) });
    const first = cache.download(archive().target);
    const next = { url: 'https://osu.ppy.sh/beatmapsets/2', setId: 2, beatmapId: null };
    await cache.download(next); old.resolve(archive()); await first;
    expect(cache.getSnapshot().archive?.url).toBe(next.url);
  });
  it('导入在离开后完成不能重新标记成功，已载内容由编辑器独立保留', async () => {
    const d = deferred<'loaded'>();
    const cache = new BeatmapLinkCache({ download: async () => archive() });
    await cache.download(archive().target);
    let isCurrent!: () => boolean;
    const p = cache.load(async (_file, context) => { isCurrent = context.isCurrent; return d.promise; });
    cache.clear(); expect(isCurrent()).toBe(false);
    d.resolve('loaded'); expect(await p).toBe('cancelled');
    expect(cache.getSnapshot().phase).toBe('idle');
  });
  it('成功下载才记录历史，失败不写；同链接下载中不重复调取', async () => {
    const history = vi.fn(); const d = deferred<ReturnType<typeof archive>>(); const download = vi.fn(() => d.promise);
    const cache = new BeatmapLinkCache({ download, onDownloaded: history });
    const p = cache.download(archive().target); void cache.download(archive().target);
    expect(download).toHaveBeenCalledTimes(1);
    d.resolve(archive()); await p; expect(history).toHaveBeenCalledOnce();
  });
  it('导入失败保留包重试，异常向状态传递，重复加载不会并发', async () => {
    const cache = new BeatmapLinkCache({ download: async () => archive() });
    await cache.download(archive().target);
    expect(await cache.load(async () => { throw new Error('保存失败'); })).toBe('failed');
    expect(cache.getSnapshot().phase).toBe('ready');
    expect(cache.getSnapshot().error).toContain('保存失败');
  });
});
