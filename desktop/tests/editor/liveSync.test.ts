import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData, type HitCircle } from '@/editor/beatmap/types';
import { LiveSession } from '@/editor/live/liveSession';
import { defaultHitSample, defaultHitSound } from '@/editor/objects/hitObject';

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

    session.sendLocalOp(makeVolumeOp(1));
    expect(send).toHaveBeenCalledTimes(1);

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

    session.sendLocalOp({ kind: 'patch-bookmarks', add: [1234] });
    const types = send.mock.calls.map(([f]) => (f.type === 'op' ? f.op.kind : f.type));
    expect(types).toEqual(['patch-objects', 'patch-objects', 'patch-bookmarks']);
    const flushed = send.mock.calls[1][0];
    expect(flushed.type === 'op' && flushed.op.kind === 'patch-objects' ? flushed.op.patches[0].x : null).toBe(150);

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

    session['handleServerMessage']({
      type: 'error',
      opId: firstFrame.opId,
      message: '协同操作过于频繁，请稍后再试',
      rateLimited: true,
    });
    expect(closeWs).not.toHaveBeenCalled();
    expect(scheduleReconnect).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(250);
    expect(send).toHaveBeenCalledTimes(2);
    const retry1 = send.mock.lastCall![0];
    if (retry1.type !== 'op') throw new Error('expected retry 1 op');
    expect(retry1.opId).not.toBe(firstFrame.opId);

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
    const makeOp = (volume: number) => ({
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

    session.sendLocalOp(makeOp(30));
    const frame30 = send.mock.lastCall![0];
    if (frame30.type !== 'op') throw new Error('expected op 30');

    vi.advanceTimersByTime(50);
    session.sendLocalOp(makeOp(80));
    const frame80 = send.mock.lastCall![0];
    if (frame80.type !== 'op') throw new Error('expected op 80');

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

    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(session['hostMapSnapshot']!.beatmap.timingPoints[0]!.volume).toBe(80);
    session.dispose();
  });

  it('P1-R2: 合并缓冲期断线时保留尚未发出的 trailing 操作并在重连 welcome 后补发', () => {
    const { session, send } = setupConnectedEditor();
    const makeOp = (volume: number) => ({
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

    vi.advanceTimersByTime(17);
    session.sendLocalOp(makeOp(80));
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5);
    LiveSession.prototype['scheduleReconnect'].call(session, true);
    vi.advanceTimersByTime(500);
    expect(session['hasPendingLocalOps']()).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);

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
    const makeTpOp = (volume: number) => ({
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
      const makeTpOp = (volume: number) => ({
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

    session.sendLocalOp({
      kind: 'patch-timing-points',
      patch: {
        add: [row('tp-2', 2000, 30)],
        update: [{ id: 'tp-1', after: row('tp-1', 1000, 30) }],
      },
    });
    const frame1 = send.mock.lastCall![0];
    if (frame1.type !== 'op') throw new Error('expected op 1');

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
        expect(onReconciledBeatmap).not.toHaveBeenCalled();
      }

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
