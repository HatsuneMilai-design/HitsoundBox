import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData, type EditorBeatmapData } from '@/editor/beatmap/types';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { AddObjectCommand, RemoveObjectsCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { applyRemoteOpToBeatmap, buildLiveOpFromEvents } from '@/editor/live/beatmapSync';
import { createCircle } from '@/editor/objects/hitObject';
import * as liveApi from '@/editor/live/liveApi';
import * as liveMirror from '@/editor/live/liveMirror';
import { LiveRtcMesh } from '@/editor/live/rtcMesh';
import { decodeP2pAssetChunk, P2P_ASSET_CHUNK_BYTES, P2P_MAX_CONCURRENT_STREAMS } from '@/editor/live/liveAssetTransfer';
import { LiveSession } from '@/editor/live/liveSession';
import { entryKey } from '@/lib/api';
import { isValidLiveOp, liveOpsConflict, liveOpUsesPipeLibraryKey, LIVE_MAX_EMBEDDED_SAMPLE_KEYS, LIVE_MAX_SNAPSHOT_BYTES, type LiveMapSnapshot,
  type LiveServerToClientMessage } from '@/editor/live/protocol';

beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('window', globalThis); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function host(snapshotAck?: boolean) {
  const onReconciledBeatmap = vi.fn<(data: EditorBeatmapData) => void>();
  const onRemoteOp = vi.fn();
  const onReadOnlyChange = vi.fn();
  const onToast = vi.fn();
  const session = new LiveSession({
    onReconciledBeatmap, onReadOnlyChange, onRemoteMapSnapshot: vi.fn(), onRemoteOp, onToast,
    onRemoteAudio: vi.fn(), onRemoteBackground: vi.fn(), onRemoteEmbeddedSample: vi.fn(),
    onFollowPlaybackSync: vi.fn(() => true),
  });
  const send = vi.fn<LiveSession['sendWs']>(() => true);
  const sync = vi.fn(async () => {});
  Object.assign(session, { sendWs: send, initRtcMesh: vi.fn(), syncHostAssets: sync, updateLocalPresence: vi.fn() });
  const receive = (msg: LiveServerToClientMessage) => session['handleServerMessage'](msg);
  const welcome = (map: LiveMapSnapshot | null, isHost = true) => receive({
    type: 'welcome', code: 'room', participants: [], map, snapshotAck, editToken: 'edit',
    self: { isHost, canEdit: true, clientId: isHost ? 'host' : 'viewer', username: 'host', isGuest: false,
      color: '#fff', osuId: null, timeMs: 0, rate: 1, isPlaying: false, followClientId: null },
    room: { hostClientId: 'host', hostUsername: 'host', hostConnected: true, hostGraceUntil: null,
      allowAllEdit: true, allowViewerDraw: true },
  });
  welcome(null);
  const snapshot: LiveMapSnapshot = { mapId: 'new', rev: 1, beatmap: createEmptyBeatmapData(),
    formatVersion: 14, sampleMap: {}, assets: { audio: null, background: null, embeddedSamples: {} } };
  const publish = () => session.syncHostMapSwitch(snapshot, { audio: null, background: null, embeddedSamples: [] });
  const ack = (mapId = 'new') => receive({ type: 'map-snapshot-ack', mapId, rev: 1 });
  return { session, send, sync, receive, welcome, snapshot, publish, ack, onRemoteOp, onReconciledBeatmap, onReadOnlyChange, onToast };
}

it.each(['rejection', 'timeout'])('allows the host to restart after snapshot %s', reason => {
  const { session, publish, receive } = host(true);
  const stop = vi.spyOn(session, 'stop').mockResolvedValue();
  const start = vi.fn();
  const source = readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8');
  const toggle = source.slice(source.indexOf('const toggleLiveBroadcast = '), source.indexOf('const ensureProjectId = useCallback'));
  const { outputText } = ts.transpileModule(toggle, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const run = new Function('liveSessionRef', 'startLiveBroadcast', 'useCallback', 'setLiveRoomCode', 'toast',
    outputText + 'toggleLiveBroadcast();');
  publish();
  if (reason === 'timeout') vi.advanceTimersByTime(10_000);
  else receive({ type: 'error', snapshotMapId: 'new', message: 'rejected' });
  run({ current: session }, start, (fn: unknown) => fn, vi.fn(), { info: vi.fn() });
  expect.soft(session.isHost).toBe(false);
  expect.soft(session.isActive).toBe(false);
  expect.soft(session.getSnapshot()).toMatchObject({
    phase: 'closed', closedReason: 'disconnected',
    error: reason === 'timeout' ? '等待谱面确认超时，已断开协作并保留本地工程' : 'rejected',
    code: null, shareUrl: null, self: null, room: null, participants: [], followClientId: null,
    hostDifficultyId: null, viewingDifficultyId: null, availableDifficultyIds: [], mirrorSetId: null,
    penActive: false, audioUnlockNeeded: false, uploadProgress: null,
  });
  expect.soft(stop).not.toHaveBeenCalled();
  expect(start).toHaveBeenCalledOnce();
});

it('disconnects after 10s without a matching ACK, retaining the local edit', () => {
  const { session, publish, ack, sync, onReadOnlyChange, onReconciledBeatmap } = host(true);
  publish();
  session.sendLocalOp(edit);
  ack('old');
  vi.advanceTimersByTime(9999);
  expect(session.isActive).toBe(true);
  vi.advanceTimersByTime(1);
  expect(session.getSnapshot()).toMatchObject({ phase: 'closed', closedReason: 'disconnected' });
  ack();
  expect(sync).not.toHaveBeenCalled();
  expect(onReconciledBeatmap).not.toHaveBeenCalled();
  expect(onReadOnlyChange).toHaveBeenLastCalledWith(false);
});

it.each([true, false])('clears the pending confirmation timer on reconnect and ACK (modern=%s)', modern => {
  const { session, publish, ack, welcome, snapshot } = host(modern);
  const before = vi.getTimerCount();
  publish();
  expect(vi.getTimerCount()).toBe(before + 1);
  session['scheduleReconnect'](true);
  expect(vi.getTimerCount()).toBe(before + 1);
  welcome(snapshot);
  ack();
  expect(session.mapId).toBe('new');
  session.beginHostMapSwitch();
  publish();
  ack();
  expect(vi.getTimerCount()).toBe(before + 1);
  publish();
  session['teardownConnections'](false);
  expect(vi.getTimerCount()).toBe(before);
});

const edit = { kind: 'set-bookmarks' as const, bookmarks: [12] };

it('waits for the matching ack before committing, uploading and flushing in order', () => {
  const { session, publish, send, sync, ack } = host(true);
  publish();
  const op = structuredClone(edit);
  session.sendLocalOp(op);
  op.bookmarks[0] = 20;
  session.sendLocalOp(op);
  ack('old');
  vi.advanceTimersByTime(1000);
  expect(session['currentMapId']).toBeNull();
  expect(sync).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  ack();
  ack();
  expect(session.mapId).toBe('new');
  expect(sync).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenNthCalledWith(2, expect.objectContaining({ type: 'op', mapId: 'new', op: edit }));
  expect(send).toHaveBeenNthCalledWith(3, expect.objectContaining({ type: 'op', mapId: 'new', op }));
});

it('gives legacy Workers 600ms to reject a snapshot', () => {
  const { session, publish, send } = host();
  publish();
  session.sendLocalOp(edit);
  vi.advanceTimersByTime(599);
  expect(session['currentMapId']).toBeNull();
  vi.advanceTimersByTime(1);
  expect(session.mapId).toBe('new');
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ mapId: 'new', op: edit }));
});

it.each([true, false])('disconnects on snapshot rejection without resetting the host (ack=%s)', modern => {
  const { session, publish, receive, sync, onReconciledBeatmap, onReadOnlyChange } = host(modern);
  publish();
  session.sendLocalOp(edit);
  receive({ type: 'error', snapshotMapId: 'old', message: 'stale' });
  expect(session.isActive).toBe(true);
  receive({ type: 'error', snapshotMapId: modern ? 'new' : undefined, message: 'rejected' });
  vi.advanceTimersByTime(1000);
  expect(session.getSnapshot()).toMatchObject({ phase: 'closed', closedReason: 'disconnected', error: 'rejected' });
  expect(onReadOnlyChange).toHaveBeenLastCalledWith(false);
  expect(onReconciledBeatmap).not.toHaveBeenCalled();
  expect(sync).not.toHaveBeenCalled();
});

it.each(['invalid', 'oversized', 'samples'])('refuses a locally %s snapshot before sending', reason => {
  const { session, snapshot, publish, send, onReconciledBeatmap } = host(true);
  if (reason === 'invalid') snapshot.beatmap.sampleFiles['CONSTRUCTOR'] = { kind: 'embedded', filename: 'bad.wav' };
  if (reason === 'oversized') snapshot.beatmap.metadata.title = '谱'.repeat(Math.ceil(LIVE_MAX_SNAPSHOT_BYTES / 3));
  if (reason === 'samples') snapshot.assets.embeddedSamples = Object.fromEntries(
    Array.from({ length: LIVE_MAX_EMBEDDED_SAMPLE_KEYS + 1 }, (_, i) => [String(i), { filename: i + '.wav', sha256: 'a'.repeat(64), size: 1 }]));
  publish();
  expect(send).not.toHaveBeenCalled();
  expect(session.isActive).toBe(false);
  expect(onReconciledBeatmap).not.toHaveBeenCalled();
});

it('disconnects on a rejected asset update after ACK without replacing the local project', () => {
  const { session, publish, ack, receive, onReadOnlyChange, onReconciledBeatmap, onToast } = host(true);
  publish();
  ack();
  session.sendLocalOp(edit);
  receive({ type: 'error', snapshotMapId: 'old', message: 'stale' });
  expect(session.isActive).toBe(true);
  receive({ type: 'error', snapshotMapId: 'new', message: 'assets rejected' });
  expect(session.getSnapshot()).toMatchObject({ phase: 'closed', closedReason: 'disconnected', error: 'assets rejected' });
  expect(onToast).toHaveBeenLastCalledWith('error', 'assets rejected');
  expect(onReadOnlyChange).toHaveBeenLastCalledWith(false);
  expect(onReconciledBeatmap).not.toHaveBeenCalled();
});

it.each([false, true])('preflights the projected UTF-8 manifest at the byte limit (mirror=%s)', mirror => {
  const sha256 = 'a'.repeat(64);
  const file = (filename: string) => ({ filename, blob: new Blob(['a'], { type: 'audio/wav' }) });
  const ref = (filename: string) => ({ filename, size: 1, contentType: 'audio/wav', sha256 });
  const input = {
    audio: file('track.wav'), background: file('bg.jpg'), embeddedSamples: [file('鼓.WAV')],
    difficulties: [{ id: 'hard', ...file('hard.osu') }], backgroundFiles: [file('Alt.jpg')],
    ...(mirror ? { mirrorSetId: 42, mirrorVerified: true, mirrorSampleNames: new Set<string>() } : {}),
  };
  const embeddedSamples = { '鼓.wav': ref('鼓.WAV') };
  const assets = mirror ? {
    audio: null, background: null, embeddedSamples, mirrorSetId: 42,
    mirrorHashes: { audio: sha256, background: sha256, 'sample:鼓.wav': sha256 },
  } : {
    audio: ref('track.wav'), background: ref('bg.jpg'), embeddedSamples,
    difficulties: { hard: ref('hard.osu') }, backgroundFiles: { 'alt.jpg': ref('Alt.jpg') },
  };
  for (const excess of [0, 1]) {
    const { session, snapshot, send } = host(true);
    if (mirror) snapshot.beatmap.metadata.beatmapSetId = 42;
    const base = new TextEncoder().encode(JSON.stringify({ ...snapshot, assets })).byteLength;
    snapshot.beatmap.metadata.title = 'a'.repeat(LIVE_MAX_SNAPSHOT_BYTES - base + excess);
    session.syncHostMapSwitch(snapshot, input);
    expect(send.mock.calls.length).toBe(excess ? 0 : 1);
    expect(session.isActive).toBe(!excess);
    if (!excess) expect(send.mock.calls[0][0]).toMatchObject({ snapshot: { assets: { audio: null } } });
  }
});

function localSamples(count: number) {
  return Array.from({ length: count }, (_, i) => ({ filename: i + '.wav', blob: new Blob(['a']) }));
}

it('counts the union of existing and locally published sample keys before sending', () => {
  const { session, snapshot, send } = host(true);
  snapshot.assets.embeddedSamples['extra.wav'] = { filename: 'extra.wav', sha256: 'a'.repeat(64), size: 1 };
  session.syncHostMapSwitch(snapshot, { audio: null, background: null,
    embeddedSamples: localSamples(LIVE_MAX_EMBEDDED_SAMPLE_KEYS) });
  expect(send).not.toHaveBeenCalled();
  expect(session.isActive).toBe(false);
});

it('excludes mirrored, unsafe and duplicate case-insensitive keys from the union', () => {
  const { session, snapshot, send } = host(true);
  snapshot.assets.embeddedSamples['0.wav'] = { filename: '0.wav', sha256: 'a'.repeat(64), size: 1 };
  session.syncHostMapSwitch(snapshot, { audio: null, background: null, mirrorSetId: 42,
    mirrorVerified: true, mirrorSampleNames: new Set(['base.wav']),
    embeddedSamples: [...localSamples(LIVE_MAX_EMBEDDED_SAMPLE_KEYS),
      ...['base.WAV', '0.WAV', 'constructor'].map(filename => ({ filename, blob: new Blob(['a']) }))] });
  expect(send).toHaveBeenCalledOnce();
});

it('rechecks actual upload keys after hashing before publishing assets', async () => {
  const { session, snapshot, publish, ack, send } = host(true);
  publish();
  ack();
  send.mockClear();
  const upload = vi.fn(async () => {});
  Object.assign(session, { uploadTasksToR2: upload });
  await LiveSession.prototype['syncHostAssets'].call(session, 'room', 'new', {
    audio: null, background: null, embeddedSamples: localSamples(LIVE_MAX_EMBEDDED_SAMPLE_KEYS + 1),
  }, snapshot);
  expect(upload).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(session.isActive).toBe(false);
});

it.each(['single', 'manifest', 'p2p'] as const)('discards stale %s downloads on replacement, deletion or session change', async path => {
  for (const reason of ['replace', 'delete', 'epoch', 'local']) {
    const { session, publish, ack } = host(true);
    publish();
    ack();
    const asset = { filename: 'Kick.wav', sha256: 'a'.repeat(64), size: 1 };
    const manifest = { audio: null, background: null, embeddedSamples: { 'kick.wav': asset } };
    Object.assign(session, path === 'p2p' ? { p2pAssets: manifest } : { currentAssets: manifest });
    const receive = vi.fn();
    session['callbacks'].onRemoteEmbeddedSample = receive;
    const download = vi.fn(async () => new Blob(['old']));
    Object.assign(session, { fetchAssetBlobPreferP2p: download });
    const pending = path === 'single' ? session['downloadSingleSample']('room', asset)
      : session['syncRemoteAssets']('room', 'new');
    expect(download).toHaveBeenCalledOnce();
    if (reason === 'epoch') session['sessionEpoch']++;
    if (reason === 'replace') session['currentAssets'].embeddedSamples['kick.wav'] = { ...asset, sha256: 'b'.repeat(64) };
    if (reason === 'delete') Reflect.deleteProperty(manifest.embeddedSamples, 'kick.wav');
    if (reason === 'local') session.invalidateEmbeddedSample('KICK.WAV');
    await pending;
    expect(receive, reason).not.toHaveBeenCalled();
    expect(session['appliedEmbeddedShas'].has('kick.wav')).toBe(false);
  }
});

it.each(['before hash', 'during hash', 'shared', 'disconnect'])('guards the actual HTTP download %s', async reason => {
  const { session, publish, ack } = host(true);
  publish();
  ack();
  const sha256 = 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb';
  const asset = { filename: 'kick.wav', size: 1, sha256 };
  const other = { ...asset, filename: 'snare.wav' };
  const received: string[] = [];
  session['callbacks'].onRemoteEmbeddedSample = name => { received.push(name); };
  session['currentAssets'].embeddedSamples = { 'kick.wav': asset, 'snare.wav': other };
  const blob = new Blob(['a']);
  const read = vi.spyOn(blob, 'arrayBuffer').mockImplementation(async () => {
    if (reason === 'during hash') session['sessionEpoch']++;
    return new Uint8Array([97]).buffer;
  });
  const fetch = vi.fn(async () => ({ ok: true, headers: new Headers(), blob: async () => {
    if (reason === 'disconnect') session['teardownConnections'](false);
    else if (reason !== 'during hash') session.invalidateEmbeddedSample('kick.wav');
    return blob;
  } }));
  vi.stubGlobal('fetch', fetch);
  const pending = session['downloadSingleSample']('room', asset);
  if (reason === 'shared') await session['downloadSingleSample']('room', other);
  await pending;
  expect(fetch).toHaveBeenCalledOnce();
  expect(received).toEqual(reason === 'shared' ? ['snare.wav'] : []);
  if (reason === 'before hash') expect(read).not.toHaveBeenCalled();
  expect(session['downloadedBlobs'].has(sha256)).toBe(reason === 'shared');
});

it('rechecks the binding when a host persistence callback completes', async () => {
  const { session, publish, ack } = host(true);
  publish();
  ack();
  const asset = { filename: 'kick.wav', sha256: 'a'.repeat(64), size: 1 };
  session['currentAssets'].embeddedSamples['kick.wav'] = asset;
  Object.assign(session, { fetchAssetBlobPreferP2p: async () => new Blob(['a']) });
  const applied = vi.fn();
  session['callbacks'].onRemoteEmbeddedSample = async (_, __, current) => {
    await Promise.resolve();
    session.invalidateEmbeddedSample('Kick.WAV');
    applied(current?.());
  };
  await session['downloadSingleSample']('room', asset);
  expect(applied).toHaveBeenCalledWith(false);
  expect(session['appliedEmbeddedShas'].size).toBe(0);
});

it('skips stale single and queued manifest downloads before fetching', async () => {
  const { session, publish, ack } = host(true);
  publish();
  ack();
  const fetch = vi.fn(async () => new Blob(['a']));
  Object.assign(session, { fetchAssetBlobPreferP2p: fetch });
  const asset = { filename: 'lost.wav', sha256: 'a'.repeat(64), size: 1 };
  await session['downloadSingleSample']('room', asset);
  expect(fetch).not.toHaveBeenCalled();
  const refs = session['currentAssets'].embeddedSamples;
  for (let i = 0; i < 20; i++) refs[i + '.wav'] = { ...asset, filename: i + '.wav' };
  const pending = session['syncRemoteAssets']('room', 'new');
  const started = fetch.mock.calls.length;
  for (const k of Object.keys(refs)) delete refs[k];
  await pending;
  expect(fetch).toHaveBeenCalledTimes(started);
});

it.each(['invalid', 'overflow'])('keeps local edits if the pending queue is %s', reason => {
  const { session, publish, send, onReconciledBeatmap } = host(true);
  publish();
  if (reason === 'invalid') session.sendLocalOp({ kind: 'remove-objects', ids: Array(2001).fill('id') });
  else {
    for (let i = 0; i < 256; i++) session.sendLocalOp(edit);
    expect(session.isActive).toBe(true);
    session.sendLocalOp(edit);
  }
  expect(session.isActive).toBe(false);
  expect(send).toHaveBeenCalledOnce();
  expect(onReconciledBeatmap).not.toHaveBeenCalled();
});

it.each([1, 3, null])('retains queued ops on reconnect with accepted rev %s or an older map', rev => {
  const { session, snapshot, publish, welcome, send, ack, onReconciledBeatmap } = host(true);
  publish();
  session.sendLocalOp(edit);
  send.mockClear();
  if (rev === null) {
    welcome({ ...snapshot, mapId: 'old' });
    expect(send).toHaveBeenCalledWith({ type: 'map-snapshot', snapshot });
    expect(session['currentMapId']).toBeNull();
    ack();
  } else {
    const newer = structuredClone(snapshot);
    newer.beatmap.events.background = 'new.jpg';
    welcome({ ...newer, rev });
    if (rev > 1) expect(onReconciledBeatmap).toHaveBeenCalledWith(expect.objectContaining({
      events: expect.objectContaining({ background: 'new.jpg' }),
      editor: expect.objectContaining({ bookmarks: [12] }),
    }));
    else expect(onReconciledBeatmap).not.toHaveBeenCalled();
  }
  expect(send).toHaveBeenCalledTimes(rev === null ? 2 : 1);
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'op', mapId: 'new', op: edit }));
});

it('never rolls the host back to another map after a rejected op', () => {
  const { session, snapshot, publish, receive, send, ack, onReconciledBeatmap } = host(true);
  publish();
  ack();
  session.sendLocalOp(edit);
  const frame = send.mock.lastCall![0];
  if (frame.type !== 'op') throw new Error('expected op');
  const { opId } = frame;
  receive({ type: 'error', opId, message: 'wrong map', authoritativeMap: { ...snapshot, mapId: 'old' } });
  expect(session.isActive).toBe(false);
  expect(onReconciledBeatmap).not.toHaveBeenCalled();
});

it('delivers a collaborator edit received during the legacy wait without echoing it', () => {
  const { session, publish, receive, send, onRemoteOp } = host();
  publish();
  receive({ type: 'op', mapId: 'new', opId: 'remote', actorId: 'peer', op: edit, rev: 2 });
  expect(session['currentMapId']).toBeNull();
  vi.advanceTimersByTime(600);
  expect(onRemoteOp).toHaveBeenCalledWith(edit, 'peer', 2);
  expect(send).toHaveBeenCalledOnce();
});

it('cancels legacy confirmation when a different map starts collecting', () => {
  const { session, publish, sync } = host();
  publish();
  session.beginHostMapSwitch();
  vi.advanceTimersByTime(600);
  expect(session.mapId).toBeNull();
  expect(sync).not.toHaveBeenCalled();
});

it.each([100, 101])('replays concurrent additions in server order only for equal times (local=%i)', time => {
  const { session, snapshot, publish, ack, receive, send, onRemoteOp, onReconciledBeatmap } = host(true);
  const model = new EditorBeatmap(structuredClone(snapshot.beatmap));
  const history = new EditorHistory(model);
  onRemoteOp.mockImplementation(op => applyRemoteOpToBeatmap(model, op));
  onReconciledBeatmap.mockImplementation(data => {
    model.replaceData(data);
    history.discardReplacedModelCommands();
  });
  publish();
  ack();
  const a = createCircle({ id: 'A', time: 100, x: 10, y: 20 });
  const b = createCircle({ id: 'B', time, x: 20, y: 30 });
  history.execute(new AddObjectCommand(b));
  session.sendLocalOp({ kind: 'add-objects', objects: [b] });
  const frame = send.mock.lastCall![0];
  if (frame.type !== 'op') throw new Error('expected op');
  receive({ type: 'op', actorId: 'peer', mapId: 'new', rev: 2, opId: 'peer', op: { kind: 'add-objects', objects: [a] } });
  receive({ ...frame, actorId: 'host', rev: 3 });
  expect(model.objects.map(obj => obj.id)).toEqual(['A', 'B']);
  expect(history.canUndo).toBe(time !== 100);
  expect(onReconciledBeatmap.mock.calls.length > 0).toBe(time === 100);
});

it('conflicts on rounded timestamps across updates and nested additions', () => {
  const a = createCircle({ id: 'A', time: 100, x: 10, y: 20 });
  const b = { ...a, id: 'B', time: 100.4 };
  expect(liveOpsConflict({ kind: 'update-objects', objects: [a] },
    { kind: 'batch', ops: [{ kind: 'add-objects', objects: [b] }] })).toBe(true);
});

it('does not put a rejected 2001-object removal back into undo history', () => {
  const { session, snapshot, publish, ack, onReconciledBeatmap, send } = host(true);
  snapshot.beatmap.hitObjects = Array.from({ length: 2001 }, (_, i) =>
    createCircle({ id: 'obj' + i, time: i, x: 100, y: 100 }));
  const model = new EditorBeatmap(structuredClone(snapshot.beatmap));
  const history = new EditorHistory(model);
  onReconciledBeatmap.mockImplementation(data => {
    model.replaceData(data);
    history.discardReplacedModelCommands();
  });
  model.subscribeChanges(events => {
    if (events.some(e => e.type === 'objects-removed' && !e.objects.length)) return;
    const { op } = buildLiveOpFromEvents(events, model, {});
    if (op) session.sendLocalOp(op);
  });
  publish();
  ack();
  history.execute(new RemoveObjectsCommand(model.objects));
  expect(onReconciledBeatmap).toHaveBeenCalledOnce();
  expect(model.objects).toHaveLength(2001);
  expect(history.canUndo).toBe(false);
  expect(history.dirty).toBe(true);
  expect(send).toHaveBeenCalledOnce();
});

const kick = 'kick.wav';
const sampleRef = (letter: string, filename = 'Kick.WAV') => ({ filename, sha256: letter.repeat(64), size: 1 });
function sampleOp(asset: ReturnType<typeof sampleRef>) {
  return { kind: 'set-sample-file' as const, key: 'kick',
    source: { kind: 'embedded' as const, filename: asset.filename }, asset };
}

it('aborts a viewer sample transfer on local load without leaving the room', async () => {
  const { session, snapshot, welcome } = host();
  welcome(snapshot, false);
  const asset = { filename: kick, size: 1, sha256: 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb' };
  session['currentAssets'].embeddedSamples[kick] = asset;
  const fetch = vi.fn(async () => new Response(new Blob(['a'])));
  vi.stubGlobal('fetch', fetch);
  const pending = session['downloadSingleSample']('room', asset);
  expect(fetch).toHaveBeenCalledOnce();
  expect(session['inFlightDownloads'].size).toBe(1);
  const signal = session['downloadAbort']!.signal;
  session.clearRemoteMapCache();
  expect.soft(signal.aborted).toBe(true);
  expect.soft(session['inFlightDownloads'].size).toBe(0);
  expect.soft(session['downloadMapId']).toBeNull();
  expect.soft(session.mapId).toBeNull();
  expect(session.isActive).toBe(true);
  await pending;
  expect(session['callbacks'].onRemoteEmbeddedSample).not.toHaveBeenCalled();
});

it('projects a pending viewer replacement over an older asset update through its own echo', async () => {
  const { session, welcome, snapshot, receive, send } = host();
  welcome(snapshot, false);
  const old = sampleRef('a');
  const assets = { ...snapshot.assets, embeddedSamples: { [kick]: old }, mirrorHashes: { 'sample:kick.wav': old.sha256 } };
  session['downloadedBlobs'].set(old.sha256, new Blob(['old']));
  receive({ type: 'assets-updated', mapId: snapshot.mapId, assets });
  await Promise.resolve();
  session['downloadedBlobs'].clear();
  const fetch = vi.fn(async () => new Blob(['old']));
  Object.assign(session, { fetchAssetBlobPreferP2p: fetch });
  vi.spyOn(liveApi, 'checkLiveBlobs').mockImplementation(async (_, hashes) => ({ existing: [...hashes], missing: [] }));
  const staged = await session.prepareEmbeddedSample(kick, new Blob(['new']), () => true);
  if (!staged) throw new Error('expected editable viewer');
  staged.publish(true);
  session.sendLocalOp({ kind: 'batch', ops: [sampleOp(staged.ref)] });
  const frame = send.mock.lastCall![0];
  if (frame.type !== 'op') throw new Error('expected sample op');
  receive({ type: 'assets-updated', mapId: snapshot.mapId, assets });
  await Promise.resolve();
  expect.soft(fetch).not.toHaveBeenCalled();
  expect.soft(session['currentAssets'].embeddedSamples[kick]).toEqual(staged.ref);
  expect.soft(session['currentAssets'].mirrorHashes?.['sample:kick.wav']).toBeUndefined();
  expect(session['hostMapSnapshot']?.assets).toEqual(assets);
  receive({ ...frame, actorId: 'viewer', rev: 2 });
  expect(session['hostMapSnapshot']?.assets.embeddedSamples[kick]).toEqual(staged.ref);
  expect(session['currentAssets'].embeddedSamples[kick]).toEqual(staged.ref);
});

it('keeps a host sample edit owned when snapshot ACK arrives during preparation', async () => {
  const { session, publish, ack, send } = host(true);
  vi.spyOn(liveApi, 'checkLiveBlobs').mockImplementation(async (_, hashes) => ({ existing: [...hashes], missing: [] }));
  publish();
  const mapId = session.mapId;
  const owns = () => session.mapId === mapId;
  const preparing = session.prepareEmbeddedSample(kick, new Blob(['new']), owns);
  expect(session['currentMapId']).toBeNull();
  ack();
  const staged = await preparing;
  expect.soft(owns()).toBe(true);
  expect(staged).toBeDefined();
  staged!.publish(true);
  expect(session.resolveUploadedAsset(kick)).toEqual(staged!.ref);
  const op = sampleOp(staged!.ref);
  session.sendLocalOp(op);
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'op', mapId: 'new', op }));
});

it.each(['echo', 'rejection'])('orders writes to a shared filename across different slots on %s', async result => {
  const { session, snapshot, welcome, send, receive, onReconciledBeatmap } = host();
  welcome(snapshot, false);
  const local = sampleOp(sampleRef('a', 'shared.wav'));
  const remote = { ...sampleOp(sampleRef('b', 'SHARED.wav')), key: 'snare' };
  expect.soft(liveOpsConflict(local, remote)).toBe(true);
  const serverBytes = new Blob(['b']);
  session['downloadedBlobs'].set(remote.asset.sha256, serverBytes);
  session['bindEmbeddedSample']('shared.wav', local.asset);
  session.sendLocalOp(local);
  const frame = send.mock.lastCall![0];
  if (frame.type !== 'op') throw new Error('expected sample op');
  receive({ type: 'op', opId: 'peer-write', actorId: 'peer', mapId: snapshot.mapId, rev: 2, op: remote });
  const deliver = session['callbacks'].onRemoteEmbeddedSample;
  expect.soft(onReconciledBeatmap).toHaveBeenCalledOnce();
  expect.soft(deliver).not.toHaveBeenCalled();
  expect.soft(session.resolveUploadedAsset('shared.wav')).toEqual(local.asset);
  if (result === 'echo') {
    receive({ ...frame, actorId: 'viewer', rev: 3 });
    expect(deliver).not.toHaveBeenCalled();
  } else {
    receive({ type: 'error', opId: frame.opId, message: 'rejected', authoritativeMap: snapshot });
    await Promise.resolve();
    expect(deliver).toHaveBeenCalledWith(remote.asset.filename, serverBytes, expect.any(Function));
  }
  const expected = result === 'echo' ? local.asset : remote.asset;
  expect(session['hostMapSnapshot']?.assets.embeddedSamples['shared.wav']).toEqual(expected);
  expect(session.resolveUploadedAsset('shared.wav')).toEqual(expected);
});

function pendingReplacement(setId: string | undefined) {
  const { session, snapshot, publish, ack, receive } = host(true);
  snapshot.setId = setId;
  snapshot.assets.embeddedSamples[kick] = sampleRef('a');
  publish();
  ack();
  let finish!: (blob: Blob) => void;
  let fail!: (error: Error) => void;
  const transfer = new Promise<Blob>((resolve, reject) => { finish = resolve; fail = reject; });
  const fetch = vi.fn<LiveSession['fetchAssetBlobPreferP2p']>(() => transfer);
  Object.assign(session, { fetchAssetBlobPreferP2p: fetch });
  const deliver = vi.fn();
  session['callbacks'].onRemoteEmbeddedSample = deliver;
  const asset = sampleRef('b');
  receive({ type: 'op', mapId: 'new', actorId: 'peer', opId: 'replace', rev: 2, op: sampleOp(asset) });
  expect(fetch).toHaveBeenCalledOnce();
  const switchTo = (id: string) => session.syncHostMapSwitch({ ...snapshot, mapId: 'next', setId: id },
    { audio: null, background: null, embeddedSamples: [] });
  return { session, asset, finish, fail, fetch, deliver, switchTo, signal: fetch.mock.calls[0][2].signal! };
}

it.each(['invalidate', 'clear', 'failed', 'same set', 'different set'])('keeps incomplete bindings through stop until resolved (%s)', async action => {
  const { session, fail, switchTo } = pendingReplacement('p_one');
  vi.spyOn(liveApi, 'closeLiveRoom').mockResolvedValue(undefined);
  if (action === 'failed') {
    fail(new Error('offline'));
    await session.waitForPendingHostSamples();
  }
  if (action === 'same set') switchTo('p_one');
  if (action === 'different set') switchTo('p_two');
  await session.stop();
  expect(session['currentAssets'].embeddedSamples).toEqual({});
  const save = () => session.waitForPendingHostSamples({ requireComplete: true });
  if (action !== 'different set') {
    await expect(save()).rejects.toThrow('协作音效「Kick.WAV」尚未同步完成，请稍后重试保存');
    if (action === 'clear') session.clearIncompleteHostSamples();
    else session.invalidateEmbeddedSample('KICK.wav');
  }
  await expect(save()).resolves.toBeUndefined();
});

it('retries an incomplete host sample after switching difficulty in the same project', async () => {
  const { session, fetch, fail, switchTo, deliver, asset } = pendingReplacement('p_one');
  fail(new Error('offline'));
  await session.waitForPendingHostSamples();
  switchTo('p_one');
  const save = () => session.waitForPendingHostSamples({ requireComplete: true });
  await expect(save()).rejects.toThrow('Kick.WAV');
  expect.soft(fetch).toHaveBeenCalledTimes(2);
  expect(deliver).not.toHaveBeenCalled();

  const blob = new Blob(['recovered']);
  fetch.mockResolvedValueOnce(blob);
  await expect(save()).resolves.toBeUndefined();
  expect(deliver).toHaveBeenCalledWith(asset.filename, blob, expect.any(Function));
  expect(session.hasIncompleteHostSamples()).toBe(false);
  await save();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it.each([true, false])('retries a failed bound host sample once on strict save (success=%s)', async success => {
  const { session, fetch, fail, deliver, asset } = pendingReplacement('p_one');
  fail(new Error('network'));
  await session.waitForPendingHostSamples();
  expect(fetch).toHaveBeenCalledOnce();
  const blob = new Blob(['new']);
  if (success) fetch.mockResolvedValueOnce(blob);
  const waiting = session.waitForPendingHostSamples({ requireComplete: true });
  if (success) {
    await waiting;
    expect(deliver).toHaveBeenCalledWith(asset.filename, blob, expect.any(Function));
    await session.waitForPendingHostSamples({ requireComplete: true });
  } else {
    await expect(waiting).rejects.toThrow('协作音效「Kick.WAV」尚未同步完成，请稍后重试保存');
    session.invalidateEmbeddedSample(kick);
    await session.waitForPendingHostSamples({ requireComplete: true });
  }
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('retries a failed application even if the host has the same bytes under another name', async () => {
  const { session, asset, finish, deliver } = pendingReplacement('p_one');
  const blob = new Blob(['shared']);
  session['localAssetBlobs'].set(asset.sha256, { blob, contentType: 'audio/wav' });
  deliver.mockRejectedValueOnce(new Error('preview failed'));
  finish(blob);
  await session.waitForPendingHostSamples({ requireComplete: true });
  expect(deliver).toHaveBeenCalledTimes(2);
});

it('does not treat an applied sample as missing during a difficulty switch', async () => {
  const { session, finish } = pendingReplacement('p_one');
  finish(new Blob(['applied']));
  await session.waitForPendingHostSamples({ requireComplete: true });
  session.beginHostMapSwitch();
  await expect(session.waitForPendingHostSamples({ requireComplete: true })).resolves.toBeUndefined();
});

it('keeps a failed delivery retryable even after fetching the bytes', async () => {
  const { session, finish, deliver } = pendingReplacement('p_one');
  deliver.mockRejectedValueOnce(new Error('preview failed'));
  finish(new Blob(['new']));
  await session.waitForPendingHostSamples({ requireComplete: true });
  expect(deliver).toHaveBeenCalledTimes(2);
});

it.each([true, false])('rejects strict save for a bound transfer aborted before save=%s', async before => {
  const { session, finish, deliver, fetch } = pendingReplacement('p_one');
  // The strict retry is a new request, independent of the aborted transfer.
  fetch.mockRejectedValueOnce(new Error('offline'));
  if (before) session['abortHostSampleDownloads']();
  const waiting = session.waitForPendingHostSamples({ requireComplete: true });
  if (!before) session['abortHostSampleDownloads']();
  await expect(waiting).rejects.toThrow('协作音效「Kick.WAV」尚未同步完成，请稍后重试保存');
  expect(fetch).toHaveBeenCalledTimes(2);
  finish(new Blob(['late']));
  await vi.advanceTimersByTimeAsync(0);
  expect(deliver).not.toHaveBeenCalled();
});

it.each(['p_one', undefined])('waits for the host replacement across a difficulty switch from %s', async setId => {
  const { session, signal, asset, finish, deliver, switchTo } = pendingReplacement(setId);
  session.beginHostMapSwitch();
  expect(signal.aborted).toBe(false);
  switchTo('p_one');
  expect(signal.aborted).toBe(false);
  const done = vi.fn();
  let persisted!: () => void;
  deliver.mockReturnValue(new Promise<void>(resolve => { persisted = resolve; }));
  const waiting = session.waitForPendingHostSamples().then(done);
  await vi.advanceTimersByTimeAsync(0);
  expect(done).not.toHaveBeenCalled();
  const blob = new Blob(['b']);
  finish(blob);
  await vi.advanceTimersByTimeAsync(0);
  expect(deliver).toHaveBeenCalledWith(asset.filename, blob, expect.any(Function));
  expect(done).not.toHaveBeenCalled();
  persisted();
  await waiting;
  expect(session['appliedEmbeddedShas'].get(kick)).toBe(asset.sha256);
});

it.each(['project', 'cache', 'stop'])('releases host waiters and discards late bytes on %s', async reason => {
  const { session, signal, finish, deliver, switchTo } = pendingReplacement('p_one');
  const done = vi.fn();
  const waiting = session.waitForPendingHostSamples().then(done);
  if (reason === 'project') switchTo('p_two');
  if (reason === 'cache') session.clearRemoteMapCache();
  if (reason === 'stop') {
    vi.spyOn(liveApi, 'closeLiveRoom').mockResolvedValue(undefined);
    await session.stop();
  }
  expect(signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toHaveBeenCalledOnce();
  finish(new Blob(['late']));
  await waiting;
  expect(deliver).not.toHaveBeenCalled();
});

it('discards a superseded host download even after the map versions reset', async () => {
  const { session, finish, deliver } = pendingReplacement('p_one');
  session.beginHostMapSwitch();
  session.invalidateEmbeddedSample('KICK.wav');
  finish(new Blob(['obsolete']));
  await session.waitForPendingHostSamples();
  await vi.advanceTimersByTimeAsync(0);
  expect(deliver).not.toHaveBeenCalled();
  expect(session['appliedEmbeddedShas'].has(kick)).toBe(false);
});

function uploadingHost() {
  const h = host(true);
  const sync = vi.fn(LiveSession.prototype['syncHostAssets'].bind(h.session));
  Object.assign(h.session, { syncHostAssets: sync, fetchAssetBlobPreferP2p: async () => new Blob(['new']) });
  const check = vi.spyOn(liveApi, 'checkLiveBlobs').mockImplementation(async (_, hashes) => ({ existing: [...hashes], missing: [] }));
  const input = { audio: null, background: null, embeddedSamples: [{ filename: 'KICK.wav', blob: new Blob(['old']) }] };
  return { ...h, check, input, synced: () => sync.mock.results.at(-1)!.value };
}

it('keeps an unannounced sample through rejection of an unrelated edit until the next publish', async () => {
  const { session, snapshot, input, ack, synced, send, receive, check, onReconciledBeatmap } = uploadingHost();
  session['batchUploadSupported'] = false;
  input.embeddedSamples.push({ filename: 'last.wav', blob: new Blob(['last']) });
  check.mockImplementation(async (_, hashes) => ({ existing: [], missing: [...hashes] }));
  let start!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const last = new Promise<void>(resolve => { resume = resolve; });
  vi.spyOn(liveApi, 'uploadLiveBlob').mockResolvedValueOnce(undefined).mockImplementationOnce(() => {
    start();
    return last;
  });
  session.syncHostMapSwitch(snapshot, input);
  ack();
  await started;
  const committed = session.resolveUploadedAsset(kick);
  expect(committed?.filename).toBe('KICK.wav');
  expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'assets-updated' }));
  const version = session['sampleVersions'].get(kick);
  session.sendLocalOp(edit);
  const frame = send.mock.lastCall![0];
  if (frame.type !== 'op') throw new Error('expected op');
  receive({ type: 'error', opId: frame.opId, message: 'rejected', authoritativeMap: snapshot });
  expect(onReconciledBeatmap).toHaveBeenCalledOnce();
  expect.soft(session.resolveUploadedAsset(kick)).toBe(committed);
  expect.soft(session['currentAssets'].embeddedSamples[kick]).toEqual(committed);
  expect.soft(session['sampleVersions'].get(kick)).toBe(version);
  resume();
  await synced();
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
    type: 'assets-updated', assets: expect.objectContaining({
      embeddedSamples: expect.objectContaining({ [kick]: committed }),
    }),
  }));
});

it.each([1, 2])('retries a disconnected publication on welcome at rev %i until echoed', async rev => {
  const { session, snapshot, input, ack, synced, send, welcome, receive, onReconciledBeatmap } = uploadingHost();
  session.syncHostMapSwitch(snapshot, {
    ...input, audio: { filename: 'song.mp3', blob: new Blob(['audio']) },
    background: { filename: 'main.jpg', blob: new Blob(['main']) },
    difficulties: [{ id: 'Hard', filename: 'hard.json', blob: new Blob(['hard']) }],
    backgroundFiles: [{ filename: 'Alt.jpg', blob: new Blob(['alt']) }],
  });
  ack();
  session['scheduleReconnect'](true);
  send.mockClear().mockReturnValue(false);
  await synced();
  const failed = send.mock.lastCall![0];
  if (failed.type !== 'assets-updated') throw new Error('expected asset publication');
  expect(failed.assets.audio?.filename).toBe('song.mp3');
  expect(failed.assets.embeddedSamples[kick]?.filename).toBe('KICK.wav');
  const atReconcile = vi.fn();
  onReconciledBeatmap.mockImplementation(() => atReconcile(structuredClone(session['currentAssets'])));
  send.mockClear().mockReturnValue(true);
  welcome({ ...snapshot, rev });
  if (rev > snapshot.rev) expect.soft(atReconcile).toHaveBeenCalledWith(failed.assets);
  expect.soft(session.resolveUploadedAsset(kick)).toEqual(failed.assets.embeddedSamples[kick]);
  expect(send.mock.calls).toEqual([[failed]]);
  receive(failed);
  send.mockClear();
  welcome({ ...snapshot, rev, assets: failed.assets });
  expect(send).not.toHaveBeenCalled();
  // Even after a complete echo, a later welcome may report an older hash.
  const stale = structuredClone(failed.assets);
  stale.embeddedSamples[kick] = sampleRef('b');
  welcome({ ...snapshot, rev, assets: stale });
  expect(send.mock.calls).toEqual([[failed]]);
});

it('accepts the server-preserved binding when the upload echo is the first evidence of a conflict', async () => {
  const { session, snapshot, input, ack, synced, send, receive, welcome } = uploadingHost();
  session.syncHostMapSwitch(snapshot, input);
  ack();
  await synced();
  const newer = sampleRef('b');
  const assets = { ...snapshot.assets, embeddedSamples: { [kick]: newer } };
  receive({ type: 'assets-updated', mapId: 'new', assets });
  expect.soft(session['currentAssets'].embeddedSamples[kick]).toEqual(newer);
  expect.soft(session.resolveUploadedAsset(kick)).toEqual(newer);
  expect.soft(session['localFullManifest']?.embeddedSamples[kick]).toEqual(newer);
  send.mockClear();
  welcome({ ...snapshot, assets });
  expect(send).not.toHaveBeenCalled();
});

it('does not import unrelated asset announcements into the host project', async () => {
  const { session, snapshot, input, ack, synced, receive } = uploadingHost();
  session.syncHostMapSwitch(snapshot, input);
  ack();
  await synced();
  const extra = sampleRef('c', 'extra.wav');
  receive({ type: 'assets-updated', mapId: 'new', assets: { ...snapshot.assets, embeddedSamples: { 'extra.wav': extra } } });
  await Promise.resolve();
  expect(session['callbacks'].onRemoteEmbeddedSample).not.toHaveBeenCalled();
  expect(session.resolveUploadedAsset('extra.wav')).toBeUndefined();
  expect(session['currentAssets'].embeddedSamples['extra.wav']).toEqual(extra);
  await expect(session.waitForPendingHostSamples({ requireComplete: true })).resolves.toBeUndefined();
});

it('blocks a strict save for a missing collaborator sample even without a pending transfer', async () => {
  const { session, publish, ack, receive } = host(true);
  publish();
  ack();
  // Isolate the binding check from the separate incomplete-download guard.
  Object.assign(session, { downloadSingleSample: vi.fn() });
  receive({ type: 'op', mapId: 'new', actorId: 'peer', opId: 'replace', rev: 2, op: sampleOp(sampleRef('b')) });
  expect(session.hasIncompleteHostSamples()).toBe(false);
  await expect(session.waitForPendingHostSamples({ requireComplete: true })).rejects.toThrow('Kick.WAV');
});

it('does not retry a filtered mirror hash for an already uploaded sample', async () => {
  const { session, snapshot, input, ack, synced, send, receive, welcome } = uploadingHost();
  session.syncHostMapSwitch(snapshot, { ...input, mirrorSetId: 42, mirrorVerified: true, mirrorSampleNames: new Set() });
  ack();
  await synced();
  const frame = send.mock.lastCall![0];
  if (frame.type !== 'assets-updated') throw new Error('expected mirror upload');
  expect(frame.assets.embeddedSamples[kick]).toBeDefined();
  const assets = { ...frame.assets, mirrorHashes: {} };
  receive({ type: 'assets-updated', mapId: 'new', assets });
  send.mockClear();
  welcome({ ...snapshot, assets });
  expect(send).not.toHaveBeenCalled();
});

it('honors deletion of an already confirmed sample while its host copy is still hashing', async () => {
  const { session, snapshot, input, ack, synced, send, welcome, check } = uploadingHost();
  snapshot.assets.embeddedSamples[kick] = sampleRef('a');
  session.syncHostMapSwitch(snapshot, input);
  ack();
  session['scheduleReconnect'](true);
  send.mockClear();
  welcome({ ...snapshot, rev: 2, assets: { ...snapshot.assets, embeddedSamples: {} } });
  await synced();
  expect.soft(check).not.toHaveBeenCalled();
  expect.soft(session.resolveUploadedAsset(kick)).toBeUndefined();
  expect(session['currentAssets'].embeddedSamples).toEqual({});
  expect(send).not.toHaveBeenCalled();
});

it.each(['replace', 'delete', 'replace before echo'])('honors a collaborator sample change on reconnect (%s)', async change => {
  const { session, snapshot, input, ack, synced, send, receive, welcome } = uploadingHost();
  session.syncHostMapSwitch(snapshot, input);
  ack();
  await synced();
  const published = send.mock.lastCall![0];
  if (published.type !== 'assets-updated') throw new Error('expected sample publication');
  const old = published.assets.embeddedSamples[kick];
  expect(old.sha256).toBeTruthy();
  if (change !== 'replace before echo') receive(published);
  session['scheduleReconnect'](true);
  send.mockClear();
  const download = vi.fn(async () => new Blob(['new']));
  Object.assign(session, { fetchAssetBlobPreferP2p: download });
  const next = change === 'delete' ? undefined : sampleRef('b');
  const assets: LiveMapSnapshot['assets'] = { ...snapshot.assets, embeddedSamples: next ? { [kick]: next } : {} };
  welcome({ ...snapshot, rev: 2, assets });
  await Promise.resolve();
  expect.soft(session.resolveUploadedAsset(kick)).toEqual(next);
  expect.soft(session['currentAssets'].embeddedSamples).toEqual(assets.embeddedSamples);
  expect.soft(session['localFullManifest']?.embeddedSamples).toEqual(assets.embeddedSamples);
  if (next) {
    expect.soft(download).toHaveBeenCalledWith('room', next.sha256, expect.any(Object));
    expect.soft(session['callbacks'].onRemoteEmbeddedSample).toHaveBeenCalledOnce();
  } else expect(download).not.toHaveBeenCalled();
  welcome({ ...snapshot, rev: 2, assets });
  for (const [frame] of send.mock.calls) {
    if (frame.type === 'assets-updated') expect(frame.assets.embeddedSamples[kick]).toBeUndefined();
  }
  expect(session['hasUnreflectedHostUploads'](assets)).toBe(false);
});

it.each([[1, false], [2, false], [2, true]] as const)(
  'retries a lost mirror announcement at rev %i (replacement=%s)', async (rev, replace) => {
    const { session, snapshot, input, ack, synced, send, receive, welcome } = uploadingHost();
    const probe = vi.spyOn(liveMirror, 'probeMirrorBeatmapSet').mockResolvedValue(true);
    session.syncHostMapSwitch(snapshot, { ...input, mirrorSetId: 42,
      audio: { filename: 'song.mp3', blob: new Blob(['audio']) } });
    ack();
    session['scheduleReconnect'](true);
    send.mockClear().mockReturnValue(false);
    await synced();
    expect(probe).toHaveBeenCalledOnce();
    const failed = send.mock.lastCall![0];
    if (failed.type !== 'assets-updated') throw new Error('expected mirror announcement');
    const hashes = failed.assets.mirrorHashes!;
    expect(hashes).toEqual({ audio: expect.any(String), 'sample:kick.wav': expect.any(String) });
    send.mockClear().mockReturnValue(true);
    const embeddedSamples: LiveMapSnapshot['assets']['embeddedSamples'] = replace ? { [kick]: sampleRef('b') } : {};
    const server = { ...snapshot, rev, assets: { ...snapshot.assets, mirrorHashes: {}, embeddedSamples } };
    welcome(server);
    const expected = { ...failed, fillMissingSamples: true, assets: { ...failed.assets, embeddedSamples: {},
      mirrorHashes: replace ? { audio: hashes.audio } : hashes } };
    const merged = { ...expected.assets, embeddedSamples };
    expect.soft(session['currentAssets']).toEqual(merged);
    expect(send.mock.calls).toEqual([[expected]]);
    receive({ ...expected, assets: merged });
    send.mockClear();
    welcome({ ...server, assets: merged });
    expect(send).not.toHaveBeenCalled();
    welcome({ ...server, assets: { ...server.assets, mirrorSetId: 42 } });
    expect(send.mock.calls).toEqual([[expected]]);
    session.beginHostMapSwitch();
    expect(session['hasUnreflectedHostUploads'](snapshot.assets)).toBe(false);
  },
);

it.each(['replace', 'delete'])('reconciles viewer undo on same-map reconnect after %s', async change => {
  const { session, snapshot, receive, welcome } = host();
  Object.assign(session, { syncRemoteAssets: vi.fn(), downloadSingleSample: vi.fn() });
  vi.spyOn(liveApi, 'checkLiveBlobs').mockImplementation(async (_, hashes) => ({ existing: [...hashes], missing: [] }));
  const map = { ...snapshot, mapId: 'A' };
  welcome(map, false);
  const old = sampleRef('a'), next = change === 'replace' ? sampleRef('b') : undefined;
  receive({ type: 'op', mapId: 'A', actorId: 'peer', opId: 'replace', rev: 2, op: sampleOp(old) });
  expect(session.resolveUploadedAsset(kick)).toEqual(old);
  const version = session['sampleVersions'].get(kick)!;
  session['scheduleReconnect'](false);
  expect(session['downloadMapId']).toBe('A');
  welcome({ ...map, rev: 3, assets: { ...map.assets, embeddedSamples: next ? { [kick]: next } : {} } }, false);
  expect.soft(session.resolveUploadedAsset(kick)).toEqual(next);
  expect.soft(session['sampleVersions'].get(kick)).toBe(version + 1);
  const staged = await session.prepareEmbeddedSample(kick, new Blob(['edit']), () => true);
  if (!staged) throw new Error('expected editable viewer');
  staged.publish(true);
  expect(session.resolveUploadedAsset(kick)).toEqual(staged.ref);
  staged.publish(false);
  expect.soft(session.resolveUploadedAsset(kick)).toEqual(next);
  expect(session['currentAssets'].embeddedSamples[kick]).toEqual(next);
});

it('restores the new map sample on viewer undo after a remote replacement on the old map', async () => {
  const { session, snapshot, receive, welcome } = host();
  Object.assign(session, { syncRemoteAssets: vi.fn(), downloadSingleSample: vi.fn() });
  vi.spyOn(liveApi, 'checkLiveBlobs').mockImplementation(async (_, hashes) => ({ existing: [...hashes], missing: [] }));
  welcome({ ...snapshot, mapId: 'A' }, false);
  const old = sampleRef('a', kick), next = sampleRef('b', kick);
  receive({ type: 'op', mapId: 'A', actorId: 'host', opId: 'replace', rev: 2, op: sampleOp(old) });
  expect(session.resolveUploadedAsset(kick)).toEqual(old);
  receive({ type: 'map-snapshot', snapshot: { ...snapshot, mapId: 'B',
    assets: { ...snapshot.assets, embeddedSamples: { [kick]: next } } } });
  const staged = await session.prepareEmbeddedSample(kick, new Blob(['edit']), () => true);
  if (!staged) throw new Error('expected editable viewer');
  staged.publish(true);
  expect(session.resolveUploadedAsset(kick)).toEqual(staged.ref);
  staged.publish(false);
  expect(session.resolveUploadedAsset(kick)).toEqual(next);
  expect(session['currentAssets'].embeddedSamples[kick]).toEqual(next);
});

it('retains unannounced uploads across an earlier echo without reviving deleted samples', async () => {
  const { session, snapshot, input, ack, synced, send, receive, check } = uploadingHost();
  session['batchUploadSupported'] = false;
  input.embeddedSamples.unshift({ filename: 'gone.wav', blob: new Blob(['gone']) });
  input.embeddedSamples.push({ filename: 'last.wav', blob: new Blob(['last']) });
  // Audio and gone.wav are in R2. The two remaining PUTs run in order on the single-file path.
  check.mockImplementation(async (_, hashes) => ({ existing: hashes.slice(0, 2), missing: hashes.slice(2) }));
  let resume!: () => void;
  const paused = new Promise<void>(resolve => { resume = resolve; });
  let started!: () => void;
  const lastStarted = new Promise<void>(resolve => { started = resolve; });
  vi.spyOn(liveApi, 'uploadLiveBlob').mockResolvedValueOnce(undefined).mockImplementationOnce(() => {
    started();
    return paused;
  });
  session.syncHostMapSwitch(snapshot, { ...input, audio: { filename: 'song.mp3', blob: new Blob(['audio']) } });
  ack();
  await lastStarted;
  const updates = () => send.mock.calls.map(([frame]) => frame).filter(frame => frame.type === 'assets-updated');
  expect(updates()).toHaveLength(1);
  const [first] = updates();
  expect(first.assets.audio?.filename).toBe('song.mp3');
  expect(Object.keys(first.assets.embeddedSamples)).toEqual(['gone.wav']);
  const committed = session['currentAssets'].embeddedSamples[kick];
  expect(committed.filename).toBe('KICK.wav');
  session.invalidateEmbeddedSample('GONE.wav');
  receive(first);
  expect.soft(session['currentAssets'].embeddedSamples).toEqual({ [kick]: committed });
  resume();
  await synced();
  expect(updates()).toHaveLength(2);
  const expected = { [kick]: committed, 'last.wav': expect.objectContaining({ filename: 'last.wav' }) };
  expect.soft(updates()[1].assets.embeddedSamples).toEqual(expected);
  expect(session['currentAssets'].embeddedSamples).toEqual(expected);
});

it('does not invalidate a same-name upload when an op is rejected on the next map', async () => {
  const { session, snapshot, input, ack, synced, send, receive, check, onReconciledBeatmap } = uploadingHost();
  session.syncHostMapSwitch({ ...snapshot, mapId: 'map1' }, input);
  ack('map1');
  await synced();
  const previous = session.resolveUploadedAsset(kick)!;
  expect(previous).toBeDefined();
  const next = { ...snapshot, mapId: 'map2' };
  check.mockImplementation(async (_, hashes) => ({ existing: [], missing: [...hashes] }));
  const upload = vi.spyOn(liveApi, 'uploadLiveBlob').mockImplementation(async () => {
    session.sendLocalOp(edit);
    const frame = send.mock.lastCall![0];
    if (frame.type === 'op') receive({ type: 'error', opId: frame.opId, message: 'rejected', authoritativeMap: next });
  });
  session.syncHostMapSwitch(next, { ...input, embeddedSamples: [{ filename: kick, blob: new Blob(['new']) }] });
  ack('map2');
  await synced();
  expect(upload).toHaveBeenCalledOnce();
  expect(onReconciledBeatmap).toHaveBeenCalledOnce();
  expect(session['uploadedToR2Shas'].has(previous.sha256)).toBe(true);
  expect.soft(session['sampleVersions'].has(kick)).toBe(false);
  const current = session.resolveUploadedAsset(kick);
  expect(current).toMatchObject({ filename: kick, sha256: upload.mock.calls[0][1] });
  expect(session['currentAssets'].embeddedSamples[kick]).toEqual(current);
});

it.each([false, true])('does not publish a snapshot sample invalidated before ACK (resend=%s)', async resend => {
  const { session, snapshot, input, ack, welcome, synced, send, check } = uploadingHost();
  session.syncHostMapSwitch(snapshot, { ...input, mirrorSetId: 42, mirrorVerified: true, mirrorSampleNames: new Set() });
  session.invalidateEmbeddedSample(kick);
  if (resend) welcome({ ...snapshot, mapId: 'old' });
  ack();
  await synced();
  expect(check).not.toHaveBeenCalled();
  expect(session['localFullManifest']?.embeddedSamples).toEqual({});
  expect(session.resolveUploadedAsset(kick)).toBeUndefined();
  for (const [frame] of send.mock.calls) {
    if (frame.type !== 'assets-updated') continue;
    expect(frame.assets.embeddedSamples).toEqual({});
    expect(frame.assets.mirrorHashes).toEqual({});
  }
});

it('preserves remote edits during hashing and excludes them from mirror fallback uploads', async () => {
  const { session, snapshot, input, ack, synced, receive, check } = uploadingHost();
  session.syncHostMapSwitch(snapshot, { ...input, mirrorSetId: 42, mirrorVerified: true });
  ack();
  const asset = sampleRef('b');
  receive({ type: 'op', opId: 'remote', actorId: 'peer', mapId: 'new', rev: 2, op: sampleOp(asset) });
  await synced();
  session['handleHostAssetFallback']('new', [kick]);
  await session['fallbackUpload'];
  expect(check).not.toHaveBeenCalled();
  expect(session['currentAssets'].mirrorHashes).toEqual({});
  expect(session['currentAssets'].embeddedSamples[kick]).toEqual(asset);
  expect(session['localFullManifest']?.embeddedSamples[kick]).toEqual(asset);
});

it('rechecks versions after the existence check before uploading missing bytes', async () => {
  const { session, snapshot, input, ack, synced, check } = uploadingHost();
  check.mockImplementation(async (_, hashes) => {
    session.invalidateEmbeddedSample(kick);
    return { existing: [], missing: [...hashes] };
  });
  const upload = vi.spyOn(liveApi, 'uploadLiveBlob').mockResolvedValue(undefined);
  session.syncHostMapSwitch(snapshot, input);
  ack();
  await synced();
  expect(check).toHaveBeenCalledOnce();
  expect(upload).not.toHaveBeenCalled();
  expect(session['currentAssets'].embeddedSamples).toEqual({});
});

it('keeps concurrent op bindings local and publishes only completed host samples, including on retry', async () => {
  const { session, snapshot, input, ack, synced, send, check, receive, welcome } = uploadingHost();
  input.embeddedSamples.push({ ...input.embeddedSamples[0], filename: 'same.wav' });
  check.mockImplementation(async (_, hashes) => ({ existing: [], missing: [...hashes] }));
  const newer = sampleRef('b');
  const extra = sampleRef('c', 'extra.wav');
  const upload = vi.spyOn(liveApi, 'uploadLiveBlob').mockImplementation(async () => {
    receive({ type: 'op', opId: 'remote', actorId: 'peer', mapId: 'new', rev: 2, op: sampleOp(newer) });
    session.invalidateEmbeddedSample(extra.filename);
    session['currentAssets'].embeddedSamples[extra.filename] = extra;
  });
  session.syncHostMapSwitch(snapshot, input);
  ack();
  await synced();
  expect(upload).toHaveBeenCalledOnce();
  const expected = { [kick]: newer, 'extra.wav': extra, 'same.wav': expect.objectContaining({ filename: 'same.wav' }) };
  expect(session['currentAssets'].embeddedSamples).toEqual(expected);
  expect(session.resolveUploadedAsset(kick)).toEqual(newer);
  const frame = send.mock.lastCall![0];
  if (frame.type !== 'assets-updated') throw new Error('expected host upload');
  expect.soft(frame).toMatchObject({ fillMissingSamples: true });
  expect.soft(frame.assets.embeddedSamples).toEqual({ 'same.wav': expected['same.wav'] });
  session['scheduleReconnect'](true);
  send.mockClear();
  welcome({ ...snapshot, rev: 2, assets: { ...snapshot.assets, embeddedSamples: { [kick]: newer } } });
  expect(send.mock.calls).toEqual([[frame]]);
  expect(session['currentAssets'].embeddedSamples[kick]).toEqual(newer);
});

it.each(['local', 'downloaded', 'uncached', 'added', 'pending'])('reconciles rejected sample bindings (%s)', async source => {
  const { session, snapshot, publish, ack, send, receive } = host(true);
  const previous = sampleRef('a'), rejected = sampleRef('b'), pending = sampleRef('c');
  const rollback = vi.fn();
  session['callbacks'].onRejectedEmbeddedSample = rollback;
  if (source !== 'added') snapshot.assets.embeddedSamples[kick] = previous;
  publish();
  ack();
  const restore = vi.fn();
  session['callbacks'].onRemoteEmbeddedSample = restore;
  const blob = new Blob(['restored']);
  const fetch = vi.fn(async () => blob);
  const broadcast = vi.fn();
  Object.assign(session, { fetchAssetBlobPreferP2p: fetch, broadcastP2pManifest: broadcast });
  if (source === 'local') session['localAssetBlobs'].set(previous.sha256, { blob, contentType: 'audio/wav' });
  if (source === 'downloaded') session['downloadedBlobs'].set(previous.sha256, blob);
  session['currentAssets'].embeddedSamples[kick] = rejected;
  session['localFullManifest'] = structuredClone(session['currentAssets']);
  session['uploadedAssetRefs'].set(kick, rejected);
  session['appliedEmbeddedShas'].set(kick, rejected.sha256);
  session.sendLocalOp(sampleOp(rejected));
  const frame = send.mock.lastCall![0];
  if (frame.type !== 'op') throw new Error('expected sample op');
  if (source === 'pending') session.sendLocalOp(sampleOp(pending));
  receive({ type: 'error', opId: frame.opId, message: 'rejected', authoritativeMap: snapshot });
  expect(rollback.mock.calls).toEqual(source === 'added' ? [[rejected.filename, rejected.sha256]] : []);
  const expected = source === 'added' ? undefined : source === 'pending' ? pending : previous;
  expect(session['sampleVersions'].get(kick)).toBe(1);
  expect(session['currentAssets'].embeddedSamples[kick]).toEqual(expected);
  expect(session.resolveUploadedAsset(kick)).toEqual(expected);
  expect(session['localFullManifest'].embeddedSamples[kick]).toEqual(expected);
  expect(broadcast).toHaveBeenCalledOnce();
  await Promise.resolve();
  expect(session['appliedEmbeddedShas'].get(kick)).not.toBe(rejected.sha256);
  expect(fetch).toHaveBeenCalledTimes(source === 'uncached' || source === 'pending' ? 1 : 0);
  if (expected) expect(restore).toHaveBeenCalledWith(expected.filename, blob, expect.any(Function));
  else expect(restore).not.toHaveBeenCalled();
});

it('keeps the pending sample projected over a conflicting remote op', () => {
  const { session, publish, ack, receive } = host(true);
  publish();
  ack();
  const local = sampleRef('c');
  session['currentAssets'].embeddedSamples[kick] = local;
  session['uploadedAssetRefs'].set(kick, local);
  session.sendLocalOp(sampleOp(local));
  receive({ type: 'op', opId: 'remote', actorId: 'peer', mapId: 'new', rev: 2, op: sampleOp(sampleRef('b')) });
  expect(session['currentAssets'].embeddedSamples[kick]).toEqual(local);
});

it('does not revive an invalidated mirror sample on a later fallback request', async () => {
  const { session, snapshot, input, ack, synced, check } = uploadingHost();
  session.syncHostMapSwitch(snapshot, { ...input, mirrorSetId: 42, mirrorVerified: true });
  ack();
  await synced();
  expect(session['currentAssets'].mirrorHashes?.['sample:' + kick]).toBeTruthy();
  session.invalidateEmbeddedSample(kick);
  session['handleHostAssetFallback']('new', [kick]);
  await session['fallbackUpload'];
  expect(check).not.toHaveBeenCalled();
  expect(session['currentAssets'].mirrorHashes).toEqual({});
  expect(session['currentAssets'].embeddedSamples).toEqual({});
});

it('removes a rejected upload even if its current manifest entry is already absent', () => {
  const { session, publish, ack, snapshot, send, receive } = host(true);
  publish();
  ack();
  const rejected = sampleRef('b');
  session['uploadedAssetRefs'].set(kick, rejected);
  session.sendLocalOp(sampleOp(rejected));
  const frame = send.mock.lastCall![0];
  if (frame.type !== 'op') throw new Error('expected op');
  receive({ type: 'error', opId: frame.opId, message: 'rejected', authoritativeMap: snapshot });
  expect(session.resolveUploadedAsset(kick)).toBeUndefined();
  expect(session['sampleVersions'].get(kick)).toBe(1);
});

it('keeps confirmed mirror hashes isolated from optimistic edits after reconnect', () => {
  const { session, snapshot, publish, ack, welcome } = host(true);
  publish();
  ack();
  const mirrorHashes = { ['sample:' + kick]: sampleRef('a').sha256 };
  welcome({ ...snapshot, rev: 2, assets: { ...snapshot.assets, mirrorHashes } });
  session.invalidateEmbeddedSample(kick);
  expect(session['currentAssets'].mirrorHashes).toEqual({});
  expect(session['hostMapSnapshot']?.assets.mirrorHashes).toEqual(mirrorHashes);
});

it.each([
  { path: 'kit/hit.wav' }, { baseUrl: '/community/123', path: 'kit/hit.wav' },
  { baseUrl: '/sounds', path: 'hit.wav' }, { baseUrl: '/samples/pack', path: 'hit.wav' },
  { baseUrl: '/sounds-extra', path: 'snare.wav' },
])('broadcasts library binding %j without rollback', entry => {
  const { session, send, publish, ack, onReconciledBeatmap } = host(true);
  publish();
  ack();
  const op = { kind: 'set-sample-file', key: 'kick', source: { kind: 'library', entryKey: entryKey(entry) } } as const;
  expect.soft(isValidLiveOp(op)).toBe(true);
  session.sendLocalOp(op);
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'op', op }));
  expect(onReconciledBeatmap).not.toHaveBeenCalled();
  expect(session.isActive).toBe(true);
});

it('advertises pipe library support alongside full timing on the socket', () => {
  const { session } = host(true);
  vi.stubGlobal('WebSocket', class {
    readonly url: string;
    constructor(url: string) { this.url = url; }
  });
  session['openWebSocket']('wss://example.test/ws?ticket=abc', true);
  expect(Object.fromEntries(new URL(session['ws']!.url).searchParams)).toEqual({
    ticket: 'abc', fullTiming: '1', libraryPipe: '1',
  });
});

it.each(['set-sample-file', 'add-objects', 'update-objects'] as const)('detects pipe keys in direct and nested %s ops', kind => {
  const source = { kind: 'library' as const, entryKey: '/sounds|kick.wav' };
  const circle = createCircle({ id: 'hit', x: 20, y: 20, time: 100 });
  circle.hitSample.sampleRef = source;
  const op = kind === 'set-sample-file' ? { kind, key: 'kick', source } : { kind, objects: [circle] };
  expect(isValidLiveOp(op)).toBe(true);
  expect(liveOpUsesPipeLibraryKey(op)).toBe(true);
  expect(liveOpUsesPipeLibraryKey({ kind: 'batch', ops: [edit, { kind: 'batch', ops: [op] }] })).toBe(true);
  source.entryKey = 'kick.wav';
  expect(liveOpUsesPipeLibraryKey(op)).toBe(false);
});

it('guards library binding paths and local bases', () => {
  const valid = (key: string, localBase?: string) => isValidLiveOp({
    kind: 'set-sample-file', key: 'kick', source: { kind: 'library', entryKey: key, localBase },
  });
  expect(valid('kit/hit.wav', '/sounds')).toBe(true);
  for (const key of ['|', '|/hit', '|a/../b', '|a/./b', 'a//b', '|a//b', '|a/', '|a\\b', '|a\nb',
    '|https://host', '/samples/../kit|a', '/community/foo|a', '/sounds||a', '/private|a']) {
    expect.soft(valid(key), key).toBe(false);
  }
  for (const base of ['/private', '//host', '/samples/.', '/samples/../kit', 'https://host']) {
    expect.soft(valid('hit.wav', base), base).toBe(false);
  }
});

async function mirrorReplacement(role: 'host' | 'viewer') {
  const { session, snapshot, input, ack, synced, send, receive, welcome } = uploadingHost();
  const original = input.embeddedSamples[0];
  const sha = await liveApi.sha256Blob(original.blob);
  snapshot.beatmap.general.audioFilename = 'song.mp3';
  const archive = { entries: { 'song.mp3': new Uint8Array(4), [original.filename]: new TextEncoder().encode('old') },
    skippedEntries: [], difficulties: [] };
  const restore = vi.fn();
  session['callbacks'].onRemoteEmbeddedSample = restore;
  if (role === 'host') {
    session.syncHostMapSwitch(snapshot, { ...input, mirrorSetId: 42, mirrorVerified: true });
    ack();
    await synced();
    const frame = send.mock.lastCall![0];
    if (frame.type !== 'assets-updated') throw new Error('expected mirror announcement');
    receive(frame);
  } else {
    snapshot.assets.mirrorSetId = 42;
    snapshot.assets.mirrorHashes = { ['sample:' + kick]: sha };
    session['mirrorArchiveCache'].set(42, archive);
    const load = vi.fn(session['loadMirrorAssetsForSnapshot'].bind(session));
    Object.assign(session, { loadMirrorAssetsForSnapshot: load });
    welcome(snapshot, false);
    await load.mock.results[0].value;
    expect(restore).toHaveBeenCalledWith(original.filename, expect.any(Blob), expect.any(Function));
    restore.mockClear();
  }
  const confirmed = structuredClone(session['hostMapSnapshot']!);
  expect(confirmed.assets.mirrorHashes?.['sample:' + kick]).toBe(sha);
  const staged = await session.prepareEmbeddedSample('Kick.WAV', new Blob(['rejected']), () => true);
  if (!staged) throw new Error('expected staged sample');
  staged.publish(true);
  session.sendLocalOp(sampleOp(staged.ref));
  const frame = send.mock.lastCall![0];
  if (frame.type !== 'op') throw new Error('expected replacement op');
  const reject = () => receive({ type: 'error', opId: frame.opId, message: 'rejected', authoritativeMap: confirmed });
  return { session, reject, sha, restore, send, original, archive, confirmed };
}

it.each(['host', 'viewer'] as const)('restores rejected mirror sample bytes and casing for %s', async role => {
  const { session, reject, sha, restore, original } = await mirrorReplacement(role);
  const rollback = vi.fn();
  session['callbacks'].onRejectedEmbeddedSample = rollback;
  reject();
  expect(rollback).not.toHaveBeenCalled();
  expect(session.resolveUploadedAsset(kick)).toBeUndefined();
  expect.soft(session['currentAssets'].mirrorHashes?.['sample:' + kick]).toBe(sha);
  if (role === 'host') expect.soft(session['currentHostMirror']()?.mirrorHashes['sample:' + kick]).toBe(sha);
  await vi.waitFor(() => expect(restore).toHaveBeenCalledOnce());
  const [name, blob, owns] = restore.mock.calls[0];
  expect(name).toBe(original.filename);
  expect(await blob.text()).toBe('old');
  expect(owns()).toBe(true);
  expect(session['appliedEmbeddedShas'].get(kick)).toBe(sha);
  expect(session['appliedMirrorSamples'].has(kick)).toBe(true);
  session.invalidateEmbeddedSample(kick);
  expect(owns()).toBe(false);
});

it('requests only the missing rejected mirror sample hash when no archive is available', async () => {
  const { session, reject, sha, send } = await mirrorReplacement('viewer');
  session['activeMirrorArchive'] = null;
  session['mirrorArchiveCache'].clear();
  session['downloadedBlobs'].clear();
  reject();
  expect(send).toHaveBeenLastCalledWith({ type: 'rtc-signal', to: 'host',
    signal: { kind: 'asset-fallback', mapId: 'new', missingHashes: [sha] } });
});

it('accepts a rejected mirror sample from an ongoing download after the version changed', async () => {
  const { session, reject, sha, send, archive, confirmed, restore } = await mirrorReplacement('viewer');
  session['activeMirrorArchive'] = null;
  session['mirrorArchiveCache'].clear();
  session['downloadedBlobs'].clear();
  session['inFlightMirrorArchives'].set(42, Promise.resolve(archive));
  const loading = session['loadMirrorAssetsForSnapshot']('room', confirmed, 42);
  send.mockClear();
  reject();
  await loading;
  expect(send).not.toHaveBeenCalled();
  expect(restore).toHaveBeenCalledOnce();
  expect(session['appliedEmbeddedShas'].get(kick)).toBe(sha);
});

it('serves a rejected mirror sample to viewers on a later host fallback request', async () => {
  const { session, reject, sha } = await mirrorReplacement('host');
  reject();
  session['handleHostAssetFallback']('new', undefined, [sha]);
  await session['fallbackUpload'];
  expect(session.resolveUploadedAsset(kick)?.sha256).toBe(sha);
});

it('never applies mismatched archive bytes for a rejected mirror sample', async () => {
  const { reject, archive, original, restore, send, sha } = await mirrorReplacement('viewer');
  archive.entries[original.filename] = new TextEncoder().encode('wrong');
  reject();
  await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith({ type: 'rtc-signal', to: 'host',
    signal: { kind: 'asset-fallback', mapId: 'new', missingHashes: [sha] } }));
  expect(restore).not.toHaveBeenCalled();
});

it.each([true, false])('reports a missing optimistic sample once on same-map reconnect (host=%s)', isHost => {
  const { session, snapshot, publish, ack, welcome } = host(true);
  Object.assign(session, { syncRemoteAssets: vi.fn(), downloadSingleSample: vi.fn() });
  const rollback = vi.fn();
  session['callbacks'].onRejectedEmbeddedSample = rollback;
  snapshot.assets.embeddedSamples[kick] = sampleRef('a');
  if (isHost) { publish(); ack(); }
  else welcome(snapshot, false);
  const ref = sampleRef('b');
  session['currentAssets'].embeddedSamples[kick] = ref;
  session['uploadedAssetRefs'].set(kick, ref);
  session.sendLocalOp(sampleOp(ref));
  const version = session['sampleVersions'].get(kick) ?? 0;
  session['scheduleReconnect'](isHost);
  const next = { ...snapshot, rev: 2, assets: { ...snapshot.assets, embeddedSamples: {} } };
  welcome(next, isHost);
  welcome(next, isHost);
  expect(rollback.mock.calls).toEqual([[ref.filename, ref.sha256]]);
  expect(session['sampleVersions'].get(kick)).toBe(version + 1);
});

it('streams bounded slices after drain and preserves request framing', async () => {
  const { session } = host();
  const blob = new Blob([new Uint8Array(P2P_ASSET_CHUNK_BYTES * 2 + 7)]);
  const full = vi.spyOn(blob, 'arrayBuffer');
  const slice = vi.spyOn(blob, 'slice');
  session['localAssetBlobs'].set('sha', { blob, contentType: 'audio/mpeg' });
  const control = vi.fn(() => true);
  const frames: Uint8Array<ArrayBuffer>[] = [];
  const drain = vi.fn(async () => true);
  Object.assign(session, { rtc: { isAssetPeerOpen: () => true, waitForAssetDrain: drain,
    sendAssetControl: control, sendAssetBinary: (_: string, data: Uint8Array<ArrayBuffer>) => frames.push(data) } });
  await session['streamBlobToPeer']('peer', 'sha');
  expect(full).not.toHaveBeenCalled();
  expect(slice).toHaveBeenCalledTimes(3);
  expect(drain.mock.invocationCallOrder[0]).toBeLessThan(slice.mock.invocationCallOrder[0]);
  const decoded = frames.map(frame => decodeP2pAssetChunk(frame.buffer)!);
  expect(decoded.map(frame => frame.payload.length)).toEqual([P2P_ASSET_CHUNK_BYTES, P2P_ASSET_CHUNK_BYTES, 7]);
  expect(new Set(decoded.map(frame => frame.reqId)).size).toBe(1);
  expect(control).toHaveBeenLastCalledWith('peer', { type: 'end', reqId: decoded[0].reqId, sha256: 'sha' });
});

it('limits simultaneous P2P starts even for same-turn requests', async () => {
  const { session } = host();
  const blob = new Blob(['a']);
  session['localAssetBlobs'].set('sha', { blob, contentType: 'audio/mpeg' });
  Object.assign(session, { rtc: { isAssetPeerOpen: () => true, waitForAssetDrain: async () => true,
    sendAssetControl: () => true, sendAssetBinary: () => true } });
  for (let i = 0; i < 30; i++) session['enqueueP2pSend'](String(i), 'sha');
  await Promise.resolve();
  const concurrent = session['activeP2pUploads'];
  await Promise.all(session['p2pSendChains'].values());
  expect(concurrent).toBeGreaterThan(0);
  expect(concurrent).toBeLessThanOrEqual(P2P_MAX_CONCURRENT_STREAMS * 2);
});

it('serializes Blob fallback before the end frame and ignores oversized blobs', async () => {
  const order: string[] = [];
  const mesh = new LiveRtcMesh({ isHost: false, selfClientId: 'v', sendSignal: vi.fn(),
    onPeerStateChange: vi.fn(), onMessage: vi.fn(), onAssetBinary: () => order.push('chunk'),
    onAssetControl: () => order.push('end') });
  const slot = { peerId: 'h' } as Parameters<LiveRtcMesh['attachAssetChannel']>[0];
  mesh['peers'].set('h', slot);
  const dc = {} as RTCDataChannel;
  mesh['attachAssetChannel'](slot, dc);
  const send = (data: Blob | string) => dc.onmessage!.call(dc, { data } as MessageEvent);
  const blob = new Blob(['frame']);
  const read = vi.spyOn(blob, 'arrayBuffer');
  send(blob); send(blob); send('{"type":"end"}');
  await Promise.resolve();
  expect(read.mock.calls.length).toBeLessThanOrEqual(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(order).toEqual(['chunk', 'chunk', 'end']);
  const huge = new Blob([new Uint8Array(P2P_ASSET_CHUNK_BYTES * 4)]);
  const unexpected = vi.spyOn(huge, 'arrayBuffer');
  send(huge);
  await vi.advanceTimersByTimeAsync(0);
  expect(unexpected).not.toHaveBeenCalled();
});

it('resets old transfer slots and queues on RTC reconnect', async () => {
  const { session } = host();
  Object.assign(session, { rtc: { dispose: vi.fn(), isAssetPeerOpen: () => true, sendAssetControl: () => true },
    activeP2pUploads: 2 });
  const pending = session['fetchBlobViaP2p']('old', 'sha').catch(() => null);
  session['p2pQueuedShasByPeer'].set('old', new Set(['pending']));
  LiveSession.prototype['initRtcMesh'].call(session, session.getSnapshot().self!, []);
  expect(session['activeP2pUploads']).toBe(0);
  expect(session['p2pQueuedShasByPeer'].size).toBe(0);
  expect(session['p2pPendingBySha'].size).toBe(0);
  await pending;
  expect(session['activeP2pDownloads']).toBe(0);
});

it('shares one full audio read across overlapping viewer syncs', async () => {
  const { session, snapshot, welcome } = host();
  const audio = sampleRef('a', 'music.mp3');
  const blob = new Blob(['a']);
  const read = vi.spyOn(blob, 'arrayBuffer');
  Object.assign(session, { fetchAssetBlobPreferP2p: async () => blob });
  welcome(snapshot, false);
  session['p2pAssets'] = { ...snapshot.assets, audio };
  await Promise.all(Array.from({ length: 12 }, () => session['syncRemoteAssets']('room', snapshot.mapId)));
  expect(read).toHaveBeenCalledOnce();
  expect(session['callbacks'].onRemoteAudio).toHaveBeenCalledOnce();
});

it('bounds concurrent incoming P2P payloads across sync passes', async () => {
  const { session } = host();
  const control = vi.fn(() => true);
  Object.assign(session, { rtc: { isAssetPeerOpen: () => true, sendAssetControl: control } });
  const abort = new AbortController();
  const reads = Array.from({ length: 24 }, (_, i) => session['fetchBlobViaP2p']('host', String(i), abort.signal));
  abort.abort();
  await Promise.allSettled(reads);
  expect(control.mock.calls.length).toBeLessThanOrEqual(P2P_MAX_CONCURRENT_STREAMS);
  expect(session['p2pPendingBySha'].size).toBe(0);
});
