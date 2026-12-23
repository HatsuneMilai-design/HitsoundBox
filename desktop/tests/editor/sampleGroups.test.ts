import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { buildBeatmapFromSongSetup, draftFromBeatmap } from '@/editor/beatmap/songSetup';
import { createEmptyBeatmapData, type EditorBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { applyLiveOpToData } from '@/editor/live/protocol';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { nextNewSampleIndex } from '@/editor/hitsound/beatmapSampleTransfer';
import { SetSampleFileCommand } from '@/editor/history/commands';
import {
  appendStashedSample,
  buildSampleGroups,
  collectReferencedSampleIndices,
  reconcileUnlinkedEmbeddedSampleFiles,
} from '@/editor/hitsound/sampleGroups';

function tp(time: number, sampleIndex: number, uninherited = false): TimingPointRow {
  return { time, beatLength: uninherited ? 500 : -100, meter: 4, sampleSet: 'normal', sampleIndex, volume: 80, uninherited, effects: 0 };
}

function makeData(edit: (d: EditorBeatmapData) => void): EditorBeatmapData {
  const d = createEmptyBeatmapData();
  d.timingPoints = [tp(0, 0, true)];
  edit(d);
  return d;
}

const emb = (filename: string) => ({ kind: 'embedded' as const, filename });

describe('未挂载音效', () => {
  it('深拷贝来源，同组跨格去重且不消耗 ID，跨组保留', () => {
    let seq = 0;
    const nextId = () => String(++seq);
    const source = { kind: 'composite' as const, layers: [emb('a.wav'), emb('b.wav')] };
    const item = { groupIndex: 3, originKey: 'soft-hitclap3', source };
    const list = appendStashedSample([], item, nextId);
    expect(list[0].source).not.toBe(source);
    expect(appendStashedSample(list, { ...item, originKey: 'drum-hitclap3', source: structuredClone(source) }, nextId)).toBe(list);
    const both = appendStashedSample(list, { ...item, groupIndex: 4, originKey: 'soft-hitclap4' }, nextId);
    expect(both.map(entry => entry.id)).toEqual(['1', '2']);
    source.layers.pop();
    expect(list[0].source).toEqual({ kind: 'composite', layers: [emb('a.wav'), emb('b.wav')] });
  });

  it('最后一格卸下后仍显示整组，撤销或同组异格挂回后隐藏，重做后再次显示', () => {
    const data = createEmptyBeatmapData();
    data.timingPoints = [];
    const source = emb('kick.wav');
    const item = { id: 's', groupIndex: 3, originKey: 'soft-hitclap3', source };
    const other = { ...item, id: 'o', groupIndex: null, originKey: 'kick' };
    const view = () => buildSampleGroups(data, [item, other]);
    data.sampleFiles['soft-hitclap4'] = source;
    const initial = view();
    expect(initial.groups.map(g => g.index)).toEqual([3, 4]);
    expect(initial.groups[0].cells).toHaveLength(21);
    expect(initial.groups[0]).toMatchObject({ files: [], stashedFiles: [item] });
    expect(initial.groups[1].stashedFiles).toEqual([]);
    expect(initial.othersStashed).toEqual([other]);
    for (const key of [item.originKey, 'drum-hitnormal3']) {
      data.sampleFiles[key] = structuredClone(source);
      expect(view().groups[0].stashedFiles).toEqual([]);
      expect(view().othersStashed).toEqual([other]);
      delete data.sampleFiles[key];
      expect(view().groups[0].stashedFiles).toEqual([item]);
    }
    data.sampleFiles.kick = structuredClone(source);
    expect(view().othersStashed).toEqual([]);
    expect(view().groups[0].stashedFiles).toEqual([item]);
  });

  it('仅被红绿线或物件引用但无音效文件/暂存项的空序号不显示，删掉最后文件后立即消失', () => {
    const data = makeData((d) => {
      d.timingPoints.push(tp(1000, 3), tp(2000, 3));
      d.hitObjects.push(
        createCircle({ x: 0, y: 0, time: 1500, hitSample: { normalSet: 'soft', additionSet: 'soft', customIndex: 3, volume: 0 } }),
        createSlider({
          x: 0,
          y: 0,
          time: 2500,
          curvePoints: [
            { x: 0, y: 0, type: 'L' },
            { x: 100, y: 0 },
          ],
          pixelLength: 100,
          hitSample: { normalSet: 'soft', additionSet: 'soft', customIndex: 3, volume: 0 },
        }),
      );
      d.sampleFiles = { 'normal-hitclap3': emb('normal-hitclap3.wav') };
    });

    const withFile = buildSampleGroups(data);
    expect(withFile.groups.map((g) => g.index)).toEqual([3]);
    expect(withFile.groups[0].usage).toEqual({ timingPoints: 2, objects: 1 });

    delete data.sampleFiles['normal-hitclap3'];
    expect(buildSampleGroups(data).groups).toEqual([]);

    const stashed = { id: 's3', groupIndex: 3, originKey: 'normal-hitclap3', source: emb('normal-hitclap3.wav') };
    expect(buildSampleGroups(data, [stashed]).groups.map((g) => g.index)).toEqual([3]);
  });
});

describe('reconcileUnlinkedEmbeddedSampleFiles', () => {
  it('补挂合法命名的未引用音效并优先 wav，不覆盖已有绑定也不复活已被其他槽位或组合层引用的文件', () => {
    const sampleFiles: EditorBeatmapData['sampleFiles'] = Object.assign(Object.create(null), {
      'soft-hitclap2': { kind: 'embedded', filename: 'existing.ogg' },
      'drum-hitwhistle2': {
        kind: 'composite',
        layers: [{ kind: 'embedded', filename: 'normal-hitfinish.wav' }],
      },
    });
    const changed = reconcileUnlinkedEmbeddedSampleFiles(sampleFiles, [
      'normal-hitclap.mp3',
      'normal-hitclap.wav',
      'normal-hitclap.ogg',
      'soft-hitclap2.wav',
      'normal-hitfinish.wav',
      'kick.wav',
      'normal-hitclap1.wav',
      'sub/normal-hitnormal.wav',
      '__proto__.wav',
    ]);
    expect(changed).toBe(true);
    expect(sampleFiles['normal-hitclap']).toEqual({ kind: 'embedded', filename: 'normal-hitclap.wav' });
    expect(sampleFiles['soft-hitclap2']).toEqual({ kind: 'embedded', filename: 'existing.ogg' });
    expect(sampleFiles['normal-hitfinish']).toBeUndefined();
    expect(Object.keys(sampleFiles).sort()).toEqual(['drum-hitwhistle2', 'normal-hitclap', 'soft-hitclap2']);
    expect(buildSampleGroups(makeData((d) => { d.sampleFiles = sampleFiles; })).groups.map((g) => g.index)).toEqual([1, 2]);
    expect(reconcileUnlinkedEmbeddedSampleFiles(sampleFiles, ['normal-hitclap.wav'])).toBe(false);
  });

  it('skip 排除列表中的文件（保护刻意卸下的暂存项或行尾文件名引用）', () => {
    const sampleFiles: EditorBeatmapData['sampleFiles'] = Object.create(null);
    const changed = reconcileUnlinkedEmbeddedSampleFiles(
      sampleFiles,
      ['soft-hitclap2.wav', 'normal-hitclap.wav', 'drum-hitfinish2.wav'],
      { excludeFilenames: ['SOFT-HITCLAP2.WAV', 'drum-hitfinish2.wav'] },
    );
    expect(changed).toBe(true);
    expect(Object.keys(sampleFiles)).toEqual(['normal-hitclap']);
  });

  it('excludeSlotKeys 阻止同槽位备选扩展名重新挂载，并与 EditorBeatmap.setSampleFile 状态同步', () => {
    const bm = new EditorBeatmap(makeData((d) => {
      d.sampleFiles = { 'soft-hitclap2': emb('soft-hitclap2.wav') };
    }));
    bm.setSampleFile('soft-hitclap2', null);
    expect(bm.data.unmountedSampleKeys).toEqual(['soft-hitclap2']);

    const reloaded = Object.assign(Object.create(null), bm.data.sampleFiles) as EditorBeatmapData['sampleFiles'];
    expect(
      reconcileUnlinkedEmbeddedSampleFiles(reloaded, ['soft-hitclap2.wav', 'soft-hitclap2.ogg', 'normal-hitclap.wav'], {
        excludeSlotKeys: bm.data.unmountedSampleKeys,
      }),
    ).toBe(true);
    expect(Object.keys(reloaded)).toEqual(['normal-hitclap']);

    bm.setSampleFile('soft-hitclap2', emb('soft-hitclap2.ogg'));
    expect(bm.data.unmountedSampleKeys).toBeUndefined();
  });

  it('replaceData 完整保留或清空 unmountedSampleKeys，且 SetSampleFileCommand.undo 恢复原有排除状态', () => {
    const bm = new EditorBeatmap(makeData((d) => {
      d.sampleFiles = { 'soft-hitclap2': emb('soft-hitclap2.wav') };
    }));
    bm.setSampleFile('soft-hitclap2', null);
    expect(bm.data.unmountedSampleKeys).toEqual(['soft-hitclap2']);

    const saved = structuredClone(bm.data);
    const reopened = new EditorBeatmap(createEmptyBeatmapData());
    reopened.replaceData(saved);
    expect(reopened.data.unmountedSampleKeys).toEqual(['soft-hitclap2']);

    // 加载新工程时必须清空上一工程的 unmountedSampleKeys
    reopened.replaceData(createEmptyBeatmapData());
    expect(reopened.data.unmountedSampleKeys).toBeUndefined();

    // 往空槽新增后立即撤销：不得留下未挂载排除记录
    const addCmd = new SetSampleFileCommand('drum-hitclap2', null, emb('drum-hitclap2.wav'));
    addCmd.do(reopened);
    addCmd.undo(reopened);
    expect(reopened.data.unmountedSampleKeys).toBeUndefined();

    // 往已卸下槽位重新挂载后立即撤销：恢复排除记录
    reopened.replaceData(saved);
    const remountCmd = new SetSampleFileCommand('soft-hitclap2', null, emb('soft-hitclap2.wav'));
    remountCmd.do(reopened);
    expect(reopened.data.unmountedSampleKeys).toBeUndefined();
    remountCmd.undo(reopened);
    expect(reopened.data.unmountedSampleKeys).toEqual(['soft-hitclap2']);
  });

  it('旧工程无 unmountedSampleKeys 时仅恢复未被红绿线/物件引用的孤立序号，不重新激活在用序号上卸下的音效', () => {
    const legacy = makeData((d) => {
      d.timingPoints.push(tp(1000, 2));
    });
    const changed = reconcileUnlinkedEmbeddedSampleFiles(
      legacy.sampleFiles,
      ['soft-hitclap2.wav', 'normal-hitclap.wav'],
      { excludeIndices: collectReferencedSampleIndices(legacy) },
    );
    expect(changed).toBe(true);
    expect(legacy.sampleFiles['normal-hitclap']).toEqual(emb('normal-hitclap.wav'));
    expect(legacy.sampleFiles['soft-hitclap2']).toBeUndefined();
  });

  it('buildBeatmapFromSongSetup 与 applyLiveOpToData 均完整保留并同步 unmountedSampleKeys', () => {
    const source = makeData((d) => {
      d.unmountedSampleKeys = ['soft-hitclap2'];
    });
    const draft = draftFromBeatmap(source, 'create');
    draft.version = 'Extra';
    const created = buildBeatmapFromSongSetup(source, draft, { mode: 'create', createMode: 'empty' });
    expect(created.unmountedSampleKeys).toEqual(['soft-hitclap2']);
    expect(created.unmountedSampleKeys).not.toBe(source.unmountedSampleKeys);

    const liveData = createEmptyBeatmapData();
    const assets = { embeddedSamples: {}, background: null, audio: null };
    applyLiveOpToData(liveData, assets, { kind: 'set-sample-file', key: 'soft-hitclap2', source: null });
    expect(liveData.unmountedSampleKeys).toEqual(['soft-hitclap2']);
    applyLiveOpToData(liveData, assets, {
      kind: 'set-sample-file',
      key: 'soft-hitclap2',
      source: emb('soft-hitclap2.wav'),
    });
    expect(liveData.unmountedSampleKeys).toBeUndefined();
  });
});

describe('序号 1 无组名通用音效回退与新序号避让', () => {
  it('nextNewSampleIndex 避让被隐藏但仍被红绿线或物件引用的序号', () => {
    const view = buildSampleGroups(makeData((d) => {
      d.sampleFiles = { 'normal-hitclap': emb('normal-hitclap.wav') };
      d.timingPoints.push(tp(1000, 2));
    }));
    expect(view.groups.map((g) => g.index)).toEqual([1]);
    expect(view.referencedIndices).toEqual([2]);
    expect(nextNewSampleIndex(view.groups, view.referencedIndices)).toBe(3);
  });
  it('引用序号 1 且存在通用文件时保留序号 1；无通用文件或空序号 2 仍不显示', () => {
    const withFallbackTp = makeData((d) => {
      d.timingPoints.push(tp(1000, 1), tp(2000, 2));
      d.sampleFiles = { hitclap: emb('hitclap.wav') };
    });
    const r1 = buildSampleGroups(withFallbackTp);
    expect(r1.groups.map((g) => g.index)).toEqual([1]);
    expect(r1.groups[0].cells.find((c) => c.bank === 'normal' && c.name === 'hitclap')).toMatchObject({
      state: 'fallback',
      key: 'hitclap',
    });

    const withFallbackObj = makeData((d) => {
      d.hitObjects.push(
        createCircle({ x: 0, y: 0, time: 1000, hitSample: { normalSet: 'soft', additionSet: 'soft', customIndex: 1, volume: 0 } }),
      );
      d.sampleFiles = { hitwhistle: emb('hitwhistle.wav') };
    });
    expect(buildSampleGroups(withFallbackObj).groups.map((g) => g.index)).toEqual([1]);

    const withoutFallback = makeData((d) => {
      d.timingPoints.push(tp(1000, 1));
      d.sampleFiles = { kick: emb('kick.wav') };
    });
    expect(buildSampleGroups(withoutFallback).groups).toEqual([]);
  });
});
