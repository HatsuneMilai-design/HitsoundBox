import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { draftFromBeatmap } from '@/editor/beatmap/songSetup';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore } from '@/editor/persistence/localStore';
import { useProjectOps, type ProjectOpsDeps } from '@/editor/useProjectOps';
import { strToU8, zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { saveLocalBeatmapFolder } from '@/desktop/tauriApi';
import { bindWrittenSourceNames, bindSourceOsuNames, sourceSaveNames } from '@/editor/beatmap/difficultySet';
import { buildBeatmapFiles } from '@/editor/export/oszExport';
import { osuExportFilename } from '@/editor/export/osuWriter';
import { importOsz, unzipOsz } from '@/editor/import/oszImport';

vi.mock('@tauri-apps/api/core', async importOriginal => ({ ...await importOriginal(), invoke: vi.fn() }));

it('preserves the imported filename even when metadata would target a different audio difficulty', async () => {
  const original = '原始 + Hard.osu';
  const { data, difficultySet } = await importOsz(unzipOsz(zipSync({
    [original]: strToU8('osu file format v14\n[General]\nAudioFilename:a.mp3\nMode:0\n[Metadata]\nTitle:Song\nArtist:A\nCreator:M\nVersion:Hard\n'),
  })));
  bindSourceOsuNames(difficultySet);
  data.metadata.version = 'Other';
  const unrelated = osuExportFilename(data.metadata);
  difficultySet.entries[0].filename = unrelated;
  difficultySet.entries.push({ ...difficultySet.entries[0], id: 'new', sourceOsuFilename: undefined });
  const sourceOsuNames = sourceSaveNames(difficultySet, []);
  expect(sourceOsuNames).toEqual([original]);
  expect(sourceSaveNames(difficultySet, [{ id: 'new' }])).toEqual([original, undefined]);
  const built = await buildBeatmapFiles({ beatmap: data, sampleMap: {}, fetchSample: vi.fn(), sourceOsuNames });
  expect(Object.keys(built.files)).toEqual([original]);
  expect(built.files[unrelated]).toBeUndefined();
});

it('passes only explicitly imported names in the binary source save request', async () => {
  const originals = ['难度 A+.osu', 'B.osu'];
  vi.mocked(invoke).mockResolvedValueOnce({
    folderName: 'Set', folderPath: 'D:/Songs/Set', rootPath: 'D:/Songs', writtenFiles: originals.length,
  });
  await saveLocalBeatmapFolder(new Uint8Array([1]), 'Song', null, 'D:/Songs/Set', originals, { sourceGeneration: 41 });
  expect(invoke).toHaveBeenCalledWith('save_local_beatmap_folder_cmd', expect.any(Uint8Array), {
    headers: expect.objectContaining({
      'x-hsb-source-osu-names': encodeURIComponent(JSON.stringify(originals)),
      'x-hsb-source-generation': '41',
    }),
  });
});

it('binds only committed export names by difficulty ID and reuses them on the next source save', async () => {
  const { data, difficultySet } = await importOsz(unzipOsz(zipSync({
    'old.osu': strToU8('osu file format v14\n[General]\nAudioFilename:a.mp3\nMode:0\n[Metadata]\nTitle:Song\nArtist:A\nCreator:M\nVersion:Hard\n'),
  })));
  bindSourceOsuNames(difficultySet);
  const original = difficultySet.entries[0];
  for (const id of ['new', 'skipped', 'sibling']) {
    difficultySet.entries.push({ ...original, id, sourceOsuFilename: undefined });
  }
  difficultySet.currentId = 'new';
  const siblings = [{ id: 'sibling' }, { id: original.id }];
  const build = (set: typeof difficultySet) => buildBeatmapFiles({
    beatmap: data, sampleMap: {}, fetchSample: vi.fn(), sourceOsuNames: sourceSaveNames(set, siblings),
    otherDifficulties: siblings.map(() => ({ kind: 'beatmap', beatmap: data, sampleMap: {} })),
  });
  const first = await build(difficultySet);
  const names = Object.keys(first.files);
  expect(names).toHaveLength(3);
  const ids = ['new', 'sibling', original.id];
  const partial = bindWrittenSourceNames(difficultySet, ids, first.osuNames, [names[1], 'extra.osu']);
  expect(sourceSaveNames(partial, siblings)).toEqual([undefined, names[1], 'old.osu']);
  const saved = bindWrittenSourceNames(difficultySet, ids, first.osuNames, [...names].reverse());
  expect(saved.entries.find(e => e.id === 'skipped')?.sourceOsuFilename).toBeUndefined();
  expect(sourceSaveNames(saved, siblings)).toEqual(names);
  data.metadata.title = 'changed';
  expect(Object.keys((await build(saved)).files)).toEqual(names);
});

function projectHarness(saveLocalFolder: ProjectOpsDeps['saveLocalFolder']) {
  const backend = createMemoryBackend();
  const projectStore = new EditorProjectStore(backend);
  const difficultySetRef: ProjectOpsDeps['difficultySetRef'] = { current: {
    currentId: 'n', entries: [{ id: 'n', filename: 'candidate.osu', version: 'N', objectCount: 0, mode: 0 }],
  } };
  const chooseLocalSaveTarget = vi.fn<NonNullable<ProjectOpsDeps['chooseLocalSaveTarget']>>()
    .mockResolvedValue({ target: 'source', dontRemindThisMap: true });
  const deps = {
    difficultySetRef, setDifficultySet: (set: typeof difficultySetRef.current) => { difficultySetRef.current = set; },
    projectStore, assetStore: new ProjectAssetStore(backend), saveLocalFolder,
    chooseLocalSaveTarget, setTrackName: vi.fn(), clearEmbeddedSamples: vi.fn(), setBackgroundBlob: vi.fn(),
    beatmap: new EditorBeatmap(createEmptyBeatmapData()), getUser: () => null,
    projectIdRef: { current: 'p' }, createdAtRef: { current: 1 }, sampleMapRef: { current: {} },
    extraFilesRef: { current: [] }, embeddedNamesRef: { current: [] },
    history: { revision: 1, clear: vi.fn(), markSaved: vi.fn(), markUnsaved: vi.fn() }, selection: { clear: vi.fn() },
    derived: { formatVersion: 14, setFormatVersion: vi.fn() }, viewport: { loadTimelineZoom: vi.fn(), visibleDuration: 5000 },
    player: { unload: vi.fn(), clock: { pause: vi.fn(), seek: vi.fn() } }, setTime: vi.fn(), setZoom: vi.fn(), clearTimingMarks: vi.fn(),
    setDivisor: vi.fn(), setDirty: vi.fn(), setLastSavedAt: vi.fn(), setCurrentProjectId: vi.fn(), setNotice: vi.fn(),
  } as unknown as ProjectOpsDeps;
  let ops!: ReturnType<typeof useProjectOps>;
  function Harness() { ops = useProjectOps(deps); return null; }
  renderToString(createElement(Harness));
  const data = createEmptyBeatmapData();
  data.timingPoints.push({ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 80, uninherited: true, effects: 0 });
  return { ops, data, difficultySetRef, projectStore, chooseLocalSaveTarget };
}

const saved = { folderName: 'map', folderPath: 'D:/map', writtenFiles: 1, skippedCount: 0 };
it('keeps a restored source path for audio but saves to the client without prompting', async () => {
  const save = vi.fn<NonNullable<ProjectOpsDeps['saveLocalFolder']>>().mockResolvedValue(saved);
  const { ops, data, projectStore, chooseLocalSaveTarget } = projectHarness(save);
  ops.applyBeatmapData(data, 14);
  await ops.cacheNowRef.current();
  const record = (await projectStore.load('p'))!;
  await ops.applyProject({ ...record, localSourceFolder: 'D:/previous-session' });
  expect(ops.getLocalAudioFolderPath()).toBe('D:/previous-session');
  expect(await ops.saveNowRef.current()).toBe(true);
  expect(chooseLocalSaveTarget).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ target: 'client' }));
});

it.each([true, false])('prompts again after source save failure (previously remembered=%s)', async remembered => {
  const save = vi.fn<NonNullable<ProjectOpsDeps['saveLocalFolder']>>().mockResolvedValue(saved);
  const { ops, data, chooseLocalSaveTarget } = projectHarness(save);
  ops.applyBeatmapData(data, 14, { localSourceFolder: 'D:/approved', sourceGeneration: 11 });
  if (remembered) expect(await ops.saveNowRef.current()).toBe(true);
  save.mockRejectedValueOnce(new Error('approval revoked'));
  expect(await ops.saveNowRef.current()).toBe(false);
  expect(chooseLocalSaveTarget).toHaveBeenCalledOnce();
  expect(await ops.saveNowRef.current()).toBe(true);
  expect(chooseLocalSaveTarget).toHaveBeenCalledTimes(2);
});

it('keeps the active difficulty and binds the source receipt while native saving blocks mutations', async () => {
  let start!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const release = new Promise<void>(resolve => { resume = resolve; });
  const { ops, data, difficultySetRef, projectStore } = projectHarness(async ({ target }) => {
    if (target !== 'source') throw new Error('expected source target');
    start();
    await release;
    return { ...saved, sourceReceipt: { ids: ['n'], osuNames: ['actual.osu'], writtenOsuNames: ['actual.osu'] } };
  });
  data.metadata.version = 'N';
  difficultySetRef.current!.entries.push({ id: 'b', version: 'B', mode: 0, filename: 'b.osu', objectCount: 0 });
  ops.applyBeatmapData(data, 14, { localSourceFolder: 'D:/map', sourceGeneration: 10 });
  const saving = ops.saveNowRef.current();
  await started;
  const draft = draftFromBeatmap(data, 'edit');
  const busy = { ok: false, error: '上一次保存还未完成，请稍候重试' };
  expect.soft(await ops.doApplySongSetup({ ...draft, title: 'Changed' })).toEqual(busy);
  expect.soft(await ops.doDeleteDifficulty('b')).toEqual(busy);
  expect.soft(await ops.doCreateDifficulty({ ...draft, version: 'New' }, 'empty')).toEqual(busy);
  resume();
  expect.soft(await saving).toBe(true);
  expect.soft(difficultySetRef.current?.currentId).toBe('n');
  expect.soft(difficultySetRef.current?.entries.map(e => e.id)).toEqual(['n', 'b']);
  for (const set of [difficultySetRef.current, (await projectStore.load('p'))?.difficultySet,
    (await projectStore.loadSnapshot('p'))?.difficultySet]) {
    expect.soft(set?.entries.find(e => e.id === 'n')?.sourceOsuFilename).toBe('actual.osu');
  }
});

it.each(['source', 'client'] as const)('keeps a newly opened project active during a late %s binding', async target => {
  const save = vi.fn<NonNullable<ProjectOpsDeps['saveLocalFolder']>>();
  const { ops, data, projectStore } = projectHarness(save);
  ops.applyBeatmapData(data, 14, target === 'source' ? { localSourceFolder: 'D:/map', sourceGeneration: 10 } : {});
  save.mockImplementationOnce(async ({ record }) => {
    const openImported = async () => {
      const imported = { ...record, id: 'imported', localSourceFolder: undefined };
      await projectStore.save(imported);
      await ops.applyProject(imported);
    };
    if (target === 'source') {
      await openImported();
      return { ...saved, sourceReceipt: { ids: ['n'], osuNames: ['actual.osu'], writtenOsuNames: ['actual.osu'] } };
    }
    // Switch after the client binding is queued, while it reads the latest record.
    const load = projectStore.load.bind(projectStore);
    vi.spyOn(projectStore, 'load').mockImplementationOnce(async id => {
      await openImported();
      return load(id);
    });
    return saved;
  });

  expect(await ops.saveNowRef.current()).toBe(false);
  const old = await projectStore.load('p');
  if (target === 'source') {
    expect(old?.difficultySet?.entries[0].sourceOsuFilename).toBe('actual.osu');
    expect((await projectStore.loadSnapshot('p'))?.difficultySet?.entries[0].sourceOsuFilename).toBe('actual.osu');
  } else {
    expect(old?.localFolderPath).toBe(saved.folderPath);
  }
  expect(await projectStore.lastOpenedId()).toBe('imported');
});

it('blocks mutations during source target selection and releases the lock on cancellation', async () => {
  const { ops, data, chooseLocalSaveTarget } = projectHarness(vi.fn().mockResolvedValue(saved));
  ops.applyBeatmapData(data, 14, { localSourceFolder: 'D:/map', sourceGeneration: 10 });
  chooseLocalSaveTarget.mockResolvedValueOnce(null);
  const saving = ops.saveNowRef.current();
  expect.soft(await ops.doDeleteDifficulty('n')).toEqual({ ok: false, error: '上一次保存还未完成，请稍候重试' });
  expect(await saving).toBe(false);
  expect(await ops.saveNowRef.current()).toBe(true);
});

it('refuses a source save before prompting when a difficulty switch is active', async () => {
  const { ops, data, chooseLocalSaveTarget } = projectHarness(vi.fn().mockResolvedValue(saved));
  ops.applyBeatmapData(data, 14, { localSourceFolder: 'D:/map', sourceGeneration: 10 });
  const switching = ops.doSwitchDifficulty('other');
  expect(await ops.saveNowRef.current()).toBe(false);
  await switching;
  expect(chooseLocalSaveTarget).not.toHaveBeenCalled();
});

it('persists the first committed name in the live set, local cache and save point before resaving', async () => {
  const submitted: (string | undefined)[][] = [];
  const saveLocalFolder: ProjectOpsDeps['saveLocalFolder'] = async ({ record }) => {
    submitted.push(sourceSaveNames(record.difficultySet ?? null, []));
    return { folderName: 'map', folderPath: 'D:/map', writtenFiles: 1, skippedCount: 0,
      sourceReceipt: { ids: ['n'], osuNames: ['actual.osu'], writtenOsuNames: ['actual.osu'] } };
  };
  const { ops, data, difficultySetRef, projectStore } = projectHarness(saveLocalFolder);
  ops.applyBeatmapData(data, 14, { localSourceFolder: 'D:/map', sourceGeneration: 10 });
  expect(await ops.saveNowRef.current()).toBe(true);
  for (const set of [difficultySetRef.current, (await projectStore.load('p'))?.difficultySet, (await projectStore.loadSnapshot('p'))?.difficultySet]) {
    expect.soft(set?.entries[0].sourceOsuFilename).toBe('actual.osu');
  }
  expect(await ops.saveNowRef.current()).toBe(true);
  expect(submitted).toEqual([[undefined], ['actual.osu']]);
});

it('saves with the generation held by the open project even after another import of the same path', async () => {
  const save = vi.fn<NonNullable<ProjectOpsDeps['saveLocalFolder']>>().mockResolvedValue(saved);
  const first = projectHarness(save), second = projectHarness(save);
  const localSourceFolder = 'D:/Songs/same';
  first.ops.applyBeatmapData(first.data, 14, { localSourceFolder, sourceGeneration: 41 });
  second.ops.applyBeatmapData(second.data, 14, { localSourceFolder, sourceGeneration: 42 });
  expect(await first.ops.saveNowRef.current()).toBe(true);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ target: 'source', sourceGeneration: 41 }));
  expect(await second.ops.saveNowRef.current()).toBe(true);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ target: 'source', sourceGeneration: 42 }));
  const cached = (await first.projectStore.load('p'))!;
  await first.ops.applyProject({ ...cached, id: 'unrelated' });
  expect(await first.ops.saveNowRef.current()).toBe(true);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ target: 'client' }));
});

it('never sends a source write without a valid import generation', async () => {
  vi.mocked(invoke).mockClear();
  await expect(saveLocalBeatmapFolder(new Uint8Array([1]), 'Song', null, 'D:/Songs/Set', ['A.osu'])).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});
