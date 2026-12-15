import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { LiveSession, type LiveSessionCallbacks } from '@/editor/live/liveSession';
import { DEFAULT_ICE_SERVERS, LiveRtcMesh } from '@/editor/live/rtcMesh';
import { applyLiveOpToData, liveOpsConflict, type LiveAtomicOp, type LiveIceServer, type LiveParticipant, type LiveServerToClientMessage } from '@/editor/live/protocol';
import { createCircle } from '@/editor/objects/hitObject';

class MockDataChannel {
  readyState: RTCDataChannelState = 'open';
  bufferedAmount = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  sent: string[] = [];

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 'closed';
  }

  triggerOpen(): void {
    this.readyState = 'open';
    this.onopen?.();
  }
}

class MockPeerConnection {
  static instances: MockPeerConnection[] = [];
  static lastConfig: RTCConfiguration | undefined;

  config: RTCConfiguration | undefined;
  connectionState: RTCPeerConnectionState = 'connected';
  onicecandidate: ((ev: { candidate: null }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((ev: { channel: MockDataChannel }) => void) | null = null;
  channels: MockDataChannel[] = [];

  constructor(config?: RTCConfiguration) {
    this.config = config;
    MockPeerConnection.lastConfig = config;
    MockPeerConnection.instances.push(this);
  }

  createDataChannel(): MockDataChannel {
    const dc = new MockDataChannel();
    this.channels.push(dc);
    return dc;
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: 'v=0-mock-offer' };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'answer', sdp: 'v=0-mock-answer' };
  }

  async setLocalDescription(): Promise<void> {}
  async setRemoteDescription(): Promise<void> {}
  async addIceCandidate(): Promise<void> {}

  close(): void {
    this.connectionState = 'closed';
  }
}

class MockWebSocket {
  static readonly OPEN = 1;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  url: string;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  receive(msg: LiveServerToClientMessage): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

function makeParticipant(overrides: Partial<LiveParticipant> & { clientId: string }): LiveParticipant {
  return {
    username: overrides.clientId,
    color: '#ff66ab',
    isHost: false,
    isGuest: true,
    osuId: null,
    canEdit: false,
    timeMs: 0,
    isPlaying: false,
    rate: 1,
    followClientId: null,
    ...overrides,
  };
}

function makeCallbacks(): LiveSessionCallbacks {
  return {
    onRemoteMapSnapshot: vi.fn(),
    onRemoteOp: vi.fn(),
    onRemoteAudio: vi.fn(),
    onRemoteBackground: vi.fn(),
    onRemoteEmbeddedSample: vi.fn(),
    onFollowPlaybackSync: vi.fn(() => true),
    onReadOnlyChange: vi.fn(),
    onToast: vi.fn(),
  };
}

describe('LiveSession & LiveRtcMesh performance optimizations', () => {
  let nowMs = 1000;
  const origWebSocket = globalThis.WebSocket;
  const origRtc = globalThis.RTCPeerConnection;
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;

  beforeEach(() => {
    nowMs = 1000;
    MockPeerConnection.instances = [];
    MockPeerConnection.lastConfig = undefined;
    MockWebSocket.instances = [];

    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWebSocket;
    (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = MockPeerConnection;
    if (typeof globalThis.window === 'undefined') {
      (globalThis as unknown as { window: unknown }).window = {
        location: { origin: 'https://hitsoundbox.com' },
        localStorage: { getItem: () => null, setItem: () => {} },
        setInterval: globalThis.setInterval.bind(globalThis),
        clearInterval: globalThis.clearInterval.bind(globalThis),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      };
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWebSocket;
    (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = origRtc;
    globalThis.fetch = origFetch;
    if (origWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
  });

  async function editableRoom(isHost: boolean) {
    const self = makeParticipant({ clientId: 'actor', isHost, canEdit: true });
    const snapshot = {
      mapId: 'current', rev: 1, beatmap: createEmptyBeatmapData(), formatVersion: 14,
      sampleMap: {}, assets: { audio: null, background: null, embeddedSamples: {} },
    };
    const callbacks = makeCallbacks();
    let editor = structuredClone(snapshot.beatmap);
    callbacks.onReconciledBeatmap = data => { editor = data; };
    callbacks.onRemoteOp = op => applyLiveOpToData(editor, snapshot.assets, op);
    const session = new LiveSession(callbacks);
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      code: 'abc123', wsUrl: 'wss://hitsoundbox.com/ws', shareUrl: 'https://hitsoundbox.com/l/abc123', self,
    }) }) as unknown as typeof fetch;
    if (isHost) await session.startHosting(snapshot, { audio: null, background: null, embeddedSamples: [] });
    else await session.joinRoom('abc123');
    const ws = MockWebSocket.instances[0];
    const welcome: LiveServerToClientMessage = { type: 'welcome', snapshotAck: true, code: 'abc123', self, participants: [self], map: snapshot, editToken: 'ok',
      room: { hostClientId: 'host', hostUsername: 'host', hostConnected: true, hostGraceUntil: null, allowAllEdit: true, allowViewerDraw: true },
    };
    ws.receive(welcome);
    if (isHost) ws.receive({ type: 'map-snapshot-ack', mapId: snapshot.mapId, rev: 1 });
    vi.mocked(callbacks.onRemoteMapSnapshot).mockClear();
    const edit = (op: LiveAtomicOp): string => {
      applyLiveOpToData(editor, snapshot.assets, op);
      session.sendLocalOp(op);
      return JSON.parse(ws.sent.at(-1)!).opId as string;
    };
    return { self, snapshot, callbacks, session, ws, welcome, edit, getEditor: () => editor };
  }

  it.each([true, false])('replays outstanding edits in server order after concurrent writes (host=%s)', async isHost => {
    const { self, session, ws, edit, getEditor } = await editableRoom(isHost);
    const first: LiveAtomicOp = { kind: 'set-bookmarks', bookmarks: [10] };
    const last: LiveAtomicOp = { kind: 'set-bookmarks', bookmarks: [30] };
    const a = edit(first);
    const b = edit(last);
    ws.receive({ type: 'op', actorId: 'other', mapId: 'current', rev: 2, opId: 'other', op: { kind: 'set-bookmarks', bookmarks: [20] } });
    ws.receive({ type: 'op', actorId: self.clientId, mapId: 'current', rev: 3, opId: a, op: first });
    expect(getEditor().editor.bookmarks).toEqual([30]);
    ws.receive({ type: 'op', actorId: self.clientId, mapId: 'current', rev: 4, opId: b, op: last });
    expect(getEditor().editor.bookmarks).toEqual([30]);
    session.dispose();
  });

  async function reconnect(ws: MockWebSocket, trigger?: () => void) {
    const timer = vi.spyOn(window, 'setTimeout');
    if (trigger) trigger();
    else (ws.onclose as unknown as (ev: CloseEvent) => void)({ code: 1006, reason: '' } as CloseEvent);
    const index = timer.mock.calls.findIndex(([, delay]) => delay === 800);
    const retry = timer.mock.calls[index][0] as () => void;
    window.clearTimeout(timer.mock.results[index].value);
    timer.mockRestore();
    retry();
    await vi.waitFor(() => expect(MockWebSocket.instances).toHaveLength(2));
    return MockWebSocket.instances[1];
  }

  it.each([true, false])('makes the editor read-only until reconnect welcome (host=%s)', async isHost => {
    const { session, callbacks, ws, welcome } = await editableRoom(isHost);
    const next = await reconnect(ws);
    expect(session.getSnapshot().phase).toBe('reconnecting');
    expect(session.canEdit).toBe(false);
    expect(callbacks.onReadOnlyChange).toHaveBeenLastCalledWith(true);
    next.receive(welcome);
    expect(session.canEdit).toBe(true);
    expect(callbacks.onReadOnlyChange).toHaveBeenLastCalledWith(false);
    session.dispose();
  });

  it('isolates the new project from delayed rejections, remote ops and reconnect during collection', async () => {
    const { session, callbacks, ws, snapshot, welcome, edit } = await editableRoom(true);
    const op = { kind: 'set-bookmarks' as const, bookmarks: [42] };
    const opId = edit(op);
    const reset = vi.spyOn(callbacks, 'onReconciledBeatmap');
    const remote = vi.spyOn(callbacks, 'onRemoteOp');
    session.beginHostMapSwitch();
    ws.receive({ type: 'error', opId, message: 'old', authoritativeMap: snapshot });
    ws.receive({ type: 'op', actorId: 'peer', mapId: 'current', rev: 2, opId: 'old', op });
    const sent = ws.sent.length;
    session.sendLocalOp(op);
    expect(ws.sent).toHaveLength(sent);
    const next = await reconnect(ws);
    next.receive(welcome);
    expect(reset).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();
    expect(callbacks.onRemoteMapSnapshot).not.toHaveBeenCalled();
    session.syncHostMapSwitch({ ...snapshot, mapId: 'new' }, { audio: null, background: null, embeddedSamples: [] });
    next.receive({ type: 'map-snapshot-ack', mapId: 'new', rev: 1 });
    next.receive({ type: 'op', actorId: 'peer', mapId: 'new', rev: 2, opId: 'new', op });
    expect(remote).toHaveBeenCalledOnce();
    session.sendLocalOp(op);
    expect(JSON.parse(next.sent.at(-1)!)).toMatchObject({ type: 'op', mapId: 'new' });
    session.dispose();
  });

  it.each(['create', 'welcome'])('refreshes ordinary edits at %s in the same room', async stage => {
    const { session, snapshot, welcome } = await editableRoom(true);
    const assets = { audio: null, background: null, embeddedSamples: [] };
    let current = true;
    const refresh = vi.fn(() => {
      const latest = structuredClone(snapshot);
      latest.beatmap.metadata.title = 'latest';
      session.syncHostMapSwitch(latest, assets);
    });
    const start = session.startHosting(snapshot, assets, undefined, () => current, { isSameProject: () => true, refresh });
    if (stage === 'create') current = false;
    expect(await start).toBeTruthy();
    current = false;
    const socket = MockWebSocket.instances.at(-1)!;
    socket.receive(welcome);
    expect(session.isHost && session.isActive).toBe(true);
    expect(refresh).toHaveBeenCalledOnce();
    expect(socket.sent.map(line => JSON.parse(line)).filter(m => m.type === 'map-snapshot')
      .map(m => m.snapshot.beatmap.metadata.title)).toEqual(['latest']);
    session.dispose();
  });

  it.each([true, false])('applies unrelated remote edits without resetting undo (host=%s)', async isHost => {
    const { session, ws, edit, callbacks, getEditor, self } = await editableRoom(isHost);
    const reset = vi.spyOn(callbacks, 'onReconciledBeatmap');
    const local = { kind: 'set-bookmarks' as const, bookmarks: [123] };
    const opId = edit(local);
    ws.receive({ type: 'op', actorId: 'peer', mapId: 'current', rev: 2, opId: 'peer',
      op: { kind: 'set-background', background: 'peer.jpg' } });
    ws.receive({ type: 'op', actorId: self.clientId, mapId: 'current', rev: 3, opId, op: local });
    expect(getEditor().events.background).toBe('peer.jpg');
    expect(getEditor().editor.bookmarks).toEqual([123]);
    expect(reset).not.toHaveBeenCalled();
    session.dispose();
  });

  it('compares nested batches by object ID, normalized sample key and singleton section', () => {
    const sample = (key: string): LiveAtomicOp => ({ kind: 'set-sample-file', key, source: null });
    const remove = (id: string): LiveAtomicOp => ({ kind: 'remove-objects', ids: [id] });
    const batch: LiveAtomicOp = { kind: 'batch', ops: [sample('Kick'), { kind: 'batch', ops: [
      { kind: 'update-objects', objects: [createCircle({ id: 'a', time: 1, x: 1, y: 1 })] },
      { kind: 'replace-timing-points', timingPoints: [] },
    ] }] };
    expect(liveOpsConflict(batch, { kind: 'batch', ops: [sample('else'), remove('b')] })).toBe(false);
    expect(liveOpsConflict(remove('a'), batch)).toBe(true);
    expect(liveOpsConflict(batch, sample('kick'))).toBe(true);
    expect(liveOpsConflict(batch, { kind: 'replace-timing-points', timingPoints: [] })).toBe(true);
  });

  it('never resends an already sent host switch and reconciles newer server data in place', async () => {
    const { session, callbacks, ws, welcome, snapshot, getEditor } = await editableRoom(true);
    const switched = { ...snapshot, mapId: 'switched' };
    session.syncHostMapSwitch(switched, { audio: null, background: null, embeddedSamples: [] });
    const snapshots = (socket: MockWebSocket) => socket.sent.filter(line => JSON.parse(line).type === 'map-snapshot');
    expect(snapshots(ws)).toHaveLength(2);
    const next = await reconnect(ws);
    switched.rev = 4;
    switched.beatmap.editor.bookmarks = [40];
    next.receive({ ...welcome, map: switched });
    expect(snapshots(next)).toHaveLength(0);
    expect(getEditor().editor.bookmarks).toEqual([40]);
    expect(callbacks.onRemoteMapSnapshot).not.toHaveBeenCalled();
    session.dispose();
  });

  it('keeps the host project and stops collaboration if reconnect refers to a different map', async () => {
    const { session, callbacks, ws, welcome, snapshot } = await editableRoom(true);
    const next = await reconnect(ws);
    next.receive({ ...welcome, map: { ...snapshot, mapId: 'other' } });
    expect(session.getSnapshot().phase).toBe('closed');
    expect(callbacks.onRemoteMapSnapshot).not.toHaveBeenCalled();
    expect(callbacks.onToast).toHaveBeenCalledWith('error', expect.stringContaining('保留本地工程'));
    session.dispose();
  });

  it('adopts the confirmed host revision after disconnect, including uncertain echoes', async () => {
    const { session, callbacks, ws, welcome, snapshot, edit, getEditor } = await editableRoom(true);
    edit({ kind: 'set-bookmarks', bookmarks: [99] });
    const next = await reconnect(ws);
    snapshot.beatmap.editor.bookmarks = [42];
    next.receive({ ...welcome, map: { ...snapshot, rev: 3 } });
    expect(getEditor().editor.bookmarks).toEqual([42]);
    expect(callbacks.onToast).toHaveBeenCalledWith('warning', expect.stringContaining('未确认'));
    session.dispose();
  });

  it.each([true, false])('reconciles rejected edits and outstanding echoes without reloading the project (host=%s)', async isHost => {
    const { self, snapshot, callbacks, session, ws, edit, getEditor } = await editableRoom(isHost);
    const rejected = edit({ kind: 'batch', ops: [
      { kind: 'add-objects', objects: [createCircle({ id: 'refused', x: 1, y: 1, time: 1 })] },
      { kind: 'set-background', background: 'refused.jpg' },
    ] });
    const accepted: LiveAtomicOp = { kind: 'set-bookmarks', bookmarks: [10] };
    const next = edit(accepted);
    ws.receive({ type: 'error', message: 'limit', opId: rejected, authoritativeMap: snapshot });
    expect(getEditor().hitObjects).toHaveLength(0);
    expect(getEditor().events.background).toBeFalsy();
    expect(getEditor().editor.bookmarks).toEqual([10]);
    ws.receive({ type: 'op', actorId: 'other', mapId: 'current', rev: 2, opId: 'other-edit', op: { kind: 'set-bookmarks', bookmarks: [20] } });
    expect(getEditor().editor.bookmarks).toEqual([10]); // pending local change still overlays the confirmed edit
    ws.receive({ type: 'op', actorId: self.clientId, mapId: 'current', rev: 3, opId: next, op: accepted });
    expect(getEditor().editor.bookmarks).toEqual([10]);
    expect(callbacks.onRemoteMapSnapshot).not.toHaveBeenCalled();
    expect(session.canEdit).toBe(true);
    session.dispose();
  });

  it.each([true, false])('restores confirmed state when a legacy worker rejects without a snapshot (host=%s)', async isHost => {
    const { session, ws, edit, getEditor, welcome, snapshot, callbacks } = await editableRoom(isHost);
    const opId = edit({ kind: 'set-bookmarks', bookmarks: [99] });
    const next = await reconnect(ws, () => {
      ws.receive({ type: 'error', opId, message: '单次操作体积过大' });
      expect(getEditor().editor.bookmarks).toEqual([]);
      expect(session.canEdit).toBe(false);
      expect(session.getSnapshot().phase).toBe('reconnecting');
    });
    snapshot.beatmap.editor.bookmarks = [42];
    next.receive({ ...welcome, map: snapshot });
    expect(session.canEdit).toBe(true);
    if (isHost) expect(getEditor().editor.bookmarks).toEqual([42]);
    else expect(callbacks.onRemoteMapSnapshot).toHaveBeenCalledWith(expect.objectContaining({ beatmap: snapshot.beatmap }), expect.anything());
    session.dispose();
  });

  it('requests a fresh welcome on a revision gap instead of applying an incomplete log', async () => {
    const { session, ws, getEditor } = await editableRoom(true);
    ws.receive({ type: 'op', actorId: 'other', mapId: 'current', rev: 3, opId: 'gap', op: { kind: 'set-bookmarks', bookmarks: [30] } });
    expect(getEditor().editor.bookmarks).toEqual([]);
    expect(session.getSnapshot().phase).toBe('reconnecting');
    session.dispose();
  });

  it('resyncs an uncorrelated worker rejection but leaves pending edits alone on chat errors', async () => {
    const { session, ws, edit, getEditor } = await editableRoom(true);
    edit({ kind: 'set-bookmarks', bookmarks: [99] });
    ws.receive({ type: 'error', clientMsgId: 'chat', message: 'chat' });
    expect(getEditor().editor.bookmarks).toEqual([99]);
    ws.receive({ type: 'error', message: '消息体积超出限制' });
    expect(session.getSnapshot().phase).toBe('reconnecting');
    session.dispose();
  });

  it('rolls back a locally oversized timing op without sending an unidentifiable frame', async () => {
    const { session, ws, getEditor } = await editableRoom(true);
    const before = ws.sent.length;
    const timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal' as const, sampleIndex: 0,
      volume: 80, uninherited: true, effects: 0, raw: '谱'.repeat(600_000) }];
    getEditor().timingPoints = timingPoints;
    session.sendLocalOp({ kind: 'replace-timing-points', timingPoints });
    expect(ws.sent.length).toBe(before);
    expect(getEditor().timingPoints).toHaveLength(0);
    session.dispose();
  });

  it.each(['create', 'welcome'])('never sends a stale snapshot after waiting for %s', async stage => {
    const { session, snapshot, welcome } = await editableRoom(true);
    let current = true;
    const start = session.startHosting(snapshot, { audio: null, background: null, embeddedSamples: [] }, undefined, () => current);
    if (stage === 'create') current = false;
    const url = await start;
    if (stage === 'create') expect(url).toBeNull();
    else {
      current = false;
      const socket = MockWebSocket.instances.at(-1)!;
      socket.receive(welcome);
      expect(socket.sent.some(line => JSON.parse(line).type === 'map-snapshot')).toBe(false);
    }
    expect(session.isActive).toBe(false);
    session.dispose();
  });

  it('uses server-provided TURN iceServers and falls back to DEFAULT_ICE_SERVERS', () => {
    const customIce: LiveIceServer[] = [
      { urls: 'turn:turn.cloudflare.com:3478', username: 'u', credential: 'p' },
    ];
    const meshWithTurn = new LiveRtcMesh({
      isHost: true,
      selfClientId: 'host',
      iceServers: customIce,
      sendSignal: () => {},
      onMessage: () => {},
      onPeerStateChange: () => {},
    });
    meshWithTurn.connectToViewer('v1');
    expect(MockPeerConnection.lastConfig?.iceServers).toEqual(customIce);
    meshWithTurn.dispose();

    const meshDefault = new LiveRtcMesh({
      isHost: true,
      selfClientId: 'host',
      sendSignal: () => {},
      onMessage: () => {},
      onPeerStateChange: () => {},
    });
    meshDefault.connectToViewer('v2');
    expect(MockPeerConnection.lastConfig?.iceServers).toEqual(DEFAULT_ICE_SERVERS);
    meshDefault.dispose();
  });

  it('decouples host RTC fast channel (32ms) from WS fallback (180ms) when one viewer lacks WebRTC', async () => {
    const host = makeParticipant({ clientId: 'host', isHost: true, canEdit: true });
    const v1 = makeParticipant({ clientId: 'v1' });
    const v2 = makeParticipant({ clientId: 'v2' });
    const v3 = makeParticipant({ clientId: 'v3' });

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 'abc123',
        shareUrl: 'https://hitsoundbox.com/l/abc123',
        wsUrl: 'wss://hitsoundbox.com/api/live/rooms/abc123/ws',
        editToken: 'tok',
        expiresAt: Date.now() + 60_000,
        self: host,
      }),
    }) as unknown as typeof fetch;

    const session = new LiveSession(makeCallbacks());
    await session.startHosting(
      {
        mapId: 'm1',
        rev: 0,
        formatVersion: 14,
        beatmap: createEmptyBeatmapData(),
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
      { audio: null, background: null, embeddedSamples: [] },
    );

    const ws = MockWebSocket.instances[0];
    ws.receive({
      type: 'welcome',
      code: 'abc123',
      self: host,
      room: { hostClientId: 'host', hostUsername: 'host', hostConnected: true, hostGraceUntil: null, allowAllEdit: false, allowViewerDraw: true },
      participants: [host, v1, v2, v3],
      map: null,
      editToken: 'tok',
    });

    // Only v1 & v2 connect via WebRTC; v3 stays on WS fallback.
    expect(MockPeerConnection.instances.length).toBe(3);
    MockPeerConnection.instances[0].channels[0].triggerOpen();
    MockPeerConnection.instances[1].channels[0].triggerOpen();

    // Clear initial messages from welcome
    ws.sent.length = 0;
    MockPeerConnection.instances[0].channels[0].sent.length = 0;
    MockPeerConnection.instances[1].channels[0].sent.length = 0;

    // Host moves cursor every 35ms for 4 ticks (140ms total):
    // RTC viewers should get all 4 updates; WS fallback should only get 1 update (180ms throttle).
    for (let i = 1; i <= 4; i++) {
      nowMs += 35;
      session.updateLocalPresence({ area: 'playfield', cursor: { x: 100 + i * 10, y: 150 } });
    }

    const v1Count = MockPeerConnection.instances[0].channels[0].sent.length;
    const v2Count = MockPeerConnection.instances[1].channels[0].sent.length;
    const wsEphemeralCount = ws.sent
      .map((s) => JSON.parse(s) as { type: string })
      .filter((m) => m.type === 'ephemeral').length;

    expect(v1Count).toBe(4);
    expect(v2Count).toBe(4);
    expect(wsEphemeralCount).toBe(1);

    // After 200ms more, WS fallback gets the next throttled update.
    nowMs += 200;
    session.updateLocalPresence({ area: 'playfield', cursor: { x: 250, y: 150 } });
    const wsEphemeralAfter = ws.sent
      .map((s) => JSON.parse(s) as { type: string })
      .filter((m) => m.type === 'ephemeral').length;
    expect(wsEphemeralAfter).toBe(2);

    session.dispose();
  });

  it('silences passive read-only follower timeMs ticks, throttles viewer cursor to 200ms, and deduplicates WS ephemeral over RTC', async () => {
    const host = makeParticipant({ clientId: 'host', isHost: true, canEdit: true });
    const viewer = makeParticipant({ clientId: 'viewer1', canEdit: false });

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 'abc123',
        shareUrl: 'https://hitsoundbox.com/l/abc123',
        wsUrl: 'wss://hitsoundbox.com/api/live/rooms/abc123/ws',
        roomTitle: 'Test',
        hostUsername: 'host',
        self: viewer,
      }),
    }) as unknown as typeof fetch;

    const callbacks = makeCallbacks();
    const session = new LiveSession(callbacks);
    await session.joinRoom('abc123');

    const ws = MockWebSocket.instances[0];
    ws.receive({
      type: 'welcome',
      code: 'abc123',
      self: viewer,
      room: { hostClientId: 'host', hostUsername: 'host', hostConnected: true, hostGraceUntil: null, allowAllEdit: false, allowViewerDraw: true },
      participants: [host, viewer],
      map: null,
      editToken: null,
    });

    // Establish viewer <-> host WebRTC DataChannel
    ws.receive({ type: 'rtc-signal', from: 'host', signal: { kind: 'offer', sdp: 'v=0' } });
    const viewerPc = MockPeerConnection.instances[0];
    const dc = new MockDataChannel();
    viewerPc.ondatachannel?.({ channel: dc });
    dc.triggerOpen();

    expect(session.isFollowingOverRtc()).toBe(true);

    // Clear initial welcome presence
    dc.sent.length = 0;
    ws.sent.length = 0;

    // 1. Passive follower playback timeMs updates should send ZERO packets!
    for (let i = 1; i <= 10; i++) {
      nowMs += 35;
      session.updateLocalPresence({ timeMs: i * 35 });
    }
    expect(dc.sent.length).toBe(0);
    expect(ws.sent.length).toBe(0);

    // 2. Read-only viewer moving cursor: first sends immediately (area changed), next within 200ms throttled, after 200ms sends again.
    nowMs += 50;
    session.updateLocalPresence({ area: 'playfield', cursor: { x: 10, y: 20 } });
    expect(dc.sent.length).toBe(1);

    nowMs += 50;
    session.updateLocalPresence({ area: 'playfield', cursor: { x: 20, y: 20 } });
    expect(dc.sent.length).toBe(1); // throttled under 200ms

    nowMs += 160;
    session.updateLocalPresence({ area: 'playfield', cursor: { x: 30, y: 20 } });
    expect(dc.sent.length).toBe(2); // >= 200ms passed

    // 3. Duplicate WS ephemeral from host is ignored when RTC to host is open (unless isPlaying/rate changed)
    const followSyncSpy = callbacks.onFollowPlaybackSync as ReturnType<typeof vi.fn>;
    followSyncSpy.mockClear();

    // Host sends presence over WS with same isPlaying=false, rate=1 -> ignored!
    ws.receive({
      type: 'ephemeral',
      payload: {
        kind: 'presence',
        from: 'host',
        timeMs: 500,
        isPlaying: false,
        rate: 1,
        followClientId: null,
        area: 'playfield',
        cursor: { x: 120, y: 80 },
        selectedIds: [],
      },
    });
    expect(followSyncSpy).not.toHaveBeenCalled();

    // Host sends presence over WS with isPlaying=true (critical state transition) -> allowed through as safety net!
    ws.receive({
      type: 'ephemeral',
      payload: {
        kind: 'presence',
        from: 'host',
        timeMs: 500,
        isPlaying: true,
        rate: 1,
        followClientId: null,
        area: 'playfield',
        cursor: { x: 120, y: 80 },
        selectedIds: [],
      },
    });
    expect(followSyncSpy).toHaveBeenCalledTimes(1);

    session.dispose();
  });

  it('stops auto-reconnect when replaced by another tab or device (close code 4001)', async () => {
    const callbacks = makeCallbacks();
    const self = makeParticipant({ clientId: 'viewer-1', isGuest: false, osuId: 42 });
    const host = makeParticipant({ clientId: 'host', isHost: true, isGuest: false, osuId: 1 });

    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        code: 'abc123',
        shareUrl: 'https://hitsoundbox.com/l/abc123',
        wsUrl: 'wss://hitsoundbox.com/api/live/rooms/abc123/ws?ticket=t1',
        roomTitle: 'Test',
        hostUsername: 'Host',
        self,
      }),
    })) as unknown as typeof fetch;

    const session = new LiveSession(callbacks);
    await session.joinRoom('abc123');
    const ws = MockWebSocket.instances[0];
    ws.receive({
      type: 'welcome',
      code: 'abc123',
      self,
      room: {
        hostClientId: 'host',
        hostUsername: 'Host',
        hostConnected: true,
        hostGraceUntil: null,
        allowAllEdit: false,
        allowViewerDraw: true,
        allowViewerChat: true,
      },
      participants: [host, self],
      map: {
        mapId: 'map-1',
        rev: 1,
        beatmap: createEmptyBeatmapData(),
        formatVersion: 14,
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
      editToken: null,
    });
    expect(session.getSnapshot().phase).toBe('connected');

    // Trigger replaced close code 4001 directly
    (ws.onclose as unknown as ((ev: { code: number; reason: string }) => void) | null)?.({
      code: 4001,
      reason: 'replaced',
    });

    expect(session.getSnapshot().phase).toBe('closed');
    expect(session.getSnapshot().closedReason).toBe('replaced');
    expect(callbacks.onToast).toHaveBeenCalledWith('warning', expect.stringContaining('其他页面或设备'));
    // Must not schedule a reconnect
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    session.dispose();
  });

  it('does not overwrite host local project when reconnect welcome includes a room map snapshot', async () => {
    const callbacks = makeCallbacks();
    const host = makeParticipant({ clientId: 'host', isHost: true, canEdit: true, isGuest: false, osuId: 1 });

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 'abc123',
        shareUrl: 'https://hitsoundbox.com/l/abc123',
        wsUrl: 'wss://hitsoundbox.com/api/live/rooms/abc123/ws',
        editToken: 'tok',
        expiresAt: Date.now() + 60_000,
        self: host,
      }),
    }) as unknown as typeof fetch;

    const session = new LiveSession(callbacks);
    await session.startHosting(
      {
        mapId: 'm-host',
        rev: 3,
        formatVersion: 14,
        beatmap: createEmptyBeatmapData(),
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
      { audio: null, background: null, embeddedSamples: [] },
    );

    const ws = MockWebSocket.instances[0];
    // Simulate welcome after host reconnect carrying server-cached map snapshot
    ws.receive({
      type: 'welcome',
      code: 'abc123',
      self: host,
      room: {
        hostClientId: 'host',
        hostUsername: 'host',
        hostConnected: true,
        hostGraceUntil: null,
        allowAllEdit: false,
        allowViewerDraw: true,
      },
      participants: [host],
      map: {
        mapId: 'm-host',
        rev: 3,
        formatVersion: 14,
        beatmap: createEmptyBeatmapData(),
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
      editToken: 'tok',
    });

    expect(callbacks.onRemoteMapSnapshot).not.toHaveBeenCalled();
    expect(session.isHost).toBe(true);
    expect(session.canEdit).toBe(true);
    expect(callbacks.onReadOnlyChange).toHaveBeenLastCalledWith(false);

    session.dispose();
  });

  it('ignores non-host P2P asset control frames, rejects invalid ops, and sanitizes P2P manifest/mime', async () => {
    const callbacks = makeCallbacks();
    const host = makeParticipant({ clientId: 'host', isHost: true, canEdit: true, isGuest: false, osuId: 1 });
    const viewer = makeParticipant({ clientId: 'viewer-1', isHost: false, canEdit: false, isGuest: true });
    const otherViewer = makeParticipant({ clientId: 'viewer-2', isHost: false, canEdit: false, isGuest: true });

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 'abc123',
        shareUrl: 'https://hitsoundbox.com/l/abc123',
        wsUrl: 'wss://hitsoundbox.com/api/live/rooms/abc123/ws',
        roomTitle: 'Room',
        hostUsername: 'host',
        self: viewer,
      }),
    }) as unknown as typeof fetch;

    const session = new LiveSession(callbacks);
    await session.joinRoom('abc123');
    const ws = MockWebSocket.instances[0];
    ws.receive({
      type: 'welcome',
      code: 'abc123',
      self: viewer,
      room: {
        hostClientId: 'host',
        hostUsername: 'host',
        hostConnected: true,
        hostGraceUntil: null,
        allowAllEdit: false,
        allowViewerDraw: true,
      },
      participants: [host, viewer, otherViewer],
      map: {
        mapId: 'm-1',
        rev: 1,
        formatVersion: 14,
        beatmap: createEmptyBeatmapData(),
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
      editToken: null,
    });

    // Malformed op rejected on viewer side
    ws.receive({
      type: 'op',
      rev: 2,
      mapId: 'm-1',
      actorId: 'host',
      opId: 'bad-op',
      op: { kind: 'set-sample-file', key: '__proto__', source: { kind: 'embedded', filename: 'x.wav' } } as unknown as never,
    });
    expect(callbacks.onRemoteOp).not.toHaveBeenCalled();

    // Non-host rtc-signal ignored on viewer side
    const handleSignalSpy = vi.spyOn(LiveRtcMesh.prototype, 'handleSignal');
    ws.receive({
      type: 'rtc-signal',
      from: 'viewer-2',
      signal: { kind: 'offer', sdp: 'v=0-rogue' },
    });
    expect(handleSignalSpy).not.toHaveBeenCalled();

    // Non-host P2P asset control ignored
    const priv = session as unknown as {
      handleP2pAssetControl: (fromPeerId: string, payload: Record<string, unknown>) => void;
      p2pAssets: unknown;
    };
    priv.handleP2pAssetControl('viewer-2', {
      type: 'manifest',
      mapId: 'm-1',
      assets: { audio: { filename: 'rogue.mp3', sha256: 'a'.repeat(64), size: 100 }, embeddedSamples: {} },
    });
    expect(priv.p2pAssets).toBeNull();

    // Host P2P manifest with invalid sha / __proto__ key is sanitized
    const protoPayload = JSON.parse(
      '{"type":"manifest","mapId":"m-1","assets":{"audio":{"filename":"ok.mp3","sha256":"' +
        'b'.repeat(64) +
        '","size":1024},"embeddedSamples":{"__proto__":{"filename":"bad.wav","sha256":"' +
        'c'.repeat(64) +
        '","size":100},"../evil.wav":{"filename":"../evil.wav","sha256":"' +
        'c'.repeat(64) +
        '","size":100}}}}',
    );
    priv.handleP2pAssetControl('host', protoPayload);
    const sanitized = priv.p2pAssets as { audio?: { filename: string }; embeddedSamples: Record<string, unknown> };
    expect(sanitized.audio?.filename).toBe('ok.mp3');
    expect(Object.keys(sanitized.embeddedSamples)).toEqual([]);

    session.dispose();
  });
});
