import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { createMemoryBackend, ProjectAssetStore } from '@/editor/persistence/localStore';
import { SetSampleFileCommand } from '@/editor/history/commands';
import { createCircle } from '@/editor/objects/hitObject';
import { samplePathKey } from '@/editor/import/fileNames';
import { parseOsu } from '@/editor/import/osuParser';
import { parseSampleFileKey, sampleFileKey } from '@/editor/hitsound/beatmapSamples';
import { useEmbeddedSampleOps } from '@shared/editor/useEmbeddedSampleOps';
import { sameSampleSource } from '@/editor/hitsound/compositeSamples';
import { createSampleStashCommands, type StashedSampleEntry, type StashUpdater } from '@/editor/hitsound/sampleGroups';
import { applyOpsAsTransaction } from '@/editor/hitsound/soundEditOps';
import { addEmbeddedSampleFileOps, previewSampleFileName } from '@/editor/hitsound/addSample';
import {
  buildCollisionSafeTransferredFilename,
  canRemoveEmbeddedSampleInSiblings,
  collectStoryboardSamplePathKeys, collectUnreferencedEmbeddedFilenamesForRemoval, commitEmbeddedDelete,
  BEATMAP_SAMPLE_DRAG_TYPE, buildCompositeTransferOps, commitEmbeddedEdit, buildSampleTransferOps, buildTransferredFilename,
  decodeBeatmapSampleDrag, encodeBeatmapSampleDrag, nextNewSampleIndex,
  resolveSampleTransferTarget,
} from '@/editor/hitsound/beatmapSampleTransfer';

const cell = { kind: 'cell', bank: 'drum', name: 'sliderslide', index: 2 } as const;
const dst = 'drum-sliderslide2';

describe('embedded sample removal', () => {
  const name = 'soft-hitfinish.wav';
  const key = 'soft-hitfinish';
  const embedded = (filename: string) => ({ kind: 'embedded', filename } as const);
  const source = embedded(name);
  const collect = collectUnreferencedEmbeddedFilenamesForRemoval;

  it('protects Sample events parsed from the current beatmap, including case and path aliases', () => {
    const { data } = parseOsu([
      'osu file format v14', '[Events]', 'Sample,1000,0,"soft-hitfinish.wav",100',
      '  sAmPlE,2000,0, "Sounds\\CLAP.OGG" ,80', 'Sample,3000,0,"fx/pop,1.wav",60',
      '// Sample,1000,0,"unused.wav",100', 'Sprite,Foreground,Centre,"sprite.png",0,0',
    ].join('\n'));
    expect(collect(data, source)).toEqual([]);
    expect(collect(data, embedded('sounds/clap.ogg'))).toEqual([]);
    expect(collectStoryboardSamplePathKeys(data.raw)).toEqual(new Set([name, 'sounds/clap.ogg', 'fx/pop,1.wav']));
    expect(collectStoryboardSamplePathKeys(undefined)).toEqual(new Set());
  });

  it('selects the exact uppercase file even when a lowercase alias is first', () => {
    const upper = name.toUpperCase();
    expect(collect(createEmptyBeatmapData(), embedded(upper), { embeddedNames: [name, upper] })).toEqual([upper]);
  });

  it('resolves exact case before falling back to the first normalized stored name', () => {
    const data = createEmptyBeatmapData();
    data.sampleFiles[key] = source;
    const upper = name.toUpperCase();
    const mixed = 'Soft-HitFinish.wav';
    expect(collect(data, source, { removedKey: key, embeddedNames: [upper] })).toEqual([upper]);
    expect(collect(data, source, { removedKey: key, embeddedNames: [upper, name] })).toEqual([name]);
    expect(collect(data, source, { removedKey: key, embeddedNames: [upper, mixed] })).toEqual([upper]);
    expect(collect(data, source)).toEqual([]);
  });

  it('deduplicates composite layers and protects references in slots, stashes and hit objects', () => {
    const data = createEmptyBeatmapData();
    const circle = createCircle({ x: 256, y: 192, time: 100 });
    circle.hitSample.rawFilename = './Kick.OGG';
    data.hitObjects.push(circle);
    data.sampleFiles.other = { kind: 'composite', layers: [embedded('Slot.wav'), embedded('extra.wav')] };
    const remainingStashed = [{ source: embedded('STASH.WAV') }];
    const removed = { kind: 'composite' as const, layers: [
      source, embedded('./' + name), embedded('two.wav'), embedded('slot.wav'),
      embedded('stash.wav'), embedded('kick.ogg'), { kind: 'library' as const, entryKey: 'base|keep.wav' },
    ] };
    expect(collect(data, removed, { remainingStashed })).toEqual([name, 'two.wav']);
  });

  function fixture(projectId: string | null = 'p') {
    const assets = new ProjectAssetStore(createMemoryBackend());
    const data = createEmptyBeatmapData();
    data.sampleFiles[key] = { ...source };
    const history = new EditorHistory(new EditorBeatmap(data));
    const state = { projectId, data, serial: 1, difficultyId: 'hard', valid: true };
    const preview = vi.fn();
    const commit = vi.fn(history.execute.bind(history));
    const edit = { assets, current: () => state, filenames: [name], dstKey: key, preview, commit, report: vi.fn() };
    return { edit, assets, state, history, read: (file = name) => assets.loadEmbeddedSample('p', file) };
  }

  it('deletes bytes, restores them on undo and replays delete on redo', async () => {
    const { edit, assets, history, read } = fixture();
    const blob = new Blob(['original']);
    await assets.saveEmbeddedSample('p', name, blob);
    await commitEmbeddedDelete(edit);
    expect(await read()).toBeNull();
    expect(edit.preview).toHaveBeenLastCalledWith(name, null, true);
    history.undo();
    expect(await (await read())?.text()).toBe('original');
    expect(edit.preview).toHaveBeenLastCalledWith(name, blob, false);
    history.redo();
    await vi.waitFor(async () => expect(await read()).toBeNull());
    expect(edit.preview).toHaveBeenLastCalledWith(name, null, true);
    expect(edit.report).not.toHaveBeenCalled();
  });

  it.each(['shared', 'unreadable'])('keeps bytes for a %s sibling but commits the removal command', async reason => {
    const { edit, assets, read } = fixture();
    await assets.saveEmbeddedSample('p', name, new Blob(['keep']));
    await commitEmbeddedDelete({ ...edit, canRemoveSource: async () => {
      if (reason === 'unreadable') throw new Error('missing difficulty');
      return false;
    } });
    expect(await (await read())?.text()).toBe('keep');
    expect(edit.commit).toHaveBeenCalledOnce();
    expect(edit.preview).not.toHaveBeenCalled();
  });

  it.each(['sibling check', 'read', 'slot mutation', 'url change'])('stops after ownership loss during %s', async phase => {
    const { edit, state, assets } = fixture();
    let url = 'data:audio/wav,original';
    const del = vi.spyOn(assets, 'deleteEmbeddedSample');
    vi.spyOn(assets, 'loadEmbeddedSample').mockImplementationOnce(async () => {
      if (phase === 'read') state.valid = false;
      if (phase === 'slot mutation') Object.assign(state.data.sampleFiles[key], { filename: 'changed.wav' });
      if (phase === 'url change') url = 'data:audio/wav,next';
      return new Blob(['old']);
    });
    await commitEmbeddedDelete({ ...edit, urlFor: () => url, canRemoveSource: async () => {
      if (phase === 'sibling check') state.difficultyId = 'easy';
      return true;
    } });
    expect(del).not.toHaveBeenCalled();
    expect(edit.commit).not.toHaveBeenCalled();
    expect(edit.preview).not.toHaveBeenCalled();
  });

  it.each([null, 'p'])('uses preview bytes for undo when storage is absent (project %s)', async pid => {
    const { edit, assets, history } = fixture(pid);
    const load = vi.spyOn(assets, 'loadEmbeddedSample');
    const save = vi.spyOn(assets, 'saveEmbeddedSample');
    const del = vi.spyOn(assets, 'deleteEmbeddedSample');
    await commitEmbeddedDelete({ ...edit, urlFor: () => 'data:audio/wav,preview' });
    expect(edit.preview).toHaveBeenCalledWith(name, null, true);
    history.undo();
    expect(await edit.preview.mock.calls[1][1].text()).toBe('preview');
    expect(edit.preview).toHaveBeenLastCalledWith(name, expect.any(Blob), false);
    if (!pid) {
      expect(load).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expect(del).not.toHaveBeenCalled();
    }
  });

  it.each(['failure', 'late failure', 'cancel', 'new writer'])('rolls back only owned bytes after a partial delete: %s', async reason => {
    const { edit, assets, state, read } = fixture();
    const second = 'two.wav';
    for (const file of [name, second]) await assets.saveEmbeddedSample('p', file, new Blob([file]));
    const del = assets.deleteEmbeddedSample.bind(assets);
    vi.spyOn(assets, 'deleteEmbeddedSample').mockImplementation(async (pid, file) => {
      if (file === second && reason === 'failure') throw new Error('disk');
      await del(pid, file);
      if (file === second) {
        if (reason === 'late failure') throw new Error('disk');
        if (reason === 'new writer') await assets.saveEmbeddedSample(pid, name, new Blob(['new']));
        state.serial++;
      }
    });
    const pending = commitEmbeddedDelete({ ...edit, filenames: [name, second] });
    if (reason.endsWith('failure')) await expect(pending).rejects.toThrow('disk');
    else await pending;
    expect(await (await read())?.text()).toBe(reason === 'new writer' ? 'new' : name);
    expect(await (await read(second))?.text()).toBe(second);
    expect(edit.commit).not.toHaveBeenCalled();
    expect(edit.preview).not.toHaveBeenCalled();
  });

  it('serializes rapid replay of multiple layers and leaves the shared layer untouched', async () => {
    const { edit, assets, history } = fixture();
    const filenames = [name, 'shared.wav', 'other.wav'];
    for (const file of filenames) await assets.saveEmbeddedSample('p', file, new Blob([file]));
    const del = vi.spyOn(assets, 'deleteEmbeddedSample');
    await commitEmbeddedDelete({ ...edit, filenames, canRemoveSource: async file => file !== 'shared.wav' });
    expect(await assets.listEmbeddedSamples('p')).toEqual(['shared.wav']);
    history.undo();
    history.redo();
    history.undo();
    await vi.waitFor(async () => {
      expect(del).toHaveBeenCalledTimes(4);
      expect(await assets.listEmbeddedSamples('p')).toEqual([...filenames].sort());
    });
    expect(assets.embeddedVersion('p', 'shared.wav')).toBe(1);
    expect(edit.preview.mock.calls.map(call => call[0])).not.toContain('shared.wav');
  });

  it.each(['undo', 'redo'])('continues %s after a failed middle file and reverts only its preview', async action => {
    const { edit, assets, history, read } = fixture();
    const filenames = ['a.wav', 'b.wav', 'c.wav'];
    for (const file of filenames) await assets.saveEmbeddedSample('p', file, new Blob([file]));
    await commitEmbeddedDelete({ ...edit, filenames });
    const forward = action === 'redo';
    if (forward) {
      history.undo();
      await vi.waitFor(async () => expect(await assets.listEmbeddedSamples('p')).toEqual(filenames));
    }
    edit.preview.mockClear();
    const error = new Error('B failed');
    if (forward) {
      const del = assets.deleteEmbeddedSample.bind(assets);
      vi.spyOn(assets, 'deleteEmbeddedSample').mockImplementation(async (pid, file) => {
        if (file === 'b.wav') throw error;
        await del(pid, file);
      });
      history.redo();
    } else {
      const save = assets.saveEmbeddedSample.bind(assets);
      vi.spyOn(assets, 'saveEmbeddedSample').mockImplementation(async (pid, file, blob) => {
        if (file === 'b.wav') throw error;
        await save(pid, file, blob);
      });
      history.undo();
    }
    await vi.waitFor(() => expect(edit.report).toHaveBeenCalledWith(error));
    expect(edit.report).toHaveBeenCalledOnce();
    expect(await assets.listEmbeddedSamples('p')).toEqual(forward ? ['b.wav'] : ['a.wav', 'c.wav']);
    expect(edit.preview.mock.calls.map(([file, , direction]) => [file, direction])).toEqual([
      ['a.wav', forward], ['b.wav', forward], ['c.wav', forward], ['b.wav', !forward],
    ]);
    const restored = edit.preview.mock.calls[3][1];
    if (forward) expect(await restored.text()).toBe('b.wav');
    else expect(restored).toBeNull();
    if (!forward) expect(await (await read('c.wav'))?.text()).toBe('c.wav');
  });

  it('rolls back even a synchronous first write failure and reports just the first of multiple errors', async () => {
    const { edit, assets, history } = fixture();
    const filenames = ['a.wav', 'b.wav', 'c.wav'];
    for (const file of filenames) await assets.saveEmbeddedSample('p', file, new Blob([file]));
    await commitEmbeddedDelete({ ...edit, filenames });
    edit.preview.mockClear();
    const first = new Error('A failed');
    vi.spyOn(assets, 'saveEmbeddedSample')
      .mockImplementationOnce(() => { throw first; })
      .mockRejectedValueOnce(new Error('B failed'));
    history.undo();
    await vi.waitFor(() => expect(edit.report).toHaveBeenCalledWith(first));
    expect(edit.report).toHaveBeenCalledOnce();
    expect(await assets.listEmbeddedSamples('p')).toEqual(['c.wav']);
    for (const name of ['a.wav', 'b.wav']) {
      expect(edit.preview.mock.calls.filter(([file]) => file === name).at(-1)).toEqual([name, null, true]);
    }
  });

  it('never replays a delete or preview over an external write', async () => {
    const { edit, history, assets, read } = fixture();
    await assets.saveEmbeddedSample('p', name, new Blob(['old']));
    await commitEmbeddedDelete(edit);
    await assets.saveEmbeddedSample('p', name, new Blob(['new']));
    history.undo();
    history.redo();
    expect(await (await read())?.text()).toBe('new');
    expect(edit.preview).toHaveBeenCalledOnce();
  });
});

describe('embedded samples across difficulties', () => {
  const sourceKey = 'normal-hitclap';
  const filename = 'normal-hitclap.wav';
  const target = 'soft-hitclap.wav';
  const set = {
    currentId: 'a',
    entries: ['a', 'b'].map(id => ({ id, version: id, mode: 0, objectCount: 0, filename: id + '.osu' })),
  };

  async function move(assets: ProjectAssetStore) {
    const model = new EditorBeatmap(createEmptyBeatmapData());
    const history = new EditorHistory(model);
    model.setSampleFile(sourceKey, { kind: 'embedded', filename });
    await assets.saveEmbeddedSample('p', filename, new Blob(['clap']));
    const plan = buildCompositeTransferOps(model.data, { kind: 'cell-key', sourceKey },
      { kind: 'cell', bank: 'soft', name: 'hitclap', index: 1 }, 'move', 'replace')!;
    expect(plan.deleteEmbeddedSourceFilename).toBe(filename);
    expect(plan.nextSource).toEqual({ kind: 'embedded', filename: target });
    await commitEmbeddedEdit({
      assets,
      current: () => ({ projectId: 'p', difficultyId: set.currentId, serial: 1, data: model.data, valid: true }),
      sourceKey, sourceFilename: plan.needsEmbeddedCopyFromFilename, removeSourceFilename: plan.deleteEmbeddedSourceFilename,
      canRemoveSource: name => canRemoveEmbeddedSampleInSiblings(assets, 'p', set, name),
      dstKey: plan.dstKey, filename: target, preview: vi.fn(), report: vi.fn(),
      commit: cmd => applyOpsAsTransaction(history, 'move sample', [cmd, ...plan.ops]),
    });
    expect(await (await assets.loadEmbeddedSample('p', target))?.text()).toBe('clap');
    return history;
  }

  it('renames and undoes a move despite an unvisited sibling’s stale sampleFiles', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    const beatmap = createEmptyBeatmapData();
    beatmap.sampleFiles[sourceKey] = { kind: 'embedded', filename };
    await assets.saveDifficulty('p', 'b', { kind: 'beatmap', beatmap, formatVersion: 14, sampleMap: {} });

    const history = await move(assets);
    expect(await assets.listEmbeddedSamples('p')).toEqual([target]);
    history.undo();
    await vi.waitFor(async () => expect(await assets.listEmbeddedSamples('p')).toEqual([filename]));
    expect(await (await assets.loadEmbeddedSample('p', filename))?.text()).toBe('clap');
  });

  it.each(['storyboard', 'storyboard-numeric', 'hitObject', 'raw'])('keeps the source for an explicit sibling %s reference', async kind => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    const text = kind === 'storyboard-numeric'
      ? `osu file format v14\n[Events]\n5,1000,0,"${filename}",100`
      : `osu file format v14\n[Events]\nSample,1000,0,"${filename}",100`;
    if (kind === 'raw') {
      await assets.saveDifficulty('p', 'b', { kind: 'raw', text });
    } else {
      const beatmap = kind === 'storyboard' || kind === 'storyboard-numeric'
        ? parseOsu(text).data
        : createEmptyBeatmapData();
      if (kind === 'hitObject') {
        const circle = createCircle({ x: 256, y: 192, time: 0 });
        circle.hitSample.rawFilename = filename;
        beatmap.hitObjects.push(circle);
      }
      await assets.saveDifficulty('p', 'b', { kind: 'beatmap', beatmap, formatVersion: 14, sampleMap: {} });
    }
    expect(await canRemoveEmbeddedSampleInSiblings(assets, 'p', set, filename)).toBe(false);
    await move(assets);
    expect(await (await assets.loadEmbeddedSample('p', filename))?.text()).toBe('clap');
  });

  it.each(['Sample', '5'])('does not delete moved source when current difficulty storyboard (%s) still references it', eventType => {
    const data = parseOsu(`osu file format v14\n[Events]\n${eventType},1000,0,"${filename}",100`).data;
    data.sampleFiles[sourceKey] = { kind: 'embedded', filename };
    const plan = buildCompositeTransferOps(
      data,
      { kind: 'cell-key', sourceKey },
      { kind: 'cell', bank: 'soft', name: 'hitclap', index: 1 },
      'move',
      'replace',
    )!;
    expect(plan.nextSource).toEqual({ kind: 'embedded', filename: target });
    expect(plan.deleteEmbeddedSourceFilename).toBeUndefined();
  });

  it('blocks removal when a sibling snapshot is missing', async () => {
    const assets = new ProjectAssetStore(createMemoryBackend());
    expect(await canRemoveEmbeddedSampleInSiblings(assets, 'p', set, filename)).toBe(false);
  });
});

describe('editor sample removal transactions', () => {
  const key = 'soft-hitfinish';
  const filename = key + '.wav';
  const source = { kind: 'embedded' as const, filename };
  const entry = { id: 's', groupIndex: 1, originKey: 'drum-hitclap', source };

  async function setup(stash: StashedSampleEntry[], mounted = true) {
    const view = readFileSync(new URL('../../src/editor/EditorView.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const code = view.slice(view.indexOf('const doDismissStashedSample = '), view.indexOf('  const {\n    onEditorDragOver,'));
    const beatmap = new EditorBeatmap(createEmptyBeatmapData());
    if (mounted) beatmap.setSampleFile(key, source);
    const history = new EditorHistory(beatmap);
    const assetStore = new ProjectAssetStore(createMemoryBackend());
    await assetStore.saveEmbeddedSample('p', filename, new Blob(['removed']));
    const stashedSamplesRef = { current: stash };
    const updateStashedSamples = (fn: StashUpdater) => { stashedSamplesRef.current = fn(stashedSamplesRef.current); };
    const scope = {
      beatmap, history, assetStore, stashedSamplesRef, updateStashedSamples, samplePathKey,
      ...createSampleStashCommands(updateStashedSamples, () => 'new'),
      collectUnreferencedEmbeddedFilenamesForRemoval, commitEmbeddedDelete, commitEmbeddedEdit, parseSampleFileKey, sameSampleSource,
      canRemoveEmbeddedSampleInSiblings,
      applyOpsAsTransaction, SetSampleFileCommand, useRef: (current: unknown) => ({ current }),
      liveReadOnlyRef: { current: false }, liveSession: {
        isActive: false, canEdit: true, getSnapshot: () => ({}), invalidateEmbeddedSample: vi.fn(),
      },
      liveViewerAssets: { deleteEmbeddedSample: vi.fn(), setEmbeddedSample: vi.fn() },
      projectIdRef: { current: 'p' }, mirrorOriginRef: { current: null }, editorAliveRef: { current: true },
      difficultySetRef: { current: { currentId: 'a', entries: [{ id: 'a' }] } },
      embeddedNamesRef: { current: [filename] }, embeddedUrlsRef: { current: new Map() },
      setEmbeddedNames: vi.fn(), addEmbeddedSample: vi.fn(), bumpBeatmapFiles: vi.fn(),
      toast: { info: vi.fn(), error: vi.fn() },
      useEmbeddedSampleOps,
      sampleCache: { forget: vi.fn() },
      createdAtRef: { current: null },
      addSampleLocalUrlRef: { current: null },
      optimisticEmbeddedEditsRef: { current: new Map() },
      liveSnapshotSeqRef: { current: 0 },
      setCurrentProjectId: vi.fn(),
      syncLiveHostIfNeeded: vi.fn(),
    };
    const { outputText } = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
    const api = new Function(...Object.keys(scope), outputText +
      'return { doRemoveSampleFile, doDismissStashedSample, embeddedEditBusy };')(...Object.values(scope));
    const finish = () => vi.waitFor(() => expect(api.embeddedEditBusy.current).toBe(false));
    return { ...scope, api, finish, read: () => assetStore.loadEmbeddedSample('p', filename) };
  }

  it('deletes the slot and same-group stash together and preserves other-case files on undo', async () => {
    const s = await setup([entry]);
    const other = filename.toUpperCase();
    s.embeddedNamesRef.current.push(other);
    await s.assetStore.saveEmbeddedSample('p', other, new Blob(['keep']));
    s.api.doRemoveSampleFile(key);
    await s.finish();
    expect(await s.read()).toBeNull();
    expect(s.embeddedNamesRef.current).toEqual([other]);
    expect(s.beatmap.data.sampleFiles[key]).toBeUndefined();
    expect(s.stashedSamplesRef.current).toEqual([]);
    expect(s.liveSession.invalidateEmbeddedSample).toHaveBeenCalledWith(filename);
    expect(s.bumpBeatmapFiles).toHaveBeenCalled();
    s.history.undo();
    expect(await (await s.read())?.text()).toBe('removed');
    expect(s.beatmap.data.sampleFiles[key]).toEqual(source);
    expect(s.stashedSamplesRef.current).toEqual([entry]);
    expect(s.embeddedNamesRef.current).toEqual([other, filename]);
    expect(await (await s.assetStore.loadEmbeddedSample('p', other))?.text()).toBe('keep');
  });

  it('keeps a different group alive until its last stash is dismissed, then undoes both changes', async () => {
    const s = await setup([{ ...entry, groupIndex: 2 }]);
    s.api.doRemoveSampleFile(key);
    expect(s.stashedSamplesRef.current).toHaveLength(1);
    expect(await s.read()).not.toBeNull();
    s.api.doDismissStashedSample(entry.id);
    await s.finish();
    expect(await s.read()).toBeNull();
    expect(s.stashedSamplesRef.current).toEqual([]);
    s.history.undo();
    expect(s.stashedSamplesRef.current).toHaveLength(1);
    expect(await (await s.read())?.text()).toBe('removed');
  });

  it('keeps a sibling difficulty reference while still removing the slot', async () => {
    const s = await setup([]);
    s.difficultySetRef.current.entries.push({ id: 'b' });
    const beatmap = createEmptyBeatmapData();
    const circle = createCircle({ x: 256, y: 192, time: 0 });
    circle.hitSample.rawFilename = filename.toUpperCase();
    beatmap.hitObjects.push(circle);
    await s.assetStore.saveDifficulty('p', 'b', { kind: 'beatmap', beatmap, formatVersion: 14, sampleMap: {} });
    const load = vi.spyOn(s.assetStore, 'loadDifficulty');
    s.api.doRemoveSampleFile(key);
    await s.finish();
    expect(load).toHaveBeenCalledWith('p', 'b');
    expect(s.beatmap.data.sampleFiles[key]).toBeUndefined();
    expect(await s.read()).not.toBeNull();
    expect(s.bumpBeatmapFiles).not.toHaveBeenCalled();
  });

  it('deletes an unmounted sample despite a stale sibling composite and restores it on undo', async () => {
    const s = await setup([entry], false);
    s.difficultySetRef.current.entries.push({ id: 'b' });
    const beatmap = createEmptyBeatmapData();
    beatmap.sampleFiles.other = { kind: 'composite', layers: [source, { kind: 'embedded', filename: 'other.wav' }] };
    await s.assetStore.saveDifficulty('p', 'b', { kind: 'beatmap', beatmap, formatVersion: 14, sampleMap: {} });
    s.api.doDismissStashedSample(entry.id);
    await s.finish();
    expect(s.stashedSamplesRef.current).toEqual([]);
    expect(await s.read()).toBeNull();
    s.history.undo();
    expect(s.stashedSamplesRef.current).toEqual([entry]);
    expect(await (await s.read())?.text()).toBe('removed');
  });

  it.each(['storyboard', 'raw'])('preserves a sibling %s reference across path aliases', async kind => {
    const s = await setup([]);
    const path = 'sounds/kick.wav';
    s.beatmap.setSampleFile(key, { kind: 'embedded', filename: path });
    s.embeddedNamesRef.current.push(path);
    await s.assetStore.saveEmbeddedSample('p', path, new Blob(['keep']));
    s.difficultySetRef.current.entries.push({ id: 'b' });
    const text = 'osu file format v14\n[Events]\nSample,1000,0,"Sounds\\KICK.WAV",100';
    const beatmap = kind === 'storyboard' ? parseOsu(text).data : createEmptyBeatmapData();
    await s.assetStore.saveDifficulty('p', 'b', kind === 'raw' ? { kind: 'raw', text }
      : { kind: 'beatmap', beatmap, formatVersion: 14, sampleMap: {} });
    s.api.doRemoveSampleFile(key);
    await s.finish();
    expect(s.beatmap.data.sampleFiles[key]).toBeUndefined();
    expect(await (await s.assetStore.loadEmbeddedSample('p', path))?.text()).toBe('keep');
    expect(s.bumpBeatmapFiles).not.toHaveBeenCalled();
  });

  it('aborts a pending removal if the stash disappears during the read', async () => {
    const s = await setup([entry], false);
    const load = vi.spyOn(s.assetStore, 'loadEmbeddedSample').mockImplementationOnce(async () => {
      s.stashedSamplesRef.current = [];
      return new Blob(['removed']);
    });
    s.api.doDismissStashedSample(entry.id);
    await s.finish();
    expect(load).toHaveBeenCalled();
    expect(await s.read()).not.toBeNull();
    expect(s.bumpBeatmapFiles).not.toHaveBeenCalled();
  });
});

describe('library sample embedding', () => {
  const source = { kind: 'library', entryKey: 'base|dir/electronic00.wav' } as const;
  const target = { kind: 'cell', bank: 'soft', name: 'hitfinish', index: 1 } as const;
  const dstKey = 'soft-hitfinish';
  const filename = 'soft-hitfinish.wav';
  const embedded = { kind: 'embedded', filename } as const;

  it.each(['Soft-HitFinish.OGG', './Soft-HitFinish.OGG'])('protects the hit object file %s', rawFilename => {
    const data = createEmptyBeatmapData();
    const circle = createCircle({ x: 256, y: 192, time: 100 });
    circle.hitSample.rawFilename = rawFilename;
    data.hitObjects.push(circle);
    expect(buildCollisionSafeTransferredFilename(dstKey, 'clip.ogg', data)).toBe('soft-hitfinish__2.ogg');
  });

  it.each(['Soft-HitFinish.OGG', '.\\Soft-HitFinish.OGG'])('avoids the extra embedded file %s on library drop', name => {
    const plan = buildCompositeTransferOps(createEmptyBeatmapData(), { ...source, entryKey: 'base|clip.ogg' },
      target, 'copy', 'replace', [name])!;
    expect(plan.libraryEmbeddedFilename).toBe('soft-hitfinish__2.ogg');
    expect(plan.nextSource).toEqual({ kind: 'embedded', filename: 'soft-hitfinish__2.ogg' });
  });

  it('normalizes path aliases for both reserved names and occupied suffixes', () => {
    const data = createEmptyBeatmapData();
    data.sampleFiles.other = { kind: 'embedded', filename: './Soft-HitFinish__2.OGG' };
    expect(buildCollisionSafeTransferredFilename(dstKey, 'clip.ogg', data, ['Soft-HitFinish.OGG']))
      .toBe('soft-hitfinish__3.ogg');
  });

  // Run the actual editor callbacks up to the byte transaction without mounting the editor.
  function editorCallbacks(local = false) {
    const embeddedOps = readFileSync(new URL('../../../packages/shared/src/editor/useEmbeddedSampleOps.ts', import.meta.url), 'utf8');
    const dragOps = readFileSync(new URL('../../../packages/shared/src/editor/useSampleDragAndAdd.ts', import.meta.url), 'utf8');
    const callbacks = ['runEmbeddedEdit', 'replaceAddSampleDialog', 'doConfirmAddSample', 'doTransferSample'];
    const code = callbacks.map(name => {
      const src = name === 'runEmbeddedEdit' ? embeddedOps : dragOps;
      const start = src.indexOf(`const ${name} = `);
      return src.slice(start, src.indexOf('\n  };', start) + 5);
    }).join('\n');
    const commit = vi.fn<typeof commitEmbeddedEdit>().mockResolvedValue(undefined);
    const scope = {
      beatmap: new EditorBeatmap(createEmptyBeatmapData()), history: { readOnly: false, revision: 0 },
      addSampleDialog: { ...target, entryKey: 'base|clip.ogg', localFile: local ? { name: 'clip.ogg' } : undefined },
      addSampleDialogSerialRef: { current: 0 }, addSampleLocalUrlRef: { current: null }, setAddSampleDialog: vi.fn(),
      embeddedNamesRef: { current: ['Soft-HitFinish.OGG'] }, collectStashedEmbeddedNames: () => [],
      embeddedEditBusy: { current: false }, embeddedEditSerial: { current: 0 }, editorAliveRef: { current: true },
      liveReadOnlyRef: { current: false }, liveSession: { isActive: false, canEdit: true, getSnapshot: () => ({}) },
      projectIdRef: { current: 'p' }, difficultySetRef: { current: null }, mirrorOriginRef: { current: null },
      assetStore: new ProjectAssetStore(createMemoryBackend()), commitEmbeddedEdit: commit,
      helpers: {
        commitEmbeddedEdit: commit,
        commitEmbeddedDelete: vi.fn(),
        canRemoveEmbeddedSampleInSiblings: vi.fn(),
        buildCollisionSafeTransferredFilename,
        buildCompositeTransferOps,
        resolveSampleTransferTarget,
      },
      sampleFileKey, samplePathKey, previewSampleFileName, addEmbeddedSampleFileOps,
      buildCollisionSafeTransferredFilename, buildCompositeTransferOps, resolveSampleTransferTarget,
    };
    const { outputText } = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
    const api = new Function(...Object.keys(scope),
      outputText + 'return { doConfirmAddSample, doTransferSample, replaceAddSampleDialog };')(...Object.values(scope));
    return { api, commit };
  }

  it.each(['local', 'library', 'drop'])('reserves unmounted project files on %s import', route => {
    const { api, commit } = editorCallbacks(route === 'local');
    if (route === 'drop') api.doTransferSample({ ...source, entryKey: 'base|clip.ogg' }, target, 'copy', 'replace');
    else api.doConfirmAddSample();
    expect(commit.mock.calls[0][0].filename).toBe('soft-hitfinish__2.ogg');
  });

  it('invalidates the pending library edit when its dialog closes', async () => {
    const { api, commit } = editorCallbacks();
    api.doConfirmAddSample();
    const [edit] = commit.mock.calls[0];
    const save = vi.spyOn(edit.assets, 'saveEmbeddedSample');
    const apply = vi.fn();
    const loadBlob = vi.fn(async () => new Blob(['late']));
    const pending = commitEmbeddedEdit({ ...edit, loadBlob, commit: apply, urlFor: undefined });
    expect(loadBlob).toHaveBeenCalledOnce();
    api.replaceAddSampleDialog(null);
    await pending;
    expect(save).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it('plans a download under the empty target slot name without copying an embedded file', () => {
    const model = new EditorBeatmap(createEmptyBeatmapData());
    const plan = buildCompositeTransferOps(model.data, source, target, 'copy', 'replace')!;
    expect(plan.nextSource).toEqual(embedded);
    expect(plan.needsLibraryEntryKey).toBe(source.entryKey);
    expect(plan.libraryEmbeddedFilename).toBe(filename);
    expect(plan.needsEmbeddedCopyFromFilename).toBeUndefined();
    expect(plan.needsEmbeddedCopyFromKey).toBeUndefined();
    expect(plan.deleteEmbeddedSourceFilename).toBeUndefined();
    plan.ops[0].do(model);
    expect(model.data.sampleFiles[dstKey]).toEqual(embedded);
  });

  it('keeps existing layer bytes separate from the new download when combining', () => {
    const data = createEmptyBeatmapData();
    data.sampleFiles[dstKey] = embedded;
    const plan = buildCompositeTransferOps(data, source, target, 'copy', 'combine')!;
    expect(plan.libraryEmbeddedFilename).toBe('soft-hitfinish__2.wav');
    expect(plan.needsLibraryEntryKey).toBe(source.entryKey);
    expect(plan.nextSource).toEqual({
      kind: 'composite', layers: [embedded, { kind: 'embedded', filename: 'soft-hitfinish__2.wav' }],
    });
  });

  it('reserves all target layers and stashed names, preserving the library extension', () => {
    const data = createEmptyBeatmapData();
    data.sampleFiles[dstKey] = { kind: 'composite', layers: [
      { kind: 'embedded', filename: 'soft-hitfinish.ogg' },
      { kind: 'embedded', filename: 'soft-hitfinish__2.ogg' },
    ] };
    const plan = buildCompositeTransferOps(data, { ...source, entryKey: 'base|dir/clip.OGG' },
      target, 'copy', 'combine', ['soft-hitfinish__3.OGG'])!;
    expect(plan.libraryEmbeddedFilename).toBe('soft-hitfinish__4.ogg');
  });

  it('does not request a download for a full composite', () => {
    const data = createEmptyBeatmapData();
    data.sampleFiles[dstKey] = { kind: 'composite', layers: Array.from({ length: 8 }, () => embedded) };
    const plan = buildCompositeTransferOps(data, source, target, 'copy', 'combine')!;
    expect(plan).toMatchObject({ truncated: true, ops: [] });
    expect(plan.needsLibraryEntryKey).toBeUndefined();
    expect(plan.libraryEmbeddedFilename).toBeUndefined();
  });

  function fixture() {
    const model = new EditorBeatmap(createEmptyBeatmapData());
    const history = new EditorHistory(model);
    const assets = new ProjectAssetStore(createMemoryBackend());
    const scope = { projectId: 'p', difficultyId: 'hard', serial: 1, data: model.data, valid: true };
    const preview = vi.fn();
    const report = vi.fn();
    const read = () => assets.loadEmbeddedSample('p', filename);
    const run = (loadBlob: () => Promise<Blob>) => commitEmbeddedEdit({
      assets, current: () => scope, dstKey, filename, loadBlob, preview, report,
      commit: bytes => {
        history.begin('加入谱面音效');
        history.executeBatch([bytes, new SetSampleFileCommand(dstKey, null, embedded)]);
        history.end();
      },
    });
    return { model, history, assets, scope, preview, report, read, run };
  }

  it('commits downloaded bytes, preview and slot together and redoes without another download', async () => {
    const s = fixture();
    const blob = new Blob(['download']);
    const loadBlob = vi.fn(async () => blob);
    await s.run(loadBlob);
    expect(await (await s.read())?.text()).toBe('download');
    expect(s.model.data.sampleFiles[dstKey]).toEqual(embedded);
    expect(s.preview).toHaveBeenLastCalledWith(blob, true);
    s.history.undo();
    expect(await s.read()).toBeNull();
    expect(s.model.data.sampleFiles[dstKey]).toBeUndefined();
    expect(s.preview).toHaveBeenLastCalledWith(null, false);
    s.history.redo();
    expect(await (await s.read())?.text()).toBe('download');
    expect(s.model.data.sampleFiles[dstKey]).toEqual(embedded);
    expect(s.preview).toHaveBeenLastCalledWith(blob, true);
    expect(loadBlob).toHaveBeenCalledOnce();
    expect(s.report).not.toHaveBeenCalled();
  });

  it.each(['difficulty', 'permission', 'target'] as const)('drops a late download after a %s change', async change => {
    const s = fixture();
    const save = vi.spyOn(s.assets, 'saveEmbeddedSample');
    const pending = s.run(async () => new Blob(['late']));
    if (change === 'difficulty') s.scope.difficultyId = 'easy';
    if (change === 'permission') s.scope.valid = false;
    if (change === 'target') s.model.setSampleFile(dstKey, source);
    await pending;
    expect(save).not.toHaveBeenCalled();
    expect(s.preview).not.toHaveBeenCalled();
    expect(s.history.canUndo).toBe(false);
  });

  it('rejects empty downloads with the destination filename before writing', async () => {
    const s = fixture();
    await expect(s.run(async () => new Blob())).rejects.toThrow('读取音效字节失败：soft-hitfinish.wav');
    expect(await s.read()).toBeNull();
    expect(s.preview).not.toHaveBeenCalled();
    expect(s.history.canUndo).toBe(false);
  });
});

describe('beatmap sample transfer', () => {
  it('round trips canonical and other sample keys', () => {
    expect(BEATMAP_SAMPLE_DRAG_TYPE).toBe('application/x-hsb-beatmap-sample');
    for (const key of ['soft-hitclap', 'my clap']) {
      expect(decodeBeatmapSampleDrag(encodeBeatmapSampleDrag(key))).toBe(key);
    }
  });

  it.each(['', '{', 'null', '42', '[]', '{}', '"key"', '{"sourceKey":3}', '{"sourceKey":"  "}'])(
    'rejects invalid drag payload %j', raw => expect(decodeBeatmapSampleDrag(raw)).toBeNull(),
  );

  it.each([0, -2, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects index %s', index => {
    expect(resolveSampleTransferTarget('soft-hitclap', { ...cell, index })).toBeNull();
    expect(resolveSampleTransferTarget('soft-hitclap', { kind: 'group', index })).toBeNull();
  });

  it('maps groups by source slot and cells by destination slot', () => {
    const group = { kind: 'group', index: 1 } as const;
    expect(resolveSampleTransferTarget('soft-hitclap3', group)).toBe('soft-hitclap');
    expect(resolveSampleTransferTarget('soft-hitclap', group)).toBeNull();
    expect(resolveSampleTransferTarget('custom clap', group)).toBeNull();
    expect(resolveSampleTransferTarget('custom clap', cell)).toBe(dst);
    expect(resolveSampleTransferTarget(dst, cell)).toBeNull();
    expect(resolveSampleTransferTarget('soft-hitclap2', cell)).toBe(dst);
  });

  it.each([
    ['normal-hitclap.wav', '.wav'], ['soft-hitclap.OGG', '.ogg'], ['custom.v2.Mp3', '.mp3'],
    ['clap', '.wav'], ['.hidden', '.wav'], ['clap.', '.wav'], ['dir.v2/clap', '.wav'],
    ['dir.v2\\.hidden', '.wav'],
  ])('transfers the extension of %s', (filename, ext) => {
    expect(buildTransferredFilename(dst, filename)).toBe(dst + ext);
  });

  it.each(['move', 'copy'] as const)('%s can overwrite an embedded destination and undo', mode => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    const srcSource = { kind: 'embedded', filename: 'custom.OGG' } as const;
    const previous = { kind: 'embedded', filename: dst + '.wav' } as const;
    const initial = { custom: srcSource, [dst]: previous };
    bm.data.sampleFiles = { ...initial };
    const plan = buildSampleTransferOps(bm.data, 'custom', cell, mode)!;
    const nextSource = { kind: 'embedded', filename: dst + '.ogg' };
    expect(bm.data.sampleFiles).toEqual(initial);
    expect(plan).toMatchObject({ sourceKey: 'custom', dstKey: dst, mode, srcSource, nextSource, replaced: true });
    expect(plan.ops).toHaveLength(mode === 'move' ? 2 : 1);
    for (const [i, op] of plan.ops.entries()) {
      expect(op).toBeInstanceOf(SetSampleFileCommand);
      op.do(bm);
      if (mode === 'move' && i === 0) expect(bm.data.sampleFiles).toEqual({ [dst]: previous });
    }
    expect(bm.data.sampleFiles).toEqual(mode === 'move' ? { [dst]: nextSource } : { custom: srcSource, [dst]: nextSource });
    for (const op of [...plan.ops].reverse()) op.undo(bm);
    expect(bm.data.sampleFiles).toEqual(initial);
  });

  it('copies a library reference into an empty group slot and undoes the addition', () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    const source = { kind: 'library', entryKey: 'collection|clip' } as const;
    bm.data.sampleFiles = { 'soft-hitclap': source };
    const plan = buildSampleTransferOps(bm.data, 'soft-hitclap', { kind: 'group', index: 3 }, 'copy')!;
    expect(plan.replaced).toBe(false);
    plan.ops[0].do(bm);
    expect(bm.data.sampleFiles).toEqual({ 'soft-hitclap': source, 'soft-hitclap3': source });
    plan.ops[0].undo(bm);
    expect(bm.data.sampleFiles).toEqual({ 'soft-hitclap': source });
  });

  it('skips absent sources and same-slot drops', () => {
    const data = createEmptyBeatmapData();
    expect(buildSampleTransferOps(data, 'missing', cell, 'move')).toBeNull();
    expect(buildSampleTransferOps(data, 'constructor', cell, 'copy')).toBeNull();
    data.sampleFiles[dst] = { kind: 'embedded', filename: dst + '.wav' };
    expect(buildSampleTransferOps(data, dst, cell, 'copy')).toBeNull();
  });

  it('allocates after the highest group with a minimum new index of two', () => {
    const group = (index: number) => ({ index, cells: [], files: [], usage: { timingPoints: 0, objects: 0 } });
    expect(nextNewSampleIndex([])).toBe(2);
    expect(nextNewSampleIndex([group(-2), group(0)])).toBe(2);
    expect(nextNewSampleIndex([group(8), group(2)])).toBe(9);
  });
});

async function embeddedFixture(previous: string | null = 'old', mode: 'move' | 'copy' = 'copy') {
  const model = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(model);
  const assets = new ProjectAssetStore(createMemoryBackend());
  const filename = dst + '.wav';
  model.setSampleFile('src', { kind: 'embedded', filename: 'a.wav' });
  await assets.saveEmbeddedSample('a', 'a.wav', new Blob(['new']));
  if (previous !== null) {
    model.setSampleFile(dst, { kind: 'embedded', filename });
    await assets.saveEmbeddedSample('a', filename, new Blob([previous]));
  }
  const plan = buildSampleTransferOps(model.data, 'src', cell, mode)!;
  const scope = { projectId: 'a', difficultyId: 'hard', serial: 1, data: model.data, valid: true };
  const preview = vi.fn<(blob: Blob | null) => void>();
  const report = vi.fn();
  const run = (prepareLive?: () => Promise<undefined>) => commitEmbeddedEdit({
    assets, current: () => scope, sourceKey: 'src', dstKey: dst, filename, preview, report, prepareLive,
    commit: command => {
      history.begin('transfer');
      history.executeBatch([command, ...plan.ops]);
      history.end();
    },
  });
  const read = async (pid = 'a') => (await assets.loadEmbeddedSample(pid, filename))?.text() ?? null;
  return { model, history, scope, assets, preview, report, run, read, filename };
}

it.each(['move', 'copy'] as const)('P1-01 %s restores bytes and preview on undo/redo even at identical filename', async mode => {
  const s = await embeddedFixture('old', mode);
  await s.run();
  expect(await s.read()).toBe('new');
  s.history.undo();
  expect(await s.read()).toBe('old');
  expect(s.model.data.sampleFiles.src).toBeTruthy();
  s.history.redo();
  expect(await s.read()).toBe('new');
  expect(await Promise.all(s.preview.mock.calls.map(([blob]) => blob!.text()))).toEqual(['new', 'old', 'new']);
  expect(s.report).not.toHaveBeenCalled();
});

it('P1-01 deletes newly created bytes and survives rapid redo/undo', async () => {
  const s = await embeddedFixture(null);
  await s.run();
  s.history.undo(); s.history.redo(); s.history.undo();
  expect(await s.read()).toBeNull();
  expect(s.preview).toHaveBeenLastCalledWith(null, false);
});

it.each(['project', 'difficulty', 'serial', 'source', 'target', 'in-place', 'unmount'])(
  'P1-04 aborts on %s change during read', async change => {
    const s = await embeddedFixture();
    const save = vi.spyOn(s.assets, 'saveEmbeddedSample');
    const pending = s.run();
    if (change === 'in-place') Object.assign(s.model.data.sampleFiles.src, { filename: 'swapped.wav' });
    if (change === 'project') s.scope.projectId = 'b';
    if (change === 'difficulty') s.scope.difficultyId = 'other';
    if (change === 'serial') s.scope.serial++;
    if (change === 'unmount') s.scope.valid = false;
    if (change === 'source' || change === 'target') {
      s.model.setSampleFile(change === 'source' ? 'src' : dst, { kind: 'library', entryKey: 'replacement' });
    }
    await pending;
    expect(save).not.toHaveBeenCalled();
    expect(await s.read('b')).toBeNull();
    expect(s.history.canUndo).toBe(false);
    expect(s.preview).not.toHaveBeenCalled();
  });

it('P1-04 rolls back only its captured project after switching during save', async () => {
  const s = await embeddedFixture();
  const save = s.assets.saveEmbeddedSample.bind(s.assets);
  vi.spyOn(s.assets, 'saveEmbeddedSample').mockImplementationOnce(async (...args) => {
    await save(...args);
    s.scope.projectId = 'b';
  });
  await s.run();
  expect(await s.read()).toBe('old');
  expect(await s.read('b')).toBeNull();
  expect(s.history.canUndo).toBe(false);
  expect(s.preview).not.toHaveBeenCalled();
});

it.each(['undefined', 'throw'])('P1-04 upload failure (%s) leaves no edit', async mode => {
  const s = await embeddedFixture();
  await expect(s.run(async () => {
    if (mode === 'throw') throw new Error('offline');
    return undefined;
  })).rejects.toThrow();
  expect(await s.read()).toBe('old');
  expect(s.history.canUndo).toBe(false);
  expect(s.preview).not.toHaveBeenCalled();
});

it('P1-04 does not replace a newer destination during rollback', async () => {
  const s = await embeddedFixture();
  const save = s.assets.saveEmbeddedSample.bind(s.assets);
  vi.spyOn(s.assets, 'saveEmbeddedSample').mockImplementationOnce(async (...args) => {
    await save(...args);
    await save('a', s.filename, new Blob(['concurrent']));
  });
  await s.run();
  expect(await s.read()).toBe('concurrent');
  expect(s.history.canUndo).toBe(false);
});

it('P1-04 abandons an upload after the operation is superseded', async () => {
  const s = await embeddedFixture();
  await s.run(async () => { s.scope.serial++; return undefined; });
  expect(await s.read()).toBe('old');
  expect(s.preview).not.toHaveBeenCalled();
});

it('marks unreferenced embedded source for rename on move, not on copy or when still referenced', () => {
  const data = createEmptyBeatmapData();
  data.sampleFiles = { 'normal-slidertick': { kind: 'embedded', filename: 'normal-slidertick.wav' } };
  const target = { kind: 'cell', bank: 'normal', name: 'hitclap', index: 1 } as const;
  const movePlan = buildCompositeTransferOps(data, { kind: 'cell-key', sourceKey: 'normal-slidertick' }, target, 'move', 'replace')!;
  expect(movePlan.deleteEmbeddedSourceFilename).toBe('normal-slidertick.wav');
  expect(movePlan.nextSource).toEqual({ kind: 'embedded', filename: 'normal-hitclap.wav' });

  const copyPlan = buildCompositeTransferOps(data, { kind: 'cell-key', sourceKey: 'normal-slidertick' }, target, 'copy', 'replace')!;
  expect(copyPlan.deleteEmbeddedSourceFilename).toBeUndefined();

  const withOtherSlot = createEmptyBeatmapData();
  withOtherSlot.sampleFiles = {
    'normal-slidertick': { kind: 'embedded', filename: 'normal-slidertick.wav' },
    'soft-slidertick': {
      kind: 'composite',
      layers: [
        { kind: 'embedded', filename: 'normal-slidertick.wav' },
        { kind: 'embedded', filename: 'soft-slidertick.wav' },
      ],
    },
  };
  expect(
    buildCompositeTransferOps(withOtherSlot, { kind: 'cell-key', sourceKey: 'normal-slidertick' }, target, 'move', 'replace')!
      .deleteEmbeddedSourceFilename,
  ).toBeUndefined();

  expect(
    buildCompositeTransferOps(data, { kind: 'cell-key', sourceKey: 'normal-slidertick' }, target, 'move', 'replace', ['normal-slidertick.WAV'])!
      .deleteEmbeddedSourceFilename,
  ).toBeUndefined();

  const stashPlan = buildCompositeTransferOps(
    createEmptyBeatmapData(),
    { kind: 'stashed', stashId: 's1', originKey: 'normal-slidertick', source: { kind: 'embedded', filename: 'normal-slidertick.wav' } },
    { kind: 'cell', bank: 'soft', name: 'hitclap', index: 1 },
    'move',
    'replace',
  )!;
  expect(stashPlan.deleteEmbeddedSourceFilename).toBe('normal-slidertick.wav');
});

it('renames embedded bytes atomically and restores original filename on undo/redo', async () => {
  const model = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(model);
  const assets = new ProjectAssetStore(createMemoryBackend());
  model.setSampleFile('normal-slidertick', { kind: 'embedded', filename: 'normal-slidertick.wav' });
  await assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['tick-bytes']));
  const target = { kind: 'cell', bank: 'normal', name: 'hitclap', index: 1 } as const;
  const plan = buildCompositeTransferOps(model.data, { kind: 'cell-key', sourceKey: 'normal-slidertick' }, target, 'move', 'replace')!;
  const preview = vi.fn<(blob: Blob | null, forward: boolean) => void>();
  const previewRemoveSource = vi.fn<(blob: Blob | null, forward: boolean) => void>();
  const report = vi.fn();
  await commitEmbeddedEdit({
    assets,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 1, data: model.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: plan.needsEmbeddedCopyFromFilename,
    removeSourceFilename: plan.deleteEmbeddedSourceFilename,
    dstKey: plan.dstKey,
    filename: plan.nextSource.kind === 'embedded' ? plan.nextSource.filename : '',
    preview,
    previewRemoveSource,
    report,
    commit: cmd => {
      history.begin('转移谱面音效');
      history.executeBatch([cmd, ...plan.ops]);
      history.end();
    },
  });
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav'))?.text()).toBe('tick-bytes');
  expect(await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav')).toBeNull();
  expect(previewRemoveSource).toHaveBeenLastCalledWith(null, true);

  history.undo();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav')).toBeNull();
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('tick-bytes');
  expect(previewRemoveSource.mock.calls[1][1]).toBe(false);
  expect(await previewRemoveSource.mock.calls[1][0]!.text()).toBe('tick-bytes');

  history.redo();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav'))?.text()).toBe('tick-bytes');
  expect(await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav')).toBeNull();
  expect(previewRemoveSource).toHaveBeenLastCalledWith(null, true);
  expect(report).not.toHaveBeenCalled();
});

it('rolls back destination and preserves source when project switches or source changes during rename delete', async () => {
  const model = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(model);
  const assets = new ProjectAssetStore(createMemoryBackend());
  const scope = { projectId: 'p1', difficultyId: 'd1', serial: 1, data: model.data, valid: true };
  model.setSampleFile('normal-slidertick', { kind: 'embedded', filename: 'normal-slidertick.wav' });
  await assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['tick-bytes']));
  const origDelete = assets.deleteEmbeddedSample.bind(assets);
  vi.spyOn(assets, 'deleteEmbeddedSample').mockImplementationOnce(async (...args) => {
    await origDelete(...args);
    scope.projectId = 'p2';
  });
  const previewRemoveSource = vi.fn();
  await commitEmbeddedEdit({
    assets,
    current: () => scope,
    sourceKey: 'normal-slidertick',
    sourceFilename: 'normal-slidertick.wav',
    removeSourceFilename: 'normal-slidertick.wav',
    dstKey: 'normal-hitclap',
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource,
    report: vi.fn(),
    commit: cmd => { history.begin('move'); history.executeBatch([cmd]); history.end(); },
  });
  expect(await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav')).toBeNull();
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('tick-bytes');
  expect(history.canUndo).toBe(false);
  expect(previewRemoveSource).not.toHaveBeenCalled();

  const assets2 = new ProjectAssetStore(createMemoryBackend());
  await assets2.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['tick-bytes']));
  const origDelete2 = assets2.deleteEmbeddedSample.bind(assets2);
  vi.spyOn(assets2, 'deleteEmbeddedSample').mockImplementationOnce(async (...args) => {
    await origDelete2(...args);
    await assets2.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['concurrent-src']));
  });
  await commitEmbeddedEdit({
    assets: assets2,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 2, data: model.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: 'normal-slidertick.wav',
    removeSourceFilename: 'normal-slidertick.wav',
    dstKey: 'normal-hitclap',
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource: vi.fn(),
    report: vi.fn(),
    commit: cmd => { history.begin('move'); history.executeBatch([cmd]); history.end(); },
  });
  expect(await assets2.loadEmbeddedSample('p1', 'normal-hitclap.wav')).toBeNull();
  expect(await (await assets2.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('concurrent-src');
});

it('keeps embedded source when referenced by hitObject rawFilename or path aliases', () => {
  const target = { kind: 'cell', bank: 'normal', name: 'hitclap', index: 1 } as const;

  const withRaw = createEmptyBeatmapData();
  withRaw.sampleFiles = { 'normal-slidertick': { kind: 'embedded', filename: 'normal-slidertick.wav' } };
  withRaw.hitObjects.push({
    id: 'o1',
    kind: 'circle',
    time: 100,
    x: 256,
    y: 192,
    newCombo: false,
    comboOffset: 0,
    hitSound: { whistle: false, finish: false, clap: false },
    hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0, rawFilename: './normal-slidertick.wav' },
  });
  expect(
    buildCompositeTransferOps(withRaw, { kind: 'cell-key', sourceKey: 'normal-slidertick' }, target, 'move', 'replace')!
      .deleteEmbeddedSourceFilename,
  ).toBeUndefined();

  const withAlias = createEmptyBeatmapData();
  withAlias.sampleFiles = { 'normal-slidertick': { kind: 'embedded', filename: 'normal-slidertick.wav' } };
  expect(
    buildCompositeTransferOps(
      withAlias,
      { kind: 'cell-key', sourceKey: 'normal-slidertick' },
      target,
      'move',
      'replace',
      ['./normal-slidertick.wav'],
    )!.deleteEmbeddedSourceFilename,
  ).toBeUndefined();
  expect(
    buildCompositeTransferOps(
      withAlias,
      { kind: 'cell-key', sourceKey: 'normal-slidertick' },
      target,
      'move',
      'replace',
      ['.\\normal-slidertick.wav'],
    )!.deleteEmbeddedSourceFilename,
  ).toBeUndefined();
});

it('rolls back destination when source delete throws, and still restores source if destination rollback fails', async () => {
  const model = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(model);
  const assets = new ProjectAssetStore(createMemoryBackend());
  await assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['tick-bytes']));
  await assets.saveEmbeddedSample('p1', 'normal-hitclap.wav', new Blob(['prev-dst']));
  vi.spyOn(assets, 'deleteEmbeddedSample').mockRejectedValueOnce(new Error('disk delete fail'));
  await expect(commitEmbeddedEdit({
    assets,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 1, data: model.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: 'normal-slidertick.wav',
    removeSourceFilename: 'normal-slidertick.wav',
    dstKey: 'normal-hitclap',
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource: vi.fn(),
    report: vi.fn(),
    commit: cmd => { history.begin('move'); history.executeBatch([cmd]); history.end(); },
  })).rejects.toThrow('disk delete fail');
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav'))?.text()).toBe('prev-dst');
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('tick-bytes');
  expect(history.canUndo).toBe(false);

  const assets2 = new ProjectAssetStore(createMemoryBackend());
  const scope = { projectId: 'p1', difficultyId: 'd1', serial: 1, data: model.data, valid: true };
  await assets2.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['tick-bytes']));
  const origDelete = assets2.deleteEmbeddedSample.bind(assets2);
  vi.spyOn(assets2, 'deleteEmbeddedSample').mockImplementationOnce(async (...args) => {
    await origDelete(...args);
    scope.projectId = 'p2';
  }).mockRejectedValueOnce(new Error('dst rollback fail'));
  await commitEmbeddedEdit({
    assets: assets2,
    current: () => scope,
    sourceKey: 'normal-slidertick',
    sourceFilename: 'normal-slidertick.wav',
    removeSourceFilename: 'normal-slidertick.wav',
    dstKey: 'normal-hitclap',
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource: vi.fn(),
    report: vi.fn(),
    commit: cmd => { history.begin('move'); history.executeBatch([cmd]); history.end(); },
  });
  expect(await (await assets2.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('tick-bytes');
});

it('preserves bytes across round-trip move A->B->A and double undo/redo', async () => {
  const model = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(model);
  const assets = new ProjectAssetStore(createMemoryBackend());
  model.setSampleFile('normal-slidertick', { kind: 'embedded', filename: 'normal-slidertick.wav' });
  await assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['only-bytes']));

  const plan1 = buildCompositeTransferOps(
    model.data,
    { kind: 'cell-key', sourceKey: 'normal-slidertick' },
    { kind: 'cell', bank: 'normal', name: 'hitclap', index: 1 },
    'move',
    'replace',
  )!;
  await commitEmbeddedEdit({
    assets,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 1, data: model.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: plan1.needsEmbeddedCopyFromFilename,
    removeSourceFilename: plan1.deleteEmbeddedSourceFilename,
    dstKey: plan1.dstKey,
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource: vi.fn(),
    report: vi.fn(),
    commit: cmd => { history.begin('move1'); history.executeBatch([cmd, ...plan1.ops]); history.end(); },
  });

  const plan2 = buildCompositeTransferOps(
    model.data,
    { kind: 'cell-key', sourceKey: 'normal-hitclap' },
    { kind: 'cell', bank: 'normal', name: 'slidertick', index: 1 },
    'move',
    'replace',
  )!;
  await commitEmbeddedEdit({
    assets,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 2, data: model.data, valid: true }),
    sourceKey: 'normal-hitclap',
    sourceFilename: plan2.needsEmbeddedCopyFromFilename,
    removeSourceFilename: plan2.deleteEmbeddedSourceFilename,
    dstKey: plan2.dstKey,
    filename: 'normal-slidertick.wav',
    preview: vi.fn(),
    previewRemoveSource: vi.fn(),
    report: vi.fn(),
    commit: cmd => { history.begin('move2'); history.executeBatch([cmd, ...plan2.ops]); history.end(); },
  });

  history.undo();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav'))?.text()).toBe('only-bytes');
  expect(await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav')).toBeNull();

  history.undo();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('only-bytes');
  expect(await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav')).toBeNull();

  history.redo();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav'))?.text()).toBe('only-bytes');
  expect(await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav')).toBeNull();

  history.redo();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('only-bytes');
  expect(await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav')).toBeNull();
});

it('writes before deleting on undo/redo so a write failure never loses both files', async () => {
  const model = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(model);
  const assets = new ProjectAssetStore(createMemoryBackend());
  await assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['tick-bytes']));
  const report = vi.fn();
  await commitEmbeddedEdit({
    assets,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 1, data: model.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: 'normal-slidertick.wav',
    removeSourceFilename: 'normal-slidertick.wav',
    dstKey: 'normal-hitclap',
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource: vi.fn(),
    report,
    commit: cmd => { history.begin('move'); history.executeBatch([cmd]); history.end(); },
  });

  vi.spyOn(assets, 'saveEmbeddedSample').mockRejectedValueOnce(new Error('undo save fail'));
  history.undo();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav'))?.text()).toBe('tick-bytes');
  expect(report).toHaveBeenCalledTimes(1);
});

it('keeps source file when canRemoveSource returns false', async () => {
  const model = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(model);
  const assets = new ProjectAssetStore(createMemoryBackend());
  await assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['tick-bytes']));
  const previewRemoveSource = vi.fn();
  await commitEmbeddedEdit({
    assets,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 1, data: model.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: 'normal-slidertick.wav',
    removeSourceFilename: 'normal-slidertick.wav',
    canRemoveSource: async () => false,
    dstKey: 'normal-hitclap',
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource,
    report: vi.fn(),
    commit: cmd => { history.begin('move'); history.executeBatch([cmd]); history.end(); },
  });
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav'))?.text()).toBe('tick-bytes');
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('tick-bytes');
  expect(previewRemoveSource).not.toHaveBeenCalled();
});

it('survives immediate rapid undo/redo sequences without losing bytes', async () => {
  const model = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(model);
  const assets = new ProjectAssetStore(createMemoryBackend());
  model.setSampleFile('normal-slidertick', { kind: 'embedded', filename: 'normal-slidertick.wav' });
  await assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['only-bytes']));

  const plan1 = buildCompositeTransferOps(
    model.data,
    { kind: 'cell-key', sourceKey: 'normal-slidertick' },
    { kind: 'cell', bank: 'normal', name: 'hitclap', index: 1 },
    'move',
    'replace',
  )!;
  await commitEmbeddedEdit({
    assets,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 1, data: model.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: plan1.needsEmbeddedCopyFromFilename,
    removeSourceFilename: plan1.deleteEmbeddedSourceFilename,
    dstKey: plan1.dstKey,
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource: vi.fn(),
    report: vi.fn(),
    commit: cmd => { history.begin('move1'); history.executeBatch([cmd, ...plan1.ops]); history.end(); },
  });

  history.undo();
  history.redo();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav'))?.text()).toBe('only-bytes');
  expect(await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav')).toBeNull();

  const plan2 = buildCompositeTransferOps(
    model.data,
    { kind: 'cell-key', sourceKey: 'normal-hitclap' },
    { kind: 'cell', bank: 'normal', name: 'slidertick', index: 1 },
    'move',
    'replace',
  )!;
  await commitEmbeddedEdit({
    assets,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 2, data: model.data, valid: true }),
    sourceKey: 'normal-hitclap',
    sourceFilename: plan2.needsEmbeddedCopyFromFilename,
    removeSourceFilename: plan2.deleteEmbeddedSourceFilename,
    dstKey: plan2.dstKey,
    filename: 'normal-slidertick.wav',
    preview: vi.fn(),
    previewRemoveSource: vi.fn(),
    report: vi.fn(),
    commit: cmd => { history.begin('move2'); history.executeBatch([cmd, ...plan2.ops]); history.end(); },
  });

  history.undo();
  history.undo();
  history.redo();
  history.redo();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('only-bytes');
  expect(await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav')).toBeNull();
});

it('protects externally uploaded same-name source on undo and redo', async () => {
  const model = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(model);
  const assets = new ProjectAssetStore(createMemoryBackend());
  await assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['old-tick']));
  await commitEmbeddedEdit({
    assets,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 1, data: model.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: 'normal-slidertick.wav',
    removeSourceFilename: 'normal-slidertick.wav',
    dstKey: 'normal-hitclap',
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource: vi.fn(),
    report: vi.fn(),
    commit: cmd => { history.begin('move'); history.executeBatch([cmd]); history.end(); },
  });
  await assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['new-uploaded']));
  const previewRemove = vi.fn();
  const modelU = new EditorBeatmap(createEmptyBeatmapData());
  const historyU = new EditorHistory(modelU);
  const assetsU = new ProjectAssetStore(createMemoryBackend());
  await assetsU.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['old-u']));
  await commitEmbeddedEdit({
    assets: assetsU,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 1, data: modelU.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: 'normal-slidertick.wav',
    removeSourceFilename: 'normal-slidertick.wav',
    dstKey: 'normal-hitclap',
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource: previewRemove,
    report: vi.fn(),
    commit: cmd => { historyU.begin('move'); historyU.executeBatch([cmd]); historyU.end(); },
  });
  await assetsU.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['new-u']));
  historyU.undo();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(previewRemove).toHaveBeenCalledTimes(1);
  expect(await (await assetsU.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('new-u');
  history.undo();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('new-uploaded');
  history.redo();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('new-uploaded');
});

it('updates committed versions after live redo so rejection rollback restores source', async () => {
  const model = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(model);
  const assets = new ProjectAssetStore(createMemoryBackend());
  await assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['tick-bytes']));
  let latestCommitted: { version: number; removedSource?: { filename: string; version: number } } | undefined;
  await commitEmbeddedEdit({
    assets,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 1, data: model.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: 'normal-slidertick.wav',
    removeSourceFilename: 'normal-slidertick.wav',
    dstKey: 'normal-hitclap',
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource: vi.fn(),
    report: vi.fn(),
    prepareLive: async () => (_forward, committed) => { latestCommitted = committed; },
    commit: cmd => { history.begin('move'); history.executeBatch([cmd]); history.end(); },
  });
  history.undo();
  await new Promise(resolve => setTimeout(resolve, 20));
  history.redo();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(latestCommitted?.version).toBe(assets.embeddedVersion('p1', 'normal-hitclap.wav'));
  expect(latestCommitted?.removedSource?.version).toBe(assets.embeddedVersion('p1', 'normal-slidertick.wav'));
});

it('protects external upload interleaved with undo and clears source preview on rapid undo/redo', async () => {
  const model = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(model);
  const assets = new ProjectAssetStore(createMemoryBackend());
  await assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['old-tick']));
  await commitEmbeddedEdit({
    assets,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 1, data: model.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: 'normal-slidertick.wav',
    removeSourceFilename: 'normal-slidertick.wav',
    dstKey: 'normal-hitclap',
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource: vi.fn(),
    report: vi.fn(),
    commit: cmd => { history.begin('move'); history.executeBatch([cmd]); history.end(); },
  });
  history.undo();
  void assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['external-new']));
  await new Promise(resolve => setTimeout(resolve, 25));
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('external-new');
  history.redo();
  await new Promise(resolve => setTimeout(resolve, 25));
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('external-new');

  const model2 = new EditorBeatmap(createEmptyBeatmapData());
  const history2 = new EditorHistory(model2);
  const assets2 = new ProjectAssetStore(createMemoryBackend());
  await assets2.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['tick-bytes']));
  const previewRemoveSource2 = vi.fn();
  let latest2: { version: number; removedSource?: { filename: string; version: number } } | undefined;
  await commitEmbeddedEdit({
    assets: assets2,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 1, data: model2.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: 'normal-slidertick.wav',
    removeSourceFilename: 'normal-slidertick.wav',
    dstKey: 'normal-hitclap',
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource: previewRemoveSource2,
    report: vi.fn(),
    prepareLive: async () => (_forward, committed) => { latest2 = committed; },
    commit: cmd => { history2.begin('move'); history2.executeBatch([cmd]); history2.end(); },
  });
  history2.undo();
  history2.redo();
  await new Promise(resolve => setTimeout(resolve, 25));
  expect(previewRemoveSource2).toHaveBeenLastCalledWith(null, true);
  expect(latest2?.version).toBe(assets2.embeddedVersion('p1', 'normal-hitclap.wav'));
  expect(latest2?.removedSource?.version).toBe(assets2.embeddedVersion('p1', 'normal-slidertick.wav'));
});

it('keeps distinct-case source intact and reports removedSource version to prepareLive', async () => {
  const model = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(model);
  const assets = new ProjectAssetStore(createMemoryBackend());
  await assets.saveEmbeddedSample('p1', 'NORMAL-SLIDERTICK.WAV', new Blob(['upper']));
  await assets.saveEmbeddedSample('p1', 'normal-slidertick.wav', new Blob(['lower']));
  let capturedRemoved: { filename: string; blob: Blob | null; version: number } | undefined;
  await commitEmbeddedEdit({
    assets,
    current: () => ({ projectId: 'p1', difficultyId: 'd1', serial: 1, data: model.data, valid: true }),
    sourceKey: 'normal-slidertick',
    sourceFilename: 'normal-slidertick.wav',
    removeSourceFilename: 'normal-slidertick.wav',
    dstKey: 'normal-hitclap',
    filename: 'normal-hitclap.wav',
    preview: vi.fn(),
    previewRemoveSource: vi.fn(),
    report: vi.fn(),
    prepareLive: async () => (_forward, committed) => {
      capturedRemoved = committed.removedSource;
    },
    commit: cmd => { history.begin('move'); history.executeBatch([cmd]); history.end(); },
  });
  expect(await (await assets.loadEmbeddedSample('p1', 'NORMAL-SLIDERTICK.WAV'))?.text()).toBe('upper');
  expect(await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav')).toBeNull();
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-hitclap.wav'))?.text()).toBe('lower');
  expect(capturedRemoved?.filename).toBe('normal-slidertick.wav');
  expect(capturedRemoved?.version).toBe(assets.embeddedVersion('p1', 'normal-slidertick.wav'));

  history.undo();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(await (await assets.loadEmbeddedSample('p1', 'NORMAL-SLIDERTICK.WAV'))?.text()).toBe('upper');
  expect(await (await assets.loadEmbeddedSample('p1', 'normal-slidertick.wav'))?.text()).toBe('lower');
});
