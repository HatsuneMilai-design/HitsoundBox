// 时间轴泳道：布局常量 + 纯函数助手（kiai 区间提取、可见窗二分取子集、
// 物件/尾部拾取、波形层接口）。渲染本身在 TimelineCanvas.ts。

import type { TimingPointRow } from '../beatmap/types';

/** 布局（px，CSS 像素）。 */
export const LAYOUT = {
  /** 红绿线标签控制条高（2026-10-09 起默认正中一行、重叠才分上下，见 timingMarkers）。 */
  controlRowHeight: 32,
  /** 底部物件行保留高度（2026-10-06 五轨删除后从 soundLanesRender 挪入）。 */
  objectRowHeight: 36,
  /** 播放头抓取容差。 */
  playheadGrabPx: 6,
  /** 物件/滑条尾拾取容差。 */
  hitTolerancePx: 6,
  /** 拖拽阈值（mosu 模式：超过才算拖动）。 */
  dragThresholdPx: 4,
  /** 红 / 绿线区域标记粉色线（2026-10-09）：贴物件行下沿；圆圈底在下沿上方 4px，条高 3 不压圆圈。 */
  timingMark: { barH: 3, pegH: 7, pegW: 2, pendingH: 11, pendingW: 4 },
} as const;

/** 物件轨实际绘制的圆圈／端点圈外半径（CSSpx）；框选接触查询与绘制共用，不含选中环或点击容差。 */
export const OBJECT_ROW_RADIUS = LAYOUT.objectRowHeight / 2 - 4;

export const COLOURS = {
  background: '#0b0b11',
  waveformPlaceholder: '#101018',
  breakBand: 'rgba(123, 116, 163,0.18)',
  kiaiBand: 'rgba(255,214,90,0.10)',
  redLine: '#ff6666',
  greenLine: '#66cc66',
  /** 红绿线控制条底色 / 底边线（2026-10-08；道间线随 2026-10-09「重叠才分上下」删除）。 */
  controlStrip: 'rgba(5,5,9,0.84)',
  controlStripLine: 'rgba(255,255,255,0.08)',
  /** 打开中（实心）标签上的文字。 */
  markerTextOnSolid: '#0b0b11',
  bookmark: '#66aaff',
  playhead: '#ffffff',
  boxSelect: 'rgba(102,204,255,0.15)',
  boxSelectBorder: 'rgba(102,204,255,0.6)',
  /** 右键快速加音效的框（2026-10-08，粉色，与左键选择框区分）。 */
  quickBoxSelect: 'rgba(255,102,171,0.15)',
  quickBoxSelectBorder: 'rgba(255,102,171,0.7)',
  /** 红 / 绿线区域标记（2026-10-09）。 */
  timingMark: '#ff66ab',
} as const;

/**
 * 波形区间（画布纵向 px）：红绿线标签道之下、物件轨之上。2026-10-08 用户反馈：原先波形从画布顶部画起，
 * 上面 32px 被标签道（84% 不透明）盖住、波峰被截。高度不够（关波形的紧凑高度 68px 及以下）时区间为空。
 */
export function waveformBand(height: number): { top: number; bottom: number; mid: number; half: number } {
  const top = LAYOUT.controlRowHeight;
  const bottom = Math.max(top, height - LAYOUT.objectRowHeight);
  return { top, bottom, mid: (top + bottom) / 2, half: (bottom - top) / 2 };
}

/** 波形层接口（Phase 5 由 audio/waveform.ts 的 EditorWaveform 实现）。 */
export interface WaveformSource {
  /**
   * 把 [t0,t1] 聚合为 count 列有符号峰值（−1..1；Timeline 以中线上下绘制）。
   * 返回 null = 无数据（画占位背景）。
   */
  peaks(t0: number, t1: number, count: number): { min: number[]; max: number[] } | null;
  /** 数据变化计数（可选；画布空闲跳帧签名用——没有则只靠兜底重画）。 */
  readonly revision?: number;
}

export interface KiaiInterval {
  start: number;
  end: number;
}

/** 从控制点行提取 kiai 区间（effects bit0），裁剪到 [t0,t1]。 */
export function kiaiIntervals(rows: readonly TimingPointRow[], t0: number, t1: number): KiaiInterval[] {
  const out: KiaiInterval[] = [];
  let kiai = false;
  let start = t0;
  // 同刻红绿线：绿线是实际胜者，必须排在红线之后应用；已按此序时直接复用避免每帧拷贝排序。
  let sorted = true;
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1];
    const curr = rows[i];
    if (prev.time > curr.time || (prev.time === curr.time && !prev.uninherited && curr.uninherited)) {
      sorted = false;
      break;
    }
  }
  const ordered = sorted
    ? rows
    : [...rows].sort((a, b) => a.time - b.time || (a.uninherited === b.uninherited ? 0 : a.uninherited ? -1 : 1));
  for (const r of ordered) {
    const on = (r.effects & 1) !== 0;
    if (r.time <= t0) {
      kiai = on;
      continue;
    }
    if (r.time >= t1) break;
    if (kiai !== on) {
      if (kiai) out.push({ start, end: r.time });
      kiai = on;
      start = r.time;
    }
  }
  if (kiai) out.push({ start, end: t1 });
  return out;
}

export interface PreparedKiaiIntervals {
  readonly intervals: readonly KiaiInterval[];
}

export function buildKiaiIntervals(rows: readonly TimingPointRow[]): PreparedKiaiIntervals {
  return { intervals: kiaiIntervals(rows, -Infinity, Number.POSITIVE_INFINITY) };
}

export function firstMatchingIndex<T>(items: readonly T[], matches: (item: T) => boolean): number {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (matches(items[mid])) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export function queryKiaiIntervals({ intervals }: PreparedKiaiIntervals, t0: number, t1: number): KiaiInterval[] {
  const result: KiaiInterval[] = [];
  const lo = firstMatchingIndex(intervals, interval => interval.end > t0);
  for (let i = lo; i < intervals.length; i++) {
    const { start, end } = intervals[i];
    if (start > t0 && start >= t1) break;
    result.push({ start: Math.max(start, t0), end: Math.min(end, t1) });
  }
  return result;
}

export interface TimelineObjectLike {
  time: number;
  endTime: number;
}

/**
 * 可见时间窗取子集：objects 按 time 升序；两端二分 + 线性过滤。
 * maxDuration = max(endTime − time) 的上界，用于限定向前回溯范围
 * （终点伸进窗口但起点很早的长物件也能取到）。
 */
export function queryObjectsInWindow<T extends TimelineObjectLike>(
  objects: readonly T[],
  t0: number,
  t1: number,
  maxDuration: number,
): T[] {
  if (!(t1 >= t0) || objects.length === 0) return [];
  const lo = lowerBound(objects, t0 - maxDuration); // 第一个 time ≥ t0 − maxDuration
  const hi = upperBound(objects, t1); // 第一个 time > t1
  const out: T[] = [];
  for (let i = lo; i < hi; i++) {
    const o = objects[i];
    if (o.endTime >= t0) out.push(o);
  }
  return out;
}

/**
 * 物件轨框选：与可见外缘接触即选（用户最新要求，覆盖此前ppy中点判据）。
 * 时间轴选框覆盖整条物件行，故只需水平方向相交：圆圈为time±radiusMs，
 * 滑条／转盘为[time−radiusMs,endTime+radiusMs]，包含两端的实际端点圈，不计选中蓝环。
 * 调用方按OBJECT_ROW_RADIUS / pxPerMs传半径，保持缩放和DPR下的CSS像素语义。
 */
export function queryObjectsTouchingWindow<T extends TimelineObjectLike>(
  objects: readonly T[],
  t0: number,
  t1: number,
  maxDuration: number,
  radiusMs: number,
): T[] {
  if (t1 < t0) return [];
  return queryObjectsInWindow(objects, t0 - radiusMs, t1 + radiusMs, maxDuration);
}

function lowerBound<T extends TimelineObjectLike>(objects: readonly T[], t: number): number {
  let lo = 0;
  let hi = objects.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (objects[mid].time < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBound<T extends TimelineObjectLike>(objects: readonly T[], t: number): number {
  let lo = 0;
  let hi = objects.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (objects[mid].time <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 物件拾取：命中 [time − tol, endTime + tol]；重叠时取头部时间最接近者，
 * 等距取靠后者（绘制在上层）。
 */
export function hitTestTimelineObject<T extends TimelineObjectLike>(
  objects: readonly T[],
  time: number,
  toleranceMs: number,
): T | null {
  let best: T | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const o of objects) {
    if (time < o.time - toleranceMs || time > o.endTime + toleranceMs) continue;
    const dist = Math.abs(time - o.time);
    if (dist <= bestDist) {
      best = o;
      bestDist = dist;
    }
  }
  return best;
}
