import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ open: vi.fn(), get: vi.fn(), records: new Map<string, unknown>() }));
vi.mock('idb', () => ({ openDB: h.open }));
const staticUrl = '/samples/official/v2/normal/hitclap.wav';
const ticks = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
function database() {
  return {
    addEventListener() {},
    get: h.get,
    put: async (store: string, value: unknown, key: string) => { h.records.set(`${store}:${key}`, value); },
    getAllKeys: async () => [],
    transaction: () => ({ store: { get: async () => undefined, delete: async () => {} }, done: Promise.resolve() }),
  };
}

beforeEach(() => {
  vi.resetModules(); h.records.clear();
  h.get.mockReset().mockImplementation(async (store: string, key: string) => h.records.get(`${store}:${key}`));
  h.open.mockReset().mockResolvedValue(database());
  vi.stubGlobal('window', { location: new URL('http://localhost/') });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Explicit audition does not queue behind an optional IndexedDB read', () => {
  it('blocked database open delays static network fallback by at most the 100ms read budget', async () => {
    vi.useFakeTimers(); h.open.mockImplementation(() => new Promise(() => {}));
    const fetcher = vi.fn().mockResolvedValue(new Response('network-audio')); vi.stubGlobal('fetch', fetcher);
    const { getAudioBlob } = await import('@/lib/audioCache');
    const start = Date.now(), loading = getAudioBlob(staticUrl);
    await ticks(); await vi.advanceTimersByTimeAsync(99); expect(fetcher).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await (await loading).text()).toBe('network-audio');
    expect(Date.now() - start).toBe(100); expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await (await getAudioBlob(staticUrl)).text()).toBe('network-audio'); expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('a blocked get transaction is also bounded, and its late old value cannot replace the downloaded audio', async () => {
    vi.useFakeTimers(); const old = deferred<unknown>(); h.get.mockReturnValueOnce(old.promise);
    const fetcher = vi.fn().mockResolvedValue(new Response('fresh')); vi.stubGlobal('fetch', fetcher);
    const { getAudioBlob } = await import('@/lib/audioCache');
    const loading = getAudioBlob(staticUrl); await ticks();
    await vi.advanceTimersByTimeAsync(100); expect(await (await loading).text()).toBe('fresh');
    old.resolve({ blob: new Blob(['late-old']), ts: Date.now() }); await ticks();
    expect(await (await getAudioBlob(staticUrl)).text()).toBe('fresh'); expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('a warm persistent hit still avoids the network and enforces each consumer byte limit', async () => {
    h.records.set(`audio:${staticUrl}`, { blob: new Blob(['cached']), ts: Date.now() });
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const { getAudioBlob } = await import('@/lib/audioCache');
    await expect(getAudioBlob(staticUrl, { maxBytes: 3 })).rejects.toThrow('音频不能超过');
    expect(fetcher).not.toHaveBeenCalled();
    expect(await (await getAudioBlob(staticUrl, { maxBytes: 10 })).text()).toBe('cached');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('canceling the only consumer during a blocked cache lookup never falls through to a late network request', async () => {
    vi.useFakeTimers(); h.open.mockImplementation(() => new Promise(() => {}));
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const { getAudioBlob } = await import('@/lib/audioCache');
    const controller = new AbortController();
    const loading = getAudioBlob(staticUrl, { signal: controller.signal });
    const canceled = expect(loading).rejects.toMatchObject({ name: 'AbortError' });
    await ticks(); controller.abort(); await canceled;
    await vi.advanceTimersByTimeAsync(100); await ticks(); expect(fetcher).not.toHaveBeenCalled();
  });

  it('peak-cache lookup is bounded independently and preserves the cached normalization value on a hit', async () => {
    const record = { peaks: [[.5, -.8]], duration: .5, normGain: .63, ts: 1 };
    h.records.set(`peaks:${staticUrl}`, record);
    const { getPeaks } = await import('@/lib/audio/peaksCache');
    expect(await getPeaks(staticUrl)).toBe(record);
    vi.useFakeTimers(); const blocked = deferred<unknown>(); h.get.mockReturnValueOnce(blocked.promise);
    const loading = getPeaks(staticUrl); await ticks(); await vi.advanceTimersByTimeAsync(100);
    expect(await loading).toBeUndefined(); blocked.resolve(record); await ticks();
  });

  it('fast successful and failed cache reads do not leave a new read-budget timer pending', async () => {
    vi.useFakeTimers();
    const record = { peaks: [[.5]], duration: .5, normGain: .63, ts: 1 };
    h.records.set(`peaks:${staticUrl}`, record);
    const { cacheDb } = await import('@/lib/audioCache'); await cacheDb();
    const originalTimers = vi.getTimerCount();
    const { getPeaks } = await import('@/lib/audio/peaksCache');
    expect(await getPeaks(staticUrl)).toBe(record); expect(vi.getTimerCount()).toBe(originalTimers);
    h.get.mockRejectedValueOnce(new Error('closed transaction'));
    expect(await getPeaks(staticUrl)).toBeUndefined(); expect(vi.getTimerCount()).toBe(originalTimers);
  });
  it('blocked raw and peak reads overlap: full normalization and sink preparation finish after one 100ms budget', async () => {
    vi.useFakeTimers(); h.open.mockImplementation(() => new Promise(() => {}));
    const fetcher = vi.fn().mockResolvedValue(new Response('encoded-audio')); vi.stubGlobal('fetch', fetcher);
    const decode = vi.fn().mockResolvedValue({ duration: .25, numberOfChannels: 1, getChannelData: () => new Float32Array([1, -.5, .25]) });
    vi.stubGlobal('OfflineAudioContext', class { decodeAudioData = decode; });
    await import('../src/platformAdapter');
    const { LazySoundAudio } = await import('@/lib/audio/lazySoundAudio');
    const sink = { preview: vi.fn(), load: vi.fn().mockResolvedValue(undefined) };
    const audio = new LazySoundAudio(staticUrl, sink);
    const start = Date.now(), loading = audio.load();
    await ticks(); await vi.advanceTimersByTimeAsync(99); expect(sink.load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const record = await loading;
    expect(Date.now() - start).toBe(100); expect(record?.normGain).toBeCloseTo(.89);
    expect(decode).toHaveBeenCalledTimes(1); expect(sink.load).toHaveBeenCalledWith(expect.any(Blob), expect.objectContaining({ normGain: .89, duration: .25 }));
    expect(await audio.load()).toBe(record); expect(sink.load).toHaveBeenCalledTimes(1); expect(fetcher).toHaveBeenCalledTimes(1);
    audio.dispose();
  });
});
