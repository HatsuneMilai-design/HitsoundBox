import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { LiveSession, type LiveSessionCallbacks } from '@/editor/live/liveSession';
import { DEFAULT_ICE_SERVERS, LiveRtcMesh } from '@/editor/live/rtcMesh';
import { applyLiveOpToData, type LiveAtomicOp, type LiveIceServer, type LiveParticipant, type LiveServerToClientMessage } from '@/editor/live/protocol';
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

  it.each([true, false])('reconciles rejected edits and outstanding echoes without reloading the project (host=%s)', async isHost => {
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
    ws.receive({ type: 'welcome', code: 'abc123', self, participants: [self], map: snapshot, editToken: 'ok',
      room: { hostClientId: 'host', hostUsername: 'host', hostConnected: true, hostGraceUntil: null, allowAllEdit: true, allowViewerDraw: true },
    });
    vi.mocked(callbacks.onRemoteMapSnapshot).mockClear();
    const edit = (op: LiveAtomicOp): string => {
      applyLiveOpToData(editor, snapshot.assets, op);
      session.sendLocalOp(op);
      return JSON.parse(ws.sent.at(-1)!).opId as string;
    };
    const rejected = edit({ kind: 'batch', ops: [
      { kind: 'add-objects', objects: [createCircle({ id: 'refused', x: 1, y: 1, time: 1 })] },
      { kind: 'set-background', background: 'refused.jpg' },
    ] });
    const accepted: LiveAtomicOp = { kind: 'set-bookmarks', bookmarks: [10] };
    const next = edit(accepted);
    ws.receive({ type: 'error', message: 'limit', opId: rejected, authoritativeMap: snapshot });
    expect(editor.hitObjects).toHaveLength(0);
    expect(editor.events.background).toBeFalsy();
    expect(editor.editor.bookmarks).toEqual([10]);
    ws.receive({ type: 'op', actorId: 'other', mapId: 'current', rev: 2, opId: 'other-edit', op: { kind: 'set-bookmarks', bookmarks: [20] } });
    expect(editor.editor.bookmarks).toEqual([10]); // pending local change still overlays the confirmed edit
    ws.receive({ type: 'op', actorId: self.clientId, mapId: 'current', rev: 3, opId: next, op: accepted });
    expect(editor.editor.bookmarks).toEqual([10]);
    expect(callbacks.onRemoteMapSnapshot).not.toHaveBeenCalled();
    expect(session.canEdit).toBe(true);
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
