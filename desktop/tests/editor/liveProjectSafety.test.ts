import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { LiveViewerAssetStore } from '@/editor/live/liveViewerAssets';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { TrackPlayer } from '@/editor/audio/trackPlayer';
import { EditorHistory } from '@/editor/history/history';
import type { EditorCommand } from '@/editor/history/commands';
import { EditorSelection } from '@/editor/core/selection';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { TimelineViewport } from '@/editor/timeline/viewport';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore } from '@/editor/persistence/localStore';
import { startupLocalCache } from '@/editor/persistence/localCache';
import { commitEmbeddedEdit } from '@/editor/hitsound/beatmapSampleTransfer';
import { SetBookmarksCommand, SetSampleFileCommand } from '@/editor/history/commands';
import { useProjectOps, type ProjectOpsDeps } from '@/editor/useProjectOps';
import { downloadCloudSave } from '@/editor/cloud/cloudBundle';
import { CloudApiError, type CloudApi } from '@/editor/cloud/cloudApi';
import { packCloudMidi } from '@/editor/midi/cloudMidi';
import { copyMidiTrack, deleteMidiTrack, loadMidiTrackForBackup, midiTrackKey, migrateMidiTrackKey } from '@/editor/midi/midiStore';

vi.mock('@/editor/cloud/cloudBundle', async importOriginal => ({
  ...await importOriginal<typeof import('@/editor/cloud/cloudBundle')>(),
  downloadCloudSave: vi.fn(),
}));
vi.mock('@/editor/midi/cloudMidi', { spy: true });
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: async () => true }));

const tracks = vi.hoisted(() => new Map<string, { notes: { pitch: number }[] }>());
vi.mock('@/editor/midi/midiStore', async importOriginal => ({
  ...await importOriginal<typeof import('@/editor/midi/midiStore')>(),
  migrateMidiTrackKey: vi.fn(async () => true),
  listMidiTrackKeys: vi.fn(async () => [...tracks.keys()]),
  loadMidiTrackForBackup: vi.fn(async (key: string) => tracks.get(key) ?? null),
  copyMidiTrack: vi.fn(async (from: string, to: string) => {
    const track = tracks.get(from);
    if (!track) return false;
    tracks.set(to, structuredClone(track));
    return true;
  }),
  deleteMidiTrack: vi.fn(async (key: string) => { tracks.delete(key); }),
}));

beforeEach(() => {
  tracks.clear();
  vi.mocked(copyMidiTrack).mockClear();
  vi.mocked(migrateMidiTrackKey).mockClear();
  vi.mocked(deleteMidiTrack).mockClear();
});

const data = (version: string) => { const d = createEmptyBeatmapData(); d.metadata.version = version; return d; };
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };

function setup(overrides: Partial<ProjectOpsDeps> = {}) {
  const backend = createMemoryBackend(); const projectStore = new EditorProjectStore(backend); const assetStore = new ProjectAssetStore(backend);
  const beatmap = new EditorBeatmap(data('Original')); const history = new EditorHistory(beatmap);
  const createSave = vi.fn().mockResolvedValue({ unchanged: false });
  const cloudApi = { createSave, deleteFile: vi.fn(async () => ({ deletedCount: 2 })), deleteSave: vi.fn().mockResolvedValue({ deletedLastVersion: true }), missingBlobs: vi.fn(async () => []), listSaves: vi.fn(async () => ({ saves: [] })) };
  const saveLocalFolder = vi.fn().mockResolvedValue({ folderName: 'new', folderPath: 'new', writtenFiles: 2, skippedCount: 0 });
  const busy = { current: false };
  const deps: ProjectOpsDeps = {
    beatmap, history, player: new TrackPlayer(), derived: new EditorDerivedState(beatmap), selection: new EditorSelection(beatmap), viewport: new TimelineViewport(), projectStore, assetStore,
    isImporting: () => busy.current, cloudApi: cloudApi as unknown as CloudApi, getUser: () => ({ id: 12 }) as never, saveLocalFolder,
    projectIdRef: { current: 'p1' }, createdAtRef: { current: 1 }, sampleMapRef: { current: {} }, embeddedNamesRef: { current: [] }, extraFilesRef: { current: [] },
    difficultySetRef: { current: { currentId: 'd1', entries: [{ id: 'd1', version: 'Original', mode: 0, objectCount: 0, filename: 'a.osu' }, { id: 'd2', version: 'Old target', mode: 0, objectCount: 0, filename: 'b.osu' }] } },
    setDifficultySet: vi.fn(), setDirty: vi.fn(), setDivisor: vi.fn(), setZoom: vi.fn(), setTime: vi.fn(), setTrackName: vi.fn(), trackName: null,
    setLastSavedAt: vi.fn(), setCurrentProjectId: vi.fn(), setNotice: vi.fn(), setCloudBusy: vi.fn(), setCloudSaves: vi.fn(), setCloudError: vi.fn(),
    clearEmbeddedSamples: vi.fn(), addEmbeddedSample: vi.fn(), setBackgroundBlob: vi.fn(), clearTimingMarks: vi.fn(),
    ...overrides,
  };
  let ops!: ReturnType<typeof useProjectOps>;
  // 一次 SSR 捕获操作入口，方便对真实内存存储注入延迟响应。
  function Harness() { ops = useProjectOps(deps); return null; }
  renderToString(createElement(Harness));
  const chart = data('main');
  chart.timingPoints.push({ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 });
  ops.applyBeatmapData(chart, 14, { localSourceFolder: 'D:/Songs/original', localFolderPath: 'D:/bound' });
  history.markUnsaved();
  return { ops, deps, history, beatmap, projectStore, assetStore, createSave, saveLocalFolder };
}
async function localMap() {
  const s = setup({ trackName: 'song.mp3', embeddedNamesRef: { current: ['a.wav'] } });
  const { assetStore, beatmap } = s;
  beatmap.data.general.audioFilename = 'song.mp3';
  beatmap.data.events.background = 'bg.jpg';
  beatmap.data.sampleFiles.a = { kind: 'embedded', filename: 'a.wav' };
  await assetStore.saveAudio('p1', 'song.mp3', new Blob(['audio']));
  await assetStore.saveBackground('p1', 'bg.jpg', new Blob(['image']));
  await assetStore.saveEmbeddedSample('p1', 'a.wav', new Blob(['sample']));
  await assetStore.saveDifficulty('p1', 'd2', { kind: 'beatmap', beatmap: data('other'), formatVersion: 14, sampleMap: {} });
  await s.ops.baselineRef.current();
  return s;
}

it('uploads a fresh collaboration copy before switching, including sibling maps and media', async () => {
  const { ops, deps, assetStore, projectStore, createSave, saveLocalFolder, history } = await localMap();
  const original = await projectStore.load('p1');
  const files = await assetStore.snapshotAllFor('p1');
  const release = deferred<void>();
  createSave.mockImplementationOnce(async () => {
    expect(deps.projectIdRef.current).toBe('p1');
    await release.promise;
    return {};
  });
  const promotion = ops.promoteLocalMapToLiveCloudCopy();
  await vi.waitFor(() => expect(createSave).toHaveBeenCalledOnce());
  expect(await ops.cacheNowRef.current()).toBeNull();
  release.resolve();
  const result = await promotion;
  expect(result.ok).toBe(true);
  if (!result.ok) throw Error(result.reason);
  const id = result.projectId;
  expect(id).toMatch(/^live_p_/);
  expect(result.fileKey).toBe(id);
  expect(ops.liveCloudCopyRef.current).toBe(true);
  expect(deps.projectIdRef.current).toBe(id);
  expect(await assetStore.snapshotAllFor(id)).toEqual(files);
  const snap = await projectStore.loadSnapshot(id);
  expect(snap?.id).toBe(id);
  for (const key of ['localSourceFolder', 'localFolderName', 'localFolderPath']) expect(snap).not.toHaveProperty(key);
  await ops.promoteLocalMapToLiveCloudCopy();
  history.markUnsaved();
  expect(await ops.saveNowRef.current()).toBe(true);
  expect(createSave.mock.calls.map(([body]) => body.fileKey)).toEqual([id, id]);
  expect(saveLocalFolder).not.toHaveBeenCalled();
  expect(await projectStore.load('p1')).toEqual(original);
  expect(await assetStore.snapshotAllFor('p1')).toEqual(files);
  deps.projectIdRef.current = 'p2';
  ops.applyBeatmapData(original!.beatmap, 14);
  expect(ops.liveCloudCopyRef.current).toBe(false);
  expect((await ops.promoteLocalMapToLiveCloudCopy()).ok).toBe(false); // missing assets
  expect(createSave).toHaveBeenCalledTimes(2);
});

it('reuses the released live file without network calls, then appends edits to the same file', async () => {
  const { ops, history, createSave, deps, projectStore } = await localMap();
  const first = await ops.promoteLocalMapToLiveCloudCopy();
  if (!first.ok) throw Error(first.reason);
  const createdAt = (await projectStore.load(first.projectId))!.createdAt;
  ops.releaseLiveProject();
  vi.mocked(deps.cloudApi.missingBlobs).mockClear();
  vi.mocked(deps.cloudApi.listSaves).mockClear();
  expect(await ops.promoteLocalMapToLiveCloudCopy()).toEqual(first);
  expect(ops.liveCloudCopyRef.current).toBe(true);
  expect(deps.cloudApi.missingBlobs).not.toHaveBeenCalled();
  expect(deps.cloudApi.listSaves).not.toHaveBeenCalled();
  expect(createSave).toHaveBeenCalledOnce();

  ops.releaseLiveProject();
  history.execute(new SetBookmarksCommand([], [1234]));
  expect(await ops.promoteLocalMapToLiveCloudCopy()).toEqual(first);
  expect(createSave.mock.calls.map(([body]) => body.fileKey)).toEqual([first.fileKey, first.fileKey]);
  expect(createSave.mock.calls[1][0].manifest).not.toBe(createSave.mock.calls[0][0].manifest);
  expect((await projectStore.load(first.projectId))?.createdAt).toBe(createdAt);
  expect(history.dirty).toBe(false);
  expect(history.canUndo).toBe(true);
  expect(deps.cloudApi.listSaves).toHaveBeenCalledOnce();
});

it('keeps an unbound cloud save on its original key and manifest across a reopen', async () => {
  const { ops, beatmap, projectStore, assetStore, createSave } = await localMap();
  ops.applyBeatmapData(structuredClone(beatmap.data), 14);
  expect(await ops.saveCloudNowRef.current()).toBe(true);
  const saved = (await projectStore.load('p1'))!;
  expect(saved.cloudSyncedAt).toBeDefined();
  expect(createSave.mock.calls[0][0]).toMatchObject({ fileKey: 'p1', manifest: expect.stringMatching(/^[0-9a-f]{64}$/) });
  const expected = { ok: true, projectId: 'p1', fileKey: 'p1' };
  expect(await ops.promoteLocalMapToLiveCloudCopy()).toEqual(expected);
  expect(createSave).toHaveBeenCalledOnce();

  const reopened = setup({ projectStore, assetStore });
  await reopened.ops.applyProject(saved);
  reopened.createSave.mockResolvedValueOnce({ unchanged: true });
  const opening = reopened.ops.promoteLocalMapToLiveCloudCopy();
  expect(await reopened.ops.promoteLocalMapToLiveCloudCopy()).toMatchObject({ ok: false });
  expect(await opening).toEqual(expected);
  expect(reopened.createSave).toHaveBeenCalledOnce();
  expect(reopened.createSave.mock.calls[0][0].manifest).toBe(createSave.mock.calls[0][0].manifest);
  expect(reopened.deps.cloudApi.listSaves).not.toHaveBeenCalled();
});

it('reopens a bound local map in separate sessions with one stable live key, creation time and manifest', async () => {
  const { projectStore, assetStore } = await localMap();
  const source = (await projectStore.load('p1'))!;
  await projectStore.save({ ...source, cloudSyncedAt: source.updatedAt });
  const original = (await projectStore.load('p1'))!;
  const files = await assetStore.snapshotAllFor('p1');
  const start = async () => {
    const { ops, createSave, saveLocalFolder } = setup({ projectStore, assetStore });
    await ops.applyProject(structuredClone(original));
    const result = await ops.promoteLocalMapToLiveCloudCopy();
    if (!result.ok) throw Error(result.reason);
    expect(saveLocalFolder).not.toHaveBeenCalled();
    expect(await projectStore.load('p1')).toEqual(original);
    expect(await assetStore.snapshotAllFor('p1')).toEqual(files);
    const { fileKey, manifest } = createSave.mock.calls[0][0];
    expect(fileKey).toBe(result.projectId);
    return { fileKey, manifest, createdAt: (await projectStore.load(fileKey))!.createdAt };
  };
  const first = await start();
  const second = await start();
  expect(first.fileKey).toMatch(/^live_p_[0-9a-f]{32}$/);
  expect(first.manifest).toMatch(/^[0-9a-f]{64}$/);
  expect(second).toEqual(first);
  await projectStore.delete(first.fileKey);
  expect(await projectStore.load(first.fileKey)).toBeNull();
  expect(await start()).toEqual(first);
  expect(first.createdAt).toBe(1);
});

async function reopenSource() {
  const source = await localMap();
  const { ops, projectStore } = source;
  const first = await ops.promoteLocalMapToLiveCloudCopy();
  if (!first.ok) throw Error(first.reason);
  ops.releaseLiveProject();
  await ops.applyProject((await projectStore.load('p1'))!);
  vi.mocked(copyMidiTrack).mockClear();
  vi.mocked(deleteMidiTrack).mockClear();
  source.createSave.mockClear();
  return { ...source, target: first.projectId };
}

it('preserves locally cached bookmarks on a released copy when the original goes live again', async () => {
  const { ops, projectStore, history, createSave } = await localMap();
  const first = await ops.promoteLocalMapToLiveCloudCopy();
  if (!first.ok) throw Error(first.reason);
  ops.releaseLiveProject();
  history.execute(new SetBookmarksCommand([], [1234]));
  expect(await ops.cacheNowRef.current()).toMatchObject({ unsavedChanges: true });
  expect(createSave).toHaveBeenCalledOnce();

  await ops.applyProject((await projectStore.load('p1'))!);
  const next = await ops.promoteLocalMapToLiveCloudCopy();
  if (!next.ok) throw Error(next.reason);
  expect(next.projectId).not.toBe(first.projectId);
  expect(next.projectId).toMatch(/^live_p_[0-9a-f-]{36}$/);
  expect(createSave.mock.calls[1][0].fileKey).toBe(next.projectId);
  const fresh = (await projectStore.load(next.projectId))!;
  expect(fresh.id).toBe(next.projectId);
  expect(fresh.createdAt).toBe(fresh.updatedAt);
  expect((await projectStore.load(first.projectId))?.beatmap.editor.bookmarks).toEqual([1234]);
});

it('never writes or deletes target MIDI when the upload fails on quota', async () => {
  const { ops, target, createSave, deps } = await reopenSource();
  deps.flushMidiTrack = vi.fn(async () => true);
  vi.mocked(packCloudMidi).mockClear();
  vi.mocked(loadMidiTrackForBackup).mockClear();
  const key = midiTrackKey(target, 'd1')!;
  const old = { notes: [{ pitch: 61 }] };
  tracks.set(key, old);
  tracks.set(midiTrackKey('p1', 'd1')!, { notes: [{ pitch: 60 }] });
  createSave.mockRejectedValueOnce(new Error('quota'));
  expect(await ops.promoteLocalMapToLiveCloudCopy()).toMatchObject({ ok: false, reason: expect.stringContaining('quota') });
  expect(deps.flushMidiTrack).toHaveBeenCalledOnce();
  expect(deps.flushMidiTrack).toHaveBeenCalledBefore(vi.mocked(packCloudMidi));
  expect(packCloudMidi).toHaveBeenCalledWith('p1', ['d1', 'd2'], expect.any(Function), expect.any(Function));
  expect(loadMidiTrackForBackup).not.toHaveBeenCalled();
  expect(tracks.get(key)).toEqual(old);
  expect(copyMidiTrack).not.toHaveBeenCalled();
  expect(deleteMidiTrack).not.toHaveBeenCalled();
});

it('preserves a live copy changed by another window during upload', async () => {
  const { ops, target, projectStore, createSave } = await reopenSource();
  const original = (await projectStore.load(target))!;
  const updatedAt = original.updatedAt + 1;
  const concurrent = { ...original, name: 'Other window', updatedAt, cloudSyncedAt: updatedAt };
  createSave.mockImplementationOnce(async () => {
    await projectStore.save(concurrent);
    return {};
  });
  const replace = vi.spyOn(projectStore, 'replaceWithAssets');
  expect(await ops.promoteLocalMapToLiveCloudCopy()).toEqual({ ok: false, reason: '直播副本正在被其他窗口修改，请重试' });
  expect(replace).not.toHaveBeenCalled();
  expect(await projectStore.load(target)).toEqual(concurrent);
  expect(copyMidiTrack).not.toHaveBeenCalled();
  expect(deleteMidiTrack).not.toHaveBeenCalled();
});

it('keeps the source history and leaves the target unsynced when MIDI copy returns false', async () => {
  const { ops, deps, target, history, projectStore } = await reopenSource();
  history.execute(new SetBookmarksCommand([], [1234]));
  const clear = vi.spyOn(history, 'clear');
  const mark = vi.spyOn(history, 'markSaved');
  tracks.set(midiTrackKey('p1', 'd1')!, { notes: [{ pitch: 60 }] });
  vi.mocked(copyMidiTrack).mockResolvedValueOnce(false);
  expect(await ops.promoteLocalMapToLiveCloudCopy()).toEqual({ ok: false, reason: 'MIDI 轨道同步失败' });
  expect(deps.projectIdRef.current).toBe('p1');
  expect(ops.liveCloudCopyRef.current).toBe(false);
  expect(clear).not.toHaveBeenCalled();
  expect(mark).not.toHaveBeenCalled();
  expect(history.dirty).toBe(true);
  expect(deleteMidiTrack).not.toHaveBeenCalled();
  expect((await projectStore.load(target))!.cloudSyncedAt).toBeUndefined();
  expect((await projectStore.loadSnapshot(target))!.cloudSyncedAt).toBeUndefined();
});

it('omits stale target MIDI from the uploaded manifest and clears it only after publication', async () => {
  const { ops, target, createSave, deps, projectStore } = await reopenSource();
  const key = midiTrackKey(target, 'd2')!;
  tracks.set(key, { notes: [{ pitch: 61 }] });
  const blobs = new Map<string, Blob>();
  vi.mocked(deps.cloudApi.missingBlobs).mockImplementation(async shas => shas);
  deps.cloudApi.putBlob = async (sha, blob) => { blobs.set(sha, blob); };
  const replace = vi.spyOn(projectStore, 'replaceWithAssets');
  const result = await ops.promoteLocalMapToLiveCloudCopy();
  if (!result.ok) throw Error(result.reason);
  const body = createSave.mock.calls[0][0];
  expect(body.fileKey).toBe(target);
  expect(JSON.parse(await blobs.get(body.manifest)!.text())).not.toHaveProperty('midi');
  expect(packCloudMidi).toHaveBeenLastCalledWith('p1', ['d1', 'd2'], expect.any(Function), expect.any(Function));
  expect(tracks.has(key)).toBe(false);
  expect(replace).toHaveBeenCalledBefore(vi.mocked(deleteMidiTrack));
});

it('copies source MIDI per difficulty only after the upload and local replacement succeed', async () => {
  const { ops, projectStore, target, createSave } = await reopenSource();
  const from = midiTrackKey('p1', 'd2')!, to = midiTrackKey(target, 'd2')!;
  const track = { notes: [{ pitch: 60 }] };
  tracks.set(from, track);
  const replace = vi.spyOn(projectStore, 'replaceWithAssets');
  expect(await ops.promoteLocalMapToLiveCloudCopy()).toMatchObject({ ok: true, projectId: target });
  expect(createSave).toHaveBeenCalledBefore(replace);
  expect(replace).toHaveBeenCalledBefore(vi.mocked(copyMidiTrack));
  expect(copyMidiTrack).toHaveBeenCalledExactlyOnceWith(from, to);
  const saved = (await projectStore.load(target))!;
  expect(saved.cloudSyncedAt).toBe(saved.updatedAt);
  expect((await projectStore.loadSnapshot(target))?.cloudSyncedAt).toBe(saved.updatedAt);
  expect(tracks.get(to)).toEqual(track);
  expect(tracks.get(from)).toEqual(track);
});

it('aborts on a live copy read error without uploading or touching target MIDI', async () => {
  const { ops, projectStore, target, createSave } = await reopenSource();
  const key = midiTrackKey(target, 'd1')!;
  const old = { notes: [{ pitch: 61 }] };
  tracks.set(key, old);
  tracks.set(midiTrackKey('p1', 'd1')!, { notes: [{ pitch: 60 }] });
  const load = projectStore.load.bind(projectStore);
  vi.spyOn(projectStore, 'load').mockImplementation(async id => {
    if (id === target) throw new Error('live read failed');
    return load(id);
  });
  expect(await ops.promoteLocalMapToLiveCloudCopy()).toMatchObject({ ok: false, reason: expect.stringContaining('live read failed') });
  expect(createSave).not.toHaveBeenCalled();
  expect(tracks.get(key)).toEqual(old);
  expect(copyMidiTrack).not.toHaveBeenCalled();
  expect(deleteMidiTrack).not.toHaveBeenCalled();
});

it('aborts when the current cloud project cannot be read', async () => {
  const { ops, beatmap, projectStore, createSave } = await localMap();
  ops.applyBeatmapData(structuredClone(beatmap.data), 14);
  vi.spyOn(projectStore, 'load').mockRejectedValueOnce(new Error('project read failed'));
  expect(await ops.promoteLocalMapToLiveCloudCopy()).toMatchObject({ ok: false, reason: expect.stringContaining('project read failed') });
  expect(createSave).not.toHaveBeenCalled();
});

it('reuploads an unchanged cloud project after deleting its cloud save', async () => {
  const { ops, beatmap, deps, createSave } = await localMap();
  ops.applyBeatmapData(structuredClone(beatmap.data), 14);
  expect(await ops.saveCloudNowRef.current()).toBe(true);
  await ops.doDeleteCloudSave('save-1', 'p1');
  expect(deps.cloudApi.deleteSave).toHaveBeenCalledWith('save-1');
  expect(await ops.promoteLocalMapToLiveCloudCopy()).toMatchObject({ ok: true, fileKey: 'p1' });
  expect(createSave).toHaveBeenCalledTimes(2);
});

it('does not reuse a 65-character live project ID as a file key', async () => {
  const id = 'live_p_' + 'a'.repeat(58);
  const { ops, beatmap, createSave } = setup({ projectIdRef: { current: id }, difficultySetRef: { current: null } });
  ops.applyBeatmapData(structuredClone(beatmap.data), 14);
  const result = await ops.promoteLocalMapToLiveCloudCopy();
  if (!result.ok) throw Error(result.reason);
  expect(result.fileKey).not.toBe(id);
  expect(createSave.mock.calls[0][0].fileKey).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
});

it('leaves the source intact on quota failure and keeps dirty until a confirmed cloud save', async () => {
  const { ops, deps, projectStore, history, createSave } = await localMap();
  const original = await projectStore.load('p1');
  createSave.mockRejectedValue(new Error('quota'));
  expect(await ops.promoteLocalMapToLiveCloudCopy()).toMatchObject({ ok: false, reason: expect.stringContaining('quota') });
  expect(deps.projectIdRef.current).toBe('p1');
  expect(ops.getLocalAudioFolderPath()).toBe('D:/bound');
  expect(await projectStore.load('p1')).toEqual(original);
  expect(await projectStore.list()).toHaveLength(1);
  const mark = vi.spyOn(history, 'markSaved');
  expect(await ops.saveCloudNowRef.current()).toBe(false);
  expect(mark).not.toHaveBeenCalled();
  expect(history.dirty).toBe(true);
  expect(createSave).toHaveBeenCalledTimes(2);
});

it.each(['map', 'difficulty', 'reconnect', 'project'])('cancels a waiting viewer save before any persistence on %s', async change => {
  const wait = deferred<void>(), entered = deferred<void>();
  let mapId = 'a';
  const { ops, deps, projectStore, saveLocalFolder } = setup({
    isLiveViewerMap: () => true, getLiveMapId: () => mapId,
    waitForViewerAssets: async () => { entered.resolve(); await wait.promise; },
  });
  ops.resetForLiveProject();
  const save = ops.saveNowRef.current();
  await entered.promise;
  if (change === 'map') mapId = 'b';
  if (change === 'difficulty') deps.difficultySetRef.current!.currentId = 'd2';
  if (change === 'reconnect') ops.resetForLiveProject();
  if (change === 'project') deps.projectIdRef.current = 'other';
  wait.resolve();
  expect(await save).toBe(false);
  expect(await projectStore.list()).toEqual([]);
  expect(saveLocalFolder).not.toHaveBeenCalled();
});

it('uses different unbound viewer saves per difficulty and refuses incomplete downloads', async () => {
  const media = new LiveViewerAssetStore();
  const ready = vi.fn().mockRejectedValueOnce(new Error('缺少音频')).mockResolvedValue(undefined);
  const { ops, deps, projectStore, saveLocalFolder, assetStore } = setup({
    isLiveViewerMap: () => true, waitForViewerAssets: ready, getLiveViewerAssets: () => media.snapshot(),
  });
  ops.resetForLiveProject();
  expect(await ops.saveNowRef.current()).toBe(false);
  expect(saveLocalFolder).not.toHaveBeenCalled();
  media.setAudio('song.mp3', new ArrayBuffer(8));
  for (const id of ['d1', 'd2']) {
    ops.resetForLiveProject();
    deps.difficultySetRef.current!.currentId = id;
    expect(await ops.saveNowRef.current()).toBe(true);
    expect((await assetStore.loadAudio(deps.projectIdRef.current!))?.filename).toBe('song.mp3');
    expect(saveLocalFolder).toHaveBeenLastCalledWith(expect.objectContaining({ target: 'client', sourceFolderPath: null, boundFolderPath: null }));
  }
  expect(await projectStore.list()).toHaveLength(2);
});

it('checks the current background, audio, raw filenames and nested embedded layers', () => {
  const media = new LiveViewerAssetStore(), chart = data('viewer');
  chart.general.audioFilename = 'song.mp3';
  chart.events.background = 'b.jpg';
  chart.sampleFiles.kick = { kind: 'composite', layers: [
    { kind: 'embedded', filename: 'kit/kick.wav' }, { kind: 'embedded', filename: 'clap.wav' },
  ] };
  media.setBackground('a.jpg', new Blob(['wrong']));
  expect(media.getMissingAssets(null, chart)).toHaveLength(4);
  media.setBackground('b.jpg', new Blob(['image']));
  media.setAudio('song.mp3', new ArrayBuffer(8));
  media.setEmbeddedSample('kit/Kick.wav', new Blob(['kick']));
  media.setEmbeddedSample('clap.wav', new Blob(['clap']));
  expect(media.getMissingAssets(null, chart)).toEqual([]);
});

it('keeps startupLocalCache unsaved when saveCloudNow upload fails', async () => {
  const { ops, projectStore, assetStore, history, createSave } = await localMap();
  history.execute(new SetBookmarksCommand([], [1234]));
  await ops.cacheNowRef.current();
  expect((await startupLocalCache(projectStore, assetStore)).unsaved).toBe(true);
  createSave.mockRejectedValueOnce(new Error('quota'));
  expect(await ops.saveCloudNowRef.current()).toBe(false);
  expect(history.dirty).toBe(true);
  const state = await startupLocalCache(projectStore, assetStore);
  expect(state.unsaved).toBe(true);
  expect((await projectStore.loadSnapshot('p1'))?.beatmap.editor.bookmarks).toEqual([]);
});

it('clears history on promoteLocalMapToLiveCloudCopy and guards embedded replay across projects', async () => {
  const { ops, deps, beatmap, assetStore, history } = await localMap();
  const filename = 'normal-hitclap.wav';
  const dstKey = 'normal-hitclap';
  let captured!: EditorCommand;
  await commitEmbeddedEdit({
    assets: assetStore,
    current: () => ({ projectId: deps.projectIdRef.current ?? 'p1', difficultyId: 'd1', serial: 1, data: beatmap.data, valid: true }),
    dstKey,
    filename,
    localFile: new Blob(['new-bytes']),
    preview: () => { deps.embeddedNamesRef.current = [...deps.embeddedNamesRef.current, filename]; },
    report: () => {},
    commit: (bytes) => {
      captured = bytes;
      history.begin();
      history.executeBatch([bytes, new SetSampleFileCommand(dstKey, null, { kind: 'embedded', filename })]);
      history.end();
    },
  });
  const promoted = await ops.promoteLocalMapToLiveCloudCopy();
  expect(promoted.ok).toBe(true);
  if (!promoted.ok) throw Error(promoted.reason);
  expect(history.canUndo).toBe(false);
  expect(history.undo()).toEqual({ applied: false, skippedConflicts: 0 });
  captured.undo(beatmap);
  await new Promise((r) => setTimeout(r, 20));
  expect(await (await assetStore.loadEmbeddedSample('p1', filename))?.text()).toBe('new-bytes');
  expect(await (await assetStore.loadEmbeddedSample(promoted.projectId, filename))?.text()).toBe('new-bytes');
});

it('marks viewer and live_p_ local folder saves as unbound live copies', async () => {
  const media = new LiveViewerAssetStore();
  media.setAudio('song.mp3', new ArrayBuffer(8));
  const { ops, saveLocalFolder } = setup({
    isLiveViewerMap: () => true,
    waitForViewerAssets: async () => {},
    getLiveViewerAssets: () => media.snapshot(),
  });
  ops.resetForLiveProject();
  expect(await ops.saveNowRef.current()).toBe(true);
  expect(saveLocalFolder).toHaveBeenLastCalledWith(expect.objectContaining({ isLiveCopy: true, boundFolderPath: null, target: 'client' }));

  const host = await localMap();
  const promoted = await host.ops.promoteLocalMapToLiveCloudCopy();
  expect(promoted.ok).toBe(true);
  host.ops.releaseLiveProject();
  host.history.markUnsaved();
  expect(await host.ops.saveNowRef.current()).toBe(true);
  expect(host.saveLocalFolder).toHaveBeenLastCalledWith(expect.objectContaining({ isLiveCopy: true, boundFolderPath: null, target: 'client' }));
});

async function cachedTarget() {
  const s = await localMap();
  const source = (await s.projectStore.load('p1'))!;
  const record = { ...source, id: 'target', updatedAt: 20, cloudSyncedAt: 20, unsavedChanges: false };
  const files = await s.assetStore.snapshotAllFor('p1');
  await s.projectStore.replaceWithAssets(record, files);
  await s.projectStore.save(source);
  return { ...s, record, files };
}

it.each(['file', 'last version'])('keeps local data after deleting the cloud %s and restarting', async kind => {
  const { ops, deps, projectStore, assetStore } = await cachedTarget();
  vi.mocked(deps.cloudApi.listSaves).mockResolvedValue({ saves: [{ id: 'reuploaded', fileKey: 'target' }] } as never);
  if (kind === 'file') {
    expect(await ops.doDeleteCloudFile('target', 'Song', 2, 'latest')).toBe(true);
    expect(deps.cloudApi.deleteFile).toHaveBeenCalledWith('target', { expectedLatestId: 'latest', expectedVersionCount: 2 });
  } else {
    await ops.doDeleteCloudSave('latest', 'target');
  }
  expect((await projectStore.load('target'))!.cloudSyncedAt).toBeUndefined();
  expect((await projectStore.loadSnapshot('target'))!.cloudSyncedAt).toBeUndefined();
  await startupLocalCache(projectStore, assetStore);
  expect(await projectStore.load('target')).toBeTruthy();
  expect(await (await projectStore.loadSnapshotAssets('target'))!.audio!.blob.text()).toBe('audio');
});

it('retains sync evidence and refreshes the listing when the confirmed file changes', async () => {
  const { ops, deps, projectStore } = await cachedTarget();
  vi.mocked(deps.cloudApi.deleteFile).mockRejectedValueOnce(new CloudApiError('changed', 409));
  expect(await ops.doDeleteCloudFile('target', 'Song', 2, 'latest')).toBe(false);
  expect(deps.cloudApi.deleteFile).toHaveBeenCalledWith('target', { expectedLatestId: 'latest', expectedVersionCount: 2 });
  expect(deps.cloudApi.listSaves).toHaveBeenCalled();
  expect((await projectStore.load('target'))!.cloudSyncedAt).toBe(20);
  expect((await projectStore.loadSnapshot('target'))!.cloudSyncedAt).toBe(20);
});

it('keeps the sync marker if a version remains after single deletion', async () => {
  const { ops, deps, projectStore } = await cachedTarget();
  vi.mocked(deps.cloudApi.deleteSave).mockResolvedValueOnce({ deletedLastVersion: false });
  await ops.doDeleteCloudSave('old', 'target');
  expect((await projectStore.loadSnapshot('target'))!.cloudSyncedAt).toBe(20);
  expect((await projectStore.load('target'))!.cloudSyncedAt).toBe(20);
});

it('does not erase an upload committed during cloud deletion', async () => {
  const { ops, deps, projectStore, record, files } = await cachedTarget();
  vi.mocked(deps.cloudApi.deleteFile).mockImplementationOnce(async () => {
    await projectStore.replaceWithAssets({ ...record, updatedAt: 30, cloudSyncedAt: 30 }, files);
    return { deletedCount: 2 };
  });
  expect(await ops.doDeleteCloudFile('target', 'Song', 2, 'latest')).toBe(true);
  expect((await projectStore.load('target'))!.cloudSyncedAt).toBe(30);
  expect((await projectStore.loadSnapshot('target'))!.cloudSyncedAt).toBe(30);
});

it('keeps live identity through a protected cloud restore, reassigned ID and subsequent local save', async () => {
  const { ops, deps, projectStore, history, record } = await cachedTarget();
  await projectStore.save({ ...record, unsavedChanges: true });
  vi.mocked(downloadCloudSave).mockResolvedValueOnce({
    record: { ...record, isLiveCopy: true, beatmap: data('viewer'), audioRef: null, difficultySet: null, embeddedSamples: [] },
    audio: null, background: null, embeddedSamples: [], backgroundFiles: [], extraFiles: [], difficulties: [],
  });
  await ops.doOpenCloudSave('remote');
  const id = deps.projectIdRef.current!;
  expect(id).not.toBe('target');
  history.markUnsaved();
  await ops.cacheNowRef.current();
  expect(await projectStore.load(id)).toMatchObject({ isLiveCopy: true, unsavedChanges: true });
});

it.each(['draft', 'snapshot', 'synced'])('opens a separate cloud copy only for divergent local data (%s)', async kind => {
  const { ops, deps, projectStore, beatmap, assetStore, record } = await cachedTarget();
  if (kind === 'draft') await projectStore.save({ ...record, unsavedChanges: true });
  if (kind === 'snapshot') await projectStore.saveSnapshot({ ...record, updatedAt: 25 });
  vi.mocked(downloadCloudSave).mockResolvedValueOnce({
    record: { ...record, beatmap: data('cloud'), audioRef: null, difficultySet: null, embeddedSamples: [] },
    audio: null, background: null, embeddedSamples: [], backgroundFiles: [], extraFiles: [], difficulties: [],
  });
  await ops.doOpenCloudSave('remote');
  const id = deps.projectIdRef.current!;
  expect(beatmap.data.metadata.version).toBe('cloud');
  expect((await projectStore.load(id))!.beatmap.metadata.version).toBe('cloud');
  if (kind === 'synced') expect(id).toBe('target');
  else {
    expect(id).not.toBe('target');
    expect((await projectStore.load(id))!.cloudSyncedAt).toBeUndefined();
    expect((await projectStore.load('target'))!.beatmap.metadata.version).toBe('main');
    expect((await assetStore.snapshotAllFor('target')).audio!.filename).toBe('song.mp3');
  }
});

function hostReturn() {
  const s = setup();
  const sibling = { kind: 'beatmap', beatmap: data('sibling'), sampleMap: {}, formatVersion: 14 };
  const chart = data('authoritative');
  chart.timingPoints = structuredClone(s.beatmap.data.timingPoints);
  chart.sampleFiles.kick = { kind: 'embedded', filename: 'kick.wav' };
  const snapshot = {
    mapId: 'map', rev: 5, beatmap: chart, formatVersion: 14, sampleMap: {}, difficultySet: s.deps.difficultySetRef.current,
    assets: { audio: null, background: null, embeddedSamples: {} },
  };
  const controller = new AbortController();
  const context = {
    code: 'ABC123', signal: controller.signal, isCurrent: () => !controller.signal.aborted,
    assets: {
      audio: null, background: null, backgroundFiles: [{ filename: 'bg.jpg', blob: new Blob(['bg']) }],
      embeddedSamples: [{ filename: 'kick.wav', blob: new Blob(['beat']) }],
      difficulties: [{ id: 'd2', filename: 'other.osu', blob: new Blob([JSON.stringify(sibling)]) }],
    },
  };
  return { ...s, snapshot, context, controller };
}

it('restores the authoritative host snapshot and verified assets into a writable isolated copy', async () => {
  const { ops, deps, snapshot, context, assetStore, projectStore, createSave, history, beatmap } = hostReturn();
  expect(await ops.restoreLiveHostCopy(snapshot, context)).toBe(true);
  const id = deps.projectIdRef.current!;
  expect(id).not.toBe('p1');
  expect(ops.liveCloudCopyRef.current).toBe(true);
  expect(beatmap.data.metadata.version).toBe('authoritative');
  expect((await projectStore.load(id))!.localFolderPath).toBeUndefined();
  expect((await projectStore.load(id))!.localSourceFolder).toBeUndefined();
  const assets = await assetStore.snapshotAllFor(id);
  expect(assets.difficulties[0]).toMatchObject({ id: 'd2', stored: { beatmap: { metadata: { version: 'sibling' } } } });
  expect(await assets.embeddedSamples[0].blob.text()).toBe('beat');
  expect(await assets.backgroundFiles[0].blob.text()).toBe('bg');
  history.markUnsaved();
  createSave.mockClear();
  expect(await ops.saveNowRef.current()).toBe(true);
  expect(createSave).toHaveBeenCalledOnce();
});

it('never binds a stale host rejoin while the cloud confirms ownership', async () => {
  const { ops, deps, snapshot, context, createSave, beatmap, controller } = hostReturn();
  createSave.mockImplementationOnce(async () => { controller.abort(); return {}; });
  expect(await ops.restoreLiveHostCopy(snapshot, context)).toBe(false);
  expect(createSave).toHaveBeenCalledOnce();
  expect(deps.projectIdRef.current).toBe('p1');
  expect(beatmap.data.metadata.version).toBe('main');
  expect(ops.liveCloudCopyRef.current).toBe(false);
});

it('remembers viewer provenance after exit, restart and a first client-folder save', async () => {
  let viewer = true;
  const { ops, deps, projectStore, assetStore } = setup({ isLiveViewerMap: () => viewer });
  ops.resetForLiveProject();
  ops.releaseLiveProject();
  viewer = false;
  deps.projectIdRef.current = 'p_detached';
  await ops.cacheNowRef.current();
  const record = (await projectStore.load('p_detached'))!;
  expect(record.isLiveCopy).toBe(true);
  const reopened = setup({ projectStore, assetStore });
  await reopened.ops.applyProject(record);
  reopened.history.markUnsaved();
  expect(await reopened.ops.saveNowRef.current()).toBe(true);
  expect(reopened.saveLocalFolder).toHaveBeenLastCalledWith(expect.objectContaining({ isLiveCopy: true, boundFolderPath: null }));
  expect((await projectStore.loadSnapshot('p_detached'))!.localFolderPath).toBe('new');
  reopened.history.markUnsaved();
  expect(await reopened.ops.saveNowRef.current()).toBe(true);
  expect(reopened.saveLocalFolder).toHaveBeenLastCalledWith(expect.objectContaining({ boundFolderPath: 'new' }));
});

it('reuses the returned folder for another client save of the same active viewer copy', async () => {
  const { ops, history, saveLocalFolder, projectStore } = setup({
    isLiveViewerMap: () => true, waitForViewerAssets: async () => {},
    getLiveViewerAssets: () => new LiveViewerAssetStore().snapshot(),
  });
  ops.resetForLiveProject();
  expect(await ops.saveNowRef.current()).toBe(true);
  const [saved] = await projectStore.cacheSummaries();
  expect((await projectStore.load(saved.id))!.localFolderPath).toBe('new');
  history.markUnsaved();
  expect(await ops.saveNowRef.current()).toBe(true);
  expect(saveLocalFolder).toHaveBeenLastCalledWith(expect.objectContaining({ boundFolderPath: 'new' }));
});

it.each([false, true])('on restart only genuine edits made during cloud upload are unsaved (edited=%s)', async edited => {
  const { ops, history, projectStore, assetStore, createSave } = await localMap();
  history.execute(new SetBookmarksCommand([], [123]));
  createSave.mockImplementationOnce(async () => {
    if (edited) history.execute(new SetBookmarksCommand([123], [456]));
    await ops.cacheNowRef.current();
    return { unchanged: false };
  });
  expect(await ops.saveCloudNowRef.current()).toBe(!edited);
  const persisted = (await projectStore.load('p1'))!;
  expect(persisted.beatmap.editor.bookmarks).toEqual(edited ? [456] : [123]);
  const state = await startupLocalCache(projectStore, assetStore);
  expect(state.unsaved).toBe(edited);
  if (!edited) {
    expect(persisted.cloudSyncedAt).toBe(persisted.updatedAt);
    expect(persisted.unsavedChanges).toBe(false);
  }
});

it('unloads old audio before a local project is published while its audio read is pending', async () => {
  const { ops, deps, assetStore, record } = await cachedTarget();
  const read = deferred<null>();
  vi.spyOn(assetStore, 'loadAudio').mockReturnValueOnce(read.promise);
  const unload = vi.spyOn(deps.player, 'unload');
  const opening = ops.applyProject(record);
  expect(unload).toHaveBeenCalledBefore(vi.mocked(assetStore.loadAudio));
  read.resolve(null);
  await opening;
});

it('keeps scratch identity until MIDI has flushed for the first automatic cache', async () => {
  const pending = deferred<boolean>();
  const { ops, deps } = setup({ projectIdRef: { current: null }, flushMidiTrack: () => pending.promise });
  const cache = ops.cacheNowRef.current();
  expect(deps.projectIdRef.current).toBeNull();
  expect(migrateMidiTrackKey).not.toHaveBeenCalled();
  pending.resolve(true);
  const record = await cache;
  expect(record?.id).toBeTruthy();
  expect(migrateMidiTrackKey).toHaveBeenCalledWith('scratch:d1', record?.id + ':d1');
});

it('ignores a late missing-audio result after a new version of the same local project is opened', async () => {
  const { ops, deps, assetStore, record } = await cachedTarget();
  const delayed = deferred<null>();
  vi.spyOn(assetStore, 'loadAudio').mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce({ filename: 'new.mp3', blob: new Blob(['new']) });
  const load = vi.spyOn(deps.player, 'load').mockResolvedValue(undefined);
  const unload = vi.spyOn(deps.player, 'unload');
  await ops.applyProject(record);
  await ops.applyProject({ ...record, audioRef: { filename: 'new.mp3' } });
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
  unload.mockClear();
  delayed.resolve(null);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(unload).not.toHaveBeenCalled();
  expect(deps.setTrackName).toHaveBeenLastCalledWith('new.mp3');
});
