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
