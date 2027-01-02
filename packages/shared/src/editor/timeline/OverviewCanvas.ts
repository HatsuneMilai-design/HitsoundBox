// 整曲全览轴（2026-10-06 底部单行整合，stable 底栏风格）：kiai 黄带 / break 灰带 /
// 红绿线竖标 + ppy 风格标准书签蓝线 + 播放头位置标记 + 详细时间轴可见窗指示。
// 交互：pointerdown = 按比例 seek 并进入拖动；拖动 = 连续 seek（拖动中暂停、
// 松手按原状态恢复——复用 TimelineCanvas scrub 的既有模式）；x ↔ time 比例映射
// 为纯函数 overviewMapping.ts（边界 clamp / 无音轨按内容长度 / 零长度防御）。
// 滚轮不自带监听——编辑器根的全局滚轮统一调时间（上滚=往前，下滚=往后）。

import type { EditorClockLike } from '../core/editorClock';
import { effectiveCanvasDpr, minCanvasFrameIntervalMs } from '../core/renderBudget';
import { FrameGate } from '../core/frameGate';
import type { EditorDerivedState } from '../playfield/derivedState';
import { COLOURS, kiaiIntervals } from './lanes';
import { formatTime } from '../core/formatTime';
import { overviewTimeToX, overviewXToTime, resolveOverviewLength } from './overviewMapping';
import type { TimelineViewport } from './viewport';
import { drawRangeHighlights, type RangeHighlight } from './rangeHighlights';
import { drawOverviewLiveOverlay, type LiveCanvasOverlaySource } from '../live/liveCanvasOverlay';
import { acquireActiveDragCursor } from '../../lib/customCursors';

export interface OverviewCanvasOptions {
  getRangeHighlights?: () => readonly RangeHighlight[];
  derived: EditorDerivedState;
  clock: EditorClockLike;
  /** 音轨长度（ms；player.durationMs）。 */
  getTrackLength: () => number;
  /** 详细时间轴视口（可选；画可见窗指示）。 */
  viewport?: TimelineViewport | null;
  /** seek 后回调（EditorView 同步时间显示；scrub 每帧触发）。 */
  onScrub?: (timeMs: number) => void;
  /** 协同直播画布覆盖层数据源（成员当前时间标线）。 */
  getLiveOverlay?: () => LiveCanvasOverlaySource | null;
  /** 用户主动点击/拖动全览条（用于自动打断直播跟随）。 */
  onUserScrub?: () => void;
  /** Keep-Alive 视图是否处于当前可见编辑页（不可见时跳过绘制）。 */
  isActive?: () => boolean;
}

const IDLE_AFTER_MS = 300;

function hashBookmarks(bookmarks: readonly number[]): number {
  let h = bookmarks.length;
  for (let i = 0; i < bookmarks.length; i++) {
    h = (h * 31 + Math.round(bookmarks[i])) | 0;
  }
  return h;
}

function rangeHighlightsSignature(items: readonly RangeHighlight[] | undefined): string {
  if (!items || items.length === 0) return '';
  let sig = String(items.length);
  for (let i = 0; i < items.length; i++) {
    const r = items[i];
    sig += `:${r.start}-${r.end}`;
  }
  return sig;
}

interface OverviewDrag {
  moved: boolean;
  wasPlaying: boolean;
}

export class OverviewCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly options: OverviewCanvasOptions;
  private readonly resizeObserver: ResizeObserver;
  private readonly unsubscribers: Array<() => void> = [];
  private rafId: number | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastActiveAt = 0;
  private bookmarkCache: { revision: number; length: number; hash: number } | null = null;
  private disposed = false;
  private renderErrorLogged = false;
  private drag: OverviewDrag | null = null;
  private resolvedLength = 0;
  private releaseDragCursor: (() => void) | null = null;
  private staticCanvas: HTMLCanvasElement | null = null;
  private staticKey = '';
  private lastAriaLength = -1;
  private lastAriaPos = -1;
  private lastAriaWriteAt = -Infinity;
  /** 空闲跳帧（2026-10-10）：画面输入不变就不重画。 */
  private readonly gate = new FrameGate(2500);

  constructor(container: HTMLElement, options: OverviewCanvasOptions) {
    this.options = options;

    this.canvas = document.createElement('canvas');
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.display = 'block';
    this.canvas.style.touchAction = 'none';
    this.canvas.dataset.testid = 'overview-canvas';
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('role', 'slider');
    this.canvas.setAttribute('aria-label', '整曲全览播放位置');
    this.canvas.setAttribute('aria-valuemin', '0');
    this.canvas.addEventListener('keydown', this.onKeyDown);
    container.appendChild(this.canvas);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('lostpointercapture', this.onPointerUp);
    this.canvas.addEventListener('pointerleave', this.onPointerLeave);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }

    const wake = () => this.invalidate();
    if (typeof options.clock.subscribe === 'function') this.unsubscribers.push(options.clock.subscribe(wake));
    if (typeof options.viewport?.subscribe === 'function') this.unsubscribers.push(options.viewport.subscribe(() => this.scheduleFrame()));
    if (typeof options.derived.subscribe === 'function') this.unsubscribers.push(options.derived.subscribe(wake));

    this.scheduleFrame();
  }

  invalidate(): void {
    this.gate.invalidate();
    this.lastActiveAt = performance.now();
    this.scheduleFrame();
  }

  private clearIdlePoll(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private scheduleIdlePoll(): void {
    if (this.disposed || this.rafId !== null || this.idleTimer !== null) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.scheduleFrame();
    }, 150);
  }

  private scheduleFrame(): void {
    this.clearIdlePoll();
    if (this.disposed || this.rafId !== null || this.options.isActive?.() === false) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    this.rafId = requestAnimationFrame(() => this.frame());
  }

  private onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    if (document.hidden) {
      this.clearIdlePoll();
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    } else {
      this.invalidate();
    }
  };

  dispose(): void {
    this.disposed = true;
    this.clearIdlePoll();
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.releaseDragCursor?.();
    this.releaseDragCursor = null;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver.disconnect();
    this.staticCanvas = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('keydown', this.onKeyDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('lostpointercapture', this.onPointerUp);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.canvas.remove();
  }

  private resize(): void {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const dpr = effectiveCanvasDpr('overview', window.devicePixelRatio || 1, typeof document !== 'undefined' ? document : null);
    this.lastDpr = dpr;
    this.canvas.width = Math.max(1, Math.round(parent.clientWidth * dpr));
    this.canvas.height = Math.max(1, Math.round(parent.clientHeight * dpr));
    this.invalidate();
  }

  /** 书签也属于全览内容；无音轨或物件之后的标准书签仍保留准确时间比例。 */
  private length(): number {
    return resolveOverviewLength(this.options.getTrackLength(), this.options.derived.maxEndTime, this.options.derived.beatmap.data.editor.bookmarks);
  }

  private localX(e: PointerEvent): number {
    return e.clientX - this.canvas.getBoundingClientRect().left;
  }

  // ---- 交互（点击/拖动 = 按位置比例 seek）----

  private seekAtX(x: number): void {
    const t = overviewXToTime(x, this.length(), this.canvas.clientWidth || 1);
    this.options.clock.seek(t);
    this.options.onScrub?.(this.options.clock.currentTime);
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    this.invalidate();
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const length = this.length();
    if (length <= 0) return;
    const current = this.options.clock.currentTime;
    const targets: Record<string, number> = {
      ArrowLeft: current - 1000, ArrowDown: current - 1000,
      ArrowRight: current + 1000, ArrowUp: current + 1000,
      PageDown: current - 10000, PageUp: current + 10000,
      Home: 0, End: length,
    };
    const target = targets[event.key];
    if (typeof target !== 'number') return;
    event.preventDefault();
    event.stopPropagation();
    this.options.onUserScrub?.();
    this.options.clock.seek(Math.min(length, Math.max(0, target)));
    this.options.onScrub?.(this.options.clock.currentTime);
  };

  private setCanvasCursor(cursor: string): void {
    this.canvas.style.cursor = cursor;
    if (cursor === 'default') {
      delete this.canvas.dataset.hsbCursor;
    } else {
      this.canvas.dataset.hsbCursor = cursor;
    }
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.invalidate();
    if (e.button !== 0) return;
    this.resolvedLength = this.length();
    if (this.resolvedLength <= 0) return; // 零长度防御：无内容不可交互
    e.preventDefault?.();
    if (typeof document !== 'undefined') {
      const active = document.activeElement as HTMLElement | null;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)) {
        active.blur?.();
      }
    }
    const sel = typeof window !== 'undefined' ? window.getSelection?.() : null;
    if (sel && !sel.isCollapsed) sel.removeAllRanges?.();
    this.options.onUserScrub?.();
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // 合成事件的 pointerId 可能不支持 capture；不影响后续监听。
    }
    // scrub 既有模式：记录播放状态 → 暂停 → 拖动连续 seek → 松手按原状态恢复。
    this.drag = { moved: false, wasPlaying: this.options.clock.isPlaying };
    this.setCanvasCursor('ew-resize');
    this.releaseDragCursor?.();
    this.releaseDragCursor = acquireActiveDragCursor('ew-resize');
    this.options.clock.pause();
    this.seekAtX(this.localX(e));
  };

  private onPointerMove = (e: PointerEvent): void => {
    const drag = this.drag;
    if (!drag) return;
    drag.moved = true;
    this.seekAtX(this.localX(e));
  };

  private onPointerUp = (): void => {
    const drag = this.drag;
    this.drag = null;
    this.releaseDragCursor?.();
    this.releaseDragCursor = null;
    if (!drag) return;
    this.setCanvasCursor('default');
    this.lastAriaWriteAt = -Infinity;
    this.gate.invalidate();
    if (drag.wasPlaying) this.options.clock.play();
  };

  private onPointerLeave = (): void => {
    if (!this.drag) this.setCanvasCursor('default');
  };

  private lastDpr = 1;

  // ---- 渲染 ----

  private frame(): void {
    this.rafId = null;
    if (this.disposed) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (this.options.isActive?.() === false) return;
    const now = performance.now();
    let activeFrame = false;
    let liveAnimating = false;
    try {
      this.resolvedLength = this.length();
      const overlay = this.options.getLiveOverlay?.();
      liveAnimating = overlay?.active ? overlay.tick(now) : false;
      const liveKey = overlay?.active ? 'live:' + (liveAnimating ? now : overlay.version) : '';
      const decision = this.gate.evaluate(this.frameSignature(liveKey), now, this.drag ? 0 : minCanvasFrameIntervalMs('overview'));
      activeFrame = decision !== 'idle';
      if (decision === 'draw') this.render();
      this.renderErrorLogged = false;
    } catch (err) {
      if (!this.renderErrorLogged) {
        this.renderErrorLogged = true;
        console.error('[OverviewCanvas] render failed', err);
      }
    }
    if (activeFrame || this.options.clock.isPlaying || this.options.clock.seekAnimating || this.drag !== null || liveAnimating) this.lastActiveAt = now;
    if (now - this.lastActiveAt < IDLE_AFTER_MS) this.scheduleFrame();
    else this.scheduleIdlePoll();
  }

  private bookmarkHash(): number {
    const { revision, beatmap } = this.options.derived;
    const { bookmarks } = beatmap.data.editor;
    if (!this.bookmarkCache || this.bookmarkCache.revision !== revision || this.bookmarkCache.length !== bookmarks.length) {
      this.bookmarkCache = { revision, length: bookmarks.length, hash: hashBookmarks(bookmarks) };
    }
    return this.bookmarkCache.hash;
  }

  /** 影响画面的全部输入（空闲跳帧签名）：尺寸、长度、谱面数据版本、可见窗、播放头。 */
  private frameSignature(liveKey: string): string {
    const viewport = this.options.viewport;
    return [
      this.canvas.width,
      this.canvas.height,
      effectiveCanvasDpr('overview', window.devicePixelRatio || 1, typeof document !== 'undefined' ? document : null),
      this.resolvedLength,
      this.options.derived.revision,
      rangeHighlightsSignature(this.options.getRangeHighlights?.()),
      viewport ? `${viewport.visibleStart},${viewport.visibleEnd}` : '',
      this.options.clock.currentTime,
      this.bookmarkHash(),
      liveKey,
    ].join('|');
  }

  private syncAriaAttributes(length: number, position: number): void {
    const roundedLen = Math.round(length);
    if (roundedLen !== this.lastAriaLength) {
      this.lastAriaLength = roundedLen;
      this.canvas.setAttribute('aria-disabled', String(length <= 0));
      this.canvas.setAttribute('aria-valuemax', String(roundedLen));
    }
    const roundedPos = Math.round(position);
    const now = performance.now();
    const shouldWritePos =
      roundedPos !== this.lastAriaPos &&
      (!this.options.clock.isPlaying || now - this.lastAriaWriteAt >= 1000);
    if (shouldWritePos) {
      this.lastAriaPos = roundedPos;
      this.lastAriaWriteAt = now;
      this.canvas.setAttribute('aria-valuenow', String(roundedPos));
      this.canvas.setAttribute('aria-valuetext', formatTime(position));
    }
  }

  private drawStaticLayers(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    length: number,
  ): void {
    const beatmap = this.options.derived.beatmap;
    const toX = (t: number) => overviewTimeToX(t, length, w);

    ctx.fillStyle = COLOURS.waveformPlaceholder;
    ctx.fillRect(0, 0, w, h);

    // break 灰带 / kiai 黄带（与详细时间轴同色）。
    for (const b of beatmap.data.events.breaks) {
      const x0 = toX(b.start);
      const x1 = toX(b.end);
      if (x1 <= 0 || x0 >= w) continue;
      ctx.fillStyle = COLOURS.breakBand;
      ctx.fillRect(x0, 0, Math.max(1, x1 - x0), h);
    }
    for (const k of kiaiIntervals(beatmap.controlPoints.rows, 0, length)) {
      const x0 = toX(k.start);
      const x1 = toX(k.end);
      if (x1 <= 0 || x0 >= w) continue;
      ctx.fillStyle = COLOURS.kiaiBand;
      ctx.fillRect(x0, 0, Math.max(1, x1 - x0), h);
    }

    // 批量绘制红绿线竖标（红线上半、绿线下半）。
    const rows = beatmap.controlPoints.rows;
    ctx.strokeStyle = COLOURS.redLine;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row.uninherited || row.time < 0 || row.time > length) continue;
      const x = toX(row.time);
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h / 2);
    }
    ctx.stroke();

    ctx.strokeStyle = COLOURS.greenLine;
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.uninherited || row.time < 0 || row.time > length) continue;
      const x = toX(row.time);
      ctx.moveTo(x, h / 2);
      ctx.lineTo(x, h);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    this.drawBookmarks(ctx, toX, w, h);
  }

  private ensureStaticCanvas(
    w: number,
    h: number,
    dpr: number,
    length: number,
  ): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const bmHash = this.bookmarkHash();
    const key = `${this.canvas.width}|${this.canvas.height}|${dpr}|${length}|${this.options.derived.revision}|${bmHash}`;
    if (this.staticCanvas && this.staticKey === key) return this.staticCanvas;

    const canvas = this.staticCanvas ?? document.createElement('canvas');
    if (canvas.width !== this.canvas.width) canvas.width = this.canvas.width;
    if (canvas.height !== this.canvas.height) canvas.height = this.canvas.height;
    const sctx = canvas.getContext('2d');
    if (!sctx) return null;
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sctx.clearRect(0, 0, w, h);
    this.drawStaticLayers(sctx, w, h, length);
    this.staticCanvas = canvas;
    this.staticKey = key;
    return canvas;
  }

  private render(): void {
    const dpr = effectiveCanvasDpr('overview', window.devicePixelRatio || 1, typeof document !== 'undefined' ? document : null);
    if (dpr !== this.lastDpr) {
      this.lastDpr = dpr;
      this.resize();
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const length = this.resolvedLength;
    const position = Math.min(length, Math.max(0, this.options.clock.currentTime));
    this.syncAriaAttributes(length, position);

    if (length <= 0) {
      ctx.fillStyle = COLOURS.waveformPlaceholder;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#4b476a';
      ctx.font = '11px "Trebuchet MS", "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('整曲全览（导入 .osz 后显示红绿线）', w / 2, h / 2);
      return;
    }

    const staticLayer = this.ensureStaticCanvas(w, h, dpr, length);
    if (staticLayer) {
      ctx.drawImage(staticLayer, 0, 0, w, h);
    } else {
      this.drawStaticLayers(ctx, w, h, length);
    }

    const toX = (t: number) => overviewTimeToX(t, length, w);
    drawRangeHighlights(ctx, this.options.getRangeHighlights?.() ?? [], toX, w, h);

    const liveOverlay = this.options.getLiveOverlay?.() ?? null;
    if (liveOverlay?.active) {
      drawOverviewLiveOverlay(ctx, liveOverlay, toX, w, h, performance.now());
    }

    // 详细时间轴可见窗指示（白色细框）。
    const viewport = this.options.viewport;
    if (viewport) {
      const x0 = toX(viewport.visibleStart);
      const x1 = toX(viewport.visibleEnd);
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.max(0, x0), 0.5, Math.max(2, x1 - x0), h - 1);
    }

    // 播放头位置标记（白线 + 顶部三角，与详细时间轴同风格）。
    const px = toX(this.options.clock.currentTime);
    ctx.strokeStyle = COLOURS.playhead;
    ctx.lineWidth = 1.5;
    ctx.globalAlpha = 0.95;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = COLOURS.playhead;
    ctx.beginPath();
    ctx.moveTo(px - 5, 0);
    ctx.lineTo(px + 5, 0);
    ctx.lineTo(px, 7);
    ctx.closePath();
    ctx.fill();
  }

  private drawBookmarks(ctx: CanvasRenderingContext2D, toX: (t: number) => number, width: number, height: number): void {
    const times = this.options.derived.beatmap.data.editor.bookmarks;
    if (times.length === 0) return;
    ctx.strokeStyle = COLOURS.bookmark;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const time of times) {
      if (!Number.isFinite(time)) continue;
      const x = toX(time);
      if (!Number.isFinite(x) || x < 0 || x > width) continue;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}
