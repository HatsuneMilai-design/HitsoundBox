// 拍/小节网格：按红线分段生成 tick，divisor 配色复刻 lazer
// BindableBeatDivisor.GetColourFor / GetDivisorForBeatIndex（最粗匹配）。
// 色值取自 osu.Game/Graphics/OsuColour.cs。

import { DEFAULT_BEAT_LENGTH, DEFAULT_METER } from '../beatmap/controlPoints';

/** ppy BindableBeatDivisor.PREDEFINED_DIVISORS（升序）。 */
export const PREDEFINED_DIVISORS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 16] as const;

/** lazer 编辑器可选 divisor 集合（完整 11 档预设，与 PREDEFINED_DIVISORS 一致）。 */
export const EDITOR_DIVISORS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 16] as const;

/**
 * 节奏细分按档位步进（2026-10-08 Ctrl+滚轮；lazer BindableBeatDivisor.SelectNext / SelectPrevious 语义）：
 * steps > 0 = 下一档（更细），< 0 = 上一档（更粗）；两端停住不循环。当前值不在 EDITOR_DIVISORS 里
 * （谱面自带 10 / 24 / 32 等非预设值）时，第一步落到相邻的更大 / 更小档。
 */
export function stepDivisor(current: number, steps: number): number {
  if (steps === 0) return current;
  const list: readonly number[] = EDITOR_DIVISORS;
  if (steps > 0) {
    const first = list.findIndex((d) => d > current);
    if (first < 0) return current;
    return list[Math.min(list.length - 1, first + steps - 1)];
  }
  let last = -1;
  for (let i = 0; i < list.length; i++) if (list[i] < current) last = i;
  if (last < 0) return current;
  return list[Math.max(0, last + steps + 1)];
}

/** OsuColour 色值。 */
const COLOURS = {
  white: '#ffffff',
  red: '#ed1121',
  blue: '#66ccff',
  yellow: '#ffcc22',
  purpleDark: '#6644cc',
  purple: '#8866ee',
  yellowDark: '#eeaa00',
  yellowDarker: '#cc6600',
  greenLight: '#b3d944',
} as const;

/** 复刻 BindableBeatDivisor.GetColourFor。 */
export function colourForDivisor(divisor: number): string {
  switch (divisor) {
    case 1:
      return COLOURS.white;
    case 2:
      return COLOURS.red;
    case 4:
      return COLOURS.blue;
    case 8:
      return COLOURS.yellow;
    case 16:
      return COLOURS.purpleDark;
    case 3:
      return COLOURS.purple;
    case 6:
      return COLOURS.yellowDark;
    case 12:
      return COLOURS.yellowDarker;
    case 5:
    case 7:
    case 9:
      return COLOURS.greenLight;
    default:
      return COLOURS.red;
  }
}

/** 细分线样式（tickStyle 结果）。 */
export interface TickStyle {
  /** 线长 / 网格区高度（从时间轴底边向上延伸）。 */
  heightFrac: number;
  /** 线宽（CSS px）。 */
  width: number;
  /** 不透明度。 */
  alpha: number;
}

/**
 * 细分线样式（osu! stable 风格底部对齐阶梯）：小节线（大白线）贯通全高最粗最亮，
 * 1/1 整拍（小白线）→ 1/2 红线 → 1/3·1/4 紫/蓝线 → 1/6·1/8 → 更细拍逐级降低高度、线宽与不透明度，
 * 从时间轴底边向上生长，一眼区分大白线/小白线与红蓝线。
 */
export function tickStyle(level: number): TickStyle {
  if (level === 0) return { heightFrac: 1, width: 2.5, alpha: 0.9 };
  switch (level) {
    case 1:
      return { heightFrac: 0.62, width: 1.75, alpha: 0.75 };
    case 2:
      return { heightFrac: 0.42, width: 1.5, alpha: 0.72 };
    case 3:
    case 4:
      return { heightFrac: 0.26, width: 1.2, alpha: 0.64 };
    case 6:
    case 8:
      return { heightFrac: 0.18, width: 1, alpha: 0.54 };
    default:
      return { heightFrac: 0.14, width: 1, alpha: 0.46 };
  }
}

function positiveMod(a: number, n: number): number {
  return ((a % n) + n) % n;
}

/**
 * 复刻 GetDivisorForBeatIndex：validDivisors 升序中第一个整除该 beat 下标的 divisor
 * （最粗匹配：1/2 拍点染红色而不是 1/4 蓝色）。
 */
export function divisorForBeatIndex(
  index: number,
  divisor: number,
  validDivisors: readonly number[] = PREDEFINED_DIVISORS,
): number {
  const beat = positiveMod(index, divisor);
  for (const d of validDivisors) {
    if ((beat * d) % divisor === 0) return d;
  }
  return 0;
}

export interface GridRedLine {
  time: number;
  beatLength: number;
  meter: number;
}

export interface GridTick {
  time: number;
  /** 0 = 小节线（meter 拍一节）；≥1 = 最粗匹配的 divisor 级别。 */
  level: number;
  color: string;
}

/**
 * 指针时间吸附到当前细分最近的网格线（2026-10-14 时间轴拖尾，lazer timeline
 * FindSnappedPositionAndTime 同语义：拖动折返只认网格线上的时间）。
 * 分段规则与 generateGridTicks 一致：指针所在红线统治该段，第一段向前延伸到 −∞。
 * 无红线 / 非法 beatLength / divisor 时原样返回。
 */
export function snapTimeToGridLine(t: number, redLines: readonly GridRedLine[], divisor: number): number {
  if (!Number.isFinite(t) || !(divisor >= 1) || redLines.length === 0) return t;
  return snapTimeWithinSegment(t, redLines[activeRedLineIndex(t, redLines)], divisor);
}

/** Last red line at or before t, with the first segment extending backwards. */
export function activeRedLineIndex(t: number, redLines: readonly GridRedLine[]): number {
  let lo = 0, hi = redLines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (redLines[mid].time <= t) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

export function snapTimeWithinSegment(t: number, { time: origin, beatLength }: GridRedLine, divisor: number): number {
  if (!(beatLength > 0) || !Number.isFinite(beatLength)) return t;
  const step = beatLength / divisor;
  if (!(step > 0) || !Number.isFinite(step) || divisor < 1) return t;
  const snapped = origin + Math.round((t - origin) / step) * step;
  return Number.isFinite(snapped) ? snapped : t;
}

const EPS = 1e-6;

/**
 * 生成 [t0,t1] 窗口内的网格 tick，O(可见 tick 数)。
 * 分段语义：每条红线统治 [自身 time, 下一条红线 time)；窗口之前的第一段向前延伸到 −∞
 * （与 ControlPoints.timingPointAt 的首行回退一致）。无红线时用默认 1000ms/meter4。
 */
export function generateGridTicks(
  t0: number,
  t1: number,
  redLines: readonly GridRedLine[],
  divisor: number,
): GridTick[] {
  if (!(t1 >= t0) || !(divisor >= 1)) return [];
  const reds = redLines.length > 0 ? redLines : [{ time: 0, beatLength: DEFAULT_BEAT_LENGTH, meter: DEFAULT_METER }];

  const ticks: GridTick[] = [];
  let totalTicks = 0;
  outer: for (let i = 0; i < reds.length; i++) {
    const { time: segStart, beatLength, meter } = reds[i];
    const segEnd = i + 1 < reds.length ? reds[i + 1].time : Number.POSITIVE_INFINITY;
    if (!(beatLength > 0) || !Number.isFinite(beatLength)) continue;

    const step = beatLength / divisor;
    const from = i === 0 ? t0 : Math.max(t0, segStart);
    const to = Math.min(t1, Number.isFinite(segEnd) ? segEnd : t1);
    if (to < from) continue;
    // 极小拍长（恶意 .osu）或过多红线：限制单帧总 tick/循环，避免冻结编辑器。
    if (!(step > 0) || !Number.isFinite(step) || (to - from) / step > 20000) continue;
    // 第一段向前延伸到 −∞（timingPointAt 首行回退语义）；后续段不越过自身起点。
    const kMin = Math.max(i === 0 ? Number.NEGATIVE_INFINITY : 0, Math.ceil((from - segStart) / step - EPS));
    const kMax = Math.floor((to - segStart) / step + EPS);
    if (!Number.isSafeInteger(kMin) || !Number.isSafeInteger(kMax)) continue;
    const measureStep = meter > 0 ? divisor * meter : 0;

    for (let k = kMin; k <= kMax; k++) {
      if (++totalTicks > 20000) break outer;
      const time = segStart + k * step;
      if (!Number.isFinite(time) || time < t0 - EPS || time > t1 + EPS) continue;
      if (time >= segEnd - EPS) continue; // 边界 tick 归下一段（避免重复）

      const level =
        measureStep > 0 && positiveMod(k, measureStep) === 0 ? 0 : divisorForBeatIndex(k, divisor);
      ticks.push({ time, level, color: level === 0 ? COLOURS.white : colourForDivisor(level) });
    }
  }
  return ticks;
}
