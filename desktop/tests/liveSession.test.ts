import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { LiveSession, type LiveSessionCallbacks } from '@/editor/live/liveSession';
import * as liveApi from '@/editor/live/liveApi';
import { sha256Blob } from '@/editor/live/liveApi';
import * as liveMirror from '@/editor/live/liveMirror';
import { LiveViewerAssetStore } from '@/editor/live/liveViewerAssets';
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

  async function joinOwnRoom(onHostRejoin?: LiveSessionCallbacks['onHostRejoin'], ticketHost = true) {
    const self = makeParticipant({ clientId: 'owner', isGuest: false, osuId: 42, isHost: true, canEdit: true });
    const callbacks = { ...makeCallbacks(), onHostRejoin };
    const session = new LiveSession(callbacks);
    const audio = new Blob(['song']);
    const ref = { filename: 'song.mp3', sha256: await sha256Blob(audio), size: audio.size };
    const beatmap = createEmptyBeatmapData();
    beatmap.general.audioFilename = ref.filename;
    const map = {
      mapId: 'authoritative', setId: 'set1', rev: 3, beatmap, formatVersion: 14,
      sampleMap: {}, assets: { audio: ref, background: null, embeddedSamples: {} },
    };
    const welcome = {
      type: 'welcome' as const, code: 'abc123', self, participants: [self], map, editToken: 'host-token',
      room: { hostClientId: self.clientId, hostUsername: self.username, hostConnected: true, hostGraceUntil: null,
        allowAllEdit: false, allowViewerDraw: true },
    };
    globalThis.fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({
      code: welcome.code, wsUrl: 'wss://hitsoundbox.com/ws', shareUrl: 'https://hitsoundbox.com/l/abc123',
      self: { ...self, isHost: ticketHost },
    }) }).mockImplementation(async () => new Response(audio));
    expect(await session.joinRoom(welcome.code)).toBe(true);
    return { session, callbacks, ws: MockWebSocket.instances.at(-1)!, welcome };
  }

  it.each([true, false])('recovers an owner by code only after welcome and confirmed project ownership (ticketHost=%s)', async ticketHost => {
    let finish!: (ok: boolean) => void;
    const recover = vi.fn<NonNullable<LiveSessionCallbacks['onHostRejoin']>>(
      () => new Promise<boolean>(resolve => { finish = resolve; }));
    const { session, callbacks, ws, welcome } = await joinOwnRoom(recover, ticketHost);
    expect(session.canEdit).toBe(false);
    expect(callbacks.onReadOnlyChange).toHaveBeenLastCalledWith(true);
    expect(recover).not.toHaveBeenCalled();
    ws.receive(welcome);
    expect(callbacks.onRemoteMapSnapshot).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(recover).toHaveBeenCalledOnce());
    const [snapshot, context] = recover.mock.calls[0];
    expect(snapshot).toMatchObject({ mapId: 'authoritative', rev: 3 });
    expect(context.isCurrent()).toBe(true);
    expect(await context.assets.audio?.blob.text()).toBe('song');
    expect(session.canEdit).toBe(false);
    expect(session.mapId).toBe(snapshot.mapId);
    session.beginHostMapSwitch();
    session.syncHostMapSwitch({ ...snapshot, mapId: 'wrong' }, context.assets);
    session.sendLocalOp({ kind: 'patch-bookmarks', add: [99] });
    const edit = { kind: 'patch-bookmarks' as const, add: [7] };
    ws.receive({ type: 'op', actorId: 'peer', opId: 'other', rev: 4, mapId: snapshot.mapId, op: edit });
    expect(callbacks.onRemoteOp).not.toHaveBeenCalled();
    expect(ws.sent.some(s => ['op', 'map-snapshot'].includes(JSON.parse(s).type))).toBe(false);
    finish(true);
    await vi.waitFor(() => expect(session.canEdit).toBe(true));
    expect(session.getSnapshot()).toMatchObject({ phase: 'connected', self: { isHost: true } });
    expect(callbacks.onRemoteOp).toHaveBeenCalledExactlyOnceWith(edit, 'peer', 4);
    expect(callbacks.onReadOnlyChange).toHaveBeenLastCalledWith(false);
    expect(session['hostMapSnapshot']?.rev).toBe(4);
    session.sendLocalOp({ kind: 'patch-bookmarks', add: [23] });
    expect(JSON.parse(ws.sent.at(-1)!)).toMatchObject({ type: 'op', mapId: snapshot.mapId });
    session.dispose();
  });

  it.each(['no-handler', 'no-map', 'rejected', 'bad-audio', 'lost-role'])('leaves a failed owner rejoin safely (%s)', async failure => {
    const recover = vi.fn(async () => false);
    const { session, callbacks, ws, welcome } = await joinOwnRoom(failure === 'no-handler' ? undefined : recover);
    const onRoomClosed = vi.fn();
    session.setCallbacks({ ...callbacks, onRoomClosed });
    if (failure === 'bad-audio') globalThis.fetch = vi.fn(async () => new Response('bad'));
    ws.receive({
      ...welcome, map: failure === 'no-map' ? null : welcome.map,
      self: { ...welcome.self, isHost: failure !== 'lost-role' },
    });
    expect(callbacks.onRemoteMapSnapshot).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(session.getSnapshot().phase).toBe('closed'));
    expect(session.isHost).toBe(false);
    expect(session.getSnapshot().error).toBeTruthy();
    expect(recover).toHaveBeenCalledTimes(failure === 'rejected' ? 1 : 0);
    expect(session.getSnapshot().code).toBeNull();
    expect(onRoomClosed).toHaveBeenCalledExactlyOnceWith('disconnected');
    session.disconnectHostPreservingLocal('duplicate shutdown');
    expect(onRoomClosed).toHaveBeenCalledOnce();
    expect(ws.sent.some(s => ['close-room', 'map-snapshot'].includes(JSON.parse(s).type))).toBe(false);
    session.dispose();
  });

  it.each([false, true])('validates official mirror bytes before giving the owner a saveable copy (stale=%s)', async stale => {
    const recover = vi.fn<NonNullable<LiveSessionCallbacks['onHostRejoin']>>(() => true);
    const { session, ws, welcome } = await joinOwnRoom(recover);
    const bytes = (s: string) => new TextEncoder().encode(s);
    vi.spyOn(liveMirror, 'downloadAndUnpackMirrorBeatmap').mockResolvedValue({
      entries: { 'song.mp3': bytes('song'), 'bg.jpg': bytes('bg'), 'Kick.wav': bytes(stale ? 'stale' : 'kick') },
      difficulties: [], skippedEntries: [],
    });
    welcome.map.beatmap.events.background = 'bg.jpg';
    welcome.map.beatmap.sampleFiles.kick = { kind: 'embedded', filename: 'kick.wav' };
    const mirrorHashes = {
      audio: welcome.map.assets.audio.sha256, background: await sha256Blob(new Blob(['bg'])),
      'sample:kick.wav': await sha256Blob(new Blob(['kick'])),
    };
    ws.receive({ ...welcome, map: { ...welcome.map, assets: {
      audio: null, background: null, embeddedSamples: {}, mirrorSetId: 999, mirrorHashes,
    } } });
    await vi.waitFor(() => expect(session.getSnapshot().phase).toBe(stale ? 'closed' : 'connected'));
    if (stale) expect(recover).not.toHaveBeenCalled();
    else {
      const { assets } = recover.mock.calls[0][1];
      expect(await assets.audio?.blob.text()).toBe('song');
      expect(await assets.background?.blob.text()).toBe('bg');
      expect(await assets.embeddedSamples[0].blob.text()).toBe('kick');
    }
    session.dispose();
  });

  it.each(['during', 'after', 'superseded'])('restores verified host fallback tasks for requests %s rejoin', async when => {
    const { session, ws, welcome } = await joinOwnRoom(async () => true);
    const check = vi.spyOn(liveApi, 'checkLiveBlobs').mockImplementation(async (_, hashes) => ({
      existing: [], missing: [...hashes],
    }));
    const upload = vi.spyOn(liveApi, 'uploadLiveBlob').mockResolvedValue(undefined);
    const bytes = (s: string) => new TextEncoder().encode(s);
    vi.spyOn(liveMirror, 'downloadAndUnpackMirrorBeatmap').mockResolvedValue({
      entries: { 'song.mp3': bytes('song'), 'Kick.wav': bytes('kick') }, difficulties: [], skippedEntries: [],
    });
    const mapId = welcome.map.mapId, sampleSha = await sha256Blob(new Blob(['kick']));
    const mirrorHashes = { audio: welcome.map.assets.audio.sha256, 'sample:kick.wav': sampleSha };
    welcome.map.beatmap.sampleFiles.kick = { kind: 'embedded', filename: 'kick.wav' };
    const fallback = () => ws.receive({ type: 'rtc-signal', from: 'viewer',
      signal: { kind: 'asset-fallback', mapId, missingHashes: [sampleSha] } });
    ws.receive({ ...welcome, map: { ...welcome.map, assets: {
      audio: null, background: null, embeddedSamples: {}, mirrorSetId: 999, mirrorHashes,
    } } });
    if (when !== 'after') fallback();
    if (when === 'superseded') {
      const replacement = { ...welcome.map.assets.audio, filename: 'kick.wav' };
      ws.receive({ type: 'op', actorId: 'peer', opId: 'newer-sample', rev: 4, mapId,
        op: { kind: 'set-sample-file', key: 'kick', source: welcome.map.beatmap.sampleFiles.kick, asset: replacement } });
    }
    await vi.waitFor(() => expect(session.getSnapshot().phase).toBe('connected'));
    if (when === 'after') fallback();
    await session['fallbackUpload'];
    expect(session['hostLocalAssets']?.mapId).toBe(mapId);
    if (when === 'superseded') {
      expect(session['hostPublishedMirror']?.mirrorHashes).not.toHaveProperty('sample:kick.wav');
      expect(check).not.toHaveBeenCalled();
      expect(upload).not.toHaveBeenCalled();
    } else {
      expect(session['hostPublishedMirror']).toMatchObject({ mapId, mirrorSetId: 999, mirrorHashes });
      expect(check).toHaveBeenCalledExactlyOnceWith('abc123', [sampleSha], 'host-token', expect.any(AbortSignal));
      expect(upload).toHaveBeenCalledOnce();
      expect(await upload.mock.calls[0][2].text()).toBe('kick');
      expect(ws.sent.map(line => JSON.parse(line))).toContainEqual(expect.objectContaining({
        type: 'assets-updated', mapId, fillMissingSamples: true, assets: expect.objectContaining({
          embeddedSamples: { 'kick.wav': expect.objectContaining({ sha256: sampleSha }) },
        }),
      }));
    }
    ws.receive({ type: 'rtc-signal', from: 'viewer', signal: { kind: 'asset-fallback', mapId } });
    await vi.waitFor(() => expect(session['currentAssets'].audio?.sha256).toBe(mirrorHashes.audio));
    expect(upload).toHaveBeenCalledTimes(when === 'superseded' ? 1 : 2);
    expect(await upload.mock.calls.at(-1)![2].text()).toBe('song');
    session.dispose();
  });

  it('cancels an unconfirmed host rejoin when the server revokes the role', async () => {
    const recover = vi.fn<NonNullable<LiveSessionCallbacks['onHostRejoin']>>(() => new Promise(() => {}));
    const { session, ws, welcome } = await joinOwnRoom(recover);
    ws.receive(welcome);
    await vi.waitFor(() => expect(recover).toHaveBeenCalledOnce());
    const context = recover.mock.calls[0][1];
    ws.receive({ type: 'participant-updated', participant: { ...welcome.self, isHost: false } });
    expect(context.signal.aborted).toBe(true);
    expect(session.getSnapshot().phase).toBe('closed');
    session.dispose();
  });

  it('does not leave a half-recovered host connected after a queued edit fails to apply', async () => {
    let finish!: (ok: boolean) => void;
    const recover = vi.fn<NonNullable<LiveSessionCallbacks['onHostRejoin']>>(
      () => new Promise<boolean>(resolve => { finish = resolve; }));
    const { session, ws, welcome, callbacks } = await joinOwnRoom(recover);
    callbacks.onRemoteOp = () => { throw new Error('projection failed'); };
    ws.receive(welcome);
    await vi.waitFor(() => expect(recover).toHaveBeenCalledOnce());
    ws.receive({ type: 'op', actorId: 'peer', opId: 'second', mapId: 'authoritative', rev: 4,
      op: { kind: 'patch-bookmarks', add: [20] } });
    finish(true);
    await Promise.resolve();
    expect(session.getSnapshot().phase).toBe('closed');
    expect(session.isHost).toBe(false);
    session.dispose();
  });

  it('invalidates a late owner handoff when replaced', async () => {
    let finish!: (ok: boolean) => void;
    const recover = vi.fn<NonNullable<LiveSessionCallbacks['onHostRejoin']>>(
      () => new Promise<boolean>(resolve => { finish = resolve; }));
    const { session, ws, welcome, callbacks } = await joinOwnRoom(recover);
    ws.receive(welcome);
    expect(callbacks.onRemoteMapSnapshot).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(recover).toHaveBeenCalledOnce());
    const context = recover.mock.calls[0][1];
    ws.receive({ type: 'room-closed', reason: 'replaced' });
    expect(context.signal.aborted).toBe(true);
    expect(context.isCurrent()).toBe(false);
    finish(true);
    await Promise.resolve();
    expect(session.getSnapshot()).toMatchObject({ phase: 'closed', closedReason: 'replaced' });
    expect(session['hostMapSnapshot']).toBeNull();
    session.dispose();
  });

  it.each([true, false])('replays outstanding edits in server order after concurrent writes (host=%s)', async isHost => {
    const { self, session, ws, edit, getEditor } = await editableRoom(isHost);
    const first: LiveAtomicOp = { kind: 'patch-bookmarks', add: [10] };
    const last: LiveAtomicOp = { kind: 'patch-bookmarks', add: [30] };
    const a = edit(first);
    const b = edit(last);
    ws.receive({ type: 'op', actorId: 'other', mapId: 'current', rev: 2, opId: 'other', op: { kind: 'patch-bookmarks', add: [20] } });
    ws.receive({ type: 'op', actorId: self.clientId, mapId: 'current', rev: 3, opId: a, op: first });
    expect(getEditor().editor.bookmarks).toEqual([10, 20, 30]);
    ws.receive({ type: 'op', actorId: self.clientId, mapId: 'current', rev: 4, opId: b, op: last });
    expect(getEditor().editor.bookmarks).toEqual([10, 20, 30]);
    session.dispose();
  });

  it.each([true, false])('projects outstanding edits on return to host difficulty (ack while away=%s)', async ackAway => {
    const { session, edit, ws, self } = await editableRoom(false);
    const op: LiveAtomicOp = { kind: 'patch-bookmarks', add: [77] };
    const opId = edit(op);
    session['emitUi']({ hostDifficultyId: 'main', viewingDifficultyId: 'other' });
    const ack = () => ws.receive({ type: 'op', actorId: self.clientId, mapId: 'current', rev: 2, opId, op });
    if (ackAway) ack();
    const result = session.returnToHostDifficultySync();
    expect(result.ok && result.beatmap.editor.bookmarks).toEqual([77]);
    expect(session['pendingLocalOps'].size).toBe(ackAway ? 0 : 1);
    if (!ackAway) ack();
    expect(session['hostMapSnapshot']?.beatmap.editor.bookmarks).toEqual([77]);
    expect(session['pendingLocalOps'].size).toBe(0);
    session.dispose();
  });

  it.each(['remove', 'move', 'volume'])('reports only the affected timing slots without pending edits (%s)', async kind => {
    const { session, callbacks, ws } = await editableRoom(false);
    const row = (id: string, time = 20) => ({ id, time, beatLength: -100, meter: 4, sampleIndex: 0,
      sampleSet: 'normal' as const, volume: 50, uninherited: false, effects: 0 });
    const receive = (rev: number, op: LiveAtomicOp) =>
      ws.receive({ type: 'op', mapId: 'current', rev, op, actorId: 'other', opId: 'peer' + rev });
    receive(2, { kind: 'patch-timing-points', patch: { add: [row('a'), row('b'), row('c')] } });
    const onRemoteOp = vi.fn<LiveSessionCallbacks['onRemoteOp']>();
    session.setCallbacks({ ...callbacks, onRemoteOp });
    receive(3, { kind: 'batch', ops: [{ kind: 'patch-timing-points', patch: kind === 'remove'
      ? { remove: ['a'] } : { update: [{ id: 'a', after: { ...row('a', kind === 'move' ? 30 : 20), volume: 65 } }] } }] });
    expect(onRemoteOp).toHaveBeenCalledOnce();
    expect(onRemoteOp.mock.calls[0][3] ?? new Set()).toEqual(new Set(
      kind === 'move' ? ['timing-slot:g:20', 'timing-slot:g:30'] : kind === 'remove' ? ['timing-slot:g:20'] : []));
    session.dispose();
  });

  it.each(['move', 'remove'])('replays a slot insertion when a peer changes the source group by %s', async change => {
    const { self, session, ws, edit, getEditor, callbacks } = await editableRoom(false);
    const row = (id: string, time = 20) => ({ id, time, beatLength: -100, meter: 4, sampleIndex: 0,
      sampleSet: 'normal' as const, volume: 50, uninherited: false, effects: 0 });
    const receive = (rev: number, op: LiveAtomicOp, actorId = 'other', opId = 'peer') =>
      ws.receive({ type: 'op', mapId: 'current', rev, op, actorId, opId });
    receive(2, { kind: 'patch-timing-points', patch: { add: [row('a'), row('b')] } });
    const reconcile = vi.spyOn(callbacks, 'onReconciledBeatmap');
    const add: LiveAtomicOp = { kind: 'patch-timing-points', patch: { add: [{ ...row('mine'), slot: 1 }] } };
    const opId = edit(add);
    receive(3, { kind: 'patch-timing-points', patch: change === 'remove'
      ? { remove: ['a'] } : { update: [{ id: 'a', after: row('a', 30) }] } });
    receive(4, add, self.clientId, opId);
    const rows = getEditor().timingPoints;
    expect(rows.filter(r => r.time === 20).map(r => r.id)).toEqual(['b', 'mine']);
    expect(rows).toEqual(session['hostMapSnapshot']?.beatmap.timingPoints);
    expect(reconcile.mock.calls[0][1]?.has('timing-slot:g:20')).toBe(true);
    session.dispose();
  });

  it('reports only the rejected write set for targeted history invalidation', async () => {
    const { session, edit, ws, snapshot, callbacks } = await editableRoom(false);
    const reconcile = vi.spyOn(callbacks, 'onReconciledBeatmap');
    const opId = edit({ kind: 'patch-bookmarks', add: [77] });
    ws.receive({ type: 'error', opId, message: 'rejected', authoritativeMap: snapshot });
    expect(reconcile).toHaveBeenCalledWith(expect.anything(), new Set(['bookmark:77']));
    session.dispose();
  });

  it.each(['op', 'assets-updated'])('evicts same-name viewer bytes before a failed %s download and accepts a retry', async change => {
    const { session, ws, callbacks, snapshot } = await editableRoom(false);
    const media = new LiveViewerAssetStore();
    const chart = snapshot.beatmap;
    chart.general.audioFilename = 'song.mp3';
    chart.events.background = 'bg.jpg';
    chart.sampleFiles.kick = { kind: 'embedded', filename: 'Kick.WAV' };
    const asset = async (filename: string, bytes: string) =>
      ({ filename, sha256: await sha256Blob(new Blob([bytes])), size: bytes.length });
    const previous = await asset('Kick.WAV', 'old');
    const replacement = await asset('kick.wav', 'new');
    const assets = {
      audio: await asset('song.mp3', 'old'), background: await asset('bg.jpg', 'old'),
      embeddedSamples: { 'kick.wav': previous },
    };
    session.setCallbacks({
      ...callbacks,
      onRemoteMapSnapshot: (_, opts) => media.resetForSnapshot(opts),
      onRemoteEmbeddedSample: (name, blob, current) => { if (current?.()) media.setEmbeddedSample(name, blob); },
      onRemoteAudio: (name, bytes) => media.setAudio(name, bytes),
      onRemoteBackground: blob => media.setBackground(chart.events.background, blob),
    });
    globalThis.fetch = vi.fn(async () => new Response('old'));
    ws.receive({ type: 'map-snapshot', snapshot: { ...snapshot, assets } });
    await session.waitForPendingViewerAssets();
    expect(media.getMissingAssets(session.viewerManifest, chart)).toEqual([]);
    const frozen = media.snapshot();
    expect(await frozen.getEmbeddedSample('kick.wav')?.text()).toBe('old');
    globalThis.fetch = vi.fn(async () => new Response('bad', { status: 503 }));
    const updated = {
      audio: change === 'op' ? assets.audio : await asset('song.mp3', 'new'),
      background: change === 'op' ? assets.background : await asset('bg.jpg', 'new'),
      embeddedSamples: { 'kick.wav': replacement },
    };
    if (change === 'op') ws.receive({
      type: 'op', actorId: 'peer', mapId: 'current', rev: 2, opId: 'replace',
      op: { kind: 'set-sample-file', key: 'kick', source: chart.sampleFiles.kick, asset: replacement },
    });
    else ws.receive({ type: 'assets-updated', mapId: 'current', assets: updated });
    expect(media.snapshot().getEmbeddedSample('kick.wav')).toBeNull();
    if (change !== 'op') {
      expect(media.getAudio()).toBeNull();
      expect(media.getBackground()).toBeNull();
    }
    await session.waitForPendingViewerAssets();
    expect(media.getMissingAssets(session.viewerManifest, chart)).toEqual(
      change === 'op' ? ['样本 kick.wav'] : ['音频 song.mp3', '背景 bg.jpg', '样本 kick.wav']);
    ws.receive({ type: 'assets-updated', mapId: 'current', assets });
    await session.waitForPendingViewerAssets();
    expect(media.getMissingAssets(session.viewerManifest, chart)).toEqual([]);
    globalThis.fetch = vi.fn(async () => new Response('new'));
    ws.receive({ type: 'assets-updated', mapId: 'current', assets: updated });
    await session.waitForPendingViewerAssets();
    expect(media.getMissingAssets(session.viewerManifest, chart)).toEqual([]);
    expect(await media.getEmbeddedSample('kick.wav')?.text()).toBe('new');
    expect(await frozen.getEmbeddedSample('kick.wav')?.text()).toBe('old');
    session.dispose();
  });

  it('verifies mirror and secondary background hashes and refuses unstamped bytes at save', () => {
    const store = new LiveViewerAssetStore();
    const chart = createEmptyBeatmapData();
    chart.general.audioFilename = 'song.mp3';
    chart.events.background = 'other.jpg';
    chart.sampleFiles.kick = { kind: 'composite', layers: [{ kind: 'embedded', filename: 'kit/KICK.wav' }] };
    const oldSha = 'a'.repeat(64);
    const sha256 = 'b'.repeat(64);
    const manifest = {
      audio: null, background: null, embeddedSamples: {},
      mirrorHashes: { audio: sha256, background: oldSha, 'sample:kit/kick.wav': sha256 },
      backgroundFiles: { 'other.jpg': { filename: 'other.jpg', size: 1, sha256 } },
    };
    const apply = (sha?: string) => {
      store.setAudio('song.mp3', new ArrayBuffer(1), sha);
      store.setBackground('other.jpg', new Blob(['x']), sha);
      store.setEmbeddedSample('Kit\\kick.wav', new Blob(['x']), sha);
    };
    for (const hash of [undefined, oldSha]) {
      apply(hash);
      expect(store.getMissingAssets(manifest, chart)).toEqual(['音频 song.mp3', '背景 other.jpg', '样本 kit/kick.wav']);
    }
    apply(sha256);
    expect(store.getMissingAssets(manifest, chart)).toEqual([]);
    store.setManifest({ ...manifest, mirrorHashes: { ...manifest.mirrorHashes, 'sample:kit/kick.wav': oldSha } });
    expect(store.getEmbeddedSample('kit/kick.wav')).toBeNull();
    expect(store.snapshot().listEmbeddedSamples?.()).toEqual([]);
  });

  it('revalidates the cached mirror background when returning from a sibling difficulty', async () => {
    const { session, snapshot } = await editableRoom(false);
    const media = new LiveViewerAssetStore();
    session['viewerAssets'] = media;
    const expected = await sha256Blob(new Blob(['good']));
    const manifest = { ...snapshot.assets, mirrorHashes: { background: expected } };
    session['currentAssets'] = manifest;
    session['hostMapSnapshot']!.beatmap.events.background = 'bg.jpg';
    media.setManifest(manifest, 'bg.jpg');
    const mirror = (s: string) => session['cacheMirrorBackgroundRef']('bg.jpg', new Blob([s]));
    expect(await session.fetchRemoteBackgroundBlob(mirror('bad'))).toBeNull();
    media.setBackground('bg.jpg', await session.fetchRemoteBackgroundBlob(mirror('good')));
    expect(await media.getBackground()?.blob.text()).toBe('good');
    session.dispose();
  });

  it('never lets a delayed background request reapply the previous same-name SHA', async () => {
    const { session, ws, callbacks, snapshot } = await editableRoom(false);
    const media = new LiveViewerAssetStore();
    const chart = snapshot.beatmap;
    chart.events.background = 'bg.jpg';
    const ref = async (text: string) => ({ filename: 'bg.jpg', sha256: await sha256Blob(new Blob([text])), size: 3 });
    const oldBg = await ref('old'), newBg = await ref('new');
    let resolveOld!: (r: Response) => void;
    const oldResponse = new Promise<Response>(resolve => { resolveOld = resolve; });
    globalThis.fetch = vi.fn<typeof fetch>().mockReturnValueOnce(oldResponse).mockResolvedValueOnce(new Response('new'));
    session.setCallbacks({
      ...callbacks,
      onRemoteMapSnapshot: (_, opts) => media.resetForSnapshot(opts),
      onRemoteBackground: blob => media.setBackground('bg.jpg', blob),
    });
    ws.receive({ type: 'map-snapshot', snapshot: { ...snapshot, assets: { ...snapshot.assets, background: oldBg } } });
    const delayed = session.fetchRemoteBackgroundBlob(oldBg);
    ws.receive({ type: 'assets-updated', mapId: 'current', assets: { ...snapshot.assets, background: newBg } });
    await vi.waitFor(async () => expect(await media.getBackground()?.blob.text()).toBe('new'));
    resolveOld(new Response('old'));
    media.setBackground('bg.jpg', await delayed);
    expect(await media.getBackground()?.blob.text()).toBe('new');
    expect(media.getMissingAssets(session.viewerManifest, chart)).toEqual([]);
    session.dispose();
  });

  it('checks unmounted samples still published in the manifest and rejects delayed old deliveries', () => {
    const media = new LiveViewerAssetStore();
    const chart = createEmptyBeatmapData();
    const old = 'a'.repeat(64), sha256 = 'b'.repeat(64);
    const manifest = { audio: null, background: null,
      embeddedSamples: { 'clip.wav': { filename: 'clip.wav', sha256, size: 3 } } };
    media.setEmbeddedSample('clip.wav', new Blob(['old']), old);
    expect(media.getMissingAssets(manifest, chart)).toEqual(['样本 clip.wav']);
    const current = new Blob(['new']);
    media.setEmbeddedSample('clip.wav', current, sha256);
    media.setEmbeddedSample('CLIP.wav', new Blob(['old']), old);
    expect(media.getEmbeddedSample('clip.wav')).toBe(current);
    expect(media.getMissingAssets(manifest, chart)).toEqual([]);
  });

  it('waits for an in-flight viewer background before checking the save', async () => {
    const { session } = await editableRoom(false);
    let release!: (blob: Blob) => void;
    const pending = new Promise<Blob>(resolve => { release = resolve; });
    vi.spyOn(session as unknown as { fetchAssetBlobFromR2: () => Promise<Blob> }, 'fetchAssetBlobFromR2')
      .mockReturnValue(pending);
    const request = session.fetchRemoteBackgroundBlob({ filename: 'bg.jpg', sha256: 'a'.repeat(64), size: 2 });
    const ready = vi.fn();
    const waiting = session.waitForPendingViewerAssets().then(ready);
    await Promise.resolve();
    expect(ready).not.toHaveBeenCalled();
    release(new Blob(['bg']));
    await Promise.all([request, waiting]);
    expect(ready).toHaveBeenCalledOnce();
    session.dispose();
  });

  it('notifies the editor once when the host closes the room', async () => {
    const { session, callbacks, ws } = await editableRoom(false);
    const onRoomClosed = vi.fn();
    session.setCallbacks({ ...callbacks, onRoomClosed });
    ws.receive({ type: 'room-closed', reason: 'host-timeout' });
    expect(onRoomClosed).toHaveBeenCalledExactlyOnceWith('host-timeout');
    session.dispose();
  });

  it('does not commit a remote difficulty after the first viewer save assigned a project ID', async () => {
    const { session, callbacks, snapshot, ws } = await editableRoom(false);
    const blob = new Blob([JSON.stringify({ kind: 'beatmap', beatmap: snapshot.beatmap, formatVersion: 14, sampleMap: {} })]);
    const sha256 = await sha256Blob(blob);
    session['currentAssets'].difficulties = { d2: { filename: 'hard.osu', sha256, size: blob.size } };
    session['emitUi']({ hostDifficultyId: 'd1', viewingDifficultyId: 'd1' });
    let release!: (res: Response) => void;
    globalThis.fetch = vi.fn<typeof fetch>().mockReturnValue(new Promise(resolve => { release = resolve; }));
    let projectId: string | null = null;
    const before = session.getSnapshot();
    const pending = session.loadRemoteDifficulty('d2', () => projectId === null);
    projectId = 'p_first_save';
    const sent = ws.sent.length;
    vi.mocked(callbacks.onReadOnlyChange).mockClear();
    release(new Response(blob));
    expect(await pending).toMatchObject({ ok: false, cancelled: true });
    expect(session.getSnapshot()).toBe(before);
    expect(callbacks.onReadOnlyChange).not.toHaveBeenCalled();
    expect(ws.sent).toHaveLength(sent);
    session.dispose();
  });

  it.each(['stop', 'room-closed', 'reconnect-failed'])('discards an in-flight difficulty even if fetch ignores abort on %s', async reason => {
    const { session, ws, callbacks, snapshot } = await editableRoom(false);
    const blob = new Blob([JSON.stringify({ kind: 'beatmap', beatmap: snapshot.beatmap, formatVersion: 14, sampleMap: {} })]);
    const sha256 = await sha256Blob(blob);
    session['currentAssets'].difficulties = { d2: { filename: 'hard.osu', sha256, size: blob.size } };
    session['emitUi']({ hostDifficultyId: 'd1', viewingDifficultyId: 'd1' });
    let release!: (res: Response) => void;
    const fetchBlob = vi.fn<typeof fetch>().mockReturnValue(new Promise(resolve => { release = resolve; }));
    globalThis.fetch = fetchBlob;
    const pending = session.loadRemoteDifficulty('d2');
    const seq = session['difficultyLoadSeq'];
    expect(fetchBlob).toHaveBeenCalledOnce();
    if (reason === 'stop') await session.stop();
    else if (reason === 'room-closed') ws.receive({ type: 'room-closed', reason: 'host-timeout' });
    else {
      session['reconnectAttempts'] = 6;
      session['scheduleReconnect'](false);
    }
    const afterClose = session.getSnapshot();
    vi.mocked(callbacks.onReadOnlyChange).mockClear();
    release(new Response(blob));
    expect(await pending).toMatchObject({ ok: false, cancelled: true });
    expect(fetchBlob.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(session['difficultyLoadSeq']).toBeGreaterThan(seq);
    expect(session['downloadedBlobs'].has(sha256)).toBe(false);
    expect(session['cachedDifficulties'].has(sha256)).toBe(false);
    expect(session.getSnapshot()).toBe(afterClose);
    expect(callbacks.onReadOnlyChange).not.toHaveBeenCalled();
    session.dispose();
  });

  it('hands off once after six failed reconnects, even when sockets open before failing welcome', async () => {
    const { session, callbacks, ws } = await editableRoom(false);
    const handoff = vi.fn();
    const readOnly = vi.fn();
    session.setCallbacks({ ...callbacks, onRoomClosed: handoff, onReadOnlyChange: readOnly });
    const fail = (socket: MockWebSocket) =>
      (socket.onclose as unknown as (ev: CloseEvent) => void)({ code: 1006, reason: '' } as CloseEvent);
    const retry = vi.spyOn(window, 'setTimeout');
    fail(ws);
    for (let i = 0; i < 6; i++) {
      expect(session.getSnapshot().phase).toBe('reconnecting');
      expect(handoff).not.toHaveBeenCalled();
      const index = retry.mock.calls.length - 1;
      window.clearTimeout(retry.mock.results[index].value);
      (retry.mock.calls[index][0] as () => void)();
      await vi.waitFor(() => expect(MockWebSocket.instances).toHaveLength(i + 2));
      const next = MockWebSocket.instances[i + 1];
      next.onopen?.();
      fail(next);
    }
    const end = session.getSnapshot();
    session.dispose();
    expect(end).toMatchObject({ phase: 'closed', closedReason: 'reconnect-failed' });
    expect(handoff).toHaveBeenCalledExactlyOnceWith('reconnect-failed');
    expect(readOnly).toHaveBeenLastCalledWith(false);
    expect(handoff.mock.invocationCallOrder[0]).toBeLessThan(readOnly.mock.invocationCallOrder.at(-1)!);
    session['handleRoomClosed']('host-timeout');
    expect(handoff).toHaveBeenCalledOnce();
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

  describe('heartbeat RTT', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      vi.stubGlobal('window', { ...window, setInterval, clearInterval });
      vi.spyOn(Date, 'now').mockReturnValue(123456);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    function pings(ws: MockWebSocket): number[] {
      return ws.sent.map(line => JSON.parse(line)).filter(msg => msg.type === 'ping').map(msg => msg.t);
    }

    it('probes on open and every five seconds, publishing only changed rounded RTTs', async () => {
      const { session, ws } = await editableRoom(false);
      expect(session.getSnapshot().latencyMs).toBeNull();
      expect(pings(ws)).toEqual([]);
      ws.onopen?.();
      expect(pings(ws)).toEqual([expect.any(Number)]);
      const [first] = pings(ws);
      const listener = vi.fn();
      session.subscribe(listener);
      ws.receive({ type: 'pong', t: first + 1 });
      ws.onmessage?.({ data: JSON.stringify({ type: 'pong', t: String(first) }) });
      expect(listener).not.toHaveBeenCalled();
      nowMs += 79.6;
      ws.receive({ type: 'pong', t: first });
      expect(session.getSnapshot().latencyMs).toBe(80);
      nowMs += 100;
      ws.receive({ type: 'pong', t: first });
      vi.advanceTimersByTime(4999);
      expect(pings(ws)).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(pings(ws)).toHaveLength(2);
      const second = pings(ws)[1];
      expect(second).not.toBe(first);
      nowMs += 80;
      ws.receive({ type: 'pong', t: second });
      expect(listener).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(5000);
      expect(pings(ws)).toHaveLength(3);
      nowMs += 181;
      ws.receive({ type: 'pong', t: pings(ws)[2] });
      expect(session.getSnapshot().latencyMs).toBe(181);
      expect(listener).toHaveBeenCalledTimes(2);
      session.dispose();
    });

    it('bounds unanswered probes and ignores evicted, out-of-order and non-finite samples', async () => {
      const { session, ws } = await editableRoom(false);
      ws.onopen?.();
      vi.advanceTimersByTime(10 * 5000);
      const sent = pings(ws);
      expect(new Set(sent).size).toBe(11);
      expect(session['pendingPings'].size).toBeLessThanOrEqual(8);
      nowMs += 50;
      ws.receive({ type: 'pong', t: sent[0] });
      expect(session.getSnapshot().latencyMs).toBeNull();
      ws.receive({ type: 'pong', t: sent[10] });
      nowMs += 50;
      ws.receive({ type: 'pong', t: sent[9] });
      expect(session.getSnapshot().latencyMs).toBe(50);
      vi.advanceTimersByTime(5000);
      nowMs = NaN;
      ws.receive({ type: 'pong', t: pings(ws)[11] });
      expect(session.getSnapshot().latencyMs).toBe(50);
      expect(session['pendingPings'].size).toBe(0);
      session.dispose();
    });

    it('clears stale latency after unanswered heartbeats and restores it on recovery', async () => {
      const { session, ws } = await editableRoom(false);
      ws.onopen?.();
      nowMs += 20;
      ws.receive({ type: 'pong', t: pings(ws)[0] });
      expect(session.getSnapshot().latencyMs).toBe(20);
      vi.advanceTimersByTime(3 * 5000);
      expect(session.getSnapshot().latencyMs).toBe(20);
      vi.advanceTimersByTime(5000);
      expect(session.getSnapshot().latencyMs).toBeNull();
      nowMs += 35;
      ws.receive({ type: 'pong', t: pings(ws).at(-1)! });
      expect(session.getSnapshot().latencyMs).toBe(35);
      session.dispose();
    });

    it('does not track a failed send and retries on the next tick', async () => {
      const { session, ws } = await editableRoom(false);
      vi.spyOn(ws, 'send').mockImplementationOnce(() => { throw new Error('send failed'); });
      ws.onopen?.();
      expect(session['pendingPings'].size).toBe(0);
      vi.advanceTimersByTime(5000);
      ws.receive({ type: 'pong', t: pings(ws)[0] });
      expect(session.getSnapshot().latencyMs).toBe(0);
      session.dispose();
    });

    it.each(['disconnect', 'resync'])('isolates probes across %s even with a frozen clock', async reason => {
      const { session, ws, welcome } = await editableRoom(false);
      ws.onopen?.();
      nowMs += 42;
      ws.receive({ type: 'pong', t: pings(ws)[0] });
      expect(session.getSnapshot().latencyMs).toBe(42);
      vi.advanceTimersByTime(5000);
      const stale = pings(ws)[1];
      const next = await reconnect(ws, reason === 'resync' ? () => session['requestAuthoritativeMap']() : undefined);
      expect(session.getSnapshot()).toMatchObject({ phase: 'reconnecting', latencyMs: null });
      expect(session['pendingPings'].size).toBe(0);
      next.onopen?.();
      next.receive(welcome);
      const [current] = pings(next);
      expect(current).toEqual(expect.any(Number));
      expect(current).not.toBe(stale);
      ws.receive({ type: 'pong', t: current });
      next.receive({ type: 'pong', t: stale });
      expect(session.getSnapshot()).toMatchObject({ phase: 'connected', latencyMs: null });
      nowMs += 25;
      next.receive({ type: 'pong', t: current });
      expect(session.getSnapshot().latencyMs).toBe(25);
      vi.advanceTimersByTime(5000);
      expect(pings(next)).toHaveLength(2);
      session.dispose();
    });

    it.each(['join', 'host'])('clears the previous room RTT when switching directly via %s', async mode => {
      const { session, ws, snapshot } = await editableRoom(false);
      ws.onopen?.();
      nowMs += 32;
      ws.receive({ type: 'pong', t: pings(ws)[0] });
      expect(session.getSnapshot().latencyMs).toBe(32);
      if (mode === 'join') await session.joinRoom('abc123');
      else await session.startHosting(snapshot, { audio: null, background: null, embeddedSamples: [] });
      expect(session.getSnapshot()).toMatchObject({ phase: mode === 'join' ? 'joining' : 'starting', latencyMs: null });
      session.dispose();
    });

    it.each(['stop', 'room-closed'])('clears latency and stops probing on %s', async reason => {
      const { session, ws } = await editableRoom(false);
      ws.onopen?.();
      nowMs += 23;
      ws.receive({ type: 'pong', t: pings(ws)[0] });
      expect(session.getSnapshot().latencyMs).toBe(23);
      vi.advanceTimersByTime(5000);
      if (reason === 'stop') await session.stop();
      else ws.receive({ type: 'room-closed', reason: 'host-timeout' });
      ws.receive({ type: 'pong', t: pings(ws)[1] });
      vi.advanceTimersByTime(5000);
      expect(pings(ws)).toHaveLength(2);
      expect(session['pendingPings'].size).toBe(0);
      expect(session.getSnapshot()).toMatchObject({ phase: reason === 'stop' ? 'idle' : 'closed', latencyMs: null });
      session.dispose();
    });
  });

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
    const op = { kind: 'patch-bookmarks' as const, add: [42] };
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
    const local = { kind: 'patch-bookmarks' as const, add: [123] };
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
      { kind: 'patch-objects', patches: [{ id: 'a', time: 1 }] },
      { kind: 'patch-timing-points', patch: { remove: ['timing'] } },
    ] }] };
    expect(liveOpsConflict(batch, { kind: 'batch', ops: [sample('else'), remove('b')] })).toBe(false);
    expect(liveOpsConflict(remove('a'), batch)).toBe(true);
    expect(liveOpsConflict(batch, sample('kick'))).toBe(true);
    expect(liveOpsConflict(batch, { kind: 'patch-timing-points', patch: { remove: ['timing'] } })).toBe(true);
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
    edit({ kind: 'patch-bookmarks', add: [99] });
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
    const accepted: LiveAtomicOp = { kind: 'patch-bookmarks', add: [10] };
    const next = edit(accepted);
    ws.receive({ type: 'error', message: 'limit', opId: rejected, authoritativeMap: snapshot });
    expect(getEditor().hitObjects).toHaveLength(0);
    expect(getEditor().events.background).toBeFalsy();
    expect(getEditor().editor.bookmarks).toEqual([10]);
    ws.receive({ type: 'op', actorId: 'other', mapId: 'current', rev: 2, opId: 'other-edit', op: { kind: 'patch-bookmarks', add: [20] } });
    expect(getEditor().editor.bookmarks).toEqual([10, 20]); // pending local change still overlays the confirmed edit
    ws.receive({ type: 'op', actorId: self.clientId, mapId: 'current', rev: 3, opId: next, op: accepted });
    expect(getEditor().editor.bookmarks).toEqual([10, 20]);
    expect(callbacks.onRemoteMapSnapshot).not.toHaveBeenCalled();
    expect(session.canEdit).toBe(true);
    session.dispose();
  });

  it.each([true, false])('restores confirmed state when a legacy worker rejects without a snapshot (host=%s)', async isHost => {
    const { session, ws, edit, getEditor, welcome, snapshot, callbacks } = await editableRoom(isHost);
    const opId = edit({ kind: 'patch-bookmarks', add: [99] });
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

  it.each([true, false])('negotiates patch support and resyncs on unknown operations (host=%s)', async host => {
    const { session, ws } = await editableRoom(host);
    const params = new URL(ws.url).searchParams;
    expect.soft(params.get('proto')).toBe('2');
    expect.soft(params.get('patchOps')).toBe('1');
    const unknown = { type: 'op', actorId: 'other', mapId: 'current', rev: 2, opId: 'future',
      op: { kind: 'future-op' } } as unknown as LiveServerToClientMessage;
    ws.receive(unknown);
    expect(session.getSnapshot().phase).toBe('reconnecting');
    expect(session.canEdit).toBe(false);
    session.dispose();
  });

  it('requests a fresh welcome on a revision gap instead of applying an incomplete log', async () => {
    const { session, ws, getEditor } = await editableRoom(true);
    ws.receive({ type: 'op', actorId: 'other', mapId: 'current', rev: 3, opId: 'gap', op: { kind: 'patch-bookmarks', add: [30] } });
    expect(getEditor().editor.bookmarks).toEqual([]);
    expect(session.getSnapshot().phase).toBe('reconnecting');
    session.dispose();
  });

  it('resyncs an uncorrelated worker rejection but leaves pending edits alone on chat errors', async () => {
    const { session, ws, edit, getEditor } = await editableRoom(true);
    edit({ kind: 'patch-bookmarks', add: [99] });
    ws.receive({ type: 'error', clientMsgId: 'chat', message: 'chat' });
    expect(getEditor().editor.bookmarks).toEqual([99]);
    ws.receive({ type: 'error', message: '消息体积超出限制' });
    expect(session.getSnapshot().phase).toBe('reconnecting');
    session.dispose();
  });

  it('rolls back a locally oversized timing op without sending an unidentifiable frame', async () => {
    const { session, ws, getEditor } = await editableRoom(true);
    const before = ws.sent.length;
    const timingPoints = [{ id: 't', time: 0, beatLength: 500, meter: 4, sampleSet: 'normal' as const, sampleIndex: 0,
      volume: 80, uninherited: true, effects: 0, raw: '谱'.repeat(600_000) }];
    getEditor().timingPoints = timingPoints;
    session.sendLocalOp({ kind: 'patch-timing-points', patch: { add: timingPoints } });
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

  it('ignores non-host RTC signals, rejects invalid ops, and sanitizes snapshot assets', async () => {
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

    // Non-host rtc-signal ignored on viewer side
    const handleSignalSpy = vi.spyOn(LiveRtcMesh.prototype, 'handleSignal');
    ws.receive({
      type: 'rtc-signal',
      from: 'viewer-2',
      signal: { kind: 'offer', sdp: 'v=0-rogue' },
    });
    expect(handleSignalSpy).not.toHaveBeenCalled();

    const protoPayload = JSON.parse(
      '{"audio":{"filename":"ok.mp3","sha256":"' +
        'b'.repeat(64) +
        '","size":1024},"embeddedSamples":{"__proto__":{"filename":"bad.wav","sha256":"' +
        'c'.repeat(64) +
        '","size":100},"../evil.wav":{"filename":"../evil.wav","sha256":"' +
        'c'.repeat(64) +
        '","size":100}}}',
    );
    ws.receive({
      type: 'map-snapshot',
      snapshot: { mapId: 'm-2', rev: 1, formatVersion: 14, beatmap: createEmptyBeatmapData(),
        sampleMap: {}, assets: protoPayload },
    });
    const sanitized = session.viewerManifest;
    expect(sanitized.audio?.filename).toBe('ok.mp3');
    expect(Object.keys(sanitized.embeddedSamples)).toEqual([]);

    // An invalid operation on the current map closes this socket and requests a fresh welcome.
    ws.receive({
      type: 'op',
      rev: 2,
      mapId: 'm-2',
      actorId: 'host',
      opId: 'bad-op',
      op: { kind: 'set-sample-file', key: '__proto__', source: { kind: 'embedded', filename: 'x.wav' } } as unknown as never,
    });
    expect(callbacks.onRemoteOp).not.toHaveBeenCalled();
    expect(session.getSnapshot().phase).toBe('reconnecting');

    session.dispose();
  });

  it('uses fetch instead of XHR for single-blob upload when desktop bridge exposes shell.localServer', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const xhrOpen = vi.fn();
    class SpyXhr {
      open = xhrOpen;
    }
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('XMLHttpRequest', SpyXhr as unknown as typeof XMLHttpRequest);
    const prevDesktop = (globalThis.window as unknown as Record<string, unknown>).hitsoundboxDesktop;
    (globalThis.window as unknown as Record<string, unknown>).hitsoundboxDesktop = {
      shell: { localServer: true },
    };
    try {
      const onProgress = vi.fn();
      const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' });
      await liveApi.uploadLiveBlob('room1', 'a'.repeat(64), blob, 'tok', undefined, onProgress);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(xhrOpen).not.toHaveBeenCalled();
      expect(onProgress).toHaveBeenCalledWith(4, 4);
    } finally {
      (globalThis.window as unknown as Record<string, unknown>).hitsoundboxDesktop = prevDesktop;
      vi.unstubAllGlobals();
    }
  });

  it('resets hostFullUploadStartedForMapId on full fallback failure so same mapId can retry', async () => {
    const audioBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/mpeg' });
    const audioSha = await sha256Blob(audioBlob);
    const beatmap = createEmptyBeatmapData();
    beatmap.metadata.beatmapSetId = 55555;

    const hostSelf = makeParticipant({
      clientId: 'h1',
      username: 'Host',
      isHost: true,
      isGuest: false,
      canEdit: true,
    });
    const roomInfo = {
      hostClientId: 'h1',
      hostUsername: 'Host',
      hostConnected: true,
      hostGraceUntil: null,
      allowAllEdit: false,
      allowViewerDraw: true,
      allowViewerChat: true,
      createdAt: Date.now(),
    };
    let checkAttempts = 0;
    vi.spyOn(liveApi, 'createLiveRoom').mockResolvedValue({
      code: 'fb1234',
      shareUrl: 'https://hitsoundbox.com/l/fb1234',
      wsUrl: 'wss://hitsoundbox.com/api/live/rooms/fb1234/ws?ticket=h1',
      editToken: 'tok-host',
      expiresAt: Date.now() + 60_000,
      self: hostSelf,
    });
    vi.spyOn(liveApi, 'checkLiveBlobs').mockImplementation(async (_code, hashes) => {
      checkAttempts++;
      if (checkAttempts === 1) throw new liveApi.LiveApiError('transient failure', 400);
      return { existing: [], missing: [...hashes] };
    });
    const uploadSpy = vi.spyOn(liveApi, 'uploadLiveBlob').mockResolvedValue();

    const session = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onRemoteOp: () => {},
      onRemoteAudio: () => {},
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: () => {},
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
      onToast: vi.fn(),
    });

    await session.startHosting(
      {
        mapId: 'map-fb',
        rev: 0,
        formatVersion: 14,
        beatmap,
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
      {
        audio: { filename: 'audio.mp3', blob: audioBlob },
        background: null,
        embeddedSamples: [],
        mirrorSetId: 55555,
        mirrorVerified: true,
      },
    );
    const ws = MockWebSocket.instances.at(-1)!;
    ws.receive({
      type: 'welcome',
      code: 'fb1234',
      editToken: 'tok-host',
      self: hostSelf,
      room: roomInfo,
      participants: [hostSelf],
      map: null,
    });
    await vi.waitFor(() => expect(ws.sent.some((line) => JSON.parse(line).type === 'map-snapshot')).toBe(true));
    ws.receive({ type: 'map-snapshot-ack', mapId: 'map-fb', rev: 1 });
    await vi.waitFor(() => expect(ws.sent.some((line) => JSON.parse(line).type === 'assets-updated')).toBe(true));

    // First full fallback fails in checkLiveBlobs
    ws.receive({ type: 'rtc-signal', from: 'v1', signal: { kind: 'asset-fallback', mapId: 'map-fb' } });
    await vi.waitFor(() => expect(checkAttempts).toBe(1));
    await Promise.resolve();
    expect(uploadSpy).not.toHaveBeenCalled();

    // Second full fallback for the SAME mapId must NOT be permanently short-circuited
    ws.receive({ type: 'rtc-signal', from: 'v1', signal: { kind: 'asset-fallback', mapId: 'map-fb' } });
    await vi.waitFor(() => expect(uploadSpy).toHaveBeenCalledTimes(1));
    expect(uploadSpy.mock.calls[0]?.[1]).toBe(audioSha);
    session.dispose();
  });

  it('aborts streaming R2 blob download without Content-Length once LIVE_MAX_BLOB_BYTES is exceeded', async () => {
    const cancelSpy = vi.fn(async () => {});
    const hugeChunk = new Uint8Array(10 * 1024 * 1024); // 10 MiB per chunk -> >32 MiB on 4th chunk
    let pullCount = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pullCount++;
        controller.enqueue(hugeChunk);
      },
      cancel: cancelSpy,
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 200 })));

    const session = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onRemoteOp: () => {},
      onRemoteAudio: () => {},
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: () => {},
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
    });

    await expect(
      (session as unknown as { fetchAssetBlobFromR2: (code: string, sha: string) => Promise<Blob> })
        .fetchAssetBlobFromR2('room1', 'd'.repeat(64)),
    ).rejects.toThrow(/超过大小限制/);
    expect(pullCount).toBeLessThanOrEqual(5);
    expect(cancelSpy).toHaveBeenCalled();
    session.dispose();
  });

  it('skips LiveRtcMesh and uses external blobBaseUrl with omit credentials in server-only mode', async () => {
    MockPeerConnection.instances.length = 0;
    const host = makeParticipant({ clientId: 'h1', isHost: true, isGuest: false, osuId: 1, canEdit: true });
    const viewer = makeParticipant({ clientId: 'v1', isHost: false, isGuest: true, osuId: null, canEdit: false });
    vi.spyOn(liveApi, 'createLiveRoom').mockResolvedValueOnce({
      code: 'srv123',
      shareUrl: 'https://hitsoundbox.com/l/srv123',
      wsUrl: 'wss://live.hitsoundbox.com/api/live/rooms/srv123/ws?ticket=t1',
      blobBaseUrl: 'https://live.hitsoundbox.com',
      transportMode: 'server-only',
      editToken: 'tok-1',
      expiresAt: Date.now() + 60_000,
      self: host,
    });
    const session = new LiveSession({
      onRemoteMapSnapshot: () => {},
      onRemoteOp: () => {},
      onRemoteAudio: () => {},
      onRemoteBackground: () => {},
      onRemoteEmbeddedSample: () => {},
      onFollowPlaybackSync: () => true,
      onReadOnlyChange: () => {},
    });
    await session.startHosting({
      mapId: 'm1',
      rev: 1,
      beatmap: createEmptyBeatmapData(),
      formatVersion: 14,
      sampleMap: {},
      assets: { audio: null, background: null, embeddedSamples: {} },
    }, { audio: null, background: null, embeddedSamples: [] }, 'Room');
    const ws = MockWebSocket.instances[MockWebSocket.instances.length - 1];
    expect(ws.url.startsWith('wss://live.hitsoundbox.com/api/live/rooms/srv123/ws?')).toBe(true);
    ws.receive({
      type: 'welcome',
      code: 'srv123',
      self: host,
      room: {
        hostClientId: 'h1',
        hostUsername: 'h1',
        hostConnected: true,
        hostGraceUntil: null,
        allowAllEdit: false,
        allowViewerDraw: true,
        allowViewerChat: true,
      },
      participants: [host, viewer],
      map: null,
      editToken: 'tok-1',
    });
    expect(MockPeerConnection.instances).toHaveLength(0);

    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ existing: [], missing: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    await liveApi.checkLiveBlobs('srv123', ['a'.repeat(64)], 'tok-1', undefined, 'https://live.hitsoundbox.com');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://live.hitsoundbox.com/api/live/rooms/srv123/blobs/check',
      expect.objectContaining({ credentials: 'omit' }),
    );
    expect(liveApi.liveBlobUrl('srv123', 'a'.repeat(64), 'https://live.hitsoundbox.com')).toBe(
      `https://live.hitsoundbox.com/api/live/rooms/srv123/blobs/${'a'.repeat(64)}`,
    );
    session.dispose();
  });
});
