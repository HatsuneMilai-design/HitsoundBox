// hitsound/sampleGroups.ts 测试（2026-10-08 自定义音效重做 阶段 2）：谱面音效组面板的数据——
// 按序号分组（仅含已挂载文件或未挂载暂存项的序号；序号 0 及仅被绿线/物件引用的空序号不列）；
// 每组 子音效 × 组 的格子各序号独立查找；序号 1 可使用通用文件，N≥2 缺文件直接默认；
// 使用统计（绿线条数 + 非滑条物件数，滑条行尾序号 ppy 不读）；无法按序号查到的文件归入「其他」。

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
  collectOrphanedSampleFileKeysAfterRemovingTimings,
  collectReferencedSampleIndices,
  reconcileUnlinkedEmbeddedSampleFiles,
} from '@/editor/hitsound/sampleGroups';

function tp(time: number, sampleIndex: number, uninherited = false): TimingPointRow {
  return { time, beatLength: uninherited ? 500 : -100, meter: 4, sampleSet: 'normal', sampleIndex, volume: 80, uninherited, effects: 0 };
}

function data(edit: (d: EditorBeatmapData) => void): EditorBeatmapData {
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
});

describe('buildSampleGroups', () => {
  it('空谱面 → 无分组、无其他文件', () => {
    expect(buildSampleGroups(data(() => {}))).toEqual({ groups: [], others: [], othersStashed: [] });
  });

  it('按序号分组（升序），组内列出本序号文件', () => {
    const r = buildSampleGroups(
      data((d) => {
        d.sampleFiles = {
          'soft-hitclap2': emb('soft-hitclap2.wav'),
          'normal-hitnormal': emb('normal-hitnormal.wav'),
          'drum-hitwhistle2': emb('drum-hitwhistle2.wav'),
        };
      }),
    );
    expect(r.groups.map((g) => g.index)).toEqual([1, 2]);
    expect(r.groups[0].files.map((f) => f.key)).toEqual(['normal-hitnormal']);
    expect(r.groups[1].files.map((f) => f.key).sort()).toEqual(['drum-hitwhistle2', 'soft-hitclap2']);
  });

  it('格子 = 7 子音效 × 3 组，列出本序号文件 / 默认，1号保留自己的文件', () => {
    const r = buildSampleGroups(
      data((d) => {
        d.sampleFiles = { 'soft-hitclap2': emb('soft-hitclap2.wav'), 'soft-hitclap': emb('soft-hitclap.wav') };
      }),
    );
    const g2 = r.groups.find((g) => g.index === 2)!;
    expect(g2.cells).toHaveLength(21);
    const cell = (bank: string, name: string) => g2.cells.find((c) => c.bank === bank && c.name === name)!;
    expect(cell('soft', 'hitclap')).toMatchObject({ state: 'custom', key: 'soft-hitclap2' });
    // 同组序号 2 没有 drum-hitclap2 / drum-hitclap → 默认；soft-hitwhistle 也没有 → 默认。
    expect(cell('drum', 'hitclap')).toMatchObject({ state: 'default', key: null });
    // 序号 1 和序号 2 的同种音效各用自己的文件。
    const g1 = r.groups.find((g) => g.index === 1)!;
    expect(g1.cells.find((c) => c.bank === 'soft' && c.name === 'hitclap')).toMatchObject({ state: 'custom', key: 'soft-hitclap' });
  });

  it('仅被绿线 / 物件使用但没有文件的空序号不列出；有文件时仍统计使用量且滑条不计', () => {
    const d = data((draft) => {
      draft.timingPoints.push(tp(1000, 3), tp(2000, 3), tp(3000, 0));
      draft.sampleFiles = { 'soft-hitclap': emb('soft-hitclap.wav') };
      draft.hitObjects.push(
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
    });
    expect(buildSampleGroups(d).groups.map((g) => g.index)).toEqual([1]);
    d.sampleFiles['normal-hitclap3'] = emb('normal-hitclap3.wav');
    const r = buildSampleGroups(d);
    const g3 = r.groups.find((g) => g.index === 3)!;
    expect(g3.files.map((f) => f.key)).toEqual(['normal-hitclap3']);
    expect(g3.usage).toEqual({ timingPoints: 2, objects: 1 });
    expect(g3.cells.find((c) => c.bank === 'soft' && c.name === 'hitclap')).toMatchObject({ state: 'default', key: null });
    expect(r.groups.some((g) => g.index === 0)).toBe(false);
    delete d.sampleFiles['normal-hitclap3'];
    expect(buildSampleGroups(d).groups.some((g) => g.index === 3)).toBe(false);
  });

  it('序号2有文件时1号文件和通用文件均不占格；1号自身仍使用通用文件；空序号2不列出', () => {
    const empty2 = buildSampleGroups(data((d) => {
      d.timingPoints.push(tp(1000, 1), tp(2000, 2));
      d.sampleFiles = { 'soft-hitclap': emb('soft-hitclap.wav'), hitwhistle: emb('hitwhistle.wav') };
    }));
    expect(empty2.groups.map((g) => g.index)).toEqual([1]);
    expect(empty2.groups[0].cells.find((c) => c.bank === 'soft' && c.name === 'hitclap')).toMatchObject({ state: 'custom', key: 'soft-hitclap' });
    expect(empty2.groups[0].cells.find((c) => c.bank === 'drum' && c.name === 'hitwhistle')).toMatchObject({ state: 'fallback', key: 'hitwhistle' });

    const with2 = buildSampleGroups(data((d) => {
      d.timingPoints.push(tp(1000, 1), tp(2000, 2));
      d.sampleFiles = { 'soft-hitclap': emb('soft-hitclap.wav'), hitwhistle: emb('hitwhistle.wav'), 'normal-hitnormal2': emb('normal-hitnormal2.wav') };
    }));
    const g2 = with2.groups.find((g) => g.index === 2)!;
    expect(g2.cells.find((c) => c.bank === 'soft' && c.name === 'hitclap')).toMatchObject({ state: 'default', key: null });
    expect(g2.cells.find((c) => c.bank === 'drum' && c.name === 'hitwhistle')).toMatchObject({ state: 'default', key: null });
  });

  it('序号2只放入一种音效时仅该格替换，同序号其它bank和子音效全部默认', () => {
    const r = buildSampleGroups(data((d) => {
      d.sampleFiles = {
        'soft-hitclap2': emb('soft-hitclap2.wav'), 'normal-hitnormal': emb('normal-hitnormal.wav'),
        'soft-hitclap': emb('soft-hitclap.wav'), 'drum-hitclap': emb('drum-hitclap.wav'), hitwhistle: emb('hitwhistle.wav'),
      };
    }));
    const g2 = r.groups.find(g => g.index === 2)!;
    expect(g2.cells.filter(c => c.state === 'custom')).toEqual([
      { bank: 'soft', name: 'hitclap', state: 'custom', key: 'soft-hitclap2', source: emb('soft-hitclap2.wav') },
    ]);
    const untouched = g2.cells.filter(c => c.bank !== 'soft' || c.name !== 'hitclap');
    expect(untouched).toHaveLength(20);
    expect(untouched.every(c => c.state === 'default' && c.key === null)).toBe(true);
  });

  it('无法按序号查到的文件（行尾文件名引用、ppy 查不到的名字）归入「其他」', () => {
    const r = buildSampleGroups(
      data((d) => {
        d.sampleFiles = { kick: emb('kick.wav'), 'soft-hitclap1': emb('soft-hitclap1.wav'), 'soft-hitclap2': emb('soft-hitclap2.wav') };
      }),
    );
    expect(r.others.map((o) => o.key).sort()).toEqual(['kick', 'soft-hitclap1']);
    expect(r.groups.map((g) => g.index)).toEqual([2]);
  });
});

describe('collectOrphanedSampleFileKeysAfterRemovingTimings', () => {
  it('删除绿线后，仅清理不再被任何剩余时间点或非滑条物件引用的序号组绑定', () => {
    const g2a = tp(1000, 2);
    const g3a = tp(2000, 3);
    const g3b = tp(2500, 3);
    const g4a = tp(3000, 4);
    const g5a = tp(3500, 5);
    const d = data((draft) => {
      draft.timingPoints.push(g2a, g3a, g3b, g4a, g5a);
      draft.hitObjects.push(
        createCircle({
          x: 0,
          y: 0,
          time: 3100,
          hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 4, volume: 0 },
        }),
        createSlider({
          x: 0,
          y: 0,
          time: 3600,
          curvePoints: [
            { x: 0, y: 0, type: 'L' },
            { x: 100, y: 0 },
          ],
          pixelLength: 100,
          hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 5, volume: 0 },
        }),
      );
      draft.sampleFiles = {
        'normal-hitnormal2': emb('normal-hitnormal2.wav'),
        'soft-hitclap2': emb('soft-hitclap2.wav'),
        'normal-hitnormal3': emb('normal-hitnormal3.wav'),
        'normal-hitnormal4': emb('normal-hitnormal4.wav'),
        'normal-hitnormal5': emb('normal-hitnormal5.wav'),
        kick: emb('kick.wav'),
      };
    });

    // 删除 g2a（无其他引用）、g3a（还有 g3b 引用 3）、g4a（还有圆圈引用 4）、g5a（仅滑条引用，不计）
    const keys = collectOrphanedSampleFileKeysAfterRemovingTimings(d, [g2a, g3a, g4a, g5a]);
    expect(keys).toEqual(['normal-hitnormal2', 'normal-hitnormal5', 'soft-hitclap2']);
  });

  it('序号 0 或无 sampleFiles 绑定时返回空数组，不触及按文件名引用的 others', () => {
    const g0 = tp(1000, 0);
    const d = data((draft) => {
      draft.timingPoints.push(g0);
      draft.sampleFiles = { kick: emb('kick.wav') };
    });
    expect(collectOrphanedSampleFileKeysAfterRemovingTimings(d, [g0])).toEqual([]);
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
    expect(buildSampleGroups(data((d) => { d.sampleFiles = sampleFiles; })).groups.map((g) => g.index)).toEqual([1, 2]);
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
    const bm = new EditorBeatmap(data((d) => {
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
    const bm = new EditorBeatmap(data((d) => {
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
    const legacy = data((d) => {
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
    const source = data((d) => {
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
    const view = buildSampleGroups(data((d) => {
      d.sampleFiles = { 'normal-hitclap': emb('normal-hitclap.wav') };
      d.timingPoints.push(tp(1000, 2));
    }));
    expect(view.groups.map((g) => g.index)).toEqual([1]);
    expect(view.referencedIndices).toEqual([2]);
    expect(nextNewSampleIndex(view.groups, view.referencedIndices)).toBe(3);
  });
  it('引用序号 1 且存在通用文件时保留序号 1；无通用文件或空序号 2 仍不显示', () => {
    const withFallbackTp = data((d) => {
      d.timingPoints.push(tp(1000, 1), tp(2000, 2));
      d.sampleFiles = { hitclap: emb('hitclap.wav') };
    });
    const r1 = buildSampleGroups(withFallbackTp);
    expect(r1.groups.map((g) => g.index)).toEqual([1]);
    expect(r1.groups[0].cells.find((c) => c.bank === 'normal' && c.name === 'hitclap')).toMatchObject({
      state: 'fallback',
      key: 'hitclap',
    });

    const withFallbackObj = data((d) => {
      d.hitObjects.push(
        createCircle({ x: 0, y: 0, time: 1000, hitSample: { normalSet: 'soft', additionSet: 'soft', customIndex: 1, volume: 0 } }),
      );
      d.sampleFiles = { hitwhistle: emb('hitwhistle.wav') };
    });
    expect(buildSampleGroups(withFallbackObj).groups.map((g) => g.index)).toEqual([1]);

    const withoutFallback = data((d) => {
      d.timingPoints.push(tp(1000, 1));
      d.sampleFiles = { kick: emb('kick.wav') };
    });
    expect(buildSampleGroups(withoutFallback).groups).toEqual([]);
  });
});
