import { describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { createMemoryBackend, ProjectAssetStore } from '@/editor/persistence/localStore';
import { SetSampleFileCommand } from '@/editor/history/commands';
import {
  BEATMAP_SAMPLE_DRAG_TYPE, commitEmbeddedEdit, buildSampleTransferOps, buildTransferredFilename,
  decodeBeatmapSampleDrag, encodeBeatmapSampleDrag, nextNewSampleIndex,
  resolveSampleTransferTarget,
} from '@/editor/hitsound/beatmapSampleTransfer';

const cell = { kind: 'cell', bank: 'drum', name: 'sliderslide', index: 2 } as const;
const dst = 'drum-sliderslide2';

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
