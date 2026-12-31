import { beatmapFolderName, buildBeatmapFiles, packStoredZip } from '@/editor/export/oszExport';
import { buildSampleMap } from '@/editor/persistence/sampleMap';
import { collectReferencedEntryKeys } from '@/editor/hitsound/libraryBinding';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as midiExport from '@/editor/midi/midiExport';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { LiveViewerAssetStore } from '@/editor/live/liveViewerAssets';
import { samplePathKey } from '@/editor/import/fileNames';
import { LiveSession } from '@/editor/live/liveSession';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { AutosaveScheduler, createMemoryBackend, EditorProjectStore, ProjectAssetStore } from '@/editor/persistence/localStore';
import { startupLocalCache, watchHistoryCache } from '@/editor/persistence/localCache';
import { AddTimingPointCommand, RemoveTimingPointCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { applyRemoteOpToBeatmap } from '@/editor/live/beatmapSync';
import { HSB_MAGIC, HSB_HEADER_BYTES, packHsbProject, unpackHsbProject } from '@/editor/persistence/hsbProjectArchive';
import { createProjectFile, parseProjectFile, type EditorProjectFile } from '@/editor/persistence/projectFile';
import { useImportExport, type ImportExportDeps } from '@/editor/useImportExport';
import { loadLocalSiblings } from '@/editor/useProjectOps';

vi.mock('sonner', () => ({ toast: { loading: vi.fn(), dismiss: vi.fn(), success: vi.fn(), error: vi.fn() } }));
const save = vi.hoisted(() => vi.fn<(blob: Blob) => Promise<void>>());
vi.mock('@/lib/saveFile', () => ({ pickSaveFileTarget: async () => ({ filename: 'map.hsb', write: save }) }));
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: vi.fn() }));

function renderExportHook(deps: ImportExportDeps) {
  const capture = vi.fn<(hook: ReturnType<typeof useImportExport>) => void>();
  function Harness() { capture(useImportExport(deps)); return null; }
  renderToString(createElement(Harness));
  return capture.mock.calls[0][0];
}

it.each([true, false])('round trips current-only .hsb without phantom siblings (viewer=%s)', async viewer => {
  save.mockClear();
  const current = { id: 'd2', filename: 'current.osu', version: 'Current', mode: 0, objectCount: 0 };
  const set = { currentId: 'd2', entries: [{ ...current, id: 'd1', filename: 'other.osu' }, current] };
  const data = createEmptyBeatmapData();
  data.metadata.version = current.version;
  const deps = {
    beatmap: { data }, difficultySetRef: { current: set }, projectIdRef: { current: viewer ? 'local' : null },
    sampleMapRef: { current: {} }, extraFilesRef: { current: [] }, assetStore: new ProjectAssetStore(createMemoryBackend()),
    isLiveViewerMap: () => viewer, setNotice: vi.fn(),
  } as unknown as ImportExportDeps;
  const hook = renderExportHook(deps);
  await hook.doExportHsb();
  expect(save).toHaveBeenCalledOnce();
  const bytes = new Uint8Array(await save.mock.calls[0][0].arrayBuffer());
  const result = await unpackHsbProject<EditorProjectFile>(bytes);
  expect(result.project.difficultySet).toEqual({ currentId: 'd2', entries: [current] });
  expect(result.difficulties).toEqual([]);
  expect(set.entries).toHaveLength(2);
});

it('packs the exact referenced spelling and bytes when stored .hsb samples differ only in case', async () => {
  const { assetStore, data, deps, liveViewerAssets } = liveExport();
  liveViewerAssets.deleteEmbeddedSample('kick.wav');
  await assetStore.saveEmbeddedSample('host', 'kick.wav', new Blob(['old']));
  await assetStore.saveEmbeddedSample('host', 'Kick.wav', new Blob([sample]));
  data.sampleFiles.kick = { kind: 'embedded', filename: 'Kick.wav' };
  await renderExportHook(deps).doExportHsb();
  expect(save).toHaveBeenCalledOnce();
  const archive = await unpackHsbProject(new Uint8Array(await save.mock.calls[0][0].arrayBuffer()));
  expect(archive.embeddedSamples).toMatchObject([{ filename: 'Kick.wav', bytes: sample }]);
});

it('packs the stored spelling once for a differently cased .hsb sample reference', async () => {
  save.mockClear();
  const data = createEmptyBeatmapData();
  const assetStore = new ProjectAssetStore(createMemoryBackend());
  await assetStore.saveEmbeddedSample('p', 'Normal-HitClap.WAV', new Blob([sample]));
  data.sampleFiles.clap = { kind: 'embedded', filename: 'normal-hitclap.wav' };
  const setNotice = vi.fn();
  const hook = renderExportHook({
    beatmap: { data }, difficultySetRef: { current: null }, projectIdRef: { current: 'p' },
    sampleMapRef: { current: {} }, extraFilesRef: { current: [] }, assetStore, setNotice,
  } as unknown as ImportExportDeps);
  await hook.doExportHsb();
  expect.soft(setNotice).not.toHaveBeenCalledWith(expect.stringMatching(/缺少内嵌音效/));
  expect(save).toHaveBeenCalledOnce();
  const archive = await unpackHsbProject(new Uint8Array(await save.mock.calls[0][0].arrayBuffer()));
  expect(archive.embeddedSamples).toMatchObject([{ filename: 'Normal-HitClap.WAV', bytes: sample }]);
});

it.each(['loadAudio', 'loadBackground', 'loadBackgroundFile', 'listBackgroundFiles',
  'listEmbeddedSamples', 'loadEmbeddedSample', 'missing audio', 'missing background', 'missing sample'] as const)(
  'aborts .hsb on %s without writing a partial archive', async failure => {
    save.mockClear();
    const data = createEmptyBeatmapData();
    const assetStore = new ProjectAssetStore(createMemoryBackend());
    if (failure === 'missing audio') data.general.audioFilename = 'song.mp3';
    if (failure === 'missing background' || failure === 'loadBackgroundFile') data.events.background = 'image.jpg';
    if (failure === 'missing sample' || failure === 'loadEmbeddedSample') {
      data.sampleFiles.kick = { kind: 'embedded', filename: 'kick.wav' };
    }
    if (failure !== 'missing sample' && failure !== 'missing audio' && failure !== 'missing background') {
      vi.spyOn(assetStore, failure).mockRejectedValue(new Error('disk'));
    }
    const setNotice = vi.fn();
    const deps = {
      beatmap: { data }, difficultySetRef: { current: null }, projectIdRef: { current: 'p' },
      sampleMapRef: { current: {} }, extraFilesRef: { current: [] }, assetStore, setNotice,
    } as unknown as ImportExportDeps;
    const hook = renderExportHook(deps);
    await hook.doExportHsb();
    expect(save).not.toHaveBeenCalled();
    expect(setNotice).toHaveBeenCalledWith(expect.stringMatching(/导出失败.*(音频|背景|音效|样本)/));
  },
);

// Exercise the actual EditorView callbacks without mounting the audio and WebGL editor.
const view = ts.createSourceFile('EditorView.tsx',
  readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest);
const beatmapFileOpsView = ts.createSourceFile('useBeatmapFileOps.ts',
  readFileSync(new URL('../../../packages/shared/src/editor/useBeatmapFileOps.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest);
const embeddedSampleOpsView = ts.createSourceFile('useEmbeddedSampleOps.ts',
  readFileSync(new URL('../../../packages/shared/src/editor/useEmbeddedSampleOps.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest);
const liveSessionSyncView = ts.createSourceFile('useLiveSessionSync.ts',
  readFileSync(new URL('../../../packages/shared/src/editor/useLiveSessionSync.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest);
const callbackSources = [view, beatmapFileOpsView, embeddedSampleOpsView, liveSessionSyncView];

function callback(name: string, scope: Record<string, unknown>) {
  for (const currentSource of callbackSources) {
    const find = (node: ts.Node): ts.Expression | undefined => {
      if (ts.isVariableDeclaration(node) && node.name.getText(currentSource) === name && node.initializer &&
          ts.isCallExpression(node.initializer) && node.initializer.expression.getText(currentSource) === 'useCallback') {
        return node.initializer.arguments[0];
      }
      if ((name.startsWith('handle') || name === 'syncChangedBackground' || name === 'waitForViewerAssets' || name === 'doSwitchLiveDifficulty') && ts.isVariableDeclaration(node) && node.name.getText(currentSource) === name) return node.initializer;
      if (name === 'preview' && ts.isVariableDeclaration(node) && node.name.getText(currentSource) === 'previewEmbeddedEdit') return node.initializer;
      if (ts.isPropertyAssignment(node) && node.name.getText(currentSource) === name &&
          ts.isArrowFunction(node.initializer) &&
          (!name.startsWith('on') || (ts.isBlock(node.initializer.body) && node.initializer.body.statements.length > 0))) return node.initializer;
      return ts.forEachChild(node, find);
    };
    const expression = find(currentSource);
    if (!expression) continue;
    const { outputText } = ts.transpileModule('const fn = ' + expression.getText(currentSource), {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    });
    return new Function(...Object.keys(scope), outputText + 'return fn;')(...Object.values(scope));
  }
  throw new Error(name);
}

it.each([true, false])('reconciles without importing room sample group settings (local=%s)', local => {
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  if (local) {
    beatmap.data.sampleGroupNames = { 2: 'local' };
    beatmap.data.pinnedSampleIndices = [2];
  }
  const incoming = createEmptyBeatmapData();
  incoming.sampleGroupNames = { 3: 'room' };
  incoming.pinnedSampleIndices = [3];
  incoming.editor.bookmarks = [42];
  callback('onReconciledBeatmap', {
    beatmap, applyingRemoteLiveRef: {}, prevSampleFilesRef: {}, syncChangedBackground: vi.fn(),
    selection: { clear: vi.fn() }, history: { discardReplacedModelCommands: vi.fn() },
  })(incoming);
  expect(beatmap.data.editor.bookmarks).toEqual([42]);
  expect(beatmap.data.sampleGroupNames).toEqual(local ? { 2: 'local' } : undefined);
  expect(beatmap.data.pinnedSampleIndices).toEqual(local ? [2] : undefined);
});

const sample = new Uint8Array([1, 2, 3]);
it.each(['onRemoteOp', 'onRemoteEmbeddedSample'])('%s schedules a cache save only for a local host', async name => {
  for (const viewer of [true, false]) {
    const beatmap = new EditorBeatmap(createEmptyBeatmapData());
    const history = new EditorHistory(beatmap);
    const saveCache = vi.fn();
    const scheduler = new AutosaveScheduler(() => { if (history.dirty && !viewer) saveCache(); });
    const unsubscribe = watchHistoryCache(history, scheduler);
    const setDirty = vi.fn();
    const run = callback(name, {
      beatmap, history, setDirty, applyRemoteOpToBeatmap, applyingRemoteLiveRef: {}, prevSampleFilesRef: {},
      syncChangedBackground: vi.fn(), liveViewerMapRef: { current: viewer }, projectIdRef: { current: 'host' },
      liveSessionRef: { current: { isActive: true, isHost: !viewer } }, localProjectInstanceRef: { current: 0 },
      liveViewerAssets: new LiveViewerAssetStore(), addEmbeddedSample: vi.fn(),
      samplePathKey, embeddedNamesRef: { current: [] }, optimisticEmbeddedEditsRef: { current: new Map() },
      assetStore: new ProjectAssetStore(createMemoryBackend()),
    });
    try {
      for (const i of [1, 2]) {
        if (name === 'onRemoteOp') {
          run({ kind: 'patch-bookmarks', add: [i] });
          expect(beatmap.data.editor.bookmarks).toEqual(i === 1 ? [1] : [1, 2]);
        } else await run('kick.wav', new Blob([sample]));
      }
      const edited = !viewer || name === 'onRemoteOp';
      expect(history.dirty).toBe(edited);
      expect(history.revision).toBe(edited ? 2 : 0);
      if (edited) expect(setDirty).toHaveBeenCalledWith(true);
      else expect(setDirty).not.toHaveBeenCalled();
      expect(scheduler.pending).toBe(edited);
      scheduler.flush();
      expect(saveCache).toHaveBeenCalledTimes(viewer ? 0 : 1);
    } finally {
      unsubscribe();
      scheduler.cancel();
    }
  }
});

function hostAssets(pid: string | null) {
  const assetStore = new ProjectAssetStore(createMemoryBackend());
  const liveViewerAssets = new LiveViewerAssetStore();
  const data = createEmptyBeatmapData();
  data.sampleFiles.kick = { kind: 'embedded', filename: 'kick.wav' };
  const scope = { assetStore, liveViewerAssets, liveSessionRef: { current: { isActive: true, isHost: true,
    waitForPendingHostSamples: vi.fn(), hasIncompleteHostSamples: () => false } },
    viewerFallbackRef: { current: false }, liveViewerMapRef: { current: false }, localProjectInstanceRef: { current: 0 },
    projectIdRef: { current: pid }, addEmbeddedSample: vi.fn(),
    samplePathKey, embeddedNamesRef: { current: ['kick.wav'] }, optimisticEmbeddedEditsRef: { current: new Map() },
    history: new EditorHistory(new EditorBeatmap(data)), setDirty: vi.fn() };
  const persisted = callback('onRemoteEmbeddedSample', scope)('kick.wav', new Blob([sample]));
  return { scope, data, persisted };
}

it('saves downloaded samples for an existing host and on first scratch save', async () => {
  const { scope } = hostAssets('host');
  expect(await scope.assetStore.loadEmbeddedSample('host', 'kick.wav')).toBeTruthy();
  const scratch = hostAssets(null).scope;
  const persist = callback('persistFallbackAssets', scratch);
  await persist('first');
  expect(await scratch.assetStore.loadEmbeddedSample('first', 'kick.wav')).toBeTruthy();
  scratch.liveViewerAssets.deleteEmbeddedSample('KICK.wav');
  await persist('second');
  expect(await scratch.assetStore.loadEmbeddedSample('second', 'kick.wav')).toBeNull();
});

it('evicts committed host bytes only if the fallback is still current', async () => {
  const { scope, persisted } = hostAssets('host');
  await persisted;
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBeNull();
  const newer = new Blob(['newer']);
  const pending = callback('onRemoteEmbeddedSample', scope)('kick.wav', new Blob(['old']));
  scope.liveViewerAssets.setEmbeddedSample('KICK.wav', newer);
  await pending;
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBe(newer);
});

it('retains the whole sample batch on failure and saves it under a new project on retry', async () => {
  const assetStore = new ProjectAssetStore(createMemoryBackend());
  const viewer = new LiveViewerAssetStore();
  const kick = new Blob(['kick']), snare = new Blob(['snare']);
  viewer.setEmbeddedSample('kick.wav', kick);
  viewer.setEmbeddedSample('snare.wav', snare);
  const saveSample = assetStore.saveEmbeddedSample.bind(assetStore);
  vi.spyOn(assetStore, 'saveEmbeddedSample').mockImplementationOnce(saveSample).mockRejectedValueOnce(new Error('disk'));
  const persist = (pid: string) => viewer.persistEmbeddedSamplesToAssetStore(assetStore, pid);
  await expect(persist('first')).rejects.toThrow('disk');
  expect(await (await assetStore.loadEmbeddedSample('first', 'kick.wav'))?.text()).toBe('kick');
  expect.soft(viewer.getEmbeddedSample('kick.wav')).toBe(kick);
  expect(viewer.getEmbeddedSample('snare.wav')).toBe(snare);
  const commit = await persist('retry');
  commit();
  expect(await (await assetStore.loadEmbeddedSample('retry', 'kick.wav'))?.text()).toBe('kick');
  expect(await (await assetStore.loadEmbeddedSample('retry', 'snare.wav'))?.text()).toBe('snare');
  expect(viewer.getEmbeddedSample('kick.wav')).toBeNull();
  expect(viewer.getEmbeddedSample('snare.wav')).toBeNull();
});

it('keeps fallback samples on a failed save and preserves concurrent edits on retry', async () => {
  const { scope } = hostAssets(null);
  const persist = callback('persistFallbackAssets', scope);
  const newer = new Blob(['newer']);
  scope.liveViewerAssets.setEmbeddedSample('other.wav', new Blob(['other']));
  vi.spyOn(scope.assetStore, 'saveEmbeddedSample').mockRejectedValueOnce(new Error('disk'));
  await expect(persist('host')).rejects.toThrow('disk');
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBeTruthy();
  expect(scope.liveViewerAssets.getEmbeddedSample('other.wav')).toBeTruthy();
  // Change the fallback after the save has captured its writes.
  const write = scope.assetStore.saveEmbeddedSample.bind(scope.assetStore);
  vi.spyOn(scope.assetStore, 'saveEmbeddedSample').mockImplementationOnce((...args) => {
    scope.liveViewerAssets.setEmbeddedSample('kick.wav', newer);
    return write(...args);
  });
  const pending = persist('host');
  const { commit } = await pending;
  expect(scope.liveViewerAssets.getEmbeddedSample('other.wav')).toBeTruthy();
  commit();
  expect(scope.liveViewerAssets.getEmbeddedSample('other.wav')).toBeNull();
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBe(newer);
  const { commit: commitRetry } = await persist('host');
  commitRetry();
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBeNull();
});

it('invalidates downloads and replaces or drops stale host bytes on file changes', async () => {
  const { scope, data } = hostAssets(null);
  scope.projectIdRef.current = 'host';
  const liveSession = { isActive: true, canEdit: true, uploadSingleEmbeddedSample: vi.fn(), invalidateEmbeddedSample: vi.fn() };
  const file = new File(['new'], 'kick.wav');
  const env = { ...scope, liveSession, liveReadOnlyRef: {}, editorAliveRef: { current: true },
    beatmap: new EditorBeatmap(data), trackName: '', ensureProjectId: () => 'host', MAX_BATCH_ADD_FILES: 5,
    MAX_SINGLE_ASSET_BYTES: 500, sanitizeUploadedBeatmapFilename: () => ({ ok: true, kind: 'sample', filename: file.name }),
    helpers: { maxBatchAddFiles: 5, maxSingleAssetBytes: 500, sanitizeUploadedBeatmapFilename: () => ({ ok: true, kind: 'sample', filename: file.name }) },
    mirrorOriginRef: {}, sampleFileKeyOf: () => 'kick', samplePathKey: (name: string) => name,
    history: { markUnsaved: vi.fn() }, setDirty: vi.fn(), cacheNowRef: { current: vi.fn() },
    bumpBeatmapFiles: vi.fn(), syncLiveHostIfNeeded: vi.fn(), embeddedUrlsRef: { current: new Map() },
    embeddedNamesRef: { current: [file.name] }, setEmbeddedNames: vi.fn() };
  const persist = callback('persistFallbackAssets', scope);
  const adding = callback('handleAddBeatmapFiles', env)([file]);
  await persist('host');
  expect(await adding).toMatchObject({ added: 1 });
  expect(await (await scope.assetStore.loadEmbeddedSample('host', file.name))?.text()).toBe('new');
  expect(liveSession.invalidateEmbeddedSample).toHaveBeenCalledWith(file.name);
  expect(scope.liveViewerAssets.getEmbeddedSample(file.name)).toBe(file);
  liveSession.invalidateEmbeddedSample.mockClear();
  const deleting = callback('handleDeleteBeatmapFile', env)({ kind: 'sample', filename: file.name, sampleKey: 'kick' });
  await persist('host');
  await deleting;
  expect(await scope.assetStore.loadEmbeddedSample('host', file.name)).toBeNull();
  expect(liveSession.invalidateEmbeddedSample).toHaveBeenCalledWith(file.name);
  expect(scope.liveViewerAssets.getEmbeddedSample(file.name)).toBeNull();
});

it.each(['onRemoteMapSnapshot', 'onReadOnlyChange'])('ends all editor gestures before %s changes the model', name => {
  const order: string[] = [];
  const ref = (what: string) => ({ current: () => order.push(what) });
  const clearIncompleteHostSamples = vi.fn();
  const fn = callback(name, {
    liveSessionRef: { current: { clearIncompleteHostSamples } },
    endVolumeDragsRef: ref('volume'), cancelPlayfieldGestureRef: ref('field'), cancelTimelineGestureRef: ref('timeline'),
    liveReadOnlyRef: {}, setLiveReadOnly: vi.fn(), history: { setReadOnly: vi.fn() }, placement: { cancel: vi.fn() },
    resetForLiveProject: vi.fn(), pendingJoinDiscardRef: { current: null }, viewerFallbackRef: { current: false },
    localProjectInstanceRef: { current: 0 }, remoteAudioSeqRef: {}, liveDiffSwitchSeqRef: {}, liveViewerMapRef: {}, setIsLiveViewerMap: vi.fn(),
    setLiveDiffLoadingId: vi.fn(), clock: {}, applyingRemoteLiveRef: {}, derived: { setFormatVersion: vi.fn() },
    beatmap: { replaceData() { order.push('replace'); throw new Error('stop at replace'); } },
  });
  if (name === 'onRemoteMapSnapshot') expect(() => fn({})).toThrow('stop at replace');
  else { fn(false); expect(order).toEqual([]); fn(true); }
  expect(clearIncompleteHostSamples).toHaveBeenCalledTimes(name === 'onRemoteMapSnapshot' ? 1 : 0);
  expect(order.slice(0, 3).sort()).toEqual(['field', 'timeline', 'volume']);
});

it('updates the live fallback on sample edits and drops it on deletion or offline replacement', () => {
  const { scope } = hostAssets('host');
  const liveSession = { isActive: true, invalidateEmbeddedSample: vi.fn() };
  const preview = callback('preview', {
    ...scope, liveSession, live: false, editorAliveRef: { current: true }, pid: 'host', wasMirrored: false,
    filename: 'kick.wav', key: 'kick.wav', bumpBeatmapFiles: vi.fn(), setEmbeddedNames: vi.fn(),
    embeddedUrlsRef: { current: new Map() }, embeddedNamesRef: { current: [] },
  });
  const replacement = new Blob(['replaced']);
  preview(replacement, true);
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBe(replacement);
  const previous = new Blob(['previous']);
  preview(previous, false);
  // This history step was created offline and has no staged live binding.
  expect(liveSession.invalidateEmbeddedSample).toHaveBeenCalledWith('kick.wav');
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBe(previous);
  preview(replacement, true);
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBe(replacement);
  preview(null, false);
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBeNull();
  preview(replacement, true);
  liveSession.isActive = false;
  liveSession.invalidateEmbeddedSample.mockClear();
  preview(new Blob(['offline']), true);
  expect(liveSession.invalidateEmbeddedSample).toHaveBeenCalledWith('kick.wav');
  expect(scope.liveViewerAssets.getEmbeddedSample('kick.wav')).toBeNull();
});

it.each(['hsb', 'osz'])('includes unsaved collaborator sample bytes in a host .%s', async format => {
  save.mockClear();
  const { scope, data } = hostAssets(null);
  const deps = {
    ...scope, beatmap: { data }, difficultySetRef: { current: null },
    sampleMapRef: { current: {} }, extraFilesRef: { current: [] }, setExportReport: vi.fn(),
    isLiveViewerMap: () => false, getLiveViewerAssets: callback('getLiveViewerAssets', scope), setNotice: vi.fn(),
  } as unknown as ImportExportDeps;
  const hook = renderExportHook(deps);
  if (format === 'hsb') await hook.doExportHsb();
  else await hook.doExportOsz();
  expect(save).toHaveBeenCalledOnce();
  const bytes = new Uint8Array(await save.mock.calls[0][0].arrayBuffer());
  const embedded = format === 'hsb'
    ? (await unpackHsbProject(bytes)).embeddedSamples.find(file => file.filename === 'kick.wav')?.bytes
    : unzipSync(bytes)['kick.wav'];
  expect(embedded).toEqual(sample);
});

it('writes collaborator sample bytes in a host local folder save even before persistence', async () => {
  const { scope, data } = hostAssets(null);
  await scope.assetStore.saveAudio('host', 'song.mp3', new Blob(['audio']));
  const saveLocalBeatmapFolder = vi.fn<(bytes: Uint8Array) => Promise<{ writtenFiles: number }>>()
    .mockResolvedValue({ writtenFiles: 3 });
  const saveFolder = callback('saveLocalFolder', {
    ...scope, buildSampleMap, collectReferencedEntryKeys, beatmapFolderName, buildBeatmapFiles,
    packStoredZip, saveLocalBeatmapFolder, flushMidiTrackRef: { current: async () => {} },
    resolveStoredBackground: async () => null, midiTrackRef: { current: null },
    bakeMultiDifficultyMidi: async () => ({ difficulties: new Map(), files: new Map(), addedSampleFiles: {} }),
  });
  const input = { record: { id: 'host', beatmap: data, sampleMap: {} }, target: 'client', assets: scope.assetStore };
  const changed = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  await expect(saveFolder({ ...input, isCurrent: changed })).rejects.toThrow('谱面已切换');
  expect(saveLocalBeatmapFolder).not.toHaveBeenCalled();
  const result = await saveFolder({ ...input, isCurrent: () => true });
  expect(result.skippedCount).toBe(0);
  expect(unzipSync(saveLocalBeatmapFolder.mock.calls[0][0])['kick.wav']).toEqual(sample);
});

function liveExport() {
  save.mockClear();
  const { scope, data } = hostAssets(null);
  scope.projectIdRef.current = 'host';
  const setNotice = vi.fn();
  const deps = {
    ...scope, beatmap: { data }, difficultySetRef: { current: null },
    sampleMapRef: { current: {} }, extraFilesRef: { current: [] }, setExportReport: vi.fn(),
    isLiveViewerMap: () => false, getLiveViewerAssets: callback('getLiveViewerAssets', scope), setNotice,
  } as unknown as ImportExportDeps;
  return { ...scope, data, deps, setNotice };
}

it('requires complete host downloads in the editor export hook', async () => {
  const waitForPendingHostSamples = vi.fn().mockResolvedValue(undefined);
  await callback('waitForLiveAssets', { liveViewerMapRef: { current: false }, liveSession: { waitForPendingHostSamples } })();
  expect(waitForPendingHostSamples).toHaveBeenCalledWith({ requireComplete: true });
});

it.each(['doExportOsz', 'doExportHsb'] as const)('%s waits before freezing the beatmap and sample bytes', async method => {
  const { data, deps, liveViewerAssets, assetStore } = liveExport();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  deps.waitForLiveAssets = vi.fn(() => pending);
  deps.flushMidiTrack = vi.fn(async () => true);
  deps.getLiveViewerAssets = vi.fn(() => liveViewerAssets.snapshot());
  const read = vi.spyOn(assetStore, 'loadEmbeddedSample');
  const exporting = renderExportHook(deps)[method]();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect.soft(deps.waitForLiveAssets).toHaveBeenCalledOnce();
  expect.soft(deps.flushMidiTrack).not.toHaveBeenCalled();
  expect.soft(deps.getLiveViewerAssets).not.toHaveBeenCalled();
  expect.soft(read).not.toHaveBeenCalled();
  expect.soft(save).not.toHaveBeenCalled();
  data.sampleFiles.kick = { kind: 'embedded', filename: 'new.wav' };
  liveViewerAssets.deleteEmbeddedSample('kick.wav');
  liveViewerAssets.setEmbeddedSample('new.wav', new Blob([sample]));
  release();
  await exporting;
  expect(save).toHaveBeenCalledOnce();
  const bytes = new Uint8Array(await save.mock.calls[0][0].arrayBuffer());
  if (method === 'doExportOsz') expect(unzipSync(bytes)['new.wav']).toEqual(sample);
  else {
    const archive = await unpackHsbProject<EditorProjectFile>(bytes);
    expect(archive.project.beatmap.sampleFiles.kick).toEqual(data.sampleFiles.kick);
    expect(archive.embeddedSamples).toMatchObject([{ filename: 'new.wav', bytes: sample }]);
  }
});

it.each(['doExportOsz', 'doExportHsb'] as const)('%s aborts incomplete host exports and permits retry', async method => {
  const { deps, setNotice } = liveExport();
  deps.waitForLiveAssets = vi.fn(async () => {}).mockRejectedValueOnce(new Error('missing kick.wav'));
  deps.flushMidiTrack = vi.fn(async () => true);
  const run = renderExportHook(deps)[method];
  await run();
  expect(save).not.toHaveBeenCalled();
  expect(deps.flushMidiTrack).not.toHaveBeenCalled();
  expect(setNotice).toHaveBeenCalledWith(expect.stringContaining('missing kick.wav'));
  await run();
  expect(save).toHaveBeenCalledOnce();
});

it.each([false, true])('resolves OSZ kick.wav against Kick.WAV after a host write (failed=%s)', async failed => {
  const env = liveExport();
  const { deps, assetStore, liveViewerAssets, embeddedNamesRef } = env;
  liveViewerAssets.deleteEmbeddedSample('kick.wav');
  embeddedNamesRef.current = ['Kick.WAV'];
  await assetStore.saveEmbeddedSample('host', 'Kick.WAV', new Blob(['stale']));
  if (failed) vi.spyOn(assetStore, 'saveEmbeddedSample').mockRejectedValueOnce(new Error('disk'));
  await callback('onRemoteEmbeddedSample', env)('kick.wav', new Blob([sample]));
  const read = vi.spyOn(assetStore, 'loadEmbeddedSample');
  await renderExportHook(deps).doExportOsz();
  expect(save).toHaveBeenCalledOnce();
  expect(unzipSync(new Uint8Array(await save.mock.calls[0][0].arrayBuffer()))['kick.wav']).toEqual(sample);
  if (failed) expect(read).not.toHaveBeenCalled();
  else expect(read).toHaveBeenCalledWith('host', 'Kick.WAV');
});

it('keeps exact live casing ahead of a case-folded OSZ disk lookup', async () => {
  const { deps, assetStore } = liveExport();
  await assetStore.saveEmbeddedSample('host', 'Kick.WAV', new Blob(['stale']));
  const fresh = new Blob([sample]);
  deps.getLiveViewerAssets = () => ({
    audio: null, background: null, getEmbeddedSample: () => null,
    getExactEmbeddedSample: name => name === 'kick.wav' ? fresh : null,
  });
  const list = vi.spyOn(assetStore, 'listEmbeddedSamples');
  const read = vi.spyOn(assetStore, 'loadEmbeddedSample');
  await renderExportHook(deps).doExportOsz();
  expect(list).toHaveBeenCalledWith('host');
  expect(read).not.toHaveBeenCalled();
  expect(unzipSync(new Uint8Array(await save.mock.calls[0][0].arrayBuffer()))['kick.wav']).toEqual(sample);
});

it.each(['doExportOsz', 'doExportHsb'] as const)('%s stops before MIDI flush on a project switch during the wait', async method => {
  const { deps, projectIdRef } = liveExport();
  deps.waitForLiveAssets = async () => { projectIdRef.current = 'other'; };
  deps.flushMidiTrack = vi.fn(async () => true);
  await renderExportHook(deps)[method]();
  expect(deps.flushMidiTrack).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it.each([true, false])('includes unreferenced cached samples only in host HSB exports (viewer=%s)', async viewer => {
  const { deps, data, liveViewerAssets } = liveExport();
  deps.isLiveViewerMap = () => viewer;
  const extra = new Uint8Array([4, 5]);
  data.sampleFiles.extra = { kind: 'embedded', filename: 'extra.wav' };
  liveViewerAssets.setEmbeddedSample('extra.wav', new Blob([extra]));
  delete data.sampleFiles.extra;

  await renderExportHook(deps).doExportHsb();
  expect(save).toHaveBeenCalledOnce();
  const archive = await unpackHsbProject(new Uint8Array(await save.mock.calls[0][0].arrayBuffer()));
  const kick = { filename: 'kick.wav', bytes: sample };
  expect(archive.embeddedSamples).toMatchObject(viewer ? [kick] : [kick, { filename: 'extra.wav', bytes: extra }]);
  expect(liveViewerAssets.getEmbeddedSample('extra.wav')).toBeTruthy();
});

it('archives a failed host write after switching difficulty, including unreferenced fallback files', async () => {
  const env = liveExport();
  const { deps, data, assetStore, liveViewerAssets, embeddedNamesRef } = env;
  embeddedNamesRef.current = ['Kick.WAV'];
  vi.spyOn(assetStore, 'saveEmbeddedSample').mockRejectedValueOnce(new Error('disk'));
  await callback('onRemoteEmbeddedSample', env)('kick.wav', new Blob([sample]));
  liveViewerAssets.setEmbeddedSample('extra.wav', new Blob([sample]));
  await assetStore.saveDifficulty('host', 'old', {
    kind: 'beatmap', beatmap: structuredClone(data), sampleMap: {}, formatVersion: 14,
  });
  data.sampleFiles = {};
  deps.difficultySetRef.current = { currentId: 'new', entries: ['new', 'old'].map(id =>
    ({ id, version: id, mode: 0, objectCount: 0, filename: id + '.osu' })) };
  await renderExportHook(deps).doExportHsb();
  expect(save).toHaveBeenCalledOnce();
  const archive = await unpackHsbProject(new Uint8Array(await save.mock.calls[0][0].arrayBuffer()));
  expect(archive.embeddedSamples).toMatchObject([
    { filename: 'Kick.WAV', bytes: sample }, { filename: 'extra.wav', bytes: sample },
  ]);
});

it('exports after deleting an active sample still referenced by a stale sibling', async () => {
  const { deps, data, assetStore, liveViewerAssets } = liveExport();
  await assetStore.saveEmbeddedSample('host', 'kick.wav', new Blob([sample]));
  await assetStore.saveDifficulty('host', 'old', {
    kind: 'beatmap', beatmap: structuredClone(data), sampleMap: {}, formatVersion: 14,
  });
  deps.difficultySetRef.current = { currentId: 'new', entries: ['new', 'old'].map(id =>
    ({ id, version: id, mode: 0, objectCount: 0, filename: id + '.osu' })) };
  delete data.sampleFiles.kick;
  liveViewerAssets.deleteEmbeddedSample('kick.wav');
  await assetStore.deleteEmbeddedSample('host', 'kick.wav');
  await renderExportHook(deps).doExportHsb();
  expect(save).toHaveBeenCalledOnce();
  const archive = await unpackHsbProject<EditorProjectFile>(new Uint8Array(await save.mock.calls[0][0].arrayBuffer()));
  expect(archive.project.beatmap.sampleFiles).toEqual({});
  expect(archive.difficulties).toMatchObject([{ id: 'old', stored: {
    beatmap: { sampleFiles: { kick: { filename: 'kick.wav' } } },
  } }]);
  expect(archive.embeddedSamples).toEqual([]);
});

it.each(['unreferenced', 'referenced', 'osz'])('hides rejected disk bytes while deletion is pending (%s)', async mode => {
  const { deps, data, assetStore, liveViewerAssets } = liveExport();
  if (mode === 'unreferenced') data.sampleFiles = {};
  await assetStore.saveEmbeddedSample('host', 'kick.wav', new Blob(['rejected']));
  liveViewerAssets.setEmbeddedSample('KICK.WAV', null);
  const snapshot = liveViewerAssets.snapshot();
  liveViewerAssets.clear();
  deps.getLiveViewerAssets = () => snapshot;
  const read = vi.spyOn(assetStore, 'loadEmbeddedSample');
  const hook = renderExportHook(deps);
  if (mode === 'osz') await hook.doExportOsz();
  else await hook.doExportHsb();
  expect(read).not.toHaveBeenCalled();
  if (mode === 'referenced') expect(save).not.toHaveBeenCalled();
  else {
    expect(save).toHaveBeenCalledOnce();
    const bytes = new Uint8Array(await save.mock.calls[0][0].arrayBuffer());
    if (mode === 'osz') expect(unzipSync(bytes)['kick.wav']).toBeUndefined();
    else expect((await unpackHsbProject(bytes)).embeddedSamples).toEqual([]);
  }
});

it.each(['hsb', 'osz', 'midi'])('prefers live sample bytes to older persisted bytes in %s', async format => {
  const { assetStore, deps } = liveExport();
  await assetStore.saveEmbeddedSample('host', 'kick.wav', new Blob(['stale']));
  const load = vi.spyOn(assetStore, 'loadEmbeddedSample');
  let baked: Uint8Array | null | undefined;
  const bake = vi.spyOn(midiExport, 'bakeMultiDifficultyMidi').mockImplementation(async input => {
    baked = await input.loadExistingEmbedded?.('kick.wav');
    return { difficulties: new Map(), files: new Map(), addedSampleFiles: {} };
  });
  if (format === 'midi') deps.getMidiSampler = vi.fn(() => ({} as ReturnType<NonNullable<ImportExportDeps['getMidiSampler']>>));
  const hook = renderExportHook(deps);
  try {
    if (format === 'hsb') await hook.doExportHsb();
    else await hook.doExportOsz();
  } finally { bake.mockRestore(); }
  expect(save).toHaveBeenCalledOnce();
  const bytes = new Uint8Array(await save.mock.calls[0][0].arrayBuffer());
  const embedded = format === 'hsb' ? (await unpackHsbProject(bytes)).embeddedSamples[0]?.bytes
    : format === 'midi' ? baked : unzipSync(bytes)['kick.wav'];
  expect(embedded).toEqual(sample);
  expect(load).not.toHaveBeenCalled();
});

it.each(['hsb', 'osz', 'midi'])('uses exact paths before legacy live leaf matches in %s', async format => {
  const { assetStore, data, deps, liveViewerAssets } = liveExport();
  const root = new Uint8Array([10]), nested = new Uint8Array([20]), legacy = new Uint8Array([30]);
  liveViewerAssets.deleteEmbeddedSample('kick.wav');
  liveViewerAssets.setEmbeddedSample('sub/kick.wav', new Blob([nested]));
  liveViewerAssets.setEmbeddedSample('sub/hat.wav', new Blob([legacy]));
  data.sampleFiles.nested = { kind: 'embedded', filename: 'sub/kick.wav' };
  data.sampleFiles.hat = { kind: 'embedded', filename: 'hat.wav' };
  await assetStore.saveEmbeddedSample('host', 'kick.wav', new Blob([root]));
  const load = vi.spyOn(assetStore, 'loadEmbeddedSample');
  const expected = { 'kick.wav': root, 'sub/kick.wav': nested, 'hat.wav': legacy };
  const baked: Record<string, Uint8Array | null | undefined> = {};
  const bake = vi.spyOn(midiExport, 'bakeMultiDifficultyMidi').mockImplementation(async input => {
    for (const name of Object.keys(expected)) baked[name] = await input.loadExistingEmbedded?.(name);
    return { difficulties: new Map(), files: new Map(), addedSampleFiles: {} };
  });
  if (format === 'midi') deps.getMidiSampler = vi.fn(() => ({} as ReturnType<NonNullable<ImportExportDeps['getMidiSampler']>>));
  const hook = renderExportHook(deps);
  try {
    if (format === 'hsb') await hook.doExportHsb();
    else await hook.doExportOsz();
  } finally { bake.mockRestore(); }
  expect(save).toHaveBeenCalledOnce();
  const bytes = new Uint8Array(await save.mock.calls[0][0].arrayBuffer());
  const files = format === 'hsb'
    ? Object.fromEntries((await unpackHsbProject(bytes)).embeddedSamples.map(f => [f.filename, f.bytes]))
    : format === 'midi' ? baked : unzipSync(bytes);
  expect(files).toMatchObject(expected);
  expect(load).toHaveBeenCalledWith('host', 'kick.wav');
  expect(load).not.toHaveBeenCalledWith('host', 'sub/kick.wav');
});

it.each(['hsb', 'osz'])('rejects mismatched live backgrounds but accepts case variants in %s', async format => {
  const { data, deps, liveViewerAssets, setNotice } = liveExport();
  data.events.background = 'B.jpg';
  const hook = renderExportHook(deps);
  const run = format === 'hsb' ? hook.doExportHsb : hook.doExportOsz;
  liveViewerAssets.setBackground('a.jpg', new Blob(['old']));
  await run();
  if (format === 'hsb') {
    expect(save).not.toHaveBeenCalled();
    expect(setNotice).toHaveBeenCalledWith(expect.stringContaining('缺少背景'));
  } else {
    expect(save).toHaveBeenCalledOnce();
    expect(unzipSync(new Uint8Array(await save.mock.calls[0][0].arrayBuffer()))['B.jpg']).toBeUndefined();
  }
  save.mockClear();
  liveViewerAssets.setBackground('b.JPG', new Blob([sample]));
  await run();
  expect(save).toHaveBeenCalledOnce();
  const bytes = new Uint8Array(await save.mock.calls[0][0].arrayBuffer());
  expect(format === 'hsb' ? (await unpackHsbProject(bytes)).background?.bytes : unzipSync(bytes)['B.jpg']).toEqual(sample);
});

it('does not cache the host main background under a missing remote filename', async () => {
  const liveSession = new LiveSession({
    onReadOnlyChange: vi.fn(), onRemoteMapSnapshot: vi.fn(), onRemoteOp: vi.fn(),
    onRemoteAudio: vi.fn(), onRemoteBackground: vi.fn(), onRemoteEmbeddedSample: vi.fn(),
    onFollowPlaybackSync: vi.fn(() => true),
  });
  const main = { filename: 'A.jpg', sha256: 'a'.repeat(64), size: 1 };
  const blob = new Blob(['A']);
  liveSession['currentAssets'].background = main;
  liveSession['downloadedBlobs'].set(main.sha256, blob);
  expect(liveSession.resolveRemoteBackgroundRefForFilename('B.jpg')).toEqual(main);
  expect(liveSession.resolveRemoteBackgroundRefForFilename('B.jpg', false)).toBeNull();
  const { data, liveViewerAssets } = liveExport();
  liveViewerAssets.setBackground('A.jpg', blob);
  data.events.background = 'B.jpg';
  const setBackgroundBlob = vi.fn();
  callback('syncChangedBackground', { beatmap: { data }, liveViewerAssets,
    liveSession, editorAliveRef: { current: true }, setBackgroundBlob })('A.jpg');
  await Promise.resolve();
  expect.soft(liveViewerAssets.getBackground()).toBeNull();
  expect(setBackgroundBlob).toHaveBeenCalledWith(null);
});

it('clears the live background during switches and only caches the active filename and map', async () => {
  const { data, liveViewerAssets } = liveExport();
  const blob = new Blob(['image']);
  const liveSession = { mapId: 'one', resolveRemoteBackgroundRefForFilename: vi.fn(),
    fetchRemoteBackgroundBlob: vi.fn(async () => blob) };
  const sync = callback('syncChangedBackground', { beatmap: { data }, liveViewerAssets,
    liveSession, editorAliveRef: { current: true }, setBackgroundBlob: vi.fn() });
  liveViewerAssets.setBackground('old.jpg', blob);
  data.events.background = 'next.jpg';
  sync('old.jpg');
  expect(liveViewerAssets.getBackground()).toBeNull();
  liveSession.mapId = 'two';
  await Promise.resolve();
  expect(liveViewerAssets.getBackground()).toBeNull();
  sync('old.jpg');
  data.events.background = 'final.jpg';
  await Promise.resolve();
  expect(liveViewerAssets.getBackground()).toBeNull();
  sync('next.jpg');
  await Promise.resolve();
  expect(liveViewerAssets.getBackground()).toEqual({ filename: 'final.jpg', blob });
  data.events.background = undefined;
  sync('final.jpg');
  expect(liveViewerAssets.getBackground()).toBeNull();
});

it('keeps the exact moved composite layer bytes when packing .hsb', async () => {
  const { assetStore, data, deps, liveViewerAssets } = liveExport();
  liveViewerAssets.deleteEmbeddedSample('kick.wav');
  await assetStore.saveEmbeddedSample('host', 'kick.wav', new Blob(['old']));
  await assetStore.saveEmbeddedSample('host', 'Kick.wav', new Blob([sample]));
  data.sampleFiles = { 'soft-hitclap2': { kind: 'composite', layers: [
    { kind: 'embedded', filename: 'Kick.wav' }, { kind: 'default', bank: 'soft', name: 'hitclap' },
  ] } };
  await renderExportHook(deps).doExportHsb();
  const archive = await unpackHsbProject(new Uint8Array(await save.mock.calls[0][0].arrayBuffer()));
  expect(archive.embeddedSamples).toMatchObject([{ filename: 'Kick.wav', bytes: sample }]);
});

it('includes viewer bytes referenced only inside a moved composite', async () => {
  const { data, deps } = liveExport();
  deps.isLiveViewerMap = () => true;
  data.sampleFiles = { 'soft-hitclap2': { kind: 'composite', layers: [
    { kind: 'embedded', filename: 'kick.wav' }, { kind: 'default', bank: 'soft', name: 'hitclap' },
  ] } };
  await renderExportHook(deps).doExportHsb();
  const archive = await unpackHsbProject(new Uint8Array(await save.mock.calls[0][0].arrayBuffer()));
  expect(archive.embeddedSamples).toMatchObject([{ filename: 'kick.wav', bytes: sample }]);
});

it.each(['doExportOsu', 'doExportOsz', 'doExportHsb'] as const)('blocks %s when viewer downloads finish without required files', async method => {
  const { data, deps, liveViewerAssets } = liveExport();
  const waitForPendingViewerAssets = vi.fn(async () => {});
  data.general.audioFilename = 'required.mp3';
  const waitForViewerAssets = callback('waitForViewerAssets', {
    liveSessionRef: { current: { waitForPendingViewerAssets } }, liveViewerAssets, beatmap: { data },
  });
  deps.isLiveViewerMap = () => true;
  deps.waitForLiveAssets = callback('waitForLiveAssets', { liveViewerMapRef: { current: true }, waitForViewerAssets });
  await renderExportHook(deps)[method]();
  expect(waitForPendingViewerAssets).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(deps.setNotice).toHaveBeenCalledWith(expect.stringContaining('required.mp3'));
});

it.each(['project', 'instance', 'viewer', 'sequence', 'room', 'host', 'map', 'reconnect', 'none'])(
  'guards the final remote difficulty commit against %s changes', async change => {
    const projectIdRef = { current: 'p' }, localProjectInstanceRef = { current: 1 };
    const liveViewerMapRef = { current: true }, liveDiffSwitchSeqRef = { current: 0 };
    const ui = { phase: 'connected', code: 'ABC123', self: { clientId: 'viewer', isHost: false } };
    const applyLiveDifficultyResult = vi.fn();
    let notify = () => {};
    const unsubscribe = vi.fn();
    const liveSession = {
      isActive: true, isHost: false, mapId: 'map', getSnapshot: () => ui,
      subscribe(fn: () => void) { notify = fn; return unsubscribe; },
      loadRemoteDifficulty: async (_id: string, canCommit: () => boolean) => {
        if (change === 'project') projectIdRef.current = 'other';
        if (change === 'instance') localProjectInstanceRef.current++;
        if (change === 'viewer') liveViewerMapRef.current = false;
        if (change === 'sequence') liveDiffSwitchSeqRef.current++;
        if (change === 'room') ui.code = 'OTHER';
        if (change === 'host') liveSession.isHost = true;
        if (change === 'map') liveSession.mapId = 'another';
        if (change === 'reconnect') {
          ui.phase = 'reconnecting'; notify();
          ui.phase = 'connected'; notify();
        }
        expect(canCommit()).toBe(change === 'none');
        return { ok: true, beatmap: createEmptyBeatmapData() };
      },
    };
    const switchDiff = callback('doSwitchLiveDifficulty', {
      projectIdRef, localProjectInstanceRef, editorAliveRef: { current: true }, liveViewerMapRef, liveDiffSwitchSeqRef,
      liveSession, liveSessionRef: { current: liveSession }, applyLiveDifficultyResult, setLiveDiffLoadingId: vi.fn(),
      difficultyDisplayName: () => 'other', toast: { success: vi.fn() }, setNotice: vi.fn(),
    });
    await switchDiff('other');
    expect(applyLiveDifficultyResult).toHaveBeenCalledTimes(change === 'none' ? 1 : 0);
    expect(unsubscribe).toHaveBeenCalledOnce();
  },
);

it('routes both host rejoin and top-bar reclaim through guarded editor entry points', async () => {
  expect(view.getText().includes('onRejoinRoom={requestLiveJoin}')).toBe(true);
  const liveViewerMapRef = { current: true };
  const restoreLiveHostCopy = vi.fn(async (_snapshot, _ctx, commit) => { commit(vi.fn()); return true; });
  const rejoin = callback('onHostRejoin', {
    liveViewerMapRef, restoreLiveHostCopy, editorAliveRef: { current: true }, applyingRemoteLiveRef: { current: false },
    remoteAudioSeqRef: { current: 0 }, setIsLiveViewerMap: vi.fn(), endVolumeDragsRef: {}, cancelPlayfieldGestureRef: {},
    cancelTimelineGestureRef: {}, prevSampleFilesRef: {}, beatmap: { data: createEmptyBeatmapData() },
    setLiveRoomCode: vi.fn(), pendingJoinDiscardRef: { current: null }, viewerFallbackRef: {}, mirrorOriginRef: {},
  });
  expect(await rejoin({}, { isCurrent: () => false })).toBe(false);
  expect(restoreLiveHostCopy).not.toHaveBeenCalled();
  expect(await rejoin({}, { isCurrent: () => true })).toBe(true);
  expect(liveViewerMapRef.current).toBe(false);
});

it('forces a fresh native folder once and detaches every difficulty, including raw maps', async () => {
  const { scope, data } = hostAssets(null);
  const sibling = createEmptyBeatmapData();
  data.metadata.beatmapSetId = 123;
  data.metadata.version = 'main';
  sibling.metadata.beatmapSetId = 456;
  sibling.metadata.version = 'easy';
  const raw = '\ufeffosu file format v14\r\n[Metadata]\r\n BeatmapSetID : 789\r\n[Events]\r\n// BeatmapSetID:789\r\n';
  await scope.assetStore.saveDifficulty('host', 'd2', { kind: 'beatmap', beatmap: sibling, sampleMap: {}, formatVersion: 14 });
  await scope.assetStore.saveDifficulty('host', 'd3', { kind: 'raw', text: raw });
  const saveLocalBeatmapFolder = vi.fn().mockResolvedValue({ writtenFiles: 3, folderPath: 'fresh' });
  const saveFolder = callback('saveLocalFolder', {
    ...scope, loadLocalSiblings, buildSampleMap, collectReferencedEntryKeys, beatmapFolderName, buildBeatmapFiles,
    packStoredZip, saveLocalBeatmapFolder, resolveStoredBackground: async () => null, midiTrackRef: { current: null },
    bakeMultiDifficultyMidi: async () => ({ difficulties: new Map(), files: new Map(), addedSampleFiles: {} }),
  });
  const difficultySet = { currentId: 'd1', entries: [
    { id: 'd1', mode: 0, filename: 'main.osu' }, { id: 'd2', mode: 0, filename: 'easy.osu' },
    { id: 'd3', mode: 1, filename: 'raw.osu' },
  ] };
  const input = { record: { id: 'host', beatmap: data, difficultySet, sampleMap: {} }, isLiveCopy: true,
    target: 'client', assets: scope.assetStore, isCurrent: () => true };
  await saveFolder({ ...input, boundFolderPath: null });
  await saveFolder({ ...input, boundFolderPath: 'fresh' });
  const [first, second] = saveLocalBeatmapFolder.mock.calls;
  expect(first.slice(2)).toEqual([null, null, [], { forceNewFolder: true }]);
  expect(second[2]).toBe('fresh');
  expect(second[5]?.forceNewFolder).not.toBe(true);
  for (const [bytes] of [first, second]) {
    const archive = unzipSync(bytes);
    const maps = Object.keys(archive).filter(name => name.endsWith('.osu'));
    expect(maps).toHaveLength(3);
    for (const name of maps) expect(new TextDecoder().decode(archive[name])).toMatch(/^\s*BeatmapSetID\s*:\s*-1\s*$/mi);
    expect(new TextDecoder().decode(archive['raw.osu'])).toContain('[Events]\r\n// BeatmapSetID:789\r\n');
  }
  expect(data.metadata.beatmapSetId).toBe(123);
});

it('clears the previous stash in both the model and panel on loading a local project', () => {
  const stashedSamplesRef = { current: ['old.wav'] };
  const setStashedSamples = vi.fn();
  callback('markLocalProjectLoaded', {
    stashedSamplesRef, setStashedSamples, liveSessionRef: { current: null }, resetLiveViewerState: vi.fn(),
  })();
  expect(stashedSamplesRef.current).toEqual([]);
  expect(setStashedSamples).toHaveBeenCalledWith([]);
});

it.each(['undo', 'redo'])('preserves timing removal history across unrelated reconciliation for %s', direction => {
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(beatmap);
  const row = { id: 't', time: 400, beatLength: -100, sampleIndex: 1, sampleSet: 'normal' as const,
    meter: 4, volume: 100, uninherited: false, effects: 0 };
  history.execute(new AddTimingPointCommand(row));
  if (direction === 'undo') history.execute(new RemoveTimingPointCommand(row));
  else history.undo();
  expect(beatmap.getTimingPointById(row.id)).toBeFalsy();
  const correction = structuredClone(beatmap.data);
  correction.metadata.title = 'remote';
  callback('onReconciledBeatmap', {
    beatmap, history, applyingRemoteLiveRef: { current: false }, prevSampleFilesRef: { current: {} },
    syncChangedBackground: vi.fn(), selection: { clear: vi.fn() },
  })(correction, new Set(['metadata:title']));
  if (direction === 'undo') history.undo();
  else history.redo();
  expect(beatmap.getTimingPointById(row.id)).toEqual(row);
  expect(beatmap.data.metadata.title).toBe('remote');
  beatmap.replaceData(createEmptyBeatmapData());
  expect(beatmap.timingRemovalVersion(row.id)).toBe(0);
});

it.each(['quota', 'rejected', 'new project', 'new host', 'later switch'])(
  'disconnects only the affected host on failed map switch (%s)', async reason => {
    const localProjectInstanceRef = { current: 1 }, liveSnapshotSeqRef = { current: 1 };
    const client = { clientId: 'old' }, onRoomClosed = vi.fn();
    const session = { isHost: true, isActive: true, disconnectHostPreservingLocal: vi.fn(() => onRoomClosed('disconnected')),
      getSnapshot: () => ({ code: 'room', self: client, phase: 'connected' }) };
    let run!: () => Promise<void>;
    const schedule = callback('syncLiveHostIfNeeded', {
      localProjectInstanceRef, liveSnapshotSeqRef, liveSessionRef: { current: session }, liveCallbacksRef: { current: { onRoomClosed } },
      editorAliveRef: { current: true }, mapSwitchTimer: { current: null },
      window: { setTimeout(task: typeof run) { run = task; return 1; } }, toast: { error: vi.fn() },
      promoteLiveRef: { current: async () => {
        if (reason === 'new project') localProjectInstanceRef.current++;
        if (reason === 'new host') client.clientId = 'new';
        if (reason === 'later switch') liveSnapshotSeqRef.current++;
        if (reason === 'rejected') throw new Error('quota');
        return { ok: false, reason: 'quota' };
      } },
    });
    schedule();
    await run();
    if (reason === 'quota' || reason === 'rejected') {
      expect(session.disconnectHostPreservingLocal).toHaveBeenCalledWith(expect.stringMatching(/断开.*保留.*quota/));
      expect(onRoomClosed).toHaveBeenCalledExactlyOnceWith('disconnected');
    } else {
      expect(session.disconnectHostPreservingLocal).not.toHaveBeenCalled();
      expect(onRoomClosed).not.toHaveBeenCalled();
    }
  },
);

it('expires the acknowledged deletion undo when a remote deletion shifts its slot', () => {
  const rows = [20, 40, 90].map((volume, i) => ({ id: 'abc'[i], time: 20, beatLength: -100, meter: 4,
    sampleIndex: 0, sampleSet: 'normal' as const, volume, uninherited: false, effects: 0 }));
  const beatmap = new EditorBeatmap({ ...createEmptyBeatmapData(), timingPoints: rows });
  const history = new EditorHistory(beatmap);
  history.execute(new RemoveTimingPointCommand(rows[1]));
  const run = callback('onRemoteOp', {
    beatmap, history, setDirty: vi.fn(), applyRemoteOpToBeatmap, applyingRemoteLiveRef: {}, prevSampleFilesRef: {},
    syncChangedBackground: vi.fn(),
  });
  run({ kind: 'patch-timing-points', patch: { remove: ['a'] } }, 'other', 3, new Set(['timing-slot:g:20']));
  expect(history.undo().applied).toBe(false);
  expect(beatmap.data.timingPoints.map(r => r.volume)).toEqual([90]);
});

const entry = { id: 'd', filename: 'Hard.osu', version: 'Hard', mode: 0, objectCount: 0, isCurrent: true, background: 'bg.jpg' };
const portable = {
  ...createProjectFile({ beatmap: { ...createEmptyBeatmapData(),
    raw: { bom: false, eol: '\n', preamble: [], rawSections: [], extraLines: {} } }, formatVersion: 14, sampleMap: {},
    difficultySet: { currentId: 'd', entries: [entry] } }),
  extraFiles: ['story.osb'],
};
const foreign = {
  ...portable, id: 'foreign', localFolderPath: 'C:/Songs/X', localSourceFolder: 'src', localFolderName: 'X',
  cloudSyncedAt: Number.MAX_SAFE_INTEGER, unsavedChanges: true, isLiveCopy: true, unknownKey: 'private',
  ['__proto__']: { polluted: true }, constructor: 'foreign',
  difficultySet: { currentId: 'd', entries: [{ ...entry, sourceOsuFilename: 'original.osu' }] },
};

// Independent, unmasked v1 archive so a clean exporter cannot hide an import regression.
async function foreignArchive() {
  const zip = zipSync({ 'manifest.json': strToU8(JSON.stringify({ formatVersion: 1, project: foreign })) });
  const bytes = new Uint8Array(HSB_HEADER_BYTES + zip.length);
  bytes.set(HSB_MAGIC);
  new DataView(bytes.buffer).setUint32(8, 1, true);
  bytes.set(new Uint8Array(await crypto.subtle.digest('SHA-256', zip.slice())), 24);
  bytes.set(zip, HSB_HEADER_BYTES);
  return bytes;
}

it('parses only project file keys, without changing the object prototype', () => {
  const parsed = parseProjectFile(JSON.stringify(foreign));
  expect(Object.keys(parsed).sort()).toEqual(Object.keys(portable).sort());
  expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
  expect(parsed.extraFiles).toEqual(portable.extraFiles);
});

it('writes a portable manifest before masking, leaving source bindings intact in memory', async () => {
  const stringify = vi.spyOn(JSON, 'stringify');
  try {
    await packHsbProject({ project: foreign, midiTracks: {}, audio: null, background: null,
      backgroundFiles: [], embeddedSamples: [], extraFiles: [], difficulties: [] });
    const manifest = stringify.mock.calls.map(([value]) => value).find(value => value?.project);
    expect(manifest.project).toEqual(portable);
    expect(foreign.difficultySet.entries[0].sourceOsuFilename).toBe('original.osu');
  } finally { stringify.mockRestore(); }
});

it('strips foreign fields from existing archives on unpack', async () => {
  expect((await unpackHsbProject(await foreignArchive())).project).toEqual(portable);
});

it('keeps imported project and snapshot independent across startup cleanup', async () => {
  const backend = createMemoryBackend();
  const projectStore = new EditorProjectStore(backend);
  const assetStore = new ProjectAssetStore(backend);
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  const deps = {
    projectStore, assetStore, beatmap, history: new EditorHistory(beatmap), player: { unload: vi.fn() },
    projectIdRef: { current: null }, createdAtRef: { current: null }, sampleMapRef: { current: {} },
    difficultySetRef: { current: null }, extraFilesRef: { current: [] }, setTrackName: vi.fn(),
    setCurrentProjectId: vi.fn(), setNotice: vi.fn(), setDifficultySet: vi.fn(), setBackgroundBlob: vi.fn(),
    clearEmbeddedSamples: vi.fn(), applyBeatmapData: vi.fn(),
  } as unknown as ImportExportDeps;
  const hook = renderExportHook(deps);
  expect(await hook.doImportHsb(new File([await foreignArchive()], 'foreign.hsb'))).toBe('loaded');
  const id = deps.projectIdRef.current!;
  expect(id).not.toBe(foreign.id);
  const reopened = new EditorProjectStore(backend);
  await reopened.save({ ...portable, id: 'other' });
  await startupLocalCache(reopened, assetStore);
  for (const record of [await reopened.load(id), await reopened.loadSnapshot(id)]) {
    expect(record).toEqual({ ...portable, id, updatedAt: expect.any(Number), unsavedChanges: false, neverSaved: true, extraFiles: [] });
  }
  expect(deps.setDifficultySet).toHaveBeenCalledWith(portable.difficultySet);
});
