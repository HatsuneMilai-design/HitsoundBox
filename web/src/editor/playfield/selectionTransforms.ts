// 选区变换（ppy stable 作曲菜单）：翻转 / 旋转 / 缩放 / 反选。
// 语义对齐 stable：翻转与旋转绕 playfield 中心 (256,192)，缩放按百分比同中心并缩放 pixelLength；
// 转盘不参与空间变换；反选 = 时间区间镜像 + 滑条路径反转（段类型保留）+ New Combo 重排。
// 纯函数模块：只产出 before/after 状态对与预览物件，写模型经 TransformObjectsCommand。

import type { HitObject, PathPoint } from '../beatmap/types';

export const TRANSFORM_CENTER = { x: 256, y: 192 } as const;

/** 变换前后一个物件的相关状态（其余字段 clone 时原样保留）。 */
export interface TransformObjectState {
  time: number;
  /** 转盘结束时间；非转盘缺省。 */
  endTime?: number;
  newCombo: boolean;
  x: number;
  y: number;
  curvePoints?: PathPoint[];
  pixelLength?: number | null;
}

export interface TransformEntry {
  id: string;
  before: TransformObjectState;
  after: TransformObjectState;
}

/** 反选目标：物件 + 其结束时间（derived 数据）。 */
export interface ReverseTarget {
  object: HitObject;
  endTime: number;
}

const SAME_EPS = 1e-9;

/** 反转滑条路径：尾变头；段类型随段整体倒序重新分配（新头 = 旧尾段的类型）。 */
export function reverseSliderPoints(points: readonly PathPoint[]): PathPoint[] {
  const n = points.length;
  const reversed: PathPoint[] = points.map((p) => ({ x: p.x, y: p.y })).reverse();
  // 原段边界：带 type 的下标 k，段 = [k, 下一边界−1 或 n−1]。
  for (let k = 0; k < n; k++) {
    const type = points[k].type;
    if (!type) continue;
    let end = n - 1;
    for (let m = k + 1; m < n; m++) {
      if (points[m].type) {
        end = m - 1;
        break;
      }
    }
    reversed[n - 1 - end].type = type;
  }
  return reversed;
}

export function snapshotTransformState(object: HitObject): TransformObjectState {
  const base: TransformObjectState = { time: object.time, newCombo: object.newCombo, x: object.x, y: object.y };
  if (object.kind === 'spinner') {
    base.endTime = object.endTime;
  } else if (object.kind === 'slider') {
    base.curvePoints = object.curvePoints.map((p) => ({ ...p }));
    base.pixelLength = object.pixelLength;
  }
  return base;
}

const stateOf = snapshotTransformState;

/** Restore this toolbar session's spatial baseline without reverting timing, combo or hitsound edits. */
export function buildRestoreSpatialEntries(
  objects: readonly HitObject[],
  baseline: ReadonlyMap<string, TransformObjectState>,
): TransformEntry[] {
  const entries: TransformEntry[] = [];
  for (const object of objects) {
    const initial = baseline.get(object.id);
    if (!initial || object.kind === 'spinner') continue;
    const before = stateOf(object);
    const after = { ...before, x: initial.x, y: initial.y };
    if (object.kind === 'slider') {
      if (!initial.curvePoints) continue;
      after.curvePoints = initial.curvePoints.map((point) => ({ ...point }));
      after.pixelLength = initial.pixelLength;
    }
    if (!sameState(before, after)) entries.push({ id: object.id, before, after });
  }
  return entries;
}

function mapPoint(state: TransformObjectState, fn: (x: number, y: number) => { x: number; y: number }): TransformObjectState {
  const next: TransformObjectState = { ...state, x: fn(state.x, state.y).x, y: fn(state.x, state.y).y };
  if (state.curvePoints) {
    next.curvePoints = state.curvePoints.map((p) => ({ ...p, ...fn(p.x, p.y) }));
  }
  return next;
}

function pointsEqual(a: readonly PathPoint[], b: readonly PathPoint[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((p, i) => {
    const q = b[i];
    return Math.abs(p.x - q.x) < SAME_EPS && Math.abs(p.y - q.y) < SAME_EPS && p.type === q.type;
  });
}

function sameState(before: TransformObjectState, after: TransformObjectState): boolean {
  if (Math.abs(after.x - before.x) >= SAME_EPS || Math.abs(after.y - before.y) >= SAME_EPS) return false;
  if (after.time !== before.time || after.newCombo !== before.newCombo) return false;
  if ((after.endTime ?? null) !== (before.endTime ?? null)) return false;
  if (before.curvePoints || after.curvePoints) {
    if (!before.curvePoints || !after.curvePoints) return false;
    if (!pointsEqual(before.curvePoints, after.curvePoints)) return false;
    if ((after.pixelLength ?? null) !== (before.pixelLength ?? null)) return false;
  }
  return true;
}

function buildSpatialEntries(
  objects: readonly HitObject[],
  fn: (x: number, y: number) => { x: number; y: number },
): TransformEntry[] {
  const entries: TransformEntry[] = [];
  for (const object of objects) {
    if (object.kind === 'spinner') continue;
    const before = stateOf(object);
    const after = mapPoint(before, fn);
    if (!sameState(before, after)) entries.push({ id: object.id, before, after });
  }
  return entries;
}

/** 左右（'h'）/ 上下（'v'）翻转：绕 playfield 轴镜像，越界不裁剪。 */
export function buildFlipEntries(objects: readonly HitObject[], axis: 'h' | 'v'): TransformEntry[] {
  return buildSpatialEntries(objects, (x, y) =>
    axis === 'h' ? { x: 512 - x, y } : { x, y: 384 - y },
  );
}

/** 顺时针 / 逆时针 90°（整数精确公式）。 */
export function buildRotate90Entries(objects: readonly HitObject[], dir: 'cw' | 'ccw'): TransformEntry[] {
  return buildSpatialEntries(objects, (x, y) =>
    dir === 'cw' ? { x: 448 - y, y: x - 64 } : { x: 64 + y, y: 448 - x },
  );
}

/** 任意角度旋转（度，正 = 顺时针，对话框语义）。 */
export function buildRotateEntries(objects: readonly HitObject[], degreesClockwise: number): TransformEntry[] {
  if (!Number.isFinite(degreesClockwise)) return [];
  const theta = (degreesClockwise * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  return buildSpatialEntries(objects, (x, y) => {
    const dx = x - TRANSFORM_CENTER.x;
    const dy = y - TRANSFORM_CENTER.y;
    return {
      x: TRANSFORM_CENTER.x + dx * cos - dy * sin,
      y: TRANSFORM_CENTER.y + dx * sin + dy * cos,
    };
  });
}

/** 百分比缩放（%）：位置与 pixelLength 同比例，spanCount 不动。 */
export function buildScaleEntries(objects: readonly HitObject[], percent: number): TransformEntry[] {
  if (!Number.isFinite(percent) || percent < 1) return [];
  const f = percent / 100;
  const entries: TransformEntry[] = [];
  for (const object of objects) {
    if (object.kind === 'spinner') continue;
    const before = stateOf(object);
    const after = mapPoint(before, (x, y) => ({
      x: TRANSFORM_CENTER.x + (x - TRANSFORM_CENTER.x) * f,
      y: TRANSFORM_CENTER.y + (y - TRANSFORM_CENTER.y) * f,
    }));
    if (before.pixelLength != null && after.pixelLength != null) {
      after.pixelLength = before.pixelLength * f;
    }
    if (!sameState(before, after)) entries.push({ id: object.id, before, after });
  }
  return entries;
}

/**
 * 反选：时间区间 [minStart, maxEnd] 镜像（newTime = minStart + (maxEnd − endTime)），
 * 滑条路径反转（spanCount / pixelLength / 节点音效不动，头落在新时间），
 * New Combo 重排到反选后时间最早的物件（stable 行为；平手取原 endTime 大 → 原 time 大 → id）。
 */
export function buildReverseEntries(targets: readonly ReverseTarget[]): TransformEntry[] {
  if (targets.length === 0) return [];
  const minStart = Math.min(...targets.map((t) => t.object.time));
  const maxEnd = Math.max(...targets.map((t) => t.endTime));
  const items = targets.map((t) => {
    const before = stateOf(t.object);
    // stable 物件时间为整数毫秒；slider endTime 的浮点运算结果取整。
    return { before, afterTime: Math.round(minStart + (maxEnd - t.endTime)), endTime: t.endTime, object: t.object };
  });
  // 反选后时间最早者拿 New Combo（平手：原 endTime 大 → 原 time 大 → id 大）。
  let first = items[0];
  for (const item of items) {
    if (
      item.afterTime < first.afterTime ||
      (item.afterTime === first.afterTime &&
        (item.endTime > first.endTime ||
          (item.endTime === first.endTime &&
            (item.before.time > first.before.time ||
              (item.before.time === first.before.time && item.object.id > first.object.id)))))
    ) {
      first = item;
    }
  }
  const entries: TransformEntry[] = [];
  for (const item of items) {
    const after: TransformObjectState = {
      ...item.before,
      time: item.afterTime,
      newCombo: item === first,
    };
    if (item.object.kind === 'spinner') {
      after.endTime = item.afterTime + (item.endTime - item.before.time);
    }
    if (item.before.curvePoints) {
      after.curvePoints = reverseSliderPoints(item.before.curvePoints);
      after.x = after.curvePoints[0].x;
      after.y = after.curvePoints[0].y;
    }
    if (!sameState(item.before, after)) {
      entries.push({ id: item.object.id, before: item.before, after });
    }
  }
  return entries;
}

/** 用状态生成完整预览物件（structuredClone 后写相关字段，原物件不动）。 */
export function cloneWithTransformState<T extends HitObject>(object: T, state: TransformObjectState): T {
  const clone = structuredClone(object);
  clone.time = state.time;
  clone.newCombo = state.newCombo;
  clone.x = state.x;
  clone.y = state.y;
  if (clone.kind === 'spinner' && state.endTime !== undefined) {
    clone.endTime = state.endTime;
  } else if (clone.kind === 'slider') {
    if (state.curvePoints) clone.curvePoints = state.curvePoints.map((p) => ({ ...p }));
    if (state.pixelLength !== undefined) clone.pixelLength = state.pixelLength;
  }
  return clone;
}
