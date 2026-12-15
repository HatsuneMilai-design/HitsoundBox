// 时间轴视口：time↔px 映射、缩放（锚点=鼠标）、滚动 clamp、播放头居中。
// 可见时长范围对齐 lazer Timeline.cs：500ms（最大缩放）–10000ms（最小缩放），默认 6000ms。
// 持久化语义：timelineZoom = 6000/visibleMs（lazer 的 TimelineZoom 相对默认缩放）。

/** 最大缩放（可见 500ms）。 */
export const MIN_VISIBLE_MS = 500;
/** 最小缩放（可见 10000ms）。 */
export const MAX_VISIBLE_MS = 10000;
/** 默认缩放（可见 6000ms）。 */
export const DEFAULT_VISIBLE_MS = 6000;

export function clampVisibleMs(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_VISIBLE_MS;
  return Math.min(MAX_VISIBLE_MS, Math.max(MIN_VISIBLE_MS, ms));
}

/** timelineZoom → visibleMs；zoom≤0 或非法回退默认（lazer：TimelineZoom==0 → 1×）。 */
export function zoomToVisibleMs(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return DEFAULT_VISIBLE_MS;
  return clampVisibleMs(DEFAULT_VISIBLE_MS / zoom);
}

export function visibleMsToZoom(visibleMs: number): number {
  return DEFAULT_VISIBLE_MS / clampVisibleMs(visibleMs);
}

export class TimelineViewport {
  private width = 1;
  private visibleMs = DEFAULT_VISIBLE_MS;
  private center = 0;
  private contentStart = 0;
  private contentEnd = 0;
  private listeners = new Set<() => void>();

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  get pxPerMs(): number {
    return this.width / this.visibleMs;
  }

  get viewWidth(): number {
    return this.width;
  }

  get visibleDuration(): number {
    return this.visibleMs;
  }

  get centerTime(): number {
    return this.center;
  }

  get visibleStart(): number {
    return this.center - this.visibleMs / 2;
  }

  get visibleEnd(): number {
    return this.center + this.visibleMs / 2;
  }

  setWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.width) return;
    this.width = next;
    this.emit();
  }

  /** 播放头固定居中公式：内容偏移 contentX = width/2 − time×pxPerMs。 */
  contentX(time: number): number {
    return this.width / 2 - time * this.pxPerMs;
  }

  timeToX(time: number): number {
    return this.width / 2 + (time - this.center) * this.pxPerMs;
  }

  xToTime(x: number): number {
    return this.center + (x - this.width / 2) / this.pxPerMs;
  }

  /** 设置可见时长（clamp 到 [500,10000]），缩放锚点 = anchorX（锚点时间保持不动）。 */
  setVisibleMs(ms: number, anchorX: number = this.width / 2): void {
    const next = clampVisibleMs(ms);
    if (next === this.visibleMs) return;
    const anchorTime = this.xToTime(anchorX);
    this.visibleMs = next;
    this.center = anchorTime - (anchorX - this.width / 2) / this.pxPerMs;
    this.clampCenter();
    this.emit();
  }

  /** factor>1 放大（可见时长 ÷factor）。 */
  zoomBy(factor: number, anchorX: number = this.width / 2): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    this.setVisibleMs(this.visibleMs / factor, anchorX);
  }

  /** 谱面内容范围（滚动 clamp 基准，±1 屏余量）。 */
  setContentRange(start: number, end: number): void {
    const nextStart = Math.min(start, end);
    const nextEnd = Math.max(start, end);
    const prevCenter = this.center;
    this.contentStart = nextStart;
    this.contentEnd = nextEnd;
    this.clampCenter();
    if (this.center !== prevCenter) this.emit();
  }

  setCenterTime(time: number): void {
    const prev = this.center;
    this.center = time;
    this.clampCenter();
    if (this.center !== prev) this.emit();
  }

  /** 当前时间对准固定中央标记；时间边界由时钟决定，无音轨自由播放也能继续跟随。 */
  followTime(time: number): void {
    if (Number.isFinite(time) && time !== this.center) {
      this.center = time;
      this.emit();
    }
  }

  /** 滚轮滚动（像素增量）。 */
  scrollBy(deltaPx: number): void {
    this.setCenterTime(this.center + deltaPx / this.pxPerMs);
  }

  /** 从 beatmap.editor.timelineZoom 恢复缩放。 */
  loadTimelineZoom(settings: { timelineZoom: number }): void {
    this.setVisibleMs(zoomToVisibleMs(settings.timelineZoom));
  }

  /** 把当前缩放写回 beatmap.editor.timelineZoom（zoom = 6000/visibleMs）。 */
  saveTimelineZoom(settings: { timelineZoom: number }): void {
    settings.timelineZoom = visibleMsToZoom(this.visibleMs);
  }

  /** 滚动范围：不滚出谱面范围 ±1 屏余量（窗口之外最多再看一屏空白）。 */
  private clampCenter(): void {
    const half = this.visibleMs / 2;
    const min = this.contentStart - half;
    const max = this.contentEnd + half;
    this.center = Math.min(max, Math.max(min, this.center));
  }
}
