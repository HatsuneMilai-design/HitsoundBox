// stable 滑条制作：一条曲线只有一个类型；红锚点用相邻重复坐标保存。
// 不将 lazer 每段独立 P/B 类型的扩展写入新建滑条。
import type { PathPoint } from '../beatmap/types';
import { type ControlPoints, DEFAULT_BEAT_LENGTH, DEFAULT_METER } from '../beatmap/controlPoints';
import { sliderVelocityAt } from '../objects/hitObject';
import { activeRedLineIndex, type GridRedLine } from '../timeline/grid';

export interface SliderAnchor {
  x: number;
  y: number;
  red?: boolean;
}

export type SliderCurveType = NonNullable<PathPoint['type']>;

function gridFloatEps(step: number, time: number, end: number, origin: number): number {
  const scale = Math.max(1, Math.abs(time), Math.abs(end), Math.abs(origin));
  return Math.min(step * 1e-3, scale * (16 * Number.EPSILON));
}

function snapEndTimeToGrid(
  actualEnd: number,
  time: number,
  reds: readonly GridRedLine[],
  startSeg: number,
  divisor: number,
  minGridStep = false,
): number {
  const segIdx = activeRedLineIndex(actualEnd, reds);
  const origin = reds[segIdx].time;
  const h = reds[segIdx].beatLength / divisor;
  const boundary = reds[segIdx + 1]?.time ?? Infinity;
  if (!(h > 0) || !Number.isFinite(h)) return actualEnd;
  const eps = gridFloatEps(h, time, actualEnd, origin);
  const k = Math.floor((actualEnd - origin) / h);
  const prev = origin + k * h;
  const next = Math.min(prev + h, boundary);
  const snapped = next - actualEnd <= 1 + eps && next - actualEnd <= actualEnd - prev + eps
    ? next : prev;
  if (!minGridStep) return snapped;

  const startTick = reds[startSeg].beatLength / divisor;
  const minDelta = Math.min(1, startTick * 0.5);
  const minAllowance = Math.min(startTick * 0.25, 1e-6);
  const minTarget = time + minDelta - minAllowance;
  if (snapped >= minTarget) return snapped;

  const targetSeg = activeRedLineIndex(minTarget, reds);
  const red = reds[targetSeg];
  const step = red.beatLength / divisor;
  if (!(step > 0) || !Number.isFinite(step)) return actualEnd;
  const targetEps = gridFloatEps(step, time, minTarget, red.time);
  const tick = Math.floor((minTarget - red.time) / step);
  let candidate = red.time + tick * step;
  if (candidate < minTarget - targetEps) candidate = red.time + (tick + 1) * step;
  return Math.min(candidate, reds[targetSeg + 1]?.time ?? Infinity);
}

export function snapSliderLength(
  distance: number,
  time: number,
  controlPoints: ControlPoints,
  sliderMultiplier: number,
  divisor: number,
  options?: { minGridStep?: boolean; spanCount?: number },
): number {
  const velocity = sliderVelocityAt(time, sliderMultiplier, controlPoints);
  if (!Number.isFinite(distance) || !Number.isFinite(time) || !Number.isFinite(divisor) || divisor < 1
    || !Number.isFinite(velocity) || !(velocity > 0)) return distance;

  const spans = options?.spanCount !== undefined && Number.isFinite(options.spanCount) && options.spanCount >= 1
    ? Math.round(options.spanCount) : 1;
  const reds: GridRedLine[] = controlPoints.rows
    .filter(row => row.uninherited && Number.isFinite(row.time) && Number.isFinite(row.beatLength) && row.beatLength > 0)
    .sort((a, b) => a.time - b.time);
  if (!reds.length) reds.push({ time: 0, beatLength: DEFAULT_BEAT_LENGTH, meter: DEFAULT_METER });

  const startSeg = activeRedLineIndex(time, reds);
  const totalEnd = time + (distance * spans) / velocity;
  if (!Number.isFinite(totalEnd)) return distance;
  const snap = (end: number) => snapEndTimeToGrid(end, time, reds, startSeg, divisor, options?.minGridStep);
  const startBoundary = reds[startSeg + 1]?.time ?? Infinity;
  const totalEps = gridFloatEps(reds[startSeg].beatLength / divisor, time, totalEnd, reds[startSeg].time);
  const crossesBoundary = spans > 1 && totalEnd >= startBoundary - totalEps;
  const singleSpan = spans > 1 && !crossesBoundary && totalEnd >= time;
  const actualEnd = singleSpan ? time + distance / velocity : totalEnd;
  let snapped = snap(crossesBoundary ? Math.max(actualEnd, startBoundary) : actualEnd);
  let effectiveSpans = singleSpan ? 1 : spans;
  if (singleSpan && time + (snapped - time) * spans >= startBoundary - totalEps) {
    snapped = snap(startBoundary);
    effectiveSpans = spans;
  }
  if (!Number.isFinite(snapped)) return distance;
  const length = ((snapped - time) * velocity) / effectiveSpans;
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
