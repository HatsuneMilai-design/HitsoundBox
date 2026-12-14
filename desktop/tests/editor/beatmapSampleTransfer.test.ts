import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { SetSampleFileCommand } from '@/editor/history/commands';
import {
  BEATMAP_SAMPLE_DRAG_TYPE, buildSampleTransferOps, buildTransferredFilename,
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
