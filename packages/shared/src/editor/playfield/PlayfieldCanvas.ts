// 游玩区 canvas：生命周期（挂载/ResizeObserver/DPR）、512×384 等比居中映射、按帧渲染
// （物件按时间倒序绘制，早物件在上层）。时钟为外部注入的 EditorClockLike（与 Timeline 共用）。
// Phase 5：指针交互（点选/拖动/放置）移到 playfield/interaction.ts；本类只剩渲染 +
// ghost 预览（ghostProvider）+ 播尾自动暂停（getContentEndTime 可注入，含轨长）。

import type { EditorClockLike } from '../core/editorClock';
import { effectiveCanvasDpr, minCanvasFrameIntervalMs } from '../core/renderBudget';
import { FrameGate } from '../core/frameGate';
import type { EditorSelection } from '../core/selection';
import type { HitObject, PathPoint } from '../beatmap/types';
import type { PartFocus } from '../hitsound/nodeFocus';
import { REPLACE_LENIENCY_MS, type EditorEditMode, type GhostState } from '../input/tools';
import { decodeSliderAnchors } from '../input/sliderConstruction';
import { stackOffset } from '../core/stacking';
import { createCircle, createSlider } from '../objects/hitObject';
import { computeSliderPath, positionAt, type ComputedSliderPath } from '../objects/sliderPath';
import type { DerivedObject, EditorDerivedState } from './derivedState';
import type { BitmapNumberFont } from './numberFont';
import type { CustomSkinRenderer } from '../skin/skinRenderer';
import { comboColourOf, DEFAULT_COMBO_COLOURS } from '../beatmap/combo';
import { drawDerivedObject, drawPlayfieldDecorations, drawSliderNodeFocusHighlight, FOCUS_RED_RIM, SELECTION_BLUE_RIM, type DrawParams, type RenderMode } from './objectRenderer';
import { defaultReverseArrowAtlas, loadDefaultReverseArrowAtlas } from './defaultReverseArrow';
import { visualCircleRadius } from './objectSkin';
import { renderedCircleRadius } from './circleSize';
import { drawPositionGrid, type PositionGridPrefs } from './positionGrid';
import { drawDistanceSnapOverlay, type DistanceSnapOverlay } from './distanceSnap';
import { SliderBodyCache } from './sliderBody';
import { SelectionRingSprites } from './selectionRingSprite';
import { applyGeometryPreview, type GeometryPreview } from './geometryEditing';
import { transformBoxOverlaySignature, type TransformBoxOverlay } from './transformBox';
import { drawSelectionCorners, selectedSpatialBounds, selectionBoxCircleRadius, selectionCornersEligible, type SelectionBounds } from './selectionBounds';
import { collectOffscreenObjectIds, isPointOffscreen, isPolylineOffscreen, SliderOffscreenHighlighter } from './offscreenHighlight';
import { drawPlayfieldLiveOverlay, type LiveCanvasOverlaySource } from '../live/liveCanvasOverlay';
import { PLAYFIELD_HEIGHT, PLAYFIELD_WIDTH, playfieldTransform } from './playfieldRect';

export { PLAYFIELD_HEIGHT, PLAYFIELD_WIDTH, playfieldTransform };

export interface PlayfieldCanvasCallbacks {
  /** 播放时钟变化（每帧；节流由调用方决定）。 */
  onTimeChange?: (time: number) => void;
}

export interface PlayfieldCanvasOptions {
  isVisuallyOccluded?: () => boolean;
  getSkin?: () => CustomSkinRenderer | null;
  /** 选中高亮（可选）。 */
  selection?: EditorSelection;
  /** 放置工具 ghost（每帧查询；可选）。 */
  ghostProvider?: () => GhostState;
  getEditMode?: () => EditorEditMode;
  getPositionGrid?: () => PositionGridPrefs;
  getDistanceSnapOverlay?: () => DistanceSnapOverlay | null;
  getTransformBoxOverlay?: () => TransformBoxOverlay | null;
  getGeometryPreview?: () => GeometryPreview | null;
  /** 内容末尾（自动暂停 = 末尾 + 700ms 淡出窗）。缺省 = 末物件 endTime。 */
  getContentEndTime?: () => number;
  /**
   * 布局整改：中央区显示谱面背景图（DOM 层 <img object-cover> + 轻 dim）时返回 true，
   * canvas 不再刷不透明底色（保持透明让背景图透出）；false/缺省 = 刷 #0b0b11。
   */
  getBackgroundImageVisible?: () => boolean;
  /**
   * 部位聚焦（2026-10-05 直点部位编辑；每帧查询，类型 = hitsound/nodeFocus 的
   * PartFocus）：单选滑条时高亮聚焦部位——节点集合（头/折返/尾）各描红环（2026-10-07
   * 多节点：重合位置集合每节点一环），body = 身 rim 变红。
   */
  getPartFocus?: () => PartFocus | null;
  /**
   * 渲染模式（2026-10-05 双模式；每帧查询）：gameplay = 游玩动画（缺省）；
   * editor = 物件按时间窗显示。模式装饰（选中蓝虚线环/部位红环）
   * 2026-10-06 起两模式统一；hover 白环 2026-10-07 已删。
   */
  getRenderMode?: () => RenderMode;
  /**
   * 框选矩形（2026-10-06 新增；interaction 的 onBoxChange 写入；null = 无框选）。
   * osu playfield 坐标两对角（未归一），render 在模式装饰后绘制（蓝 12% 填充 + 70% 描边）；
   * quick = 右键快速加音效的框（2026-10-08，粉色）。
   */
  getBoxSelectRect?: () => { x0: number; y0: number; x1: number; y1: number; quick?: boolean } | null;
  /**
   * combo 数字位图字体（异步加载完成后返回实例，未就绪 → null
   * 回退 fillText）。
   */
  getNumberFont?: () => BitmapNumberFont | null;
  /** 协同直播画布覆盖层数据源（光标、选区、预览、自动消失画笔）。 */
  getLiveOverlay?: () => LiveCanvasOverlaySource | null;
  /** Whether the editor view is currently visible (Keep-Alive). When false, idle rAF skips work. */
  isActive?: () => boolean;
  /** Shared set of offscreen object IDs from EditorView to avoid redundant full-map scans. */
  getOffscreenIds?: () => ReadonlySet<string>;
}

function partFocusSignature(focus: PartFocus | null | undefined): string {
  if (!focus) return '';
  if (focus.kind === 'body') return 'b';
  let acc = `n:${focus.nodeIndices.length}`;
  for (let i = 0; i < focus.nodeIndices.length; i++) acc += `,${focus.nodeIndices[i]}`;
  return acc;
}

function positionGridSignature(grid: PositionGridPrefs | null | undefined): string {
  return grid ? String(grid.spacing) : '';
}

function distanceSnapOverlaySignature(ds: DistanceSnapOverlay | null | undefined): string {
  if (!ds) return '';
  const r = ds.ring;
  const t = ds.targetPoint;
  return `${r.cx},${r.cy},${r.radius},${r.refTime},${r.refEndTime ?? ''},${r.spacing}:${t ? `${t.x},${t.y}` : ''}:${ds.temporary ? 1 : 0}`;
}

function boxSelectRectSignature(
  rect: { x0: number; y0: number; x1: number; y1: number; quick?: boolean } | null | undefined,
): string {
  return rect ? `${rect.x0},${rect.y0},${rect.x1},${rect.y1},${rect.quick ? 1 : 0}` : '';
}

function hashPathPoints(pts: readonly PathPoint[]): number {
  let h = 2166136261;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    h = Math.imul(h ^ Math.round(p.x * 16), 16777619);
    h = Math.imul(h ^ Math.round(p.y * 16), 16777619);
    if (p.type) h = Math.imul(h ^ p.type.charCodeAt(0), 16777619);
  }
  return h >>> 0;
}

function ghostSignature(ghost: GhostState): string {
  if (!ghost) return '';
  if (ghost.kind === 'circle') {
    return `c:${ghost.x},${ghost.y},${ghost.time},${ghost.valid ? 1 : 0},${ghost.newCombo ? 1 : 0}`;
  }
  if (ghost.kind === 'spinner') {
    return `sp:${ghost.startTime},${ghost.endTime ?? ''},${ghost.valid ? 1 : 0}`;
  }
  return `sl:${ghost.points.length}:${hashPathPoints(ghost.points)}:${ghost.anchors.length}:${ghost.curvePoints.length}:${hashPathPoints(ghost.curvePoints)}:${ghost.pixelLength}:${ghost.cursor ? `${ghost.cursor.x},${ghost.cursor.y}` : ''}:${ghost.time}:${ghost.valid ? 1 : 0},${ghost.newCombo ? 1 : 0}`;
}

const GHOST_VALID = 'rgba(255,255,255,';
const GHOST_INVALID = 'rgba(255,80,80,';

export class PlayfieldCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly derived: EditorDerivedState;
  private readonly clock: EditorClockLike;
  private readonly callbacks: PlayfieldCanvasCallbacks;
  private readonly options: PlayfieldCanvasOptions;
  private readonly bodyCache = new SliderBodyCache();
  /** 选中环精灵（全选时每帧几百上千个环：盖章代替逐个矢量描边，参考 lazer 每物件一个 RingPiece）。 */
  private readonly ringSprites = new SelectionRingSprites();
  private readonly offscreenHighlighter = new SliderOffscreenHighlighter();
  private offscreenIdsRevision = -1;
  private offscreenIds: ReadonlySet<string> = new Set();
  private previewOffscreenIds: ReadonlySet<string> | null = null;
  private readonly resizeObserver: ResizeObserver;
  private readonly unsubscribeDerived: () => void;
  private readonly unsubscribeClock?: () => void;

  private rafId: number | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastActiveAt = performance.now();
  private time = 0;
  private lastDpr = 1;
  private disposed = false;
  private renderErrorLogged = false;
  private arrowAtlasLoading = false;
  private nextArrowAtlasAttempt = 0;
  /** 空闲跳帧（2026-10-10）：画面输入不变就不重画。 */
  private readonly gate = new FrameGate(2500);
  private readonly hostDocument: Document | null;
  private frameDistanceSnapOverlay: DistanceSnapOverlay | null = null;
  private lastPreview: GeometryPreview | null = null;
  private previewRevision = -1;
  private previewVersion = 0;
  private previewObjects: readonly DerivedObject[] | null = null;
  private selectionBoundsInputs = '';
  private selectionBounds: SelectionBounds | null = null;
  private selectionCornersVisible = false;
  private ghostPoints: readonly PathPoint[] | null = null;
  private ghostLength = -1;
  private ghostPath: ComputedSliderPath | null = null;

  private refreshGeometryPreview(): void {
    const preview = this.options.getGeometryPreview?.() ?? null;
    if (preview === this.lastPreview && this.previewRevision === this.derived.revision) return;
    this.lastPreview = preview;
    this.previewRevision = this.derived.revision;
    this.previewVersion++;
    this.previewObjects = preview ? applyGeometryPreview(this.derived, preview) : null;
    this.previewOffscreenIds = this.previewObjects
      ? collectOffscreenObjectIds(this.previewObjects, this.derived.circleRadius, this.derived.circleScale, {
          version: this.derived.formatVersion,
          stackLeniency: this.derived.beatmap.data.general.stackLeniency,
          timePreempt: this.derived.preempt,
        })
      : null;
  }

  private refreshSelectionBounds(): void {
    const selection = this.options.selection;
    const mode = this.options.getRenderMode?.() ?? 'gameplay';
    const editMode = this.options.getEditMode?.() ?? 'sound';
    const partFocus = this.options.getPartFocus?.() ?? null;
    const signature = [selection?.revision ?? 0, this.derived.revision, this.previewVersion, mode,
      editMode, partFocusSignature(partFocus), this.options.getSkin?.()?.revision ?? 0].join('|');
    if (signature === this.selectionBoundsInputs) return;
    this.selectionBoundsInputs = signature;
    const objects = this.previewObjects ?? this.derived.objects;
    const visualRadius = visualCircleRadius(this.derived.circleRadius);
    const renderedRadius = renderedCircleRadius(visualRadius, !!this.options.getSkin?.());
    const next = selection ? selectedSpatialBounds(objects, selection.ids,
      selectionBoxCircleRadius(visualRadius, renderedRadius),
      this.derived.circleScale, mode) : null;
    this.selectionCornersVisible = !!selection && selectionCornersEligible(objects, selection.ids, editMode, partFocus);
    this.selectionBounds = next;
  }

  constructor(
    container: HTMLElement,
    derived: EditorDerivedState,
    clock: EditorClockLike,
    callbacks: PlayfieldCanvasCallbacks = {},
    options: PlayfieldCanvasOptions = {},
  ) {
    this.derived = derived;
    this.clock = clock;
    this.callbacks = callbacks;
    this.options = options;

    this.canvas = document.createElement('canvas');
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.display = 'block';
    this.canvas.style.touchAction = 'none';
    this.hostDocument = this.canvas.ownerDocument ?? null;
    this.hostDocument?.addEventListener('visibilitychange', this.onVisibilityChange);
    container.appendChild(this.canvas);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    // 滑条身子贴图按路径对象 / 半径 / 颜色自行判断是否过期（2026-10-10），派生数据变化不再整体清空；
    // 只为空闲跳帧标脏（签名里也有 derived.revision，这里是双保险）。
    this.unsubscribeDerived = derived.subscribe(() => this.gate.invalidate());
    this.unsubscribeClock = clock.subscribe?.(() => {
      if (this.clock.isPlaying || this.clock.seekAnimating) {
        this.lastActiveAt = performance.now();
        this.scheduleFrame();
      }
    });
    this.ensureArrowAtlas();

    this.scheduleFrame();
  }

  /** 交互层挂点（attachPlayfieldInteraction）。 */
  get canvasElement(): HTMLCanvasElement {
    return this.canvas;
  }

  invalidate(): void {
    this.gate.invalidate();
    if (!this.disposed && !(this.hostDocument?.hidden)) this.scheduleFrame();
  }

  private scheduleFrame(): void {
    if (this.disposed || this.rafId !== null || this.options.isActive?.() === false) return;
    if (this.hostDocument?.hidden) return;
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.frame();
    });
  }

  private scheduleIdlePoll(): void {
    if (this.disposed || this.rafId !== null || this.idleTimer !== null || this.options.isActive?.() === false) return;
    if (this.hostDocument?.hidden) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.frame();
    }, 150);
  }

  private readonly onVisibilityChange = (): void => {
    if (this.hostDocument?.hidden) {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.idleTimer !== null) {
        clearTimeout(this.idleTimer);
        this.idleTimer = null;
      }
      return;
    }
    this.lastActiveAt = performance.now();
    this.gate.invalidate();
    this.scheduleFrame();
  };

  dispose(): void {
    this.disposed = true;
    this.hostDocument?.removeEventListener('visibilitychange', this.onVisibilityChange);
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.resizeObserver.disconnect();
    this.unsubscribeClock?.();
    this.unsubscribeDerived();
    this.bodyCache.invalidate();
    this.offscreenHighlighter.dispose();
    this.canvas.remove();
  }

  private ensureArrowAtlas(): void {
    if (defaultReverseArrowAtlas() || this.arrowAtlasLoading || Date.now() < this.nextArrowAtlasAttempt) return;
    this.nextArrowAtlasAttempt = Date.now() + 1000;
    this.arrowAtlasLoading = true;
    void loadDefaultReverseArrowAtlas().then(image => {
      this.arrowAtlasLoading = false;
      if (image && !this.disposed) this.gate.invalidate();
    });
  }

  private resize(): void {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const dpr = effectiveCanvasDpr('playfield', window.devicePixelRatio || 1, this.hostDocument);
    this.lastDpr = dpr;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.gate.invalidate();
  }

  private frame(): void {
    if (this.disposed) return;
    if (this.hostDocument?.hidden) return;
    if (this.options.isActive?.() === false) return;

    this.time = this.clock.currentTime;
    this.callbacks.onTimeChange?.(this.time);
    // 播到末尾（内容结束 + 700ms 淡出窗）自动暂停；内容末尾 = max(末物件, 轨长)。
    if (this.clock.isPlaying) {
      const contentEnd = this.options.getContentEndTime?.() ?? this.derived.maxEndTime;
      if (this.time >= contentEnd + 700) this.clock.pause();
    }

    if (this.options.isVisuallyOccluded?.() === true) {
      this.gate.invalidate();
      if (this.clock.isPlaying || this.clock.seekAnimating) this.scheduleFrame();
      else this.scheduleIdlePoll();
      return;
    }

    const now = performance.now();
    let activeFrame = false;
    try {
      this.ensureArrowAtlas();
      const decision = this.gate.evaluate(this.frameSignature(), now, minCanvasFrameIntervalMs('playfield', this.hostDocument));
      activeFrame = decision !== 'idle';
      if (decision === 'draw') {
        this.render();
        this.renderErrorLogged = false;
      }
    } catch (err) {
      // 渲染异常不应杀死 rAF 循环；只记一次日志。
      if (!this.renderErrorLogged) {
        this.renderErrorLogged = true;
        console.error('[PlayfieldCanvas] render failed', err);
      }
    } finally {
      const busy = activeFrame || this.clock.isPlaying || this.clock.seekAnimating;
      if (busy) {
        this.lastActiveAt = now;
        this.scheduleFrame();
      } else if (now - this.lastActiveAt < 300) {
        this.scheduleFrame();
      } else {
        this.scheduleIdlePoll();
      }
    }
  }

  /**
   * 影响画面的全部输入（空闲跳帧签名）：时间、尺寸、模式、背景、字体就绪、选择 / 派生数据版本、
   * 部位聚焦、框选、放置 ghost。新增画面输入时记得加进来（漏了最多晚 2500ms 兜底重画）。
   */
  private frameSignature(): string {
    const o = this.options;
    this.refreshGeometryPreview();
    this.refreshSelectionBounds();
    const editMode = o.getEditMode?.() ?? 'sound';
    this.frameDistanceSnapOverlay = editMode === 'objects' ? (o.getDistanceSnapOverlay?.() ?? null) : null;
    const liveOverlay = o.getLiveOverlay?.() ?? null;
    const liveActive = Boolean(liveOverlay?.active);
    const liveAnimating = liveActive ? liveOverlay!.tick(performance.now()) : false;
    return [
      this.time,
      this.canvas.width,
      this.canvas.height,
      effectiveCanvasDpr('playfield', window.devicePixelRatio || 1, this.hostDocument),
      o.getRenderMode?.() ?? 'gameplay',
      editMode,
      positionGridSignature(o.getPositionGrid?.()),
      distanceSnapOverlaySignature(this.frameDistanceSnapOverlay),
      o.getBackgroundImageVisible?.() ? 1 : 0,
      o.getNumberFont?.() ? 1 : 0,
      o.getSkin?.()?.revision ?? 0,
      o.selection?.revision ?? 0,
      this.derived.revision,
      transformBoxOverlaySignature(o.getTransformBoxOverlay?.() ?? null),
      partFocusSignature(o.getPartFocus?.() ?? null),
      boxSelectRectSignature(o.getBoxSelectRect?.()),
      ghostSignature(o.ghostProvider?.() ?? null),
      this.previewVersion,
      liveActive ? (liveAnimating ? `live:${performance.now()}` : `live:${liveOverlay!.version}`) : '',
    ].join('|');
  }

  private render(): void {
    const dpr = effectiveCanvasDpr('playfield', window.devicePixelRatio || 1, this.hostDocument);
    if (dpr !== this.lastDpr) this.resize();
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;

    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    // 中央区显示谱面背景图时 canvas 保持透明（DOM 层 img object-cover + 轻 dim 在下）。
    if (!this.options.getBackgroundImageVisible?.()) {
      ctx.fillStyle = '#0b0b11';
      ctx.fillRect(0, 0, w, h);
    }

    const { scale, ox, oy } = playfieldTransform(w, h);
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * ox, dpr * oy);

    // 游玩区边框（中央框内背景图 = EditorView DOM 层；无背景工程保持自身深色底）。
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1 / scale;
    ctx.strokeRect(0, 0, PLAYFIELD_WIDTH, PLAYFIELD_HEIGHT);

    const grid = this.options.getPositionGrid?.();
    if (grid) drawPositionGrid(ctx, scale, grid);

    const beatmap = this.derived.beatmap;
    const skin = this.options.getSkin?.() ?? null;
    const mode = this.options.getRenderMode?.() ?? 'gameplay';
    const selection = this.options.selection;
    const partFocus = this.options.getPartFocus?.() ?? null;
    /** 单选滑条的聚焦节点（装饰让位给红环用）。 */
    const focusedSliderId =
      selection && selection.size === 1 && partFocus ? [...selection.ids][0] : null;
    const params = {
      skin,
      ctx,
      time: this.time,
      preempt: this.derived.preempt,
      fadeIn: this.derived.fadeIn,
      // 外观比判定半径小一圈（stable 默认皮肤贴图留白，objectSkin.SKIN_VISUAL_SCALE）
      radius: visualCircleRadius(this.derived.circleRadius),
      scale: this.derived.circleScale,
      bodyCache: this.bodyCache,
      bodyRasterOptions: {
        clip: { minX: -ox / scale, minY: -oy / scale, maxX: (w - ox) / scale, maxY: (h - oy) / scale },
        density: Math.min(2, dpr * scale),
      },
      comboColourOf: (obj: Parameters<typeof beatmap.comboColourOf>[0]) => {
        const info = beatmap.comboInfoOf(obj);
        return skin?.config.comboColours.length && info
          ? comboColourOf(info, skin.config.comboColours)
          : beatmap.comboColourOf(obj);
      },
      comboNumberOf: (obj: Parameters<typeof beatmap.comboInfoOf>[0]) => {
        const info = beatmap.comboInfoOf(obj);
        return info ? info.indexInCurrentCombo + 1 : undefined;
      },
      mode,
      beatAt: (t: number) => {
        const tp = beatmap.controlPoints.timingPointAt(t);
        return { time: tp.time, beatLength: tp.beatLength };
      },
      // 2026-10-07 滑条身 rim 直接变色：整选 = 蓝；身子聚焦 = 红（非叠层）。
      bodyRimStyleOf: (obj: HitObject) => {
        if (obj.kind !== 'slider' || !selection?.has(obj.id)) return null;
        return partFocus?.kind === 'body' && focusedSliderId === obj.id ? FOCUS_RED_RIM : SELECTION_BLUE_RIM;
      },
      // combo 数字位图字体（未就绪 → null 回退 fillText）。
      numberFont: this.options.getNumberFont?.() ?? null,
      drawSelectionRing: this.ringSprites.draw,
      isOffscreen: (obj: HitObject) => {
        if (this.previewOffscreenIds) return this.previewOffscreenIds.has(obj.id);
        if (sharedOffscreenIds) return sharedOffscreenIds.has(obj.id);
        if (this.offscreenIdsRevision !== this.derived.revision) {
          this.offscreenIdsRevision = this.derived.revision;
          this.offscreenIds = collectOffscreenObjectIds(this.derived.objects, this.derived.circleRadius, this.derived.circleScale);
          if (this.offscreenIds.size === 0) this.offscreenHighlighter.dispose();
        }
        return this.offscreenIds.has(obj.id);
      },
      drawSliderOffscreenHighlight: this.offscreenHighlighter.draw,
    };

    const sharedOffscreenIds = !this.previewOffscreenIds ? this.options.getOffscreenIds?.() : undefined;
    if (sharedOffscreenIds && sharedOffscreenIds.size === 0) this.offscreenHighlighter.dispose();

    // 时间倒序绘制（visibleAt 已返回倒序）：后出现的物件先画，早物件在上层。
    // editor 模式 = 时间窗内物件（time−preempt 起 + endTime 后 preempt；距离渐变 alpha 在 objectRenderer 内）。
    const previewObjects = this.previewObjects ?? this.derived.objects;
    const visible = this.derived.visibleAt(this.time, mode, previewObjects);
    for (const d of visible) drawDerivedObject(params, d);

    // 模式装饰（2026-10-07 常驻语义）：无任何选中时跳过全图遍历，降低 60fps 播放开销。
    if (selection && selection.size > 0) {
      drawPlayfieldDecorations(params, previewObjects, {
        isSelected: (id) => selection.has(id),
        focusedNode:
          partFocus?.kind === 'nodes' && focusedSliderId !== null
            ? { objectId: focusedSliderId, nodeIndices: partFocus.nodeIndices }
            : null,
      });
    }

    // 部位聚焦红环（直点部位编辑；过点/完全消失后均保留显示；身 rim 变色见 bodyRimStyleOf
    // + 装饰层 rim-only 残留）；全量查找——聚焦物件出可见窗后红环仍常驻。
    if (partFocus?.kind === 'nodes' && focusedSliderId !== null) {
      const d = previewObjects.find((v) => v.object.id === focusedSliderId && v.object.kind === 'slider');
      if (d) {
        for (const nodeIndex of partFocus.nodeIndices) drawSliderNodeFocusHighlight(params, d, nodeIndex);
      }
    }

    const ghost = this.options.ghostProvider?.() ?? null;
    if (this.options.getEditMode?.() === 'objects' && selection?.size === 1 && !ghost) {
      const item = previewObjects.find((candidate) => selection.has(candidate.object.id));
      if (item?.object.kind === 'slider') {
        const offset = mode === 'editor' ? 0 : stackOffset(item.stackHeight, this.derived.circleScale);
        this.drawAnchors(ctx, decodeSliderAnchors(item.object.curvePoints), offset, scale);
      }
    }

    if (!ghost && this.selectionCornersVisible && this.selectionBounds) {
      drawSelectionCorners(ctx, this.selectionBounds, scale, this.options.getTransformBoxOverlay?.() ?? null);
    }

    // 框选矩形（2026-10-06 新增）：选择工具空白拖动时实时显示范围（蓝 12% 填充 + 70% 描边）。
    const boxRect = this.options.getBoxSelectRect?.() ?? null;
    if (boxRect) {
      const bx = Math.min(boxRect.x0, boxRect.x1);
      const by = Math.min(boxRect.y0, boxRect.y1);
      const bw = Math.abs(boxRect.x1 - boxRect.x0);
      const bh = Math.abs(boxRect.y1 - boxRect.y0);
      const rgb = boxRect.quick ? '255,102,171' : '102,204,255';
      ctx.fillStyle = `rgba(${rgb},0.12)`;
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = `rgba(${rgb},0.7)`;
      ctx.lineWidth = 1.5 / scale;
      ctx.strokeRect(bx, by, bw, bh);
    }

    const distanceSnapOverlay = this.frameDistanceSnapOverlay;
    if (distanceSnapOverlay) drawDistanceSnapOverlay(ctx, scale, distanceSnapOverlay);

    if (ghost) this.drawGhost(ctx, ghost, params);

    const liveOverlay = this.options.getLiveOverlay?.() ?? null;
    if (liveOverlay?.active) {
      drawPlayfieldLiveOverlay(ctx, liveOverlay, this.derived, this.time, { scale, ox, oy }, w, h, performance.now());
    }
  }

  private drawAnchors(
    ctx: CanvasRenderingContext2D,
    anchors: readonly { x: number; y: number; red?: boolean }[],
    offset: number,
    scale: number,
  ): void {
    if (!anchors.length) return;
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 1 / scale;
    ctx.setLineDash([4 / scale, 4 / scale]);
    ctx.beginPath();
    ctx.moveTo(anchors[0].x + offset, anchors[0].y + offset);
    for (let index = 1; index < anchors.length; index++) ctx.lineTo(anchors[index].x + offset, anchors[index].y + offset);
    ctx.stroke();
    ctx.setLineDash([]);
    anchors.forEach((anchor, index) => {
      const red = anchor.red && index > 0 && index < anchors.length - 1;
      ctx.fillStyle = red ? '#ff6464' : '#ffffff';
      ctx.strokeStyle = '#171923';
      ctx.lineWidth = 1.5 / scale;
      ctx.beginPath();
      ctx.arc(anchor.x + offset, anchor.y + offset, (red ? 5 : 4) / scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });
  }

  /** 预测即将放置在 time 处的新物件的 combo 颜色与编号（与 computeCombo 同源）。 */
  private predictGhostCombo(
    time: number,
    newCombo: boolean | undefined,
    skin: CustomSkinRenderer | null,
  ): { colour: [number, number, number]; number: number } {
    const beatmap = this.derived.beatmap;
    const objects = beatmap.objects;
    let prev: HitObject | null = null;
    for (let i = objects.length - 1; i >= 0; i--) {
      if (objects[i].time < time - REPLACE_LENIENCY_MS) {
        prev = objects[i];
        break;
      }
    }
    const prevInfo = prev ? beatmap.comboInfoOf(prev) : undefined;
    let comboIndex = prevInfo?.comboIndex ?? 0;
    let comboIndexWithOffsets = prevInfo?.comboIndexWithOffsets ?? 0;
    let indexInCurrentCombo = (prevInfo?.indexInCurrentCombo ?? -1) + 1;
    if (newCombo || prev === null || prev.kind === 'spinner') {
      indexInCurrentCombo = 0;
      comboIndex++;
      comboIndexWithOffsets += 1;
    }
    const info = { comboIndex, comboIndexWithOffsets, indexInCurrentCombo, lastInCombo: false };
    const palette = skin?.config.comboColours.length ? skin.config.comboColours : DEFAULT_COMBO_COLOURS;
    return { colour: comboColourOf(info, palette), number: indexInCurrentCombo + 1 };
  }

  /** 放置 ghost：圆圈 / 滑条复用当前皮肤与 combo 渲染（与真实物件一致）；转盘沿用半透明盘预览。 */
  private drawGhost(ctx: CanvasRenderingContext2D, ghost: NonNullable<GhostState>, params: DrawParams): void {
    const colour = ghost.valid ? GHOST_VALID : GHOST_INVALID;

    if (ghost.kind === 'circle') {
      const predicted = this.predictGhostCombo(ghost.time, ghost.newCombo, params.skin ?? null);
      const offscreen = !ghost.valid || isPointOffscreen(ghost.x, ghost.y, this.derived.circleRadius);
      const circle = createCircle({ id: '__placement_ghost_circle__', x: ghost.x, y: ghost.y, time: ghost.time, newCombo: !!ghost.newCombo });
      const derivedCircle: DerivedObject = {
        object: circle,
        time: ghost.time,
        endTime: ghost.time,
        endX: ghost.x,
        endY: ghost.y,
        stackHeight: 0,
        path: null,
        events: null,
        spanDuration: 0,
      };
      drawDerivedObject({
        ...params,
        time: ghost.time - 1,
        alphaScale: ghost.valid ? 0.72 : 0.4,
        suppressApproachCircle: true,
        comboColourOf: () => predicted.colour,
        comboNumberOf: () => predicted.number,
        bodyRimStyleOf: () => null,
        isOffscreen: () => offscreen,
      }, derivedCircle);
      return;
    }

    if (ghost.kind === 'slider') {
      const predicted = this.predictGhostCombo(ghost.time, ghost.newCombo, params.skin ?? null);
      const pts = ghost.curvePoints;
      const ghostParams: DrawParams = {
        ...params,
        time: ghost.time - 1,
        alphaScale: ghost.valid ? 0.72 : 0.4,
        suppressApproachCircle: true,
        comboColourOf: () => predicted.colour,
        comboNumberOf: () => predicted.number,
        bodyRimStyleOf: () => null,
      };

      if (pts.length < 2) {
        const head = pts[0] ?? ghost.cursor;
        if (head) {
          const offscreen = !ghost.valid || isPointOffscreen(head.x, head.y, this.derived.circleRadius);
          const circle = createCircle({ id: '__placement_ghost_slider_head__', x: head.x, y: head.y, time: ghost.time, newCombo: !!ghost.newCombo });
          drawDerivedObject({ ...ghostParams, isOffscreen: () => offscreen }, {
            object: circle,
            time: ghost.time,
            endTime: ghost.time,
            endX: head.x,
            endY: head.y,
            stackHeight: 0,
            path: null,
            events: null,
            spanDuration: 0,
          });
        }
        return;
      }

      // Use exactly the same snapped distance and path as the eventual commit.
      if (pts !== this.ghostPoints || ghost.pixelLength !== this.ghostLength || !this.ghostPath) {
        this.ghostPoints = pts;
        this.ghostLength = ghost.pixelLength;
        this.ghostPath = computeSliderPath(pts, { expectedDistance: ghost.pixelLength });
      }
      const computed = this.ghostPath;
      const offscreen = !ghost.valid || isPolylineOffscreen(computed.path, pts[0] ?? null, 0, this.derived.circleRadius);
      const endPos = computed.path.length > 0 ? positionAt(computed, 1) : pts[0];
      const slider = createSlider({
        id: '__placement_ghost_slider__',
        x: pts[0].x,
        y: pts[0].y,
        time: ghost.time,
        newCombo: !!ghost.newCombo,
        curvePoints: pts,
        pixelLength: ghost.pixelLength,
      });
      drawDerivedObject({ ...ghostParams, isOffscreen: () => offscreen }, {
        object: slider,
        time: ghost.time,
        endTime: ghost.time + 1000,
        endX: endPos.x,
        endY: endPos.y,
        stackHeight: 0,
        path: computed,
        events: [],
        spanDuration: 1000,
      });

      // 控制点折线与锚点标记（保留制图用辅助线）。
      ctx.strokeStyle = `${colour}0.55)`;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
      ctx.setLineDash([]);

      const anchors = decodeSliderAnchors(pts);
      for (let i = 0; i < anchors.length; i++) {
        ctx.fillStyle = anchors[i].red ? '#ff6464' : `${colour}0.9)`;
        ctx.beginPath();
        ctx.arc(anchors[i].x, anchors[i].y, anchors[i].red ? 5 : 3, 0, Math.PI * 2);
        ctx.fill();
      }
      return;
    }

    // spinner：半透明盘 + 已选时长提示（endTime 存在时按比例画弧）。
    ctx.strokeStyle = `${colour}0.8)`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(256, 192, 100, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = `${colour}0.15)`;
    ctx.fill();
    if (ghost.endTime !== null && ghost.endTime > ghost.startTime) {
      ctx.strokeStyle = `${colour}0.5)`;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(256, 192, 88, -Math.PI / 2, Math.PI * 1.5);
      ctx.stroke();
    }
  }
}
