// 编辑器面板布局（2026-10-08 用户需求）：音效库 / Hitsound / 谱面音效组改为独立卡片——
// 停靠在左右侧栏（同侧上下堆叠，分隔线调比例）、拖出成浮窗（任意拖动 / 改大小）、拖近左右边缘吸附停靠、
// 单独关闭后从「视图」菜单重新打开；时间轴可关波形并调高度（最小留红绿线标签道 + 物件轨）；底栏可自动收起。
// 工具竖排保持固定（用户定），不在此模型内。
// 纯数据模块（零 React 依赖，可 vitest 单测）：状态迁移 / 吸附判定 / 分隔线比例 / 持久化解析。
// 拖动 / 改大小过程中的逐帧位置只改 DOM，松手才派发动作（EditorView 重渲染代价大，见 AGENTS.md 性能约定）。

export type PanelId = 'sounds' | 'hitsound' | 'samples' | 'timing' | 'queue' | 'review';
export const PANEL_IDS: readonly PanelId[] = ['sounds', 'hitsound', 'samples', 'timing', 'queue', 'review'];
export const PANEL_TITLES: Record<PanelId, string> = {
  sounds: '音效库',
  hitsound: 'Hitsound',
  samples: '谱面音效组',
  timing: '时间点',
  queue: '投稿队列',
  review: '审图意见',
};

export type DockSide = 'left' | 'right';
export type PanelPlace = DockSide | 'float';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Size {
  width: number;
  height: number;
}

export interface EditorLayout {
  version: 1;
  /** 停靠的面板（上 → 下）。 */
  docks: Record<DockSide, PanelId[]>;
  /** 浮窗叠放顺序：末尾在最上层。不在 docks / floating 里的面板 = 已关闭。 */
  floating: PanelId[];
  /** 浮窗位置大小（相对编辑区容器；停靠 / 关闭时保留，下次浮出沿用）。 */
  floatRects: Record<PanelId, Rect>;
  /** 同侧堆叠时的高度权重。 */
  weights: Record<PanelId, number>;
  /** 最近一次所在位置（关闭后从「视图」重新打开回到这里）。 */
  last: Record<PanelId, { place: PanelPlace; index: number }>;
  sideWidth: Record<DockSide, number>;
  /** waveform = false 时时间轴只留红绿线标签道 + 物件轨；height 保留，重新打开波形时恢复；volumeLane 控制下方音量条显隐。 */
  timeline: { waveform: boolean; height: number; volumeLane: boolean };
  /** 底栏自动收起：收起时只留细进度条，鼠标靠近底部时浮在编辑区上方展开。 */
  footerAutoHide: boolean;
}

/** 侧栏宽度范围（左栏默认沿用原音效库 224，右栏沿用原 w-64 = 256）。 */
export const SIDE_WIDTH = { min: 200, max: 480 } as const;
/** 浮窗最小尺寸。 */
export const FLOAT_MIN = { w: 220, h: 140 } as const;
/** 停靠堆叠里每块面板的最小高度（分隔线拖不过去）。 */
export const MIN_DOCK_H = 80;
/** 指针离容器左 / 右边缘不超过这么多 px → 吸附到该侧栏。 */
export const SNAP_PX = 48;
/**
 * 时间轴高度（与 timeline/lanes.ts LAYOUT 一致：红绿线标签道 32 + 物件轨 36，中间是波形）。
 * compact = 关波形；minWithWaveform = 开波形时至少留 24px 波形。
 */
export const TIMELINE_HEIGHTS = { full: 124, compact: 32 + 36, minWithWaveform: 32 + 24 + 36, max: 300 } as const;
/** 时间轴下方音量条固定高度，与收起频谱后的紧凑时间轴一致（68px）。 */
export const TIMELINE_VOLUME_LANE_HEIGHT = TIMELINE_HEIGHTS.compact;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const DEFAULT_LAYOUT: EditorLayout = Object.freeze({
  version: 1,
  docks: { left: ['sounds'], right: ['hitsound', 'samples'] },
  floating: [],
  floatRects: {
    sounds: { x: 80, y: 60, w: 300, h: 480 },
    hitsound: { x: 420, y: 60, w: 300, h: 560 },
    samples: { x: 760, y: 60, w: 320, h: 360 },
    timing: { x: 260, y: 70, w: 560, h: 480 },
    queue: { x: 100, y: 80, w: 340, h: 520 },
    review: { x: 460, y: 80, w: 430, h: 520 },
  },
  weights: { sounds: 1, hitsound: 3, samples: 2, timing: 2, queue: 1, review: 1 },
  last: {
    sounds: { place: 'left', index: 0 },
    hitsound: { place: 'right', index: 0 },
    samples: { place: 'right', index: 1 },
    timing: { place: 'float', index: 0 },
    queue: { place: 'float', index: 0 },
    review: { place: 'float', index: 0 },
  },
  sideWidth: { left: 224, right: 256 },
  timeline: { waveform: true, height: TIMELINE_HEIGHTS.full, volumeLane: true },
  footerAutoHide: false,
}) as EditorLayout;

export type LayoutAction =
  | { type: 'open'; id: PanelId }
  | { type: 'close'; id: PanelId }
  | { type: 'toggle'; id: PanelId }
  /** 浮出（停靠 → 浮窗）或移动 / 改大小（已是浮窗）；rect 按容器钳制。 */
  | { type: 'float'; id: PanelId; rect: Rect; container: Size }
  | { type: 'dock'; id: PanelId; side: DockSide; index: number }
  | { type: 'raise'; id: PanelId }
  | { type: 'setWeights'; ids: [PanelId, PanelId]; weights: [number, number] }
  | { type: 'sideWidth'; side: DockSide; width: number }
  | { type: 'timeline'; waveform?: boolean; height?: number; volumeLane?: boolean }
  | { type: 'footerAutoHide'; value: boolean }
  | { type: 'reset' };

/** 面板当前所在：左 / 右侧栏、浮窗或已关闭。 */
export function panelPlace(l: EditorLayout, id: PanelId): PanelPlace | 'closed' {
  if (l.docks.left.includes(id)) return 'left';
  if (l.docks.right.includes(id)) return 'right';
  if (l.floating.includes(id)) return 'float';
  return 'closed';
}

/** 浮窗钳进容器：尺寸 ∈ [最小尺寸（容器更小时取容器）, 容器]，位置不出界。 */
export function clampRect(r: Rect, c: Size): Rect {
  const w = clamp(r.w, Math.min(FLOAT_MIN.w, c.width), c.width);
  const h = clamp(r.h, Math.min(FLOAT_MIN.h, c.height), c.height);
  return {
    x: Math.round(clamp(r.x, 0, c.width - w)),
    y: Math.round(clamp(r.y, 0, c.height - h)),
    w: Math.round(w),
    h: Math.round(h),
  };
}

export interface ResizeEdges {
  l?: boolean;
  r?: boolean;
  t?: boolean;
  b?: boolean;
}

/**
 * 拖浮窗的边 / 角改大小：被拖的边跟着指针走（dx / dy = 指针位移），对边不动；
 * 不小于最小尺寸，被拖的边不出容器。
 */
export function resizeRect(start: Rect, edges: ResizeEdges, dx: number, dy: number, c: Size): Rect {
  let { x, y, w, h } = start;
  if (edges.l) {
    x = clamp(start.x + dx, 0, start.x + start.w - FLOAT_MIN.w);
    w = start.x + start.w - x;
  } else if (edges.r) {
    w = clamp(start.w + dx, FLOAT_MIN.w, c.width - start.x);
  }
  if (edges.t) {
    y = clamp(start.y + dy, 0, start.y + start.h - FLOAT_MIN.h);
    h = start.y + start.h - y;
  } else if (edges.b) {
    h = clamp(start.h + dy, FLOAT_MIN.h, c.height - start.y);
  }
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

export function timelineHeight(l: EditorLayout): number {
  return l.timeline.waveform
    ? clamp(l.timeline.height, TIMELINE_HEIGHTS.minWithWaveform, TIMELINE_HEIGHTS.max)
    : TIMELINE_HEIGHTS.compact;
}

/**
 * 拖时间轴下沿到目标高度 h → 波形开关 + 显示高度：带波形时跟手（钳在范围内）；
 * 拖过「带波形最小值」与「紧凑高度」的中点继续往上缩 = 关波形，只留红绿线标签道 + 物件轨。
 */
export function timelineDrag(h: number): { waveform: boolean; height: number } {
  if (h < (TIMELINE_HEIGHTS.compact + TIMELINE_HEIGHTS.minWithWaveform) / 2) {
    return { waveform: false, height: TIMELINE_HEIGHTS.compact };
  }
  return { waveform: true, height: Math.round(clamp(h, TIMELINE_HEIGHTS.minWithWaveform, TIMELINE_HEIGHTS.max)) };
}

/** 底栏自动收起：指针贴近编辑器底边细条区域（px）时展开，避免悬停/点击上方直播水滴头像误触发。 */
export const FOOTER_REVEAL_PX = 14;
/** 展开后指针离开底栏上沿这么远（px）才收起（留余量，不至于擦边就收）。 */
export const FOOTER_KEEP_PX = 24;

/**
 * 底栏自动收起的展开判定：收起时指针在编辑器横向范围内、离底边 ≤ FOOTER_REVEAL_PX → 展开；
 * 展开时指针仍在底栏上沿往上 FOOTER_KEEP_PX 以内 → 保持，否则收起。
 */
export function footerReveal(
  revealed: boolean,
  pointer: { x: number; y: number },
  geo: { bottom: number; left: number; right: number; panelTop: number },
): boolean {
  if (revealed) return pointer.y >= geo.panelTop - FOOTER_KEEP_PX;
  return pointer.x >= geo.left && pointer.x <= geo.right && pointer.y >= geo.bottom - FOOTER_REVEAL_PX && pointer.y <= geo.bottom;
}

/** 从停靠 / 浮窗里摘掉（不改 last）。 */
function detach(l: EditorLayout, id: PanelId): EditorLayout {
  return {
    ...l,
    docks: { left: l.docks.left.filter((p) => p !== id), right: l.docks.right.filter((p) => p !== id) },
    floating: l.floating.filter((p) => p !== id),
  };
}

function withLast(l: EditorLayout, id: PanelId, place: PanelPlace, index: number): EditorLayout {
  return { ...l, last: { ...l.last, [id]: { place, index } } };
}

function insertDock(l: EditorLayout, id: PanelId, side: DockSide, index: number): EditorLayout {
  const d = detach(l, id);
  const stack = [...d.docks[side]];
  const at = clamp(Math.round(index), 0, stack.length);
  stack.splice(at, 0, id);
  return withLast({ ...d, docks: { ...d.docks, [side]: stack } }, id, side, at);
}

function pushFloat(l: EditorLayout, id: PanelId): EditorLayout {
  const d = detach(l, id);
  return withLast({ ...d, floating: [...d.floating, id] }, id, 'float', 0);
}

export function layoutReducer(l: EditorLayout, a: LayoutAction): EditorLayout {
  switch (a.type) {
    case 'open': {
      const place = panelPlace(l, a.id);
      if (place === 'float') return layoutReducer(l, { type: 'raise', id: a.id });
      if (place !== 'closed') return l;
      const last = l.last[a.id];
      return last.place === 'float' ? pushFloat(l, a.id) : insertDock(l, a.id, last.place, last.index);
    }
    case 'close': {
      const place = panelPlace(l, a.id);
      if (place === 'closed') return l;
      const index = place === 'float' ? 0 : l.docks[place].indexOf(a.id);
      return withLast(detach(l, a.id), a.id, place, index);
    }
    case 'toggle':
      return layoutReducer(l, { type: panelPlace(l, a.id) === 'closed' ? 'open' : 'close', id: a.id });
    case 'float': {
      const moved = pushFloat(l, a.id);
      return { ...moved, floatRects: { ...moved.floatRects, [a.id]: clampRect(a.rect, a.container) } };
    }
    case 'dock':
      return insertDock(l, a.id, a.side, a.index);
    case 'raise':
      if (!l.floating.includes(a.id) || l.floating.at(-1) === a.id) return l;
      return { ...l, floating: [...l.floating.filter((p) => p !== a.id), a.id] };
    case 'setWeights': {
      const [wa, wb] = a.weights;
      if (!(wa > 0 && wb > 0)) return l;
      return { ...l, weights: { ...l.weights, [a.ids[0]]: wa, [a.ids[1]]: wb } };
    }
    case 'sideWidth':
      return {
        ...l,
        sideWidth: { ...l.sideWidth, [a.side]: Math.round(clamp(a.width, SIDE_WIDTH.min, SIDE_WIDTH.max)) },
      };
    case 'timeline':
      return {
        ...l,
        timeline: {
          waveform: a.waveform ?? l.timeline.waveform,
          height:
            a.height === undefined
              ? l.timeline.height
              : Math.round(clamp(a.height, TIMELINE_HEIGHTS.minWithWaveform, TIMELINE_HEIGHTS.max)),
          volumeLane: a.volumeLane ?? l.timeline.volumeLane,
        },
      };
    case 'footerAutoHide':
      return l.footerAutoHide === a.value ? l : { ...l, footerAutoHide: a.value };
    case 'reset':
      return DEFAULT_LAYOUT;
  }
}

export interface StackItem {
  id: PanelId;
  /** 相对容器的上下边（px）。 */
  top: number;
  bottom: number;
}

/**
 * 吸附判定：指针离容器左 / 右边缘 ≤ threshold → 该侧栏；插入位置 = 中线在指针之上的已停靠面板数。
 * 坐标都相对编辑区容器。
 */
export function snapTarget(
  pointer: { x: number; y: number },
  container: Size,
  stacks: Record<DockSide, readonly StackItem[]>,
  threshold: number = SNAP_PX,
): { side: DockSide; index: number } | null {
  const side: DockSide | null =
    pointer.x <= threshold ? 'left' : pointer.x >= container.width - threshold ? 'right' : null;
  if (!side) return null;
  const index = stacks[side].filter((s) => (s.top + s.bottom) / 2 < pointer.y).length;
  return { side, index };
}

/** 相邻两块停靠面板之间的分隔线拖动 delta px → 新权重（总和不变；两块都不小于 minHeight）。 */
export function dividerWeights(opts: {
  weights: [number, number];
  heights: [number, number];
  delta: number;
  minHeight?: number;
}): [number, number] {
  const [wa, wb] = opts.weights;
  const [ha, hb] = opts.heights;
  const total = ha + hb;
  const min = Math.min(opts.minHeight ?? MIN_DOCK_H, total / 2);
  const nextA = clamp(ha + opts.delta, min, total - min);
  const sum = wa + wb;
  const a = total > 0 ? (nextA / total) * sum : wa;
  return [a, sum - a];
}

/** 归一化同侧停靠面板的 flex-grow：单面板恒为 1，多面板总和至少为 1，避免只剩 1 块且权重 <1 时无法撑满高度。 */
export function dockFlexWeights(ids: readonly PanelId[], weightOf: (id: PanelId) => number): number[] {
  if (ids.length === 0) return [];
  if (ids.length === 1) return [1];
  const weights = ids.map((id) => {
    const w = weightOf(id);
    return Number.isFinite(w) && w > 0 ? w : 1;
  });
  const sum = weights.reduce((acc, w) => acc + w, 0);
  if (sum >= 1) return weights;
  return weights.map((w) => w / sum);
}

// ---- 持久化 ----

export const LAYOUT_STORAGE_KEY = 'osl-editor-layout';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPanel = (v: unknown): v is PanelId => typeof v === 'string' && (PANEL_IDS as readonly string[]).includes(v);

function parseRect(v: unknown, dflt: Rect): Rect {
  if (!isObj(v) || !isNum(v.x) || !isNum(v.y) || !isNum(v.w) || !isNum(v.h) || v.w <= 0 || v.h <= 0) return dflt;
  return { x: v.x, y: v.y, w: v.w, h: v.h };
}

/** localStorage 里的布局 → 合法布局（坏字段逐项回默认；版本不符 / 非对象 → 整体默认）。 */
export function parseLayout(raw: unknown): EditorLayout {
  if (!isObj(raw) || raw.version !== 1) return DEFAULT_LAYOUT;
  const seen = new Set<PanelId>();
  const take = (v: unknown): PanelId[] =>
    (Array.isArray(v) ? v : []).filter((p): p is PanelId => {
      if (!isPanel(p) || seen.has(p)) return false;
      seen.add(p);
      return true;
    });
  const docksRaw = isObj(raw.docks) ? raw.docks : {};
  const docks = { left: take(docksRaw.left), right: take(docksRaw.right) };
  const floating = take(raw.floating);

  const pick = <T>(src: unknown, fn: (v: unknown, d: T, id: PanelId) => T, dflt: Record<PanelId, T>) =>
    Object.fromEntries(PANEL_IDS.map((id) => [id, fn(isObj(src) ? src[id] : undefined, dflt[id], id)])) as Record<
      PanelId,
      T
    >;

  const sideRaw = isObj(raw.sideWidth) ? raw.sideWidth : {};
  const side = (s: DockSide) =>
    isNum(sideRaw[s]) ? Math.round(clamp(sideRaw[s], SIDE_WIDTH.min, SIDE_WIDTH.max)) : DEFAULT_LAYOUT.sideWidth[s];
  const tl = isObj(raw.timeline) ? raw.timeline : {};

  return {
    version: 1,
    docks,
    floating,
    floatRects: pick(raw.floatRects, parseRect, DEFAULT_LAYOUT.floatRects),
    weights: pick(raw.weights, (v, d) => (isNum(v) && v > 0 ? v : d), DEFAULT_LAYOUT.weights),
    last: pick(
      raw.last,
      (v, d) =>
        isObj(v) && (v.place === 'left' || v.place === 'right' || v.place === 'float') && isNum(v.index) && v.index >= 0
          ? { place: v.place, index: Math.round(v.index) }
          : d,
      DEFAULT_LAYOUT.last,
    ),
    sideWidth: { left: side('left'), right: side('right') },
    timeline: {
      waveform: typeof tl.waveform === 'boolean' ? tl.waveform : DEFAULT_LAYOUT.timeline.waveform,
      height: isNum(tl.height)
        ? Math.round(clamp(tl.height, TIMELINE_HEIGHTS.minWithWaveform, TIMELINE_HEIGHTS.max))
        : DEFAULT_LAYOUT.timeline.height,
      volumeLane: typeof tl.volumeLane === 'boolean' ? tl.volumeLane : DEFAULT_LAYOUT.timeline.volumeLane,
    },
    footerAutoHide: typeof raw.footerAutoHide === 'boolean' ? raw.footerAutoHide : DEFAULT_LAYOUT.footerAutoHide,
  };
}

export function loadLayout(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): EditorLayout {
  try {
    const raw = storage?.getItem(LAYOUT_STORAGE_KEY);
    return raw ? parseLayout(JSON.parse(raw)) : DEFAULT_LAYOUT;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function saveLayout(l: EditorLayout, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(l));
  } catch {
    /* 隐私模式 / 配额满：布局只在本次会话有效 */
  }
}
