import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/platformAdapter';
import { LazySoundAudio } from '@/lib/audio/lazySoundAudio';

const h = vi.hoisted(() => ({ audio: vi.fn(), peaks: vi.fn(), decode: vi.fn(), put: vi.fn() }));
vi.mock('@shared/lib/audioCache', () => ({ getAudioBlob: h.audio }));
vi.mock('@shared/lib/audio/peaksCache', () => ({ getPeaks: h.peaks, decodePeaks: h.decode, putPeaks: h.put }));
const url = '/community/5/clap.wav';
const record = { peaks: [[.2, -.6]], duration: .5, normGain: .7, ts: 1 };
const ticks = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
function make() { const sink = { preview: vi.fn().mockResolvedValue(undefined), load: vi.fn().mockResolvedValue(undefined) }; return { sink, audio: new LazySoundAudio(url, sink) }; }
beforeEach(() => {
  h.audio.mockReset().mockResolvedValue(new Blob(['authorized-audio']));
  h.peaks.mockReset().mockResolvedValue(undefined); h.decode.mockReset().mockResolvedValue(record); h.put.mockReset().mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('LazySoundAudio preparation ordering and lifetime', () => {
  it('starts the authorized audio request and cached peaks together, using the unchanged gain only after the blob arrives', async () => {
    const blob = deferred<Blob>(), peaks = deferred<typeof record>();
    h.audio.mockReturnValue(blob.promise); h.peaks.mockReturnValue(peaks.promise);
    const { audio, sink } = make(); const loading = audio.load();
    expect(h.audio).toHaveBeenCalledExactlyOnceWith(url); expect(h.peaks).toHaveBeenCalledExactlyOnceWith(url);
    peaks.resolve(record); await ticks(); expect(sink.load).not.toHaveBeenCalled();
    blob.resolve(new Blob(['authorized-audio'])); expect(await loading).toBe(record);
    expect(sink.load).toHaveBeenCalledWith(expect.any(Blob), record); expect(h.decode).not.toHaveBeenCalled();
  });

  it('a peak-cache hit never bypasses an authorization failure from the actual audio request', async () => {
    h.peaks.mockResolvedValue(record); h.audio.mockRejectedValue(Object.assign(new Error('denied'), { status: 403 }));
    const { audio, sink } = make();
    await expect(audio.load()).rejects.toMatchObject({ status: 403 });
    expect(sink.load).not.toHaveBeenCalled(); expect(h.decode).not.toHaveBeenCalled(); expect(h.put).not.toHaveBeenCalled();
  });

  it('a miss still performs normalization once and reuses a successful preparation without reloading the media source', async () => {
    const { audio, sink } = make(); const first = audio.load();
    expect(audio.load()).toBe(first); expect(await first).toBe(record);
    expect(await audio.load()).toBe(record); expect(h.audio).toHaveBeenCalledTimes(1); expect(h.decode).toHaveBeenCalledTimes(1);
    expect(h.put).toHaveBeenCalledWith(url, record); expect(sink.load).toHaveBeenCalledTimes(1);
  });

  it('disposing during either read prevents late decode and sink preparation', async () => {
    const blob = deferred<Blob>(), peaks = deferred<typeof record | undefined>();
    h.audio.mockReturnValue(blob.promise); h.peaks.mockReturnValue(peaks.promise);
    const { audio, sink } = make(); const loading = audio.load(); audio.dispose();
    blob.resolve(new Blob(['late'])); peaks.resolve(undefined);
    expect(await loading).toBeNull(); expect(h.decode).not.toHaveBeenCalled(); expect(sink.load).not.toHaveBeenCalled();
  });

  it('disposing during normalization prevents its late completion from replacing the current media', async () => {
    const decoded = deferred<typeof record>(); h.decode.mockReturnValue(decoded.promise);
    const { audio, sink } = make(); const loading = audio.load(); await ticks(); expect(h.decode).toHaveBeenCalledTimes(1);
    audio.dispose(); decoded.resolve(record); expect(await loading).toBeNull(); expect(sink.load).not.toHaveBeenCalled(); expect(h.put).not.toHaveBeenCalled();
  });

  it('a failed download can be explicitly retried without duplicating a late cached-peaks completion', async () => {
    const peaks = deferred<typeof record>(); h.peaks.mockReturnValue(peaks.promise);
    h.audio.mockRejectedValueOnce(new Error('offline'));
    const { audio, sink } = make(); await expect(audio.load()).rejects.toThrow('offline');
    const retry = audio.load(); peaks.resolve(record); expect(await retry).toBe(record);
    expect(h.audio).toHaveBeenCalledTimes(2); expect(sink.load).toHaveBeenCalledTimes(1); expect(h.decode).not.toHaveBeenCalled();
  });

  it('an already-started preview finishes before the final source load, so it cannot overwrite prepared audio', async () => {
    const preview = deferred<void>(); h.peaks.mockResolvedValue(record);
    const { audio, sink } = make(); sink.preview.mockReturnValue(preview.promise);
    const drawing = audio.preview(); await ticks(); expect(sink.preview).toHaveBeenCalledTimes(1);
    const loading = audio.load(); await ticks(); expect(sink.load).not.toHaveBeenCalled();
    preview.resolve(); await drawing; expect(await loading).toBe(record); expect(sink.load).toHaveBeenCalledTimes(1);
  });
});
