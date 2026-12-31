// 细分线快速加红 / 绿线（2026-10-09 用户要求：光标停在节奏细分线下方弹出 + 小浮窗，在这条线上快速加红线 / 绿线）。
// 用户定位置：光标在时间轴标签道以下停在某条细分线上，「+」出现在时间轴下边缘外面、正对这条线（像从线上伸出的把手）。
// 「−」（2026-10-09 用户定）只对准红绿线本身：光标靠近哪条红 / 绿线就对着它，不看细分线（有些图的绿线错开了网格）。
// 纯逻辑可单测（tests/editor/quickTiming.test.ts）：最近细分线拾取、新线参数、同类线去重、这条线上已有哪些线。
// 拾取 / 上报在 TimelineCanvas（每帧按指针位置重算，内容滚动时 + 跟着线走），浮窗在 QuickTimingAdd.tsx。
//
// 新线参数（沿用当前位置正在生效的设置）：
// - 红线：放在细分线的精确时间（网格不变）；BPM / 拍号沿用当前红线；音效组 / 序号 / 音量 / kiai 沿用当前生效的那条；
// - 绿线：细分线上有物件（离细分线 4px 内，QUICK_MATCH_PX）→ 对齐到物件时间，否则取整到毫秒；SV 沿用当前生效的绿线（当前是红线 → 1.0），
//   音效组 / 序号 / 音量 / kiai 同上，拍号取当前红线（与自动绿线 sampleIndexOps.inheritedGreenLine 同源）。

import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { TimingPointRow } from '../beatmap/types';
import type { GridTick } from './grid';

export type QuickTimingKind = 'red' | 'green';

/**
 * 时间轴上报给浮窗的命中（视口坐标：x = 对准的线、y = 时间轴下边缘、时间轴左右界）。
 * add = 细分线上的「+」（time = 细分线时间，matchMs = 算在这条细分线上的范围，对齐物件 / 防重叠用）；
 * remove = 红绿线上的「−」（time = 对准的那条线，targets = 要删的红 / 绿线键，点击时现查）。
 */
export interface QuickAddHit {
  mode: 'add' | 'remove';
  time: number;
  matchMs: number;
  targets: Record<QuickTimingKind, string | null>;
  x: number;
  y: number;
  minX: number;
  maxX: number;
}

/** 拾取容差：光标离细分线左右多少 px 内算「停在这条线上」（2026-10-09 用户反馈范围小：5 → 10；多条在内取最近）。 */
export const QUICK_ADD_TOLERANCE_PX = 10;
/** 「+」与时间轴下边缘的间距（px；2026-10-09 用户反馈贴太近）。这段透明可悬停，光标从时间轴移到「+」途中不断。 */
export const QUICK_ADD_GAP_PX = 6;
/**
 * 线 / 物件离细分线这么多 px 以内 = 在这条细分线上（2026-10-09 用户反馈「有绿线的地方还显示 +」：绿线常放在物件上，
 * 物件可能偏离网格几毫秒，屏幕上重合但原先 ±1ms 判定认不出）。
 */
export const QUICK_MATCH_PX = 4;
/** 绿线对齐物件的默认容差（ms；不传范围时）。 */
const OBJECT_ALIGN_MS = 2;
/** 同类线去重容差（ms）。 */
const DUPLICATE_MS = 1;

export type QuickTarget =
  | { mode: 'add'; time: number; x: number }
  | { mode: 'remove'; time: number; x: number; red: TimingPointRow | null; green: TimingPointRow | null };

function pickNearbyLines(
  refX: number,
  lines: readonly { row: TimingPointRow; x: number }[],
): QuickTarget | null {
  const near: Record<QuickTimingKind, { row: TimingPointRow; x: number; d: number } | null> = { red: null, green: null };
  for (const l of lines) {
    const d = Math.abs(l.x - refX);
    if (d > QUICK_MATCH_PX) continue;
    const kind: QuickTimingKind = l.row.uninherited ? 'red' : 'green';
    const cur = near[kind];
    if (!cur || d < cur.d) near[kind] = { row: l.row, x: l.x, d };
  }
  if (!near.red && !near.green) return null;
  const anchor = near.red && (!near.green || near.red.d <= near.green.d) ? near.red : near.green!;
  return { mode: 'remove', time: anchor.row.time, x: anchor.x, red: near.red?.row ?? null, green: near.green?.row ?? null };
}

/**
 * 光标对着什么（2026-10-09 用户定：「−」只对准红绿线本身，不看细分线——有些图的绿线错开了网格）：
 * - 离某条红 / 绿线 QUICK_MATCH_PX 以内 → 「−」，对准离光标最近的那条；红、绿各取范围内最近的一条（同一时刻红绿都在 → 两条都给）；
 * - 否则容差 tolPx 内最近的细分线（时间 ≥ 0）：若该细分线位置（QUICK_MATCH_PX 以内）已有红 / 绿线，仍返回「−」而非「+」，否则 → 「+」；都没有 → null。
 * lines = 可见的红绿线及其 x（时间轴上一帧的标签布局）。
 */
export function pickQuickTarget(
  cursorX: number,
  lines: readonly { row: TimingPointRow; x: number }[],
  ticks: readonly GridTick[],
  toX: (t: number) => number,
  tolPx: number,
): QuickTarget | null {
  const direct = pickNearbyLines(cursorX, lines);
  if (direct) return direct;
  const tick = nearestTick(ticks, cursorX, toX, tolPx);
  if (!tick || tick.time < 0) return null;
  const tickX = toX(tick.time);
  return pickNearbyLines(tickX, lines) ?? { mode: 'add', time: tick.time, x: tickX };
}

/** 容差内离光标最近的细分线（没有 → null）。 */
export function nearestTick(ticks: readonly GridTick[], cursorX: number, toX: (t: number) => number, tolPx: number): GridTick | null {
  let best: GridTick | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  for (const t of ticks) {
    const d = Math.abs(toX(t.time) - cursorX);
    if (d <= tolPx && d < bestD) {
      best = t;
      bestD = d;
    }
  }
  return best;
}

/** 「算在这条细分线上」的范围（ms）：QUICK_MATCH_PX 换算，不超过细分线间距的 0.45（碰不到隔壁那条），至少 1ms。 */
export function quickMatchMs(pxPerMs: number, tickSpacingMs: number): number {
  const byPx = pxPerMs > 0 ? QUICK_MATCH_PX / pxPerMs : DUPLICATE_MS;
  const bySpacing = tickSpacingMs > 0 && Number.isFinite(tickSpacingMs) ? tickSpacingMs * 0.45 : byPx;
  return Math.max(DUPLICATE_MS, Math.min(byPx, bySpacing));
}

/** 在 tickTime 这条细分线上新加的红 / 绿线（参数见文件头；绿线对齐 matchMs 范围内最近的物件）。 */
export function buildQuickTimingRow(
  bm: EditorBeatmap,
  kind: QuickTimingKind,
  tickTime: number,
  matchMs = OBJECT_ALIGN_MS,
): TimingPointRow {
  const cp = bm.controlPoints;
  const red = cp.timingPointAt(tickTime);
  const winner = cp.winnerRowAt(tickTime);
  const sample = {
    sampleSet: winner?.sampleSet ?? bm.data.general.sampleSet,
    sampleIndex: winner?.sampleIndex ?? 0,
    volume: winner?.volume ?? 0,
    effects: winner ? winner.effects & 1 : 0, // 只沿用 kiai，不沿用「省略首小节线」
  };
  if (kind === 'red') {
    return { time: tickTime, beatLength: red.beatLength, meter: red.meter, ...sample, uninherited: true };
  }
  let time = Math.round(tickTime);
  let bestD = Number.POSITIVE_INFINITY;
  for (const o of bm.objects) {
    const d = Math.abs(o.time - tickTime);
    if (d <= matchMs && d < bestD) {
      time = o.time;
      bestD = d;
    }
  }
  return {
    time,
    beatLength: winner && !winner.uninherited ? winner.beatLength : -100,
    meter: red.meter,
    ...sample,
    uninherited: false,
  };
}

/** time 附近（±tolMs，缺省 1ms）离得最近的同类线（没有 → null）。 */
export function existingTimingAt(
  rows: readonly TimingPointRow[],
  kind: QuickTimingKind,
  time: number,
  tolMs = DUPLICATE_MS,
): TimingPointRow | null {
  const wantRed = kind === 'red';
  let best: TimingPointRow | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  for (const r of rows) {
    if (r.uninherited !== wantRed) continue;
    const d = Math.abs(r.time - time);
    if (d <= tolMs && d < bestD) {
      best = r;
      bestD = d;
    }
  }
  return best;
}

/**
 * 这条细分线上已有的红 / 绿线（2026-10-09 用户追加：有线 → 「+」变「−」，点开删掉它）。
 * 离细分线 matchMs 以内（缺省 1ms）最近的那条；绿线另外也认「新线会落的时间」（对齐物件 / 取整）±1ms，
 * 与 buildQuickTimingRow 同口径——这样认得出的线就不会再加出一条重叠的。
 */
export function quickTimingState(
  bm: EditorBeatmap,
  tickTime: number,
  matchMs = DUPLICATE_MS,
): Record<QuickTimingKind, TimingPointRow | null> {
  const rows = bm.controlPoints.rows;
  return {
    red: existingTimingAt(rows, 'red', tickTime, matchMs),
    green:
      existingTimingAt(rows, 'green', tickTime, matchMs) ??
      existingTimingAt(rows, 'green', buildQuickTimingRow(bm, 'green', tickTime, matchMs).time),
  };
}
