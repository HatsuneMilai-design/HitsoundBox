import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { parseLiveStoredDifficulty } from '@/editor/live/liveDifficulty';
import { applyLiveOpToData, isValidLiveOp } from '@/editor/live/protocol';
import { validateTransferredBeatmap } from '@/editor/cloud/transferBundle';
import { parseOsu } from '@/editor/import/osuParser';
import { bSplineToPiecewiseLinear } from '@/editor/objects/sliderPath';
import { defaultHitSample, defaultHitSound } from '@/editor/objects/hitObject';
import { fetchPublicSettings, invalidatePublicSettings, resolveSoundFetchUrl } from '@/lib/api';
import { importOsz } from '@/editor/import/oszImport';
import { resolveParticipantAvatarUrl } from '@/editor/live/liveOverviewPinsLayout';
import { resolveLoginErrorMessage } from '@/lib/loginError';
import { safeHttpUrl } from '@/lib/safeUrl';
import { musicDucking } from '@/lib/audio/musicDucking';
import { DEFAULT_PATCH, type Patch } from '@/workshop/model';
import { WorkshopPlayer } from '@/workshop/player';

function createMockAudioContext() {
  const startedSources: Array<{ loop: boolean; onended: (() => void) | null; stop: ReturnType<typeof vi.fn> }> = [];
  const ctx = {
    state: 'running' as AudioContextState,
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createGain: vi.fn(() => ({
      gain: {
        value: 1,
        cancelScheduledValues: vi.fn(),
        setTargetAtTime: vi.fn(),
      },
      connect: vi.fn((target: unknown) => target),
      disconnect: vi.fn(),
    })),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
      connect: vi.fn((target: unknown) => target),
    })),
    createBufferSource: vi.fn(() => {
      const src = {
        buffer: null as AudioBuffer | null,
        loop: false,
        onended: null as (() => void) | null,
        connect: vi.fn((target: unknown) => target),
        disconnect: vi.fn(),
        start: vi.fn(() => {
          startedSources.push(src);
        }),
        stop: vi.fn(),
      };
      return src;
    }),
  };
  return { ctx: ctx as unknown as AudioContext, startedSources };
}

function makeFakeBuffer(length = 4410): AudioBuffer {
  return { length, numberOfChannels: 2 } as unknown as AudioBuffer;
}

describe('live protocol & difficulty sanitization regressions', () => {
  it('validates slider spanCount bounds in isValidLiveOp', () => {
    const baseSlider = {
      id: 's1',
      kind: 'slider' as const,
      time: 1000,
      x: 100,
      y: 100,
      newCombo: false,
      comboOffset: 0,
      curveType: 'L' as const,
      curvePoints: [{ x: 100, y: 100 }, { x: 200, y: 100 }],
      pixelLength: 100,
      edgeSounds: [],
      edgeSets: [],
      hitSound: defaultHitSound(),
      hitSample: defaultHitSample(),
    };

    expect(isValidLiveOp({ kind: 'add-objects', objects: [{ ...baseSlider, spanCount: 0 }] })).toBe(false);
    expect(isValidLiveOp({ kind: 'add-objects', objects: [{ ...baseSlider, spanCount: -2 }] })).toBe(false);
    expect(isValidLiveOp({ kind: 'add-objects', objects: [{ ...baseSlider, spanCount: 4097 }] })).toBe(false);
    expect(isValidLiveOp({ kind: 'add-objects', objects: [{ ...baseSlider, spanCount: 2 }] })).toBe(true);
  });

  it('whitelists set-difficulty and set-metadata fields and ignores prototype pollution keys', () => {
    const data = createEmptyBeatmapData();
    const assets = { audio: null, background: null, embeddedSamples: {} };
    const diffPayload = JSON.parse('{"ar":9.5,"cs":4.2,"__proto__":{"polluted":true},"evil":123}');
    applyLiveOpToData(data, assets, { kind: 'set-difficulty', difficulty: diffPayload });

    expect(data.difficulty.ar).toBe(9.5);
    expect(data.difficulty.cs).toBe(4.2);
    expect('evil' in data.difficulty).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const metaPayload = JSON.parse('{"title":"Safe Title","creator":"Mapper","constructor":{"bad":1},"extra":"nope"}');
    applyLiveOpToData(data, assets, { kind: 'set-metadata', metadata: metaPayload });

    expect(data.metadata.title).toBe('Safe Title');
    expect(data.metadata.creator).toBe('Mapper');
    expect('extra' in data.metadata).toBe(false);
  });

  it('strips forbidden prototype keys from parsed live difficulty sampleMap', () => {
    const bm = createEmptyBeatmapData();
    const json = JSON.stringify({
      kind: 'beatmap',
      beatmap: bm,
      formatVersion: 14,
      sampleMap: JSON.parse('{"normal-hitnormal.wav":"a.wav","__proto__":"bad","constructor":"bad","prototype":"bad"}'),
    });

    const parsed = parseLiveStoredDifficulty(json);
    expect(parsed.kind).toBe('beatmap');
    if (parsed.kind === 'beatmap') {
      expect(parsed.sampleMap['normal-hitnormal.wav']).toBe('a.wav');
      expect(Object.prototype.hasOwnProperty.call(parsed.sampleMap, '__proto__')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(parsed.sampleMap, 'constructor')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(parsed.sampleMap, 'prototype')).toBe(false);
    }
  });
});

describe('WorkshopPlayer ducking & fast-tap regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('cancels stale in-flight noteOn on early noteOff and releases musicDucking cleanly', async () => {
    const releaseSpy = vi.spyOn(musicDucking, 'releaseDuck');
    let resolveRender!: (buf: AudioBuffer) => void;
    const { ctx, startedSources } = createMockAudioContext();
    const render = vi.fn(() => new Promise<AudioBuffer>((r) => { resolveRender = r; }));

    const player = new WorkshopPlayer(() => {}, render, () => ctx, 'workshop');
    const oneShotPatch: Patch = { ...structuredClone(DEFAULT_PATCH), mode: 'synth', loop: false };
    player.configure(oneShotPatch, null);

    const p1 = player.noteOn('key:a', 60, 0.8);
    await Promise.resolve();
    player.noteOff('key:a'); // Released before render finishes -> must not play phantom note
    resolveRender(makeFakeBuffer());
    await p1;

    expect(startedSources).toHaveLength(0);
    expect(releaseSpy).toHaveBeenCalledWith('workshop');
    player.dispose();
  });

  it('releases musicDucking when stopAll or dispose interrupts an in-flight noteOn or playBuffer', async () => {
    const releaseSpy = vi.spyOn(musicDucking, 'releaseDuck');
    let resolveDuck!: () => void;
    vi.spyOn(musicDucking, 'requestDuck').mockImplementation(
      () => new Promise<void>((r) => { resolveDuck = r; }),
    );

    const { ctx, startedSources } = createMockAudioContext();
    const player = new WorkshopPlayer(() => {}, vi.fn(async () => makeFakeBuffer()), () => ctx, 'workshop');

    const playPromise = player.playBuffer(makeFakeBuffer());
    await Promise.resolve();
    player.stopAll();
    resolveDuck();
    await playPromise;

    expect(startedSources).toHaveLength(0);
    expect(releaseSpy).toHaveBeenCalledWith('workshop');
    player.dispose();
  });
});

describe('fetchPublicSettings error handling regression', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    invalidatePublicSettings();
    vi.restoreAllMocks();
  });

  it('does not cache fallback defaults on transient fetch failure and recovers on retry', async () => {
    invalidatePublicSettings();
    let attempt = 0;
    globalThis.fetch = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('network down');
      return new Response(
        JSON.stringify({
          uploadMaxMB: 120,
          allowedFormats: ['wav'],
          commentsEnabled: false,
          ratingsEnabled: true,
          reviewMode: 'all',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const fallback = await fetchPublicSettings();
    expect(fallback.uploadMaxMB).toBe(200);
    expect(fallback.commentsEnabled).toBe(true);

    const recovered = await fetchPublicSettings();
    expect(recovered.uploadMaxMB).toBe(120);
    expect(recovered.commentsEnabled).toBe(false);
    expect(attempt).toBe(2);
  });
});

import { OutputLatencyTracker } from '@/editor/audio/heardClock';
import { unpackOsz } from '@/editor/oszArchive';

it('falls back to current device latency when output timestamps become invalid', () => {
  let now = 1000;
  let valid = true;
  const context = {
    currentTime: 10.05,
    baseLatency: 0.01,
    outputLatency: 0.04,
    getOutputTimestamp: () => valid
      ? { contextTime: 10, performanceTime: 1000 }
      : { contextTime: 0, performanceTime: 0 },
  };
  const tracker = new OutputLatencyTracker(() => context, { now: () => now });
  expect(tracker.read()).toBeCloseTo(50);
  valid = false;
  now += 1000;
  context.outputLatency = 0.17;
  expect(tracker.read()).toBeCloseTo(180);
});

describe('unpackOsz sub-view transfer safety', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('copies a sub-view Uint8Array before transferring so the caller shared buffer is not detached', async () => {
    const shared = new ArrayBuffer(16);
    new Uint8Array(shared).set([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160]);
    const subView = new Uint8Array(shared, 4, 6);

    let postedInput: Uint8Array | null = null;
    let transferredBuffers: Transferable[] = [];
    class StubWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      postMessage(data: { kind: string; input: Uint8Array }, transfer: Transferable[]) {
        postedInput = data.input;
        transferredBuffers = transfer;
        queueMicrotask(() => {
          this.onmessage?.({ data: { result: { entries: {}, difficulties: [] } } } as MessageEvent);
        });
      }
      terminate() {}
    }

    vi.stubGlobal('Worker', StubWorker as unknown as typeof Worker);
    await unpackOsz(subView);

    expect(shared.byteLength).toBe(16);
    expect(subView.byteLength).toBe(6);
    expect(Array.from(subView)).toEqual([50, 60, 70, 80, 90, 100]);
    expect(postedInput).not.toBeNull();
    expect(postedInput!.buffer).not.toBe(shared);
    expect(postedInput!.buffer.byteLength).toBe(6);
    expect(transferredBuffers).toEqual([postedInput!.buffer]);
  });
});

describe('editor parser, sliderPath & transfer hardening', () => {
  it('caps De Casteljau bezier subdivisions and output points on extreme finite coordinates', () => {
    const start = performance.now();
    const out = bSplineToPiecewiseLinear(
      [
        { x: 0, y: 0 },
        { x: 1e20, y: 0 },
        { x: 0, y: 0 },
      ],
      2,
    );
    const elapsedMs = performance.now() - start;
    expect(out.length).toBeGreaterThan(2);
    expect(out.length).toBeLessThanOrEqual(8200);
    expect(elapsedMs).toBeLessThan(200);
  });

  it('rejects out-of-range coordinates and malformed set-sample-file in isValidLiveOp', () => {
    expect(
      isValidLiveOp({
        kind: 'add-objects',
        objects: [
          {
            id: 's1',
            kind: 'slider',
            time: 1000,
            x: 100,
            y: 100,
            newCombo: false,
            comboOffset: 0,
            hitSound: defaultHitSound(),
            hitSample: defaultHitSample(),
            repeat: 1,
            spanCount: 1,
            pixelLength: 100,
            curvePoints: [
              { x: 100, y: 100, type: 'B' },
              { x: 1e20, y: 100 },
            ],
            edgeSounds: [defaultHitSound(), defaultHitSound()],
            edgeSets: [defaultHitSample(), defaultHitSample()],
          },
        ],
      }),
    ).toBe(false);

    expect(
      isValidLiveOp({
        kind: 'set-sample-file',
        key: 'soft-hitnormal2',
        source: { kind: 'embedded', filename: '../../evil.wav' },
      }),
    ).toBe(false);

    expect(
      isValidLiveOp({
        kind: 'set-sample-file',
        key: 'soft-hitnormal2',
        source: { kind: 'embedded', filename: 'soft-hitnormal2.wav' },
        asset: { filename: '../bad.wav', sha256: 'a'.repeat(64), size: 128 },
      }),
    ).toBe(false);
  });

  it('enforces osuParser slider node budgets and ignores prototype keys in [Colours]', () => {
    const line = '100,100,1000,2,0,B|200:100,9000,100';
    const manySliders = Array.from({ length: 30 }, () => line).join('\n');
    const osu = [
      'osu file format v14',
      '[Colours]',
      '__proto__:255,0,0',
      'constructor:0,255,0',
      'SliderBody:10,20,30',
      '[HitObjects]',
      manySliders,
    ].join('\n');
    const parsed = parseOsu(osu);
    expect(Object.prototype.hasOwnProperty.call(parsed.data.colours.custom, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed.data.colours.custom, 'constructor')).toBe(false);
    expect(parsed.data.colours.custom.SliderBody).toBe('10,20,30');
    expect(parsed.warnings.some((w) => w.reason.includes('节点总预算超限'))).toBe(true);
    expect(parsed.data.hitObjects.length).toBeLessThan(30);
  });

  it('rejects oversized coords and traversal sample filenames in validateTransferredBeatmap', () => {
    const data = createEmptyBeatmapData();
    data.sampleFiles['normal-hitnormal2'] = { kind: 'embedded', filename: '../secret.wav' };
    expect(() => validateTransferredBeatmap(data)).toThrow();
  });

  it('validates external HTTP URLs, sound fetch paths, login error codes, and null-proto osz sampleFiles', async () => {
    expect(safeHttpUrl('https://osu.ppy.sh/beatmapsets/1')).toBe('https://osu.ppy.sh/beatmapsets/1');
    expect(safeHttpUrl('http://127.0.0.1:8080/a')).toBe('http://127.0.0.1:8080/a');
    expect(safeHttpUrl('http://127.0.0.1:8080/a', { httpsOnly: true })).toBeUndefined();
    expect(safeHttpUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeHttpUrl('data:text/html,<script>1</script>')).toBeUndefined();
    expect(safeHttpUrl('//evil.test/a')).toBeUndefined();
    expect(safeHttpUrl('not a url')).toBeUndefined();

    expect(resolveSoundFetchUrl('/community/1/a.wav')).toBe('/community/1/a.wav');
    expect(resolveSoundFetchUrl('https://example.test/a.wav')).toBe('https://example.test/a.wav');
    expect(() => resolveSoundFetchUrl('//evil.test/a.wav')).toThrow('Invalid sound URL');

    expect(resolveLoginErrorMessage('missing_code')).toBe('登录链接缺少 code 参数，请重新点击登录');
    expect(resolveLoginErrorMessage('state_mismatch')).toContain('登录状态校验失败');
    expect(resolveLoginErrorMessage('oauth_failed')).toBe('osu! 登录失败，请稍后重试');
    expect(resolveLoginErrorMessage('rate_limited', '120')).toContain('约 2 分钟');
    expect(resolveLoginErrorMessage('rate_limited', 'invalid')).toContain('5–10 分钟');
    expect(resolveLoginErrorMessage('<script>alert(1)</script>')).toBeNull();

    expect(resolveParticipantAvatarUrl({ isGuest: false, avatar: 'javascript:alert(1)', osuId: 42 })).toBe(
      'https://a.ppy.sh/42',
    );
    expect(resolveParticipantAvatarUrl({ isGuest: false, avatar: 'http://insecure.example/a.png', osuId: 42 })).toBe(
      'https://a.ppy.sh/42',
    );

    const enc = new TextEncoder();
    const osuBytes = enc.encode('osu file format v14\n[General]\nAudioFilename: audio.mp3\nMode: 0\n[Metadata]\nTitle: T\nArtist: A\nCreator: C\nVersion: V\n[HitObjects]\n256,192,1000,1,0,0:0:0:0:\n');
    const res = await importOsz({
      difficulties: [
        { entryName: 'map.osu', artist: 'A', title: 'T', creator: 'C', version: 'V', mode: 0, selectable: true },
      ],
      entries: {
        'map.osu': osuBytes,
        'audio.mp3': new Uint8Array([1, 2]),
        '__proto__.wav': new Uint8Array([3, 4]),
        'constructor.wav': new Uint8Array([5, 6]),
        'normal-hitnormal2.wav': new Uint8Array([7, 8]),
      },
      skippedEntries: [],
    });
    expect(Object.getPrototypeOf(res.data.sampleFiles)).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(res.data.sampleFiles, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(res.data.sampleFiles, 'constructor')).toBe(false);
    expect(res.data.sampleFiles['normal-hitnormal2']).toEqual({ kind: 'embedded', filename: 'normal-hitnormal2.wav' });
  });
});
