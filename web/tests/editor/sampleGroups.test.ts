// hitsound/sampleGroups.ts 测试（2026-10-08 自定义音效重做 阶段 2）：谱面音效组面板的数据——
// 按序号分组（有文件的序号 ∪ 被绿线 / 物件使用的序号，序号 0 不列）；每组 子音效 × 组 的格子
// 各序号独立查找；序号 1 可使用通用文件，N≥2 缺文件直接默认；
// 使用统计（绿线条数 + 非滑条物件数，滑条行尾序号 ppy 不读）；无法按序号查到的文件归入「其他」。

import { describe, expect, it } from 'vitest';
import { createEmptyBeatmapData, type EditorBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { appendStashedSample, buildSampleGroups, collectOrphanedSampleFileKeysAfterRemovingTimings } from '@/editor/hitsound/sampleGroups';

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

  it('被绿线 / 物件使用但没有文件的序号也列出（全部默认），并统计使用量；滑条不计', () => {
    const r = buildSampleGroups(
      data((d) => {
        d.timingPoints.push(tp(1000, 3), tp(2000, 3), tp(3000, 0));
        d.sampleFiles = { 'soft-hitclap': emb('soft-hitclap.wav') };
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
      }),
    );
    const g3 = r.groups.find((g) => g.index === 3)!;
    expect(g3.files).toEqual([]);
    expect(g3.usage).toEqual({ timingPoints: 2, objects: 1 });
    expect(g3.cells.find((c) => c.bank === 'soft' && c.name === 'hitclap')).toMatchObject({ state: 'default', key: null });
    expect(r.groups.some((g) => g.index === 0)).toBe(false);
  });

  it('序号2缺文件时，1号文件和通用文件均不占格；1号自身仍使用通用文件', () => {
    const r = buildSampleGroups(data((d) => {
      d.timingPoints.push(tp(1000, 1), tp(2000, 2));
      d.sampleFiles = { 'soft-hitclap': emb('soft-hitclap.wav'), hitwhistle: emb('hitwhistle.wav') };
    }));
    const g1 = r.groups.find(g => g.index === 1)!;
    const g2 = r.groups.find(g => g.index === 2)!;
    expect(g1.cells.find(c => c.bank === 'soft' && c.name === 'hitclap')).toMatchObject({ state: 'custom', key: 'soft-hitclap' });
    expect(g1.cells.find(c => c.bank === 'drum' && c.name === 'hitwhistle')).toMatchObject({ state: 'fallback', key: 'hitwhistle' });
    expect(g2.files).toEqual([]);
    expect(g2.cells.every(c => c.state === 'default' && c.key === null)).toBe(true);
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
