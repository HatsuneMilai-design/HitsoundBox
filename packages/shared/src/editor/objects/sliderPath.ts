// SliderPath + PathApproximator 移植（纯函数）。
// 语义逐行对照：
// - ppy/osu-framework osu.Framework/Utils/PathApproximator.cs（L/P/B/C 细分、Boehm 节点插入、
//   De Casteljau 自适应二分 tol=0.25、Catmull 50 等分端点镜像）
// - ppy/osu-framework osu.Framework/Utils/CircularArcProperties.cs（三点外接圆）
// - ppy/osu osu.Game/Rulesets/Objects/SliderPath.cs（段划分、ExpectedDistance 截短/延长、PositionAt）
// - ppy/osu osu.Game/Rulesets/Objects/Legacy/ConvertHitObjectParser.cs（红锚点隐式段、
//   legacy P 共线→Linear、legacy Catmull 不拆段）
//
// 与 ppy 的已知差异：内部运算用 float64（ppy 部分路径用 float32），亚像素级噪声，不影响判定语义。

import type { PathPoint } from '../beatmap/types';

export interface Vec2 {
  x: number;
  y: number;
}

export type SliderPathType = 'L' | 'B' | 'P' | 'C';

/** ppy LegacyBeatmapEncoder.FIRST_LAZER_VERSION。 */
export const LAZER_FORMAT_VERSION = 128;

/** ppy Precision.FLOAT_EPSILON。 */
export const FLOAT_EPSILON = 1e-3;

/** ppy Precision.AlmostEquals(double)：|a-b| <= eps。 */
export function almostEquals(a: number, b: number, eps: number = FLOAT_EPSILON): boolean {
  return Math.abs(a - b) <= eps;
}

// ---------------------------------------------------------------------------
// PathApproximator 移植
// ---------------------------------------------------------------------------

/** ppy PathApproximator.BEZIER_TOLERANCE。 */
const BEZIER_TOLERANCE = 0.25;

/** ppy PathApproximator.catmull_detail：每对控制点的等分数。 */
const CATMULL_DETAIL = 50;

const CIRCULAR_ARC_TOLERANCE = 0.1;
const MAX_BEZIER_CONTROL_POINTS = 512;
const MAX_BEZIER_SUBDIVISIONS = 2048;
const MAX_BEZIER_OUTPUT_POINTS = 8192;

function vec(x: number, y: number): Vec2 {
  return { x, y };
}

function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

function sub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

function scale(a: Vec2, s: number): Vec2 {
  return { x: a.x * s, y: a.y * s };
}

function length(a: Vec2): number {
  return Math.hypot(a.x, a.y);
}

function lengthSq(a: Vec2): number {
  return a.x * a.x + a.y * a.y;
}

function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function samePosition(a: Vec2, b: Vec2): boolean {
  // ppy 用 Vector2 ==（精确相等），不用 AlmostEquals。
  return a.x === b.x && a.y === b.y;
}

/** LinearToPiecewiseLinear：恒等拷贝。 */
export function linearToPiecewiseLinear(points: readonly Vec2[]): Vec2[] {
  return points.map((p) => vec(p.x, p.y));
}

/** Catmull-Rom 细分：每对相邻点 50 等分、每等分采 t 与 t+1 两点；端点镜像延拓。 */
export function catmullToPiecewiseLinear(controlPoints: readonly Vec2[]): Vec2[] {
  const result: Vec2[] = [];

  for (let i = 0; i < controlPoints.length - 1; i++) {
    const v1 = i > 0 ? controlPoints[i - 1] : controlPoints[i];
    const v2 = controlPoints[i];
    const v3 = i < controlPoints.length - 1 ? controlPoints[i + 1] : add(v2, sub(v2, v1));
    const v4 = i < controlPoints.length - 2 ? controlPoints[i + 2] : add(v3, sub(v3, v2));

    for (let c = 0; c < CATMULL_DETAIL; c++) {
      result.push(catmullFindPoint(v1, v2, v3, v4, c / CATMULL_DETAIL));
      result.push(catmullFindPoint(v1, v2, v3, v4, (c + 1) / CATMULL_DETAIL));
    }
  }

  return result;
}

function catmullFindPoint(vec1: Vec2, vec2: Vec2, vec3: Vec2, vec4: Vec2, t: number): Vec2 {
  const t2 = t * t;
  const t3 = t * t2;

  return {
    x:
      0.5 *
      (2 * vec2.x +
        (-vec1.x + vec3.x) * t +
        (2 * vec1.x - 5 * vec2.x + 4 * vec3.x - vec4.x) * t2 +
        (-vec1.x + 3 * vec2.x - 3 * vec3.x + vec4.x) * t3),
    y:
      0.5 *
      (2 * vec2.y +
        (-vec1.y + vec3.y) * t +
        (2 * vec1.y - 5 * vec2.y + 4 * vec3.y - vec4.y) * t2 +
        (-vec1.y + 3 * vec2.y - 3 * vec3.y + vec4.y) * t3),
  };
}

/** BezierToPiecewiseLinear = BSplineToPiecewiseLinear(cps, max(1, n-1))。 */
export function bezierToPiecewiseLinear(controlPoints: readonly Vec2[]): Vec2[] {
  return bSplineToPiecewiseLinear(controlPoints, Math.max(1, controlPoints.length - 1));
}

/**
 * clamped uniform B-spline → 分段 Bezier（Boehm 节点插入）→ 自适应 De Casteljau 细分。
 * degree 会被 clamp 到 min(degree, n-1)。
 */
export function bSplineToPiecewiseLinear(controlPoints: readonly Vec2[], degree: number): Vec2[] {
  if (degree < 1) throw new RangeError('degree 必须 >= 1（ppy ArgumentOutOfRangeException）');

  const finitePoints = controlPoints.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const boundedPoints =
    finitePoints.length > MAX_BEZIER_CONTROL_POINTS
      ? finitePoints.slice(0, MAX_BEZIER_CONTROL_POINTS)
      : finitePoints;

  if (boundedPoints.length < 2) {
    return boundedPoints.length === 0 ? [] : [vec(boundedPoints[0].x, boundedPoints[0].y)];
  }

  degree = Math.min(degree, boundedPoints.length - 1);

  const output: Vec2[] = [];
  const pointCount = boundedPoints.length - 1;

  const toFlatten = bSplineToBezierInternal(boundedPoints, degree);

  // 栈模拟递归：DFS 自适应细分直到平坦度达标，并强制限制总细分次数与顶点数以防极大坐标导致 DoS。
  let subdivisions = 0;
  while (toFlatten.length > 0) {
    const parent = toFlatten.pop()!;

    if (
      subdivisions >= MAX_BEZIER_SUBDIVISIONS ||
      output.length >= MAX_BEZIER_OUTPUT_POINTS ||
      bezierIsFlatEnough(parent)
    ) {
      if (output.length < MAX_BEZIER_OUTPUT_POINTS) {
        bezierApproximate(parent, output);
      }
      continue;
    }

    subdivisions++;
    const [leftChild, rightChild] = bezierSubdivide(parent);
    toFlatten.push(rightChild);
    toFlatten.push(leftChild);
  }

  output.push(vec(boundedPoints[pointCount].x, boundedPoints[pointCount].y));
  return output;
}

/** Boehm 算法：B-spline 在节点处细分为一串 Bezier 控制点组（按路径顺序）。 */
function bSplineToBezierInternal(controlPoints: readonly Vec2[], degree: number): Vec2[][] {
  const result: Vec2[][] = [];

  degree = Math.min(degree, controlPoints.length - 1);

  const pointCount = controlPoints.length - 1;
  const points = controlPoints.map((p) => vec(p.x, p.y));

  if (degree === pointCount) {
    // 无需细分，退化为单条 Bezier。
    result.push(points);
  } else {
    for (let i = 0; i < pointCount - degree; i++) {
      const subBezier: Vec2[] = new Array<Vec2>(degree + 1);
      subBezier[0] = points[i];

      // 通过 Boehm 算法破坏性地插入 degree-1 次节点。
      for (let j = 0; j < degree - 1; j++) {
        subBezier[j + 1] = points[i + 1];

        for (let k = 1; k < degree - j; k++) {
          const l = Math.min(k, pointCount - degree - i);
          points[i + k] = scale(add(scale(points[i + k], l), points[i + k + 1]), 1 / (l + 1));
        }
      }

      subBezier[degree] = points[i + 1];
      result.push(subBezier);
    }

    // 尾部剩余 degree+1 个点构成最后一段 Bezier（points 已被 Boehm 破坏性更新）。
    result.push(points.slice(pointCount - degree));
  }

  // ppy 用栈的反向构造使 piece0 在栈顶；数组作栈（pop 取尾）等价实现为逆序存放。
  return result.reverse();
}

/** 二阶差分平坦度检查：任一 |p_{i-1} − 2p_i + p_{i+1}|² > (2·tol)² 则继续二分。 */
function bezierIsFlatEnough(controlPoints: Vec2[]): boolean {
  for (let i = 1; i < controlPoints.length - 1; i++) {
    const d = {
      x: controlPoints[i - 1].x - 2 * controlPoints[i].x + controlPoints[i + 1].x,
      y: controlPoints[i - 1].y - 2 * controlPoints[i].y + controlPoints[i + 1].y,
    };
    if (lengthSq(d) > BEZIER_TOLERANCE * BEZIER_TOLERANCE * 4) return false;
  }
  return true;
}

/** De Casteljau t=0.5 二分：返回 [左半控制点, 右半控制点]。 */
function bezierSubdivide(controlPoints: Vec2[]): [Vec2[], Vec2[]] {
  const count = controlPoints.length;
  const midpoints = controlPoints.map((p) => vec(p.x, p.y));
  const l: Vec2[] = new Array<Vec2>(count);
  const r: Vec2[] = new Array<Vec2>(count);

  for (let i = 0; i < count; i++) {
    l[i] = midpoints[0];
    r[count - i - 1] = midpoints[count - i - 1];

    for (let j = 0; j < count - i - 1; j++) midpoints[j] = scale(add(midpoints[j], midpoints[j + 1]), 0.5);
  }

  return [l, r];
}

/** De Casteljau 扩展：用与控制点等量的分段线性点近似一条已足够平坦的 Bezier。 */
function bezierApproximate(controlPoints: Vec2[], output: Vec2[]): void {
  const count = controlPoints.length;
  const [l, r] = bezierSubdivide(controlPoints);

  // 合并左右两半为 2n-1 个点的完整细分折线（ppy 在原地缓冲区上做同样的事）。
  const merged: Vec2[] = new Array<Vec2>(2 * count - 1);
  for (let i = 0; i < count; i++) merged[i] = l[i];
  for (let i = 0; i < count - 1; i++) merged[count + i] = r[i + 1];

  output.push(vec(controlPoints[0].x, controlPoints[0].y));

  for (let i = 1; i < count - 1; i++) {
    const index = 2 * i;
    output.push({
      x: 0.25 * (merged[index - 1].x + 2 * merged[index].x + merged[index + 1].x),
      y: 0.25 * (merged[index - 1].y + 2 * merged[index].y + merged[index + 1].y),
    });
  }
}

export interface CircularArcProps {
  isValid: boolean;
  thetaStart: number;
  thetaRange: number;
  direction: number;
  radius: number;
  centre: Vec2;
}

/** CircularArcProperties：三点外接圆；叉积≈0（退化三角形）时 isValid=false。 */
export function circularArcProperties(controlPoints: readonly Vec2[]): CircularArcProps {
  const a = controlPoints[0];
  const b = controlPoints[1];
  const c = controlPoints[2];

  const invalid: CircularArcProps = {
    isValid: false,
    thetaStart: 0,
    thetaRange: 0,
    direction: 0,
    radius: 0,
    centre: { x: 0, y: 0 },
  };

  // 叉积≈0 → 退化（ppy Precision.AlmostEquals(0, cross)，FLOAT_EPSILON=1e-3）
  if (almostEquals(0, (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y))) return invalid;

  // 见 https://en.wikipedia.org/wiki/Circumscribed_circle#Cartesian_coordinates_2
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  const aSq = lengthSq(a);
  const bSq = lengthSq(b);
  const cSq = lengthSq(c);

  const centre = {
    x: (aSq * (b.y - c.y) + bSq * (c.y - a.y) + cSq * (a.y - b.y)) / d,
    y: (aSq * (c.x - b.x) + bSq * (a.x - c.x) + cSq * (b.x - a.x)) / d,
  };

  const dA = sub(a, centre);
  const dC = sub(c, centre);

  const radius = length(dA);

  const thetaStart = Math.atan2(dA.y, dA.x);
  let thetaEnd = Math.atan2(dC.y, dC.x);

  while (thetaEnd < thetaStart) thetaEnd += 2 * Math.PI;

  let direction = 1;
  let thetaRange = thetaEnd - thetaStart;

  // 根据 B 在 AC 的哪一侧决定绘制方向。
  const orthoAtoC = { x: c.y - a.y, y: -(c.x - a.x) };

  if (orthoAtoC.x * (b.x - a.x) + orthoAtoC.y * (b.y - a.y) < 0) {
    direction = -direction;
    thetaRange = 2 * Math.PI - thetaRange;
  }

  return { isValid: true, thetaStart, thetaRange, direction, radius, centre };
}

/** 圆弧细分点数公式（ppy SliderPath.calculateSubPath 与 CircularArcToPiecewiseLinear 共用）。 */
function circularArcPointCount(pr: CircularArcProps): number {
  return 2 * pr.radius <= CIRCULAR_ARC_TOLERANCE
    ? 2
    : Math.max(2, Math.ceil(pr.thetaRange / (2.0 * Math.acos(1 - CIRCULAR_ARC_TOLERANCE / pr.radius))));
}

/** CircularArcToPiecewiseLinear：外接圆无效时退化为 Bezier。 */
export function circularArcToPiecewiseLinear(controlPoints: readonly Vec2[]): Vec2[] {
  const pr = circularArcProperties(controlPoints);
  if (!pr.isValid) return bezierToPiecewiseLinear(controlPoints);

  const amountPoints = circularArcPointCount(pr);

  const output: Vec2[] = [];

  for (let i = 0; i < amountPoints; ++i) {
    const fract = i / (amountPoints - 1);
    const theta = pr.thetaStart + pr.direction * fract * pr.thetaRange;
    output.push({
      x: pr.centre.x + Math.cos(theta) * pr.radius,
      y: pr.centre.y + Math.sin(theta) * pr.radius,
    });
  }

  return output;
}

// ---------------------------------------------------------------------------
// 段划分（ConvertHitObjectParser.convertPoints + SliderPath.calculatePath）
// ---------------------------------------------------------------------------

export interface PathSegment {
  type: SliderPathType;
  /** 段控制点（含与下一段共享的边界点）。 */
  points: Vec2[];
}

function isColinear(p0: Vec2, p1: Vec2, p2: Vec2): boolean {
  return almostEquals(0, (p1.y - p0.y) * (p2.x - p0.x) - (p1.x - p0.x) * (p2.y - p0.y));
}

/**
 * 把编辑器控制点序列划分为类型段。
 *
 * 规则（与 ppy 一致）：
 * - type 非空的点开始新段（该点同时是上一段的末点与下一段的首点）。
 * - 相邻同坐标点 = 红锚点隐式新段：重复点折叠为一个带 type 的共享点；末点除外。
 * - BeatmapVersion < 128 的 Catmull 段不拆（首点重复除外）。
 * - BeatmapVersion < 128 时 P 段在解析层转换：总点数 != 3 → B；三点共线 → L。
 * - 首点无 type 的段按 Linear（ppy ControlPoints[start].Type ?? LINEAR）。
 */
export function segmentControlPoints(
  points: readonly PathPoint[],
  formatVersion: number = LAZER_FORMAT_VERSION,
): PathSegment[] {
  if (points.length === 0) return [];

  // 第一步：折叠相邻重复点（红锚点），折叠后保留的点获得当前 run 的 type（模拟 convertPoints 的合并列表）。
  // run = convertPoints 处理的同字母点串；在扁平模型中以「最近一个显式 type 点」为 run 起点。
  const normalized: PathPoint[] = [];
  let runStart = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.type !== undefined) runStart = i;

    if (i > 0 && normalized.length > 0 && p.type === undefined) {
      const prevRaw = points[i - 1];
      if (samePosition(p, prevRaw) && i < points.length - 1) {
        const runType = points[runStart].type ?? 'L';
        // legacy Catmull：run 内 endIndex（= i - runStart）> 1 的重复点不拆段（首点重复仍拆）。
        const isLegacyCatmullSkip = runType === 'C' && formatVersion < LAZER_FORMAT_VERSION && i - runStart > 1;
        if (!isLegacyCatmullSkip) {
          // 折叠：跳过后一个重复点，并给前一个点强制标 run type（结束当前段）。
          normalized[normalized.length - 1].type = runType;
          continue;
        }
      }
    }
    normalized.push({ x: p.x, y: p.y, type: p.type });
  }

  // 第二步：按显式/隐式 type 切成段（段含与下一段共享的边界点），点列表剥离 type 为纯 Vec2。
  const segments: PathSegment[] = [];
  let start = 0;
  for (let i = 1; i < normalized.length; i++) {
    if (normalized[i].type !== undefined) {
      segments.push({ type: normalized[start].type ?? 'L', points: normalized.slice(start, i + 1).map((p) => ({ x: p.x, y: p.y })) });
      start = i;
    }
  }
  segments.push({ type: normalized[start].type ?? 'L', points: normalized.slice(start).map((p) => ({ x: p.x, y: p.y })) });

  if (formatVersion < LAZER_FORMAT_VERSION) {
    for (const seg of segments) {
      if (seg.type !== 'P') continue;
      if (seg.points.length !== 3) seg.type = 'B';
      else if (isColinear(seg.points[0], seg.points[1], seg.points[2])) seg.type = 'L';
    }
  }

  return segments;
}

// ---------------------------------------------------------------------------
// SliderPath 全长计算（含 ExpectedDistance 与 6px Catmull 去抖）
// ---------------------------------------------------------------------------

export interface ComputedSliderPath {
  /** 截短/延长后的折线顶点（绝对 osu!px）。 */
  path: Vec2[];
  /** 每个顶点的累积长度（长度通常与 path 相同；末两点重合不延长时会多一项，与 ppy 一致）。 */
  cumulativeLength: number[];
  segmentEndDistances: number[];
  /** 截短/延长后的总长（= cumulativeLength 末项）。 */
  distance: number;
  /** 截短/延长前的真实长度（含 Catmull 去抖补偿）。 */
  calculatedDistance: number;
}

export interface SliderPathOptions {
  /** 用户设定长度；非空时截短/延长路径到该长度。 */
  expectedDistance?: number | null;
  /** .osu 格式版本，影响 legacy Catmull/P 段规则。默认 128（lazer 语义）。 */
  formatVersion?: number;
  /** Catmull 6px 去抖优化（ppy Slider 上 OptimiseCatmull=true）。默认 true。 */
  optimiseCatmull?: boolean;
}

function calculateSubPath(subControlPoints: Vec2[], type: SliderPathType, optimiseCatmull: boolean, optimised: { length: number }): Vec2[] {
  switch (type) {
    case 'L':
      return linearToPiecewiseLinear(subControlPoints);

    case 'P': {
      if (subControlPoints.length !== 3) break;

      const props = circularArcProperties(subControlPoints);

      // PathApproximator 内部本就会对无效圆弧回退 B-spline；这里提前判断以套用 subPoints>=1000 规则。
      if (!props.isValid) break;

      const subPoints = circularArcPointCount(props);

      // 1000 个细分点需要约 12 万的弧长才会触发。
      if (subPoints >= 1000) break;

      const subPath = circularArcToPiecewiseLinear(subControlPoints);
      if (subPath.length === 0) break;

      return subPath;
    }

    case 'C': {
      const subPath = catmullToPiecewiseLinear(subControlPoints);

      if (!optimiseCatmull) return subPath;

      // osu!stable 绘制时只保留相距 6px 以上的分段；对 Catmull 会在堆叠结点处形成 bulb，
      // 因此这里应用最基础的优化，并把被优化的长度计入 optimisedLength，
      // 使 ExpectedDistance 延长不受优化影响。
      const optimisedPath: Vec2[] = [];

      let lastStart: Vec2 | null = null;
      let lengthRemovedSinceStart = 0;

      for (let i = 0; i < subPath.length; i++) {
        if (lastStart === null) {
          optimisedPath.push(subPath[i]);
          lastStart = subPath[i];
          continue;
        }

        const distFromStart = distance(lastStart, subPath[i]);
        lengthRemovedSinceStart += distance(subPath[i - 1], subPath[i]);

        // 见 PathApproximator.catmull_detail。
        const catmullSegmentLength = CATMULL_DETAIL * 2;

        // 距起点 6px、每个结点处的末顶点、或路径末尾。
        if (distFromStart > 6 || (i + 1) % catmullSegmentLength === 0 || i === subPath.length - 1) {
          optimisedPath.push(subPath[i]);
          optimised.length += lengthRemovedSinceStart - distFromStart;

          lastStart = null;
          lengthRemovedSinceStart = 0;
        }
      }

      return optimisedPath;
    }
  }

  // ppy fallthrough：BSplineToPiecewiseLinear(cps, type.Degree ?? cps.Length)。
  // 我们的段类型无 degree（不写 v128 扩展），bezier 等价于 degree=n-1 的 B-spline。
  return bSplineToPiecewiseLinear(subControlPoints, subControlPoints.length);
}

/** 计算滑条路径：段划分 → 逐段细分 → 拼接去重 → 累积长度 → ExpectedDistance 截短/延长。 */
export function computeSliderPath(points: readonly PathPoint[], options: SliderPathOptions = {}): ComputedSliderPath {
  const expectedDistance = options.expectedDistance ?? null;
  const formatVersion = options.formatVersion ?? LAZER_FORMAT_VERSION;
  const optimiseCatmull = options.optimiseCatmull ?? true;

  const calculatedPath: Vec2[] = [];
  const segmentEndIndices: number[] = [];
  const optimised = { length: 0 };

  if (points.length > 0) {
    const segments = segmentControlPoints(points, formatVersion);

    for (const segment of segments) {
      const segPoints = segment.points;

      if (segPoints.length === 1) {
        calculatedPath.push(vec(segPoints[0].x, segPoints[0].y));
      } else {
        const subPath = calculateSubPath(segPoints, segment.type, optimiseCatmull, optimised);

        // 若与上一段末点相同则跳过首点（ppy skipFirst）。
        const skipFirst =
          calculatedPath.length > 0 && subPath.length > 0 && samePosition(calculatedPath[calculatedPath.length - 1], subPath[0]);

        for (let j = skipFirst ? 1 : 0; j < subPath.length; j++) calculatedPath.push(subPath[j]);
        segmentEndIndices.push(calculatedPath.length - 1);
      }
    }
  }

  // calculateLength：累积长度 + ExpectedDistance 调整。
  let calculatedLength = optimised.length;
  const cumulativeLength: number[] = [0];

  for (let i = 0; i < calculatedPath.length - 1; i++) {
    calculatedLength += distance(calculatedPath[i], calculatedPath[i + 1]);
    cumulativeLength.push(calculatedLength);
  }

  const segmentEndDistances = segmentEndIndices.map((idx) => cumulativeLength[idx] ?? 0);

  if (expectedDistance !== null && calculatedLength !== expectedDistance) {
    // osu!stable：末两路径点重合时不延长。
    if (
      calculatedPath.length >= 2 &&
      samePosition(calculatedPath[calculatedPath.length - 1], calculatedPath[calculatedPath.length - 2]) &&
      expectedDistance > calculatedLength
    ) {
      cumulativeLength.push(calculatedLength);
    } else {
      // 末项总是不正确，先移除。
      cumulativeLength.pop();

      let pathEndIndex = calculatedPath.length - 1;

      if (calculatedLength > expectedDistance) {
        // 截短：把多余的末段及其累积长度一并裁掉。
        while (cumulativeLength.length > 0 && cumulativeLength[cumulativeLength.length - 1] >= expectedDistance) {
          cumulativeLength.pop();
          calculatedPath.splice(pathEndIndex--, 1);
        }
      }

      if (pathEndIndex <= 0) {
        // expectedDistance 为零或负。
        cumulativeLength.push(0);
      } else {
        // 截短/延长方向的末段方向。
        const seg = sub(calculatedPath[pathEndIndex], calculatedPath[pathEndIndex - 1]);
        const segLen = length(seg);
        const dir = scale(seg, 1 / segLen);

        calculatedPath[pathEndIndex] = add(
          calculatedPath[pathEndIndex - 1],
          scale(dir, expectedDistance - cumulativeLength[cumulativeLength.length - 1]),
        );
        cumulativeLength.push(expectedDistance);
      }
    }
  }

  return {
    path: calculatedPath,
    cumulativeLength,
    segmentEndDistances,
    distance: cumulativeLength.length === 0 ? 0 : cumulativeLength[cumulativeLength.length - 1],
    calculatedDistance: calculatedLength,
  };
}

// ---------------------------------------------------------------------------
// PositionAt（累积长度二分插值）
// ---------------------------------------------------------------------------

/** C# List.BinarySearch 语义：命中返回下标，未命中返回 ~插入点。 */
function binarySearch(values: readonly number[], d: number): number {
  let lo = 0;
  let hi = values.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < d) lo = mid + 1;
    else if (values[mid] > d) hi = mid - 1;
    else return mid;
  }
  return ~lo;
}

function interpolateVertices(computed: ComputedSliderPath, i: number, d: number): Vec2 {
  const { path, cumulativeLength } = computed;

  if (path.length === 0) return { x: 0, y: 0 };
  if (i <= 0) return path[0];
  if (i >= path.length) return path[path.length - 1];

  const p0 = path[i - 1];
  const p1 = path[i];

  const d0 = cumulativeLength[i - 1];
  const d1 = cumulativeLength[i];

  // 两点极近时避免除零（ppy Precision.AlmostEquals(d0, d1)，DOUBLE_EPSILON=1e-7）。
  if (almostEquals(d0, d1, 1e-7)) return p0;

  const w = (d - d0) / (d1 - d0);
  return { x: p0.x + (p1.x - p0.x) * w, y: p0.y + (p1.y - p0.y) * w };
}

/** progress clamp 到 [0,1] 后按累积长度二分插值。 */
export function positionAt(computed: ComputedSliderPath, progress: number): Vec2 {
  const d = Math.min(1, Math.max(0, progress)) * computed.distance;
  let i = binarySearch(computed.cumulativeLength, d);
  if (i < 0) i = ~i;
  return interpolateVertices(computed, i, d);
}
