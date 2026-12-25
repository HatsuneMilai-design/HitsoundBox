import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitCircle } from '@/editor/beatmap/types';
import { AddObjectCommand, SetBookmarksCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { applyRemoteOpToBeatmap, buildLiveOpFromEvents } from '@/editor/live/beatmapSync';
import {
  brushStrokeAlpha,
  estimateRemoteTime,
  isSameLiveDifficulty,
  isWithinPlayfieldProximity,
  type LiveBrushStroke,
  type LiveRemoteCursor,
} from '@/editor/live/liveCanvasOverlay';
import {
  decideViewerHostSwitchAction,
  liveDifficultyDisabledReason,
  parseLiveStoredDifficulty,
  resolveLiveBackgroundRef,
} from '@/editor/live/liveDifficulty';
import { LiveSession } from '@/editor/live/liveSession';
import {
  LIVE_BRUSH_FADE_MS,
  LIVE_BRUSH_HOLD_MS,
  parseLiveRoomCodeFromInput,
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

describe('live beatmap sync & canvas overlay helpers', () => {
  it('buildLiveOpFromEvents -> applyRemoteOpToBeatmap syncs objects, timing, bookmarks & sampleFiles', () => {
    const hostMap = new EditorBeatmap(createEmptyBeatmapData());
    const viewerMap = new EditorBeatmap(createEmptyBeatmapData());

    let prevSampleFiles = structuredClone(hostMap.data.sampleFiles);
    const ops: ReturnType<typeof buildLiveOpFromEvents>['op'][] = [];
    hostMap.subscribeChanges((events) => {
      const built = buildLiveOpFromEvents(events, hostMap, prevSampleFiles);
      prevSampleFiles = built.nextSampleFiles;
      if (built.op) ops.push(built.op);
    });

    const c1 = makeCircle('ho_live_1', 1000, 120, 180);
    hostMap.addObject(c1);
    hostMap.setHitSound(c1.id, { whistle: true, finish: false, clap: true });
    hostMap.addTimingPoint({ time: 0, beatLength: 500, meter: 4, sampleIndex: 0,
      volume: 75, effects: 0, uninherited: true, sampleSet: 'normal' });
    hostMap.setBookmarks([500, 1500]);
    hostMap.setSampleFile('normal-hitwhistle2', { kind: 'library', entryKey: '/sounds|normal-hitwhistle.wav' });

    for (const op of ops) {
      if (op) applyRemoteOpToBeatmap(viewerMap, op);
    }

    expect(viewerMap.objects).toHaveLength(1);
    expect(viewerMap.getObject('ho_live_1')?.hitSound.whistle).toBe(true);
    expect(viewerMap.getObject('ho_live_1')?.hitSound.clap).toBe(true);
    expect(viewerMap.data.timingPoints).toEqual(hostMap.data.timingPoints);
    expect(viewerMap.data.editor.bookmarks).toEqual([500, 1500]);
    expect(viewerMap.data.sampleFiles['normal-hitwhistle2']).toEqual({
      kind: 'library',
      entryKey: '/sounds|normal-hitwhistle.wav',
    });
  });

  it('EditorHistory.setReadOnly blocks execution and undo/redo for read-only viewers', () => {
    const map = new EditorBeatmap(createEmptyBeatmapData());
    const history = new EditorHistory(map);
    history.setObjectEditingEnabled(true);
    history.execute(new SetBookmarksCommand([], [1000]));
    expect(map.data.editor.bookmarks).toEqual([1000]);

    history.setReadOnly(true);
    expect(history.readOnly).toBe(true);
    expect(history.canUndo).toBe(false);
    history.undo();
    expect(map.data.editor.bookmarks).toEqual([1000]);
    history.execute(new AddObjectCommand(makeCircle('ho_ro_1', 2000)));
    expect(map.objects).toHaveLength(0);

    history.setReadOnly(false);
    expect(history.canUndo).toBe(true);
    history.undo();
    expect(map.data.editor.bookmarks).toEqual([]);
  });

  it('brushStrokeAlpha holds full brightness then smoothly fades to 0', () => {
    const stroke: LiveBrushStroke = {
      strokeId: 's1',
      from: 'u1',
      color: '#ff66ab',
      timeMs: 1000,
      points: [[100, 100], [150, 140]],
      finishedAt: 10_000,
      updatedAt: 10_000,
    };
    expect(brushStrokeAlpha(stroke, 10_000 + LIVE_BRUSH_HOLD_MS - 10)).toBe(1);
    const mid = brushStrokeAlpha(stroke, 10_000 + LIVE_BRUSH_HOLD_MS + LIVE_BRUSH_FADE_MS / 2);
    expect(mid).toBeGreaterThan(0.1);
    expect(mid).toBeLessThan(0.5);
    expect(brushStrokeAlpha(stroke, 10_000 + LIVE_BRUSH_HOLD_MS + LIVE_BRUSH_FADE_MS + 1)).toBe(0);
  });

  it('playfield proximity shows members within ±3s or sharing the same follow target', () => {
    expect(isWithinPlayfieldProximity(5000, 7500, 'a', null, 'self', null)).toBe(true);
    expect(isWithinPlayfieldProximity(5000, 9500, 'a', null, 'self', null)).toBe(false);
    expect(isWithinPlayfieldProximity(5000, 20_000, 'host', null, 'self', 'host')).toBe(true);
    expect(isWithinPlayfieldProximity(5000, 20_000, 'peer', 'host', 'self', 'host')).toBe(true);
  });

  it('estimateRemoteTime extrapolates linearly when playing and stays fixed when paused', () => {
    const base: LiveRemoteCursor = {
      clientId: 'h',
      username: 'Host',
      color: '#ff66ab',
      area: 'playfield',
      x: 100,
      y: 100,
      renderX: 100,
      renderY: 100,
      timeMs: 10_000,
      isPlaying: true,
      rate: 1.5,
      followClientId: null,
      updatedAt: 1000,
    };
    expect(estimateRemoteTime(base, 1400)).toBe(10_600);
    expect(estimateRemoteTime({ ...base, isPlaying: false }, 1400)).toBe(10_000);
  });

  it('parseLiveRoomCodeFromInput accepts full short URL, relative path, and optional bare code', () => {
    expect(parseLiveRoomCodeFromInput('https://hitsoundbox.com/l/k7m3x9')).toBe('k7m3x9');
    expect(parseLiveRoomCodeFromInput('/l/K7M3X9')).toBe('k7m3x9');
    expect(parseLiveRoomCodeFromInput('k7m3x9', false)).toBeNull();
    expect(parseLiveRoomCodeFromInput('k7m3x9', true)).toBe('k7m3x9');
    expect(parseLiveRoomCodeFromInput('https://osu.ppy.sh/beatmapsets/12345')).toBeNull();
  });
});

describe('live multi-difficulty helpers & session viewing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sanitizeLiveDifficultySet filters invalid entries and rejects missing currentId', () => {
    expect(sanitizeLiveDifficultySet(null)).toBeNull();
    expect(
      sanitizeLiveDifficultySet({
        currentId: 'missing',
        entries: [{ id: 'd1', version: 'Normal', filename: 'a.osu', mode: 0, objectCount: 12 }],
      }),
    ).toBeNull();
    const cleaned = sanitizeLiveDifficultySet({
      currentId: 'd1',
      entries: [
        { id: 'd1', version: 'Normal', filename: 'a.osu', mode: 0, objectCount: 12 },
        { id: 'd1', version: 'Dup', filename: 'dup.osu', mode: 0, objectCount: 99 },
        { id: 'd2', version: 'Taiko', filename: 'b.osu', mode: 1, objectCount: 8 },
        { id: '', version: 'Bad', filename: 'bad.osu', mode: 0, objectCount: 1 },
      ],
    });
    expect(cleaned).toEqual({
      currentId: 'd1',
      entries: [
        { id: 'd1', version: 'Normal', filename: 'a.osu', mode: 0, objectCount: 12 },
        { id: 'd2', version: 'Taiko', filename: 'b.osu', mode: 1, objectCount: 8 },
      ],
    });
  });

  it('parseLiveStoredDifficulty validates stored beatmaps and rejects malformed input', () => {
    const bm = createEmptyBeatmapData();
    bm.metadata.version = 'Insane';
    const parsed = parseLiveStoredDifficulty(
      JSON.stringify({ kind: 'beatmap', beatmap: bm, formatVersion: 14, sampleMap: { k: 'v.wav' } }),
    );
    expect(parsed.kind).toBe('beatmap');
    if (parsed.kind === 'beatmap') {
      expect(parsed.beatmap.metadata.version).toBe('Insane');
      expect(parsed.sampleMap).toEqual({ k: 'v.wav' });
    }
    expect(() => parseLiveStoredDifficulty('{not-json')).toThrow();
    expect(() => parseLiveStoredDifficulty(JSON.stringify({ kind: 'beatmap', beatmap: {} }))).toThrow();
  });

  it('resolveLiveBackgroundRef matches main background and backgroundFiles case-insensitively', () => {
    const mainBg = { filename: 'bg.jpg', sha256: 'a'.repeat(64), size: 10 };
    const altBg = { filename: 'sub/alt_BG.png', sha256: 'b'.repeat(64), size: 20 };
    const manifest = {
      audio: null,
      background: mainBg,
      embeddedSamples: {},
      backgroundFiles: { 'sub/alt_bg.png': altBg },
    };
    expect(resolveLiveBackgroundRef('BG.JPG', manifest)).toEqual(mainBg);
    expect(resolveLiveBackgroundRef('alt_BG.png', manifest)).toEqual(altBg);
    expect(resolveLiveBackgroundRef('missing.jpg', manifest)).toBeNull();
  });

  it('liveDifficultyDisabledReason handles syncing, host difficulty, non-standard mode, and closed rooms', () => {
    const hostEntry = { id: 'd1', version: 'Hard', filename: 'h.osu', mode: 0, objectCount: 10 };
    const sibEntry = { id: 'd2', version: 'Insane', filename: 'i.osu', mode: 0, objectCount: 20 };
    const taikoEntry = { id: 'd3', version: 'Taiko', filename: 't.osu', mode: 1, objectCount: 15 };

    expect(
      liveDifficultyDisabledReason({
        entry: sibEntry,
        currentId: 'd1',
        isLiveViewer: true,
        hostDifficultyId: 'd1',
        availableDifficultyIds: [],
        roomClosed: false,
      }),
    ).toContain('同步');

    expect(
      liveDifficultyDisabledReason({
        entry: sibEntry,
        currentId: 'd1',
        isLiveViewer: true,
        hostDifficultyId: 'd1',
        availableDifficultyIds: ['d2'],
        roomClosed: false,
      }),
    ).toBeNull();

    expect(
      liveDifficultyDisabledReason({
        entry: hostEntry,
        currentId: 'd2',
        isLiveViewer: true,
        hostDifficultyId: 'd1',
        availableDifficultyIds: [],
        roomClosed: true,
      }),
    ).toBeNull();

    expect(
      liveDifficultyDisabledReason({
        entry: taikoEntry,
        currentId: 'd1',
        isLiveViewer: true,
        hostDifficultyId: 'd1',
        availableDifficultyIds: ['d3'],
        roomClosed: false,
      }),
    ).toContain('osu!standard');
  });

  it('decideViewerHostSwitchAction keeps local diff on same set and follows host on new set or matching diff', () => {
    const set = {
      currentId: 'd3',
      entries: [
        { id: 'd1', version: 'Normal', filename: '1.osu', mode: 0, objectCount: 10 },
        { id: 'd2', version: 'Hard', filename: '2.osu', mode: 0, objectCount: 20 },
        { id: 'd3', version: 'Insane', filename: '3.osu', mode: 0, objectCount: 30 },
      ],
    };
    expect(
      decideViewerHostSwitchAction({
        prevSetId: 'p1',
        nextSetId: 'p1',
        viewingDifficultyId: 'd2',
        prevHostDifficultyId: 'd1',
        nextDifficultySet: set,
      }),
    ).toBe('keep-local');

    expect(
      decideViewerHostSwitchAction({
        prevSetId: 'p1',
        nextSetId: 'p2',
        viewingDifficultyId: 'd2',
        prevHostDifficultyId: 'd1',
        nextDifficultySet: set,
      }),
    ).toBe('follow-host');

    expect(
      decideViewerHostSwitchAction({
        prevSetId: 'p1',
        nextSetId: 'p1',
        viewingDifficultyId: 'd3',
        prevHostDifficultyId: 'd1',
        nextDifficultySet: set,
      }),
    ).toBe('follow-host');
  });

  it('isSameLiveDifficulty isolates mismatched difficulties', () => {
    expect(isSameLiveDifficulty({ hostDifficultyId: 'd1', viewingDifficultyId: 'd1' }, 'd1')).toBe(true);
    expect(isSameLiveDifficulty({ hostDifficultyId: 'd1', viewingDifficultyId: 'd2' }, 'd1')).toBe(false);
    expect(isSameLiveDifficulty({ hostDifficultyId: 'd1', viewingDifficultyId: 'd2' }, null)).toBe(false);
    expect(isSameLiveDifficulty({ hostDifficultyId: null, viewingDifficultyId: null }, undefined)).toBe(true);
  });

  it('LiveSession loads sibling difficulty on demand, buffers host ops, and returns to host diff on setFollow', async () => {
    const hostMap = createEmptyBeatmapData();
    hostMap.metadata.version = 'Hard';
    hostMap.hitObjects.push(makeCircle('host_c1', 1000));

    const siblingMap = createEmptyBeatmapData();
    siblingMap.metadata.version = 'Insane';
    siblingMap.events.background = 'bg_insane.jpg';
    siblingMap.hitObjects.push(makeCircle('sib_c1', 2000), makeCircle('sib_c2', 3000));
    const siblingJson = JSON.stringify({
      kind: 'beatmap',
      beatmap: siblingMap,
      formatVersion: 14,
      sampleMap: {},
    });
    const siblingBytes = new TextEncoder().encode(siblingJson);
    const diffSha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', siblingBytes))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const bgSha = 'c'.repeat(64);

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
              self: { clientId: 'v1', username: 'Viewer', color: '#38bdf8', isHost: false, isGuest: true, canEdit: true },
              room: {
                code: 'abc123',
                hostClientId: 'h1',
                hostUsername: 'Host',
                hostConnected: true,
                allowAllEdit: true,
                allowViewerDraw: true,
                allowViewerChat: true,
                createdAt: Date.now(),
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith(`/blobs/${diffSha}`)) {
          return new Response(siblingBytes, { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      }),
    );

    const appliedOps: unknown[] = [];
    const readOnlyEvents: boolean[] = [];
    let returnedToHost = 0;
    const session = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onReturnToHostDifficulty: () => {
        returnedToHost++;
        const res = session.returnToHostDifficultySync();
        expect(res.ok).toBe(true);
        if (res.ok) {
          // 主播在观众看其他难度期间新增的物件已实时合并到主播权威快照
          expect(res.beatmap.hitObjects.map((o) => o.id)).toEqual(['host_c1', 'host_c2']);
        }
      },
      onRemoteOp: (op) => appliedOps.push(op),
      onRemoteAudio: () => {},
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: () => {},
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: (ro) => readOnlyEvents.push(ro),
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
        canEdit: true,
        timeMs: 0,
        isPlaying: false,
        rate: 1,
        followClientId: 'h1',
      },
      room: {
        code: 'abc123',
        hostClientId: 'h1',
        hostUsername: 'Host',
        hostConnected: true,
        allowAllEdit: true,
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
            { id: 'd2', version: 'Insane', filename: 'insane.osu', mode: 0, objectCount: 2 },
          ],
        },
        assets: {
          audio: null,
          background: null,
          embeddedSamples: {},
          difficulties: { d2: { filename: 'insane.osu', sha256: diffSha, size: siblingBytes.byteLength } },
          backgroundFiles: { 'bg_insane.jpg': { filename: 'bg_insane.jpg', sha256: bgSha, size: 3 } },
        },
      },
    };
    sockets.at(-1)!.onmessage?.({ data: JSON.stringify(welcome) });
    expect(session.getSnapshot().hostDifficultyId).toBe('d1');
    expect(session.getSnapshot().availableDifficultyIds).toEqual(['d2']);
    expect(session.canEdit).toBe(true);

    // 1. 观众切到本地查看 d2 -> 只读、禁用画笔、取消跟随
    const loaded = await session.loadRemoteDifficulty('d2');
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.isHostDifficulty).toBe(false);
      expect(loaded.beatmap.metadata.version).toBe('Insane');
      expect(loaded.beatmap.hitObjects).toHaveLength(2);
      expect(loaded.backgroundRef?.sha256).toBe(bgSha);
    }
    expect(session.isViewingOtherDifficulty).toBe(true);
    expect(session.canEdit).toBe(false);
    expect(session.canDraw).toBe(false);
    expect(readOnlyEvents.at(-1)).toBe(true);

    // 2. 观众看 d2 期间，主播提交 op -> 不得污染观众当前 d2 画布，但会合并进主播权威快照
    const opMsg: LiveServerToClientMessage = {
      type: 'op',
      opId: 'op1',
      mapId: 'm1',
      actorId: 'h1',
      rev: 2,
      op: { kind: 'add-objects', objects: [makeCircle('host_c2', 1500)] },
    };
    sockets.at(-1)!.onmessage?.({ data: JSON.stringify(opMsg) });
    expect(appliedOps).toHaveLength(0);

    // 3. 点击重新跟随主播 -> 自动切回主播当前难度并携带合并后的最新 op，恢复协作者编辑权限
    session.setFollow('h1');
    expect(returnedToHost).toBe(1);
    expect(session.isViewingOtherDifficulty).toBe(false);
    expect(session.canEdit).toBe(true);
    expect(readOnlyEvents.at(-1)).toBe(false);

    session.dispose();
  });
});

describe('LiveSession 画笔模式', () => {
  const room = {
    hostClientId: 'host', hostUsername: 'Host', hostConnected: true, hostGraceUntil: null,
    allowAllEdit: false, allowViewerDraw: true,
  };

  function viewer() {
    const session = new LiveSession({
      onRemoteMapSnapshot: vi.fn(), onRemoteOp: vi.fn(), onRemoteAudio: vi.fn(),
      onRemoteBackground: vi.fn(), onRemoteEmbeddedSample: vi.fn(),
      onFollowPlaybackSync: () => true, onReadOnlyChange: vi.fn(), onToast: vi.fn(),
    });
    expect(session.beginPenHold()).toBe('ignored');
    session['emitUi']({ phase: 'connected', code: 'room', room });
    return session;
  }

  it('按住临时启用，重复开始幂等，松手关闭', () => {
    const session = viewer();
    const changed = vi.fn();
    session.subscribe(changed);
    expect(session.beginPenHold()).toBe('held');
    expect(session.beginPenHold()).toBe('held');
    expect(session.getPenMode()).toBe('hold');
    expect(session.getSnapshot().penActive).toBe(true);
    session.endPenHold();
    expect(session.getPenMode()).toBe('off');
    expect(session.getSnapshot().penActive).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('点击可将临时画笔转为常驻，松键不关闭，再次点击关闭', () => {
    const session = viewer();
    session.beginPenHold();
    const snapshot = session.getSnapshot();
    session.togglePen();
    session.endPenHold();
    expect(session.getPenMode()).toBe('pinned');
    expect(session.getSnapshot()).toBe(snapshot);
    session.togglePen();
    expect(session.getPenMode()).toBe('off');
    expect(session.getSnapshot().penActive).toBe(false);
  });

  it('B 关闭常驻，随后松键不重开，也不关闭期间重新点击开启的常驻', () => {
    const session = viewer();
    session.togglePen();
    expect(session.getPenMode()).toBe('pinned');
    expect(session.beginPenHold()).toBe('dismissed');
    expect(session.getPenMode()).toBe('off');
    session.endPenHold();
    expect(session.getSnapshot().penActive).toBe(false);
    session.togglePen();
    expect(session.beginPenHold()).toBe('dismissed');
    session.togglePen();
    session.endPenHold();
    expect(session.getPenMode()).toBe('pinned');
    expect(session.getSnapshot().penActive).toBe(true);
  });

  it('切换难度、断线重连都会在通知前清除画笔状态', () => {
    const session = viewer();
    session.subscribe(() => {
      expect(session.getSnapshot().penActive).toBe(session.getPenMode() !== 'off');
    });
    session.beginPenHold();
    session['emitUi']({ viewingDifficultyId: 'other' });
    expect(session.getPenMode()).toBe('off');
    session.togglePen();
    expect(session.getPenMode()).toBe('pinned');
    session['emitUi']({ phase: 'reconnecting' });
    expect(session.getPenMode()).toBe('off');
  });

  it.each(['hold', 'pinned'])('Esc 与房主撤销权限均重置 %s', (mode) => {
    const session = viewer();
    const open = () => mode === 'hold' ? session.beginPenHold() : session.togglePen();
    open();
    session.setPenActive(false);
    expect(session.getPenMode()).toBe('off');
    expect(session.getSnapshot().penActive).toBe(false);
    open();
    session['handleServerMessage']({ type: 'room-settings', room: { ...room, allowViewerDraw: false } });
    expect(session.getPenMode()).toBe('off');
    expect(session.getSnapshot().penActive).toBe(false);
    expect(session.beginPenHold()).toBe('ignored');
  });
});

describe('R-P1-1: LiveSession 高频拖拽 op 合并与 rateLimited 有界重试', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function setupConnectedEditor(options?: { isHost?: boolean }) {
    const isHost = options?.isHost ?? true;
    const clientId = isHost ? 'host' : 'collab';
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const closeWs = vi.fn();
    const fakeWs = { readyState: 1, send: vi.fn(), close: closeWs };
    vi.stubGlobal('WebSocket', Object.assign(function WebSocket() {}, { OPEN: 1 }));
    const onToast = vi.fn();
    const onReconciledBeatmap = vi.fn();
    const onRemoteMapSnapshot = vi.fn();
    const session = new LiveSession({
      onRemoteMapSnapshot,
      onRemoteOp: vi.fn(),
      onRemoteAudio: vi.fn(),
      onRemoteBackground: vi.fn(),
      onRemoteEmbeddedSample: vi.fn(),
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: vi.fn(),
      onToast,
      onReconciledBeatmap,
    });
    const send = vi.fn<LiveSession['sendWs']>(() => true);
    const scheduleReconnect = vi.fn();
    Object.assign(session, {
      ws: fakeWs,
      sendWs: send,
      initRtcMesh: vi.fn(),
      syncHostAssets: vi.fn(async () => {}),
      syncRemoteAssets: vi.fn(async () => {}),
      updateLocalPresence: vi.fn(),
      scheduleReconnect,
    });
    const beatmap = createEmptyBeatmapData();
    beatmap.timingPoints.push({
      id: 'tp-1',
      time: 1000,
      beatLength: -100,
      meter: 4,
      sampleSet: 'normal',
      sampleIndex: 0,
      volume: 50,
      uninherited: false,
      effects: 0,
    });
    beatmap.hitObjects.push(makeCircle('ho-1', 1000, 100, 100));
    session['handleServerMessage']({
      type: 'welcome',
      code: 'room1',
      snapshotAck: true,
      editToken: 'tok',
      participants: [],
      self: {
        clientId,
        username: isHost ? 'Host' : 'Collab',
        color: '#ff66ab',
        isHost,
        isGuest: false,
        osuId: isHost ? 1 : 2,
        canEdit: true,
        timeMs: 0,
        isPlaying: false,
        rate: 1,
        followClientId: null,
      },
      room: {
        hostClientId: 'host',
        hostUsername: 'Host',
        hostConnected: true,
        hostGraceUntil: null,
        allowAllEdit: true,
        allowViewerDraw: true,
      },
      map: {
        mapId: 'map-1',
        rev: 1,
        formatVersion: 14,
        beatmap,
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
    });
    send.mockClear();
    onRemoteMapSnapshot.mockClear();
    return {
      session,
      send,
      closeWs,
      scheduleReconnect,
      onToast,
      onReconciledBeatmap,
      onRemoteMapSnapshot,
    };
  }

  it('60fps 连续拖拽 timing volume 首帧同步直发、1 秒内合批 <=25 帧且精确落盘终值', () => {
    const { session, send, closeWs } = setupConnectedEditor();

    const makeVolumeOp = (volume: number) => ({
      kind: 'patch-timing-points' as const,
      patch: {
        update: [
          {
            id: 'tp-1',
            after: {
              id: 'tp-1',
              time: 1000,
              beatLength: -100,
              meter: 4,
              sampleSet: 'normal' as const,
              sampleIndex: 0,
              volume,
              uninherited: false,
              effects: 0,
            },
          },
        ],
      },
    });

    // 首帧同步直发（零延迟）
    session.sendLocalOp(makeVolumeOp(1));
    expect(send).toHaveBeenCalledTimes(1);

    // 模拟 60fps 连续拖拽（60 帧 / 1 秒）
    for (let i = 2; i <= 60; i++) {
      vi.advanceTimersByTime(16);
      session.sendLocalOp(makeVolumeOp(i));
    }
    vi.advanceTimersByTime(100);

    const opFrames = send.mock.calls
      .map(([frame]) => frame)
      .filter((frame): frame is Extract<typeof frame, { type: 'op' }> => frame.type === 'op');
    expect(opFrames.length).toBeLessThanOrEqual(25);
    expect(opFrames.length).toBeGreaterThan(1);
    const lastOp = opFrames.at(-1)!.op;
    expect(lastOp.kind).toBe('patch-timing-points');
    if (lastOp.kind === 'patch-timing-points') {
      expect(lastOp.patch.update?.[0]?.after.volume).toBe(60);
    }
    expect(closeWs).not.toHaveBeenCalled();
    session.dispose();
  });

  it('同目标 patch-objects 合并并在非合并 op 或 stop 前立即冲刷', async () => {
    const { session, send } = setupConnectedEditor();

    session.sendLocalOp({ kind: 'patch-objects', patches: [{ id: 'ho-1', x: 110, y: 120 }] });
    expect(send).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(10);
    session.sendLocalOp({ kind: 'patch-objects', patches: [{ id: 'ho-1', x: 130, y: 140 }] });
    vi.advanceTimersByTime(10);
    session.sendLocalOp({ kind: 'patch-objects', patches: [{ id: 'ho-1', x: 150, y: 160 }] });
    expect(send).toHaveBeenCalledTimes(1);

    // 非合并 op 到达前必须先冲刷挂起的合并 op（保持顺序）
    session.sendLocalOp({ kind: 'patch-bookmarks', add: [1234] });
    const types = send.mock.calls.map(([f]) => (f.type === 'op' ? f.op.kind : f.type));
    expect(types).toEqual(['patch-objects', 'patch-objects', 'patch-bookmarks']);
    const flushed = send.mock.calls[1][0];
    expect(flushed.type === 'op' && flushed.op.kind === 'patch-objects' ? flushed.op.patches[0].x : null).toBe(150);

    // stop() 前也立即冲刷
    send.mockClear();
    session.sendLocalOp({ kind: 'patch-objects', patches: [{ id: 'ho-1', x: 170 }] });
    vi.advanceTimersByTime(10);
    session.sendLocalOp({ kind: 'patch-objects', patches: [{ id: 'ho-1', x: 190 }] });
    expect(send).toHaveBeenCalledTimes(1);
    await session.stop();
    const stopFrames = send.mock.calls.map(([f]) => f);
    expect(stopFrames.map((f) => (f.type === 'op' ? `${f.op.kind}:${f.op.kind === 'patch-objects' ? f.op.patches[0].x : ''}` : f.type))).toEqual([
      'patch-objects:170',
      'patch-objects:190',
      'close-room',
    ]);
  });

  it('服务端返回 rateLimited error 时不断连重连，而是有界退避重试；超出重试上限后再降级 resync', () => {
    const { session, send, closeWs, scheduleReconnect } = setupConnectedEditor();

    session.sendLocalOp({ kind: 'patch-objects', patches: [{ id: 'ho-1', x: 200 }] });
    const firstFrame = send.mock.lastCall![0];
    if (firstFrame.type !== 'op') throw new Error('expected op');

    // 第 1 次 rateLimited 拒绝：不调用 close(4000, 'resync')，等待退避后重发
    session['handleServerMessage']({
      type: 'error',
      opId: firstFrame.opId,
      message: '协同操作过于频繁，请稍后再试',
      rateLimited: true,
    });
    expect(closeWs).not.toHaveBeenCalled();
    expect(scheduleReconnect).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);

    // 退避到期后自动重试一次
    vi.advanceTimersByTime(250);
    expect(send).toHaveBeenCalledTimes(2);
    const retry1 = send.mock.lastCall![0];
    if (retry1.type !== 'op') throw new Error('expected retry 1 op');
    expect(retry1.opId).not.toBe(firstFrame.opId);

    // 第 2 次继续被 rateLimited：仍不断连，进入第 2 次退避重试
    session['handleServerMessage']({
      type: 'error',
      opId: retry1.opId,
      message: '协同操作过于频繁，请稍后再试',
      rateLimited: true,
    });
    expect(closeWs).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(send).toHaveBeenCalledTimes(3);
    const retry2 = send.mock.lastCall![0];
    if (retry2.type !== 'op') throw new Error('expected retry 2 op');

    // 第 3 次（超过 max 2 retries）仍然失败：才回退到 requestAuthoritativeMap()
    session['handleServerMessage']({
      type: 'error',
      opId: retry2.opId,
      message: '协同操作过于频繁，请稍后再试',
      rateLimited: true,
    });
    expect(closeWs).toHaveBeenCalledWith(4000, 'resync');
    expect(scheduleReconnect).toHaveBeenCalledTimes(1);
    session.dispose();
  });

  it('P1-R1: 迟到的限流拒绝回执不得重放已被更新操作覆盖的旧值', () => {
    const { session, send } = setupConnectedEditor();
    const makeOp = (volume: number): LiveAtomicOp => ({
      kind: 'patch-timing-points',
      patch: {
        update: [
          {
            id: 'tp-1',
            after: {
              id: 'tp-1',
              time: 1000,
              beatLength: -100,
              meter: 4,
              sampleSet: 'normal',
              sampleIndex: 0,
              volume,
              uninherited: false,
              effects: 0,
            },
          },
        ],
      },
    });

    // 发送 vol=30
    session.sendLocalOp(makeOp(30));
    const frame30 = send.mock.lastCall![0];
    if (frame30.type !== 'op') throw new Error('expected op 30');

    // 50ms 后发送 vol=80
    vi.advanceTimersByTime(50);
    session.sendLocalOp(makeOp(80));
    const frame80 = send.mock.lastCall![0];
    if (frame80.type !== 'op') throw new Error('expected op 80');

    // vol=30 的迟到限流拒绝到达，随后 vol=80 收到权威 ack
    session['handleServerMessage']({
      type: 'error',
      opId: frame30.opId,
      message: '协同操作过于频繁，请稍后再试',
      rateLimited: true,
    });
    session['handleServerMessage']({
      type: 'op',
      opId: frame80.opId,
      mapId: 'map-1',
      actorId: 'host',
      rev: 2,
      op: frame80.op,
    });

    // 等待超过退避时间，绝不可重放旧值 30
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(session['hostMapSnapshot']!.beatmap.timingPoints[0]!.volume).toBe(80);
    session.dispose();
  });

  it('P1-R2: 合并缓冲期断线时保留尚未发出的 trailing 操作并在重连 welcome 后补发', () => {
    const { session, send } = setupConnectedEditor();
    const makeOp = (volume: number): LiveAtomicOp => ({
      kind: 'patch-timing-points',
      patch: {
        update: [
          {
            id: 'tp-1',
            after: {
              id: 'tp-1',
              time: 1000,
              beatLength: -100,
              meter: 4,
              sampleSet: 'normal',
              sampleIndex: 0,
              volume,
              uninherited: false,
              effects: 0,
            },
          },
        ],
      },
    });

    // 首帧 vol=30 立即发出并确认
    session.sendLocalOp(makeOp(30));
    const frame30 = send.mock.lastCall![0];
    if (frame30.type !== 'op') throw new Error('expected op 30');
    session['handleServerMessage']({
      type: 'op',
      opId: frame30.opId,
      mapId: 'map-1',
      actorId: 'host',
      rev: 2,
      op: frame30.op,
    });

    // 17ms 时修改 vol=80 进入 45ms 合并缓冲，22ms 时断线重连（调用真实 scheduleReconnect）
    vi.advanceTimersByTime(17);
    session.sendLocalOp(makeOp(80));
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5);
    LiveSession.prototype['scheduleReconnect'].call(session, true);
    vi.advanceTimersByTime(500);
    expect(session['hasPendingLocalOps']()).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);

    // 重连 welcome 恢复同 mapId 与编辑权限，必须补发 vol=80
    session['handleServerMessage']({
      type: 'welcome',
      code: 'ROOM01',
      editToken: 'tok',
      self: {
        clientId: 'host',
        username: 'Host',
        color: '#ff66ab',
        isHost: true,
        isGuest: false,
        osuId: 1,
        canEdit: true,
        timeMs: 0,
        isPlaying: false,
        rate: 1,
        followClientId: null,
      },
      room: {
        hostClientId: 'host',
        hostUsername: 'Host',
        hostConnected: true,
        hostGraceUntil: null,
        allowAllEdit: true,
        allowViewerDraw: true,
      },
      participants: [],
      map: structuredClone(session['hostMapSnapshot']!),
      snapshotAck: true,
    });
    expect(send).toHaveBeenCalledTimes(2);
    const replayed = send.mock.lastCall![0];
    if (replayed.type !== 'op' || replayed.op.kind !== 'patch-timing-points') {
      throw new Error('expected replayed timing op');
    }
    expect(replayed.op.patch.update?.[0]?.after.volume).toBe(80);
    session.dispose();
  });

  it('P1-01: batch 子操作更新同一时间点时，迟到的旧值 rateLimited 重试绝不可回写旧音量', () => {
    const { session, send } = setupConnectedEditor();
    const makeTpOp = (volume: number): LiveAtomicOp => ({
      kind: 'patch-timing-points',
      patch: {
        update: [
          {
            id: 'tp-1',
            after: {
              id: 'tp-1',
              time: 1000,
              beatLength: -100,
              meter: 4,
              sampleSet: 'normal',
              sampleIndex: 0,
              volume,
              uninherited: false,
              effects: 0,
            },
          },
        ],
      },
    });

    session.sendLocalOp(makeTpOp(30));
    const frame30 = send.mock.lastCall![0];
    if (frame30.type !== 'op') throw new Error('expected op 30');

    vi.advanceTimersByTime(50);
    session.sendLocalOp({
      kind: 'batch',
      ops: [
        makeTpOp(80),
        { kind: 'patch-objects', patches: [{ id: 'ho-1', time: 1060 }] },
      ],
    });
    const frameBatch = send.mock.lastCall![0];
    if (frameBatch.type !== 'op') throw new Error('expected batch op');

    session['handleServerMessage']({
      type: 'error',
      opId: frame30.opId,
      message: '协同操作过于频繁，请稍后再试',
      rateLimited: true,
    });
    session['handleServerMessage']({
      type: 'op',
      opId: frameBatch.opId,
      mapId: 'map-1',
      actorId: 'host',
      rev: 2,
      op: frameBatch.op,
    });

    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(session['hostMapSnapshot']!.beatmap.timingPoints[0]!.volume).toBe(80);
    session.dispose();
  });

  it('P1-02: 同一物件不同字段先后修改时，前一条 rateLimited 保留未覆盖字段不会丢失', () => {
    const { session, send } = setupConnectedEditor();

    session.sendLocalOp({
      kind: 'patch-objects',
      patches: [{ id: 'ho-1', x: 200, raw: null }],
    });
    const frameX = send.mock.lastCall![0];
    if (frameX.type !== 'op') throw new Error('expected x op');

    vi.advanceTimersByTime(50);
    session.sendLocalOp({
      kind: 'patch-objects',
      patches: [{ id: 'ho-1', y: 150, raw: null }],
    });
    const frameY = send.mock.lastCall![0];
    if (frameY.type !== 'op') throw new Error('expected y op');

    session['handleServerMessage']({
      type: 'error',
      opId: frameX.opId,
      message: '协同操作过于频繁，请稍后再试',
      rateLimited: true,
    });
    session['handleServerMessage']({
      type: 'op',
      opId: frameY.opId,
      mapId: 'map-1',
      actorId: 'host',
      rev: 2,
      op: frameY.op,
    });

    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenCalledTimes(3);
    const retryFrame = send.mock.lastCall![0];
    if (retryFrame.type !== 'op' || retryFrame.op.kind !== 'patch-objects') {
      throw new Error('expected retried patch-objects');
    }
    expect(retryFrame.op.patches).toEqual([{ id: 'ho-1', x: 200 }]);

    session['handleServerMessage']({
      type: 'op',
      opId: retryFrame.opId,
      mapId: 'map-1',
      actorId: 'host',
      rev: 3,
      op: retryFrame.op,
    });
    const obj = session['hostMapSnapshot']!.beatmap.hitObjects[0]!;
    expect([obj.x, obj.y]).toEqual([200, 150]);
    expect(session['hasPendingLocalOps']()).toBe(false);
    session.dispose();
  });

  it('P1-03: 非房主协作者在合并缓冲或限流退避期断线重连后保留尾帧并补发与投影到界面', () => {
    for (const mode of ['buffered', 'retry'] as const) {
      const { session, send, onRemoteMapSnapshot } = setupConnectedEditor({ isHost: false });
      const makeTpOp = (volume: number): LiveAtomicOp => ({
        kind: 'patch-timing-points',
        patch: {
          update: [
            {
              id: 'tp-1',
              after: {
                id: 'tp-1',
                time: 1000,
                beatLength: -100,
                meter: 4,
                sampleSet: 'normal',
                sampleIndex: 0,
                volume,
                uninherited: false,
                effects: 0,
              },
            },
          ],
        },
      });

      if (mode === 'buffered') {
        session.sendLocalOp(makeTpOp(30));
        const frame30 = send.mock.lastCall![0];
        if (frame30.type !== 'op') throw new Error('expected op 30');
        session['handleServerMessage']({
          type: 'op',
          opId: frame30.opId,
          mapId: 'map-1',
          actorId: 'collab',
          rev: 2,
          op: frame30.op,
        });
        vi.advanceTimersByTime(17);
        session.sendLocalOp(makeTpOp(80));
        expect(send).toHaveBeenCalledTimes(1);
      } else {
        session.sendLocalOp(makeTpOp(80));
        const frame80 = send.mock.lastCall![0];
        if (frame80.type !== 'op') throw new Error('expected op 80');
        session['handleServerMessage']({
          type: 'error',
          opId: frame80.opId,
          message: 'rate limited',
          rateLimited: true,
        });
      }

      vi.advanceTimersByTime(5);
      LiveSession.prototype['scheduleReconnect'].call(session, false);
      vi.advanceTimersByTime(500);
      expect(session['hasPendingLocalOps']()).toBe(true);

      session['handleServerMessage']({
        type: 'welcome',
        code: 'room1',
        editToken: 'tok',
        self: {
          clientId: 'collab',
          username: 'Collab',
          color: '#ff66ab',
          isHost: false,
          isGuest: false,
          osuId: 2,
          canEdit: true,
          timeMs: 0,
          isPlaying: false,
          rate: 1,
          followClientId: null,
        },
        room: {
          hostClientId: 'host',
          hostUsername: 'Host',
          hostConnected: true,
          hostGraceUntil: null,
          allowAllEdit: true,
          allowViewerDraw: true,
        },
        participants: [],
        map: structuredClone(session['hostMapSnapshot']!),
        snapshotAck: true,
      });

      expect(onRemoteMapSnapshot).toHaveBeenCalledTimes(1);
      expect(onRemoteMapSnapshot.mock.calls[0]![0].beatmap.timingPoints[0]!.volume).toBe(80);
      expect(send).toHaveBeenCalledTimes(2);
      const replayed = send.mock.lastCall![0];
      if (replayed.type !== 'op' || replayed.op.kind !== 'patch-timing-points') {
        throw new Error('expected replayed collaborator timing op');
      }
      expect(replayed.op.patch.update?.[0]?.after.volume).toBe(80);
      session.dispose();
    }
  });

  it('P1-W5-01: 混合 add+update 时间点补丁限流后，后续更新升级新增行并剔除旧更新，最终一致为 80', () => {
    const { session, send } = setupConnectedEditor();
    const row = (id: string, time: number, volume: number) => ({
      id,
      time,
      beatLength: -100,
      meter: 4,
      sampleSet: 'normal' as const,
      sampleIndex: 0,
      volume,
      uninherited: false,
      effects: 0,
    });

    // Op 1: 同时 add tp-2 (vol=30) 与 update tp-1 (vol=30) -> 被限流
    session.sendLocalOp({
      kind: 'patch-timing-points',
      patch: {
        add: [row('tp-2', 2000, 30)],
        update: [{ id: 'tp-1', after: row('tp-1', 1000, 30) }],
      },
    });
    const frame1 = send.mock.lastCall![0];
    if (frame1.type !== 'op') throw new Error('expected op 1');

    // Op 2: 120ms 后同时更新 tp-1 与 tp-2 至 80 -> 服务端确认（tp-1->80，tp-2 因尚未新增被服务端忽略）
    vi.advanceTimersByTime(120);
    session.sendLocalOp({
      kind: 'patch-timing-points',
      patch: {
        update: [
          { id: 'tp-1', after: row('tp-1', 1000, 80) },
          { id: 'tp-2', after: row('tp-2', 2000, 80) },
        ],
      },
    });
    const frame2 = send.mock.lastCall![0];
    if (frame2.type !== 'op') throw new Error('expected op 2');

    session['handleServerMessage']({
      type: 'error',
      opId: frame1.opId,
      message: 'rate limited',
      rateLimited: true,
    });
    session['handleServerMessage']({
      type: 'op',
      opId: frame2.opId,
      mapId: 'map-1',
      actorId: 'host',
      rev: 2,
      op: frame2.op,
    });

    // 退避重试应仅重发升级到 vol=80 的 add(tp-2)，不再携带旧的 update(tp-1, 30)
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenCalledTimes(3);
    const retryFrame = send.mock.lastCall![0];
    if (retryFrame.type !== 'op' || retryFrame.op.kind !== 'patch-timing-points') {
      throw new Error('expected retried timing op');
    }
    expect(retryFrame.op.patch.update).toBeUndefined();
    expect(retryFrame.op.patch.add?.map((r) => [r.id, r.volume])).toEqual([['tp-2', 80]]);

    session['handleServerMessage']({
      type: 'op',
      opId: retryFrame.opId,
      mapId: 'map-1',
      actorId: 'host',
      rev: 3,
      op: retryFrame.op,
    });
    expect(session['hostMapSnapshot']!.beatmap.timingPoints.map((r) => [r.time, r.volume])).toEqual([
      [1000, 80],
      [2000, 80],
    ]);
    expect(session['hasPendingLocalOps']()).toBe(false);
    session.dispose();
  });

  it('P1-W5-02: 物件增删被限流后执行撤销，旧增删不再退避重放，且未撤销的新增物件携带后续字段补丁', () => {
    // 1. 删除后撤销（remove -> rateLimited -> add ACK）：不得重发旧 remove
    {
      const { session, send } = setupConnectedEditor();
      session.sendLocalOp({ kind: 'remove-objects', ids: ['ho-1'] });
      const removeFrame = send.mock.lastCall![0];
      if (removeFrame.type !== 'op') throw new Error('expected remove op');
      session['handleServerMessage']({
        type: 'error',
        opId: removeFrame.opId,
        message: 'rate limited',
        rateLimited: true,
      });
      vi.advanceTimersByTime(70);
      session.sendLocalOp({ kind: 'add-objects', objects: [makeCircle('ho-1', 1000, 100, 100)] });
      const undoAddFrame = send.mock.lastCall![0];
      if (undoAddFrame.type !== 'op') throw new Error('expected undo add op');
      session['handleServerMessage']({
        type: 'op',
        opId: undoAddFrame.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 2,
        op: undoAddFrame.op,
      });
      vi.advanceTimersByTime(1000);
      expect(send).toHaveBeenCalledTimes(2);
      expect(session['hostMapSnapshot']!.beatmap.hitObjects.map((o) => o.id)).toEqual(['ho-1']);
      expect(session['hasPendingLocalOps']()).toBe(false);
      session.dispose();
    }

    // 2. 新增后撤销（add -> rateLimited -> remove ACK）：不得重发旧 add
    {
      const { session, send } = setupConnectedEditor();
      session.sendLocalOp({ kind: 'add-objects', objects: [makeCircle('ho-2', 2000, 160, 160)] });
      const addFrame = send.mock.lastCall![0];
      if (addFrame.type !== 'op') throw new Error('expected add op');
      session['handleServerMessage']({
        type: 'error',
        opId: addFrame.opId,
        message: 'rate limited',
        rateLimited: true,
      });
      vi.advanceTimersByTime(70);
      session.sendLocalOp({ kind: 'remove-objects', ids: ['ho-2'] });
      const undoRemoveFrame = send.mock.lastCall![0];
      if (undoRemoveFrame.type !== 'op') throw new Error('expected undo remove op');
      session['handleServerMessage']({
        type: 'op',
        opId: undoRemoveFrame.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 2,
        op: undoRemoveFrame.op,
      });
      vi.advanceTimersByTime(1000);
      expect(send).toHaveBeenCalledTimes(2);
      expect(session['hostMapSnapshot']!.beatmap.hitObjects.map((o) => o.id)).toEqual(['ho-1']);
      expect(session['hasPendingLocalOps']()).toBe(false);
      session.dispose();
    }

    // 3. 新增被限流后移动坐标（add -> rateLimited -> patch x=240 ACK）：重发 add 携带最新坐标
    {
      const { session, send } = setupConnectedEditor();
      session.sendLocalOp({ kind: 'add-objects', objects: [makeCircle('ho-3', 2000, 160, 160)] });
      const addFrame = send.mock.lastCall![0];
      if (addFrame.type !== 'op') throw new Error('expected add op');
      session['handleServerMessage']({
        type: 'error',
        opId: addFrame.opId,
        message: 'rate limited',
        rateLimited: true,
      });
      vi.advanceTimersByTime(70);
      session.sendLocalOp({ kind: 'patch-objects', patches: [{ id: 'ho-3', x: 240 }] });
      const patchFrame = send.mock.lastCall![0];
      if (patchFrame.type !== 'op') throw new Error('expected patch op');
      session['handleServerMessage']({
        type: 'op',
        opId: patchFrame.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 2,
        op: patchFrame.op,
      });
      vi.advanceTimersByTime(1000);
      expect(send).toHaveBeenCalledTimes(3);
      const retryAdd = send.mock.lastCall![0];
      if (retryAdd.type !== 'op' || retryAdd.op.kind !== 'add-objects') {
        throw new Error('expected retried add-objects');
      }
      expect(retryAdd.op.objects[0]!.x).toBe(240);
      session.dispose();
    }
  });

  it('P1-W6-01: 同时间戳双绿线连续撤销时，限流 add 升级携带后续无 slot update 仍保留原 slot 顺序，且跨时间移动不继承旧 slot', () => {
    const row = (id: string, time: number, volume: number) => ({
      id,
      time,
      beatLength: -100,
      meter: 4,
      sampleSet: 'normal' as const,
      sampleIndex: 0,
      volume,
      uninherited: false,
      effects: 0,
    });

    // 1. 同时间戳双绿线 A(vol=80, slot 0) + B(vol=60, slot 1)：
    //    编辑 A->30 (ACK) -> 删除 A (ACK) -> Undo#1 add A(30, slot:0) (rateLimited) -> Undo#2 update A(80, 无 slot) (ACK)
    //    退避重试必须保留 slot:0，最终顺序仍为 [A(80), B(60)]（末尾 B 胜出 vol=60）。
    {
      const { session, send } = setupConnectedEditor();
      session['hostMapSnapshot']!.beatmap.timingPoints = [
        row('tp-a', 1000, 80),
        row('tp-b', 1000, 60),
      ];

      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { update: [{ id: 'tp-a', after: row('tp-a', 1000, 30) }] },
      });
      const editFrame = send.mock.lastCall![0];
      if (editFrame.type !== 'op') throw new Error('expected edit op');
      session['handleServerMessage']({
        type: 'op',
        opId: editFrame.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 2,
        op: editFrame.op,
      });

      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { remove: ['tp-a'] },
      });
      const delFrame = send.mock.lastCall![0];
      if (delFrame.type !== 'op') throw new Error('expected delete op');
      session['handleServerMessage']({
        type: 'op',
        opId: delFrame.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 3,
        op: delFrame.op,
      });

      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { add: [{ ...row('tp-a', 1000, 30), slot: 0 }] },
      });
      const undoAddFrame = send.mock.lastCall![0];
      if (undoAddFrame.type !== 'op') throw new Error('expected undo add op');
      session['handleServerMessage']({
        type: 'error',
        opId: undoAddFrame.opId,
        message: 'rate limited',
        rateLimited: true,
      });

      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { update: [{ id: 'tp-a', after: row('tp-a', 1000, 80) }] },
      });
      const undoUpdateFrame = send.mock.lastCall![0];
      if (undoUpdateFrame.type !== 'op') throw new Error('expected undo update op');
      session['handleServerMessage']({
        type: 'op',
        opId: undoUpdateFrame.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 4,
        op: undoUpdateFrame.op,
      });

      vi.advanceTimersByTime(1000);
      const retryFrame = send.mock.lastCall![0];
      if (retryFrame.type !== 'op' || retryFrame.op.kind !== 'patch-timing-points') {
        throw new Error('expected retried add timing op');
      }
      expect(retryFrame.op.patch.add).toHaveLength(1);
      expect(retryFrame.op.patch.add![0]!.id).toBe('tp-a');
      expect(retryFrame.op.patch.add![0]!.volume).toBe(80);
      expect(retryFrame.op.patch.add![0]!.slot).toBe(0);

      session['handleServerMessage']({
        type: 'op',
        opId: retryFrame.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 5,
        op: retryFrame.op,
      });
      expect(session['hostMapSnapshot']!.beatmap.timingPoints.map((r) => [r.id, r.volume])).toEqual([
        ['tp-a', 80],
        ['tp-b', 60],
      ]);
      expect(session['hasPendingLocalOps']()).toBe(false);
      session.dispose();
    }

    // 2. 跨时间移动（time 1000 -> 2000）不得错误继承旧时间戳上的 slot
    {
      const { session, send } = setupConnectedEditor();
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { add: [{ ...row('tp-move', 1000, 30), slot: 0 }] },
      });
      const addFrame = send.mock.lastCall![0];
      if (addFrame.type !== 'op') throw new Error('expected add op');
      session['handleServerMessage']({
        type: 'error',
        opId: addFrame.opId,
        message: 'rate limited',
        rateLimited: true,
      });

      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { update: [{ id: 'tp-move', after: row('tp-move', 2000, 80) }] },
      });
      const moveFrame = send.mock.lastCall![0];
      if (moveFrame.type !== 'op') throw new Error('expected move op');
      session['handleServerMessage']({
        type: 'op',
        opId: moveFrame.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 2,
        op: moveFrame.op,
      });

      vi.advanceTimersByTime(1000);
      const retryFrame = send.mock.lastCall![0];
      if (retryFrame.type !== 'op' || retryFrame.op.kind !== 'patch-timing-points') {
        throw new Error('expected retried move timing op');
      }
      expect(retryFrame.op.patch.add![0]!.time).toBe(2000);
      expect(retryFrame.op.patch.add![0]!.volume).toBe(80);
      expect(retryFrame.op.patch.add![0]!.slot).toBeUndefined();
      session.dispose();
    }
  });

  it('P1-W7-01 & P1-W7-02: 移动后连续撤销（早/迟限流）保留 slot，同刻三绿线连续撤销重算重试 slot', () => {
    const row = (id: string, time: number, volume: number) => ({
      id,
      time,
      beatLength: -100,
      meter: 4,
      sampleSet: 'normal' as const,
      sampleIndex: 0,
      volume,
      uninherited: false,
      effects: 0,
    });

    // 1. P1-W7-01: 移动时间点后连续撤销（早到 & 迟到限流）
    for (const lateReject of [false, true]) {
      const { session, send } = setupConnectedEditor();
      session['hostMapSnapshot']!.beatmap.timingPoints = [
        row('tp-a', 1000, 80),
        row('tp-b', 1000, 60),
      ];

      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { update: [{ id: 'tp-a', after: row('tp-a', 1000, 30) }] },
      });
      const editFrame = send.mock.lastCall![0];
      if (editFrame.type !== 'op') throw new Error('expected edit op');
      session['handleServerMessage']({
        type: 'op',
        opId: editFrame.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 2,
        op: editFrame.op,
      });

      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { update: [{ id: 'tp-a', after: row('tp-a', 2000, 30) }] },
      });
      const moveFrame = send.mock.lastCall![0];
      if (moveFrame.type !== 'op') throw new Error('expected move op');
      session['handleServerMessage']({
        type: 'op',
        opId: moveFrame.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 3,
        op: moveFrame.op,
      });

      // Undo#1: 移回 1000ms 带 slot:0 -> 限流
      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { update: [{ id: 'tp-a', after: row('tp-a', 1000, 30), slot: 0 }] },
      });
      const undoMoveFrame = send.mock.lastCall![0];
      if (undoMoveFrame.type !== 'op') throw new Error('expected undo move op');
      if (!lateReject) {
        session['handleServerMessage']({
          type: 'error',
          opId: undoMoveFrame.opId,
          message: 'rate limited',
          rateLimited: true,
        });
      }

      // Undo#2: 恢复音量 80（无 slot）
      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { update: [{ id: 'tp-a', after: row('tp-a', 1000, 80) }] },
      });
      const undoVolFrame = send.mock.lastCall![0];
      if (undoVolFrame.type !== 'op' || undoVolFrame.op.kind !== 'patch-timing-points') {
        throw new Error('expected undo vol op');
      }
      expect(undoVolFrame.op.patch.update?.[0]?.slot).toBe(0);

      if (lateReject) {
        session['handleServerMessage']({
          type: 'error',
          opId: undoMoveFrame.opId,
          message: 'rate limited',
          rateLimited: true,
        });
      }
      session['handleServerMessage']({
        type: 'op',
        opId: undoVolFrame.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 4,
        op: undoVolFrame.op,
      });

      vi.advanceTimersByTime(1000);
      expect(session['hostMapSnapshot']!.beatmap.timingPoints.map((r) => [r.id, r.volume])).toEqual([
        ['tp-a', 80],
        ['tp-b', 60],
      ]);
      expect(session['hasPendingLocalOps']()).toBe(false);
      session.dispose();
    }

    // 2. P1-W7-02: 同时间戳三条绿线 A(80), B(60), C(40) 删除 A/C 后双撤销（早到 & 迟到限流）
    for (const lateReject of [false, true]) {
      const { session, send } = setupConnectedEditor();
      session['hostMapSnapshot']!.beatmap.timingPoints = [
        row('tp-a', 1000, 80),
        row('tp-b', 1000, 60),
        row('tp-c', 1000, 40),
      ];

      session.sendLocalOp({ kind: 'patch-timing-points', patch: { remove: ['tp-a'] } });
      const delA = send.mock.lastCall![0];
      if (delA.type !== 'op') throw new Error('expected delA');
      session['handleServerMessage']({
        type: 'op',
        opId: delA.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 2,
        op: delA.op,
      });

      vi.advanceTimersByTime(70);
      session.sendLocalOp({ kind: 'patch-timing-points', patch: { remove: ['tp-c'] } });
      const delC = send.mock.lastCall![0];
      if (delC.type !== 'op') throw new Error('expected delC');
      session['handleServerMessage']({
        type: 'op',
        opId: delC.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 3,
        op: delC.op,
      });

      // Undo#1: 恢复 C 带 slot:1 -> 限流
      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { add: [{ ...row('tp-c', 1000, 40), slot: 1 }] },
      });
      const undoC = send.mock.lastCall![0];
      if (undoC.type !== 'op') throw new Error('expected undoC');
      if (!lateReject) {
        session['handleServerMessage']({
          type: 'error',
          opId: undoC.opId,
          message: 'rate limited',
          rateLimited: true,
        });
      }

      // Undo#2: 恢复 A 带 slot:0 -> ACK
      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { add: [{ ...row('tp-a', 1000, 80), slot: 0 }] },
      });
      const undoA = send.mock.lastCall![0];
      if (undoA.type !== 'op') throw new Error('expected undoA');
      if (lateReject) {
        session['handleServerMessage']({
          type: 'error',
          opId: undoC.opId,
          message: 'rate limited',
          rateLimited: true,
        });
      }
      session['handleServerMessage']({
        type: 'op',
        opId: undoA.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 4,
        op: undoA.op,
      });

      // C 退避重试必须依据当前本地顺序重算为 slot:2
      vi.advanceTimersByTime(1000);
      const retryC = send.mock.lastCall![0];
      if (retryC.type !== 'op' || retryC.op.kind !== 'patch-timing-points') {
        throw new Error('expected retryC');
      }
      expect(retryC.op.patch.add?.[0]?.id).toBe('tp-c');
      expect(retryC.op.patch.add?.[0]?.slot).toBe(2);

      session['handleServerMessage']({
        type: 'op',
        opId: retryC.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 5,
        op: retryC.op,
      });
      expect(session['hostMapSnapshot']!.beatmap.timingPoints.map((r) => [r.id, r.volume])).toEqual([
        ['tp-a', 80],
        ['tp-b', 60],
        ['tp-c', 40],
      ]);
      expect(session['hasPendingLocalOps']()).toBe(false);
      session.dispose();
    }
  });

  it('P1-W8-01 & P1-W8-02: 限流重试合并立发与非房主重连 UI 投影均重算同刻 slot', () => {
    const row = (id: string, time: number, volume: number) => ({
      id,
      time,
      beatLength: -100,
      meter: 4,
      sampleSet: 'normal' as const,
      sampleIndex: 0,
      volume,
      uninherited: false,
      effects: 0,
    });

    // 1. P1-W8-01: 三绿线 A/B/C 移走 A->3000、C->2000 后撤销 C(slot:1) 限流，120ms 后撤销 A(slot:0) 合并立发，C 须重算为 slot:2
    {
      const { session, send } = setupConnectedEditor();
      session['hostMapSnapshot']!.beatmap.timingPoints = [
        row('tp-a', 1000, 80),
        row('tp-b', 1000, 60),
        row('tp-c', 1000, 40),
      ];
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { update: [{ id: 'tp-a', after: row('tp-a', 3000, 80) }] },
      });
      const moveA = send.mock.lastCall![0];
      if (moveA.type !== 'op') throw new Error('expected moveA');
      session['handleServerMessage']({
        type: 'op',
        opId: moveA.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 2,
        op: moveA.op,
      });

      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { update: [{ id: 'tp-c', after: row('tp-c', 2000, 40) }] },
      });
      const moveC = send.mock.lastCall![0];
      if (moveC.type !== 'op') throw new Error('expected moveC');
      session['handleServerMessage']({
        type: 'op',
        opId: moveC.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 3,
        op: moveC.op,
      });

      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { update: [{ id: 'tp-c', after: row('tp-c', 1000, 40), slot: 1 }] },
      });
      const undoC = send.mock.lastCall![0];
      if (undoC.type !== 'op') throw new Error('expected undoC');
      session['handleServerMessage']({
        type: 'error',
        opId: undoC.opId,
        message: 'rate limited',
        rateLimited: true,
      });

      // 120ms 后撤销 A：合并待重试的 C 与新操作 A 并立即发送，C 必须带 slot:2
      vi.advanceTimersByTime(120);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { update: [{ id: 'tp-a', after: row('tp-a', 1000, 80), slot: 0 }] },
      });
      const merged = send.mock.lastCall![0];
      if (merged.type !== 'op' || merged.op.kind !== 'patch-timing-points') {
        throw new Error('expected merged timing op');
      }
      const byId = new Map((merged.op.patch.update ?? []).map((u) => [u.id, u.slot]));
      expect(byId.get('tp-a')).toBe(0);
      expect(byId.get('tp-c')).toBe(2);

      session['handleServerMessage']({
        type: 'op',
        opId: merged.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 4,
        op: merged.op,
      });
      expect(session['hostMapSnapshot']!.beatmap.timingPoints.map((r) => [r.id, r.volume])).toEqual([
        ['tp-a', 80],
        ['tp-b', 60],
        ['tp-c', 40],
      ]);
      expect(session['hasPendingLocalOps']()).toBe(false);
      session.dispose();
    }

    // 2. P1-W8-02: 非房主协作者三绿线撤销 C 限流 + A 已确认后断线重连，UI 投影与服务端补发均为 [A, B, C]
    {
      const { session, send, onRemoteMapSnapshot } = setupConnectedEditor({ isHost: false });
      session['hostMapSnapshot']!.beatmap.timingPoints = [
        row('tp-a', 1000, 80),
        row('tp-b', 1000, 60),
        row('tp-c', 1000, 40),
      ];

      session.sendLocalOp({ kind: 'patch-timing-points', patch: { remove: ['tp-a'] } });
      const delA = send.mock.lastCall![0];
      if (delA.type !== 'op') throw new Error('expected delA');
      session['handleServerMessage']({
        type: 'op',
        opId: delA.opId,
        mapId: 'map-1',
        actorId: 'collab',
        rev: 2,
        op: delA.op,
      });

      vi.advanceTimersByTime(70);
      session.sendLocalOp({ kind: 'patch-timing-points', patch: { remove: ['tp-c'] } });
      const delC = send.mock.lastCall![0];
      if (delC.type !== 'op') throw new Error('expected delC');
      session['handleServerMessage']({
        type: 'op',
        opId: delC.opId,
        mapId: 'map-1',
        actorId: 'collab',
        rev: 3,
        op: delC.op,
      });

      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { add: [{ ...row('tp-c', 1000, 40), slot: 1 }] },
      });
      const undoC = send.mock.lastCall![0];
      if (undoC.type !== 'op') throw new Error('expected undoC');
      session['handleServerMessage']({
        type: 'error',
        opId: undoC.opId,
        message: 'rate limited',
        rateLimited: true,
      });

      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { add: [{ ...row('tp-a', 1000, 80), slot: 0 }] },
      });
      const undoA = send.mock.lastCall![0];
      if (undoA.type !== 'op') throw new Error('expected undoA');
      session['handleServerMessage']({
        type: 'op',
        opId: undoA.opId,
        mapId: 'map-1',
        actorId: 'collab',
        rev: 4,
        op: undoA.op,
      });

      // 断线暂存后重连：welcome 携带服务端 [A, B]
      LiveSession.prototype['scheduleReconnect'].call(session, false);
      vi.advanceTimersByTime(500);
      session['handleServerMessage']({
        type: 'welcome',
        code: 'room1',
        editToken: 'tok',
        self: session.getSnapshot().self!,
        participants: [],
        room: session.getSnapshot().room!,
        map: structuredClone(session['hostMapSnapshot']!),
        snapshotAck: true,
      });

      expect(onRemoteMapSnapshot).toHaveBeenCalledTimes(1);
      expect(
        onRemoteMapSnapshot.mock.calls[0]![0].beatmap.timingPoints.map((r: { id?: string; volume: number }) => [
          r.id,
          r.volume,
        ]),
      ).toEqual([
        ['tp-a', 80],
        ['tp-b', 60],
        ['tp-c', 40],
      ]);

      const replayedC = send.mock.lastCall![0];
      if (replayedC.type !== 'op' || replayedC.op.kind !== 'patch-timing-points') {
        throw new Error('expected replayed C op');
      }
      expect(replayedC.op.patch.add?.[0]?.id).toBe('tp-c');
      expect(replayedC.op.patch.add?.[0]?.slot).toBe(2);

      session['handleServerMessage']({
        type: 'op',
        opId: replayedC.opId,
        mapId: 'map-1',
        actorId: 'collab',
        rev: 5,
        op: replayedC.op,
      });
      expect(session['hostMapSnapshot']!.beatmap.timingPoints.map((r) => [r.id, r.volume])).toEqual([
        ['tp-a', 80],
        ['tp-b', 60],
        ['tp-c', 40],
      ]);
      expect(session['hasPendingLocalOps']()).toBe(false);
      session.dispose();
    }
  });

  it('P1-W9-01: 退避期间远端同组删除触发重新投影时，待重试操作先过滤与升级，不回写旧值或复活已删行', () => {
    const row = (id: string, time: number, volume: number) => ({
      id,
      time,
      beatLength: -100,
      meter: 4,
      sampleSet: 'normal' as const,
      sampleIndex: 0,
      volume,
      uninherited: false,
      effects: 0,
    });

    for (const mode of ['upgraded', 'removed'] as const) {
      const { session, send, onReconciledBeatmap } = setupConnectedEditor();
      session['hostMapSnapshot']!.beatmap.timingPoints = [
        row('tp-a', 1000, 80),
        row('tp-b', 1000, 60),
      ];

      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { update: [{ id: 'tp-a', after: row('tp-a', 1000, 30) }] },
      });
      const editA = send.mock.lastCall![0];
      if (editA.type !== 'op') throw new Error('expected editA');
      session['handleServerMessage']({
        type: 'op',
        opId: editA.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 2,
        op: editA.op,
      });

      vi.advanceTimersByTime(70);
      session.sendLocalOp({ kind: 'patch-timing-points', patch: { remove: ['tp-a'] } });
      const delA = send.mock.lastCall![0];
      if (delA.type !== 'op') throw new Error('expected delA');
      session['handleServerMessage']({
        type: 'op',
        opId: delA.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 3,
        op: delA.op,
      });

      // Undo#1: add A(30, slot:0) -> 早到限流
      vi.advanceTimersByTime(70);
      session.sendLocalOp({
        kind: 'patch-timing-points',
        patch: { add: [{ ...row('tp-a', 1000, 30), slot: 0 }] },
      });
      const undoAdd = send.mock.lastCall![0];
      if (undoAdd.type !== 'op') throw new Error('expected undoAdd');
      session['handleServerMessage']({
        type: 'error',
        opId: undoAdd.opId,
        message: 'rate limited',
        rateLimited: true,
      });

      // 第二步：升级 A 到 80 或再次删除 A，并收到确认
      vi.advanceTimersByTime(70);
      if (mode === 'upgraded') {
        session.sendLocalOp({
          kind: 'patch-timing-points',
          patch: { update: [{ id: 'tp-a', after: row('tp-a', 1000, 80) }] },
        });
      } else {
        session.sendLocalOp({ kind: 'patch-timing-points', patch: { remove: ['tp-a'] } });
      }
      const secondOp = send.mock.lastCall![0];
      if (secondOp.type !== 'op') throw new Error('expected secondOp');
      session['handleServerMessage']({
        type: 'op',
        opId: secondOp.opId,
        mapId: 'map-1',
        actorId: 'host',
        rev: 4,
        op: secondOp.op,
      });

      // 退避期远端协作者删除 B，触发 renderReconciledBeatmap
      vi.advanceTimersByTime(10);
      session['handleServerMessage']({
        type: 'op',
        opId: 'op_peer_del_b',
        mapId: 'map-1',
        actorId: 'peer',
        rev: 5,
        op: { kind: 'patch-timing-points', patch: { remove: ['tp-b'] } },
      });

      if (mode === 'upgraded') {
        expect(onReconciledBeatmap).toHaveBeenCalledTimes(1);
        expect(
          onReconciledBeatmap.mock.calls[0]![0].timingPoints.map((r: { id?: string; volume: number }) => [
            r.id,
            r.volume,
          ]),
        ).toEqual([['tp-a', 80]]);
      } else {
        // 被覆盖的旧重试已过滤，不会触发冲突重投影复活 tp-a
        expect(onReconciledBeatmap).not.toHaveBeenCalled();
      }

      // 退避结束
      vi.advanceTimersByTime(1000);
      if (mode === 'upgraded') {
        const retryA = send.mock.lastCall![0];
        if (retryA.type !== 'op') throw new Error('expected retryA');
        session['handleServerMessage']({
          type: 'op',
          opId: retryA.opId,
          mapId: 'map-1',
          actorId: 'host',
          rev: 6,
          op: retryA.op,
        });
        expect(session['hostMapSnapshot']!.beatmap.timingPoints.map((r) => [r.id, r.volume])).toEqual([
          ['tp-a', 80],
        ]);
      } else {
        expect(session['hostMapSnapshot']!.beatmap.timingPoints).toEqual([]);
      }
      expect(session['hasPendingLocalOps']()).toBe(false);
      session.dispose();
    }
  });
});
