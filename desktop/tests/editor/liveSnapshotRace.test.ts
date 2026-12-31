import { collectEmbeddedFilenames } from '@/editor/hitsound/compositeSamples';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { commitEmbeddedEdit } from '@/editor/hitsound/beatmapSampleTransfer';
import { samplePathKey } from '@/editor/import/fileNames';
import { MAX_BATCH_ADD_FILES, MAX_SINGLE_ASSET_BYTES, sanitizeUploadedBeatmapFilename } from '@/editor/persistence/beatmapFiles';
import { EditorHistory } from '@/editor/history/history';
import { applyRemoteOpToBeatmap } from '@/editor/live/beatmapSync';
import { createCircle } from '@/editor/objects/hitObject';
import { watchHistoryCache } from '@/editor/persistence/localCache';
import { AutosaveScheduler, createMemoryBackend, EditorProjectStore, ProjectAssetStore } from '@/editor/persistence/localStore';
import { useProjectOps, type ProjectOpsDeps } from '@/editor/useProjectOps';
import type { LiveSession, LiveSessionCallbacks } from '@/editor/live/liveSession';
import { collectHostEmbeddedSamples, LiveViewerAssetStore } from '@/editor/live/liveViewerAssets';
import type { LiveMapSnapshot } from '@/editor/live/protocol';

// Run the editor callback in isolation without starting audio, WebGL or a room.
function setup() {
  const source = readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8');
  const liveSyncSource = readFileSync(new URL('../../../packages/shared/src/editor/useLiveSessionSync.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const start = liveSyncSource.indexOf('const collectCurrentLiveSnapshotAndAssets = ');
  const end = liveSyncSource.indexOf('}, [assetStore, beatmap, derived', start);
  const { outputText } = ts.transpileModule(liveSyncSource.slice(start, end) + '}, []);', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  });
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  const projectIdRef = { current: 'one' as string | null };
  const sampleMapRef = { current: { kick: 'old' } };
  const backend = createMemoryBackend();
  const assetStore = new ProjectAssetStore(backend);
  vi.spyOn(assetStore, 'loadAudio');
  vi.spyOn(assetStore, 'listEmbeddedSamples');
  const session = { waitForPendingHostSamples: vi.fn<LiveSession['waitForPendingHostSamples']>().mockResolvedValue(undefined),
    hasIncompleteHostSamples: vi.fn(() => false), clearRemoteMapCache: vi.fn(), clearIncompleteHostSamples: vi.fn(),
    isActive: false, disconnectHostPreservingLocal: vi.fn(), invalidateEmbeddedSample: vi.fn(),
    startHosting: vi.fn<LiveSession['startHosting']>().mockResolvedValue(null),
    isHost: false, stop: vi.fn(async () => { session.isHost = false; }) };
  const scope = {
    stashedSamplesRef: { current: [] }, setStashedSamples: vi.fn(),
    viewerFallbackRef: { current: false },
    promoteLiveRef: { current: vi.fn(async () => ({ ok: true, reason: '' })) },
    liveSessionRef: { current: session }, liveViewerMapRef: { current: false },
    history: new EditorHistory(beatmap), setDirty: vi.fn(), projectStore: new EditorProjectStore(backend),
    collectEmbeddedFilenames, collectHostEmbeddedSamples: vi.fn(collectHostEmbeddedSamples), liveViewerAssets: new LiveViewerAssetStore(),
    toast: { info: vi.fn(), error: vi.fn() },
    projectIdRef, beatmap, sampleMapRef, assetStore, derived: { formatVersion: 14 },
    optimisticEmbeddedEditsRef: { current: new Map() },
    localProjectInstanceRef: { current: 0 },
    editorAliveRef: { current: true }, liveSnapshotSeqRef: { current: 0 }, liveEditRevRef: { current: 0 },
    difficultySetRef: { current: null }, mirrorOriginRef: { current: null },
    resolveStoredBackground: async () => null, useCallback: (fn: unknown) => fn,
  };
  const collect = new Function(...Object.keys(scope), outputText + 'return collectCurrentLiveSnapshotAndAssets;')(
    ...Object.values(scope),
  ) as () => Promise<{ snapshot: LiveMapSnapshot; assets: Parameters<LiveSession['startHosting']>[1];
    isSameProject: () => boolean; isCurrent: () => boolean } | null>;
  return { scope, source, liveSyncSource, collect, projectIdRef, sampleMapRef, beatmap, assetStore, session };
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return { promise, open };
}

it('collects the exact referenced host sample before an older case variant', async () => {
  const { collect, beatmap, assetStore, scope } = setup();
  await assetStore.saveEmbeddedSample('one', 'Kick.wav', new Blob(['old']));
  await assetStore.saveEmbeddedSample('one', 'kick.wav', new Blob(['current']));
  beatmap.data.sampleFiles.kick = { kind: 'embedded', filename: 'kick.wav' };
  beatmap.data.sampleFiles.alias = { kind: 'embedded', filename: 'Kick.wav' };

  const samples = (await collect())?.assets.embeddedSamples;
  expect(samples?.map(s => s.filename)).toEqual(['kick.wav']);
  expect(await samples?.[0].blob.text()).toBe('current');

  scope.liveViewerAssets.setEmbeddedSample('KICK.wav', new Blob(['pending']));
  const overridden = (await collect())?.assets.embeddedSamples;
  expect(overridden?.map(s => s.filename)).toEqual(['KICK.wav']);
  expect(await overridden?.[0].blob.text()).toBe('pending');
});

it.each([false, true])('waits before reading host samples and rechecks project identity (switch=%s)', async change => {
  const { collect, session, scope, projectIdRef, assetStore } = setup();
  const transfer = gate();
  session.waitForPendingHostSamples.mockReturnValue(transfer.promise);
  const result = collect();
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  expect(session.waitForPendingHostSamples).toHaveBeenCalledOnce();
  expect(assetStore.listEmbeddedSamples).not.toHaveBeenCalled();
  const blob = new Blob(['new']);
  scope.liveViewerAssets.setEmbeddedSample('kick.wav', blob);
  if (change) projectIdRef.current = 'two';
  transfer.open();
  if (change) {
    expect(await result).toBeNull();
    expect(assetStore.listEmbeddedSamples).not.toHaveBeenCalled();
  } else {
    expect((await result)?.assets.embeddedSamples).toEqual([{ filename: 'kick.wav', blob }]);
  }
});

it.each(['host', 'start', 'superseded'])('blocks stale sample reads after a failed download (%s)', async mode => {
  const { collect, scope, session, assetStore } = setup();
  await assetStore.saveEmbeddedSample('one', 'kick.wav', new Blob(['stale']));
  const load = vi.spyOn(assetStore, 'loadEmbeddedSample');
  session.isHost = session.isActive = mode !== 'start';
  session.waitForPendingHostSamples.mockImplementationOnce(async opts => {
    if (mode === 'superseded') scope.liveSnapshotSeqRef.current++;
    if (opts?.requireComplete) throw new Error('missing kick.wav');
  });
  expect(await collect()).toBeNull();
  expect(session.waitForPendingHostSamples).toHaveBeenCalledWith({ requireComplete: true });
  expect(scope.collectHostEmbeddedSamples).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
  expect(session.disconnectHostPreservingLocal.mock.calls).toEqual(mode === 'host' ? [['missing kick.wav']] : []);
  expect(scope.toast.error.mock.calls).toEqual(mode === 'start' ? [['missing kick.wav']] : []);
});

it.each(['add', 'delete'])('keeps collaborative bindings on failed or superseded sample %s', async action => {
  const { scope, session, assetStore, projectIdRef, beatmap } = setup();
  const filename = 'kick.wav';
  const original = new Blob(['fallback']);
  scope.liveViewerAssets.setEmbeddedSample(filename, original);
  const binding = { kind: 'embedded' as const, filename };
  beatmap.setSampleFile('kick', binding);
  session.isActive = session.isHost = true;
  session.hasIncompleteHostSamples.mockReturnValue(true);
  session.invalidateEmbeddedSample.mockImplementation(() => session.hasIncompleteHostSamples.mockReturnValue(false));
  const env = { ...scope, liveSession: session, liveReadOnlyRef: { current: false }, trackName: null,
    ensureProjectId: () => projectIdRef.current, MAX_BATCH_ADD_FILES, MAX_SINGLE_ASSET_BYTES, sanitizeUploadedBeatmapFilename,
    helpers: { maxBatchAddFiles: MAX_BATCH_ADD_FILES, maxSingleAssetBytes: MAX_SINGLE_ASSET_BYTES, sanitizeUploadedBeatmapFilename } };
  const beatmapFileOpsSource = readFileSync(new URL('../../../packages/shared/src/editor/useBeatmapFileOps.ts', import.meta.url), 'utf8');
  const handlers = ['handleAddBeatmapFiles', 'handleDeleteBeatmapFile'].map(name => {
    const start = beatmapFileOpsSource.indexOf('const ' + name + ' = async');
    return beatmapFileOpsSource.slice(start, beatmapFileOpsSource.indexOf('\n  };', start) + 5);
  }).join('\n');
  const { outputText } = ts.transpileModule(handlers, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const { add, remove } = new Function(...Object.keys(env),
    outputText + 'return { add: handleAddBeatmapFiles, remove: handleDeleteBeatmapFile };')(...Object.values(env));
  const run = () => action === 'add' ? add([new File(['new'], filename)]) :
    remove({ kind: 'sample', filename, sampleKey: 'kick' });
  const write = vi.spyOn(assetStore, action === 'add' ? 'saveEmbeddedSample' : 'deleteEmbeddedSample');
  write.mockRejectedValueOnce(new Error('disk'));
  await expect(run()).resolves.toEqual(action === 'add' ?
    { added: 0, skipped: ['kick.wav（disk）'] } : { ok: false, error: 'disk' });
  expect(write).toHaveBeenCalledOnce();
  expect(scope.liveViewerAssets.getEmbeddedSample(filename)).toBe(original);
  expect(beatmap.data.sampleFiles.kick).toEqual(binding);
  expect(session.invalidateEmbeddedSample).not.toHaveBeenCalled();
  expect(session.hasIncompleteHostSamples()).toBe(true);
  write.mockImplementationOnce(async () => { projectIdRef.current = 'two'; });
  await run();
  expect(write).toHaveBeenCalledTimes(2);
  expect(session.invalidateEmbeddedSample).not.toHaveBeenCalled();
});

it.each(['save', 'delete', 'replace'])('rechecks a fallback absent from the disk listing during %s', async action => {
  const { assetStore, scope, collect } = setup();
  const memory = scope.liveViewerAssets;
  await assetStore.saveEmbeddedSample('one', 'other.wav', new Blob(['other']));
  const original = new Blob(['original']), replacement = new Blob(['replacement']);
  memory.setEmbeddedSample('kick.wav', original);
  const load = assetStore.loadEmbeddedSample.bind(assetStore);
  vi.spyOn(assetStore, 'loadEmbeddedSample').mockImplementationOnce(async (...args) => {
    if (action === 'save') (await memory.persistEmbeddedSamplesToAssetStore(assetStore, 'one'))();
    else memory.setEmbeddedSample('kick.wav', action === 'delete' ? null : replacement);
    return load(...args);
  });
  const samples = (await collect())!.assets.embeddedSamples;
  const kick = samples.find(s => s.filename === 'kick.wav');
  expect(kick?.blob).toBe(action === 'save' ? original : action === 'replace' ? replacement : undefined);
});

it('retains restored bytes if a concurrent save evicts the fallback during host collection', async () => {
  const { collect, assetStore, scope } = setup();
  await assetStore.saveEmbeddedSample('one', 'a.wav', new Blob(['stale']));
  await assetStore.saveEmbeddedSample('one', 'b.wav', new Blob(['other']));
  scope.liveViewerAssets.setEmbeddedSample('a.wav', new Blob(['restored']));
  const commit = await scope.liveViewerAssets.persistEmbeddedSamplesToAssetStore(assetStore, 'one');
  const load = assetStore.loadEmbeddedSample.bind(assetStore);
  vi.spyOn(assetStore, 'loadEmbeddedSample').mockImplementation((pid, filename) => {
    if (filename === 'b.wav') commit();
    return load(pid, filename);
  });
  const samples = (await collect())!.assets.embeddedSamples;
  expect(await samples.find(s => s.filename === 'a.wav')?.blob.text()).toBe('restored');
});

it('stops an old project before the next asset read', async () => {
  const { collect, projectIdRef, assetStore } = setup();
  const pending = collect();
  projectIdRef.current = 'two';
  expect(await pending).toBeNull();
  expect(assetStore.listEmbeddedSamples).not.toHaveBeenCalled();
});

it('only publishes the latest collection and freezes its data before the first await', async () => {
  const { collect, sampleMapRef, beatmap } = setup();
  const old = collect();
  beatmap.data.metadata.title = 'new';
  const current = collect();
  beatmap.data.metadata.title = 'later';
  sampleMapRef.current.kick = 'later';
  expect.soft(await old).toBeNull();
  const result = await current;
  expect(result?.snapshot.beatmap.metadata.title).toBe('new');
  expect(result?.snapshot.sampleMap.kick).toBe('old');
  await collect();
  expect(result?.isCurrent()).toBe(false);
});

function broadcastHarness() {
  const setupResult = setup();
  const { source, liveSyncSource, scope, collect } = setupResult;
  const env = { ...scope, finalizeLiveExit: vi.fn(), collectCurrentLiveSnapshotAndAssets: collect, cloudUserId: 'user',
    syncLiveHostIfNeeded: vi.fn(), setLiveRoomCode: vi.fn(), setIsLiveViewerMap: vi.fn(),
    setLiveDiffLoadingId: vi.fn(), liveDiffSwitchSeqRef: { current: 0 },
    embeddedNamesRef: { current: [] as string[] }, samplePathKey,
    addEmbeddedSample: vi.fn(), applyRemoteOpToBeatmap, applyingRemoteLiveRef: {},
    prevSampleFilesRef: {}, syncChangedBackground: vi.fn() };
  const reset = source.slice(source.indexOf('\n', source.indexOf('const mirrorOriginRef = ')), source.indexOf('const liveReadOnlyMessage = '));
  const callbackStart = liveSyncSource.indexOf('onRemoteOp: (op', liveSyncSource.indexOf('onRoomClosed: finalizeLiveExit'));
  const callbacks = liveSyncSource.slice(callbackStart, liveSyncSource.indexOf('onFollowPlaybackSync:', callbackStart));
  const broadcast = liveSyncSource.slice(liveSyncSource.indexOf('const startLiveBroadcast = '), liveSyncSource.lastIndexOf('  return {'));
  const { outputText } = ts.transpileModule(reset + broadcast + 'const remote = {' + callbacks + '};', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  });
  const run = new Function(...Object.keys(env),
    outputText + 'return { broadcast: startLiveBroadcast, toggleLiveBroadcast, markLocalProjectLoaded, ...remote };');
  return { ...setupResult, setLiveRoomCode: env.setLiveRoomCode,
    embeddedNamesRef: env.embeddedNamesRef, addEmbeddedSample: env.addEmbeddedSample, startHosting: setupResult.session.startHosting, ...run(...Object.values(env)) as {
    broadcast: () => Promise<void>; toggleLiveBroadcast: () => void; markLocalProjectLoaded: () => void;
    onRemoteOp: (op: Parameters<typeof applyRemoteOpToBeatmap>[1]) => void;
    onRejectedEmbeddedSample: NonNullable<LiveSessionCallbacks['onRejectedEmbeddedSample']>;
    onRemoteEmbeddedSample: (filename: string, blob: Blob) => Promise<void> | void;
  } };
}

it.each([true, false])('replaces a mixed-case host sample at its original storage key (listed=%s)', async listed => {
  const { scope, session, assetStore, onRemoteEmbeddedSample, addEmbeddedSample, embeddedNamesRef } = broadcastHarness();
  session.isActive = session.isHost = true;
  const canonical = 'Drums/Kick.WAV';
  if (listed) embeddedNamesRef.current = [canonical];
  await assetStore.saveEmbeddedSample('one', canonical, new Blob(['old']));
  const cache = vi.spyOn(scope.liveViewerAssets, 'setEmbeddedSample');
  const blob = new Blob(['new']);
  await onRemoteEmbeddedSample('drums/kick.wav', blob);
  expect.soft(await assetStore.listEmbeddedSamples('one')).toEqual([canonical]);
  expect.soft(await (await assetStore.loadEmbeddedSample('one', canonical))?.text()).toBe('new');
  expect.soft(addEmbeddedSample).toHaveBeenCalledWith(canonical, blob);
  expect.soft(cache).toHaveBeenCalledWith(canonical, blob);
  expect(scope.liveViewerAssets.listEmbeddedSamples()).toEqual([]);
});

it('retains host fallback bytes without guessing a storage key if listing fails', async () => {
  const { session, scope, assetStore, onRemoteEmbeddedSample } = broadcastHarness();
  session.isActive = session.isHost = true;
  vi.mocked(assetStore.listEmbeddedSamples).mockRejectedValueOnce(new Error('disk'));
  const save = vi.spyOn(assetStore, 'saveEmbeddedSample');
  const blob = new Blob(['pending']);
  await onRemoteEmbeddedSample('kick.wav', blob);
  expect(save).not.toHaveBeenCalled();
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBe(blob);
  expect(scope.history.dirty).toBe(true);
});

it('discards a remote sample if the host reloads during the filename lookup', async () => {
  const { session, markLocalProjectLoaded, assetStore, onRemoteEmbeddedSample, addEmbeddedSample } = broadcastHarness();
  session.isActive = session.isHost = true;
  const lookup = gate();
  vi.mocked(assetStore.listEmbeddedSamples).mockImplementationOnce(async () => { await lookup.promise; return ['Kick.wav']; });
  const save = vi.spyOn(assetStore, 'saveEmbeddedSample');
  const pending = onRemoteEmbeddedSample('KICK.wav', new Blob(['late']));
  markLocalProjectLoaded();
  lookup.open();
  await pending;
  expect(save).not.toHaveBeenCalled();
  expect(addEmbeddedSample).not.toHaveBeenCalled();
});

it('leaves an active viewer room on local load even before the first remote map arrives', () => {
  const { session, scope, markLocalProjectLoaded, setLiveRoomCode } = broadcastHarness();
  session.isActive = true;
  Object.assign(session, { getSnapshot: () => ({ phase: 'connected' }) });
  markLocalProjectLoaded();
  expect(session.stop).toHaveBeenCalledOnce();
  expect(setLiveRoomCode).toHaveBeenCalledExactlyOnceWith(null);
  expect(scope.toast.info).toHaveBeenCalledWith('已打开本地谱面，并退出当前协同直播');
});

it.each(['idle', 'starting', 'joining', 'host'])('keeps %s sessions untouched on local load', phase => {
  const { session, scope, markLocalProjectLoaded, setLiveRoomCode } = broadcastHarness();
  session.isActive = phase !== 'idle';
  session.isHost = phase === 'host';
  Object.assign(session, { getSnapshot: () => ({ phase: phase === 'host' ? 'connected' : phase }) });
  markLocalProjectLoaded();
  expect(session.stop).not.toHaveBeenCalled();
  expect(setLiveRoomCode).not.toHaveBeenCalled();
  expect(scope.toast.info).not.toHaveBeenCalled();
});

it('ignores a late viewer sample after loading a local project', async () => {
  const { session, scope, markLocalProjectLoaded, onRemoteEmbeddedSample, addEmbeddedSample, assetStore } = broadcastHarness();
  session.isActive = true;
  scope.liveViewerMapRef.current = true;
  const save = vi.spyOn(assetStore, 'saveEmbeddedSample');
  const cache = vi.spyOn(scope.liveViewerAssets, 'setEmbeddedSample');
  const transfer = gate();
  const pending = transfer.promise.then(() => onRemoteEmbeddedSample('kick.wav', new Blob(['remote'])));
  markLocalProjectLoaded();
  expect(session.clearRemoteMapCache).toHaveBeenCalledOnce();
  transfer.open();
  await pending;
  expect.soft(save).not.toHaveBeenCalled();
  expect.soft(cache).not.toHaveBeenCalled();
  expect.soft(addEmbeddedSample).not.toHaveBeenCalled();
  expect.soft(scope.history.dirty).toBe(false);
  expect.soft(scope.setDirty).not.toHaveBeenCalled();
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBeNull();
});

it('keeps fallback bytes when a host save finishes after reopening the same project', async () => {
  const { session, scope, markLocalProjectLoaded, onRemoteEmbeddedSample, assetStore, embeddedNamesRef } = broadcastHarness();
  session.isActive = session.isHost = true;
  embeddedNamesRef.current = ['kick.wav'];
  const write = gate();
  vi.spyOn(assetStore, 'saveEmbeddedSample').mockReturnValueOnce(write.promise);
  const blob = new Blob(['shared']);
  const pending = onRemoteEmbeddedSample('kick.wav', blob);
  expect(assetStore.saveEmbeddedSample).toHaveBeenCalledOnce();
  markLocalProjectLoaded();
  scope.liveViewerAssets.setEmbeddedSample('kick.wav', blob);
  write.open();
  await pending;
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBe(blob);
});

it('retains failed host writes on restart but clears them on a project load', async () => {
  const { broadcast, startHosting, scope, session, toggleLiveBroadcast, markLocalProjectLoaded,
    onRemoteEmbeddedSample, assetStore } = broadcastHarness();
  await broadcast();
  session.isHost = session.isActive = true;
  vi.spyOn(assetStore, 'saveEmbeddedSample').mockRejectedValueOnce(new Error('disk'));
  const blob = new Blob(['fallback']);
  await onRemoteEmbeddedSample('kick.wav', blob);
  toggleLiveBroadcast();
  expect(session.stop).toHaveBeenCalledOnce();
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBe(blob);
  await broadcast();
  expect(session.clearRemoteMapCache).toHaveBeenCalledTimes(2);
  expect(startHosting.mock.calls[1][1].embeddedSamples).toEqual([{ filename: 'kick.wav', blob }]);
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBe(blob);
  expect(session.clearIncompleteHostSamples).not.toHaveBeenCalled();
  markLocalProjectLoaded();
  expect(session.clearIncompleteHostSamples).toHaveBeenCalledOnce();
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBeNull();
});

it('clears viewer bytes before starting a local broadcast', async () => {
  const { broadcast, startHosting, scope } = broadcastHarness();
  scope.liveViewerMapRef.current = true;
  scope.liveViewerAssets.setEmbeddedSample('kick.wav', new Blob(['viewer']));
  await broadcast();
  expect(scope.liveViewerMapRef.current).toBe(false);
  expect(startHosting.mock.calls[0][1].embeddedSamples).toEqual([]);
});

it('keeps a dirty host dirty when the sample arrives after saveNow captured the snapshot', async () => {
  const { scope, beatmap, onRemoteOp, onRemoteEmbeddedSample } = broadcastHarness();
  scope.liveSessionRef.current.isHost = scope.liveSessionRef.current.isActive = true;
  const { history, projectStore } = scope;
  beatmap.addObject(createCircle({ id: 'c', time: 100, x: 10, y: 10 }));
  const deps = { ...scope, getUser: () => null, createdAtRef: { current: 1 }, embeddedNamesRef: { current: [] },
    extraFilesRef: { current: [] }, setLastSavedAt: vi.fn(), setCurrentProjectId: vi.fn(), setNotice: vi.fn(),
    setDifficultySet: vi.fn() } as unknown as ProjectOpsDeps;
  const capture = vi.fn<(ops: ReturnType<typeof useProjectOps>) => void>();
  function Harness() { capture(useProjectOps(deps)); return null; }
  renderToString(createElement(Harness));
  const entered = gate(), release = gate();
  const write = projectStore.saveSnapshotWithAssets.bind(projectStore);
  vi.spyOn(projectStore, 'saveSnapshotWithAssets').mockImplementation(async (record, assets) => {
    await write(record, assets);
    entered.open();
    await release.promise;
  });
  onRemoteOp({ kind: 'set-sample-file', key: 'kick', source: { kind: 'embedded', filename: 'kick.wav' } });
  expect(history.dirty).toBe(true);
  const revision = history.revision;
  const scheduler = new AutosaveScheduler(vi.fn());
  const unsubscribe = watchHistoryCache(history, scheduler);
  try {
    const saving = capture.mock.calls[0][0].saveNowRef.current();
    await entered.promise;
    await onRemoteEmbeddedSample('kick.wav', new Blob(['new']));
    release.open();
    expect.soft(await saving).toBe(false);
    expect.soft(history.revision).toBe(revision + 1);
    expect.soft(history.dirty).toBe(true);
    expect.soft(history.markSaved(revision)).toBe(false);
    expect(scheduler.pending).toBe(true);
  } finally {
    release.open();
    unsubscribe();
    scheduler.dispose();
  }
});

it('marks scratch projects dirty on sample delivery without writing to a missing project', async () => {
  const { scope, projectIdRef, assetStore, onRemoteEmbeddedSample } = broadcastHarness();
  scope.liveSessionRef.current.isHost = scope.liveSessionRef.current.isActive = true;
  projectIdRef.current = null;
  const save = vi.spyOn(assetStore, 'saveEmbeddedSample');
  await onRemoteEmbeddedSample('kick.wav', new Blob(['new']));
  expect(scope.history.revision).toBe(1);
  expect(scope.setDirty).toHaveBeenCalledWith(true);
  expect(save).not.toHaveBeenCalled();
});

it('hands sustained edits to the in-room refresh after bounded collection retries', async () => {
  const { broadcast, startHosting, scope, assetStore } = broadcastHarness();
  vi.mocked(assetStore.loadAudio).mockImplementation(async () => {
    scope.liveEditRevRef.current++;
    return null;
  });
  await broadcast();
  expect(assetStore.loadAudio).toHaveBeenCalledTimes(3);
  expect(startHosting).toHaveBeenCalledOnce();
  const [, , , isCurrent, retry] = startHosting.mock.calls[0];
  expect(isCurrent?.()).toBe(false);
  expect(retry?.isSameProject()).toBe(true);
  expect(retry?.refresh).toBeTypeOf('function');
});

it('recollects an ordinary edit made during asset reads before starting the room', async () => {
  const { broadcast, startHosting, beatmap, scope } = broadcastHarness();
  const pending = broadcast();
  beatmap.data.metadata.title = 'edited';
  scope.liveEditRevRef.current++;
  await pending;
  expect(startHosting.mock.calls.map(([s]) => s.beatmap.metadata.title)).toEqual(['edited']);
});

it.each([true, false])('recollects edits during a host switch (remote=%s)', async remote => {
  vi.useFakeTimers();
  try {
    const { scope, beatmap, collect, assetStore } = setup();
    let notify!: (events: { type: string; objects?: unknown[] }[]) => void;
    const liveSession = { isHost: true, isActive: true, canEdit: remote, sendLocalOp: vi.fn(), beginHostMapSwitch: vi.fn(),
      getSnapshot: () => ({ code: 'room' }), syncHostMapSwitch: vi.fn() };
    const env = { ...scope, liveSession, liveSessionRef: { current: liveSession }, window: globalThis,
      useRef: (current: unknown) => ({ current }), useEffect: (fn: () => void) => fn(),
      collectCurrentLiveSnapshotAndAssets: collect, applyingRemoteLiveRef: { current: false }, prevSampleFilesRef: {},
      beatmap: { ...beatmap, subscribeChanges: (fn: typeof notify) => { notify = fn; } },
    };
    const liveSyncSource = readFileSync(new URL('../../../packages/shared/src/editor/useLiveSessionSync.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const start = liveSyncSource.indexOf('  const mapSwitchTimer = ');
    const end = liveSyncSource.indexOf('  const joiningRef =', start);
    const { outputText } = ts.transpileModule(liveSyncSource.slice(start, end), {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    });
    new Function(...Object.keys(env), outputText)(...Object.values(env));
    notify([{ type: 'objects-removed', objects: [] }]);
    expect(liveSession.beginHostMapSwitch).toHaveBeenCalledOnce();
    vi.mocked(assetStore.loadAudio).mockImplementationOnce(async () => {
      beatmap.data.metadata.title = 'during switch';
      env.applyingRemoteLiveRef.current = remote;
      notify([{ type: 'metadata-changed' }]);
      env.applyingRemoteLiveRef.current = false;
      return null;
    });
    await vi.advanceTimersByTimeAsync(250);
    expect(liveSession.sendLocalOp).not.toHaveBeenCalled();
    expect(scope.promoteLiveRef.current).toHaveBeenCalledBefore(liveSession.syncHostMapSwitch);
    expect(liveSession.syncHostMapSwitch.mock.calls.map(([s]) => s.beatmap.metadata.title)).toEqual(['during switch']);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps scratch host identity but recollects after first ID allocation', async () => {
  const { projectIdRef, collect, broadcast, startHosting, session } = broadcastHarness();
  projectIdRef.current = null;
  const result = await collect();
  projectIdRef.current = 'p_first';
  expect.soft(result?.isSameProject()).toBe(true);
  expect(result?.isCurrent()).toBe(false);
  projectIdRef.current = null;
  session.waitForPendingHostSamples.mockImplementationOnce(async () => { projectIdRef.current = 'p_first'; });
  await broadcast();
  expect(startHosting).toHaveBeenCalledOnce();
  expect(startHosting.mock.calls[0][0].setId).toBe('p_first');
});

it('invalidates scratch host identity on a new project even when both IDs are null', async () => {
  const { projectIdRef, collect, markLocalProjectLoaded } = broadcastHarness();
  projectIdRef.current = null;
  const result = await collect();
  markLocalProjectLoaded();
  expect(result?.isSameProject()).toBe(false);
});

async function optimisticSample(previous = false, synchronous = false) {
  const harness = broadcastHarness();
  const { scope, session, source, assetStore, embeddedNamesRef, onRejectedEmbeddedSample: reject } = harness;
  const filename = 'Kick.WAV', sha256 = 'a'.repeat(64);
  if (previous) await assetStore.saveEmbeddedSample('one', filename, new Blob(['previous']));
  if (synchronous) scope.beatmap.setSampleFile('kick', { kind: 'embedded', filename });
  const ref = { filename, sha256, size: 3 };
  const liveSession = Object.assign(session, {
    isActive: true, isHost: true, canEdit: true, mapId: 'map', getSnapshot: () => ({ code: 'room' }),
    prepareEmbeddedSample: async () => ({ ref, publish: vi.fn() }),
    resolveUploadedAsset: () => ref, uploadSingleEmbeddedSample: vi.fn(),
    sendLocalOp: vi.fn(() => { if (synchronous) reject('kick.wav', sha256); }),
  });
  const env = {
    ...scope, liveSession, commitEmbeddedEdit, samplePathKey, embeddedNamesRef,
    embeddedEditBusy: { current: false }, embeddedEditSerial: { current: 0 }, liveReadOnlyRef: { current: false },
    embeddedUrlsRef: { current: new Map<string, string>() }, addSampleLocalUrlRef: {}, sampleCache: { forget: vi.fn() },
    setEmbeddedNames: vi.fn(), bumpBeatmapFiles: vi.fn(), syncLiveHostIfNeeded: vi.fn(),
    trackName: null, ensureProjectId: () => 'one', MAX_BATCH_ADD_FILES, MAX_SINGLE_ASSET_BYTES,
    sanitizeUploadedBeatmapFilename, sampleFileKeyOf: () => 'other', cacheNowRef: { current: vi.fn() },
    helpers: { commitEmbeddedEdit, maxBatchAddFiles: MAX_BATCH_ADD_FILES, maxSingleAssetBytes: MAX_SINGLE_ASSET_BYTES, sanitizeUploadedBeatmapFilename },
  };
  const beatmapFileOpsSource = readFileSync(new URL('../../../packages/shared/src/editor/useBeatmapFileOps.ts', import.meta.url), 'utf8');
  const embeddedSampleOpsSource = readFileSync(new URL('../../../packages/shared/src/editor/useEmbeddedSampleOps.ts', import.meta.url), 'utf8');
  const handlers = ['addEmbeddedSample', 'runEmbeddedEdit', 'handleAddBeatmapFiles'].map(name => {
    const src = name === 'runEmbeddedEdit' ? embeddedSampleOpsSource : name === 'handleAddBeatmapFiles' ? beatmapFileOpsSource : source;
    const start = src.indexOf('const ' + name + ' = ');
    return src.slice(start, src.indexOf('\n  };', start) + 5);
  }).join('\n');
  const { outputText } = ts.transpileModule(handlers, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const { runEmbeddedEdit, handleAddBeatmapFiles } = new Function(...Object.keys(env),
    outputText + 'return { runEmbeddedEdit, handleAddBeatmapFiles };')(...Object.values(env));
  runEmbeddedEdit('add', 'kick', filename, { localFile: new Blob(['new']) }, scope.history.execute.bind(scope.history));
  await vi.waitFor(() => expect(env.embeddedEditBusy.current).toBe(false));
  expect(scope.toast.error).not.toHaveBeenCalled();
  const read = async (name = filename) => (await assetStore.loadEmbeddedSample('one', name))?.text();
  return { ...harness, ...env, read, filename, sha256, reject, handleAddBeatmapFiles };
}

it.each([false, true])('removes rejected optimistic bytes before storage settles (synchronous=%s)', async synchronous => {
  const env = await optimisticSample(false, synchronous);
  const { assetStore, reject, liveViewerAssets, sha256, read, embeddedNamesRef, embeddedUrlsRef } = env;
  const disk = gate();
  const remove = assetStore.deleteEmbeddedSample.bind(assetStore);
  if (!synchronous) {
    expect(await read()).toBe('new');
    vi.spyOn(assetStore, 'deleteEmbeddedSample').mockImplementationOnce(async (...args) => {
      await disk.promise;
      await remove(...args);
    });
    reject('kick.wav', sha256);
  } else expect(env.liveSession.sendLocalOp).toHaveBeenCalledOnce();
  try {
    expect(embeddedNamesRef.current).toEqual([]);
    expect(embeddedUrlsRef.current.size).toBe(0);
    expect(env.setEmbeddedNames).toHaveBeenLastCalledWith([]);
    expect(env.sampleCache.forget).toHaveBeenCalledOnce();
    expect(liveViewerAssets.getEmbeddedSample('kick.wav')).toBeNull();
    expect(liveViewerAssets.snapshot().isRemovedEmbeddedSample?.('kick.wav')).toBe(true);
    expect(await collectHostEmbeddedSamples(assetStore, 'one', liveViewerAssets)).toEqual([]);
    expect(env.optimisticEmbeddedEditsRef.current.size).toBe(0);
  } finally { disk.open(); }
  await vi.waitFor(async () => expect(await read()).toBeUndefined());
});

function fallbackPersistence(source: string, scope: ReturnType<typeof setup>['scope']) {
  const env = { ...scope, samplePathKey };
  const start = source.indexOf('persistFallbackAssets: async');
  const { outputText } = ts.transpileModule('const deps = {' + source.slice(start, source.indexOf('onLocalProjectLoaded:', start)) + '};', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  });
  return new Function(...Object.keys(env), outputText + 'return deps;')(...Object.values(env)) as {
    persistFallbackAssets: (pid: string) => Promise<{ commit?: () => void }>;
  };
}

it.each([false, true])('rolls back a rejected optimistic sample after explicit save (viewer=%s)', async viewer => {
  const env = await optimisticSample();
  env.liveViewerMapRef.current = viewer;
  const { persistFallbackAssets } = fallbackPersistence(env.source, env.scope);
  const saved = await persistFallbackAssets('one');
  saved.commit?.();
  expect(await env.read()).toBe('new');
  expect(env.embeddedUrlsRef.current.has('kick.wav')).toBe(true);
  env.reject('kick.wav', env.sha256);
  expect(await env.read()).toBeUndefined();
  expect(env.embeddedUrlsRef.current.has('kick.wav')).toBe(false);
  expect(env.embeddedNamesRef.current).toEqual([]);
  expect(env.liveViewerAssets.getEmbeddedSample(env.filename)).toBeNull();
});

it.each(['different fallback', 'later write'])('keeps newer bytes on rejection after explicit save (%s)', async owner => {
  const env = await optimisticSample();
  const newer = new Blob(['newer']);
  if (owner === 'different fallback') env.liveViewerAssets.setEmbeddedSample(env.filename, newer);
  const { persistFallbackAssets } = fallbackPersistence(env.source, env.scope);
  const saved = await persistFallbackAssets('one');
  saved.commit?.();
  if (owner === 'later write') await env.assetStore.saveEmbeddedSample('one', env.filename, newer);
  env.reject('kick.wav', env.sha256);
  expect(await env.read()).toBe('newer');
  expect(env.embeddedNamesRef.current).toContain(env.filename);
  expect(env.sampleCache.forget).not.toHaveBeenCalled();
});

it('restores local bytes without a prior room binding on rejection', async () => {
  const env = await optimisticSample(true);
  const { filename, read, liveViewerAssets, reject, sha256, embeddedNamesRef } = env;
  expect(await read()).toBe('new');
  reject('kick.wav', sha256);
  expect(await read()).toBe('previous');
  expect(await liveViewerAssets.getEmbeddedSample(filename)?.text()).toBe('previous');
  expect(embeddedNamesRef.current).toEqual([filename]);
  expect(env.bumpBeatmapFiles).toHaveBeenCalledTimes(2);
  expect(await (await fetch(env.embeddedUrlsRef.current.get('kick.wav')!)).text()).toBe('previous');
});

it.each(['version', 'hash', 'project', 'reset', 'remote', 'upload', 'recased upload'])('ignores rejection for a different sample owner (%s)', async owner => {
  const env = await optimisticSample();
  const { assetStore, filename, reject, sha256, read, liveViewerAssets, embeddedNamesRef } = env;
  expect(await read()).toBe('new');
  if (owner === 'version') await assetStore.saveEmbeddedSample('one', filename, new Blob(['later']));
  if (owner === 'project') env.projectIdRef.current = 'two';
  if (owner === 'reset') env.markLocalProjectLoaded();
  if (owner === 'remote') {
    vi.spyOn(assetStore, 'saveEmbeddedSample').mockRejectedValueOnce(new Error('disk'));
    await env.onRemoteEmbeddedSample('kick.wav', new Blob(['remote']));
  }
  if (owner === 'recased upload') {
    expect(await env.handleAddBeatmapFiles([new File(['file'], 'kick.wav')])).toMatchObject({ added: 1 });
    reject(filename, sha256);
    expect(await read('kick.wav')).toBe('file');
    expect(await liveViewerAssets.getEmbeddedSample('kick.wav')?.text()).toBe('file');
    expect(embeddedNamesRef.current).toContain(filename);
    return;
  }
  if (owner === 'upload') {
    expect(await env.handleAddBeatmapFiles([new File(['file'], 'other.wav')])).toMatchObject({ added: 1 });
    reject('other.wav', sha256);
    expect(await read('other.wav')).toBe('file');
    expect(await liveViewerAssets.getEmbeddedSample('other.wav')?.text()).toBe('file');
    expect(embeddedNamesRef.current).toContain('other.wav');
    return;
  }
  reject(filename, owner === 'hash' ? 'b'.repeat(64) : sha256);
  expect(await read()).toBe(owner === 'version' ? 'later' : 'new');
  expect(embeddedNamesRef.current).toContain(filename);
  if (owner === 'remote') expect(await liveViewerAssets.getEmbeddedSample(filename)?.text()).toBe('remote');
});

it.each([true, false])('republishes offline sample undo and redo before storage settles (replacement=%s)', async replacement => {
  const { scope, collect, session, assetStore } = setup();
  const filename = 'kick.wav';
  if (replacement) await assetStore.saveEmbeddedSample('one', filename, new Blob(['old']));
  const liveSession = Object.assign(session, {
    isActive: false, canEdit: true, mapId: null as string | null, invalidateEmbeddedSample: vi.fn(),
    getSnapshot: () => ({ code: session.isHost ? 'room' : null }), syncHostMapSwitch: vi.fn(),
  });
  const env = {
    ...scope, liveSession, commitEmbeddedEdit, samplePathKey, window: globalThis,
    useRef: (current: unknown) => ({ current }), collectCurrentLiveSnapshotAndAssets: collect,
    embeddedEditBusy: { current: false }, embeddedEditSerial: { current: 0 }, liveReadOnlyRef: { current: false },
    embeddedNamesRef: { current: [filename] }, embeddedUrlsRef: { current: new Map() }, addSampleLocalUrlRef: {},
    addEmbeddedSample: vi.fn(), setEmbeddedNames: vi.fn(), bumpBeatmapFiles: vi.fn(),
    helpers: { commitEmbeddedEdit },
  };
  const embeddedSampleOpsSource = readFileSync(new URL('../../../packages/shared/src/editor/useEmbeddedSampleOps.ts', import.meta.url), 'utf8');
  const liveSyncSource = readFileSync(new URL('../../../packages/shared/src/editor/useLiveSessionSync.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const schedule = liveSyncSource.slice(liveSyncSource.indexOf('const mapSwitchTimer = '), liveSyncSource.indexOf('  useEffect(', liveSyncSource.indexOf('const mapSwitchTimer = ')));
  const edit = embeddedSampleOpsSource.slice(embeddedSampleOpsSource.indexOf('const runEmbeddedEdit = '), embeddedSampleOpsSource.indexOf('const runEmbeddedDelete = '));
  const { outputText } = ts.transpileModule(schedule + edit, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const run = new Function(...Object.keys(env), outputText + 'return runEmbeddedEdit;')(...Object.values(env));
  const next = new Blob(['new']);
  run('replace', 'kick', filename, { localFile: next }, scope.history.execute.bind(scope.history));
  await vi.waitFor(() => expect(env.embeddedEditBusy.current).toBe(false));
  expect(await (await assetStore.loadEmbeddedSample('one', filename))?.text()).toBe('new');
  liveSession.isHost = liveSession.isActive = true;
  liveSession.mapId = 'host-map';
  // Keep the pre-undo bytes readable until after publication.
  const disk = gate();
  vi.spyOn(assetStore, replacement ? 'saveEmbeddedSample' : 'deleteEmbeddedSample').mockReturnValueOnce(disk.promise);
  const load = vi.spyOn(assetStore, 'loadEmbeddedSample');
  vi.useFakeTimers();
  try {
    scope.history.undo();
    await vi.advanceTimersByTimeAsync(100);
    expect(liveSession.invalidateEmbeddedSample).toHaveBeenCalledWith(filename);
    expect(liveSession.syncHostMapSwitch).toHaveBeenCalledOnce();
    const samples = liveSession.syncHostMapSwitch.mock.calls[0][1].embeddedSamples;
    if (replacement) expect(await samples[0].blob.text()).toBe('old');
    else expect(samples).toEqual([]);
    expect(load).not.toHaveBeenCalled();
    disk.open();
    scope.history.redo();
    await vi.advanceTimersByTimeAsync(100);
    expect(liveSession.syncHostMapSwitch).toHaveBeenCalledTimes(2);
    expect(await liveSession.syncHostMapSwitch.mock.calls[1][1].embeddedSamples[0].blob.text()).toBe('new');
  } finally {
    disk.open();
    vi.useRealTimers();
  }
});

function scratchSave() {
  const { source, scope, beatmap, projectIdRef, assetStore, onRemoteOp, onRemoteEmbeddedSample } = broadcastHarness();
  const onSaveStatus = vi.fn();
  projectIdRef.current = null;
  beatmap.addObject(createCircle({ id: 'c', time: 100, x: 10, y: 10 }));
  const blob = new Blob(['original']);
  scope.liveViewerAssets.setEmbeddedSample('Kick.wav', blob);
  const persistence = fallbackPersistence(source, scope);
  const deps = { ...scope, ...persistence, onSaveStatus, getUser: () => ({ id: 1 }), createdAtRef: { current: null },
    embeddedNamesRef: { current: ['Kick.wav'] }, extraFilesRef: { current: [] }, setLastSavedAt: vi.fn(),
    setCurrentProjectId: vi.fn(), setNotice: vi.fn(), setDifficultySet: vi.fn(), setCloudBusy: vi.fn(),
    setCloudSaves: vi.fn(), setCloudError: vi.fn(), cloudApi: { missingBlobs: async () => [],
      createSave: async () => ({}), listSaves: async () => ({ saves: [] }) } } as unknown as ProjectOpsDeps;
  const capture = vi.fn<(ops: ReturnType<typeof useProjectOps>) => void>();
  function Harness() { capture(useProjectOps(deps)); return null; }
  renderToString(createElement(Harness));
  return { ...scope, blob, assetStore, onRemoteOp, onRemoteEmbeddedSample, onSaveStatus, ops: capture.mock.calls[0][0] };
}

it.each(['saveNowRef', 'saveCloudNowRef'] as const)('rechecks collaborator bindings added during fallback writes in %s', async method => {
  for (const delivered of [true, false]) {
    const { ops, history, assetStore, liveSessionRef, projectIdRef, onRemoteOp, onRemoteEmbeddedSample } = scratchSave();
    const session = liveSessionRef.current;
    session.isHost = session.isActive = true;
    const entered = gate(), release = gate();
    const write = assetStore.saveEmbeddedSample.bind(assetStore);
    vi.spyOn(assetStore, 'saveEmbeddedSample').mockImplementationOnce(async (...args) => {
      entered.open();
      await release.promise;
      await write(...args);
    });
    const saving = ops[method].current();
    await entered.promise;
    onRemoteOp({ kind: 'set-sample-file', key: 'snare', source: { kind: 'embedded', filename: 'snare.wav' } });
    session.hasIncompleteHostSamples.mockReturnValue(true);
    session.waitForPendingHostSamples.mockImplementationOnce(async () => {
      if (!delivered) throw new Error('offline');
      await onRemoteEmbeddedSample('snare.wav', new Blob(['snare']));
      session.hasIncompleteHostSamples.mockReturnValue(false);
    });
    release.open();
    expect.soft(await saving).toBe(delivered);
    expect.soft(history.dirty).toBe(!delivered);
    expect.soft(session.waitForPendingHostSamples).toHaveBeenNthCalledWith(2, { requireComplete: true });
    if (delivered) {
      expect.soft(await (await assetStore.loadEmbeddedSample(projectIdRef.current!, 'snare.wav'))?.text()).toBe('snare');
    }
  }
});

it.each(['saveNowRef', 'saveCloudNowRef'] as const)('keeps edits dirty after four unstable fallback writes in %s', async method => {
  const { ops, history, assetStore, liveSessionRef, onSaveStatus } = scratchSave();
  const write = assetStore.saveEmbeddedSample.bind(assetStore);
  const writes = vi.spyOn(assetStore, 'saveEmbeddedSample').mockImplementation(async (...args) => {
    history.markUnsaved();
    await write(...args);
  });
  expect.soft(await ops[method].current()).toBe(false);
  expect.soft(history.dirty).toBe(true);
  expect.soft(writes).toHaveBeenCalledTimes(4);
  expect(liveSessionRef.current.waitForPendingHostSamples).toHaveBeenCalledTimes(5);
  if (method === 'saveCloudNowRef') {
    expect(onSaveStatus).toHaveBeenLastCalledWith({ cloud: expect.objectContaining({ revision: history.revision - 1 }) });
  }
});

it('keeps viewer edits made during asset persistence dirty', async () => {
  const { ops, history, assetStore, liveViewerMapRef } = scratchSave();
  liveViewerMapRef.current = true;
  const write = assetStore.saveEmbeddedSample.bind(assetStore);
  vi.spyOn(assetStore, 'saveEmbeddedSample').mockImplementationOnce(async (...args) => {
    history.markUnsaved();
    await write(...args);
  });
  expect.soft(await ops.saveNowRef.current()).toBe(false);
  expect(history.dirty).toBe(true);
});

it.each(['saveNowRef', 'saveCloudNowRef'] as const)('uses the revision captured after collaborator delivery in %s', async method => {
  for (const laterEdit of [false, true]) {
    const { ops, history, liveSessionRef, projectStore, projectIdRef, assetStore, onRemoteEmbeddedSample, onSaveStatus } = scratchSave();
    liveSessionRef.current.isHost = liveSessionRef.current.isActive = true;
    history.markUnsaved();
    const deliveredRevision = history.revision + 1;
    liveSessionRef.current.waitForPendingHostSamples.mockImplementationOnce(async () => {
      await onRemoteEmbeddedSample('Kick.wav', new Blob(['delivered']));
    });
    const write = projectStore.saveSnapshotWithAssets.bind(projectStore);
    vi.spyOn(projectStore, 'saveSnapshotWithAssets').mockImplementationOnce(async (record, assets) => {
      expect(history.revision).toBe(deliveredRevision);
      if (laterEdit) history.markUnsaved();
      await write(record, assets);
    });
    const saved = await ops[method].current();
    expect(await (await assetStore.loadEmbeddedSample(projectIdRef.current!, 'Kick.wav'))?.text()).toBe('delivered');
    expect.soft(saved).toBe(!laterEdit);
    expect.soft(history.dirty).toBe(laterEdit);
    expect(history.revision).toBe(deliveredRevision + Number(laterEdit));
    if (method === 'saveCloudNowRef') {
      expect.soft(onSaveStatus).toHaveBeenLastCalledWith({ cloud: expect.objectContaining({ revision: deliveredRevision }) });
    }
  }
});

it.each([true, false])('waits for required collaborator bytes before saving (delivered=%s)', async delivered => {
  const { ops, history, assetStore, liveSessionRef, liveViewerAssets, projectStore, projectIdRef } = scratchSave();
  history.markUnsaved();
  const transfer = gate();
  const snapshot = vi.spyOn(projectStore, 'saveSnapshotWithAssets');
  const write = vi.spyOn(assetStore, 'saveEmbeddedSample');
  const wait = liveSessionRef.current.waitForPendingHostSamples;
  wait.mockImplementationOnce(async () => {
    await transfer.promise;
    if (!delivered) throw new Error('协作音效「Kick.wav」尚未同步完成，请稍后重试保存');
    liveViewerAssets.setEmbeddedSample('Kick.wav', new Blob(['new']));
  });
  const saving = ops.saveNowRef.current();
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  expect.soft(wait).toHaveBeenCalledWith({ requireComplete: true });
  expect.soft(write).not.toHaveBeenCalled();
  expect.soft(snapshot).not.toHaveBeenCalled();
  transfer.open();
  expect.soft(await saving).toBe(delivered);
  expect(history.dirty).toBe(!delivered);
  if (delivered) {
    expect(await (await assetStore.loadEmbeddedSample(projectIdRef.current!, 'Kick.wav'))?.text()).toBe('new');
  } else {
    expect(snapshot).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  }
});

it.each(['saveNowRef', 'saveCloudNowRef'] as const)('shares one scratch ID with cacheNow during %s', async method => {
  const { ops, assetStore, projectStore, liveViewerAssets, projectIdRef, blob } = scratchSave();
  const entered = gate(), release = gate();
  const write = assetStore.saveEmbeddedSample.bind(assetStore);
  const save = vi.spyOn(assetStore, 'saveEmbeddedSample').mockImplementationOnce(async (...args) => {
    entered.open();
    await release.promise;
    await write(...args);
  });
  const saving = ops[method].current();
  await entered.promise;
  const cached = await ops.cacheNowRef.current();
  release.open();
  expect.soft(await saving).toBe(true);
  const id = projectIdRef.current!;
  expect.soft(id).toBe(save.mock.calls[0][0]);
  expect(cached?.id).toBe(id);
  expect((await projectStore.loadSnapshot(id))?.id).toBe(id);
  expect(await (await assetStore.loadEmbeddedSample(id, 'Kick.wav'))?.text()).toBe(await blob.text());
  expect(liveViewerAssets.getEmbeddedSample('Kick.wav')).toBeNull();
});

it.each(['saveNowRef', 'saveCloudNowRef'] as const)('retains scratch samples after a failed snapshot in %s', async method => {
  const { ops, projectStore, liveViewerAssets, blob } = scratchSave();
  vi.spyOn(projectStore, 'saveSnapshotWithAssets').mockRejectedValueOnce(new Error('disk'));
  expect(await ops[method].current()).toBe(false);
  expect(liveViewerAssets.getEmbeddedSample('Kick.wav')).toBe(blob);
});

it('prefers the moved composite layer spelling over stale host bytes', async () => {
  const { collect, beatmap, assetStore } = setup();
  await assetStore.saveEmbeddedSample('one', 'Kick.wav', new Blob(['old']));
  await assetStore.saveEmbeddedSample('one', 'kick.wav', new Blob(['current']));
  beatmap.data.sampleFiles['soft-hitclap2'] = { kind: 'composite', layers: [
    { kind: 'embedded', filename: 'kick.wav' }, { kind: 'default', bank: 'soft', name: 'hitclap' },
  ] };
  const samples = (await collect())?.assets.embeddedSamples;
  expect(await samples?.[0].blob.text()).toBe('current');
});

it('does not open a room when creating its cloud copy fails', async () => {
  const { scope, broadcast, startHosting } = broadcastHarness();
  scope.promoteLiveRef.current.mockResolvedValueOnce({ ok: false, reason: 'quota' });
  await broadcast();
  expect(startHosting).not.toHaveBeenCalled();
  expect(scope.toast.error).toHaveBeenCalledWith(expect.stringContaining('quota'));
});

it('invalidates a viewer save on a remote edit', () => {
  const { scope, onRemoteOp } = broadcastHarness();
  scope.liveViewerMapRef.current = true;
  const revision = scope.history.revision;
  onRemoteOp({ kind: 'set-sample-file', key: 'kick', source: { kind: 'embedded', filename: 'new.wav' } });
  expect(scope.history.revision).toBeGreaterThan(revision);
});

it.each(['manual', 'closed'])('adopts viewer media and resumes auto-cache after %s exit', async mode => {
  const { source, liveSyncSource, scope, assetStore } = setup();
  scope.liveViewerMapRef.current = true;
  scope.liveViewerAssets.setAudio('song.mp3', new ArrayBuffer(8));
  scope.liveViewerAssets.setBackground('image.jpg', new Blob(['bg']));
  scope.liveViewerAssets.setEmbeddedSample('kick.wav', new Blob(['sample']));
  const trigger = vi.fn();
  const env = { ...scope, setLiveRoomCode: vi.fn(), releaseLiveProject: vi.fn(), pendingJoinDiscardRef: { current: null },
    ensureProjectId: () => 'one', setIsLiveViewerMap: vi.fn(), liveDiffSwitchSeqRef: { current: 0 },
    setLiveDiffLoadingId: vi.fn(), setDifficultySet: vi.fn(), autosaveRef: { current: { trigger } } };
  const start = liveSyncSource.indexOf('const finalizeLiveExit =');
  const handler = liveSyncSource.slice(start, liveSyncSource.indexOf('const applyLiveDifficultyResult =', start));
  const { outputText } = ts.transpileModule(handler, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  expect(mode === 'closed' ? liveSyncSource.includes('onRoomClosed: finalizeLiveExit') : source.includes('onAfterStop={finalizeLiveExit}')).toBe(true);
  await new Function(...Object.keys(env), outputText + 'return finalizeLiveExit();')(...Object.values(env));
  expect(scope.liveViewerMapRef.current).toBe(false);
  expect(trigger).toHaveBeenCalled();
  expect(scope.history.dirty).toBe(true);
  expect((await assetStore.loadAudio('one'))?.filename).toBe('song.mp3');
  expect((await assetStore.loadBackground('one'))?.filename).toBe('image.jpg');
  expect(await (await assetStore.loadEmbeddedSample('one', 'kick.wav'))?.text()).toBe('sample');
});

it.each(['direct', 'route'])('asks before replacing dirty local edits on %s join', async sourceKind => {
  const { liveSyncSource, scope, beatmap } = setup();
  beatmap.replaceData({ ...beatmap.data, timingPoints: [{} as never] });
  scope.history.markUnsaved();
  const setLeavePrompt = vi.fn(), joinRoom = vi.fn().mockResolvedValue(true);
  const env = { ...scope, liveSession: { joinRoom }, setLeavePrompt, joiningRef: { current: null }, pendingJoinDiscardRef: { current: null },
    setLiveRoomCode: vi.fn(), getStoreLiveRoomCode: () => 'abc' };
  const start = liveSyncSource.indexOf('const requestLiveJoin =');
  const { outputText } = ts.transpileModule(liveSyncSource.slice(start, liveSyncSource.indexOf('  useEffect(', start)), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  });
  const request = new Function(...Object.keys(env), outputText + 'return requestLiveJoin;')(...Object.values(env));
  request('abc', sourceKind === 'route');
  expect(joinRoom).not.toHaveBeenCalled();
  expect(setLeavePrompt.mock.calls[0][0].action).toBe('join-live');
  setLeavePrompt.mock.calls[0][0].proceed();
  expect(joinRoom).toHaveBeenCalledExactlyOnceWith('abc');
});
