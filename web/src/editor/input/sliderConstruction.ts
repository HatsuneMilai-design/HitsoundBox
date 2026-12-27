// stable 滑条制作：一条曲线只有一个类型；红锚点用相邻重复坐标保存。
// 不将 lazer 每段独立 P/B 类型的扩展写入新建滑条。
import type { PathPoint } from '../beatmap/types';
import type { ControlPoints } from '../beatmap/controlPoints';
import { BASE_SCORING_DISTANCE } from '../objects/hitObject';

export interface SliderAnchor {
  x: number;
  y: number;
  red?: boolean;
}

export type SliderCurveType = NonNullable<PathPoint['type']>;

/**
 * 新建与编辑锚点共用的拍长吸附。路径长换算成时长后向下取拍网格，
 * 允许 1ms 浮点余量；不足一格则保留真实长度，避免零长度滑条。
 * referenceTime 固定为滑条起点，不跨入后续红线的拍长。
 */
export function snapSliderLength(
  distance: number,
  time: number,
  controlPoints: ControlPoints,
  sliderMultiplier: number,
  divisor: number,
  options?: { minGridStep?: boolean },
): number {
  if (!Number.isFinite(distance)) return distance;
  const beatSnap = (BASE_SCORING_DISTANCE * controlPoints.svAt(time) * sliderMultiplier) / divisor;
  const point = controlPoints.timingPointAt(time);
  const tick = point.beatLength / divisor;
  if (!(beatSnap > 0) || !(tick > 0)) return distance;
  const actualEnd = time + (distance / beatSnap) * tick;
  let snapped = options?.minGridStep && actualEnd < 0
    ? point.time + Math.round((actualEnd - point.time) / tick) * tick
    : controlPoints.snapTime(actualEnd, divisor, time);
  if (!Number.isFinite(snapped)) return distance;
  const eps = Math.min(tick * 0.25, Math.max(1e-6, Math.abs(time) * 1e-12));
  if (snapped > actualEnd + 1 + (options?.minGridStep ? eps : 0)) snapped -= tick;
  if (options?.minGridStep) {
    const minDelta = Math.min(1, tick * 0.5);
    if (snapped < time + minDelta - eps) {
      snapped += Math.ceil((time + minDelta - eps - snapped) / tick) * tick;
    }
  }
  const length = ((snapped - time) / tick) * beatSnap;
  return length > 0 && Number.isFinite(length) ? length : distance;
}

export function sameAnchorPosition(a: Pick<SliderAnchor, 'x' | 'y'>, b: Pick<SliderAnchor, 'x' | 'y'>): boolean {
  return a.x === b.x && a.y === b.y;
}

/** 可见锚点到原始控制点的索引映射，供移动时保留导入曲线的每段类型。 */
export function sliderAnchorPointIndices(points: readonly PathPoint[]): number[][] {
  const indices: number[][] = [];
  let runStart = 0;
  for (let index = 0; index < points.length; index++) {
    const point = points[index];
    if (point.type) runStart = index;
    const previous = points[index - 1];
    // legacy C 中间的重复坐标仍是曲线控制点，不是红锚点；首点重复例外。
    const catmullControl = points[runStart]?.type === 'C' && index - runStart > 1;
    if (previous && !point.type && sameAnchorPosition(previous, point) && index < points.length - 1 && !catmullControl) {
      indices[indices.length - 1].push(index);
      continue;
    }
    indices.push([index]);
  }
  return indices;
}

/** 编辑用的可见锚点：内部重复坐标折叠为一个红点，端点不显示红点。 */
export function decodeSliderAnchors(points: readonly PathPoint[]): SliderAnchor[] {
  const groups = sliderAnchorPointIndices(points);
  return groups.map((indices, index) => {
    const point = points[indices[0]];
    const red = index > 0 && index < groups.length - 1 && (indices.length > 1 || point.type !== undefined);
    return { x: point.x, y: point.y, ...(red ? { red: true } : {}) };
  });
}

/** stable 格式：首点唯一类型、每个内部红锚点重复一次。忽略端点上的红标。 */
export function encodeSliderAnchors(anchors: readonly SliderAnchor[], pathType: SliderCurveType): PathPoint[] {
  const points: PathPoint[] = [];
  anchors.forEach((anchor, index) => {
    const point: PathPoint = { x: anchor.x, y: anchor.y, ...(index === 0 ? { type: pathType } : {}) };
    points.push(point);
    if (anchor.red && index > 0 && index < anchors.length - 1) points.push({ x: anchor.x, y: anchor.y });
  });
  return points;
}

/** 仅用于新建；已有 B 曲线删成三点时仍必须保留 B。 */
export function classifyNewSliderPath(anchors: readonly SliderAnchor[]): SliderCurveType {
  if (anchors.some((anchor, index) => anchor.red && index > 0 && index < anchors.length - 1)) return 'B';
  if (anchors.length <= 2) return 'L';
  if (anchors.length === 3) {
    const [a, b, c] = anchors;
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    return Math.abs(cross) <= 1e-7 ? 'L' : 'P';
  }
  return 'B';
}

/** 已确认 2+ 个锚点后，右键收尾时游标与末点在此容差内不额外追加尾点（防手抖多出尾巴）。 */
export const SLIDER_TAIL_EPS = 4;

/** 动态游标只在离开最后已确认点时加尾点；预览与提交共用同一个构造。 */
export function buildSliderCurvePoints(anchors: readonly SliderAnchor[], cursor?: { x: number; y: number } | null): PathPoint[] {
  const withTail = anchors.map((anchor) => ({ ...anchor }));
  if (cursor) {
    const last = withTail[withTail.length - 1];
    const shouldAppend = !last
      ? true
      : withTail.length === 1
        ? !sameAnchorPosition(last, cursor)
        : Math.hypot(cursor.x - last.x, cursor.y - last.y) > SLIDER_TAIL_EPS;
    if (shouldAppend) withTail.push({ x: cursor.x, y: cursor.y });
  }
  return encodeSliderAnchors(withTail, classifyNewSliderPath(withTail));
}
