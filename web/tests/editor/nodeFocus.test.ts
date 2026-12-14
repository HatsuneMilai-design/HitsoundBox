// hitsound/nodeFocus.ts 测试（Sound Editor Phase 7，用户 §十四/§二十二键盘流）。
// 覆盖：Tab / Shift+Tab 节点循环聚焦（头→折返…→尾，越界回绕）、spanCount 变化后
// 越界钳制、resolveNodeEditTarget 路由（聚焦节点+单选同一条滑条 → 节点级；
// 多选/非滑条/无聚焦 → 物件级；无选中 → none 走放置默认值）。

import { describe, expect, it } from 'vitest';
import type { Slider } from '@/editor/beatmap/types';
import {
  clampNodeFocus,
  clampPartFocus,
  cycleNodeFocus,
  cyclePartFocus,
  partToFocus,
  resolveBodyEditTarget,
  resolveNodeEditTarget,
} from '@/editor/hitsound/nodeFocus';
import { createCircle, createSlider } from '@/editor/objects/hitObject';

function slider(id: string, spanCount = 2): Slider {
  return createSlider({ x: 0, y: 0, time: 100, id, spanCount }) as Slider;
}

describe('cycleNodeFocus（Tab 循环）', () => {
  it('无聚焦时：Tab → 头节点，Shift+Tab → 尾节点', () => {
    expect(cycleNodeFocus(null, 3, 1)).toBe(0);
    expect(cycleNodeFocus(null, 3, -1)).toBe(2);
  });

  it('顺序循环并在边界回绕（头→折返…→尾→头）', () => {
    // spanCount=2 → 3 节点（0 头 / 1 折返 / 2 尾）。
    expect(cycleNodeFocus(0, 3, 1)).toBe(1);
    expect(cycleNodeFocus(1, 3, 1)).toBe(2);
    expect(cycleNodeFocus(2, 3, 1)).toBe(0); // 尾 → 头回绕
    expect(cycleNodeFocus(0, 3, -1)).toBe(2); // 头 → 尾回绕
    expect(cycleNodeFocus(2, 3, -1)).toBe(1);
  });

  it('单节点滑条（spanCount=1 → 2 节点）往返', () => {
    expect(cycleNodeFocus(0, 2, 1)).toBe(1);
    expect(cycleNodeFocus(1, 2, 1)).toBe(0);
  });

  it('nodeCount≤0 → null（防御）', () => {
    expect(cycleNodeFocus(null, 0, 1)).toBeNull();
    expect(cycleNodeFocus(1, 0, -1)).toBeNull();
  });
});

describe('clampNodeFocus（spanCount 变化收敛）', () => {
  it('范围内不变；越界钳到末节点；null 保持 null；nodeCount≤0 → null', () => {
    expect(clampNodeFocus(1, 4)).toBe(1);
    expect(clampNodeFocus(3, 2)).toBe(1); // 拖尾缩 span 后越界
    expect(clampNodeFocus(null, 3)).toBeNull();
    expect(clampNodeFocus(2, 0)).toBeNull();
  });
});

describe('resolveNodeEditTarget（W/E/R、Shift+W/E/R 路由）', () => {
  it('无选中 → none（放置默认值路径）', () => {
    expect(resolveNodeEditTarget([], null)).toEqual({ kind: 'none' });
    expect(resolveNodeEditTarget([], [0])).toEqual({ kind: 'none' }); // 残留聚焦也无效
  });

  it('单选滑条 + 有效聚焦（单/多）→ nodes（作用于全部聚焦节点）', () => {
    const s = slider('a', 3); // 4 节点
    expect(resolveNodeEditTarget([s], [2])).toEqual({ kind: 'nodes', slider: s, nodeIndices: [2] });
    expect(resolveNodeEditTarget([s], [0])).toEqual({ kind: 'nodes', slider: s, nodeIndices: [0] });
    expect(resolveNodeEditTarget([s], [3])).toEqual({ kind: 'nodes', slider: s, nodeIndices: [3] }); // 尾
    // 重合位置集合（Playfield 二次点选的头+尾）
    expect(resolveNodeEditTarget([s], [0, 3])).toEqual({ kind: 'nodes', slider: s, nodeIndices: [0, 3] });
  });

  it('单选滑条但聚焦全越界（陈旧值）→ objects（防御回落）；部分越界只留在界内节点', () => {
    const s = slider('a', 1); // 2 节点
    expect(resolveNodeEditTarget([s], [5])).toEqual({ kind: 'objects' });
    expect(resolveNodeEditTarget([s], [0, 5])).toEqual({ kind: 'nodes', slider: s, nodeIndices: [0] });
  });

  it('单选滑条无聚焦 → objects（物件级，与现状一致）', () => {
    expect(resolveNodeEditTarget([slider('a')], null)).toEqual({ kind: 'objects' });
    expect(resolveNodeEditTarget([slider('a')], [])).toEqual({ kind: 'objects' });
  });

  it('多选（含滑条）→ objects（节点级仅单选生效）', () => {
    const s = slider('a');
    const c = createCircle({ x: 0, y: 0, time: 200, id: 'b' });
    expect(resolveNodeEditTarget([s, c], [1])).toEqual({ kind: 'objects' });
  });

  it('单选非滑条 + 聚焦残留 → objects', () => {
    const c = createCircle({ x: 0, y: 0, time: 200, id: 'b' });
    expect(resolveNodeEditTarget([c], [0])).toEqual({ kind: 'objects' });
  });
});

// ---- 部位聚焦模型（Playfield 直点部位编辑）：PartFocus = 节点（头/折返/尾）或身子；
// 点击与 Tab 写同一处（partToFocus / cyclePartFocus / clampPartFocus）。
// 2026-10-07 多节点模型：PartFocus.nodes = 节点集合（时间轴/Tab = 单个；Playfield 二次点 = 重合位置全部）。----

describe('partToFocus（部位命中 → 聚焦值，统一写口）', () => {
  it('头/折返/尾 → 单节点集合；身子 → body；whole（circle/spinner）→ null', () => {
    expect(partToFocus({ kind: 'head' }, 3)).toEqual({ kind: 'nodes', nodeIndices: [0] });
    expect(partToFocus({ kind: 'repeat', index: 2 }, 3)).toEqual({ kind: 'nodes', nodeIndices: [2] });
    expect(partToFocus({ kind: 'tail' }, 3)).toEqual({ kind: 'nodes', nodeIndices: [3] });
    expect(partToFocus({ kind: 'body' }, 3)).toEqual({ kind: 'body' });
    expect(partToFocus({ kind: 'whole' }, 3)).toBeNull();
  });
});

describe('cyclePartFocus（Tab 循环，与点击写同一处）', () => {
  it('无聚焦 → Tab 头节点 / Shift+Tab 尾节点；以集合首节点为当前位回绕', () => {
    expect(cyclePartFocus(null, 3, 1)).toEqual({ kind: 'nodes', nodeIndices: [0] });
    expect(cyclePartFocus(null, 3, -1)).toEqual({ kind: 'nodes', nodeIndices: [2] });
    expect(cyclePartFocus({ kind: 'nodes', nodeIndices: [2] }, 3, 1)).toEqual({ kind: 'nodes', nodeIndices: [0] });
    // 多节点集合按首节点循环（结果恒为单节点集合）
    expect(cyclePartFocus({ kind: 'nodes', nodeIndices: [0, 2] }, 3, -1)).toEqual({ kind: 'nodes', nodeIndices: [2] });
  });

  it('身子聚焦时 Tab → 头节点、Shift+Tab → 尾节点（身子不入 Tab 循环）', () => {
    expect(cyclePartFocus({ kind: 'body' }, 3, 1)).toEqual({ kind: 'nodes', nodeIndices: [0] });
    expect(cyclePartFocus({ kind: 'body' }, 3, -1)).toEqual({ kind: 'nodes', nodeIndices: [2] });
  });

  it('nodeCount≤0 → null', () => {
    expect(cyclePartFocus(null, 0, 1)).toBeNull();
    expect(cyclePartFocus({ kind: 'body' }, 0, 1)).toBeNull();
  });
});

describe('clampPartFocus（收敛：spanCount 变化/选择切换）', () => {
  it('过滤越界节点（全越界 → null；部分越界只留在界内）；null 保持 null', () => {
    expect(clampPartFocus({ kind: 'nodes', nodeIndices: [3] }, 2)).toBeNull();
    expect(clampPartFocus({ kind: 'nodes', nodeIndices: [1, 3] }, 2)).toEqual({ kind: 'nodes', nodeIndices: [1] });
    expect(clampPartFocus({ kind: 'nodes', nodeIndices: [1] }, 4)).toEqual({ kind: 'nodes', nodeIndices: [1] });
    expect(clampPartFocus(null, 3)).toBeNull();
  });

  it('身子聚焦：滑条仍在（nodeCount>0）保持 body；否则 → null', () => {
    expect(clampPartFocus({ kind: 'body' }, 3)).toEqual({ kind: 'body' });
    expect(clampPartFocus({ kind: 'body' }, 0)).toBeNull();
  });
});

describe('resolveBodyEditTarget：身子聚焦路由（2026-10-07 身子 W = sliderwhistle）', () => {
  it('单选滑条 + 身子聚焦 → body 目标', () => {
    const s = slider('s', 2);
    expect(resolveBodyEditTarget([s], { kind: 'body' })).toEqual({ kind: 'body', slider: s });
  });

  it('节点聚焦 / 无聚焦 / 多选 / 非滑条 → none', () => {
    const s = slider('s', 2);
    expect(resolveBodyEditTarget([s], { kind: 'nodes', nodeIndices: [0] })).toEqual({ kind: 'none' });
    expect(resolveBodyEditTarget([s], null)).toEqual({ kind: 'none' });
    expect(resolveBodyEditTarget([s, slider('t', 1)], { kind: 'body' })).toEqual({ kind: 'none' });
    expect(resolveBodyEditTarget([createCircle({ id: 'c', x: 0, y: 0, time: 0 })], { kind: 'body' })).toEqual({ kind: 'none' });
    expect(resolveBodyEditTarget([], { kind: 'body' })).toEqual({ kind: 'none' });
  });
});
