// 红 / 绿线浮窗的定位与锚点（2026-10-08 点击弹出；纯函数 + 小型订阅仓库，组件在 TimingPointPopover.tsx）：
// 箭头正对线、浮窗夹在视口内；时间轴每帧上报锚点（变化 < 0.5px 不通知），浮窗跟着线走。

/** 浮窗宽（px；与 className w-64 一致）。 */
export const POPOVER_W = 256;
/** 箭头离浮窗左缘的默认偏移（px）。 */
const ARROW_INSET = 20;
/** 浮窗离视口两侧的最小距离（px）。 */
const EDGE_MARGIN = 8;
/** 箭头离浮窗两侧的最小距离（圆角内）。 */
const ARROW_EDGE = 10;

export interface PopoverPlacement {
  left: number;
  /** 箭头中心离浮窗左缘（px）。 */
  arrowX: number;
  /** 线在时间轴可见范围内且箭头落在浮窗宽度内。 */
  arrowVisible: boolean;
}

/**
 * 浮窗水平位置：箭头正对线（anchorX，视口坐标）；浮窗夹在视口内；
 * 线滚出时间轴可见范围（minX..maxX）→ 隐藏箭头、浮窗停在边上。
 */
export function placeTimingPopover(anchorX: number, bounds: { minX: number; maxX: number; viewW: number }): PopoverPlacement {
  const maxLeft = Math.max(EDGE_MARGIN, bounds.viewW - POPOVER_W - EDGE_MARGIN);
  const left = Math.min(maxLeft, Math.max(EDGE_MARGIN, anchorX - ARROW_INSET));
  const arrowX = anchorX - left;
  const arrowVisible =
    anchorX >= bounds.minX && anchorX <= bounds.maxX && arrowX >= ARROW_EDGE && arrowX <= POPOVER_W - ARROW_EDGE;
  return { left, arrowX, arrowVisible };
}

/** 浮窗锚点（视口坐标）：线 x、控制条下沿、时间轴可见左右界。 */
export interface TimingPopoverAnchor {
  x: number;
  top: number;
  minX: number;
  maxX: number;
}

export interface TimingAnchorStore {
  get(): TimingPopoverAnchor | null;
  /** 变化 < 0.5px 不通知（时间轴每帧上报）。 */
  set(anchor: TimingPopoverAnchor | null): void;
  subscribe(listener: () => void): () => void;
}

export function createTimingAnchorStore(): TimingAnchorStore {
  let cur: TimingPopoverAnchor | null = null;
  const listeners = new Set<() => void>();
  const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
  return {
    get: () => cur,
    set(next) {
      if (cur === next) return;
      if (cur && next && near(cur.x, next.x) && near(cur.top, next.top) && near(cur.minX, next.minX) && near(cur.maxX, next.maxX))
        return;
      cur = next;
      for (const l of listeners) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
