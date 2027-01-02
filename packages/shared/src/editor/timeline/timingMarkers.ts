// 时间轴红 / 绿线标签（2026-10-08 用户反馈「美术太精简、难分辨、不知道能弹浮窗、整条线盖住细分线」，由我定稿）：
// 取代贯穿全高的细线 + 悬停浮窗，改 lazer 时间轴控制点标签式（TimingPointPiece / SamplePointPiece 的 pill）：
// - 顶部控制条分两道：上 = 红线（BPM），下 = 绿线（音效组首字母 + 序号 · 音量，lazer SamplePointPiece 写法）；
//   同一时刻的红线和绿线各在各道，互不遮挡。
// - 标签下垂一截渐隐短引线（只占时间轴上部），不盖下面的细分线；悬停 / 打开时引线平滑延伸到全高指位置。
// - 同道挤 → 退短文字 → 再退小色块（悬停展开完整文字）；视图右缘放不下 → 标签翻到线的左侧。
// - 悬停：平滑变亮 + 微放大 + 出现 ▾（提示可点）；点击才弹浮窗（EditorView）。
// 本文件为纯函数（布局 / 命中 / 动画推进），绘制在 TimelineCanvas.drawTimingMarkers。

import type { SampleSetName, TimingPointRow } from '../beatmap/types';
import { bpmFromBeatLength } from '../timing/timingPanelModel';
import { COLOURS, firstMatchingIndex } from './lanes';

/** 标签几何（控制条高见 lanes.LAYOUT.controlRowHeight = 32：红线道 3..15、绿线道 17..29）。 */
export const MARKER = {
  /** 标签高。 */
  pillH: 12,
  /**
   * 标签顶（2026-10-09 用户定：默认都在标签道正中一行，只有重叠才分上下两行）。标签道内容区 0..31（31 是底边线）：
   * 正中行居中于整条，上 / 下行各居中于上半 0..15 / 下半 16..31；都落在半像素上，1px 描边不发虚。
   */
  rowY: { top: 1.5, center: 9.5, bottom: 17.5 },
  /** 两条线相距小于这个 px（小色块 + 间距，挤也挤不开）= 重叠，分上下两行。 */
  stackPx: 9,
  /** 文字左右内边距。 */
  padX: 4,
  /** 同道标签最小间隔。 */
  gap: 3,
  /** 小色块宽。 */
  compactW: 6,
  /** 悬停 ▾ 占宽。 */
  caretW: 9,
  /** 静止时引线长度（占内容区高度比例）。 */
  stemIdleFrac: 0.3,
  /** 引线命中水平容差。 */
  hitTolPx: 4,
  /** 标签命中外扩。 */
  pillHitPad: 2,
} as const;

export interface MarkerLabels {
  full: string;
  short: string;
}

const BANK_CODE: Record<SampleSetName, string> = { normal: 'N', soft: 'S', drum: 'D' };

function formatBpm(beatLength: number): string {
  const bpm = Math.round(bpmFromBeatLength(beatLength) * 100) / 100;
  return String(bpm);
}

/** 标签文字：红线 = BPM；绿线 = 音效组首字母 + 序号（0 不写）· 音量。 */
export function timingMarkerLabels(row: TimingPointRow): MarkerLabels {
  if (row.uninherited) {
    const bpm = formatBpm(row.beatLength);
    return { full: `${bpm} BPM`, short: bpm };
  }
  const code = `${BANK_CODE[row.sampleSet] ?? 'N'}${row.sampleIndex > 0 ? row.sampleIndex : ''}`;
  return { full: `${code} · ${row.volume}%`, short: code };
}

/** 标签键（类型 + 时间）：编辑后行对象换新，键不变（悬停 / 打开状态延续）。 */
export function timingMarkerKey(row: Pick<TimingPointRow, 'time' | 'uninherited'>): string {
  return `${row.uninherited ? 'r' : 'g'}|${row.time}`;
}

export function resolveTimingPopover(
  beatmap: import('../beatmap/editorBeatmap').EditorBeatmap,
  target: { key: string; rowId?: string | null },
): TimingPointRow | null {
  if (target.rowId != null) return beatmap.getTimingPointById(target.rowId) ?? null;
  return beatmap.controlPoints.rows.find(row => timingMarkerKey(row) === target.key) ?? null;
}

export interface TimingMarker {
  id: string;
  row: TimingPointRow;
  key: string;
  kind: 'red' | 'green';
  /** 线所在 x（引线位置）。 */
  x: number;
  pillX: number;
  pillY: number;
  pillW: number;
  /** 当前显示文字（小色块为空）。 */
  text: string;
  /** 挤到只剩小色块。 */
  compact: boolean;
  /** 完整文字与其标签宽（悬停展开用）。 */
  fullText: string;
  fullW: number;
  /** 标签翻到线的左侧（视图右缘）。 */
  flipped: boolean;
}

export interface PreparedTimingRows {
  readonly rows: readonly TimingPointRow[];
}

function compareTimingRows(a: TimingPointRow, b: TimingPointRow): number {
  return a.time - b.time || Number(b.uninherited) - Number(a.uninherited);
}

export function prepareTimingRows(rows: readonly TimingPointRow[]): PreparedTimingRows {
  return { rows: [...rows].sort(compareTimingRows) };
}

export interface MarkerLayoutOptions {
  visibleStartMs?: number;
  visibleEndMs?: number;
  leftMarginMs?: number;
  prepared?: PreparedTimingRows;
  toX: (time: number) => number;
  viewW: number;
  measure: (text: string) => number;
}

/** 视图左侧余量（标签可能从左缘外伸进来）。 */
export const LEFT_MARGIN_PX = 120;

export type MarkerRow = keyof typeof MARKER.rowY;

/** 两行在纵向上会不会撞：同一行，或任一方在正中行（正中行跨上下两半）。上行与下行互不相撞。 */
const rowsCollide = (a: MarkerRow, b: MarkerRow) => a === b || a === 'center' || b === 'center';

/**
 * 重叠的一组分上下（组内两条以上）：有红有绿 → 红上绿下；同类 → 按时间先上后下交替（红线等时排前）。
 * 2026-10-09 用户定：同一时间有线重叠就错开显示（红绿 / 绿绿——误加时也能看见两条，用户自己挑删哪条）。
 */
function stackRows(group: readonly { row: TimingPointRow }[]): MarkerRow[] {
  const hasRed = group.some((g) => g.row.uninherited);
  const hasGreen = group.some((g) => !g.row.uninherited);
  if (hasRed && hasGreen) return group.map((g) => (g.row.uninherited ? 'top' : 'bottom'));
  return group.map((_, i) => (i % 2 === 0 ? 'top' : 'bottom'));
}

/**
 * 排布：按 x 升序（等位红线在前）；相距 < stackPx 的连成一组，组内分上下两行，单条在正中一行。
 * 可用宽度 = 到后面第一个「纵向会撞」的标签为止（同一行或正中行；上下两行互不挤）。
 */
export function layoutTimingMarkers(rows: readonly TimingPointRow[], opts: MarkerLayoutOptions): TimingMarker[] {
  const prepared = opts.prepared ?? (opts.visibleStartMs !== undefined || opts.visibleEndMs !== undefined
    ? prepareTimingRows(rows) : undefined);
  const source = prepared?.rows ?? rows;
  const start = (opts.visibleStartMs ?? -Infinity) - (opts.leftMarginMs ?? 0) - 1e-6;
  const end = (opts.visibleEndMs ?? Infinity) + 1e-6;
  const lo = prepared ? firstMatchingIndex(source, row => row.time >= start) : 0;
  const hi = prepared ? firstMatchingIndex(source, row => row.time > end) : source.length;
  const items: { row: TimingPointRow; x: number }[] = [];
  let ordered = !!prepared;
  for (let i = lo; i < hi; i++) {
    const row = source[i];
    const x = opts.toX(row.time);
    if (x >= -LEFT_MARGIN_PX && x <= opts.viewW) {
      if (items.length && x < items[items.length - 1].x) ordered = false;
      items.push({ row, x });
    }
  }
  if (!ordered) items.sort((a, b) => a.x - b.x || compareTimingRows(a.row, b.row));

  const lanes: MarkerRow[] = items.map(() => 'center');
  for (let start = 0, i = 1; i <= items.length; i++) {
    if (i < items.length && items[i].x - items[i - 1].x < MARKER.stackPx) continue;
    if (i - start >= 2) stackRows(items.slice(start, i)).forEach((r, k) => (lanes[start + k] = r));
    start = i;
  }

  const out: TimingMarker[] = [];
  for (let i = 0; i < items.length; i++) {
    const { row, x } = items[i];
    const kind = row.uninherited ? 'red' : 'green';
    const labels = timingMarkerLabels(row);
    const fullW = opts.measure(labels.full) + MARKER.padX * 2;
    const shortW = opts.measure(labels.short) + MARKER.padX * 2;
    let nextX = Number.POSITIVE_INFINITY;
    for (let j = i + 1; j < items.length; j++) {
      if (rowsCollide(lanes[i], lanes[j])) {
        nextX = items[j].x;
        break;
      }
    }
    const avail = Math.min(nextX - x - MARKER.gap, opts.viewW - x);
    let text = labels.full;
    let w = fullW;
    let compact = false;
    if (fullW > avail && nextX !== Number.POSITIVE_INFINITY) {
      if (shortW <= avail) {
        text = labels.short;
        w = shortW;
      } else {
        text = '';
        w = MARKER.compactW;
        compact = true;
      }
    }
    const flipped = x + w > opts.viewW;
    out.push({
      row,
      id: row.id ?? timingMarkerKey(row),
      key: timingMarkerKey(row),
      kind,
      x,
      pillX: flipped ? x - w : x,
      pillY: MARKER.rowY[lanes[i]],
      pillW: w,
      text,
      compact,
      fullText: labels.full,
      fullW,
      flipped,
    });
  }
  return out;
}

export interface MarkerPickOptions {
  /** 静止引线下端 y（命中范围）。 */
  stemBottom: number;
  /** 当前展开（悬停 / 打开）的标签键：按展开后的宽度判定。 */
  expandedKey?: string | null;
}

function pillHit(m: TimingMarker, p: { x: number; y: number }, w: number): boolean {
  const x0 = m.flipped ? m.x - w : m.pillX;
  const pad = MARKER.pillHitPad;
  return p.x >= x0 - pad && p.x <= x0 + w + pad && p.y >= m.pillY - pad && p.y <= m.pillY + MARKER.pillH + pad;
}

/** 命中：展开中的标签优先（按展开宽度）→ 标签 → 引线（±容差，标签下沿到静止引线下端）。 */
export function pickTimingMarker(
  markers: readonly TimingMarker[],
  p: { x: number; y: number },
  opts: MarkerPickOptions,
): TimingMarker | null {
  if (opts.expandedKey) {
    const ex = markers.find(m => m.id === opts.expandedKey) ?? markers.find(m => m.key === opts.expandedKey);
    if (ex && pillHit(ex, p, Math.max(ex.pillW, ex.fullW) + MARKER.caretW)) return ex;
  }
  for (let i = markers.length - 1; i >= 0; i--) {
    if (pillHit(markers[i], p, markers[i].pillW)) return markers[i];
  }
  let best: TimingMarker | null = null;
  let bestD = Infinity;
  for (const m of markers) {
    const top = m.pillY + MARKER.pillH;
    if (p.y < top || p.y > opts.stemBottom) continue;
    const d = Math.abs(p.x - m.x);
    if (d <= MARKER.hitTolPx && d < bestD) {
      best = m;
      bestD = d;
    }
  }
  return best;
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * 标签文字色：静止 = 线色；悬停 → 白（底变亮后保持对比）；打开 → 深色（实心底）。
 * 在 RGB 元组上混合（2026-10-08 线上实测修：原嵌套混色把 rgb() 字符串当十六进制解析出 NaN，画布忽略无效色）。
 */
export function markerInk(colourHex: string, hover: number, active: number): string {
  const base = hexToRgb(colourHex);
  const dark = hexToRgb(COLOURS.markerTextOnSolid);
  const c = base.map((v, i) => {
    const hovered = v + (255 - v) * hover;
    return Math.round(hovered + (dark[i] - hovered) * active);
  });
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/** 悬停动画推进（指数趋近，时间常数 tauMs）：p 朝 target 走 dtMs。 */
export function approachHover(p: number, target: number, dtMs: number, tauMs = 60): number {
  if (dtMs <= 0) return p;
  return target + (p - target) * Math.exp(-dtMs / tauMs);
}
