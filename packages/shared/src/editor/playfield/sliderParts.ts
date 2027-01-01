// 滑条部位级命中几何（Playfield 直点部位编辑，2026-10-05）。
// 纯函数零 DOM，可单测；被 interaction.ts（指针命中）与 PlayfieldCanvas（聚焦部位高亮）共用。
//
// 层级判定（与视觉层级一致：端点圈压在 body 上）：
//   头圈(R) → 折返圈(R，按下标升序) → 尾圈(R) → body 折线（距离 ≤ body 半径 = R × 0.9）→ 未命中。
// 端点重合（折返/尾按 span 奇偶落在路径终/起点）时按上述优先级收敛——
// 头恒可点中，折返优先于尾；被压住的节点仍可经 Tab 循环聚焦（同一写口）。
// circle / spinner 无部位概念，命中 = whole。

import type { Vec2 } from '../objects/sliderPath';
import { positionAt } from '../objects/sliderPath';
import { stackOffset } from '../core/stacking';
import { CIRCLE_BODY_RATIO } from './circleSize';
import type { DerivedObject, EditorDerivedState } from './derivedState';
import { SLIDER_BODY_RADIUS_FACTOR } from './sliderBody';

export type HitPart =
  | { kind: 'head' }
  | { kind: 'repeat'; index: number }
  | { kind: 'tail' }
  | { kind: 'body' }
  | { kind: 'whole' };

export interface PartHit {
  objectId: string;
  part: HitPart;
}

export interface TimelineHitVertical {
  dyPx: number;
  pxPerMs: number;
  radiusPx: number;
  bodyRadiusPx?: number;
  spinnerBodyHalfHeightPx?: number;
}

/** 点到折线的最短距离（slider body 命中用；折线 <2 点 → Infinity）。 */
function distToPolyline(path: readonly Vec2[], x: number, y: number): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i + 1 < path.length; i++) {
    const ax = path[i].x;
    const ay = path[i].y;
    const bx = path[i + 1].x;
    const by = path[i + 1].y;
    const ddx = bx - ax;
    const ddy = by - ay;
    const len2 = ddx * ddx + ddy * ddy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * ddx + (y - ay) * ddy) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - (ax + t * ddx), y - (ay + t * ddy)));
  }
  return best;
}

/**
 * 节点部位坐标（osu!px，不含堆叠偏移）：下标 = 节点下标（0 头 … spanCount 尾）。
 * 节点 i = 第 i 个 span 边界：球走过 i 个 span 后位于路径 progress = (i 奇) ? 1 : 0
 * （与 derivedState 的 EndPosition 奇偶语义同源）。退化路径（<1 点）全部回落到物件原点。
 */
export function sliderNodePositions(d: DerivedObject): Vec2[] {
  const obj = d.object;
  if (obj.kind !== 'slider') return [];
  const path = d.path && d.path.path.length > 0 ? d.path : null;
  const out: Vec2[] = [];
  for (let i = 0; i <= obj.spanCount; i++) {
    if (!path) {
      out.push({ x: obj.x, y: obj.y });
    } else {
      out.push(positionAt(path, i % 2 === 1 ? 1 : 0));
    }
  }
  return out;
}

/** 位置重合容差（osu!px）：判定「同一位置」的叠层节点（2026-10-07 用户定）。 */
const COINCIDENT_EPS = 1;

/** 滑条 body 完全消失时长（ms）：与 objectRenderer.sliderBodyAlphaAt 的 HIT_FADE(240)
 *  同源——本地复制以避免 sliderParts ↔ objectRenderer 循环依赖。 */
const BODY_FADE_MS = 240;

/** 节点完全消失时长（ms）：与圆圈同一渐隐窗（objectRenderer.EDITOR_FADE_MS / derivedState.visibleAt 的 700），
 *  本地复制以避免循环依赖。2026-10-11 用户定：节点过了节奏点后，只要还没完全消失都可选，与圆圈一致。 */
const NODE_FADE_MS = 700;

/** 与 nodeIndex 同一位置（两轴坐标差均 ≤1 osu!px）的全部节点下标（升序，含自身；越界 → 空）。 */
export function coincidentNodeIndices(d: DerivedObject, nodeIndex: number): number[] {
  const positions = sliderNodePositions(d);
  const base = positions[nodeIndex];
  if (!base) return [];
  const out: number[] = [];
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    if (p && Math.abs(p.x - base.x) <= COINCIDENT_EPS && Math.abs(p.y - base.y) <= COINCIDENT_EPS) out.push(i);
  }
  return out;
}

/**
 * 时间轴物件行的部位命中（x 轴 = 时间，2026-10-07 物件轨道部位级点选）：
 * 节点圈半径 radiusMs 内 → 对应节点（高下标优先，与行内晚节点压早节点的绘制序一致）；
 * 否则 slider 在 [start−tol, end+tol] 内 → body；circle/spinner → whole；圈外 → null。
 */
export function hitTestTimelineObjectPart(
  d: DerivedObject,
  time: number,
  radiusMs: number,
  tolMs: number,
  vertical?: TimelineHitVertical,
): HitPart | null {
  const obj = d.object;
  if (vertical) {
    if (Math.abs(vertical.dyPx) > vertical.radiusPx) return null;
    const dy2 = vertical.dyPx * vertical.dyPx;
    const r2 = vertical.radiusPx * vertical.radiusPx;
    if (obj.kind === 'circle') {
      const dxPx = (time - obj.time) * vertical.pxPerMs;
      return dxPx * dxPx + dy2 <= r2 ? { kind: 'whole' } : null;
    }
    if (obj.kind === 'spinner') {
      const headDx = (time - obj.time) * vertical.pxPerMs;
      const tailDx = (time - d.endTime) * vertical.pxPerMs;
      if (headDx * headDx + dy2 <= r2 || tailDx * tailDx + dy2 <= r2) return { kind: 'whole' };
      const halfH = vertical.spinnerBodyHalfHeightPx ?? vertical.radiusPx * 0.62 + 1;
      return time >= obj.time && time <= d.endTime && Math.abs(vertical.dyPx) <= halfH ? { kind: 'whole' } : null;
    }
    for (let i = obj.spanCount; i >= 0; i--) {
      const dxPx = (time - (obj.time + i * d.spanDuration)) * vertical.pxPerMs;
      if (dxPx * dxPx + dy2 <= r2) {
        if (i === 0) return { kind: 'head' };
        if (i === obj.spanCount) return { kind: 'tail' };
        return { kind: 'repeat', index: i };
      }
    }
    const bodyR = vertical.bodyRadiusPx ?? vertical.radiusPx / CIRCLE_BODY_RATIO;
    const clamped = Math.max(obj.time, Math.min(d.endTime, time));
    const dxPx = (time - clamped) * vertical.pxPerMs;
    return dxPx * dxPx + dy2 <= bodyR * bodyR ? { kind: 'body' } : null;
  }
  if (obj.kind === 'circle') {
    return Math.abs(time - obj.time) <= radiusMs ? { kind: 'whole' } : null;
  }
  if (obj.kind === 'spinner') {
    return time >= obj.time - tolMs && time <= obj.endTime + tolMs ? { kind: 'whole' } : null;
  }
  for (let i = obj.spanCount; i >= 0; i--) {
    if (Math.abs(time - (obj.time + i * d.spanDuration)) <= radiusMs) {
      if (i === 0) return { kind: 'head' };
      if (i === obj.spanCount) return { kind: 'tail' };
      return { kind: 'repeat', index: i };
    }
  }
  if (time >= obj.time - tolMs && time <= d.endTime + tolMs) return { kind: 'body' };
  return null;
}

export function hitTestObjectPart(
  d: DerivedObject,
  circleRadius: number,
  circleScale: number,
  px: number,
  py: number,
  mode: 'gameplay' | 'editor' = 'gameplay',
  time?: number,
): HitPart | null {
  const obj = d.object;
  const off = mode === 'editor' ? 0 : stackOffset(d.stackHeight, circleScale);
  const fadeMs = mode === 'gameplay' ? BODY_FADE_MS : NODE_FADE_MS;

  if (obj.kind === 'spinner') {
    if (time !== undefined && time - d.endTime >= BODY_FADE_MS) return null;
    return Math.hypot(px - 256, py - 192) <= circleRadius * 2.2 ? { kind: 'whole' } : null;
  }
  if (obj.kind === 'circle') {
    if (time !== undefined && time - d.endTime >= fadeMs) return null;
    return Math.hypot(px - obj.x - off, py - obj.y - off) <= circleRadius ? { kind: 'whole' } : null;
  }

  // slider：端点圈按优先级 头 → 折返(升序) → 尾；已完全消失的节点跳过（time 传入时）。
  const positions = sliderNodePositions(d);
  const spanCount = obj.spanCount;
  for (let i = 0; i <= spanCount; i++) {
    if (time !== undefined && time - (obj.time + i * d.spanDuration) >= fadeMs) continue;
    const pos = positions[i];
    if (!pos) continue;
    if (Math.hypot(px - pos.x - off, py - pos.y - off) <= circleRadius) {
      if (i === 0) return { kind: 'head' };
      if (i === spanCount) return { kind: 'tail' };
      return { kind: 'repeat', index: i };
    }
  }
  // body 折线（端点圈外）；body 完全消失（endTime+240 淡出至 0）后不再命中（2026-10-07 用户定）。
  if (d.path && d.path.path.length >= 2) {
    if (time !== undefined && time - d.endTime >= BODY_FADE_MS) return null;
    if (distToPolyline(d.path.path, px - off, py - off) <= circleRadius * SLIDER_BODY_RADIUS_FACTOR) {
      return { kind: 'body' };
    }
  }
  return null;
}

/** 命中最上层可见物件的部位（数组末位 = 最后绘制 = 最上层，与 pickObject 同序）。
 *  mode = 渲染模式（缺省 gameplay）：editor 时间窗常显下全量物件参与命中。
 *  preferred（2026-10-14 用户定）：已选中物件优先——重叠时再点仍命中当前选中物件，可继续拖动／编辑；
 *  Ctrl/Cmd 加选等要显式点上层物件的场景由调用方不传。 */
export function pickObjectPart(
  derived: EditorDerivedState,
  time: number,
  px: number,
  py: number,
  mode: 'gameplay' | 'editor' = 'gameplay',
  preferred?: ReadonlySet<string>,
): PartHit | null {
  const visible = derived.visibleAt(time, mode);
  if (preferred && preferred.size > 0) {
    for (let i = visible.length - 1; i >= 0; i--) {
      if (!preferred.has(visible[i].object.id)) continue;
      const part = hitTestObjectPart(visible[i], derived.circleRadius, derived.circleScale, px, py, mode, time);
      if (part) return { objectId: visible[i].object.id, part };
    }
  }
  for (let i = visible.length - 1; i >= 0; i--) {
    const part = hitTestObjectPart(visible[i], derived.circleRadius, derived.circleScale, px, py, mode, time);
    if (part) return { objectId: visible[i].object.id, part };
  }
  return null;
}

/** 部位 → 节点下标（head→0 / repeat i→i / tail→spanCount / body·whole→null = 非节点）。 */
export function partToNodeIndex(part: HitPart, spanCount: number): number | null {
  switch (part.kind) {
    case 'head':
      return 0;
    case 'repeat':
      return part.index;
    case 'tail':
      return spanCount;
    default:
      return null;
  }
}
