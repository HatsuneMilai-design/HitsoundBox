import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { draftFromBeatmap } from '@/editor/beatmap/songSetup';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { EditorSelection } from '@/editor/core/selection';
import { AddTimingPointCommand, RemoveTimingPointCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore } from '@/editor/persistence/localStore';
import { useProjectOps, type ProjectOpsDeps, canKeepLocal } from '@/editor/useProjectOps';

function harness(overrides: Partial<ProjectOpsDeps> = {}) {
  const backend = createMemoryBackend();
  const projectStore = new EditorProjectStore(backend);
  const assetStore = new ProjectAssetStore(backend);
  const difficultySetRef: ProjectOpsDeps['difficultySetRef'] = { current: { currentId: 'a',
    entries: ['a','b','c'].map(id => ({ id, filename: id + '.osu', version: id.toUpperCase(), objectCount: 0, mode: 0 })) } };
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  beatmap.data.metadata.version = 'A';
  beatmap.addTimingPoint({ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 80, uninherited: true, effects: 0 });
  const history = new EditorHistory(beatmap);
  const deps = {
    difficultySetRef, setDifficultySet: (set: typeof difficultySetRef.current) => { difficultySetRef.current = set; },
    projectStore, assetStore, setTrackName: vi.fn(), setBackgroundBlob: vi.fn(),
    beatmap, getUser: () => null, projectIdRef: { current: 'p' }, createdAtRef: { current: 1 }, sampleMapRef: { current: {} },
    extraFilesRef: { current: [] }, embeddedNamesRef: { current: [] }, history, selection: new EditorSelection(beatmap),
    derived: { formatVersion: 14, setFormatVersion: vi.fn() }, viewport: { loadTimelineZoom: vi.fn(), visibleDuration: 5000, setVisibleMs: vi.fn() },
    player: { unload: vi.fn(), loadBuffer: vi.fn(), clock: { currentTime: 125, pause: vi.fn(), seek: vi.fn() } }, setTime: vi.fn(), setZoom: vi.fn(),
    clearTimingMarks: vi.fn(), setDivisor: vi.fn(), setDirty: vi.fn(), setLastSavedAt: vi.fn(), setCurrentProjectId: vi.fn(),
    setNotice: vi.fn(), ...overrides,
  } as unknown as ProjectOpsDeps;
  const capture = vi.fn<(value: ReturnType<typeof useProjectOps>) => void>();
  function Harness() { capture(useProjectOps(deps)); return null; }
  renderToString(createElement(Harness));
  const ops = capture.mock.calls[0][0];
  const draft = { ...draftFromBeatmap(beatmap.data, 'edit'), title: 'Changed' };
  return { ops, deps, draft, assetStore, projectStore, beatmap, history, difficultySetRef };
}

it('requires a MIDI flush even for an empty beatmap and handles rejection', async () => {
  expect(await canKeepLocal(Promise.resolve({}), Promise.resolve(false), true)).toBe(false);
  expect(await canKeepLocal(Promise.resolve(null), Promise.reject(new Error('MIDI')), false)).toBe(false);
  expect(await canKeepLocal(Promise.resolve(null), Promise.resolve(true), true)).toBe(false);
  expect(await canKeepLocal(Promise.resolve(null), Promise.resolve(true), false)).toBe(true);
  expect(await canKeepLocal(Promise.resolve({}), Promise.resolve(true), true)).toBe(true);
});

async function seeded() {
  const h = harness();
  for (const id of ['b','c']) await h.assetStore.saveDifficulty('p', id, {
    kind: 'beatmap', beatmap: structuredClone(h.beatmap.data), formatVersion: 14, sampleMap: {},
  });
  await h.assetStore.saveAudio('p', 'before.ogg', new Blob(['before']));
  return h;
}

it.each(['edit', 'create', 'audio', 'partial'])('rolls back siblings and reports partial writes (%s)', async mode => {
  const { ops, deps, draft, assetStore, beatmap, history } = await seeded();
  const before = await assetStore.loadDifficulty('p', 'b');
  const save = assetStore.saveDifficulty.bind(assetStore);
  let failed = false;
  vi.spyOn(assetStore, 'saveDifficulty').mockImplementation(async (pid, id, data) => {
    if (id === 'c' || (failed && mode === 'partial')) { failed = true; throw new Error('disk'); }
    await save(pid, id, data);
  });
  const result = mode === 'audio'
    ? await ops.replaceMainAudio('p', 'new.ogg', new Blob(), {} as AudioBuffer)
    : mode === 'create' ? await ops.doCreateDifficulty({ ...draft, version: 'New' }, 'empty') : await ops.doApplySongSetup(draft);
  expect(result.ok).toBe(false);
  expect(failed).toBe(true);
  expect(beatmap.data.metadata.title).not.toBe('Changed');
  expect(beatmap.data.general.audioFilename).not.toBe('new.ogg');
  expect((await assetStore.loadAudio('p'))?.filename).toBe('before.ogg');
  expect(await assetStore.loadDifficulty('p','a')).toBeNull();
  if (mode !== 'partial') expect(await assetStore.loadDifficulty('p','b')).toEqual(before);
  else expect(deps.setDirty).toHaveBeenCalledWith(true);
  expect(history.dirty).toBe(mode === 'partial');
});

it('preflights every sibling before making any changes', async () => {
  const { ops, draft, assetStore } = await seeded();
  await assetStore.deleteDifficulty('p','c');
  const save = vi.spyOn(assetStore, 'saveDifficulty');
  expect((await ops.doApplySongSetup(draft)).ok).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

it('restores audio, model and siblings if loading the prepared player buffer fails', async () => {
  const { ops, deps, assetStore, beatmap, history } = await seeded();
  const before = await assetStore.loadDifficulty('p','b');
  vi.mocked(deps.player.loadBuffer).mockImplementationOnce(() => { throw new Error('player'); });
  expect((await ops.replaceMainAudio('p', 'new.ogg', new Blob(), {} as AudioBuffer)).ok).toBe(false);
  expect((await assetStore.loadAudio('p'))?.filename).toBe('before.ogg');
  expect(beatmap.data.general.audioFilename).toBe('');
  expect(await assetStore.loadDifficulty('p','b')).toEqual(before);
  expect(history.dirty).toBe(false);
});

it('restores original model fields and siblings on a Song Setup setter failure', async () => {
  const { ops, assetStore, beatmap, draft } = await seeded();
  const before = await assetStore.loadDifficulty('p','b');
  vi.spyOn(beatmap, 'setColours').mockImplementationOnce(() => { throw new Error('colours'); });
  expect((await ops.doApplySongSetup(draft)).ok).toBe(false);
  expect(beatmap.data.metadata.title).not.toBe('Changed');
  expect(await assetStore.loadDifficulty('p','b')).toEqual(before);
});

it('reports all unreadable local siblings including rejected reads', async () => {
  const { loadLocalSiblings } = await import('@/editor/useProjectOps');
  const { assetStore, difficultySetRef } = harness();
  vi.spyOn(assetStore,'loadDifficulty').mockRejectedValueOnce(new Error('disk'));
  await expect(loadLocalSiblings(assetStore, 'p', difficultySetRef.current!)).rejects.toThrow(/B.*C/);
});

it('keeps the old baseline until the folder write succeeds and binds the resulting path', async () => {
  const save = vi.fn<NonNullable<ProjectOpsDeps['saveLocalFolder']>>()
    .mockResolvedValue({ folderName: 'map', folderPath: 'D:/map', writtenFiles: 1, skippedCount: 0 });
  const { ops, history, beatmap, projectStore } = harness({ saveLocalFolder: save });
  expect(await ops.saveNowRef.current()).toBe(true);
  const baseline = await projectStore.loadSnapshot('p');
  expect(baseline?.localFolderPath).toBe('D:/map');
  beatmap.setMetadataField('title', 'Changed');
  history.markUnsaved();
  save.mockRejectedValueOnce(new Error('folder failed'));
  expect(await ops.saveNowRef.current()).toBe(false);
  expect(history.dirty).toBe(true);
  expect(await projectStore.loadSnapshot('p')).toEqual(baseline);
  expect(await ops.saveNowRef.current()).toBe(true);
  expect((await projectStore.loadSnapshot('p'))?.beatmap.metadata.title).toBe('Changed');
  expect(history.dirty).toBe(false);
});

it('does not leave a first audio asset when the player rejects its buffer', async () => {
  const { ops, deps, assetStore, history, difficultySetRef } = harness();
  difficultySetRef.current = null;
  vi.mocked(deps.player.loadBuffer).mockImplementationOnce(() => { throw new Error('player'); });
  expect((await ops.replaceMainAudio('p', 'first.ogg', new Blob(), {} as AudioBuffer)).ok).toBe(false);
  expect(await assetStore.loadAudio('p')).toBeNull();
  expect(history.dirty).toBe(false);
});

it('rolls back current and all siblings when writing the new difficulty fails', async () => {
  const { ops, draft, assetStore, difficultySetRef } = await seeded();
  const before = await assetStore.snapshotAllFor('p');
  const save = assetStore.saveDifficulty.bind(assetStore);
  vi.spyOn(assetStore, 'saveDifficulty').mockImplementation(async (pid, id, data) => {
    if (!['a', 'b', 'c'].includes(id)) throw new Error('full');
    await save(pid, id, data);
  });
  expect((await ops.doCreateDifficulty({ ...draft, version: 'New' }, 'empty')).ok).toBe(false);
  expect(difficultySetRef.current?.currentId).toBe('a');
  expect((await assetStore.snapshotAllFor('p')).difficulties).toEqual(before.difficulties);
});

it('commits the replacement to player, current model and siblings together', async () => {
  const { ops, assetStore, beatmap, history } = await seeded();
  expect((await ops.replaceMainAudio('p', 'new.ogg', new Blob(), {} as AudioBuffer)).ok).toBe(true);
  expect((await assetStore.loadAudio('p'))?.filename).toBe('new.ogg');
  expect(beatmap.data.general.audioFilename).toBe('new.ogg');
  expect(await assetStore.loadDifficulty('p', 'b')).toMatchObject({ beatmap: { general: { audioFilename: 'new.ogg' } } });
  expect(history.dirty).toBe(true);
});

it('marks the restored project dirty if new-model application and sibling rollback both fail', async () => {
  const { ops, assetStore, deps, draft, history } = await seeded();
  const save = assetStore.saveDifficulty.bind(assetStore);
  vi.spyOn(assetStore, 'saveDifficulty').mockImplementation(async (pid, id, data) => {
    if (id === 'b' && data.kind === 'beatmap' && data.beatmap.metadata.title !== 'Changed') throw new Error('rollback');
    await save(pid, id, data);
  });
  vi.mocked(deps.derived.setFormatVersion).mockImplementationOnce(() => { throw new Error('model'); });
  const result = await ops.doCreateDifficulty({ ...draft, version: 'New' }, 'empty');
  expect(result.ok).toBe(false);
  expect(history.dirty).toBe(true);
  expect(deps.setDirty).toHaveBeenCalledWith(true);
});

it('reports a failed storage rollback even when a history subscriber always throws', async () => {
  const { ops, assetStore, deps, draft, history } = await seeded();
  const save = assetStore.saveDifficulty.bind(assetStore);
  vi.spyOn(assetStore, 'saveDifficulty').mockImplementation(async (pid, id, data) => {
    if (id === 'c') throw new Error('write failed');
    if (id === 'b' && data.kind === 'beatmap' && data.beatmap.metadata.title !== 'Changed') throw new Error('rollback');
    await save(pid, id, data);
  });
  history.subscribe(() => { throw new Error('subscriber'); });
  const healthy = vi.fn();
  history.subscribe(() => healthy(history.dirty));

  const result = await ops.doApplySongSetup(draft);
  expect(result).toEqual({ ok: false, error: 'write failed（部分修改未能回滚，请检查工程）' });
  expect(history.dirty).toBe(true);
  expect(deps.setDirty).toHaveBeenCalledWith(true);
  expect(healthy).toHaveBeenCalledWith(true);
});

it('does not overwrite a replacement player for the same project during rollback', async () => {
  const { ops, deps, assetStore } = await seeded();
  const save = assetStore.saveAudio.bind(assetStore);
  vi.spyOn(assetStore, 'saveAudio').mockImplementationOnce(async (...args) => {
    await save(...args);
    ops.applyBeatmapData(createEmptyBeatmapData(), 14, { preserveLocalFolder: true });
    deps.player.loadBuffer({} as AudioBuffer);
  });
  expect((await ops.replaceMainAudio('p', 'new.ogg', new Blob(), {} as AudioBuffer)).ok).toBe(false);
  expect(deps.player.unload).not.toHaveBeenCalled();
  expect((await assetStore.loadAudio('p'))?.filename).toBe('before.ogg');
});

it.each([
  ['create', 'zoom'], ['switch', 'zoom'], ['create', 'markUnsaved'], ['switch', 'markUnsaved'],
  ['create', 'persistent'], ['switch', 'persistent'], ['create', 'rollback'], ['switch', 'rollback'],
])('restores dirty history, timing removals and selection after %s failure in %s', async (mode, failure) => {
  const { ops, deps, beatmap, history, draft, difficultySetRef } = await seeded();
  const removed = { ...beatmap.data.timingPoints[0], id: 'gone', time: 50 };
  if (failure === 'persistent' || failure === 'rollback') {
    // Keep canUndo true when the verification undo pops the removal command.
    history.execute(new AddTimingPointCommand({ ...removed, id: 'earlier', time: 25 }));
  }
  beatmap.addTimingPoint(removed);
  history.execute(new RemoveTimingPointCommand(removed));
  history.execute(new AddTimingPointCommand({ ...removed, id: 'later', time: 100 }));
  expect(history.undo().applied).toBe(true);
  expect(history.dirty && history.canUndo && history.canRedo).toBe(true);
  const revision = history.revision;
  deps.selection.setRange(['selected']);
  beatmap.data.metadata.title = 'unsaved';
  let notified = false;
  let rollingBack = false;
  const failures: string[] = [];
  const delivered: string[] = [];
  if (failure === 'zoom') {
    vi.mocked(deps.viewport.loadTimelineZoom).mockImplementationOnce(() => { throw new Error('zoom'); });
  } else if (failure === 'markUnsaved') {
    const unsubscribe = history.subscribe(() => {
      if (!history.dirty || history.canUndo) return;
      unsubscribe();
      notified = true;
      throw new Error('markUnsaved listener');
    });
  } else if (failure === 'persistent') {
    const failWhileCleared = () => {
      if (history.dirty && !history.canUndo) {
        notified = true;
        throw new Error('dirty without undo');
      }
    };
    history.subscribe(failWhileCleared);
    beatmap.subscribeChanges(failWhileCleared);
  } else {
    history.subscribe(() => {
      if (!rollingBack && history.dirty && !history.canUndo) {
        notified = true;
        rollingBack = true;
        failures.push('markUnsaved');
        throw new Error('markUnsaved listener');
      }
      if (rollingBack) {
        failures.push('history');
        throw new Error('rollback history listener');
      }
    });
    beatmap.subscribeChanges(() => {
      if (rollingBack) {
        failures.push('beatmap');
        throw new Error('rollback beatmap listener');
      }
    });
    beatmap.subscribeChanges(() => {
      if (rollingBack) delivered.push(`beatmap:${history.canUndo}`);
    });
    history.subscribe(() => {
      if (rollingBack) delivered.push(history.canUndo ? `history:${[...deps.selection.ids]}` : 'markUnsaved');
    });
  }
  if (mode === 'create') {
    const res = await ops.doCreateDifficulty({ ...draft, version: 'New' }, 'empty');
    expect(res.ok).toBe(false);
  } else await ops.doSwitchDifficulty('b');
  rollingBack = false;
  if (failure === 'rollback') {
    expect.soft(failures).toEqual(['markUnsaved', 'beatmap', 'history']);
    expect.soft(delivered).toEqual(['markUnsaved', 'beatmap:true', 'history:selected']);
  }
  expect(deps.viewport.loadTimelineZoom).toHaveBeenCalled();
  expect.soft(history.dirty).toBe(true);
  expect.soft(history.canUndo).toBe(true);
  expect.soft(history.canRedo).toBe(true);
  expect(notified).toBe(failure !== 'zoom');
  expect.soft(history.revision).toBe(revision);
  expect.soft(deps.setDirty).toHaveBeenLastCalledWith(true);
  expect.soft([...deps.selection.ids]).toEqual(['selected']);
  expect.soft(beatmap.data.metadata.title).toBe('unsaved');
  expect.soft(difficultySetRef.current?.currentId).toBe('a');
  expect.soft(beatmap.timingRemovalVersion('gone')).toBe(1);
  expect(history.undo()).toEqual({ applied: true, skippedConflicts: 0 });
  expect(beatmap.getTimingPointById('gone')).toBeDefined();
});

it.each(['beatmap', 'history'])('snapshots %s listeners and rethrows the first falsy failure after delivery', source => {
  const { beatmap, history } = harness();
  const delivered = vi.fn();
  const added = vi.fn();
  const subscribe = (fn: () => void) => source === 'beatmap' ? beatmap.subscribe(fn) : history.subscribe(fn);
  const fail = () => {
    unsubscribe();
    subscribe(added);
    throw 0;
  };
  if (source === 'beatmap') beatmap.subscribeChanges(fail);
  else history.subscribe(fail);
  subscribe(() => { throw new Error('later failure'); });
  const unsubscribe = subscribe(delivered);
  let thrown: unknown;
  try {
    if (source === 'beatmap') beatmap.setBookmarks([100]);
    else history.markUnsaved();
  } catch (error) { thrown = error; }
  expect(thrown).toBe(0);
  expect(delivered).toHaveBeenCalledTimes(1);
  expect(added).not.toHaveBeenCalled();
});

it('isolates the in-memory project from mutations on either side of save and load', async () => {
  const { ops, projectStore } = harness();
  expect(await ops.saveNowRef.current()).toBe(true);
  const record = (await projectStore.load('p'))!;
  await projectStore.save(record);
  const title = record.beatmap.metadata.title;
  record.beatmap.metadata.title = 'after save';
  const loaded = (await projectStore.load('p'))!;
  expect(loaded.beatmap.metadata.title).toBe(title);
  loaded.beatmap.metadata.title = 'after load';
  expect((await projectStore.load('p'))?.beatmap.metadata.title).toBe(title);
});

it('keeps the project unsaved and unbound if the main folder binding write fails', async () => {
  const saveLocalFolder = vi.fn<NonNullable<ProjectOpsDeps['saveLocalFolder']>>()
    .mockResolvedValue({ folderName: 'map', folderPath: 'D:/map', writtenFiles: 1, skippedCount: 0 });
  const { ops, history, projectStore, deps } = harness({ saveLocalFolder });
  history.markUnsaved();
  const save = projectStore.save.bind(projectStore);
  vi.spyOn(projectStore, 'save').mockImplementation(async (record, options) => {
    if (record.localFolderPath) throw new Error('binding failed');
    await save(record, options);
  });
  expect.soft(await ops.saveNowRef.current()).toBe(false);
  expect.soft(history.dirty).toBe(true);
  expect.soft(deps.setDirty).toHaveBeenLastCalledWith(true);
  expect.soft(await projectStore.loadSnapshot('p')).toBeNull();
  expect.soft((await projectStore.load('p'))?.localFolderPath).toBeUndefined();
  vi.mocked(projectStore.save).mockRestore();
  expect(await ops.saveNowRef.current()).toBe(true);
  expect(saveLocalFolder.mock.calls[1][0].boundFolderPath).toBeNull();
});

it('restores a timing removal even after the new history has pruned it', () => {
  const { beatmap, history } = harness();
  const row = { ...beatmap.data.timingPoints[0], id: 'gone', time: 50 };
  beatmap.addTimingPoint(row);
  history.execute(new RemoveTimingPointCommand(row));
  const snapshot = history.captureSnapshot();
  history.clear();
  expect(beatmap.timingRemovalVersion('gone')).toBe(0);
  history.restoreSnapshot(snapshot);
  expect(beatmap.timingRemovalVersion('gone')).toBe(1);
  expect(history.undo()).toMatchObject({ applied: true, skippedConflicts: 0 });
});
