// 红绿线统一模型 + 二分查询 + 派生（SV/kiai/meter/sample）+ 拍吸附。
// 查询语义复刻 ppy/osu：osu.Game/Beatmaps/ControlPoints/ControlPointInfo.cs
// （BinarySearchWithFallback / GetClosestSnappedTime）、
// osu.Game/Beatmaps/Legacy/LegacyControlPointInfo.cs（SamplePointAt 首行回退）与
// osu.Game/Beatmaps/Formats/LegacyBeatmapDecoder.cs（flushPendingPoints 等时合并：
// 同刻绿行覆盖红行的 SV/kiai/样本属性、同刻首条红线赢 timing、红线重置 SV 为 1）。

import type { SampleSetName, TimingPointRow } from './types';

/** 无红线时的默认 timing（ppy TimingControlPoint.DEFAULT）。 */
/** 红绿线的生效音量：stable 最低 5%、最高 100%（文件里的原值不改，导出原样）。 */
export const MIN_TIMING_VOLUME = 5;
export function effectiveTimingVolume(volume: number): number {
  return Math.min(100, Math.max(MIN_TIMING_VOLUME, volume));
}

export const DEFAULT_BEAT_LENGTH = 1000;
export const DEFAULT_METER = 4;

export interface TimingPointInfo {
  time: number;
  beatLength: number;
  meter: number;
}

export interface SamplePointInfo {
  sampleSet: SampleSetName;
  sampleIndex: number;
  volume: number;
}

export interface GeneralSampleDefaults {
  sampleSet: SampleSetName;
  sampleVolume: number;
}

const DEFAULT_GENERAL_SAMPLES: GeneralSampleDefaults = { sampleSet: 'normal', sampleVolume: 100 };

/** C# Math.Round(b, MidpointRounding.AwayFromZero)。 */
function roundAwayFromZero(v: number): number {
  return v < 0 ? -Math.round(-v) : Math.round(v);
}

export function ensureTimingPointId(row: TimingPointRow, used?: Pick<ReadonlySet<string>, 'has'>): string {
  if (typeof row.id !== 'string' || !row.id.trim() || row.id.length > 128 ||
      [...row.id].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) || used?.has(row.id)) {
    do { row.id = crypto.randomUUID(); } while (used?.has(row.id));
  }
  return row.id;
}

export function assignTimingPointIds(rows: TimingPointRow[]): TimingPointRow[] {
  const used = new Set<string>();
  const seen = new Set<TimingPointRow>();
  for (let i = 0; i < rows.length; i++) {
    if (!Object.isExtensible(rows[i]) || seen.has(rows[i])) rows[i] = { ...rows[i] };
    seen.add(rows[i]);
    used.add(ensureTimingPointId(rows[i], used));
  }
  return rows;
}

export function timingSlotKey(row: TimingPointRow): string {
  return 'timing-slot:' + (row.uninherited ? 'r:' : 'g:') + row.time;
}

export function compareTimingPoints(a: TimingPointRow, b: TimingPointRow): number {
  return a.time - b.time || Number(b.uninherited) - Number(a.uninherited);
}

/** 查询默认取同刻所有行之后；插入时取同刻同色行之后。 */
function upperBound(rows: readonly TimingPointRow[], t: number, insert?: TimingPointRow): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (insert ? compareTimingPoints(rows[mid], insert) <= 0 : rows[mid].time <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class ControlPoints {
  /** 全部行，按 time 升序（同刻红线在前，同色保持插入序）。 */
  readonly rows: TimingPointRow[] = [];

  /** 红线视图（uninherited，beatLength>0），随 rows 同步维护。 */
  private redRows: TimingPointRow[] = [];
  /** 绿线视图。 */
  private greenRows: TimingPointRow[] = [];

  private readonly byId = new Map<string, TimingPointRow>();

  constructor(rows: TimingPointRow[] = []) {
    this.replaceAll(rows);
  }

  getTimingPointById(id: string) { return this.byId.get(id); }

  add(row: TimingPointRow): TimingPointRow {
    return this.addAtSlot(row, -1);
  }

  /** 返回同一时刻、同色组内的相对序号（未找到返回 -1）。 */
  slotIndexOf(row: TimingPointRow): number {
    const current = row.id && this.byId.get(row.id);
    if (!current || compareTimingPoints(current, row) !== 0) return -1;
    const view = row.uninherited ? this.redRows : this.greenRows;
    const end = upperBound(view, row.time);
    let start = end;
    while (start && view[start - 1].time === row.time) start--;
    for (let i = start; i < end; i++) if (view[i] === current) return i - start;
    return -1;
  }

  /** 按同一时刻、同色组内的相对序号插回，保持同刻多条线的先后顺序。 */
  addAtSlot(row: TimingPointRow, slotIndex: number): TimingPointRow {
    if (!Object.isExtensible(row) || (row.id && this.byId.get(row.id) === row)) row = { ...row };
    this.byId.set(ensureTimingPointId(row, this.byId), row);
    const rowsHi = upperBound(this.rows, row.time, row);
    let rowsLo = rowsHi;
    while (rowsLo > 0 && compareTimingPoints(this.rows[rowsLo - 1], row) === 0) rowsLo--;
    const rowsPos = slotIndex < 0 ? rowsHi : Math.min(rowsHi, rowsLo + slotIndex);
    this.rows.splice(rowsPos, 0, row);

    const view = row.uninherited ? this.redRows : this.greenRows;
    const viewHi = upperBound(view, row.time);
    let viewLo = viewHi;
    while (viewLo > 0 && view[viewLo - 1].time === row.time) viewLo--;
    const viewPos = slotIndex < 0 ? viewHi : Math.min(viewHi, viewLo + slotIndex);
    view.splice(viewPos, 0, row);
    return row;
  }

  /** 整体替换（导入用），保持 rows 数组引用不变（EditorBeatmap.data.timingPoints 共享身份）。 */
  replaceAll(rows: TimingPointRow[]): void {
    const sorted = assignTimingPointIds([...rows]).sort(compareTimingPoints);
    this.rebuild(sorted);
  }

  private rebuild(sorted: TimingPointRow[]): void {
    this.rows.length = 0;
    this.byId.clear();
    this.redRows = [];
    this.greenRows = [];
    for (const row of sorted) {
      this.rows.push(row);
      this.byId.set(row.id!, row);
      (row.uninherited ? this.redRows : this.greenRows).push(row);
    }
  }

  /** Capture original slots before moving any rows. Unmoved rows keep their relative order. */
  updateTimingPoints(updates: ReadonlyMap<string, { after: TimingPointRow; slot?: number }>): Map<string, number> {
    const slots = new Map<string, number>();
    const stable: TimingPointRow[] = [];
    const moved: TimingPointRow[] = [];
    let start = 0;
    for (const [i, row] of this.rows.entries()) {
      if (compareTimingPoints(this.rows[start], row) !== 0) start = i;
      const id = row.id!;
      const update = updates.get(id);
      if (!update) { stable.push(row); continue; }
      slots.set(id, i - start);
      if (compareTimingPoints(row, update.after) === 0) stable.push({ ...update.after, id });
    }
    for (const [id, { after }] of updates) {
      const before = this.byId.get(id);
      if (before && compareTimingPoints(before, after) !== 0) moved.push({ ...after, id });
    }
    // Merge sorted arrivals with the remaining rows. Undo inserts by original slot,
    // clamping gaps when a concurrent edit has removed neighbours.
    const slot = (row: TimingPointRow) => updates.get(row.id!)?.slot ?? Infinity;
    moved.sort((a, b) => compareTimingPoints(a, b) || slot(a) - slot(b));
    const sorted: TimingPointRow[] = [];
    let i = 0, j = 0, groupStart = 0;
    while (i < stable.length || j < moved.length) {
      const order = i === stable.length ? 1 : j === moved.length ? -1 : compareTimingPoints(stable[i], moved[j]);
      const first = order > 0 ? moved[j] : stable[i];
      if (!sorted.length || compareTimingPoints(first, sorted[groupStart]) !== 0) groupStart = sorted.length;
      const insert = order > 0 || (order === 0 && slot(moved[j]) <= sorted.length - groupStart);
      sorted.push(insert ? moved[j++] : stable[i++]);
    }
    this.rebuild(sorted);
    return slots;
  }

  remove(row: TimingPointRow): boolean {
    return !!row.id && this.removeTimingPointById(row.id);
  }

  removeTimingPointById(id: string): boolean {
    const row = this.byId.get(id);
    if (!row) return false;
    this.byId.delete(id);
    this.rows.splice(this.rows.findIndex(r => r.id === id), 1);
    const view = row.uninherited ? this.redRows : this.greenRows;
    view.splice(view.findIndex(r => r.id === id), 1);
    return true;
  }

  updateTimingPointById(id: string, after: TimingPointRow): boolean {
    const current = this.byId.get(id);
    if (!current) return false;
    const slot = compareTimingPoints(current, after) === 0 ? this.slotIndexOf(current) : -1;
    return this.restoreTimingPointAtSlotById(id, after, slot);
  }

  restoreTimingPointAtSlotById(id: string, after: TimingPointRow, slot: number): boolean {
    if (!this.removeTimingPointById(id)) return false;
    if (!Object.isExtensible(after) || (after.id && this.byId.has(after.id))) after = { ...after };
    after.id = id;
    this.addAtSlot(after, slot);
    return true;
  }

  /**
   * 最后一个 ≤t 的时刻分组中的「胜者行」下标（ppy flushPendingPoints 语义）：
   * 同刻存在绿行 → 文件序最后一个绿行（绿行属性覆盖红行同类型属性，与文件序无关）；
   * 否则 → 文件序第一个红行。无 ≤t 的行返回 -1。
   */
  private winnerIndexAt(t: number): number {
    const i = upperBound(this.rows, t) - 1;
    if (i < 0) return -1;
    const time = this.rows[i].time;
    let first = i;
    while (first > 0 && this.rows[first - 1].time === time) first--;
    for (let k = i; k >= first; k--) {
      if (!this.rows[k].uninherited) return k;
    }
    return first;
  }

  /** 最后一个 ≤t 的红线；等时取文件序第一条（ppy）；t 早于所有红线回退第一条红线；无红线回退默认。 */
  timingPointAt(t: number): TimingPointInfo {
    if (this.redRows.length === 0) return { time: 0, beatLength: DEFAULT_BEAT_LENGTH, meter: DEFAULT_METER };
    let i = upperBound(this.redRows, t) - 1;
    if (i < 0) i = 0;
    else while (i > 0 && this.redRows[i - 1].time === this.redRows[i].time) i--;
    const r = this.redRows[i];
    // Preserve malformed rows for round-trip export, but never use them as a clock.
    const beatLength = Number.isFinite(r.beatLength) && r.beatLength > 0 && Number.isFinite(60000 / r.beatLength)
      ? r.beatLength : DEFAULT_BEAT_LENGTH;
    return { time: Number.isFinite(r.time) ? r.time : 0, beatLength, meter: r.meter };
  }

  /** 严格大于 t 的第一条红线，无则 null。 */
  timingPointAfter(t: number): TimingPointRow | null {
    const i = upperBound(this.redRows, t);
    return i < this.redRows.length ? this.redRows[i] : null;
  }

  /**
   * 胜者行给出 SV = -100/beatLength，clamp [0.1,10]；胜者行为红线时 SV=1
   * （ppy：红线创建 SliderVelocity=1 的 DifficultyControlPoint，会重置之前的 SV）；
   * 无任何 ≤t 的行回退 1。
   */
  svAt(t: number): number {
    const i = this.winnerIndexAt(t);
    if (i < 0) return 1;
    const row = this.rows[i];
    if (row.uninherited) return 1;
    // NaN 比较全 false → speedMultiplier 保持 1（ppy 解码语义）。
    if (!Number.isFinite(row.beatLength) || !(row.beatLength < 0)) return 1;
    return Math.min(10, Math.max(0.1, -100 / row.beatLength));
  }

  /** 胜者行的 effects bit0（同刻绿行 kiai 覆盖红行，与文件序无关）。 */
  kiaiAt(t: number): boolean {
    const i = this.winnerIndexAt(t);
    if (i < 0) return false;
    return (this.rows[i].effects & 1) !== 0;
  }

  /**
   * t 处生效的「胜者行」原始行（与 samplePointAt 同一取法：早于首行回退首个时刻分组；
   * 无任何行 → null）。插入继承属性的新绿线时用（2026-10-08 自定义音效重做 阶段 4）。
   */
  winnerRowAt(t: number): TimingPointRow | null {
    if (this.rows.length === 0) return null;
    let i = this.winnerIndexAt(t);
    if (i < 0) i = this.winnerIndexAt(this.rows[0].time);
    return this.rows[i];
  }

  /**
   * 胜者行给出样本信息；早于首行回退首个时刻分组的胜者行。
   * 音量按 stable 限制在 5–100（2026-10-09 用户反馈：老图红绿线音量写成 0，stable 实际按最低 5% 播放；
   * 原先 0 回退 General.SampleVolume = 当成 100%）。General.SampleVolume 只在那行没写音量字段时用（解析器处理）。
   */
  samplePointAt(t: number, general: GeneralSampleDefaults = DEFAULT_GENERAL_SAMPLES): SamplePointInfo {
    if (this.rows.length === 0) {
      return { sampleSet: general.sampleSet, sampleIndex: 0, volume: effectiveTimingVolume(general.sampleVolume) };
    }
    let i = this.winnerIndexAt(t);
    if (i < 0) i = this.winnerIndexAt(this.rows[0].time);
    const r = this.rows[i];
    return {
      sampleSet: r.sampleSet,
      sampleIndex: r.sampleIndex,
      volume: effectiveTimingVolume(r.volume),
    };
  }

  /**
   * 复刻 ControlPointInfo.GetClosestSnappedTime：
   * 按 divisor 细分取最近拍点；t 之后紧贴的下一条红线更近时吸到该红线。
   * referenceTime（可选）：红线查找基准改用它，并跳过「下一红线更近」检查
   * （拖拽时用物件原时间做基准，避免拖过红线时网格跳变）。
   */
  snapTime(t: number, divisor: number, referenceTime?: number): number {
    if (!Number.isFinite(t)) return 0;
    if (!Number.isFinite(divisor) || divisor < 1) return t;
    const point = this.timingPointAt(referenceTime ?? t);
    const beatLength = point.beatLength / divisor;
    if (!(beatLength > 0)) return t;
    const beats = (Math.max(t, 0) - point.time) / beatLength;
    let snapped = point.time + roundAwayFromZero(beats) * beatLength;
    if (snapped < 0) snapped += beatLength;
    if (!Number.isFinite(snapped)) return t;
    if (referenceTime !== undefined) return snapped;

    const after = this.timingPointAfter(t);
    if (after !== null && Math.abs(t - snapped) >= Math.abs(t - after.time)) return after.time;
    return snapped;
  }
}
