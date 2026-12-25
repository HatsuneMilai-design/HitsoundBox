import { afterEach, describe, expect, it, vi } from 'vitest';
import { zipSync } from 'fflate';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { BeatmapLinkCache } from '@/editor/beatmapLinkCache';
import { LiveApiError, encodeLiveBlobBatch, sha256Blob } from '@/editor/live/liveApi';
import {
  buildLiveUploadUnits,
  hashCandidatesBounded,
  runWithTransientRetry,
} from '@/editor/live/liveAssetTransfer';
import { clearMirrorProbeCache, extractMirrorSnapshotAssets, probeMirrorBeatmapSet } from '@/editor/live/liveMirror';
import { unpackOsz } from '@/editor/oszArchive';
import { LiveSession } from '@/editor/live/liveSession';
import {
  LIVE_BATCH_ITEM_MAX_BYTES,
  type LiveClientToServerMessage,
  type LiveRtcSignal,
  type LiveServerToClientMessage,
} from '@/editor/live/protocol';
import { LiveRtcMesh } from '@/editor/live/rtcMesh';

function makeResponseWithUrl(body: BodyInit | null, init: ResponseInit, url: string): Response {
  const res = new Response(body, init);
  Object.defineProperty(res, 'url', { value: url, configurable: true });
  return res;
}

function buildTestOszBytes(opts?: { setId?: number; withExtraSample?: boolean }): Uint8Array {
  const setId = opts?.setId ?? 43107;
  const hardOsu = [
    'osu file format v14',
    '',
    '[General]',
    'AudioFilename: audio.mp3',
    'Mode: 0',
    '',
    '[Metadata]',
    'Title: Test Song',
    'Artist: Test Artist',
    'Creator: Mapper',
    'Version: Hard',
    `BeatmapSetID:${setId}`,
    '',
    '[Difficulty]',
    'HPDrainRate:5',
    'CircleSize:4',
    'OverallDifficulty:7',
    'ApproachRate:9',
    'SliderMultiplier:1.4',
    'SliderTickRate:1',
    '',
    '[Events]',
    '0,0,"bg.jpg",0,0',
    '',
    '[TimingPoints]',
    '0,500,4,1,0,100,1,0',
    '',
    '[HitObjects]',
    '256,192,1000,1,0,0:0:0:0:',
  ].join('\r\n');

  const insaneOsu = hardOsu
    .replace('Version: Hard', 'Version: Insane')
    .replace('0,0,"bg.jpg",0,0', '0,0,"bg_insane.jpg",0,0')
    .replace('256,192,1000,1,0,0:0:0:0:', '120,120,1000,1,0,0:0:0:0:\r\n320,240,2000,1,0,0:0:0:0:');

  const enc = (s: string) => new TextEncoder().encode(s);
  const files: Record<string, Uint8Array> = {
    'song [Hard].osu': enc(hardOsu),
    'song [Insane].osu': enc(insaneOsu),
    'audio.mp3': enc('FAKE-MP3-AUDIO-BYTES-43107'),
    'bg.jpg': enc('FAKE-JPG-MAIN-BG'),
    'bg_insane.jpg': enc('FAKE-JPG-INSANE-BG'),
    'normal-hitnormal.wav': enc('RIFF-MIRROR-HITNORMAL'),
  };
  if (opts?.withExtraSample) {
    files['extra-clap2.wav'] = enc('RIFF-EXTRA-CLAP2');
  }
  return zipSync(files, { level: 0 });
}

class MockWebSocket {
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: LiveClientToServerMessage[] = [];
  send = vi.fn((raw: string) => {
    this.sent.push(JSON.parse(raw) as LiveClientToServerMessage);
  });
  close = vi.fn();
  constructor(sockets: MockWebSocket[]) {
    sockets.push(this);
    queueMicrotask(() => this.onopen?.());
  }
}

function stubWindow(origin = 'https://hitsoundbox.com'): void {
  vi.stubGlobal('window', {
    location: { origin },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    localStorage: { getItem: () => null, setItem: () => {} },
  });
}

function waitTick(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitUntil timed out');
    await waitTick(10);
  }
}

function acknowledgeHostSnapshot(ws: MockWebSocket): void {
  const sent = ws.sent.find(frame => frame.type === 'map-snapshot');
  if (!sent || sent.type !== 'map-snapshot') throw new Error('missing host snapshot');
  ws.onmessage?.({ data: JSON.stringify({ type: 'map-snapshot-ack', mapId: sent.snapshot.mapId, rev: 1 }) });
}

function sendHostWelcome(ws: MockWebSocket, code: string): void {
  ws.onmessage?.({
    data: JSON.stringify({
      type: 'welcome', snapshotAck: true,
      code,
      editToken: 'tok-host',
      self: {
        clientId: 'h1',
        username: 'Host',
        color: '#ff66ab',
        isHost: true,
        isGuest: false,
        canEdit: true,
        timeMs: 0,
        isPlaying: false,
        rate: 1,
        followClientId: null,
      },
      room: {
        code,
        hostClientId: 'h1',
        hostUsername: 'Host',
        hostConnected: true,
        allowAllEdit: false,
        allowViewerDraw: true,
        allowViewerChat: true,
        createdAt: Date.now(),
      },
      participants: [
        {
          clientId: 'h1',
          username: 'Host',
          color: '#ff66ab',
          isHost: true,
          isGuest: false,
          canEdit: true,
          timeMs: 0,
          isPlaying: false,
          rate: 1,
          followClientId: null,
        },
      ],
      map: null,
    } satisfies LiveServerToClientMessage),
  });
  acknowledgeHostSnapshot(ws);
}

function decodeBatchBody(body: BodyInit | null | undefined): { items: Array<{ sha256: string }> } {
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body as ArrayBuffer);
  const headerLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, false);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLen))) as {
    items: Array<{ sha256: string }>;
  };
}

afterEach(() => {
  clearMirrorProbeCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('liveAssetTransfer & liveApi binary helpers', () => {
  it('encodeLiveBlobBatch packs big-endian header + JSON items + raw bytes', async () => {
    const b1 = new Uint8Array([1, 2, 3, 4]);
    const b2 = new Uint8Array([9, 8, 7]);
    const bytes = await encodeLiveBlobBatch([
      { sha256: 'a'.repeat(64), blob: new Blob([b1], { type: 'audio/wav' }) },
      { sha256: 'b'.repeat(64), blob: new Blob([b2], { type: 'audio/ogg' }) },
    ]);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const headerLen = view.getUint32(0, false);
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLen))) as {
      items: Array<{ sha256: string; size: number; contentType: string }>;
    };
    expect(header.items).toEqual([
      { sha256: 'a'.repeat(64), size: 4, contentType: 'audio/wav' },
      { sha256: 'b'.repeat(64), size: 3, contentType: 'audio/ogg' },
    ]);
    expect([...bytes.subarray(4 + headerLen)]).toEqual([1, 2, 3, 4, 9, 8, 7]);
  });

  it('buildLiveUploadUnits deduplicates same-SHA tasks, batches small files, and prioritizes large audio', async () => {
    const bigAudio = new Blob([new Uint8Array(LIVE_BATCH_ITEM_MAX_BYTES + 1024)], { type: 'audio/mpeg' });
    const dupSampleBytes = new TextEncoder().encode('same-wav-content');
    const otherSampleBytes = new TextEncoder().encode('other-wav-content');

    const hashed = await hashCandidatesBounded([
      { role: 'sample', filename: 'soft-hitnormal.wav', blob: new Blob([dupSampleBytes], { type: 'audio/wav' }) },
      { role: 'sample', filename: 'drum-hitnormal.wav', blob: new Blob([dupSampleBytes], { type: 'audio/wav' }) },
      { role: 'sample', filename: 'normal-hitclap.wav', blob: new Blob([otherSampleBytes], { type: 'audio/wav' }) },
      { role: 'audio', filename: 'audio.mp3', blob: bigAudio },
    ]);

    const units = buildLiveUploadUnits(hashed);
    // 大音频走 single 且排在最前；3 个小样本合并为 2 个唯一 SHA 的 1 个 batch
    expect(units).toHaveLength(2);
    expect(units[0]?.kind).toBe('single');
    if (units[0]?.kind === 'single') {
      expect(units[0].group.tasks[0]?.role).toBe('audio');
    }
    expect(units[1]?.kind).toBe('batch');
    if (units[1]?.kind === 'batch') {
      expect(units[1].groups).toHaveLength(2);
      const totalTasks = units[1].groups.reduce((sum, g) => sum + g.tasks.length, 0);
      expect(totalTasks).toBe(3);
    }
  });

  it('runWithTransientRetry retries transient 503 and fails immediately on 400', async () => {
    let transientAttempts = 0;
    const ok = await runWithTransientRetry(async () => {
      transientAttempts++;
      if (transientAttempts < 2) throw new LiveApiError('Service Unavailable', 503);
      return 'done';
    });
    expect(ok).toBe('done');
    expect(transientAttempts).toBe(2);

    let fatalAttempts = 0;
    await expect(
      runWithTransientRetry(async () => {
        fatalAttempts++;
        throw new LiveApiError('Bad Request', 400);
      }),
    ).rejects.toThrow('Bad Request');
    expect(fatalAttempts).toBe(1);
  });

  it('BeatmapLinkCache.load passes archive.target.setId into BeatmapLinkImportContext', async () => {
    const cache = new BeatmapLinkCache({
      download: async () => ({
        blob: new Blob(['zip']),
        filename: '43107.osz',
        url: 'https://osu.ppy.sh/beatmapsets/43107#osu/135402',
        target: { url: 'https://osu.ppy.sh/beatmapsets/43107#osu/135402', setId: 43107, beatmapId: 135402 },
      }),
    });
    await cache.download({ url: 'https://osu.ppy.sh/beatmapsets/43107#osu/135402', setId: 43107, beatmapId: 135402 });
    let capturedSetId: number | null | undefined;
    let capturedBeatmapId: number | null | undefined;
    await cache.load(async (_file, ctx) => {
      capturedSetId = ctx.setId;
      capturedBeatmapId = ctx.beatmapId;
      return 'loaded';
    });
    expect(capturedSetId).toBe(43107);
    expect(capturedBeatmapId).toBe(135402);
  });
});

describe('LiveSession official beatmap mirror-direct mode', () => {
  it('verified official beatmap skips mirror asset uploads and uploads only extra local custom samples', async () => {
    const sockets: MockWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends MockWebSocket { constructor() { super(sockets); } });
    stubWindow();

    const uploadedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/live/rooms') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            code: 'mir123',
            shareUrl: 'https://hitsoundbox.com/l/mir123',
            wsUrl: 'wss://hitsoundbox.com/api/live/rooms/mir123/ws?ticket=h1',
            editToken: 'tok-host',
            self: { clientId: 'h1', username: 'Host', color: '#ff66ab', isHost: true, isGuest: false, canEdit: true },
            room: {
              code: 'mir123',
              hostClientId: 'h1',
              hostUsername: 'Host',
              hostConnected: true,
              allowAllEdit: false,
              allowViewerDraw: true,
              allowViewerChat: true,
              createdAt: Date.now(),
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/blobs/check')) {
        const body = JSON.parse(String(init?.body)) as { hashes: string[] };
        return new Response(JSON.stringify({ existing: [], missing: body.hashes }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/blobs/batch')) {
        uploadedUrls.push(url);
        const header = decodeBatchBody(init?.body);
        return new Response(JSON.stringify({ uploaded: header.items.map((i) => i.sha256), deduplicated: [] }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/blobs/')) {
        uploadedUrls.push(url);
        return new Response(JSON.stringify({ ok: true }), { status: 201 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const session = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onRemoteOp: () => {},
      onRemoteAudio: () => {},
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: () => {},
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
    });

    const beatmap = createEmptyBeatmapData();
    // 模拟 2011 年老图 .osu 中缺少 BeatmapSetID 的情况
    beatmap.metadata.beatmapSetId = -1;
    const extraBlob = new Blob([new TextEncoder().encode('EXTRA-LOCAL-CLAP2')], { type: 'audio/wav' });
    const extraSha = await sha256Blob(extraBlob);

    await session.startHosting(
      {
        mapId: 'map-43107',
        rev: 0,
        formatVersion: 14,
        beatmap,
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
      {
        audio: { filename: 'audio.mp3', blob: new Blob([new Uint8Array(600_000)], { type: 'audio/mpeg' }) },
        background: { filename: 'bg.jpg', blob: new Blob([new Uint8Array(100_000)], { type: 'image/jpeg' }) },
        embeddedSamples: [
          { filename: 'normal-hitnormal.wav', blob: new Blob([new TextEncoder().encode('MIRROR-ORIG')], { type: 'audio/wav' }) },
          { filename: 'extra-clap2.wav', blob: extraBlob },
        ],
        mirrorSetId: 43107,
        mirrorVerified: true,
        mirrorSampleNames: new Set(['normal-hitnormal.wav']),
      },
      'Old Ranked Map',
    );
    sendHostWelcome(sockets[0]!, 'mir123');

    await waitUntil(() => {
      const ws = sockets[0];
      return Boolean(
        ws?.sent.some(
          (m) => m.type === 'assets-updated' && m.assets.embeddedSamples['extra-clap2.wav']?.sha256 === extraSha,
        ),
      );
    });

    expect(session.getSnapshot().mirrorSetId).toBe(43107);
    // map-snapshot 已自动回填 beatmapSetId=43107 与 assets.mirrorSetId=43107
    const snapMsg = sockets[0]?.sent.find((m) => m.type === 'map-snapshot');
    expect(snapMsg?.type).toBe('map-snapshot');
    if (snapMsg?.type === 'map-snapshot') {
      expect(snapMsg.snapshot.assets.mirrorSetId).toBe(43107);
      expect(snapMsg.snapshot.beatmap.metadata.beatmapSetId).toBe(43107);
    }

    // 音频、背景和原包样本均零上传，仅上传了额外本地新增的 extra-clap2.wav（单文件直传 PUT /blobs/:sha）
    expect(uploadedUrls).toHaveLength(1);
    expect(uploadedUrls[0]).toContain(`/blobs/${extraSha}`);

    session.dispose();
  });

  it('local beatmap with positive beatmapSetId probes Sayo mirror and skips local upload when found', async () => {
    const sockets: MockWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends MockWebSocket { constructor() { super(sockets); } });
    stubWindow();

    const uploadCalls: string[] = [];
    let probedUrl: string | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/live/rooms') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              code: 'prb123',
              shareUrl: 'https://hitsoundbox.com/l/prb123',
              wsUrl: 'wss://hitsoundbox.com/api/live/rooms/prb123/ws?ticket=h1',
              editToken: 'tok-host',
              self: { clientId: 'h1', username: 'Host', color: '#ff66ab', isHost: true, isGuest: false, canEdit: true },
              room: {
                code: 'prb123',
                hostClientId: 'h1',
                hostUsername: 'Host',
                hostConnected: true,
                allowAllEdit: false,
                allowViewerDraw: true,
                allowViewerChat: true,
                createdAt: Date.now(),
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.startsWith('https://api.sayobot.cn/v2/beatmapinfo?K=88001')) {
          probedUrl = url;
          return makeResponseWithUrl(
            JSON.stringify({ status: 0, data: { sid: 88001, bid_data: [{ bid: 123456 }] } }),
            { status: 200, headers: { 'Content-Type': 'text/html' } },
            url,
          );
        }
        if (url.endsWith('/blobs/check')) {
          return Response.json({ missing: JSON.parse(String(init?.body)).hashes });
        }
        if (url.includes('/blobs/')) {
          uploadCalls.push(url);
          return new Response(JSON.stringify({ ok: true }), { status: 201 });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const session = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onRemoteOp: () => {},
      onRemoteAudio: () => {},
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: () => {},
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
    });

    const beatmap = createEmptyBeatmapData();
    beatmap.metadata.beatmapSetId = 88001;
    await session.startHosting(
      {
        mapId: 'map-local-ranked',
        rev: 0,
        formatVersion: 14,
        beatmap,
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
      {
        audio: { filename: 'audio.mp3', blob: new Blob([new Uint8Array(300_000)], { type: 'audio/mpeg' }) },
        background: { filename: 'bg.jpg', blob: new Blob([new Uint8Array(50_000)], { type: 'image/jpeg' }) },
        embeddedSamples: [],
        mirrorSetId: 88001,
        mirrorVerified: false,
        mirrorSampleNames: null,
      },
      'Local Ranked Map',
    );
    sendHostWelcome(sockets[0]!, 'prb123');

    await waitUntil(() =>
      Boolean(sockets[0]?.sent.some((m) => m.type === 'assets-updated' && m.assets.mirrorSetId === 88001)),
    );
    expect(probedUrl).toContain('K=88001');
    expect(session.getSnapshot().mirrorSetId).toBe(88001);
    expect(uploadCalls).toEqual([]);
    const notice = sockets[0]!.sent.find((msg) => msg.type === 'assets-updated' && msg.assets.mirrorHashes?.audio);
    if (notice?.type !== 'assets-updated') throw new Error('missing host hashes');
    const hash = notice.assets.mirrorHashes!.audio;
    const request = JSON.stringify({ type: 'rtc-signal', from: 'viewer',
      signal: { kind: 'asset-fallback', mapId: 'map-local-ranked', missingHashes: [hash] } });
    sockets[0]!.onmessage?.({ data: request });
    sockets[0]!.onmessage?.({ data: request });
    await waitUntil(() => sockets[0]!.sent.some((msg) => msg.type === 'assets-updated' && msg.assets.audio?.sha256 === hash));
    expect(uploadCalls).toHaveLength(1);
    expect(uploadCalls[0]).toContain(hash);
    session.dispose();
  });

  it.each([false, true])('viewer loads official beatmap directly from Sayo mirror with 0 R2 fetches, switches sibling diff locally, and requests missing custom sample fallback (map replaced in flight=%s)', async (replaceInFlight) => {
    const sockets: MockWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends MockWebSocket { constructor() { super(sockets); } });
    stubWindow();

    const oszBytes = buildTestOszBytes({ setId: 43107, withExtraSample: false });
    let archiveRequests = 0;
    const r2BlobFetches: string[] = [];
    const hostBlob = new Blob(['local host replacement']);
    const replacementHash = await sha256Blob(hostBlob);
    const receivedAudio: ArrayBuffer[] = [];
    const sayoUrl = 'https://txy1.sayobot.cn/beatmaps/download/novideo/43107';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/ticket')) {
          return new Response(
            JSON.stringify({
              wsUrl: 'wss://hitsoundbox.com/api/live/rooms/mir431/ws?ticket=v1',
              self: { clientId: 'v1', username: 'Viewer', color: '#38bdf8', isHost: false, isGuest: true, canEdit: false },
              room: {
                code: 'mir431',
                hostClientId: 'h1',
                hostUsername: 'Host',
                hostConnected: true,
                allowAllEdit: false,
                allowViewerDraw: true,
                allowViewerChat: true,
                createdAt: Date.now(),
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url === sayoUrl) {
          if (++archiveRequests === 1 && replaceInFlight) {
            return new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));
          }
          return makeResponseWithUrl(
            new Blob([oszBytes.slice()]).stream(),
            { status: 200, headers: { 'Content-Length': String(oszBytes.byteLength) } },
            sayoUrl,
          );
        }
        if (url.includes('/blobs/')) {
          r2BlobFetches.push(url);
          if (url.endsWith(replacementHash)) return new Response(hostBlob);
        }
        return new Response(null, { status: 404 });
      }),
    );

    const audios: string[] = [];
    const backgrounds: number[] = [];
    const samples: string[] = [];
    const session = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onRemoteOp: () => {},
      onRemoteAudio: (filename, data) => { audios.push(filename); receivedAudio.push(data); },
      onRemoteBackground: (blob) => { if (blob) backgrounds.push(blob.size); },
      onRemoteEmbeddedSample: (filename) => samples.push(filename),
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
    });

    expect(await session.joinRoom('mir431')).toBe(true);
    const hostMap = createEmptyBeatmapData();
    hostMap.metadata.version = 'Hard';
    hostMap.metadata.beatmapSetId = 43107;
    hostMap.general.audioFilename = 'audio.mp3';
    hostMap.events.background = 'bg.jpg';
    // 主播引用了一个原包内不存在的本地自定义音效
    hostMap.sampleFiles['drum-hitclap2'] = { kind: 'embedded', filename: 'extra-clap2.wav' };

    const welcome: LiveServerToClientMessage = {
      type: 'welcome',
      code: 'mir431',
      editToken: null,
      self: {
        clientId: 'v1',
        username: 'Viewer',
        color: '#38bdf8',
        isHost: false,
        isGuest: true,
        canEdit: false,
        timeMs: 0,
        isPlaying: false,
        rate: 1,
        followClientId: 'h1',
      },
      room: {
        code: 'mir431',
        hostClientId: 'h1',
        hostUsername: 'Host',
        hostConnected: true,
        allowAllEdit: false,
        allowViewerDraw: true,
        allowViewerChat: true,
        createdAt: Date.now(),
      },
      participants: [
        {
          clientId: 'h1',
          username: 'Host',
          color: '#ff66ab',
          isHost: true,
          isGuest: false,
          canEdit: true,
          timeMs: 0,
          isPlaying: false,
          rate: 1,
          followClientId: null,
        },
      ],
      map: {
        mapId: 'm-mirror',
        rev: 1,
        formatVersion: 14,
        beatmap: hostMap,
        sampleMap: {},
        setId: 'p_mirror',
        difficultySet: {
          currentId: 'd1',
          entries: [
            { id: 'd1', version: 'Hard', filename: 'song [Hard].osu', mode: 0, objectCount: 1 },
            { id: 'd2', version: 'Insane', filename: 'song [Insane].osu', mode: 0, objectCount: 2 },
          ],
        },
        assets: { audio: null, background: null, embeddedSamples: {}, mirrorSetId: 43107 },
      },
    };
    if (replaceInFlight) {
      sockets[0]!.onmessage?.({ data: JSON.stringify({ ...welcome, map: { ...welcome.map, mapId: 'previous' } }) });
      await waitUntil(() => archiveRequests === 1);
      sockets[0]!.onmessage?.({ data: JSON.stringify({ type: 'map-snapshot', snapshot: welcome.map }) });
    } else sockets[0]!.onmessage?.({ data: JSON.stringify(welcome) });

    await waitUntil(() => audios.length === 1 && backgrounds.length === 1 && samples.includes('normal-hitnormal.wav'));
    expect(session.getSnapshot().mirrorSetId).toBe(43107);
    expect(audios).toEqual(['audio.mp3']);
    expect(archiveRequests).toBe(replaceInFlight ? 2 : 1);
    expect(r2BlobFetches).toEqual([]);

    // 观众本地切到同谱面集另一难度 Insane，直接从本地解包好的镜像缓存秒切，0 R2 请求
    expect(session.getSnapshot().availableDifficultyIds).toContain('d2');
    const switched = await session.loadRemoteDifficulty('d2');
    expect(switched.ok).toBe(true);
    if (switched.ok) {
      expect(switched.beatmap.metadata.version).toBe('Insane');
      expect(switched.beatmap.hitObjects).toHaveLength(2);
      expect(switched.backgroundRef?.filename).toBe('bg_insane.jpg');
    }
    expect(r2BlobFetches).toEqual([]);

    // 检测到镜像包缺失主播本地新增的 extra-clap2.wav -> 自动发送定向 asset-fallback 请求主播补传
    await waitUntil(() =>
      sockets[0]!.sent.some(
        (m) =>
          m.type === 'rtc-signal' &&
          m.signal.kind === 'asset-fallback' &&
          m.signal.missingSamples?.includes('extra-clap2.wav'),
      ),
    );

    // A matching filename and set ID cannot establish that the host uses the original bytes.
    const mapId = 'm-mirror';
    const mirrorHashes = { audio: replacementHash, background: replacementHash, 'sample:normal-hitnormal.wav': replacementHash };
    const assets = { audio: null, background: null, embeddedSamples: {}, mirrorSetId: 43107, mirrorHashes };
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: 'assets-updated', mapId, assets }) });
    await waitUntil(() => sockets[0]!.sent.some((m) => m.type === 'rtc-signal' && m.signal.kind === 'asset-fallback' &&
      m.signal.missingHashes?.includes(replacementHash)));
    const ref = { sha256: replacementHash, size: hostBlob.size };
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: 'assets-updated', mapId, assets: {
      ...assets, audio: { ...ref, filename: 'audio.mp3' }, background: { ...ref, filename: 'bg.jpg' },
      embeddedSamples: { 'normal-hitnormal.wav': { ...ref, filename: 'normal-hitnormal.wav' } },
    } }) });
    await waitUntil(() => audios.length === 2 && samples.filter((name) => name === 'normal-hitnormal.wav').length === 2);
    expect(new TextDecoder().decode(receivedAudio.at(-1))).toBe('local host replacement');
    expect(r2BlobFetches).toHaveLength(1);

    session.dispose();
  });

  it.each([false, true])('mirror download failure triggers viewer asset-fallback signal and host automatically uploads to R2 (fallback before host hash=%s)', async (earlyFallback) => {
    const sockets: MockWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends MockWebSocket { constructor() { super(sockets); } });
    stubWindow();

    const hostR2Uploads: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/live/rooms') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              code: 'fb1234',
              shareUrl: 'https://hitsoundbox.com/l/fb1234',
              wsUrl: 'wss://hitsoundbox.com/api/live/rooms/fb1234/ws?ticket=h1',
              editToken: 'tok-host',
              self: { clientId: 'h1', username: 'Host', color: '#ff66ab', isHost: true, isGuest: false, canEdit: true },
              room: {
                code: 'fb1234',
                hostClientId: 'h1',
                hostUsername: 'Host',
                hostConnected: true,
                allowAllEdit: false,
                allowViewerDraw: true,
                allowViewerChat: true,
                createdAt: Date.now(),
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/ticket')) {
          return new Response(
            JSON.stringify({
              wsUrl: 'wss://hitsoundbox.com/api/live/rooms/fb1234/ws?ticket=v1',
              self: { clientId: 'v1', username: 'Viewer', color: '#38bdf8', isHost: false, isGuest: true, canEdit: false },
              room: {
                code: 'fb1234',
                hostClientId: 'h1',
                hostUsername: 'Host',
                hostConnected: true,
                allowAllEdit: false,
                allowViewerDraw: true,
                allowViewerChat: true,
                createdAt: Date.now(),
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        // 镜像全部失败（Sayo + osu.direct 都 503）
        if (
          url.includes('sayobot.cn')
          || url.includes('osu.direct')
        ) {
          return makeResponseWithUrl(null, { status: 503 }, url);
        }
        if (url.endsWith('/blobs/check')) {
          const body = JSON.parse(String(init?.body)) as { hashes: string[] };
          return new Response(JSON.stringify({ existing: [], missing: body.hashes }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/blobs/batch')) {
          hostR2Uploads.push(url);
          const header = decodeBatchBody(init?.body);
          return new Response(JSON.stringify({ uploaded: header.items.map((i) => i.sha256), deduplicated: [] }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/blobs/') && init?.method === 'PUT') {
          hostR2Uploads.push(url);
          return new Response(JSON.stringify({ ok: true }), { status: 201 });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const host = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onRemoteOp: () => {},
      onRemoteAudio: () => {},
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: () => {},
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
    });
    const viewer = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onRemoteOp: () => {},
      onRemoteAudio: () => {},
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: () => {},
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
    });

    const beatmap = createEmptyBeatmapData();
    beatmap.metadata.beatmapSetId = 77777;
    const hostAudio = new Blob(['HOST-AUDIO-BYTES'], { type: 'audio/mpeg' });
    let resumeHash = () => {};
    if (earlyFallback) {
      const gate = new Promise<void>((resolve) => { resumeHash = resolve; });
      const read = hostAudio.arrayBuffer.bind(hostAudio);
      vi.spyOn(hostAudio, 'arrayBuffer').mockImplementation(async () => { await gate; return read(); });
    }
    await host.startHosting(
      {
        mapId: 'map-fb',
        rev: 0,
        formatVersion: 14,
        beatmap,
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
      {
        audio: { filename: 'audio.mp3', blob: hostAudio },
        background: null,
        embeddedSamples: [],
        mirrorSetId: 77777,
        mirrorVerified: true,
        mirrorSampleNames: new Set(),
      },
      'Fallback Map',
    );
    sendHostWelcome(sockets[0]!, 'fb1234');
    await waitTick(30);
    // 初始镜像直连模式：主播未向 R2 上传音频
    expect(hostR2Uploads).toHaveLength(0);

    await viewer.joinRoom('fb1234');
    const viewerWs = sockets[1]!;
    viewerWs.onmessage?.({
      data: JSON.stringify({
        type: 'welcome',
        code: 'fb1234',
        editToken: null,
        self: {
          clientId: 'v1',
          username: 'Viewer',
          color: '#38bdf8',
          isHost: false,
          isGuest: true,
          canEdit: false,
          timeMs: 0,
          isPlaying: false,
          rate: 1,
          followClientId: 'h1',
        },
        room: {
          code: 'fb1234',
          hostClientId: 'h1',
          hostUsername: 'Host',
          hostConnected: true,
          allowAllEdit: false,
          allowViewerDraw: true,
          allowViewerChat: true,
          createdAt: Date.now(),
        },
        participants: [
          {
            clientId: 'h1',
            username: 'Host',
            color: '#ff66ab',
            isHost: true,
            isGuest: false,
            canEdit: true,
            timeMs: 0,
            isPlaying: false,
            rate: 1,
            followClientId: null,
          },
        ],
        map: {
          mapId: 'map-fb',
          rev: 1,
          formatVersion: 14,
          beatmap,
          sampleMap: {},
          assets: { audio: null, background: null, embeddedSamples: {}, mirrorSetId: 77777 },
        },
      } satisfies LiveServerToClientMessage),
    });

    // 观众镜像下载失败 -> 发送全量 asset-fallback 信号给主播
    await waitUntil(() =>
      viewerWs.sent.some(
        (m) => m.type === 'rtc-signal' && m.to === 'h1' && m.signal.kind === 'asset-fallback' && !m.signal.missingSamples,
      ),
    );
    const fbMsg = viewerWs.sent.find(
      (m) => m.type === 'rtc-signal' && m.signal.kind === 'asset-fallback',
    );
    expect(fbMsg?.type).toBe('rtc-signal');

    // 将该信号转发给主播 -> 主播自动触发 R2 兜底补传并广播带 audio 的 assets-updated
    if (fbMsg?.type === 'rtc-signal') {
      sockets[0]!.onmessage?.({
        data: JSON.stringify({
          type: 'rtc-signal',
          from: 'v1',
          signal: fbMsg.signal,
        } satisfies LiveServerToClientMessage),
      });
    }

    resumeHash();
    await waitUntil(() => hostR2Uploads.length > 0 && sockets[0]!.sent.some((m) => m.type === 'assets-updated' && m.assets.audio !== null));
    expect(hostR2Uploads.length).toBeGreaterThan(0);

    viewer.dispose();
    host.dispose();
  });

  it('continues after a slow probe and never negative-caches a timeout or user cancellation', async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      const probe: typeof fetch = async (url, init) => {
        calls.push(String(url));
        if (String(url).includes('api.sayobot.cn')) {
          return new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));
        }
        return new Response(null, { status: 200 });
      };
      const pending = probeMirrorBeatmapSet(90312, undefined, probe);
      await vi.advanceTimersByTimeAsync(4001);
      expect(await pending).toBe(true);
      expect(calls).toHaveLength(2);

      const cancelled = new AbortController();
      const stop = probeMirrorBeatmapSet(90313, cancelled.signal, probe);
      cancelled.abort();
      expect(await stop).toBe(false);
      const recovered: typeof fetch = async () => new Response(JSON.stringify({ status: 0, data: { sid: 90313 } }));
      expect(await probeMirrorBeatmapSet(90313, undefined, recovered)).toBe(true);

      const absent = () => Promise.resolve(new Response(null, { status: 503 }));
      expect(await probeMirrorBeatmapSet(90314, undefined, absent)).toBe(false);
      expect(await probeMirrorBeatmapSet(90314, undefined, async () =>
        new Response(JSON.stringify({ status: 0, data: { sid: 90314 } })))).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  it('probeMirrorBeatmapSet falls back through Sayo -> osu.direct', async () => {
    const probedUrls: string[] = [];
    const okDirect = await probeMirrorBeatmapSet(91001, undefined, (async (input: RequestInfo | URL) => {
      const url = String(input);
      probedUrls.push(url);
      if (url.includes('osu.direct/api/d/91001')) {
        return new Response(null, { status: 200 });
      }
      return new Response(null, { status: 503 });
    }) as typeof fetch);
    expect(okDirect).toBe(true);
    const aborted = new AbortController();
    aborted.abort();
    const unexpectedFetch = vi.fn();
    expect(await probeMirrorBeatmapSet(91001, aborted.signal, unexpectedFetch)).toBe(false);
    expect(unexpectedFetch).not.toHaveBeenCalled();
    expect(probedUrls).toEqual([
      'https://api.sayobot.cn/v2/beatmapinfo?K=91001&T=0',
      'https://osu.direct/api/d/91001?noVideo=1',
    ]);
  });
});

describe('LiveSession non-mirror fast sync, 404 batch fallback & viewer anti-abort', () => {
  it('automatically falls back from POST /blobs/batch 404 (old Worker) to PUT /blobs/:sha', async () => {
    const sockets: MockWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends MockWebSocket { constructor() { super(sockets); } });
    stubWindow();

    const putShas: string[] = [];
    let batchCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/live/rooms') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              code: 'wip404',
              shareUrl: 'https://hitsoundbox.com/l/wip404',
              wsUrl: 'wss://hitsoundbox.com/api/live/rooms/wip404/ws?ticket=h1',
              editToken: 'tok-host',
              self: { clientId: 'h1', username: 'Host', color: '#ff66ab', isHost: true, isGuest: false, canEdit: true },
              room: {
                code: 'wip404',
                hostClientId: 'h1',
                hostUsername: 'Host',
                hostConnected: true,
                allowAllEdit: false,
                allowViewerDraw: true,
                allowViewerChat: true,
                createdAt: Date.now(),
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/blobs/check')) {
          const body = JSON.parse(String(init?.body)) as { hashes: string[] };
          return new Response(JSON.stringify({ existing: [], missing: body.hashes }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/blobs/batch')) {
          batchCalls++;
          return new Response('Not Found', { status: 404 });
        }
        const putMatch = /\/blobs\/([0-9a-f]{64})$/.exec(url);
        if (putMatch && init?.method === 'PUT') {
          putShas.push(putMatch[1]!);
          return new Response(JSON.stringify({ ok: true }), { status: 201 });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const host = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onRemoteOp: () => {},
      onRemoteAudio: () => {},
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: () => {},
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
    });

    const b1 = new Blob([new TextEncoder().encode('wip-sample-1')], { type: 'audio/wav' });
    const b2 = new Blob([new TextEncoder().encode('wip-sample-2')], { type: 'audio/wav' });
    const s1 = await sha256Blob(b1);
    const s2 = await sha256Blob(b2);

    await host.startHosting(
      {
        mapId: 'map-wip',
        rev: 0,
        formatVersion: 14,
        beatmap: createEmptyBeatmapData(),
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
      {
        audio: null,
        background: null,
        embeddedSamples: [
          { filename: 'soft-hitnormal.wav', blob: b1 },
          { filename: 'soft-hitclap.wav', blob: b2 },
        ],
      },
      'WIP Local Map',
    );
    sendHostWelcome(sockets[0]!, 'wip404');

    await waitUntil(() => putShas.includes(s1) && putShas.includes(s2));
    expect(batchCalls).toBe(1);
    expect(new Set(putShas)).toEqual(new Set([s1, s2]));
    host.dispose();
  });

  it('repeated assets-updated messages NEVER abort an in-flight viewer audio download', async () => {
    const sockets: MockWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends MockWebSocket { constructor() { super(sockets); } });
    stubWindow();

    const audioBytes = new TextEncoder().encode('LONG-AUDIO-STREAM-DATA');
    const audioSha = await sha256Blob(new Blob([audioBytes]));
    const sample1Bytes = new TextEncoder().encode('SAMPLE-1');
    const sample1Sha = await sha256Blob(new Blob([sample1Bytes]));
    const sample2Bytes = new TextEncoder().encode('SAMPLE-2');
    const sample2Sha = await sha256Blob(new Blob([sample2Bytes]));

    let audioFetchCount = 0;
    let audioAborted = false;
    let resolveAudio!: (res: Response) => void;
    const audioPromise = new Promise<Response>((r) => { resolveAudio = r; });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/ticket')) {
          return new Response(
            JSON.stringify({
              wsUrl: 'wss://hitsoundbox.com/api/live/rooms/noabrt/ws?ticket=v1',
              self: { clientId: 'v1', username: 'Viewer', color: '#38bdf8', isHost: false, isGuest: true, canEdit: false },
              room: {
                code: 'noabrt',
                hostClientId: 'h1',
                hostUsername: 'Host',
                hostConnected: true,
                allowAllEdit: false,
                allowViewerDraw: true,
                allowViewerChat: true,
                createdAt: Date.now(),
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith(`/blobs/${audioSha}`)) {
          audioFetchCount++;
          init?.signal?.addEventListener('abort', () => { audioAborted = true; });
          return audioPromise;
        }
        if (url.endsWith(`/blobs/${sample1Sha}`)) {
          return new Response(sample1Bytes, { status: 200 });
        }
        if (url.endsWith(`/blobs/${sample2Sha}`)) {
          return new Response(sample2Bytes, { status: 200 });
        }
        return new Response(null, { status: 404 });
      }),
    );

    const gotAudio: string[] = [];
    const gotSamples: string[] = [];
    const viewer = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onRemoteOp: () => {},
      onRemoteAudio: (name) => gotAudio.push(name),
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: (name) => gotSamples.push(name),
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
    });

    await viewer.joinRoom('noabrt');
    const ws = sockets[0]!;
    ws.onmessage?.({
      data: JSON.stringify({
        type: 'welcome',
        code: 'noabrt',
        editToken: null,
        self: {
          clientId: 'v1',
          username: 'Viewer',
          color: '#38bdf8',
          isHost: false,
          isGuest: true,
          canEdit: false,
          timeMs: 0,
          isPlaying: false,
          rate: 1,
          followClientId: 'h1',
        },
        room: {
          code: 'noabrt',
          hostClientId: 'h1',
          hostUsername: 'Host',
          hostConnected: true,
          allowAllEdit: false,
          allowViewerDraw: true,
          allowViewerChat: true,
          createdAt: Date.now(),
        },
        participants: [],
        map: {
          mapId: 'm-stream',
          rev: 1,
          formatVersion: 14,
          beatmap: createEmptyBeatmapData(),
          sampleMap: {},
          assets: {
            audio: { filename: 'audio.mp3', sha256: audioSha, size: audioBytes.byteLength },
            background: null,
            embeddedSamples: {},
          },
        },
      } satisfies LiveServerToClientMessage),
    });

    await waitUntil(() => audioFetchCount === 1);

    // 音频仍在下载中，连续推送多次 assets-updated（新增样本）
    ws.onmessage?.({
      data: JSON.stringify({
        type: 'assets-updated',
        mapId: 'm-stream',
        assets: {
          audio: { filename: 'audio.mp3', sha256: audioSha, size: audioBytes.byteLength },
          background: null,
          embeddedSamples: {
            's1.wav': { filename: 's1.wav', sha256: sample1Sha, size: sample1Bytes.byteLength },
          },
        },
      } satisfies LiveServerToClientMessage),
    });
    ws.onmessage?.({
      data: JSON.stringify({
        type: 'assets-updated',
        mapId: 'm-stream',
        assets: {
          audio: { filename: 'audio.mp3', sha256: audioSha, size: audioBytes.byteLength },
          background: null,
          embeddedSamples: {
            's1.wav': { filename: 's1.wav', sha256: sample1Sha, size: sample1Bytes.byteLength },
            's2.wav': { filename: 's2.wav', sha256: sample2Sha, size: sample2Bytes.byteLength },
          },
        },
      } satisfies LiveServerToClientMessage),
    });

    await waitUntil(() => gotSamples.includes('s1.wav') && gotSamples.includes('s2.wav'));
    // 核心断言：正在进行的音频下载既没有被 abort，也没有被重复发起！
    expect(audioAborted).toBe(false);
    expect(audioFetchCount).toBe(1);

    resolveAudio(new Response(audioBytes, { status: 200 }));
    await waitUntil(() => gotAudio.includes('audio.mp3'));
    expect(audioFetchCount).toBe(1);
    viewer.dispose();
  });
});

describe('LiveRtcMesh ephemeral channel and R2 downloads', () => {
  class FakeDataChannel {
    label: string;
    readyState: RTCDataChannelState = 'connecting';
    bufferedAmount = 0;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    peer: FakeDataChannel | null = null;
    constructor(label: string) {
      this.label = label;
    }
    openWith(other: FakeDataChannel) {
      this.peer = other;
      other.peer = this;
      this.readyState = 'open';
      other.readyState = 'open';
      this.onopen?.();
      other.onopen?.();
    }
    send(data: string) {
      const target = this.peer;
      if (!target || this.readyState !== 'open') return;
      queueMicrotask(() => target.onmessage?.({ data }));
    }
    close() {
      this.readyState = 'closed';
      this.onclose?.();
    }
  }

  class FakePeerConnection {
    static instances: FakePeerConnection[] = [];
    channels: FakeDataChannel[] = [];
    remoteDescription: RTCSessionDescriptionInit | null = null;
    localDescription: RTCSessionDescriptionInit | null = null;
    connectionState: RTCPeerConnectionState = 'connected';
    onicecandidate: ((ev: { candidate: RTCIceCandidate | null }) => void) | null = null;
    onconnectionstatechange: (() => void) | null = null;
    ondatachannel: ((ev: { channel: FakeDataChannel }) => void) | null = null;
    constructor() {
      FakePeerConnection.instances.push(this);
    }
    createDataChannel(label: string) {
      const dc = new FakeDataChannel(label);
      this.channels.push(dc);
      return dc;
    }
    async createOffer() {
      return { type: 'offer' as const, sdp: 'v=0-offer' };
    }
    async createAnswer() {
      return { type: 'answer' as const, sdp: 'v=0-answer' };
    }
    async setLocalDescription(desc: RTCSessionDescriptionInit) {
      this.localDescription = desc;
    }
    async setRemoteDescription(desc: RTCSessionDescriptionInit) {
      this.remoteDescription = desc;
    }
    async addIceCandidate() {}
    close() {
      this.connectionState = 'closed';
    }
  }

  function openLiveChannel() {
    const [host, viewer] = FakePeerConnection.instances;
    expect(host.channels.map(dc => dc.label)).toEqual(['hsb-live']);
    expect(viewer.channels).toHaveLength(0);
    const incoming = new FakeDataChannel('hsb-live');
    viewer.ondatachannel?.({ channel: incoming });
    host.channels[0]!.openWith(incoming);
    return incoming;
  }

  it('ignores legacy assetChannel offers and answers and exchanges only hsb-live messages', async () => {
    FakePeerConnection.instances = [];
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    const hostSignals: LiveRtcSignal[] = [];
    const viewerSignals: LiveRtcSignal[] = [];
    const onHostMessage = vi.fn();
    const onViewerMessage = vi.fn();
    const host = new LiveRtcMesh({
      selfClientId: 'h1', isHost: true, onMessage: onHostMessage, onPeerStateChange: vi.fn(),
      sendSignal: (_, signal) => hostSignals.push(signal),
    });
    const viewer = new LiveRtcMesh({
      selfClientId: 'v1', isHost: false, onMessage: onViewerMessage, onPeerStateChange: vi.fn(),
      sendSignal: (_, signal) => viewerSignals.push(signal),
    });
    host.connectToViewer('v1');
    await waitUntil(() => hostSignals.length > 0);
    expect.soft(hostSignals).toEqual([{ kind: 'offer', sdp: 'v=0-offer' }]);
    viewer.handleSignal('h1', { kind: 'offer', sdp: 'v=0-offer', assetChannel: true });
    await waitUntil(() => viewerSignals.length > 0);
    expect.soft(viewerSignals).toEqual([{ kind: 'answer', sdp: 'v=0-answer' }]);
    host.handleSignal('v1', { kind: 'answer', sdp: 'v=0-answer', assetChannel: true });
    await waitUntil(() => FakePeerConnection.instances[0]?.remoteDescription?.type === 'answer');
    openLiveChannel();
    expect(host.isPeerOpen('v1')).toBe(true);
    expect(viewer.isPeerOpen('h1')).toBe(true);

    const preview = { kind: 'preview' as const, from: 'h1', mapId: 'map', objects: null };
    const presence = { kind: 'presence' as const, from: 'v1', timeMs: 100, isPlaying: false, rate: 1,
      followClientId: null, area: 'playfield' as const, cursor: { x: 10, y: 20 }, selectedIds: [] };
    expect(host.broadcast(preview).sentPeerIds.has('v1')).toBe(true);
    expect(viewer.sendTo('h1', presence)).toBe(true);
    await Promise.resolve();
    expect(onViewerMessage).toHaveBeenCalledWith('h1', preview);
    expect(onHostMessage).toHaveBeenCalledWith('v1', presence);
    host.dispose();
    viewer.dispose();
  });

  it('downloads non-mirror audio and custom samples from R2 while hsb-live is open', async () => {
    FakePeerConnection.instances = [];
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    const sockets: MockWebSocket[] = [];
    vi.stubGlobal('WebSocket', class extends MockWebSocket { constructor() { super(sockets); } });
    stubWindow();

    const audioBytes = new TextEncoder().encode('R2-AUDIO-PAYLOAD-'.repeat(400));
    const audioSha = await sha256Blob(new Blob([audioBytes]));
    const sample = new Blob(['RIFF-custom'], { type: 'audio/wav' });
    const sampleSha = await sha256Blob(sample);
    const audioUrl = '/api/live/rooms/r2live/blobs/' + audioSha;
    const sampleUrl = '/api/live/rooms/r2live/blobs/' + sampleSha;
    const viewerBlobFetches: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/live/rooms') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              code: 'r2live',
              shareUrl: 'https://hitsoundbox.com/l/r2live',
              wsUrl: 'wss://hitsoundbox.com/api/live/rooms/r2live/ws?ticket=h1',
              editToken: 'tok-host',
              self: { clientId: 'h1', username: 'Host', color: '#ff66ab', isHost: true, isGuest: false, canEdit: true },
              room: {
                code: 'r2live',
                hostClientId: 'h1',
                hostUsername: 'Host',
                hostConnected: true,
                allowAllEdit: false,
                allowViewerDraw: true,
                allowViewerChat: true,
                createdAt: Date.now(),
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/ticket')) {
          return new Response(
            JSON.stringify({
              wsUrl: 'wss://hitsoundbox.com/api/live/rooms/r2live/ws?ticket=v1',
              self: { clientId: 'v1', username: 'Viewer', color: '#38bdf8', isHost: false, isGuest: true, canEdit: false },
              room: {
                code: 'r2live',
                hostClientId: 'h1',
                hostUsername: 'Host',
                hostConnected: true,
                allowAllEdit: false,
                allowViewerDraw: true,
                allowViewerChat: true,
                createdAt: Date.now(),
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/blobs/check')) return Response.json({ missing: [] });
        if (url.includes('/blobs/')) {
          viewerBlobFetches.push(url);
          if (url === audioUrl) return new Response(audioBytes);
          if (url === sampleUrl) return new Response(sample);
          return new Response(null, { status: 404 });
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const host = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onRemoteOp: () => {},
      onRemoteAudio: () => {},
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: () => {},
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
    });

    const receivedSample = vi.fn();
    let receivedAudio: { filename: string; bytes: Uint8Array } | null = null;
    const viewer = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onRemoteOp: () => {},
      onRemoteAudio: (filename, buf) => {
        receivedAudio = { filename, bytes: new Uint8Array(buf) };
      },
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: receivedSample,
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
    });
    const progressHasP2pFlag: boolean[] = [];
    viewer.subscribe(() => {
      const update = viewer.getSnapshot().uploadProgress;
      if (update?.mode === 'download') progressHasP2pFlag.push('viaP2p' in update);
    });

    const beatmap = createEmptyBeatmapData();
    await host.startHosting(
      {
        mapId: 'map-r2',
        rev: 0,
        formatVersion: 14,
        beatmap,
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
      {
        audio: { filename: 'audio.mp3', blob: new Blob([audioBytes], { type: 'audio/mpeg' }) },
        background: null,
        embeddedSamples: [{ filename: 'custom.wav', blob: sample }],
      },
      'Local WIP Map',
    );
    const hostWs = sockets[0]!;
    await viewer.joinRoom('r2live');
    const viewerWs = sockets[1]!;

    // 双方交换 welcome / member-joined，触发 WebRTC 握手
    hostWs.onmessage?.({
      data: JSON.stringify({
        type: 'welcome', snapshotAck: true,
        code: 'r2live',
        editToken: 'tok-host',
        self: {
          clientId: 'h1',
          username: 'Host',
          color: '#ff66ab',
          isHost: true,
          isGuest: false,
          canEdit: true,
          timeMs: 0,
          isPlaying: false,
          rate: 1,
          followClientId: null,
        },
        room: {
          code: 'r2live',
          hostClientId: 'h1',
          hostUsername: 'Host',
          hostConnected: true,
          allowAllEdit: false,
          allowViewerDraw: true,
          allowViewerChat: true,
          createdAt: Date.now(),
        },
        participants: [
          {
            clientId: 'h1',
            username: 'Host',
            color: '#ff66ab',
            isHost: true,
            isGuest: false,
            canEdit: true,
            timeMs: 0,
            isPlaying: false,
            rate: 1,
            followClientId: null,
          },
          {
            clientId: 'v1',
            username: 'Viewer',
            color: '#38bdf8',
            isHost: false,
            isGuest: true,
            canEdit: false,
            timeMs: 0,
            isPlaying: false,
            rate: 1,
            followClientId: 'h1',
          },
        ],
        map: null,
      } satisfies LiveServerToClientMessage),
    });

    acknowledgeHostSnapshot(hostWs);
    viewerWs.onmessage?.({
      data: JSON.stringify({
        type: 'welcome',
        code: 'r2live',
        editToken: null,
        self: {
          clientId: 'v1',
          username: 'Viewer',
          color: '#38bdf8',
          isHost: false,
          isGuest: true,
          canEdit: false,
          timeMs: 0,
          isPlaying: false,
          rate: 1,
          followClientId: 'h1',
        },
        room: {
          code: 'r2live',
          hostClientId: 'h1',
          hostUsername: 'Host',
          hostConnected: true,
          allowAllEdit: false,
          allowViewerDraw: true,
          allowViewerChat: true,
          createdAt: Date.now(),
        },
        participants: [
          {
            clientId: 'h1',
            username: 'Host',
            color: '#ff66ab',
            isHost: true,
            isGuest: false,
            canEdit: true,
            timeMs: 0,
            isPlaying: false,
            rate: 1,
            followClientId: null,
          },
        ],
        map: {
          mapId: 'map-r2',
          rev: 1,
          formatVersion: 14,
          beatmap,
          sampleMap: {},
          assets: { audio: null, background: null, embeddedSamples: {} },
        },
      } satisfies LiveServerToClientMessage),
    });

    // 转发 WebRTC offer / answer 信令
    await waitUntil(() => hostWs.sent.some((m) => m.type === 'rtc-signal' && m.signal.kind === 'offer'));
    const offerMsg = hostWs.sent.find((m) => m.type === 'rtc-signal' && m.signal.kind === 'offer')!;
    if (offerMsg.type === 'rtc-signal') {
      viewerWs.onmessage?.({
        data: JSON.stringify({ type: 'rtc-signal', from: 'h1', signal: offerMsg.signal } satisfies LiveServerToClientMessage),
      });
    }
    await waitUntil(() => viewerWs.sent.some((m) => m.type === 'rtc-signal' && m.signal.kind === 'answer'));
    const answerMsg = viewerWs.sent.find((m) => m.type === 'rtc-signal' && m.signal.kind === 'answer')!;
    if (answerMsg.type === 'rtc-signal') {
      hostWs.onmessage?.({
        data: JSON.stringify({ type: 'rtc-signal', from: 'v1', signal: answerMsg.signal } satisfies LiveServerToClientMessage),
      });
    }

    const channel = openLiveChannel();
    expect(host.getSnapshot().rtcOpenCount).toBe(1);
    expect(viewer.getSnapshot().rtcOpenCount).toBe(1);
    await waitUntil(() => hostWs.sent.some(m => m.type === 'assets-updated' &&
      m.assets.audio?.sha256 === audioSha && m.assets.embeddedSamples['custom.wav']?.sha256 === sampleSha));
    const notice = hostWs.sent.find(m => m.type === 'assets-updated' &&
      m.assets.audio && m.assets.embeddedSamples['custom.wav']);
    expect(viewerBlobFetches).toEqual([]);
    viewerWs.onmessage?.({ data: JSON.stringify(notice) });
    await waitUntil(() => receivedAudio !== null && receivedSample.mock.calls.length > 0);
    expect(receivedAudio!.filename).toBe('audio.mp3');
    expect(receivedAudio!.bytes).toEqual(audioBytes);
    expect(receivedSample.mock.calls[0][0]).toBe('custom.wav');
    expect(await sha256Blob(receivedSample.mock.calls[0][1])).toBe(sampleSha);
    expect(viewerBlobFetches.sort()).toEqual([audioUrl, sampleUrl].sort());
    expect(progressHasP2pFlag.length).toBeGreaterThan(0);
    expect(progressHasP2pFlag).not.toContain(true);

    const stroke = viewer.startBrushStroke(10, 20, 100);
    expect(stroke).toBeTruthy();
    await Promise.resolve();
    expect(host.overlay.strokes.get(`${viewer.getSnapshot().self!.clientId}:${stroke!}`)?.points).toEqual([[10, 20]]);
    expect(viewerWs.sent.some(m => m.type === 'ephemeral' && m.payload.kind === 'brush')).toBe(false);
    channel.close();
    viewer.endBrushStroke(stroke!);
    expect(viewerWs.sent.at(-1)).toMatchObject({
      type: 'ephemeral', payload: { kind: 'brush', phase: 'end', strokeId: stroke },
    });

    viewer.dispose();
    host.dispose();
  });

  it('probeMirrorBeatmapSet falls back through Sayo -> osu.direct', async () => {
    const probedUrls: string[] = [];
    const okDirect = await probeMirrorBeatmapSet(91001, undefined, (async (input: RequestInfo | URL) => {
      const url = String(input);
      probedUrls.push(url);
      if (url.includes('osu.direct/api/d/91001')) {
        return new Response(null, { status: 200 });
      }
      return new Response(null, { status: 503 });
    }) as typeof fetch);
    expect(okDirect).toBe(true);
    expect(probedUrls).toEqual([
      'https://api.sayobot.cn/v2/beatmapinfo?K=91001&T=0',
      'https://osu.direct/api/d/91001?noVideo=1',
    ]);
  });

  it('extractMirrorSnapshotAssets reports missing embedded filenames inside composite sample layers', async () => {
    const archive = await unpackOsz(buildTestOszBytes({ withExtraSample: false }));
    const beatmap = createEmptyBeatmapData();
    beatmap.general.audioFilename = 'audio.mp3';
    beatmap.sampleFiles = {
      'normal-hitclap': {
        kind: 'composite',
        layers: [
          { kind: 'embedded', filename: 'normal-hitnormal.wav' },
          { kind: 'embedded', filename: 'custom-layer-only.wav' },
        ],
      },
    };
    const extracted = extractMirrorSnapshotAssets(archive, {
      mapId: 'm-comp',
      rev: 1,
      formatVersion: 14,
      beatmap,
      sampleMap: {},
      assets: { audio: null, background: null, embeddedSamples: {} },
    });
    expect(extracted.missingEmbeddedFilenames).toEqual(['custom-layer-only.wav']);
  });
});
