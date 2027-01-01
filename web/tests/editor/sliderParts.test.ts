// playfield/sliderParts.ts 部位级命中几何测试（Playfield 直点部位编辑前置）。
// 覆盖：
// - sliderNodePositions：头 = 路径起点；折返 i 按 span 奇偶在路径终/起点交替；尾 = EndPosition。
// - hitTestObjectPart：层级判定 头圈(R) → 折返圈(R，按下标升序) → 尾圈(R) → body 折线（≤ body 半径
//   = R × SLIDER_BODY_RADIUS_FACTOR）→ 未命中；端点优先于 body（与视觉层级一致）；
//   堆叠情形（stackOffset 平移后命中随之平移）。
// - pickObjectPart：可见窗过滤 + 最上层优先（数组末位 = 最上层）；circle/spinner → whole。
// - partToNodeIndex：head→0 / repeat i→i / tail→spanCount / body·whole→null。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitObject, type Slider, type TimingPointRow } from '@/editor/beatmap/types';
import { circleRadius, circleScale } from '@/editor/core/difficulty';
import { stackOffset } from '@/editor/core/stacking';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { computeSliderPath } from '@/editor/objects/sliderPath';
import { CIRCLE_BODY_RATIO } from '@/editor/playfield/circleSize';
import { EditorDerivedState, type DerivedObject } from '@/editor/playfield/derivedState';
import {
  coincidentNodeIndices,
  hitTestObjectPart,
  hitTestTimelineObjectPart,
  partToNodeIndex,
  pickObjectPart,
  sliderNodePositions,
} from '@/editor/playfield/sliderParts';
import { SLIDER_BODY_RADIUS_FACTOR } from '@/editor/playfield/sliderBody';

const CS = 5;
const R = circleRadius(CS);
const BODY_R = R * SLIDER_BODY_RADIUS_FACTOR;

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

/** 直线滑条 (100,100) → (300,100)，pixelLength 200。 */
function straightSlider(id: string, spanCount: number, time = 1000): Slider {
  return createSlider({
    id,
    x: 100,
    y: 100,
    time,
    spanCount,
    curvePoints: [
      { x: 100, y: 100, type: 'L' },
      { x: 300, y: 100 },
    ],
    pixelLength: 200,
  }) as Slider;
}

function setupWith(...objects: HitObject[]): {
  bm: EditorBeatmap;
  derived: EditorDerivedState;
} {
  const data = createEmptyBeatmapData();
  data.difficulty.cs = CS;
  data.timingPoints = [row(0, 500)];
  const bm = new EditorBeatmap(data);
  for (const o of objects) bm.addObject(o);
  return { bm, derived: new EditorDerivedState(bm) };
}

function derivedOf(derived: EditorDerivedState, id: string): DerivedObject {
  const d = derived.objects.find((o) => o.object.id === id);
  if (!d) throw new Error(`no derived object ${id}`);
  return d;
}

describe('sliderNodePositions（节点部位坐标，不含堆叠偏移）', () => {
  it('spanCount=1：头 = 路径起点，尾 = 路径终点', () => {
    const { derived } = setupWith(straightSlider('s', 1));
    const pos = sliderNodePositions(derivedOf(derived, 's'));
    expect(pos).toHaveLength(2);
    expect(pos[0]).toEqual({ x: 100, y: 100 });
    expect(pos[1]).toEqual({ x: 300, y: 100 });
  });

  it('spanCount=3：折返按 span 奇偶交替（折返1 在终点、折返2 在起点），尾 = EndPosition（奇数 span → 终点）', () => {
    const { derived } = setupWith(straightSlider('s', 3));
    const pos = sliderNodePositions(derivedOf(derived, 's'));
    expect(pos).toHaveLength(4);
    expect(pos[0]).toEqual({ x: 100, y: 100 }); // 头
    expect(pos[1]).toEqual({ x: 300, y: 100 }); // 折返1（奇 → 终点）
    expect(pos[2]).toEqual({ x: 100, y: 100 }); // 折返2（偶 → 起点）
    expect(pos[3]).toEqual({ x: 300, y: 100 }); // 尾（奇数 span → 终点）
  });

  it('spanCount=2：尾 = EndPosition（偶数 span → 起点，与头重合）', () => {
    const { derived } = setupWith(straightSlider('s', 2));
    const pos = sliderNodePositions(derivedOf(derived, 's'));
    expect(pos).toHaveLength(3);
    expect(pos[2]).toEqual({ x: 100, y: 100 });
  });
});

describe('hitTestObjectPart（单物件部位层级：头 → 折返… → 尾 → body → 未命中）', () => {
  it('点头圈（含边上、path 上的 R 内点）→ head（端点优先于 body）', () => {
    const { derived } = setupWith(straightSlider('s', 1));
    const d = derivedOf(derived, 's');
    expect(hitTestObjectPart(d, R, circleScale(CS), 100, 100)).toEqual({ kind: 'head' });
    // path 上距头 0.9R 的点：同时在 body 距离内 —— 端点优先。
    expect(hitTestObjectPart(d, R, circleScale(CS), 100 + R * 0.9, 100)).toEqual({ kind: 'head' });
  });

  it('点尾圈 → tail', () => {
    const { derived } = setupWith(straightSlider('s', 1));
    const d = derivedOf(derived, 's');
    expect(hitTestObjectPart(d, R, circleScale(CS), 300, 100)).toEqual({ kind: 'tail' });
    expect(hitTestObjectPart(d, R, circleScale(CS), 300 - R * 0.5, 100)).toEqual({ kind: 'tail' });
  });

  it('点折返圈 → repeat（index = 节点下标）', () => {
    const { derived } = setupWith(straightSlider('s', 2));
    const d = derivedOf(derived, 's');
    expect(hitTestObjectPart(d, R, circleScale(CS), 300, 100)).toEqual({ kind: 'repeat', index: 1 });
  });

  it('端点重合时按 头 > 折返(升序) > 尾 优先级', () => {
    const { derived } = setupWith(straightSlider('s', 3));
    const d = derivedOf(derived, 's');
    // 起点：头 与 折返2 重合 → 头。
    expect(hitTestObjectPart(d, R, circleScale(CS), 100, 100)).toEqual({ kind: 'head' });
    // 终点：折返1 与 尾 重合 → 折返1。
    expect(hitTestObjectPart(d, R, circleScale(CS), 300, 100)).toEqual({ kind: 'repeat', index: 1 });
    // spanCount=2：头尾重合于起点 → 头。
    const { derived: d2 } = setupWith(straightSlider('s2', 2));
    expect(hitTestObjectPart(derivedOf(d2, 's2'), R, circleScale(CS), 100, 100)).toEqual({ kind: 'head' });
  });

  it('点身子中段（端圈外、body 半径内）→ body；body 半径外 → 未命中', () => {
    const { derived } = setupWith(straightSlider('s', 1));
    const d = derivedOf(derived, 's');
    expect(hitTestObjectPart(d, R, circleScale(CS), 200, 100)).toEqual({ kind: 'body' });
    // 法线方向 0.85×body 半径内 → body。
    expect(hitTestObjectPart(d, R, circleScale(CS), 200, 100 + BODY_R * 0.85)).toEqual({ kind: 'body' });
    // 法线方向超出 body 半径（但在端圈外）→ 未命中。
    expect(hitTestObjectPart(d, R, circleScale(CS), 200, 100 + BODY_R + 2)).toBeNull();
    // 远处 → 未命中。
    expect(hitTestObjectPart(d, R, circleScale(CS), 450, 300)).toBeNull();
  });

  it('堆叠情形：stackOffset 平移后命中位置随之平移', () => {
    const slider = straightSlider('s', 1);
    const path = computeSliderPath(slider.curvePoints, { expectedDistance: slider.pixelLength ?? undefined });
    const scale = circleScale(CS);
    const stackHeight = 10;
    const off = stackOffset(stackHeight, scale);
    const d: DerivedObject = {
      object: slider,
      time: slider.time,
      endTime: slider.time + 500,
      endX: 300,
      endY: 100,
      stackHeight,
      path,
      events: null,
      spanDuration: 500,
    };
    // 平移后的头圈中心 → head。
    expect(hitTestObjectPart(d, R, scale, 100 + off, 100 + off)).toEqual({ kind: 'head' });
    // 未平移的原位：头心距 |off|·√2 超出 R；原位到平移后路径的法距 = |off| 超出 body 半径 → 未命中。
    expect(Math.hypot(off, off)).toBeGreaterThan(R);
    expect(Math.abs(off)).toBeGreaterThan(BODY_R);
    expect(hitTestObjectPart(d, R, scale, 100, 100)).toBeNull();
  });

  it('editor 模式去堆叠（2026-10-07 用户定）：命中按原始位置，不受 stackOffset 影响', () => {
    const slider = straightSlider('s', 1);
    const path = computeSliderPath(slider.curvePoints, { expectedDistance: slider.pixelLength ?? undefined });
    const scale = circleScale(CS);
    const d: DerivedObject = {
      object: slider,
      time: slider.time,
      endTime: slider.time + 500,
      endX: 300,
      endY: 100,
      stackHeight: 10,
      path,
      events: null,
      spanDuration: 500,
    };
    // 原始头心 → head；平移后的位置反而未命中。
    expect(hitTestObjectPart(d, R, scale, 100, 100, 'editor')).toEqual({ kind: 'head' });
    expect(hitTestObjectPart(d, R, scale, 100 + stackOffset(10, scale), 100 + stackOffset(10, scale), 'editor')).toBeNull();
    // 缺省（gameplay）维持 ppy 堆叠：平移后命中（与上一用例互证）。
    expect(hitTestObjectPart(d, R, scale, 100 + stackOffset(10, scale), 100 + stackOffset(10, scale))).toEqual({ kind: 'head' });
  });

  it('节点与圆圈同一规则（2026-10-11 用户定，取代 10-07「过节奏点即不可选」）：过点后到完全消失（节点时间 +700ms）前都可选；身子在完全消失前可选', () => {
    const slider = straightSlider('s', 3); // 头(100,100) → 折返1(300,100) → 折返2(100,100) → 尾(300,100)
    const path = computeSliderPath(slider.curvePoints, { expectedDistance: slider.pixelLength ?? undefined });
    const scale = circleScale(CS);
    const d: DerivedObject = {
      object: slider,
      time: slider.time,
      endTime: slider.time + 1500,
      endX: 300,
      endY: 100,
      stackHeight: 0,
      path,
      events: null,
      spanDuration: 500,
    };
    const head = slider.time; // 头 = 1000，折返1 = 1500，折返2 = 2000，尾 = 2500
    // 未到：头优先（重合处头盖住折返2）。
    expect(hitTestObjectPart(d, R, scale, 100, 100, 'editor', 900)).toEqual({ kind: 'head' });
    // 头已过节奏点但还没消失：仍可选（原先会让位给折返2）。
    expect(hitTestObjectPart(d, R, scale, 100, 100, 'editor', head + 600)).toEqual({ kind: 'head' });
    expect(hitTestObjectPart(d, R, scale, 300, 100, 'editor', head + 600)).toEqual({ kind: 'repeat', index: 1 });
    expect(hitTestObjectPart(d, R, scale, 100, 100, 'editor', head + 699)).toEqual({ kind: 'head' });
    expect(hitTestObjectPart(d, R, scale, 100, 100, 'editor', head + 700)).toEqual({ kind: 'repeat', index: 2 });
    expect(hitTestObjectPart(d, R, scale, 100, 100, 'gameplay', head + 239)).toEqual({ kind: 'head' });
    expect(hitTestObjectPart(d, R, scale, 100, 100, 'gameplay', head + 240)).toEqual({ kind: 'repeat', index: 2 });
    // 身子完全消失后不可点（endTime+240 起 body 已淡出至 0，物件已消失的位置视为空白）。
    expect(hitTestObjectPart(d, R, scale, 200, 100, 'editor', 99999)).toBeNull();
    expect(hitTestObjectPart(d, R, scale, 100, 100, 'editor', 99999)).toBeNull();
    // 边界：endTime=2500，body 消失点 = endTime+240=2740——2740 起不可点，2739 仍可选。
    expect(hitTestObjectPart(d, R, scale, 200, 100, 'editor', 2739)).toEqual({ kind: 'body' });
    expect(hitTestObjectPart(d, R, scale, 200, 100, 'editor', 2740)).toBeNull();
    // 不传 time（旧调用形态）= 不做时间过滤（行为不变）。
    expect(hitTestObjectPart(d, R, scale, 100, 100, 'editor')).toEqual({ kind: 'head' });
  });

  it.each(['gameplay', 'editor'] as const)('%s 圆圈与转盘在淡出结束时不再命中', mode => {
    const { derived } = setupWith(createCircle({ id: 'c', x: 100, y: 100, time: 1000 }));
    const { derived: ds } = setupWith(createSpinner({ id: 'sp', time: 1000, endTime: 2000 }));
    for (const d of [derivedOf(derived, 'c'), derivedOf(ds, 'sp')]) {
      const fade = mode === 'editor' && d.object.kind === 'circle' ? 700 : 240;
      const hit = (dt: number) => hitTestObjectPart(d, R, circleScale(CS), d.object.x, d.object.y, mode, d.endTime + dt);
      expect(hit(fade - 1)).toEqual({ kind: 'whole' });
      expect(hit(fade)).toBeNull();
    }
  });

  it('circle / spinner → whole', () => {
    const { derived } = setupWith(createCircle({ id: 'c', x: 100, y: 100, time: 1000 }));
    expect(hitTestObjectPart(derivedOf(derived, 'c'), R, circleScale(CS), 100, 100)).toEqual({ kind: 'whole' });
    expect(hitTestObjectPart(derivedOf(derived, 'c'), R, circleScale(CS), 450, 300)).toBeNull();

    const { derived: ds } = setupWith(createSpinner({ id: 'sp', time: 1000, endTime: 2000 }));
    expect(hitTestObjectPart(derivedOf(ds, 'sp'), R, circleScale(CS), 256, 192)).toEqual({ kind: 'whole' });
    expect(hitTestObjectPart(derivedOf(ds, 'sp'), R, circleScale(CS), 450, 350)).toBeNull();
  });
});

describe('pickObjectPart（场景级：可见窗 + 最上层优先）', () => {
  it('返回 objectId + part；不可见时刻 → null', () => {
    const { derived } = setupWith(straightSlider('s', 1, 1000));
    expect(pickObjectPart(derived, 1000, 100, 100)).toEqual({ objectId: 's', part: { kind: 'head' } });
    expect(pickObjectPart(derived, 1000, 200, 100)).toEqual({ objectId: 's', part: { kind: 'body' } });
    // 物件尚未出现（preempt 窗之前：1000 − preempt(AR5)= −200，取 −500 不可见）。
    expect(pickObjectPart(derived, -500, 100, 100)).toBeNull();
  });

  it('重叠物件：数组末位（最上层 = 最早物件）优先', () => {
    const slider = straightSlider('s', 1, 1000);
    const circle = createCircle({ id: 'c', x: 300, y: 100, time: 1200 });
    const { derived } = setupWith(slider, circle);
    // 滑条尾圈与 circle 重叠于 (300,100)：滑条 time 更早 = 后画 = 最上层 → 滑条尾。
    expect(pickObjectPart(derived, 1200, 300, 100)).toEqual({ objectId: 's', part: { kind: 'tail' } });
  });
});

describe('partToNodeIndex（部位 → 节点下标）', () => {
  it('head→0 / repeat i→i / tail→spanCount / body·whole→null', () => {
    expect(partToNodeIndex({ kind: 'head' }, 3)).toBe(0);
    expect(partToNodeIndex({ kind: 'repeat', index: 2 }, 3)).toBe(2);
    expect(partToNodeIndex({ kind: 'tail' }, 3)).toBe(3);
    expect(partToNodeIndex({ kind: 'body' }, 3)).toBeNull();
    expect(partToNodeIndex({ kind: 'whole' }, 3)).toBeNull();
  });
});

// ---- 2026-10-07 多节点选中模型：位置重合节点集合 + 时间轴物件行部位命中 ----

describe('coincidentNodeIndices（同一位置的叠层节点集合）', () => {
  /** 头尾重合的直线滑条（spanCount=2：头(100,100) → 折返(300,100) → 尾(100,100)）。 */
  function derivedOfSlider(spanCount: number) {
    const data = createEmptyBeatmapData();
    data.timingPoints = [row(0, 500)];
    const bm = new EditorBeatmap(data);
    bm.addObject(straightSlider('s', spanCount));
    const derived = new EditorDerivedState(bm);
    return derived.objects[0];
  }

  it('头尾重合（spanCount=2）：节点 0 → [0,2]；折返 → [1]', () => {
    const d = derivedOfSlider(2);
    expect(coincidentNodeIndices(d, 0)).toEqual([0, 2]);
    expect(coincidentNodeIndices(d, 2)).toEqual([0, 2]); // 位置集合与参照节点无关
    expect(coincidentNodeIndices(d, 1)).toEqual([1]);
  });

  it('双折返各与头尾重合（spanCount=3）：0/2 同位、1/3 同位', () => {
    const d = derivedOfSlider(3);
    expect(coincidentNodeIndices(d, 0)).toEqual([0, 2]);
    expect(coincidentNodeIndices(d, 1)).toEqual([1, 3]);
  });

  it('越界下标 → 空数组', () => {
    const d = derivedOfSlider(2);
    expect(coincidentNodeIndices(d, 9)).toEqual([]);
  });
});

describe('hitTestTimelineObjectPart（时间轴物件行部位命中：节点圈优先，其次色带/整体）', () => {
  /** 直线滑条 time=1000、sliderMultiplier=2 → spanDuration=500（节点 @1000/1500/2000）。 */
  function sliderD(spanCount = 2) {
    const data = createEmptyBeatmapData();
    data.timingPoints = [row(0, 500)];
    data.difficulty.sliderMultiplier = 2;
    const bm = new EditorBeatmap(data);
    bm.addObject(straightSlider('s', spanCount, 1000));
    const derived = new EditorDerivedState(bm);
    return derived.objects[0];
  }
  const RADIUS = 20; // 圈命中半径（ms 换算后）
  const TOL = 8; // 拾取容差

  const vertical = (dyPx: number) => ({ dyPx, pxPerMs: 2, radiusPx: 14 });

  it('二维圆盘包含圆心与圆周，排除底缝、圆角和相切圆之间的上下空隙', () => {
    const { derived } = setupWith(
      createCircle({ id: 'left', x: 100, y: 100, time: 1000 }),
      createCircle({ id: 'right', x: 200, y: 100, time: 1014 }),
    );
    const [left, right] = derived.objects;
    const hit = (d: DerivedObject, time: number, dy: number) =>
      hitTestTimelineObjectPart(d, time, 7, TOL, vertical(dy));
    expect(hit(left, 1000, 0)).toEqual({ kind: 'whole' });
    expect(hit(left, 1000, -14)).toEqual({ kind: 'whole' });
    expect(hit(left, 1007, 0)).toEqual({ kind: 'whole' });
    expect(hit(left, 1004, 11)).toEqual({ kind: 'whole' });
    expect(hit(left, 1004, 12)).toBeNull();
    expect(hit(left, 1000, 15)).toBeNull();
    for (const dy of [-1, 1]) {
      expect(hit(left, 1007, dy)).toBeNull();
      expect(hit(right, 1007, dy)).toBeNull();
    }
  });

  it('滑条胶囊包含上下边界，圈外可命中身子，端点外不扩张', () => {
    const d = sliderD();
    const bodyR = 14 / CIRCLE_BODY_RATIO;
    for (const sign of [-1, 1]) {
      expect(hitTestTimelineObjectPart(d, 1250, 7, TOL, vertical(sign * bodyR))).toEqual({ kind: 'body' });
      expect(hitTestTimelineObjectPart(d, 1250, 7, TOL, vertical(sign * (bodyR + 0.01)))).toBeNull();
    }
    expect(hitTestTimelineObjectPart(d, 1006, 7, TOL, vertical(10))).toEqual({ kind: 'body' });
    expect(hitTestTimelineObjectPart(d, 994, 7, TOL, vertical(10))).toBeNull();
    expect(hitTestTimelineObjectPart(d, 2008, 7, TOL, vertical(0))).toBeNull();
    expect(hitTestTimelineObjectPart(d, 1250, 7, TOL, { ...vertical(11), bodyRadiusPx: 10 })).toBeNull();
  });

  it('节点圆盘重叠时优先命中仍在圆内的最高下标', () => {
    const d = sliderD();
    const hit = (time: number, dyPx: number) =>
      hitTestTimelineObjectPart(d, time, 700, TOL, { dyPx, pxPerMs: 0.02, radiusPx: 14 });
    expect(hit(1000, 12)).toEqual({ kind: 'head' });
    expect(hit(1000, 0)).toEqual({ kind: 'repeat', index: 1 });
    expect(hit(1500, 0)).toEqual({ kind: 'tail' });
  });

  it('转盘两端为完整圆盘，默认与自定义皮肤分别按身子半高命中', () => {
    const { derived } = setupWith(createSpinner({ id: 'p', time: 1000, endTime: 1500 }));
    const hit = (time: number, dy: number, spinnerBodyHalfHeightPx?: number) =>
      hitTestTimelineObjectPart(derived.objects[0], time, 7, TOL, { ...vertical(dy), spinnerBodyHalfHeightPx });
    for (const t of [994, 1506]) {
      expect(hit(t, 7)).toEqual({ kind: 'whole' });
      expect(hit(t, 8)).toBeNull();
    }
    expect(hit(1250, 14 * 0.62 + 1)).toEqual({ kind: 'whole' });
    expect(hit(1250, -10)).toBeNull();
    const bodyR = 14 / CIRCLE_BODY_RATIO;
    expect(hit(1250, -bodyR, bodyR)).toEqual({ kind: 'whole' });
    expect(hit(1250, 14, bodyR)).toBeNull();
  });

  it('节点圈半径内 → 对应节点（头/折返/尾）；圈与带重叠时节点优先', () => {
    const d = sliderD();
    expect(hitTestTimelineObjectPart(d, 1000, RADIUS, TOL)).toEqual({ kind: 'head' });
    expect(hitTestTimelineObjectPart(d, 1000 + RADIUS - 1, RADIUS, TOL)).toEqual({ kind: 'head' });
    expect(hitTestTimelineObjectPart(d, 1500, RADIUS, TOL)).toEqual({ kind: 'repeat', index: 1 });
    expect(hitTestTimelineObjectPart(d, 2000, RADIUS, TOL)).toEqual({ kind: 'tail' });
  });

  it('节点圈外、色带范围内 → body；范围外 → null', () => {
    const d = sliderD();
    expect(hitTestTimelineObjectPart(d, 1250, RADIUS, TOL)).toEqual({ kind: 'body' });
    expect(hitTestTimelineObjectPart(d, 1750, RADIUS, TOL)).toEqual({ kind: 'body' });
    expect(hitTestTimelineObjectPart(d, 970, RADIUS, TOL)).toBeNull(); // 头圈半径(980起)与色带(992起)之外
    expect(hitTestTimelineObjectPart(d, 2000 + TOL + RADIUS + 1, RADIUS, TOL)).toBeNull();
  });

  it('circle：半径内 whole、圈外 null；spinner：区间内 whole、区间外 null', () => {
    const data = createEmptyBeatmapData();
    data.timingPoints = [row(0, 500)];
    const bm = new EditorBeatmap(data);
    bm.addObject(createCircle({ id: 'c', x: 100, y: 100, time: 1000 }));
    bm.addObject(createSpinner({ id: 'p', time: 2000, endTime: 2500 }));
    const derived = new EditorDerivedState(bm);
    const [dc, dp] = derived.objects;
    expect(hitTestTimelineObjectPart(dc, 1000, RADIUS, TOL)).toEqual({ kind: 'whole' });
    expect(hitTestTimelineObjectPart(dc, 1000 + RADIUS + 1, RADIUS, TOL)).toBeNull();
    expect(hitTestTimelineObjectPart(dp, 2250, RADIUS, TOL)).toEqual({ kind: 'whole' });
    expect(hitTestTimelineObjectPart(dp, 1999 - RADIUS - TOL, RADIUS, TOL)).toBeNull();
  });
});
