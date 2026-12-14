// 固定行高列表的虚拟化窗口（2026-10-08 性能整改）：只渲染可见行 + 上下预留（overscan），
// 其余用上下占位撑出滚动高度。音效库面板 2442 条时 DOM 2.4 万节点 → 数百，编辑器每次重渲染
// 从 130ms+ 降到几毫秒。

/** 视口高度未知（首帧尚未测量）时按此高度先渲染一屏，避免空白闪烁。 */
const FALLBACK_VIEWPORT_PX = 600;

export interface VirtualWindow {
  /** 渲染区间 [start, end)。 */
  start: number;
  end: number;
  /** 上 / 下占位高度（px）。 */
  padTop: number;
  padBottom: number;
}

export function computeVirtualWindow(p: {
  scrollTop: number;
  viewportHeight: number;
  rowHeight: number;
  count: number;
  overscan?: number;
}): VirtualWindow {
  const { rowHeight, count } = p;
  const overscan = p.overscan ?? 8;
  if (count <= 0 || rowHeight <= 0) return { start: 0, end: 0, padTop: 0, padBottom: 0 };
  const viewport = p.viewportHeight > 0 ? p.viewportHeight : FALLBACK_VIEWPORT_PX;
  const maxScroll = Math.max(0, count * rowHeight - viewport);
  const scrollTop = Math.min(Math.max(0, p.scrollTop), maxScroll);
  const first = Math.floor(scrollTop / rowHeight);
  const last = Math.ceil((scrollTop + viewport) / rowHeight);
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, last + overscan);
  return { start, end, padTop: start * rowHeight, padBottom: (count - end) * rowHeight };
}

export interface RowOffsets {
  offsets: number[];
  totalHeight: number;
}

/** 预计算变高列表的前缀和偏移表，供二分查找 O(log N) 定位可见窗口。 */
export function buildRowOffsets(heights: readonly number[]): RowOffsets {
  const offsets = new Array<number>(heights.length + 1);
  offsets[0] = 0;
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i];
    offsets[i + 1] = offsets[i] + (Number.isFinite(h) && h > 0 ? h : 0);
  }
  return { offsets, totalHeight: offsets[heights.length] };
}

export function computeVariableVirtualWindow(p: {
  scrollTop: number;
  viewportHeight: number;
  offsets: readonly number[];
  totalHeight: number;
  overscan?: number;
}): VirtualWindow {
  const { offsets, totalHeight } = p;
  const count = offsets.length - 1;
  const overscan = p.overscan ?? 8;
  if (count <= 0 || totalHeight <= 0) return { start: 0, end: 0, padTop: 0, padBottom: 0 };
  const viewport = p.viewportHeight > 0 ? p.viewportHeight : FALLBACK_VIEWPORT_PX;
  const maxScroll = Math.max(0, totalHeight - viewport);
  const scrollTop = Math.min(Math.max(0, p.scrollTop), maxScroll);

  // 首个下边界超过 scrollTop 的行
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1] > scrollTop) hi = mid;
    else lo = mid + 1;
  }
  const first = lo;

  // 首个上边界到达 scrollTop + viewport 的行（至少包含 first + 1）
  const bottom = scrollTop + viewport;
  lo = first;
  hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] >= bottom) hi = mid;
    else lo = mid + 1;
  }
  const last = Math.max(first + 1, Math.min(count, lo));

  const start = Math.max(0, first - overscan);
  const end = Math.min(count, last + overscan);
  return {
    start,
    end,
    padTop: offsets[start],
    padBottom: Math.max(0, totalHeight - offsets[end]),
  };
}
