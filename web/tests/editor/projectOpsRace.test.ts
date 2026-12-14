import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { useStore } from '@/store';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { TrackPlayer } from '@/editor/audio/trackPlayer';
import { EditorHistory } from '@/editor/history/history';
import { EditorSelection } from '@/editor/core/selection';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { TimelineViewport } from '@/editor/timeline/viewport';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore, type StoredProject } from '@/editor/persistence/localStore';
import { useProjectOps, type ProjectOpsDeps } from '@/editor/useProjectOps';
import type { CloudApi, CloudSaveList } from '@/editor/cloud/cloudApi';
import type { StoredDifficulty } from '@/editor/beatmap/difficultySet';
import { SetMetadataFieldCommand } from '@/editor/history/commands';

// 云端打包 / 上传换成可控的挂起 Promise，用于模拟「上传进行中」。
const upload = vi.hoisted(() => ({ pending: [] as (() => void)[] }));
vi.mock('@/editor/cloud/cloudBundle', async (original) => ({
  ...(await original<typeof import('@/editor/cloud/cloudBundle')>()),
  buildCloudBundle: vi.fn(async () => ({})),
  uploadCloudBundle: vi.fn(() => new Promise((resolve) => upload.pending.push(() => resolve({ unchanged: false })))),
}));

const data = (version: string) => { const d = createEmptyBeatmapData(); d.metadata.version = version; return d; };
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
function setup(overrides: Partial<ProjectOpsDeps> = {}) {
  const backend = createMemoryBackend(); const projectStore = new EditorProjectStore(backend); const assetStore = new ProjectAssetStore(backend);
  const beatmap = new EditorBeatmap(data('Original')); const history = new EditorHistory(beatmap);
  const busy = { current: false };
  const deps: ProjectOpsDeps = {
    beatmap, history, player: new TrackPlayer(), derived: new EditorDerivedState(beatmap), selection: new EditorSelection(beatmap), viewport: new TimelineViewport(), projectStore, assetStore,
    isImporting: () => busy.current, cloudApi: {} as CloudApi, getUser: () => null,
    projectIdRef: { current: 'p1' }, createdAtRef: { current: 1 }, sampleMapRef: { current: {} }, embeddedNamesRef: { current: [] }, extraFilesRef: { current: [] },
    difficultySetRef: { current: { currentId: 'd1', entries: [{ id: 'd1', version: 'Original', mode: 0, objectCount: 0, filename: 'a.osu' }, { id: 'd2', version: 'Old target', mode: 0, objectCount: 0, filename: 'b.osu' }] } },
    setDifficultySet: vi.fn(), setDirty: vi.fn(), setDivisor: vi.fn(), setZoom: vi.fn(), setTime: vi.fn(), setTrackName: vi.fn(), trackName: null,
    setLastSavedAt: vi.fn(), setCurrentProjectId: vi.fn(), setNotice: vi.fn(), setCloudBusy: vi.fn(), setCloudSaves: vi.fn(), setCloudError: vi.fn(),
    clearEmbeddedSamples: vi.fn(), addEmbeddedSample: vi.fn(), setBackgroundBlob: vi.fn(), clearTimingMarks: vi.fn(),
    ...overrides,
  };
  let ops!: ReturnType<typeof useProjectOps>;
  // 一次 SSR 捕获操作入口，方便对真实内存存储注入延迟响应。
  // eslint-disable-next-line react-hooks/globals
  function Harness() { ops = useProjectOps(deps); return null; }
  renderToString(createElement(Harness));
  return { ops, deps, busy };
}
describe('链接导入与既有文件操作的异步归属', () => {
  it.each(['edit', 'account', 'leave'])('aborts an in-flight cloud restore when its editor context changes (%s)', async (reason) => {
    const entered = deferred<AbortSignal>();
    const api = { getSave: vi.fn((_id: string, signal: AbortSignal) => {
      entered.resolve(signal);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    }) } as unknown as CloudApi;
    const previous = useStore.getState();
    const s = setup({ cloudApi: api });
    useStore.setState({ view: 'editor', user: null });
    try {
      const opening = s.ops.doOpenCloudSave('version');
      const signal = await entered.promise;
      if (reason === 'edit') s.deps.history.markUnsaved();
      if (reason === 'account') useStore.setState({ user: { id: 2 } as never });
      if (reason === 'leave') useStore.setState({ view: 'library' });
      expect(signal.aborted).toBe(true);
      await opening;
      expect(s.deps.setCurrentProjectId).not.toHaveBeenCalled();
      expect(s.deps.setCloudBusy).toHaveBeenLastCalledWith(null);
    } finally {
      useStore.setState({ view: previous.view, user: previous.user });
      s.deps.player.dispose(); s.deps.derived.dispose();
    }
  });
  it('上传期间的新编辑不会获得旧版本的云端成功回执', async () => {
    const onSaveStatus = vi.fn();
    const s = setup({ onSaveStatus, getUser: () => ({ id: 7, osu_id: 77 }) as never, cloudApi: { listSaves: vi.fn().mockResolvedValue({ saves: [] }) } as unknown as CloudApi });
    s.deps.beatmap.controlPoints.add({ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 });
    const revision = s.deps.history.revision, pending = s.ops.saveCloudNowRef.current(); await settle();
    s.deps.history.execute(new SetMetadataFieldCommand('title', s.deps.beatmap.data.metadata.title, 'new edit'));
    upload.pending.shift()!(); await pending;
    expect(onSaveStatus.mock.calls.find(([p]) => p.cloud && !p.cloud.pending)?.[0].cloud).toMatchObject({ userId: 7, revision });
    expect(s.deps.history.revision).not.toBe(revision); expect(s.deps.history.dirty).toBe(true);
    s.deps.player.dispose(); s.deps.derived.dispose();
  });
  it('Ctrl+S 本地保存不自动上传云端，桌面端调用 saveLocalFolder 并绑定目录名', async () => {
    const saveLocalFolder = vi.fn(async () => ({
      folderName: '123 Artist - Title',
      folderPath: 'C:/HitsoundBox/Songs/123 Artist - Title',
      writtenFiles: 3,
      skippedCount: 0,
    }));
    const s = setup({
      getUser: () => ({ id: 7, osu_id: 77 }) as never,
      cloudApi: { listSaves: vi.fn().mockResolvedValue({ saves: [] }) } as unknown as CloudApi,
      saveLocalFolder,
    });
    s.deps.beatmap.controlPoints.add({ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 });
    expect(await s.ops.saveNowRef.current()).toBe(true);
    expect(upload.pending).toHaveLength(0);
    expect(saveLocalFolder).toHaveBeenCalledTimes(1);
    expect(saveLocalFolder).toHaveBeenCalledWith(expect.objectContaining({ existingFolderName: null }));
    expect((await s.deps.projectStore.load('p1'))?.localFolderName).toBe('123 Artist - Title');
    // Second Ctrl+S passes the bound existingFolderName
    expect(await s.ops.saveNowRef.current()).toBe(true);
    expect(saveLocalFolder).toHaveBeenLastCalledWith(expect.objectContaining({ existingFolderName: '123 Artist - Title' }));
    s.deps.player.dispose(); s.deps.derived.dispose();
  });
  it('本机写入失败有独立错误回执，不标记保存成功', async () => {
    const onSaveStatus = vi.fn(), s = setup({ onSaveStatus });
    s.deps.beatmap.controlPoints.add({ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 });
    vi.spyOn(s.deps.projectStore, 'save').mockRejectedValue(new Error('storage full'));
    expect(await s.ops.saveNowRef.current()).toBe(false);
    expect(onSaveStatus).toHaveBeenCalledWith(expect.objectContaining({ local: expect.objectContaining({ error: expect.stringContaining('storage full') }) }));
    expect(s.deps.setLastSavedAt).not.toHaveBeenCalled();
    s.deps.player.dispose(); s.deps.derived.dispose();
  });
  it('云端记录旧账号响应不能让新账号获得旧文件的书签入口', async () => {
    let user = { id: 1, osu_id: 11, username: 'one' };
    const old = deferred<CloudSaveList>();
    const current = { saves: [], usedBytes: 0, capBytes: 100 };
    const s = setup({ getUser: () => user as never, cloudApi: { listSaves: vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(current) } as unknown as CloudApi });
    const pending = s.ops.refreshCloudSaves();
    user = { id: 2, osu_id: 22, username: 'two' };
    await s.ops.refreshCloudSaves();
    old.resolve({ ...current, usedBytes: 90 }); await pending;
    expect(s.deps.setCloudSaves).toHaveBeenCalledTimes(1);
    expect(s.deps.setCloudSaves).toHaveBeenLastCalledWith(current);
  });
  it('同账号较早刷新不能覆盖刚完成的新记录列表', async () => {
    const old = deferred<CloudSaveList>();
    const current = { saves: [], usedBytes: 10, capBytes: 100 };
    const s = setup({ getUser: () => ({ id: 1, osu_id: 11 }) as never, cloudApi: { listSaves: vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(current) } as unknown as CloudApi });
    const pending = s.ops.refreshCloudSaves(); await s.ops.refreshCloudSaves();
    old.resolve({ ...current, usedBytes: 1 }); await pending;
    expect(s.deps.setCloudSaves).toHaveBeenCalledTimes(1);
    expect(s.deps.setCloudSaves).toHaveBeenLastCalledWith(current);
  });
  it('文件分页追加去重、失败保留旧页，并在切账号后丢弃旧分页游标', async () => {
    let user = { id: 1, osu_id: 11 };
    const summary = (id: string) => ({ id, fileKey: id, name: id, size: 1, createdAt: 1 });
    const list = vi.fn().mockResolvedValueOnce({ saves: [summary('a')], nextCursor: '100:10' })
      .mockRejectedValueOnce(new Error('断网')).mockResolvedValueOnce({ saves: [summary('a'), summary('b')], nextCursor: '100:5' });
    const s = setup({ getUser: () => user as never, cloudApi: { listSaves: list } as unknown as CloudApi });
    await s.ops.refreshCloudSaves(); await s.ops.loadMoreCloudSaves();
    expect(s.deps.setCloudSaves).toHaveBeenCalledTimes(1); expect(s.deps.setCloudError).toHaveBeenLastCalledWith('断网');
    await s.ops.loadMoreCloudSaves(); expect(s.deps.setCloudSaves).toHaveBeenLastCalledWith(expect.objectContaining({ saves: [summary('a'), summary('b')] }));
    user = { id: 2, osu_id: 22 }; await s.ops.loadMoreCloudSaves(); expect(list).toHaveBeenCalledTimes(3);
    list.mockResolvedValueOnce({ saves: [summary('new')], nextCursor: null }); await s.ops.refreshCloudSaves();
    expect(s.deps.setCloudSaves).toHaveBeenLastCalledWith(expect.objectContaining({ saves: [summary('new')] }));
    expect(list).toHaveBeenLastCalledWith({ files: true, currentFileKey: 'p1' });
  });

  it('加载期间禁止切难度与保存，不影响普通下载阶段', async () => {
    const s = setup(); s.busy.current = true;
    const reads = vi.spyOn(s.deps.assetStore, 'loadDifficulty');
    await s.ops.doSwitchDifficulty('d2'); expect(reads).not.toHaveBeenCalled();
    expect(await s.ops.saveNowRef.current()).toBe(false); expect(await s.deps.projectStore.listAll()).toEqual([]);
  });
  it('旧难度读取晚于新谱面加载返回时，不会替换当前新谱面', async () => {
    const s = setup(); const d = deferred<StoredDifficulty | null>();
    vi.spyOn(s.deps.assetStore, 'loadDifficulty').mockImplementation(() => d.promise);
    const p = s.ops.doSwitchDifficulty('d2'); await settle();
    s.deps.projectIdRef.current = 'new'; s.deps.beatmap.replaceData(data('New imported'));
    d.resolve({ kind: 'beatmap', beatmap: data('Old target'), formatVersion: 14, sampleMap: {} }); await p;
    expect(s.deps.beatmap.data.metadata.version).toBe('New imported'); expect(s.deps.setDifficultySet).not.toHaveBeenCalled();
  });
  it('切难度等待期间继续编辑时取消应用，保留当前修改和撤销历史', async () => {
    const s = setup(), target = deferred<StoredDifficulty | null>();
    vi.spyOn(s.deps.assetStore, 'loadDifficulty').mockReturnValue(target.promise);
    const pending = s.ops.doSwitchDifficulty('d2'); await settle();
    s.deps.history.execute(new SetMetadataFieldCommand('title', s.deps.beatmap.data.metadata.title, '等待期间的修改'));
    target.resolve({ kind: 'beatmap', beatmap: data('Target'), formatVersion: 14, sampleMap: {} }); await pending;
    expect(s.deps.beatmap.data.metadata.title).toBe('等待期间的修改');
    expect(s.deps.history.canUndo).toBe(true); expect(s.deps.setDifficultySet).not.toHaveBeenCalled();
  });
  it('恢复音频未完成时切难度缓存仍保留完整内嵌样本清单', async () => {
    const names = { current: [] as string[] }, decoding = deferred<void>();
    const s = setup({ embeddedNamesRef: names, clearEmbeddedSamples: (list = []) => { names.current = [...list]; }, addEmbeddedSample: name => { if (!names.current.includes(name)) names.current.push(name); } });
    await s.deps.assetStore.saveAudio('p1', 'audio.wav', new Blob(['audio']));
    await s.deps.assetStore.saveEmbeddedSample('p1', 'normal-hitnormal.wav', new Blob(['sample']));
    await s.deps.assetStore.saveDifficulty('p1', 'd2', { kind: 'beatmap', beatmap: data('Target'), formatVersion: 14, sampleMap: {} });
    vi.spyOn(s.deps.player, 'load').mockReturnValue(decoding.promise);
    const record: StoredProject = { id: 'p1', version: 1, name: 'samples', beatmap: data('Original'), formatVersion: 14, sampleMap: {}, audioRef: { filename: 'audio.wav' }, embeddedSamples: ['normal-hitnormal.wav'], difficultySet: s.deps.difficultySetRef.current, createdAt: 1, updatedAt: 1 };
    await s.ops.applyProject(record); await settle(); await s.ops.doSwitchDifficulty('d2'); await settle();
    expect((await s.deps.projectStore.load('p1'))?.embeddedSamples).toEqual(record.embeddedSamples);
    decoding.resolve(); await settle();
    expect(names.current).toEqual(record.embeddedSamples);
  });
  it('旧文件背景读取晚到，不会写到新文件上', async () => {
    const s = setup(); const d = deferred<{ filename: string; blob: Blob } | null>();
    vi.spyOn(s.deps.assetStore, 'loadBackgroundFile').mockImplementation(() => d.promise);
    const old = data('Old'); old.events.background = 'old.jpg';
    const record: StoredProject = { id: 'p1', version: 1, name: 'old', beatmap: old, formatVersion: 14, sampleMap: {}, audioRef: null, embeddedSamples: [], difficultySet: null, createdAt: 1, updatedAt: 1 };
    const p = s.ops.applyProject(record); await settle();
    s.deps.projectIdRef.current = 'new'; s.deps.beatmap.replaceData(data('New imported'));
    d.resolve({ filename: 'old.jpg', blob: new Blob(['old']) }); await p;
    expect(s.deps.setBackgroundBlob).toHaveBeenCalledTimes(1); expect(s.deps.setBackgroundBlob).toHaveBeenCalledWith(null);
    expect(s.deps.beatmap.data.metadata.version).toBe('New imported');
  });
  it('上传进行中再次保存返回 false（离开弹窗不得提前离开），第一次上传完成后才返回 true', async () => {
    const s = setup({
      getUser: () => ({ id: 1, osu_id: 1, username: 'u' }) as never,
      cloudApi: { listSaves: vi.fn(async () => ({ saves: [] })) } as unknown as CloudApi,
    });
    s.deps.beatmap.data.timingPoints.push({ time: 0, beatLength: 500, meter: 4, sampleSet: 1, sampleIndex: 0, volume: 100, uninherited: true, effects: 0 } as never);
    const first = s.ops.saveCloudNowRef.current();
    for (let i = 0; i < 20 && upload.pending.length === 0; i++) await settle();
    expect(upload.pending).toHaveLength(1);
    expect(await s.ops.saveCloudNowRef.current()).toBe(false);
    upload.pending.shift()!();
    expect(await first).toBe(true);
  });
});
