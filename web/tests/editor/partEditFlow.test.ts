// 直点部位编辑全流程（纯函数组合 = EditorView 接线语义，2026-10-05）。
// 链路：Playfield 部位命中 pickObjectPart → partToFocus（点击写口）→
// resolveNodeEditTarget（W/E/R、Shift+W/E/R 路由）→ soundEditOps 节点/物件级命令。
// 覆盖：聚焦头/折返/尾 → 节点级命令（只动该节点）；whole/无聚焦 → 物件级回退；
// 身子聚焦 → W 只切本体 whistle（sliderwhistle，2026-10-07 用户定），E/R 不作用；
// 全部走 history 事务（一步 undo）。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitObject, type Slider, type TimingPointRow } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { partToFocus, resolveBodyEditTarget, resolveNodeEditTarget, type PartFocus } from '@/editor/hitsound/nodeFocus';
import {
  applyOpsAsTransaction,
  setNodeFlagOps,
  setNodesBankOps,
  toggleAdditionOps,
  toggleBodyWhistleOps,
} from '@/editor/hitsound/soundEditOps';
import { createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { pickObjectPart, type HitPart } from '@/editor/playfield/sliderParts';

function row(time: number, beatLength: number): TimingPointRow {
  return {
    time,
    beatLength,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 0,
    uninherited: beatLength > 0,
    effects: 0,
  };
}

function setup() {
  const data = createEmptyBeatmapData();
  data.timingPoints = [row(0, 500)];
  const bm = new EditorBeatmap(data);
  const s = createSlider({
    id: 's1',
    x: 100,
    y: 100,
    time: 1000,
    spanCount: 3,
    curvePoints: [
      { x: 100, y: 100, type: 'L' },
      { x: 300, y: 100 },
    ],
    pixelLength: 200,
  });
  bm.addObject(s);
  return { bm, derived: new EditorDerivedState(bm), history: new EditorHistory(bm), slider: s as Slider };
}

/** EditorView doPartHit 的纯函数等价：命中 → （单选该滑条时）写聚焦。 */
function focusFromClick(part: HitPart, spanCount: number): PartFocus | null {
  return partToFocus(part, spanCount);
}

/** EditorView 操作路由的纯函数等价：聚焦 → W/E/R 命令批。 */
function whistleOps(selected: readonly HitObject[], focus: PartFocus | null) {
  // 身子聚焦优先（EditorView doToggleAddition 同序）：W = 本体 whistle（sliderwhistle）。
  const bodyTarget = resolveBodyEditTarget(selected, focus);
  if (bodyTarget.kind === 'body') return { scope: 'body' as const, ops: toggleBodyWhistleOps(bodyTarget.slider) };
  const nodeTarget = resolveNodeEditTarget(selected, focus?.kind === 'nodes' ? focus.nodeIndices : null);
  if (nodeTarget.kind === 'nodes') {
    const target = !nodeTarget.nodeIndices.every((i) => nodeTarget.slider.edgeSounds[i]?.whistle);
    return { scope: 'nodes' as const, ops: setNodeFlagOps(nodeTarget.slider, nodeTarget.nodeIndices, 'whistle', target) };
  }
  if (nodeTarget.kind === 'objects') return { scope: 'objects' as const, ops: toggleAdditionOps(selected, 'whistle') };
  return { scope: 'none' as const, ops: [] };
}

describe('直点部位编辑：点击 → 聚焦 → 节点级命令', () => {
  it('点折返1 → 节点级 toggle：只动折返1，其余节点与物件级 hitSound 不变；一步 undo', () => {
    const { bm, derived, history, slider } = setup();
    const hit = pickObjectPart(derived, 1000, 300, 100); // 折返1 圈（尾重合，折返优先）
    expect(hit).toEqual({ objectId: 's1', part: { kind: 'repeat', index: 1 } });
    const focus = focusFromClick(hit!.part, slider.spanCount);
    expect(focus).toEqual({ kind: 'nodes', nodeIndices: [1] });

    const { scope, ops } = whistleOps([slider], focus);
    expect(scope).toBe('nodes');
    applyOpsAsTransaction(history, '切换节点 Addition', ops);
    const after = bm.getObject('s1') as Slider;
    expect(after.edgeSounds[1].whistle).toBe(true);
    expect(after.edgeSounds[0].whistle).toBe(false); // 头不动
    expect(after.edgeSounds[2].whistle).toBe(false);
    expect(after.edgeSounds[3].whistle).toBe(false); // 尾不动
    expect(after.hitSound.whistle).toBe(false); // 物件级不动
    history.undo();
    expect((bm.getObject('s1') as Slider).edgeSounds[1].whistle).toBe(false);
  });

  it('点头 → 节点 0；点尾位（折返重合处由 Tab 补达）→ 节点级 bank 只写该节点', () => {
    const { bm, derived, history, slider } = setup();
    const hit = pickObjectPart(derived, 1000, 100, 100);
    const focus = focusFromClick(hit!.part, slider.spanCount);
    expect(focus).toEqual({ kind: 'nodes', nodeIndices: [0] });
    // Shift+W/E/R 等价：scope=normal 写聚焦节点 normal 侧。
    applyOpsAsTransaction(history, '修改节点 SampleSet', setNodesBankOps(slider, [0], 'normal', 'drum'));
    const after = bm.getObject('s1') as Slider;
    expect(after.edgeSets[0].normalSet).toBe('drum');
    expect(after.edgeSets[0].additionSet).not.toBe('drum'); // normal scope 不动附加侧
    expect(after.edgeSets[1].normalSet).not.toBe('drum');
  });

  it('点身子 → body 聚焦（非节点）→ W 只切本体 whistle（= sliderwhistle 开关），节点不动', () => {
    // 2026-10-07 用户定：原「身子 → 物件级回退（整滑条统一覆盖）」改为只切本体 whistle。
    const { bm, derived, history, slider } = setup();
    const hit = pickObjectPart(derived, 1000, 200, 100);
    expect(hit).toEqual({ objectId: 's1', part: { kind: 'body' } });
    const focus = focusFromClick(hit!.part, slider.spanCount);
    expect(focus).toEqual({ kind: 'body' });
    const edgesBefore = JSON.stringify(slider.edgeSounds);
    const { scope, ops } = whistleOps([slider], focus);
    expect(scope).toBe('body');
    expect(ops).toHaveLength(1);
    applyOpsAsTransaction(history, '切换身子 Whistle', ops);
    const after = bm.getObject('s1') as Slider;
    expect(after.hitSound.whistle).toBe(true);
    expect(JSON.stringify(after.edgeSounds)).toBe(edgesBefore);
  });

  it('无聚焦（框选滑条）→ 物件级命令（物件级语义不变）', () => {
    const { slider } = setup();
    const { scope, ops } = whistleOps([slider], null);
    expect(scope).toBe('objects');
    expect(ops).toHaveLength(1); // 单选 → 单条 SetHitSoundCommand
  });
});
