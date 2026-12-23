import { combineSampleSources, normalizeSampleSource, removeCompositeLayer, sameSampleSource,
  collectEmbeddedFilenames, collectLibraryEntryKeys } from '@/editor/hitsound/compositeSamples';
import { mixPcmTracks, resamplePcmChannels, mergeCompositeSampleBytes } from '@/editor/export/compositeAudioMerge';
import { describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData, type BeatmapSampleLayer } from '@/editor/beatmap/types';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { buildBeatmapFromSongSetup, draftFromBeatmap } from '@/editor/beatmap/songSetup';
import { SetSampleFileCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { applyOpsAsTransaction } from '@/editor/hitsound/soundEditOps';
import { buildCollisionSafeTransferredFilename, buildCompositeTransferOps, buildSampleTransferOps,
  commitEmbeddedEdit, formatEmbeddedDisplayFilename } from '@/editor/hitsound/beatmapSampleTransfer';
import { addEmbeddedSampleFileOps, addSampleFileOps, previewSampleFileName } from '@/editor/hitsound/addSample';
import { buildSampleGroups, createSampleStashCommands, type StashedSampleEntry } from '@/editor/hitsound/sampleGroups';
import { buildRebindCommands, findMissingRefs } from '@/editor/hitsound/libraryBinding';
import { SampleResolver } from '@/editor/hitsound/sampleResolver';
import { EditorAuditioner } from '@/editor/hitsound/audition';
import { HitSoundScheduler } from '@/editor/hitsound/scheduler';
import { SlideLoopPlayer } from '@/editor/hitsound/slideLoop';
import type { SampleCache } from '@/editor/hitsound/sampleCache';
import type { EditorClockLike } from '@/editor/core/editorClock';
import { buildBeatmapFiles } from '@/editor/export/oszExport';
import { validateTransferredBeatmap } from '@/editor/cloud/transferBundle';
import { isValidLiveOp, isValidSnapshotBeatmap, liveOpUsesPipeLibraryKey } from '@/editor/live/protocol';
import { buildLiveOpFromEvents } from '@/editor/live/beatmapSync';
import { collectBeatmapFileItems } from '@/editor/persistence/beatmapFiles';
import { createMemoryBackend, ProjectAssetStore } from '@/editor/persistence/localStore';

const embedded = { kind: 'embedded', filename: 'Kick.WAV' } as const;
const builtin = { kind: 'default', bank: 'soft', name: 'hitclap' } as const;
const library = { kind: 'library', entryKey: '/sounds|kick.wav' } as const;
const composite = (...layers: BeatmapSampleLayer[]) => ({ kind: 'composite' as const, layers });
const key = 'normal-hitnormal2';
const cell = { kind: 'cell', bank: 'normal', name: 'hitnormal', index: 2 } as const;
const drag = { kind: 'cell-key', sourceKey: 'soft-hitclap' } as const;
function map(...layers: BeatmapSampleLayer[]) {
  const data = createEmptyBeatmapData();
  data.sampleFiles[key] = composite(...layers);
  return data;
}

describe('sample stash history', () => {
  const wav = { ...embedded, filename: key + '.wav' };
  function session() {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    const history = new EditorHistory(bm);
    const assets = new ProjectAssetStore(createMemoryBackend());
    let entries: StashedSampleEntry[] = [];
    let seq = 0;
    const commands = createSampleStashCommands(update => { entries = update(entries); }, () => String(++seq));
    const visible = () => buildSampleGroups(bm.data, entries).groups.find(g => g.index === 2)?.stashedFiles ?? [];
    const unmount = () => {
      const source = bm.data.sampleFiles[key];
      applyOpsAsTransaction(history, '卸下', [
        new SetSampleFileCommand(key, source, null), commands.makeStashCommand(key, source),
      ]);
    };
    const remove = () => {
      const source = bm.data.sampleFiles[key];
      applyOpsAsTransaction(history, '删除', [
        new SetSampleFileCommand(key, source, null), commands.makeDismissMatchingStashCommand(2, source),
      ]);
    };
    const importWav = async () => {
      const prev = bm.data.sampleFiles[key] ?? null;
      const used = entries.flatMap(entry => collectEmbeddedFilenames(entry.source));
      if (prev) used.push(...collectEmbeddedFilenames(prev));
      const filename = buildCollisionSafeTransferredFilename(key, 'new.wav', bm.data, used);
      const { ops } = addEmbeddedSampleFileOps(bm.data, cell.bank, cell.name, cell.index, filename);
      await commitEmbeddedEdit({
        assets, dstKey: key, filename, localFile: new Blob(['new']), preview: vi.fn(), report: vi.fn(),
        current: () => ({ projectId: 'p', difficultyId: null, serial: 1, valid: true, data: bm.data }),
        commit: bytes => applyOpsAsTransaction(history, '导入', [
          bytes, ...ops, ...(prev ? [commands.makeStashCommand(key, prev)] : []),
        ]),
      });
      return filename;
    };
    const read = async (filename: string) => (await assets.loadEmbeddedSample('p', filename))?.text();
    return { ...commands, bm, history, assets, entries: () => entries, visible, unmount, remove, importWav, read };
  }

  it('拖回原格时同时暂存被替换项，撤销恢复原 ID，重做再次交换', () => {
    const s = session();
    s.bm.data.sampleFiles[key] = wav;
    s.unmount();
    const [entry] = s.visible();
    applyOpsAsTransaction(s.history, '设置目标', [new SetSampleFileCommand(key, null, library)]);
    const plan = buildCompositeTransferOps(s.bm.data, {
      kind: 'stashed', stashId: entry.id, originKey: entry.originKey, source: entry.source,
    }, cell, 'move', 'replace')!;
    applyOpsAsTransaction(s.history, '拖回', [
      ...plan.ops, s.makeStashCommand(plan.dstKey, plan.replacedSource!), s.makeUnstashCommand(entry),
    ]);
    const swapped = s.visible();
    expect(swapped).toEqual([expect.objectContaining({ source: library })]);
    expect(s.bm.data.sampleFiles[key]).toEqual(wav);
    s.history.undo();
    expect(s.entries()).toEqual([entry]);
    expect(s.visible()).toEqual([entry]);
    expect(s.bm.data.sampleFiles[key]).toEqual(library);
    s.history.redo();
    expect(s.entries()).toEqual(swapped);
    expect(s.bm.data.sampleFiles[key]).toEqual(wav);
    s.history.undo();
    s.history.undo();
    s.history.undo();
    expect(s.entries()).toEqual([]);
    expect(s.bm.data.sampleFiles[key]).toEqual(wav);
  });

  it('导入后卸下，连续撤销两次不留无字节的行，重做恢复字节和暂存项', async () => {
    const s = session();
    const filename = await s.importWav();
    s.unmount();
    const before = s.visible();
    expect(before).toEqual([expect.objectContaining({ source: wav })]);
    s.history.undo();
    expect(s.entries()).toEqual([]);
    expect(s.bm.data.sampleFiles[key]).toEqual(wav);
    s.history.undo();
    expect(s.bm.data.sampleFiles[key]).toBeUndefined();
    expect(s.visible()).toEqual([]);
    expect(await s.read(filename)).toBeUndefined();
    s.history.redo();
    s.history.redo();
    expect(await s.read(filename)).toBe('new');
    expect(s.visible()).toEqual(before);
    expect(s.bm.data.sampleFiles[key]).toBeUndefined();
  });

  it('撤销移除单层时恢复组合并清除该行，重做只保留被移除层', () => {
    const s = session();
    const mix = composite(wav, builtin);
    s.bm.data.sampleFiles[key] = mix;
    applyOpsAsTransaction(s.history, '移除单层', [
      new SetSampleFileCommand(key, mix, removeCompositeLayer(mix, 0)), s.makeStashCommand(key, mix.layers[0]),
    ]);
    expect(s.visible().map(e => e.source)).toEqual([wav]);
    s.history.undo();
    expect(s.bm.data.sampleFiles[key]).toEqual(mix);
    expect(s.visible()).toEqual([]);
    s.history.redo();
    expect(s.bm.data.sampleFiles[key]).toEqual(builtin);
    expect(s.visible().map(e => e.source)).toEqual([wav]);
  });

  it('撤销卸下后点已挂载行 ×，撤销和重做删除都不会复活暂存项', () => {
    const s = session();
    s.bm.data.sampleFiles[key] = wav;
    s.unmount();
    s.history.undo();
    s.remove();
    expect(s.visible()).toEqual([]);
    s.history.undo();
    expect(s.bm.data.sampleFiles[key]).toEqual(wav);
    expect(s.entries()).toEqual([]);
    s.history.redo();
    expect(s.bm.data.sampleFiles[key]).toBeUndefined();
    expect(s.visible()).toEqual([]);
  });

  it('删除隐藏同源记录时保留异组记录，撤销去重操作不会误删旧记录', () => {
    const s = session();
    s.bm.data.sampleFiles[key] = wav;
    applyOpsAsTransaction(s.history, '已有暂存', [
      s.makeStashCommand('soft-hitclap2', wav), s.makeStashCommand('soft-hitclap3', wav),
    ]);
    const before = s.entries();
    expect(before).toHaveLength(2);
    expect(s.visible()).toEqual([]);
    s.unmount();
    expect(s.visible()).toEqual([before[0]]);
    s.history.undo();
    expect(s.entries()).toEqual(before);
    s.remove();
    expect(s.entries()).toEqual([before[1]]);
    s.history.undo();
    expect(s.entries()).toEqual(before);
    expect(s.visible()).toEqual([]);
    s.history.redo();
    expect(s.entries()).toEqual([before[1]]);
  });

  it('本地导入保留原格和暂存引用的字节，撤销重做同步替换表与暂存列表', async () => {
    const s = session();
    const other = { ...wav, filename: key + '__2.WAV' };
    s.bm.data.sampleFiles[key] = wav;
    await s.assets.saveEmbeddedSample('p', wav.filename, new Blob(['old']));
    await s.assets.saveEmbeddedSample('p', other.filename, new Blob(['other']));
    applyOpsAsTransaction(s.history, '已有暂存', [s.makeStashCommand(key, other)]);
    const filename = await s.importWav();
    expect(filename).toBe(key + '__3.wav');
    expect(s.visible().map(e => e.source)).toEqual([other, wav]);
    expect(await s.read(wav.filename)).toBe('old');
    expect(await s.read(filename)).toBe('new');
    s.history.undo();
    expect(s.bm.data.sampleFiles[key]).toEqual(wav);
    expect(s.entries().map(e => e.source)).toEqual([other]);
    expect(await s.read(filename)).toBeUndefined();
    s.history.redo();
    expect(s.bm.data.sampleFiles[key]).toEqual({ ...wav, filename });
    expect(s.visible().map(e => e.source)).toEqual([other, wav]);
    expect(await s.read(wav.filename)).toBe('old');
    expect(await s.read(other.filename)).toBe('other');
    expect(await s.read(filename)).toBe('new');
  });

  it('音效库加入覆盖组合时整组暂存，撤销重做与格子同步', () => {
    const s = session();
    const mix = composite(wav, builtin);
    s.bm.data.sampleFiles[key] = mix;
    const { key: dst, replaces, ops } = addSampleFileOps(s.bm.data, cell.bank, cell.name, cell.index, library.entryKey);
    applyOpsAsTransaction(s.history, '加入', [...ops, ...(replaces ? [s.makeStashCommand(dst, replaces)] : [])]);
    expect(s.bm.data.sampleFiles[key]).toEqual(library);
    expect(s.visible().map(e => e.source)).toEqual([mix]);
    s.history.undo();
    expect(s.bm.data.sampleFiles[key]).toEqual(mix);
    expect(s.entries()).toEqual([]);
    s.history.redo();
    expect(s.bm.data.sampleFiles[key]).toEqual(library);
    expect(s.visible().map(e => e.source)).toEqual([mix]);
  });
});

describe('stashed sample transfers', () => {
  const original = { ...embedded, filename: key + '.WAV' };
  const stash = { kind: 'stashed', stashId: 's', originKey: key, source: original } as const;

  it('reuses an unshared original file in its cell or group without writing bytes', () => {
    const data = createEmptyBeatmapData();
    for (const target of [cell, { kind: 'group', index: 2 } as const]) {
      const plan = buildCompositeTransferOps(data, stash, target, 'move', 'replace')!;
      expect(plan).toMatchObject({ dstKey: key, nextSource: original, replaced: false });
      expect(plan.nextSource).not.toBe(original);
      expect(plan.ops).toHaveLength(1);
      expect(plan.needsEmbeddedCopyFromKey).toBeUndefined();
      expect(plan.needsEmbeddedCopyFromFilename).toBeUndefined();
    }
  });

  it('uses the origin bank and sound for a new group, and allows arbitrary origins only on cells', () => {
    const data = createEmptyBeatmapData();
    const group = { kind: 'group', index: 5 } as const;
    const src = { ...stash, source: composite(library, builtin) };
    const plan = buildCompositeTransferOps(data, src, group, 'move', 'replace')!;
    expect(plan).toMatchObject({ dstKey: 'normal-hitnormal5', nextSource: src.source });
    expect(plan.nextSource).not.toBe(src.source);
    const other = { ...src, originKey: 'kick' };
    expect(buildCompositeTransferOps(data, other, group, 'move', 'replace')).toBeNull();
    expect(buildCompositeTransferOps(data, other, cell, 'move', 'replace')?.dstKey).toBe(key);
  });

  it('blocks full or overflowing moves and permits an exact fit or a truncated copy', () => {
    const src = { ...stash, source: composite(library, embedded) };
    for (const count of [7, 8]) {
      const data = map(...Array(count).fill(builtin));
      expect(buildCompositeTransferOps(data, src, cell, 'move', 'combine')).toMatchObject({ truncated: true, ops: [] });
      const copy = buildCompositeTransferOps(data, src, cell, 'copy', 'combine')!;
      expect(copy.truncated).toBe(true);
      expect(copy.ops).toHaveLength(count === 8 ? 0 : 1);
    }
    const base = Array(6).fill(builtin);
    const exact = buildCompositeTransferOps(map(...base), src, cell, 'move', 'combine')!;
    expect(exact).toMatchObject({ nextSource: composite(...base, library, embedded), combined: true, truncated: false });
    expect(exact.replacedSource).toBeUndefined();
  });

  it('reserves filenames across stashes, imports and other mounted layers ignoring case', () => {
    const data = createEmptyBeatmapData();
    const names = [original.filename, key + '__2.WAV'];
    expect(buildCollisionSafeTransferredFilename(key, 'in.wav', data, names)).toBe(key + '__3.wav');
    expect(buildCompositeTransferOps(data, stash, cell, 'copy', 'replace', names)).toMatchObject({
      nextSource: { filename: key + '__3.wav' }, needsEmbeddedCopyFromFilename: original.filename,
    });
    data.sampleFiles[drag.sourceKey] = composite({ ...embedded, filename: key + '.wav' }, library);
    expect(buildCompositeTransferOps(data, stash, cell, 'move', 'replace')).toMatchObject({
      nextSource: { filename: key + '__2.wav' }, needsEmbeddedCopyFromFilename: original.filename,
    });
    data.sampleFiles[drag.sourceKey] = embedded;
    expect(buildCompositeTransferOps(data, drag, cell, 'move', 'replace', names)?.nextSource)
      .toEqual({ kind: 'embedded', filename: key + '__3.wav' });
  });

  it('copies from a filename alone to another cell and undoes the byte and slot changes together', async () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    const history = new EditorHistory(bm);
    const assets = new ProjectAssetStore(createMemoryBackend());
    const prev = composite(builtin, library);
    bm.data.sampleFiles[drag.sourceKey] = prev;
    const target = { kind: 'cell', bank: 'soft', name: 'hitclap', index: 1 } as const;
    const plan = buildCompositeTransferOps(bm.data, stash, target, 'move', 'replace')!;
    const filename = drag.sourceKey + '.wav';
    expect(plan).toMatchObject({ dstKey: drag.sourceKey, nextSource: { kind: 'embedded', filename },
      replaced: true, replacedSource: prev, needsEmbeddedCopyFromFilename: original.filename });
    expect(plan.replacedSource).not.toBe(prev);
    expect(plan.needsEmbeddedCopyFromKey).toBeUndefined();
    await assets.saveEmbeddedSample('p', original.filename, new Blob(['source']));
    await assets.saveEmbeddedSample('p', filename, new Blob(['old']));
    await commitEmbeddedEdit({
      assets, sourceFilename: plan.needsEmbeddedCopyFromFilename, dstKey: plan.dstKey, filename,
      current: () => ({ projectId: 'p', difficultyId: null, serial: 1, valid: true, data: bm.data }),
      preview: vi.fn(), report: vi.fn(),
      commit: bytes => applyOpsAsTransaction(history, 'mount', [bytes, ...plan.ops]),
    });
    const read = async (name: string) => (await assets.loadEmbeddedSample('p', name))?.text();
    expect(bm.data.sampleFiles).toEqual({ [drag.sourceKey]: plan.nextSource });
    expect(await read(filename)).toBe('source');
    history.undo();
    expect(history.canUndo).toBe(false);
    expect(bm.data.sampleFiles).toEqual({ [drag.sourceKey]: prev });
    expect(await read(filename)).toBe('old');
    expect(await read(original.filename)).toBe('source');
  });
});

describe('composite edits', () => {
  it('keeps the old panel label readable without changing the actual cell source', () => {
    const data = map(embedded, builtin);
    const group = buildSampleGroups(data).groups[0];
    expect(group.cells.find(c => c.key === key)?.source).toBe(data.sampleFiles[key]);
    expect(group.cells.find(c => !c.key)?.source).toBeNull();
    const row = group.files[0].source;
    if (row.kind !== 'embedded') expect(row.entryKey.slice(0)).toBeTruthy();
  });

  it('isolates editor, history and difficulty copies from later layer edits', () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    const src = composite(embedded, builtin);
    const command = new SetSampleFileCommand(key, null, src);
    bm.setSampleFile(key, src);
    src.layers.pop();
    expect.soft(bm.data.sampleFiles[key]).toEqual(composite(embedded, builtin));
    bm.setSampleFile(key, null, { recordUnmounted: false });
    expect(command.do(bm).applied).toBe(true);
    expect.soft(bm.data.sampleFiles[key]).toEqual(composite(embedded, builtin));
    const copy = buildBeatmapFromSongSetup(bm.data, draftFromBeatmap(bm.data, 'edit'), { mode: 'edit' });
    const current = bm.data.sampleFiles[key];
    if (current.kind === 'composite') current.layers.length = 0;
    expect(command.undo(bm)).toMatchObject({ applied: false, skippedConflicts: 1 });
    expect(bm.data.sampleFiles[key]).toEqual({ kind: 'composite', layers: [] });
    bm.setSampleFile(key, null, { recordUnmounted: false });
    command.do(bm);
    expect.soft(copy.sampleFiles[key]).toEqual(composite(embedded, builtin));
    expect(bm.data.sampleFiles[key]).toEqual(composite(embedded, builtin));
  });

  it('moves a composite without renaming or aliasing its embedded bytes and undoes both sides', () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    const src = composite(embedded, builtin);
    bm.data.sampleFiles[drag.sourceKey] = src;
    const plan = buildSampleTransferOps(bm.data, drag.sourceKey, cell, 'move')!;
    expect(plan.nextSource).toEqual(src);
    expect(plan.nextSource).not.toBe(src);
    plan.ops.forEach(op => op.do(bm));
    expect(bm.data.sampleFiles).toEqual({ [key]: src });
    plan.ops.slice().reverse().forEach(op => op.undo(bm));
    expect(bm.data.sampleFiles).toEqual({ [drag.sourceKey]: src });
  });

  it('distinguishes a byte copy from a combine and enforces group, self and index rules', () => {
    const data = createEmptyBeatmapData();
    data.sampleFiles[drag.sourceKey] = embedded;
    const transfer = (action: 'combine' | 'replace') => buildCompositeTransferOps(data, drag, cell, 'move', action)!;
    for (const action of ['replace', 'combine'] as const) {
      expect(transfer(action)).toMatchObject({
        needsEmbeddedCopyFromKey: drag.sourceKey, needsEmbeddedCopyFromFilename: embedded.filename,
        nextSource: { kind: 'embedded', filename: key + '.wav' }, combined: false, replaced: false,
      });
    }
    data.sampleFiles[key] = library;
    const plan = transfer('combine');
    expect(plan.combined).toBe(true);
    expect(plan.needsEmbeddedCopyFromKey).toBeUndefined();
    expect(plan.needsEmbeddedCopyFromFilename).toBeUndefined();
    expect(plan.nextSource).toEqual(composite(library, embedded));
    expect(plan.ops).toHaveLength(2);
    const group = { kind: 'group', index: 3 } as const;
    expect(buildCompositeTransferOps(data, drag, group, 'copy', 'combine')).toMatchObject({
      dstKey: 'soft-hitclap3', nextSource: { kind: 'embedded', filename: 'soft-hitclap3.wav' },
      needsEmbeddedCopyFromFilename: embedded.filename, combined: false });
    expect(buildCompositeTransferOps(data, library, group, 'copy', 'replace')).toBeNull();
    expect(buildCompositeTransferOps(data, drag, { ...cell, index: 0 }, 'move', 'combine')).toBeNull();
    expect(buildCompositeTransferOps(data, { kind: 'cell-key', sourceKey: key }, cell, 'move', 'combine')).toBeNull();
    expect(buildCompositeTransferOps(data, library, cell, 'copy', 'combine')?.ops).toHaveLength(1);
  });

  it('rejects an overflowing 7 + 2 move without dropping either source layer', () => {
    const data = map(...Array(7).fill(builtin));
    data.sampleFiles[drag.sourceKey] = composite(embedded, library);
    const before = structuredClone(data.sampleFiles);
    const plan = buildCompositeTransferOps(data, drag, cell, 'move', 'combine')!;
    expect(plan).toEqual({ dstKey: key, nextSource: before[key], replaced: false,
      combined: false, truncated: true, ops: [] });
    expect(plan.nextSource).not.toBe(data.sampleFiles[key]);
    expect(data.sampleFiles).toEqual(before);
  });

  it('truncates a 7 + 2 copy in order and keeps the full source', () => {
    const base = Array(7).fill(builtin);
    const bm = new EditorBeatmap(map(...base));
    bm.data.sampleFiles[drag.sourceKey] = composite(embedded, library);
    const plan = buildCompositeTransferOps(bm.data, drag, cell, 'copy', 'combine')!;
    expect(plan).toMatchObject({ combined: true, truncated: true });
    plan.ops.forEach(op => op.do(bm));
    expect(bm.data.sampleFiles).toEqual({
      [key]: composite(...base, embedded), [drag.sourceKey]: composite(embedded, library),
    });
  });

  it('accepts an exact 6 + 2 move without truncating', () => {
    const base = Array(6).fill(builtin);
    const bm = new EditorBeatmap(map(...base));
    bm.data.sampleFiles[drag.sourceKey] = composite(embedded, library);
    const plan = buildCompositeTransferOps(bm.data, drag, cell, 'move', 'combine')!;
    expect(plan).toMatchObject({ combined: true, truncated: false });
    plan.ops.forEach(op => op.do(bm));
    expect(bm.data.sampleFiles).toEqual({ [key]: composite(...base, embedded, library) });
  });

  it('protects bytes still used by a combination when importing into the vacated slot', async () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    const assets = new ProjectAssetStore(createMemoryBackend());
    const original = { ...embedded, filename: 'soft-hitclap.wav' };
    bm.data.sampleFiles[drag.sourceKey] = original;
    bm.data.sampleFiles[key] = library;
    await assets.saveEmbeddedSample('p', original.filename, new Blob(['original']));
    const move = buildCompositeTransferOps(bm.data, drag, cell, 'move', 'combine')!;
    move.ops.forEach(op => op.do(bm));
    expect(bm.data.sampleFiles).toEqual({ [key]: composite(library, original) });

    const raw = previewSampleFileName('soft', 'hitclap', 1, 'local|new.WAV');
    const filename = buildCollisionSafeTransferredFilename(drag.sourceKey, raw, bm.data);
    expect(filename).toBe('soft-hitclap__2.wav');
    const { key: dstKey, ops } = addEmbeddedSampleFileOps(bm.data, 'soft', 'hitclap', 1, filename);
    const history = new EditorHistory(bm);
    await commitEmbeddedEdit({
      assets, dstKey, filename, localFile: new Blob(['new']), preview: vi.fn(), report: vi.fn(),
      current: () => ({ projectId: 'p', difficultyId: null, serial: 1, valid: true, data: bm.data }),
      commit: bytes => applyOpsAsTransaction(history, 'import', [bytes, ...ops]),
    });
    expect(bm.data.sampleFiles[dstKey]).toEqual({ kind: 'embedded', filename });
    expect(await (await assets.loadEmbeddedSample('p', filename))?.text()).toBe('new');
    expect(await (await assets.loadEmbeddedSample('p', original.filename))?.text()).toBe('original');
    history.undo();
    expect(bm.data.sampleFiles).toEqual({ [key]: composite(library, original) });
    expect(await assets.loadEmbeddedSample('p', filename)).toBeNull();
    expect(await (await assets.loadEmbeddedSample('p', original.filename))?.text()).toBe('original');
  });

  it('rebinds repeated library layers in one undoable command', () => {
    const bm = new EditorBeatmap(map(library, embedded, library));
    expect(findMissingRefs(bm.data, () => 'no')).toEqual([{ entryKey: library.entryKey, files: [key], objects: 0 }]);
    const to = { ...library, entryKey: '/sounds|new.wav' };
    const ops = buildRebindCommands(bm.data, library.entryKey, to);
    expect(ops).toHaveLength(1);
    ops[0].do(bm);
    expect(bm.data.sampleFiles[key]).toEqual(composite(to, embedded, to));
    ops[0].undo(bm);
    expect(bm.data.sampleFiles[key]).toEqual(composite(library, embedded, library));
  });

  it('marks a moved layer as referenced in the project file list', async () => {
    const items = await collectBeatmapFileItems({ beatmap: map(embedded, builtin), projectId: null,
      embeddedNames: ['kick.wav'], extraFiles: [], trackName: null, difficultySet: null,
      sampleMap: {}, assetStore: new ProjectAssetStore(createMemoryBackend()) });
    expect(items.find(i => i.kind === 'sample')?.isReferenced).toBe(true);
  });
});

describe('embedded sample filenames', () => {
  const clap = { kind: 'embedded', filename: 'soft-hitclap.wav' } as const;
  const target = { kind: 'cell', bank: 'soft', name: 'hitclap', index: 1 } as const;
  const layer = { kind: 'composite-layer', sourceKey: key, layerIndex: 0 } as const;

  it('reuses the original bytes when moving the only matching layer back to its slot', () => {
    const plan = buildCompositeTransferOps(map(clap, library), layer, target, 'move', 'replace')!;
    expect(plan.nextSource).toEqual(clap);
    expect(plan.needsEmbeddedCopyFromFilename).toBeUndefined();
    expect(plan.needsEmbeddedCopyFromKey).toBeUndefined();
  });

  it('reuses the original bytes when moving a whole cell back to its slot', () => {
    const data = createEmptyBeatmapData();
    data.sampleFiles[key] = clap;
    const plan = buildCompositeTransferOps(data, { kind: 'cell-key', sourceKey: key }, target, 'move', 'replace')!;
    expect(plan.nextSource).toEqual(clap);
    expect(plan.needsEmbeddedCopyFromFilename).toBeUndefined();
  });

  it('reserves the original bytes when a sibling still uses the same filename', () => {
    const plan = buildCompositeTransferOps(map(clap, clap), layer, target, 'move', 'replace')!;
    expect(plan.nextSource).toEqual({ kind: 'embedded', filename: 'soft-hitclap__2.wav' });
    expect(plan.needsEmbeddedCopyFromFilename).toBe(clap.filename);
  });

  it.each([
    ['soft-hitclap__2.wav', 'soft-hitclap.wav'],
    ['drum-hitnormal2__12.ogg', 'drum-hitnormal2.ogg'],
    ['soft-hitclap2.wav', 'soft-hitclap2.wav'],
    ['soft-hitclap_2.wav', 'soft-hitclap_2.wav'],
    ['soft-hitclap__1.wav', 'soft-hitclap__1.wav'],
    ['__2.wav', '__2.wav'],
  ])('displays %s as %s', (filename, expected) => {
    expect(formatEmbeddedDisplayFilename(filename)).toBe(expected);
  });
});

describe('single composite layer transfers', () => {
  const layer = { kind: 'composite-layer', sourceKey: drag.sourceKey, layerIndex: 1 } as const;

  it('checks the entire drag snapshot even when the layer index is still valid', () => {
    const data = createEmptyBeatmapData();
    const parent = composite(builtin, library);
    data.sampleFiles[layer.sourceKey] = parent;
    const source = { ...layer, expectedSource: structuredClone(parent) };
    expect(buildCompositeTransferOps(data, source, cell, 'move', 'replace')?.nextSource).toEqual(library);
    parent.layers[0] = embedded;
    expect(buildCompositeTransferOps(data, source, cell, 'copy', 'combine')).toBeNull();
    parent.layers.reverse();
    expect(buildCompositeTransferOps(data, source, cell, 'move', 'replace')).toBeNull();
  });

  it.each([false, true])('moves a layer and restores both cells with one undo (occupied: %s)', occupied => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    const history = new EditorHistory(bm);
    bm.data.sampleFiles[layer.sourceKey] = composite(embedded, library);
    if (occupied) bm.data.sampleFiles[key] = builtin;
    const before = structuredClone(bm.data.sampleFiles);
    const plan = buildCompositeTransferOps(bm.data, layer, cell, 'move', 'replace')!;
    expect(plan.replaced).toBe(occupied);
    applyOpsAsTransaction(history, 'move layer', plan.ops);
    expect(bm.data.sampleFiles).toEqual({ [layer.sourceKey]: embedded, [key]: library });
    history.undo();
    expect(bm.data.sampleFiles).toEqual(before);
    expect(history.canUndo).toBe(false);
  });

  it('moves the middle layer to the matching group slot, preserving sibling order', () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    bm.data.sampleFiles[layer.sourceKey] = composite(library, builtin, embedded);
    const plan = buildCompositeTransferOps(bm.data, layer, { kind: 'group', index: 3 }, 'move', 'replace')!;
    expect(plan.dstKey).toBe('soft-hitclap3');
    plan.ops.forEach(op => op.do(bm));
    expect(bm.data.sampleFiles).toEqual({ [layer.sourceKey]: composite(library, embedded), 'soft-hitclap3': builtin });
  });

  it('copies only the selected layer without rewriting its parent', () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    const parent = composite(embedded, library);
    bm.data.sampleFiles[layer.sourceKey] = parent;
    const plan = buildCompositeTransferOps(bm.data, layer, cell, 'copy', 'replace')!;
    expect(plan.ops).toHaveLength(1);
    plan.ops[0].do(bm);
    expect(bm.data.sampleFiles[layer.sourceKey]).toBe(parent);
    expect(bm.data.sampleFiles[key]).toEqual(library);
  });

  it('mounts an embedded layer in an empty cell even when combine is requested', () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    bm.data.sampleFiles[layer.sourceKey] = composite(library, embedded);
    const plan = buildCompositeTransferOps(bm.data, layer, cell, 'move', 'combine')!;
    expect(plan).toMatchObject({
      combined: false, truncated: false, replaced: false,
      needsEmbeddedCopyFromKey: layer.sourceKey, needsEmbeddedCopyFromFilename: embedded.filename,
    });
    plan.ops.forEach(op => op.do(bm));
    expect(bm.data.sampleFiles).toEqual({ [layer.sourceKey]: library, [key]: { kind: 'embedded', filename: key + '.wav' } });
  });

  it.each([
    { prev: library, base: [library] },
    { prev: composite(builtin, library), base: [builtin, library] },
  ])('appends one embedded reference without copying bytes %#', ({ prev, base }) => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    bm.data.sampleFiles[layer.sourceKey] = composite(library, embedded);
    bm.data.sampleFiles[key] = prev;
    const plan = buildCompositeTransferOps(bm.data, layer, cell, 'move', 'combine')!;
    expect(plan).toMatchObject({ combined: true, truncated: false });
    expect(plan.needsEmbeddedCopyFromKey).toBeUndefined();
    expect(plan.needsEmbeddedCopyFromFilename).toBeUndefined();
    plan.ops.forEach(op => op.do(bm));
    expect(bm.data.sampleFiles).toEqual({ [layer.sourceKey]: library, [key]: composite(...base, embedded) });
  });

  it('never removes the layer when a combine would exceed eight', () => {
    const data = map(...Array(8).fill(builtin));
    data.sampleFiles[layer.sourceKey] = composite(embedded, library);
    const before = structuredClone(data.sampleFiles);
    expect(buildCompositeTransferOps(data, layer, cell, 'move', 'combine'))
      .toMatchObject({ truncated: true, combined: false, ops: [] });
    expect(data.sampleFiles).toEqual(before);
  });

  it('rejects self drops, missing or unwrapped parents and invalid layer indices', () => {
    const data = createEmptyBeatmapData();
    expect(buildCompositeTransferOps(data, layer, cell, 'move', 'replace')).toBeNull();
    data.sampleFiles[layer.sourceKey] = embedded;
    expect(buildCompositeTransferOps(data, { ...layer, layerIndex: 0 }, cell, 'move', 'replace')).toBeNull();
    data.sampleFiles[layer.sourceKey] = composite(embedded, builtin);
    for (const layerIndex of [-1, 0.5, 2, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(buildCompositeTransferOps(data, { ...layer, layerIndex }, cell, 'move', 'replace')).toBeNull();
    }
    expect(buildCompositeTransferOps(data, layer, { ...builtin, kind: 'cell', index: 1 }, 'copy', 'combine')).toBeNull();
    expect(buildCompositeTransferOps(data, layer, { kind: 'group', index: 1 }, 'move', 'replace')).toBeNull();
  });

  it('reserves repeated source filenames and case-insensitive aliases in other cells', () => {
    const data = createEmptyBeatmapData();
    const shared = { ...embedded, filename: key + '.WAV' };
    data.sampleFiles[layer.sourceKey] = composite(shared, shared);
    data.sampleFiles['drum-hitclap'] = composite(library, { ...embedded, filename: key + '__2.wav' });
    const plan = buildCompositeTransferOps(data, layer, cell, 'move', 'replace')!;
    expect(plan).toMatchObject({ needsEmbeddedCopyFromKey: layer.sourceKey,
      needsEmbeddedCopyFromFilename: shared.filename, nextSource: { kind: 'embedded', filename: key + '__3.wav' } });
  });

  it('copies the selected bytes and replays both cells and the old destination bytes together', async () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    const history = new EditorHistory(bm);
    const assets = new ProjectAssetStore(createMemoryBackend());
    const sibling = { ...embedded, filename: key + '.WAV' };
    const filename = key + '__2.wav';
    bm.data.sampleFiles[layer.sourceKey] = composite(sibling, embedded);
    bm.data.sampleFiles[key] = composite(builtin, { ...embedded, filename });
    const before = structuredClone(bm.data.sampleFiles);
    await assets.saveEmbeddedSample('p', embedded.filename, new Blob(['selected']));
    await assets.saveEmbeddedSample('p', sibling.filename, new Blob(['sibling']));
    await assets.saveEmbeddedSample('p', filename, new Blob(['previous']));
    const plan = buildCompositeTransferOps(bm.data, layer, cell, 'move', 'replace')!;
    expect(plan.nextSource).toEqual({ kind: 'embedded', filename });
    await commitEmbeddedEdit({
      assets, sourceKey: plan.needsEmbeddedCopyFromKey, sourceFilename: plan.needsEmbeddedCopyFromFilename,
      dstKey: plan.dstKey, filename, preview: vi.fn(), report: vi.fn(),
      current: () => ({ projectId: 'p', difficultyId: null, serial: 1, valid: true, data: bm.data }),
      commit: bytes => applyOpsAsTransaction(history, 'move embedded layer', [bytes, ...plan.ops]),
    });
    const read = async (name: string) => (await assets.loadEmbeddedSample('p', name))?.text();
    const after = { [layer.sourceKey]: sibling, [key]: plan.nextSource };
    expect(bm.data.sampleFiles).toEqual(after);
    expect(await read(filename)).toBe('selected');
    history.undo();
    expect(history.canUndo).toBe(false);
    expect(bm.data.sampleFiles).toEqual(before);
    expect(await read(filename)).toBe('previous');
    history.redo();
    expect(bm.data.sampleFiles).toEqual(after);
    expect(await read(filename)).toBe('selected');
    expect(await read(sibling.filename)).toBe('sibling');
    expect(await read(embedded.filename)).toBe('selected');
  });

  it.each(['parent', 'sibling', 'bytes'])('cancels a pending copy on a change to %s', async change => {
    const data = map(builtin, embedded);
    const assets = new ProjectAssetStore(createMemoryBackend());
    await assets.saveEmbeddedSample('p', embedded.filename, new Blob(['selected']));
    const commit = vi.fn();
    const filename = 'soft-hitclap.wav';
    await commitEmbeddedEdit({
      assets, sourceKey: key, sourceFilename: embedded.filename, dstKey: drag.sourceKey, filename,
      current: () => ({ projectId: 'p', difficultyId: null, serial: 1, valid: true, data }),
      prepareLive: async (blob, owns) => {
        expect(await blob.text()).toBe('selected');
        expect(owns()).toBe(true);
        const parent = data.sampleFiles[key];
        if (change === 'parent') data.sampleFiles[key] = structuredClone(parent);
        if (change === 'sibling' && parent.kind === 'composite') parent.layers[0] = library;
        if (change === 'bytes') await assets.saveEmbeddedSample('p', embedded.filename, new Blob(['new']));
        expect(owns()).toBe(false);
        return undefined;
      },
      preview: vi.fn(), report: vi.fn(), commit,
    });
    expect(commit).not.toHaveBeenCalled();
    expect(await assets.loadEmbeddedSample('p', filename)).toBeNull();
  });
});

describe('room and transfer boundaries', () => {
  it('accepts 2–8 layers and detects nested pipe library keys', () => {
    const source = composite(embedded, library, builtin);
    const op = { kind: 'set-sample-file', key, source } as const;
    expect(isValidLiveOp(op)).toBe(true);
    expect(liveOpUsesPipeLibraryKey(op)).toBe(true);
    expect(isValidLiveOp({ ...op, source: composite(...Array(8).fill(builtin)) })).toBe(true);
    expect(() => validateTransferredBeatmap(map(...source.layers))).not.toThrow();
  });

  it.each([[], [embedded], Array(9).fill(embedded), [builtin, composite(embedded, library)],
    [builtin, { ...embedded, filename: '../file' }], [library, { ...builtin, bank: 'fake' }],
    [embedded, { ...builtin, name: '../sample' }], [library, null], new Array(2)])('rejects invalid layers %#', (...layers) => {
    const data = map(...layers);
    expect(isValidLiveOp({ kind: 'set-sample-file', key, source: data.sampleFiles[key] })).toBe(false);
    expect.soft(isValidSnapshotBeatmap(data)).toBe(false);
    expect(() => validateTransferredBeatmap(data)).toThrow();
  });

  it('sends each distinct embedded asset and suppresses unchanged composite diffs', () => {
    const bm = new EditorBeatmap(map(embedded, { ...embedded, filename: 'second.wav' }, embedded));
    const events = [{ type: 'sample-files-changed' as const }];
    const resolve = vi.fn((filename: string) => ({ filename, sha256: 'a'.repeat(64), size: 10 }));
    const { op, nextSampleFiles } = buildLiveOpFromEvents(events, bm, {}, resolve);
    expect(resolve.mock.calls.flat()).toEqual(['Kick.WAV', 'second.wav']);
    expect(op?.kind === 'batch' && op.ops.map(item => item.kind === 'set-sample-file' && item.asset?.filename))
      .toEqual(['Kick.WAV', 'second.wav']);
    expect(buildLiveOpFromEvents(events, bm, nextSampleFiles).op).toBeNull();
  });
});

const spec = { bank: cell.bank, name: cell.name, customIndex: 2, volume: 65, layered: false, via: 'explicit' } as const;
function playback() {
  const source = composite(embedded, builtin);
  const resolver = new SampleResolver({ getSampleFile: () => source,
    getSkinSample: (bank, name) => bank + '/' + name, getEmbeddedUrl: name => 'blob:' + name });
  const clock = { isPlaying: true, currentTime: 0, subscribe: () => () => {} } as unknown as EditorClockLike;
  const handles = Array.from({ length: 6 }, () => ({ ended: false, stop: vi.fn(), stopAt: vi.fn(),
    setVolumeSchedule: vi.fn(), setRate: vi.fn() }));
  let index = 0;
  const audioContext = { currentTime: 5, state: 'running' };
  const calls = { audioContext, get: vi.fn(async (url: string) => ({ url, duration: 1 })),
    playSample: vi.fn(), playLoop: vi.fn(() => handles[index++]), prefetch: vi.fn(),
    cancelPending: vi.fn(), stopAll: vi.fn(), stopSample: vi.fn(() => 5) };
  const cache = calls as unknown as SampleCache;
  return { source, resolver, clock, cache, calls, handles };
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
describe('composite playback', () => {
  it('resolves all layers in order, honors object overrides and records missing samples', () => {
    const { resolver } = playback();
    expect(resolver.resolveSpecAll(spec)).toEqual(['blob:Kick.WAV', 'soft/hitclap']);
    expect(resolver.resolveSpec(spec)).toBe('blob:Kick.WAV');
    expect(resolver.resolveSpecAll({ ...spec, rawFilename: 'other' })).toEqual(['blob:other']);
    const missing = new SampleResolver({ getSampleFile: () => composite(embedded, library), exists: () => 'no' });
    expect(missing.resolveAll('normal', 'unknown', 2)).toEqual([]);
    expect(missing.missing.map(m => m.reason)).toEqual(['ref-missing', 'not-in-manifest']);
  });

  it('waits for the slow layer, starts both together and stops the whole preview', async () => {
    const p = playback();
    const player = new EditorAuditioner({ ...p, samplePointAt: () => { throw Error(); } });
    let release!: () => void;
    p.calls.get.mockImplementationOnce(async url => {
      await new Promise<void>(resolve => { release = resolve; });
      return { url, duration: 1 };
    });
    player.auditionSpecs([spec]);
    await flush();
    expect(p.calls.playSample).not.toHaveBeenCalled();
    release();
    await flush();
    player.auditionPreviewSpecs([spec]);
    await flush();
    expect(p.calls.playSample).toHaveBeenCalledTimes(4);
    player.auditionUrls(['one', 'two']);
    expect(p.calls.stopSample).toHaveBeenCalledTimes(2);
    await flush();
    player.stopUrl();
    expect(p.calls.stopSample).toHaveBeenCalledTimes(4);
  });

  it('prefetches and schedules even repeated layers without false duplicates, invalidates a changed second URL', async () => {
    const p = playback();
    const scheduler = new HitSoundScheduler({ ...p, context: p.cache.audioContext });
    const events = [{ time: 100, objectId: 'obj', kind: 'circle' as const, samples: [spec] }];
    scheduler.setEvents(events);
    expect(p.calls.prefetch.mock.calls).toEqual([['blob:Kick.WAV', scheduler], ['soft/hitclap', scheduler]]);
    p.source.layers[1] = embedded;
    scheduler.setEvents(events);
    expect(p.calls.cancelPending).toHaveBeenCalled();
    scheduler.update();
    await flush();
    expect(p.calls.playSample.mock.calls.map(call => call[1])).toEqual(Array(2).fill({ when: 5.1, volume: 65 }));
    expect(scheduler.duplicateScheduled).toBe(0);
    scheduler.dispose();
  });

  it('schedules volume and stops all loop handles, including after an in-place layer change', async () => {
    const p = playback();
    const player = new SlideLoopPlayer(p);
    const loop = { ...spec, name: 'sliderslide' as const, objectId: 'obj', startTime: 100, endTime: 200,
      volumeChanges: [{ time: 150, volume: 35 }] };
    player.setSliders([loop]);
    player.update();
    await flush();
    expect(p.calls.prefetch).toHaveBeenCalledTimes(2);
    expect(player.activeLoops).toBe(1);
    for (const h of p.handles.slice(0, 2)) {
      expect(h.setVolumeSchedule).toHaveBeenCalledWith([{ volume: 65, when: 5.1 }, { volume: 35, when: 5.15 }]);
      expect(h.stopAt).toHaveBeenCalledWith(5.2, 0);
    }
    p.source.layers[1] = embedded;
    player.setSliders([loop]);
    player.update();
    await flush();
    expect(p.calls.playLoop).toHaveBeenCalledTimes(4);
    player.reset();
    for (const h of p.handles.slice(0, 4)) expect(h.stop).toHaveBeenCalledOnce();
  });
});

describe('composite OSZ', () => {
  const input = () => ({ beatmap: map(embedded, builtin, library), sampleMap: {},
    fetchSample: async (url: string) => Uint8Array.of(url === 'skin' ? 2 : 3),
    resolveDefaultSampleUrl: () => 'skin', loadEmbeddedSample: async () => Uint8Array.of(1),
    mergeCompositeAudio: async (layers: readonly Uint8Array[]) => Uint8Array.from(layers, b => b[0]) });
  it('writes one WAV per slot with bytes in layer order', async () => {
    const config = input();
    config.beatmap.sampleFiles.clap = builtin;
    const { files } = await buildBeatmapFiles(config);
    expect(files[key + '.wav']).toEqual(Uint8Array.of(1, 2, 3));
    expect(files['clap.wav']).toEqual(Uint8Array.of(2));
    expect(files[embedded.filename]).toBeUndefined();
  });
  it.each(['missing', 'decode'])('reports %s failures without writing an empty WAV', async failure => {
    const config = input();
    if (failure === 'missing') config.beatmap = map(embedded, embedded);
    const { files, report } = await buildBeatmapFiles({ ...config, loadEmbeddedSample: async () => null,
      mergeCompositeAudio: async () => { throw Error('bad audio'); } });
    expect(files[key + '.wav']).toBeUndefined();
    expect(report.skipped.some(s => s.name === key + '.wav')).toBe(true);
  });
  it('mixes remaining tracks when a layer cannot be loaded', async () => {
    const { files } = await buildBeatmapFiles({ ...input(), loadEmbeddedSample: async () => null });
    expect(files[key + '.wav']).toEqual(Uint8Array.of(2, 3));
  });
  it('reserves WAV names case insensitively before writing music', async () => {
    for (const src of [builtin, composite(embedded, builtin)]) {
      const config = input();
      config.beatmap.sampleFiles[key] = src;
      config.beatmap.general.audioFilename = key + '.WAV';
      await expect(buildBeatmapFiles(config)).rejects.toThrow(/同名/);
    }
  });
});

describe('composite normalization and PCM', () => {
  it('caps in order, preserves repeats, collapses to a cloned leaf then null', () => {
    const layers = Array.from({ length: 7 }, () => embedded);
    const src = composite(...layers);
    const result = combineSampleSources(src, composite(builtin, library));
    expect(result.truncated).toBe(true);
    expect(result.source).toEqual(composite(...layers, builtin));
    expect(normalizeSampleSource([...layers, builtin, library])).toEqual(result.source);
    expect(combineSampleSources(src, builtin).truncated).toBe(false);
    expect(collectEmbeddedFilenames(composite(embedded, library))).toEqual(['Kick.WAV']);
    expect(collectLibraryEntryKeys(composite(embedded, library))).toEqual([library.entryKey]);
    const leaf = removeCompositeLayer(composite(embedded, builtin), 0)!;
    expect(leaf).toEqual(builtin);
    expect(leaf).not.toBe(builtin);
    expect(removeCompositeLayer(leaf, 0)).toBeNull();
    expect(sameSampleSource(src, structuredClone(src))).toBe(true);
    expect(sameSampleSource(composite(builtin, embedded), composite(embedded, builtin))).toBe(false);
    expect(buildCompositeTransferOps(map(...layers, builtin), library, cell, 'copy', 'combine'))
      .toMatchObject({ truncated: true, nextSource: result.source });
  });

  it('pads short mono on both sides and attenuates once across channels', () => {
    const mono = Float32Array.of(1);
    const [l, r] = mixPcmTracks([[mono], [Float32Array.of(1, 0.5), Float32Array.of(-1, -1)]]);
    expect(l[0]).toBeCloseTo(.95);
    expect(l[1]).toBeCloseTo(.2375);
    expect(r[0]).toBe(0);
    expect(r[1]).toBeCloseTo(-.475);
    expect(mono[0]).toBe(1);
    expect(mixPcmTracks([[Float32Array.of(.25)]])).toEqual([Float32Array.of(.25)]);
  });

  it('resamples to 44100 Hz before mixing and interleaving 16-bit stereo', async () => {
    const mono = Float32Array.of(0, .5);
    expect(resamplePcmChannels([mono], 22050, 44100)[0]).toEqual(Float32Array.of(0, .25, .5, .5));
    const wav = await mergeCompositeSampleBytes([Uint8Array.of(1), Uint8Array.of(2)], async ([n]) => ({
      sampleRate: n === 1 ? 22050 : 48000, numberOfChannels: n, length: n === 1 ? 2 : 3,
      getChannelData: c => n === 1 ? mono : Float32Array.of(c * .25, 0, 0),
    }));
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint32(40, true)).toBe(16);
    expect(view.getInt16(46, true)).toBe(8192);
    expect(view.getInt16(48, true)).toBe(8192);
    expect(view.getInt16(58, true)).toBe(16384);
    await expect(mergeCompositeSampleBytes([], vi.fn())).rejects.toThrow();
    expect(() => resamplePcmChannels([mono], 0, 44100)).toThrow();
  });

  it('prevents move truncation deletion, ignores index-1 playback fallbacks, and avoids colliding embedded copy names', () => {
    const full = map(...Array.from({ length: 8 }, () => builtin));
    full.sampleFiles[drag.sourceKey] = embedded;
    const truncatedMove = buildCompositeTransferOps(full, drag, cell, 'move', 'combine')!;
    expect(truncatedMove).toMatchObject({ truncated: true, ops: [] });

    const fallbackData = createEmptyBeatmapData();
    fallbackData.sampleFiles.hitclap = library;
    fallbackData.sampleFiles[drag.sourceKey] = embedded;
    const fallbackPlan = buildCompositeTransferOps(
      fallbackData, drag, { kind: 'cell', bank: 'drum', name: 'hitclap', index: 1 },
      'copy', 'combine', ['DRUM-HITCLAP.WAV'],
    )!;
    expect(fallbackPlan).toMatchObject({
      dstKey: 'drum-hitclap', combined: false, replaced: false, truncated: false,
      nextSource: { kind: 'embedded', filename: 'drum-hitclap__2.wav' },
      needsEmbeddedCopyFromKey: drag.sourceKey, needsEmbeddedCopyFromFilename: embedded.filename,
    });
    expect(fallbackPlan.ops).toHaveLength(1);

    const collisionData = createEmptyBeatmapData();
    collisionData.sampleFiles['normal-hitnormal2'] = composite({ kind: 'embedded', filename: 'soft-hitclap.wav' }, builtin);
    collisionData.sampleFiles['drum-hitclap'] = embedded;
    const safeReplace = buildCompositeTransferOps(
      collisionData,
      { kind: 'cell-key', sourceKey: 'drum-hitclap' },
      { kind: 'cell', bank: 'soft', name: 'hitclap', index: 1 },
      'move',
      'replace',
    )!;
    expect(safeReplace.nextSource).toEqual({ kind: 'embedded', filename: 'soft-hitclap__2.wav' });
  });

  it('exports unwrapped embedded bank slots by slot key, detects default OGG extension, includes sibling diffs, and tiles loop layers', async () => {
    const diffA = createEmptyBeatmapData();
    diffA.sampleFiles['soft-hitclap'] = { kind: 'embedded', filename: 'other2.wav' };
    diffA.sampleFiles['drum-hitnormal2'] = { kind: 'default', bank: 'drum', name: 'hitnormal' };

    const diffB = createEmptyBeatmapData();
    diffB.sampleFiles['soft-sliderslide2'] = composite(
      { kind: 'embedded', filename: 'short.wav' },
      { kind: 'embedded', filename: 'long.wav' },
    );
    diffB.sampleFiles['soft-hitfinish3'] = { kind: 'default', bank: 'soft', name: 'hitfinish' };

    const mergeCalls: { len: number; loop?: boolean }[] = [];
    const oggHeader = Uint8Array.of(0x4f, 0x67, 0x67, 0x53, 1, 2);
    const { files } = await buildBeatmapFiles({
      beatmap: diffA,
      sampleMap: {},
      otherDifficulties: [{ kind: 'beatmap', beatmap: diffB, sampleMap: {} }],
      // 兄弟快照不再隐式贡献槽位，需通过显式增量传入（如多难度 MIDI 烘焙新增槽位）。
      extraSampleFiles: diffB.sampleFiles,
      fetchSample: async url => (url === 'skin:drum/hitnormal' ? oggHeader : Uint8Array.of(9)),
      resolveDefaultSampleUrl: (bank, name) => `skin:${bank}/${name}`,
      loadEmbeddedSample: async filename =>
        filename === 'short.wav' ? Uint8Array.of(1) : Uint8Array.of(2, 3),
      mergeCompositeAudio: async (layers, opts) => {
        mergeCalls.push({ len: layers.length, loop: opts?.loop });
        return Uint8Array.of(7, 8);
      },
    });

    expect(files['soft-hitclap.wav']).toEqual(Uint8Array.of(2, 3));
    expect(files['other2.wav']).toBeUndefined();
    expect(files['drum-hitnormal2.ogg']).toEqual(oggHeader);
    expect(files['soft-sliderslide2.wav']).toEqual(Uint8Array.of(7, 8));
    expect(files['soft-hitfinish3.wav']).toEqual(Uint8Array.of(9));
    expect(mergeCalls).toEqual([{ len: 2, loop: true }]);

    const [loopL] = mixPcmTracks(
      [[Float32Array.of(0.5, -0.5)], [Float32Array.of(0.2, 0.2, 0.2, 0.2)]],
      { loop: true },
    );
    expect(loopL[2]).toBeCloseTo(0.7);
    expect(loopL[3]).toBeCloseTo(-0.3);
  });
});
