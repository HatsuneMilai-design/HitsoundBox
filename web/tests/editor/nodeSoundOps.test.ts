// hitsound/soundEditOps.ts 节点级 ops 测试（Sound Editor Phase 7，用户 §二十二）。
// 覆盖：toggleNodeFlagOps（单节点 XOR）、setNodeBankOps（both/normal/addition 三 scope
// 与 inherit 清除语义，镜像物件级 applyBankScope）、越界安全。
// （applyNodeToAllNodesOps 随部位卡「⇉ 应用到所有节点」于 2026-10-08 删除。）

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type EditorBeatmapData, type Slider, type TimingPointRow } from '@/editor/beatmap/types';
import { SetSliderEdgeSetsCommand, SetSliderEdgeSoundCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import {
  applyEdgeBankScope,
  applyOpsAsTransaction,
  setNodeBankOps,
  toggleNodeFlagOps,
} from '@/editor/hitsound/soundEditOps';
import { createSlider } from '@/editor/objects/hitObject';

function redLine(partial: Partial<TimingPointRow> = {}): TimingPointRow {
  return {
    time: 0,
    beatLength: 500,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 100,
    uninherited: true,
    effects: 0,
    ...partial,
  };
}

function setup(edit?: (data: EditorBeatmapData) => void) {
  const data = createEmptyBeatmapData();
  data.timingPoints = [redLine({ time: 0 })];
  edit?.(data);
  const bm = new EditorBeatmap(data);
  const history = new EditorHistory(bm);
  return { bm, history };
}

function sliderOf(bm: EditorBeatmap, id: string): Slider {
  const o = bm.getObject(id);
  if (!o || o.kind !== 'slider') throw new Error('not a slider');
  return o as Slider;
}

/** 3-span 滑条（4 节点：头/折返1/折返2/尾），各节点音效互不相同。 */
function makeSlider(id: string): Slider {
  return createSlider({
    x: 100,
    y: 100,
    time: 1000,
    id,
    spanCount: 3,
    curvePoints: [
      { x: 100, y: 100, type: 'L' },
      { x: 300, y: 100 },
    ],
    edgeSounds: [
      { whistle: true, finish: false, clap: false },
      { whistle: false, finish: true, clap: false },
      { whistle: false, finish: false, clap: true },
      { whistle: false, finish: false, clap: false },
    ],
    edgeSets: [
      { normalSet: 'soft', additionSet: 'soft' },
      { normalSet: 'drum', additionSet: 'drum' },
      { normalSet: 'normal', additionSet: 'normal' },
      { normalSet: 'soft', additionSet: 'drum' },
    ],
  });
}

describe('applyEdgeBankScope', () => {
  it('both：两侧同设并清除两侧 inherit；normal/addition：只动对应侧', () => {
    const sets = { normalSet: 'soft' as const, additionSet: 'drum' as const, normalSetInherit: true, additionSetInherit: true };
    const both = applyEdgeBankScope(sets, 'both', 'normal');
    expect(both).toEqual({ normalSet: 'normal', additionSet: 'normal', normalSetInherit: undefined, additionSetInherit: undefined });
    const normalOnly = applyEdgeBankScope(sets, 'normal', 'drum');
    expect(normalOnly.normalSet).toBe('drum');
    expect(normalOnly.additionSet).toBe('drum'); // 原值
    expect(normalOnly.normalSetInherit).toBeUndefined();
    expect(normalOnly.additionSetInherit).toBe(true); // 未动侧保留
    const additionOnly = applyEdgeBankScope(sets, 'addition', 'soft');
    expect(additionOnly.additionSet).toBe('soft');
    expect(additionOnly.normalSet).toBe('soft'); // 原值
    expect(additionOnly.additionSetInherit).toBeUndefined();
    expect(additionOnly.normalSetInherit).toBe(true);
  });
});

describe('toggleNodeFlagOps', () => {
  it('生成 SetSliderEdgeSoundCommand 并在模型上 XOR；undo 还原', () => {
    const { bm, history } = setup((d) => d.hitObjects.push(makeSlider('s1')));
    const s = sliderOf(bm, 's1');
    const cmds = toggleNodeFlagOps(s, 1, 'whistle');
    expect(cmds).toHaveLength(1);
    expect(cmds[0]).toBeInstanceOf(SetSliderEdgeSoundCommand);
    applyOpsAsTransaction(history, '切换节点 Addition', cmds);
    expect(sliderOf(bm, 's1').edgeSounds[1].whistle).toBe(true);
    expect(sliderOf(bm, 's1').edgeSounds[1].finish).toBe(true); // 其余 flag 不动
    expect(sliderOf(bm, 's1').edgeSounds[0].whistle).toBe(true); // 其余节点不动
    history.undo();
    expect(sliderOf(bm, 's1').edgeSounds[1].whistle).toBe(false);
    history.redo();
    expect(sliderOf(bm, 's1').edgeSounds[1].whistle).toBe(true);
  });

  it('越界节点 → 空批（不抛错）', () => {
    const { bm } = setup((d) => d.hitObjects.push(makeSlider('s1')));
    const s = sliderOf(bm, 's1');
    expect(toggleNodeFlagOps(s, 4, 'whistle')).toEqual([]);
    expect(toggleNodeFlagOps(s, -1, 'whistle')).toEqual([]);
  });
});

describe('setNodeBankOps', () => {
  it('scope=both：两侧同设，清除 inherit（默认节点带 inherit 标记）', () => {
    const { bm, history } = setup((d) => d.hitObjects.push(createSlider({ x: 0, y: 0, time: 100, id: 's2', spanCount: 1 })));
    const s = sliderOf(bm, 's2');
    expect(s.edgeSets[0].normalSetInherit).toBe(true); // createSlider 默认继承本体（本体默认全继承）
    applyOpsAsTransaction(history, '修改节点 SampleSet', setNodeBankOps(s, 0, 'both', 'drum'));
    const cur = sliderOf(bm, 's2').edgeSets[0];
    expect(cur.normalSet).toBe('drum');
    expect(cur.additionSet).toBe('drum');
    expect(cur.normalSetInherit).toBeUndefined();
    expect(cur.additionSetInherit).toBeUndefined();
    history.undo();
    expect(sliderOf(bm, 's2').edgeSets[0].normalSetInherit).toBe(true);
  });

  it('scope=addition：只动附加侧（§二十二 Head=soft hitnormal + drum whistle 场景）', () => {
    const { bm, history } = setup((d) => d.hitObjects.push(makeSlider('s1')));
    const s = sliderOf(bm, 's1');
    const cmds = setNodeBankOps(s, 0, 'addition', 'drum');
    expect(cmds).toHaveLength(1);
    expect(cmds[0]).toBeInstanceOf(SetSliderEdgeSetsCommand);
    applyOpsAsTransaction(history, '修改节点附加组', cmds);
    const cur = sliderOf(bm, 's1').edgeSets[0];
    expect(cur.normalSet).toBe('soft'); // 不动
    expect(cur.additionSet).toBe('drum');
    history.undo();
    expect(sliderOf(bm, 's1').edgeSets[0].additionSet).toBe('soft');
  });

  it('越界节点 → 空批', () => {
    const { bm } = setup((d) => d.hitObjects.push(makeSlider('s1')));
    expect(setNodeBankOps(sliderOf(bm, 's1'), 9, 'both', 'soft')).toEqual([]);
  });
});
