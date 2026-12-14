import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorWaveform } from '@/editor/audio/waveform';
import { setMasterBusVolume } from '@/editor/audio/outputBus';
import type { AudioBufferLike, AudioContextLike } from '@/editor/audio/trackPlayer';
import { SampleCache } from '@/editor/hitsound/sampleCache';
import { OSZ_MAX_AUDIO_SECONDS } from '@/editor/import/audioGuard';

function makeAudioBuffer(durationSec: number, sampleRate = 44100, channels = 2, value = 0.5): AudioBufferLike {
  const frames = Math.max(1, Math.round(durationSec * sampleRate));
  const data = Array.from({ length: channels }, () => new Float32Array(frames).fill(value));
  return {
    duration: durationSec,
    sampleRate,
    numberOfChannels: channels,
    getChannelData: (c) => data[c],
  };
}

function makeFakeContext(bytesPerDecode = 1024): AudioContextLike {
  const frames = Math.max(1, Math.floor(bytesPerDecode / 8));
  return {
    currentTime: 0,
    sampleRate: 44100,
    state: 'running',
    destination: {},
    resume: async () => {},
    createBufferSource: () => ({
      buffer: null,
      playbackRate: { value: 1, setTargetAtTime() {} },
      connect() {},
      disconnect() {},
      start() {},
      stop() {},
      onended: null,
    }),
    createGain: () => ({
      gain: { value: 1, setTargetAtTime() {} },
      connect() {},
      disconnect() {},
    }),
    createWaveShaper: () => ({
      curve: null,
      oversample: 'none',
      connect() {},
    }),
    decodeAudioData: async () => makeAudioBuffer(frames / 44100, 44100, 2, 0.25),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock('idb');
  vi.doUnmock('music-metadata');
  vi.doUnmock('signalsmith-stretch');
  setMasterBusVolume(1);
});

describe('EditorWaveform worker offload & fallback', () => {
  it('falls back to synchronous calculation when Worker is undefined', () => {
    vi.stubGlobal('Worker', undefined);
    const waveform = new EditorWaveform();
    const buf = makeAudioBuffer(0.05, 44100, 1, 0.75);
    waveform.setBuffer(buf);
    expect(waveform.ready).toBe(true);
    expect(waveform.peaksData?.max[0]).toBeCloseTo(0.75, 5);
    waveform.dispose();
  });

  it('offloads peaks calculation to Worker without detaching source AudioBuffer and ignores stale results', () => {
    const workers: Array<{
      onmessage: ((e: MessageEvent) => void) | null;
      onerror: ((e: Event) => void) | null;
      postMessage: ReturnType<typeof vi.fn>;
      terminate: ReturnType<typeof vi.fn>;
    }> = [];
    class FakeWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      postMessage = vi.fn();
      terminate = vi.fn();
      constructor() {
        workers.push(this);
      }
    }
    vi.stubGlobal('Worker', FakeWorker);

    const waveform = new EditorWaveform();
    const buf1 = makeAudioBuffer(0.02, 44100, 2, 0.4);
    const buf2 = makeAudioBuffer(0.03, 44100, 2, 0.8);

    waveform.setBuffer(buf1);
    const revDuringFirst = waveform.revision;
    expect(waveform.ready).toBe(false);
    expect(workers).toHaveLength(1);
    // Source AudioBuffer must remain intact (not detached)
    expect(buf1.getChannelData(0).byteLength).toBeGreaterThan(0);

    // Rapid switch cancels first worker and starts second
    waveform.setBuffer(buf2);
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);
    expect(workers).toHaveLength(2);

    // Late message from stale worker is ignored
    const posted1 = workers[0].postMessage.mock.calls[0][0] as { id: number };
    workers[0].onmessage?.({
      data: { id: posted1.id, min: new Float32Array([-0.1]), max: new Float32Array([0.1]), durationMs: 20 },
    } as MessageEvent);
    expect(waveform.ready).toBe(false);

    // Message from active worker populates peaks and advances revision
    const posted2 = workers[1].postMessage.mock.calls[0][0] as { id: number };
    workers[1].onmessage?.({
      data: { id: posted2.id, min: new Float32Array([-0.8]), max: new Float32Array([0.8]), durationMs: 30 },
    } as MessageEvent);
    expect(waveform.ready).toBe(true);
    expect(waveform.revision).toBeGreaterThan(revDuringFirst);
    expect(waveform.durationMs).toBe(30);
    expect(workers[1].terminate).toHaveBeenCalledTimes(1);
    waveform.dispose();
  });
});

describe('SampleCache unpinned PCM LRU eviction', () => {
  it('evicts oldest unpinned entries by count/bytes while keeping prime() and blob: entries pinned', async () => {
    const cache = new SampleCache({
      context: makeFakeContext(1024),
      fetcher: async () => new ArrayBuffer(8),
      maxCachedEntries: 2,
      maxCachedPcmBytes: 2048,
    });

    const skinBuf = makeAudioBuffer(0.01, 44100, 2);
    cache.prime('/skin/hitnormal.wav', skinBuf);
    await cache.get('blob:embedded-sample');

    await cache.get('/lib/a.wav');
    await cache.get('/lib/b.wav');
    expect(cache.fetchedCount).toBe(3);

    // Refresh /lib/a.wav recency, then insert /lib/c.wav -> /lib/b.wav is evicted
    await cache.get('/lib/a.wav');
    await cache.get('/lib/c.wav');
    expect(cache.fetchedCount).toBe(4);

    // Re-fetching /lib/b.wav triggers network fetch; /lib/a.wav, skin, and blob: remain cached
    await cache.get('/skin/hitnormal.wav');
    await cache.get('blob:embedded-sample');
    await cache.get('/lib/a.wav');
    expect(cache.fetchedCount).toBe(4);

    await cache.get('/lib/b.wav');
    expect(cache.fetchedCount).toBe(5);
  });

  it('does not retain a single oversized unpinned buffer past maxCachedPcmBytes', async () => {
    const cache = new SampleCache({
      context: makeFakeContext(4096),
      fetcher: async () => new ArrayBuffer(8),
      maxCachedEntries: 4,
      maxCachedPcmBytes: 1024,
    });

    const buf = await cache.get('/lib/huge.wav');
    expect(buf.numberOfChannels).toBe(2);
    expect(cache.cachedCount).toBe(0);
  });
});

describe('IndexedDB index-based cache eviction (audioCache & peaksCache)', () => {
  it('evicts oldest entries without calling store.get() on every write after initial seed', async () => {
    vi.resetModules();
    const storeRecords = new Map<string, { blob?: Blob; peaks?: number[][]; duration?: number; normGain?: number; ts: number }>();
    let txGetCalls = 0;
    let txDeleteCalls = 0;

    for (let i = 0; i < 200; i++) {
      storeRecords.set(`/samples/seed-${i}.wav`, {
        blob: new Blob([new Uint8Array(10)]),
        peaks: [[0.1]],
        duration: 0.5,
        normGain: 1,
        ts: i + 1,
      });
    }

    vi.doMock('idb', () => ({
      openDB: vi.fn(async () => ({
        addEventListener() {},
        get: async (_store: string, key: string) => storeRecords.get(key),
        put: async (_store: string, value: { blob?: Blob; peaks?: number[][]; duration?: number; normGain?: number; ts: number }, key: string) => {
          storeRecords.set(key, value);
        },
        getAllKeys: async () => [...storeRecords.keys()],
        transaction: () => ({
          store: {
            get: async (key: string) => {
              txGetCalls++;
              return storeRecords.get(key);
            },
            delete: async (key: string) => {
              txDeleteCalls++;
              storeRecords.delete(key);
            },
          },
          done: Promise.resolve(),
        }),
      })),
    }));

    vi.stubGlobal('window', { location: new URL('http://localhost/') });
    const fetcher = vi.fn(async () => new Response(new Uint8Array(10)));
    vi.stubGlobal('fetch', fetcher);

    const { getAudioBlob } = await import('@/lib/audioCache');
    const { putPeaks } = await import('@/lib/audio/peaksCache');

    // First write seeds index once (200 gets) and deletes 1 oldest
    await getAudioBlob('/samples/new-1.wav');
    await new Promise((r) => setTimeout(r, 10));
    const getsAfterSeed = txGetCalls;
    expect(getsAfterSeed).toBe(200);
    expect(txDeleteCalls).toBe(1);
    expect(storeRecords.has('/samples/seed-0.wav')).toBe(false);

    // Subsequent writes perform 0 store.get() calls!
    await getAudioBlob('/samples/new-2.wav');
    await getAudioBlob('/samples/new-3.wav');
    await new Promise((r) => setTimeout(r, 10));
    expect(txGetCalls).toBe(getsAfterSeed);
    expect(txDeleteCalls).toBe(3);

    // peaksCache also seeds once and evicts without reading records again
    const getsBeforePeaks = txGetCalls;
    await putPeaks('/samples/p-1.wav', { peaks: [[0.2]], duration: 0.5, normGain: 0.9 });
    const getsAfterPeaksSeed = txGetCalls;
    expect(getsAfterPeaksSeed - getsBeforePeaks).toBe(200);
    await putPeaks('/samples/p-2.wav', { peaks: [[0.3]], duration: 0.5, normGain: 0.9 });
    expect(txGetCalls).toBe(getsAfterPeaksSeed);
  });
});

describe('peaksCache extraction from decoded audition buffer', () => {
  it('extracts peaks and populates peaksCache without calling OfflineAudioContext', async () => {
    vi.resetModules();
    const offlineSpy = vi.fn();
    vi.stubGlobal('OfflineAudioContext', offlineSpy);
    vi.stubGlobal('window', { location: new URL('http://localhost/') });

    const { extractPeaksFromBuffer, getPeaks, seedPeaksFromBuffer } = await import('@/lib/audio/peaksCache');
    const buf = makeAudioBuffer(0.5, 44100, 1, 0.5);
    const extracted = extractPeaksFromBuffer(buf);
    expect(extracted.peaks).toHaveLength(1);
    expect(extracted.peaks[0]).toHaveLength(4000);
    expect(extracted.normGain).toBe(1);

    seedPeaksFromBuffer('/community/9/snare.wav', buf, 0.89);
    await Promise.resolve();
    const hit = await getPeaks('/community/9/snare.wav');
    expect(hit?.normGain).toBe(0.89);
    expect(hit?.duration).toBe(0.5);
    expect(offlineSpy).not.toHaveBeenCalled();
  });
});

describe('Workshop pre-resample cache & standalone PeakLimiter isolation', () => {
  it('resamples a non-44.1kHz sample only once across multiple renderPatch calls', async () => {
    vi.resetModules();
    const offlineSampleRates: number[] = [];

    class FakeOfflineAudioContext {
      readonly sampleRate: number;
      readonly destination = {};
      constructor(_ch: number, _len: number, sr: number) {
        this.sampleRate = sr;
        offlineSampleRates.push(sr);
      }
      createGain() {
        return { gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect(n: unknown) { return n; } };
      }
      createBufferSource() {
        return { buffer: null, playbackRate: { value: 1 }, connect(n: unknown) { return n; }, start() {} };
      }
      async startRendering() {
        const ch = new Float32Array(4410).fill(0.1);
        return {
          duration: 0.1,
          length: 4410,
          sampleRate: this.sampleRate,
          numberOfChannels: 2,
          getChannelData: () => ch,
          copyToChannel() {},
        };
      }
      get audioWorklet() {
        return {};
      }
    }
    vi.stubGlobal('OfflineAudioContext', FakeOfflineAudioContext);
    vi.doMock('signalsmith-stretch', () => ({
      default: async () => ({
        addBuffers: async () => {},
        schedule: async () => {},
        connect() {},
        disconnect() {},
        port: { close() {} },
      }),
    }));

    const { renderPatch } = await import('@/workshop/render');
    const { DEFAULT_PATCH } = await import('@/workshop/model');
    const sample48k = makeAudioBuffer(0.1, 48000, 2, 0.25) as unknown as AudioBuffer;
    const patch = { ...DEFAULT_PATCH, mode: 'sample' as const, pitchMode: 'stretch' as const, start: 0, end: 0.1, effects: [] };

    await renderPatch(patch, sample48k, 62, true);
    await renderPatch(patch, sample48k, 65, true);

    // 1 resample context + 2 render contexts = 3 total (not 4!)
    expect(offlineSampleRates).toHaveLength(3);
  });

  it('WorkshopPlayer routes through standalone PeakLimiter bus without reacting to editor master volume', async () => {
    const gains: Array<{ gain: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> }; connect: ReturnType<typeof vi.fn> }> = [];
    class MockWorkshopContext {
      state = 'running';
      currentTime = 0;
      sampleRate = 44100;
      destination = {};
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createGain = () => {
        const g = { gain: { value: 1, setTargetAtTime: vi.fn() }, connect: vi.fn((t: unknown) => t), disconnect: vi.fn() };
        gains.push(g);
        return g;
      };
      createWaveShaper = () => ({ curve: null, oversample: 'none', connect: vi.fn((t: unknown) => t) });
    }

    const { WorkshopPlayer } = await import('@/workshop/player');
    const wp = new WorkshopPlayer(() => {}, undefined, () => new MockWorkshopContext() as unknown as AudioContext);
    wp.audioContext();
    const busInputGain = gains[1]; // [0]=output, [1]=limiterBus.input
    expect(busInputGain.gain.value).toBe(1);

    setMasterBusVolume(0.2);
    expect(busInputGain.gain.value).toBe(1);
    wp.dispose();
  });
});

describe('assertOszAudioWithinBudget', () => {
  it('rejects tracks exceeding duration or PCM limit, allows normal tracks, and fails open on unparseable headers', async () => {
    vi.resetModules();
    let mode: 'long' | 'huge-pcm' | 'ok' | 'error' = 'ok';
    vi.doMock('music-metadata', () => ({
      parseBuffer: async () => {
        if (mode === 'error') throw new Error('unrecognized container');
        if (mode === 'long') return { format: { duration: OSZ_MAX_AUDIO_SECONDS + 10, sampleRate: 44100, numberOfChannels: 2 } };
        if (mode === 'huge-pcm') return { format: { duration: 1800, sampleRate: 192000, numberOfChannels: 2 } };
        return { format: { duration: 180, sampleRate: 44100, numberOfChannels: 2 } };
      },
    }));

    await import('../src/platformAdapter');
    const { assertOszAudioWithinBudget: check } = await import('@/editor/import/audioGuard');
    await expect(check(new Uint8Array(8))).resolves.toBeUndefined();

    mode = 'long';
    await expect(check(new Uint8Array(8))).rejects.toThrow('45 分钟');

    mode = 'huge-pcm';
    await expect(check(new Uint8Array(8))).rejects.toThrow('512 MiB');

    mode = 'error';
    await expect(check(new Uint8Array(8))).resolves.toBeUndefined();
  });
});
