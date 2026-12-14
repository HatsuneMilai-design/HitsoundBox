// hitsound/sampleGroups.ts 测试（2026-10-08 自定义音效重做 阶段 2）：谱面音效组面板的数据——
// 按序号分组（有文件的序号 ∪ 被绿线 / 物件使用的序号，序号 0 不列）；每组 子音效 × 组 的格子
// 各序号独立查找；序号 1 可使用通用文件，N≥2 缺文件直接默认；
// 使用统计（绿线条数 + 非滑条物件数，滑条行尾序号 ppy 不读）；无法按序号查到的文件归入「其他」。

import { describe, expect, it } from 'vitest';
import { createEmptyBeatmapData, type EditorBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { buildSampleGroups } from '@/editor/hitsound/sampleGroups';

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

describe('buildSampleGroups', () => {
  it('空谱面 → 无分组、无其他文件', () => {
    expect(buildSampleGroups(data(() => {}))).toEqual({ groups: [], others: [] });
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
      { bank: 'soft', name: 'hitclap', state: 'custom', key: 'soft-hitclap2' },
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
