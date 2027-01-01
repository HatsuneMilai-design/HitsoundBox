import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData, type HitCircle } from '@/editor/beatmap/types';
import { isSameLiveDifficulty } from '@/editor/live/liveCanvasOverlay';
import {
  decideViewerHostSwitchAction,
  liveDifficultyDisabledReason,
  parseLiveStoredDifficulty,
  resolveLiveBackgroundRef,
} from '@/editor/live/liveDifficulty';
import { LiveSession } from '@/editor/live/liveSession';
import {
  sanitizeLiveDifficultySet,
  type LiveServerToClientMessage,
} from '@/editor/live/protocol';
import { defaultHitSample, defaultHitSound } from '@/editor/objects/hitObject';

function makeCircle(id: string, time: number, x = 256, y = 192): HitCircle {
  return {
    id,
    kind: 'circle',
    time,
    x,
    y,
    newCombo: false,
    comboOffset: 0,
    hitSound: defaultHitSound(),
    hitSample: defaultHitSample(),
  };
}

describe('live multi-difficulty helpers & session viewing (desktop)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sanitizeLiveDifficultySet strips invalid entries and rejects missing currentId', () => {
    expect(sanitizeLiveDifficultySet(null)).toBeNull();
    expect(
      sanitizeLiveDifficultySet({
        currentId: 'invalid',
        entries: [{ id: 'd1', version: 'Hard', filename: 'h.osu', mode: 0, objectCount: 10 }],
      }),
    ).toBeNull();
    expect(
      sanitizeLiveDifficultySet({
        currentId: 'd1',
        entries: [
          { id: 'd1', version: 'Hard', filename: 'h.osu', mode: 0, objectCount: 10, stars: 3.45 },
          { id: 'd2', version: 'Insane', filename: 'i.osu', mode: 0, objectCount: 25, stars: -1 },
        ],
      }),
    ).toEqual({
      currentId: 'd1',
      entries: [
        { id: 'd1', version: 'Hard', filename: 'h.osu', mode: 0, objectCount: 10, stars: 3.45 },
        { id: 'd2', version: 'Insane', filename: 'i.osu', mode: 0, objectCount: 25 },
      ],
    });
  });

  it('parseLiveStoredDifficulty validates stored beatmaps and rejects malformed input', () => {
    const bm = createEmptyBeatmapData();
    bm.metadata.version = 'Extra';
    const parsed = parseLiveStoredDifficulty(
      JSON.stringify({ kind: 'beatmap', beatmap: bm, formatVersion: 14, sampleMap: {} }),
    );
    expect(parsed.kind).toBe('beatmap');
    if (parsed.kind === 'beatmap') expect(parsed.beatmap.metadata.version).toBe('Extra');
    expect(() => parseLiveStoredDifficulty('invalid')).toThrow();
  });

  it('resolveLiveBackgroundRef resolves main background and sibling backgroundFiles', () => {
    const mainBg = { filename: 'bg.jpg', sha256: 'a'.repeat(64), size: 10 };
    const altBg = { filename: 'alt/bg2.png', sha256: 'b'.repeat(64), size: 20 };
    const manifest = {
      audio: null,
      background: mainBg,
      embeddedSamples: {},
      backgroundFiles: { 'alt/bg2.png': altBg },
    };
    expect(resolveLiveBackgroundRef('BG.JPG', manifest)).toEqual(mainBg);
    expect(resolveLiveBackgroundRef('bg2.png', manifest)).toEqual(altBg);
    expect(resolveLiveBackgroundRef('none.png', manifest)).toBeNull();
  });

  it('liveDifficultyDisabledReason and decideViewerHostSwitchAction behave consistently', () => {
    const entry = { id: 'd2', version: 'Insane', filename: 'i.osu', mode: 0, objectCount: 20 };
    expect(
      liveDifficultyDisabledReason({
        entry,
        currentId: 'd1',
        isLiveViewer: true,
        hostDifficultyId: 'd1',
        availableDifficultyIds: [],
        roomClosed: false,
      }),
    ).toContain('同步');
    expect(
      liveDifficultyDisabledReason({
        entry,
        currentId: 'd1',
        isLiveViewer: true,
        hostDifficultyId: 'd1',
        availableDifficultyIds: ['d2'],
        roomClosed: false,
      }),
    ).toBeNull();
    expect(
      decideViewerHostSwitchAction({
        prevSetId: 'p1',
        nextSetId: 'p1',
        viewingDifficultyId: 'd2',
        prevHostDifficultyId: 'd1',
        nextDifficultySet: {
          currentId: 'd3',
          entries: [
            { id: 'd1', version: 'Hard', filename: 'h.osu', mode: 0, objectCount: 10 },
            entry,
            { id: 'd3', version: 'Extra', filename: 'e.osu', mode: 0, objectCount: 30 },
          ],
        },
      }),
    ).toBe('keep-local');
    expect(isSameLiveDifficulty({ hostDifficultyId: 'd1', viewingDifficultyId: 'd2' }, 'd1')).toBe(false);
    expect(isSameLiveDifficulty({ hostDifficultyId: 'd1', viewingDifficultyId: 'd1' }, 'd1')).toBe(true);
  });

  it('LiveSession loads sibling difficulty on demand, buffers host ops, and returns to host diff on setFollow', async () => {
    const hostMap = createEmptyBeatmapData();
    hostMap.metadata.version = 'Hard';
    hostMap.hitObjects.push(makeCircle('host_c1', 1000));

    const siblingMap = createEmptyBeatmapData();
    siblingMap.metadata.version = 'Insane';
    siblingMap.hitObjects.push(makeCircle('sib_c1', 2000));
    const siblingBytes = new TextEncoder().encode(
      JSON.stringify({ kind: 'beatmap', beatmap: siblingMap, formatVersion: 14, sampleMap: {} }),
    );
    const diffSha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', siblingBytes))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    const sockets: MockWebSocket[] = [];
    class MockWebSocket {
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      send = vi.fn();
      close = vi.fn();
      constructor() {
        sockets.push(this);
        queueMicrotask(() => this.onopen?.());
      }
    }
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.stubGlobal('window', {
      location: { origin: 'https://hitsoundbox.com' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      localStorage: { getItem: () => null, setItem: () => {} },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/ticket')) {
          return new Response(
            JSON.stringify({
              wsUrl: 'wss://hitsoundbox.com/api/live/rooms/abc123/ws?ticket=t1',
              self: { clientId: 'v1', username: 'Viewer', color: '#38bdf8', isHost: false, isGuest: true, canEdit: false },
              room: {
                hostClientId: 'h1',
                hostUsername: 'Host',
                hostConnected: true,
                hostGraceUntil: null,
                allowAllEdit: false,
                allowViewerDraw: true,
                allowViewerChat: true,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(siblingBytes, { status: 200, headers: { 'Content-Type': 'application/json' } });
      }),
    );

    const appliedOps: unknown[] = [];
    let returnedIds: string[] = [];
    const session = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onReturnToHostDifficulty: () => {
        const res = session.returnToHostDifficultySync();
        if (res.ok) returnedIds = res.beatmap.hitObjects.map((o) => o.id);
      },
      onRemoteOp: (op) => appliedOps.push(op),
      onRemoteAudio: () => {},
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: () => {},
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
    });

    expect(await session.joinRoom('abc123')).toBe(true);
    const welcome: LiveServerToClientMessage = {
      type: 'welcome',
      code: 'abc123',
      editToken: null,
      self: {
        clientId: 'v1',
        username: 'Viewer',
        color: '#38bdf8',
        isHost: false,
        isGuest: true,
        osuId: null,
        canEdit: false,
        timeMs: 0,
        isPlaying: false,
        rate: 1,
        followClientId: 'h1',
      },
      room: {
        hostClientId: 'h1',
        hostUsername: 'Host',
        hostConnected: true,
        hostGraceUntil: null,
        allowAllEdit: false,
        allowViewerDraw: true,
        allowViewerChat: true,
      },
      participants: [
        {
          clientId: 'h1',
          username: 'Host',
          color: '#ff66ab',
          isHost: true,
          isGuest: false,
          osuId: 1,
          canEdit: true,
          timeMs: 1000,
          isPlaying: false,
          rate: 1,
          followClientId: null,
        },
      ],
      map: {
        mapId: 'm1',
        rev: 1,
        formatVersion: 14,
        beatmap: hostMap,
        sampleMap: {},
        setId: 'set1',
        difficultySet: {
          currentId: 'd1',
          entries: [
            { id: 'd1', version: 'Hard', filename: 'hard.osu', mode: 0, objectCount: 1 },
            { id: 'd2', version: 'Insane', filename: 'insane.osu', mode: 0, objectCount: 1 },
          ],
        },
        assets: {
          audio: null,
          background: null,
          embeddedSamples: {},
          difficulties: { d2: { filename: 'insane.osu', sha256: diffSha, size: siblingBytes.byteLength } },
        },
      },
    };
    sockets.at(-1)!.onmessage?.({ data: JSON.stringify(welcome) });

    const loaded = await session.loadRemoteDifficulty('d2');
    expect(loaded.ok).toBe(true);
    expect(session.isViewingOtherDifficulty).toBe(true);
    expect(session.canDraw).toBe(false);

    sockets.at(-1)!.onmessage?.({
      data: JSON.stringify({
        type: 'op',
        opId: 'op1',
        mapId: 'm1',
        actorId: 'h1',
        rev: 2,
        op: { kind: 'add-objects', objects: [makeCircle('host_c2', 1500)] },
      } satisfies LiveServerToClientMessage),
    });
    expect(appliedOps).toHaveLength(0);

    session.setFollow('h1');
    expect(returnedIds).toEqual(['host_c1', 'host_c2']);
    expect(session.isViewingOtherDifficulty).toBe(false);

    session.dispose();
  });
});
