import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { SetMetadataFieldCommand } from '@/editor/history/commands';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { EditorSelection } from '@/editor/core/selection';
import { TrackPlayer } from '@/editor/audio/trackPlayer';
import { TimelineViewport } from '@/editor/timeline/viewport';
import { PlacementController } from '@/editor/input/tools';
import { AutosaveScheduler, createMemoryBackend, EditorProjectStore, ProjectAssetStore, type StoredProject } from '@/editor/persistence/localStore';
import { useProjectOps, type ProjectOpsDeps } from '@/editor/useProjectOps';
import { buildCloudBundle, writeRestoredFile, type RestoredFile } from '@/editor/cloud/cloudBundle';
import type { CloudApi } from '@/editor/cloud/cloudApi';
import { watchHistoryCache } from '@/editor/persistence/localCache';

const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach(cleanup => cleanup()); vi.restoreAllMocks(); vi.useRealTimers(); });
function setup() {
  const backend = createMemoryBackend();
  const projectStore = new EditorProjectStore(backend), assetStore = new ProjectAssetStore(backend);
  const data = createEmptyBeatmapData();
  data.timingPoints.push({ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 });
  data.metadata.title = 'before';
  const beatmap = new EditorBeatmap(data), history = new EditorHistory(beatmap);
  const deps: ProjectOpsDeps = {
    beatmap, history, projectStore, assetStore, derived: new EditorDerivedState(beatmap), selection: new EditorSelection(beatmap), player: new TrackPlayer(), viewport: new TimelineViewport(),
    cloudApi: {} as CloudApi, getUser: () => null, projectIdRef: { current: 'p1' }, createdAtRef: { current: 1 }, sampleMapRef: { current: {} }, embeddedNamesRef: { current: [] }, extraFilesRef: { current: [] }, difficultySetRef: { current: null }, trackName: null,
    setDifficultySet: vi.fn(), setDirty: vi.fn(), setDivisor: vi.fn(), setZoom: vi.fn(), setTime: vi.fn(), setTrackName: vi.fn(), setLastSavedAt: vi.fn(), setCurrentProjectId: vi.fn(), setNotice: vi.fn(), setCloudBusy: vi.fn(), setCloudSaves: vi.fn(), setCloudError: vi.fn(), clearEmbeddedSamples: vi.fn(), addEmbeddedSample: vi.fn(), setBackgroundBlob: vi.fn(), clearTimingMarks: vi.fn(),
  };
  cleanups.push(() => { deps.player.dispose(); deps.derived.dispose(); });
  let ops!: ReturnType<typeof useProjectOps>;
  // eslint-disable-next-line react-hooks/globals
  function Harness() { ops = useProjectOps(deps); return null; }
  renderToString(createElement(Harness));
  const record = (): StoredProject => ({ id: 'p1', version: 1, name: 'file', beatmap: structuredClone(beatmap.data), formatVersion: 14, sampleMap: {}, audioRef: null, embeddedSamples: [], createdAt: 1, updatedAt: 1 });
  return { backend, deps, ops, record };
}

describe('保存与自动缓存可靠性', () => {
  it('MIDI 写入失败时不能确认本机或云端保存成功，也不丢掉临时文件的轨道关联', async () => {
    const s = setup();
    s.deps.flushMidiTrack = async () => false;
    s.deps.getUser = () => ({ id: 7, osu_id: 77 }) as never;
    s.deps.history.markUnsaved();
    expect(await s.ops.saveNowRef.current()).toBe(false);
    expect(await s.ops.saveCloudNowRef.current()).toBe(false);
    expect(s.deps.history.dirty).toBe(true);
    expect(await s.deps.projectStore.loadSnapshot('p1')).toBeNull();
    s.deps.projectIdRef.current = null;
    expect(await s.ops.cacheNowRef.current()).toBeNull();
    expect(s.deps.projectIdRef.current).toBeNull();
  });

  it('等待其他资源期间出现 MIDI 编辑，需再次确认轨道已写入才允许保存', async () => {
    const s = setup();
    const flush = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    s.deps.flushMidiTrack = flush;
    s.deps.persistFallbackAssets = async () => { s.deps.history.markUnsaved(); };
    expect(await s.ops.saveNowRef.current()).toBe(false);
    expect(flush).toHaveBeenCalledTimes(2);
    expect(s.deps.history.dirty).toBe(true);
  });
  it('干净状态下首次放置／删除／撤销都在落定后调度缓存，清理后不再写入', () => {
    vi.useFakeTimers();
    const s = setup(), save = vi.fn();
    const scheduler = new AutosaveScheduler(save, 600);
    const unsubscribe = watchHistoryCache(s.deps.history, scheduler);
    const placement = new PlacementController({ beatmap: s.deps.beatmap, history: s.deps.history, getDivisor: () => 4, getPlayheadTime: () => 1000, getSliderMultiplier: () => 1.4 });
    placement.setEditMode('objects'); placement.setTool('circle'); placement.primaryClick(100, 100);
    vi.advanceTimersByTime(600); expect(save).toHaveBeenCalledTimes(1);
    s.deps.history.markSaved(); s.deps.history.undo(); scheduler.flush(); expect(save).toHaveBeenCalledTimes(2);
    unsubscribe(); s.deps.history.redo(); vi.advanceTimersByTime(600); expect(save).toHaveBeenCalledTimes(2);
    scheduler.dispose();
  });

  it('保存期间发生新编辑：快照不漂移、dirty保留、不能据返回值直接离开', async () => {
    const s = setup(), entered = deferred<void>(), gate = deferred<void>();
    const original = s.deps.projectStore.saveSnapshotWithAssets.bind(s.deps.projectStore);
    vi.spyOn(s.deps.projectStore, 'saveSnapshotWithAssets').mockImplementation(async (record, assets) => { await original(record, assets); entered.resolve(); await gate.promise; });
    s.deps.history.markUnsaved();
    const saving = s.ops.saveNowRef.current(); await entered.promise;
    s.deps.history.execute(new SetMetadataFieldCommand('title', 'before', 'after'));
    gate.resolve(); expect(await saving).toBe(false);
    expect((await s.deps.projectStore.loadSnapshot('p1'))?.beatmap.metadata.title).toBe('before');
    expect(s.deps.history.dirty).toBe(true); expect(s.deps.setDirty).not.toHaveBeenCalledWith(false);
  });

  it('缓存写入过程中修改模型也不会污染保存点', async () => {
    const s = setup(), entered = deferred<void>(), gate = deferred<void>();
    const put = s.backend.putProject.bind(s.backend);
    vi.spyOn(s.backend, 'putProject').mockImplementation(async record => { entered.resolve(); await gate.promise; await put(record); });
    const saving = s.ops.saveNowRef.current(); await entered.promise;
    s.deps.history.execute(new SetMetadataFieldCommand('title', 'before', 'after'));
    gate.resolve(); await saving;
    expect((await s.deps.projectStore.loadSnapshot('p1'))?.beatmap.metadata.title).toBe('before');
  });

  it('保存点写入失败不清dirty、不允许离开；已有保存点保留', async () => {
    const s = setup(); await s.deps.projectStore.saveSnapshot(s.record()); s.deps.history.markUnsaved();
    vi.spyOn(s.deps.projectStore, 'saveSnapshotWithAssets').mockRejectedValue(new Error('QuotaExceededError'));
    expect(await s.ops.saveNowRef.current()).toBe(false); expect(s.deps.history.dirty).toBe(true);
    expect(s.deps.setLastSavedAt).not.toHaveBeenCalled();
    expect((await s.deps.projectStore.loadSnapshot('p1'))?.updatedAt).toBe(1);
  });

  it('保存前段也防止重复进入，第二次不重写保存点', async () => {
    const s = setup(), entered = deferred<void>(), gate = deferred<void>();
    const original = s.deps.projectStore.saveSnapshotWithAssets.bind(s.deps.projectStore);
    const snapshot = vi.spyOn(s.deps.projectStore, 'saveSnapshotWithAssets').mockImplementation(async (record, assets) => { entered.resolve(); await gate.promise; await original(record, assets); });
    const first = s.ops.saveNowRef.current(); await entered.promise;
    expect(await s.ops.saveNowRef.current()).toBe(false); expect(snapshot).toHaveBeenCalledTimes(1);
    gate.resolve(); expect(await first).toBe(true);
  });

  it('打包开始即固定模型，等待音频读取时的编辑不进入该次云端版本', async () => {
    const s = setup(), entered = deferred<void>(), gate = deferred<null>();
    vi.spyOn(s.deps.assetStore, 'loadAudio').mockImplementation(async () => { entered.resolve(); return gate.promise; });
    const record = { ...s.record(), beatmap: s.deps.beatmap.data };
    const building = buildCloudBundle(record, s.deps.assetStore); await entered.promise;
    s.deps.beatmap.setMetadataField('title', 'after'); gate.resolve(null);
    const bundle = await building;
    expect(bundle.manifest.project.beatmap.metadata.title).toBe('before');
    expect(JSON.parse(await bundle.manifestBlob.text()).project.beatmap.metadata.title).toBe('before');
  });

  it('新缓存时间戳严格递增，不能被同毫秒的旧上传标记为已同步', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    const s = setup(); const first = await s.ops.cacheNowRef.current(); const second = await s.ops.cacheNowRef.current();
    expect(second!.updatedAt).toBeGreaterThan(first!.updatedAt);
    await s.deps.projectStore.markCloudSynced('p1', first!.updatedAt);
    expect((await s.deps.projectStore.load('p1'))?.cloudSyncedAt).toBeUndefined();
  });
});

describe('云端历史的原子本机恢复', () => {
  it('写入失败不删除旧音频、不覆盖记录／快照／最近打开指针', async () => {
    const s = setup(), record = s.record();
    await s.deps.projectStore.save(record); await s.deps.projectStore.saveSnapshot(record);
    await s.deps.assetStore.saveAudio('p1', 'old.mp3', new Blob(['old']));
    await s.deps.projectStore.touch('other');
    const broken = structuredClone(record); broken.beatmap.metadata.title = (() => 'uncloneable') as never;
    const restored: RestoredFile = { record: broken, audio: { filename: 'new.mp3', blob: new Blob(['new']) }, background: null, backgroundFiles: [], embeddedSamples: [], difficulties: [], extraFiles: [] };
    await expect(writeRestoredFile(s.deps.projectStore, s.deps.assetStore, restored)).rejects.toThrow();
    expect(await (await s.deps.assetStore.loadAudio('p1'))?.blob.text()).toBe('old');
    expect((await s.deps.projectStore.load('p1'))?.beatmap.metadata.title).toBe('before');
    expect((await s.deps.projectStore.loadSnapshot('p1'))?.beatmap.metadata.title).toBe('before');
    expect(await s.backend.getMeta('lastOpenedProjectId')).toBe('other');
  });
});
