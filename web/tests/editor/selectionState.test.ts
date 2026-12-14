// hitsound/selectionState.ts 测试（2026-10-08 ppy 对齐）：Hitsound 面板显示状态 =
// lazer HitObjectComposer.SelectionState.UpdateTernaryStates 的汇总规则——
// 遍历选中物件全部样本组（本体 + 滑条每个节点，enumerateAllSamples）：
// - SampleSet（normal 侧）：全部组一致 → 该值（继承 = auto），否则 ''（不一致）；
// - Additions（附加侧）：只看带 addition 的组（无任何 addition 时退回看全部组）；
// - Whistle/Finish/Clap：全部组都有 → all，都没有 → none，否则 some。

import { describe, expect, it } from 'vitest';
import type { Slider } from '@/editor/beatmap/types';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { selectionAdditionState, selectionBankState } from '@/editor/hitsound/selectionState';

function circle(id: string, hitSample?: Parameters<typeof createCircle>[0]['hitSample'], whistle = false) {
  return createCircle({ id, x: 0, y: 0, time: 1000, hitSample, hitSound: { whistle, finish: false, clap: false } });
}

function slider(): Slider {
  return createSlider({
    id: 's1',
    x: 100,
    y: 100,
    time: 2000,
    spanCount: 2,
    curvePoints: [
      { x: 100, y: 100, type: 'L' },
      { x: 300, y: 100 },
    ],
    pixelLength: 200,
  });
}

describe('selectionBankState', () => {
  it('normal 显式 Soft + 附加组 Auto（.osu 2:0，截图里显示「混合」的情形）→ SampleSet=soft、Additions=auto', () => {
    const c = circle('c1', { normalSet: 'soft', additionSet: 'soft', customIndex: 0, volume: 0, additionSetInherit: true });
    expect(selectionBankState([c], 'normal')).toBe('soft');
    expect(selectionBankState([c], 'addition')).toBe('auto');
  });

  it('默认全继承（0:0）→ auto / auto；显式 1:3 → normal / drum', () => {
    expect(selectionBankState([circle('c1')], 'normal')).toBe('auto');
    expect(selectionBankState([circle('c1')], 'addition')).toBe('auto');
    const c = circle('c2', { normalSet: 'normal', additionSet: 'drum', customIndex: 0, volume: 0 });
    expect(selectionBankState([c], 'normal')).toBe('normal');
    expect(selectionBankState([c], 'addition')).toBe('drum');
  });

  it('单个物件永不「不一致」；多选值不同 → 不一致（空串）', () => {
    const a = circle('a', { normalSet: 'soft', additionSet: 'soft', customIndex: 0, volume: 0 });
    const b = circle('b', { normalSet: 'drum', additionSet: 'soft', customIndex: 0, volume: 0 });
    expect(selectionBankState([a, b], 'normal')).toBe('');
    expect(selectionBankState([a, b], 'addition')).toBe('soft');
  });

  it('滑条：本体与节点 bank 不一致 → 不一致；全部一致 → 该值', () => {
    const s = slider(); // 本体与节点缺省全继承
    expect(selectionBankState([s], 'normal')).toBe('auto');
    s.edgeSets[1] = { normalSet: 'drum', additionSet: 'drum' };
    expect(selectionBankState([s], 'normal')).toBe('');
  });

  it('附加侧只看带 addition 的组（lazer：无 addition 的组不参与附加组状态）', () => {
    const s = slider();
    s.edgeSounds = s.edgeSounds.map(() => ({ whistle: true, finish: false, clap: false }));
    s.edgeSets = s.edgeSets.map(() => ({ normalSet: 'normal', additionSet: 'drum' }));
    // 本体无 addition（附加侧仍是继承）→ 不参与；节点全是 drum。
    expect(selectionBankState([s], 'addition')).toBe('drum');
  });

  it('选中里完全没有 addition → 附加侧退回看全部组', () => {
    const a = circle('a', { normalSet: 'soft', additionSet: 'drum', customIndex: 0, volume: 0 });
    expect(selectionBankState([a], 'addition')).toBe('drum');
  });
});

describe('selectionAdditionState', () => {
  it('圈：开 → all，关 → none', () => {
    expect(selectionAdditionState([circle('c', undefined, true)], 'whistle')).toBe('all');
    expect(selectionAdditionState([circle('c')], 'whistle')).toBe('none');
  });

  it('滑条：本体 + 全部节点都有才算 all；只有部分 → some', () => {
    const s = slider();
    s.hitSound = { whistle: true, finish: false, clap: false };
    expect(selectionAdditionState([s], 'whistle')).toBe('some'); // 节点没有
    s.edgeSounds = s.edgeSounds.map(() => ({ whistle: true, finish: false, clap: false }));
    expect(selectionAdditionState([s], 'whistle')).toBe('all');
    s.hitSound = { whistle: false, finish: false, clap: false };
    expect(selectionAdditionState([s], 'whistle')).toBe('some'); // 本体没有
  });

  it('多选：有的有有的没有 → some', () => {
    expect(selectionAdditionState([circle('a', undefined, true), circle('b')], 'whistle')).toBe('some');
  });
});
