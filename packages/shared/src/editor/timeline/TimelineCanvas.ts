// 时间轴 canvas：生命周期（挂载/ResizeObserver/DPR）+ rAF 渲染 + 指针/滚轮交互。
// 层序（底→顶）：波形 → break/kiai 带 → 拍网格 → 红绿线标记 →
// 物件行 → 选区高亮/框选矩形 → 播放头（固定居中，内容平移）。
// 交互：滚轮=调时间（上滚=往前，下滚=往后；不拦截，冒泡到编辑器根全局处理），
// Alt+滚轮=缩放（锚点=固定中央标记，同 lazer）；拖播放头=scrub（拖动中暂停、松手恢复）；
// 物件编辑模式：物件轨左键拖动改变时间，起点吸附当前细分；多选整组平移，预览不写模型，松手一步撤销；
// **已整选滑条在物件轨道按住尾节点拖动 = 增减折返**（2026-10-14 用户定：这是唯一的拖尾手势，
// 物件区不提供；lazer TimelineHitObjectBlueprint.DragArea 语义——时间吸附到细分线、
// spanCount = max(1, round(经过时长/每段时长))、只改折返数不改路径长，拖动中经几何预览双画布同步）；
// 空白拖=框选（用户最新更正：物件可见外缘接触选框即选中，不等时间点或中点进入；
// 按下即固定起点时间，播放时框随内容向左延长、另一端跟随指针；
// 拖动中逐帧实时结算，Ctrl 起拖 = 并入已有选择，见 lanes.queryObjectsTouchingWindow）；
// 右键 = 快速加音效（2026-10-08 取代右键删除：「功能」开关开时右键单击物件 / 按住右键框选 →
// onQuickHitsound，框画成粉色；命中 / 框到的物件同时被选中（替换原选择），本类不写历史）。
// 2026-10-06：Sound Lanes 五条音效轨道（hitnormal/whistle/finish/clap/custom）已删除
// （显示层与数据层 hitsound/soundLanes.ts 均整体移除）。
// 2026-10-08：顶部控制条红 / 绿线改为两道标签（timingMarkers：红线道 BPM / 绿线道音效，渐隐短引线不盖细分线）；
// 悬停 = 平滑变亮 + 微放大 + ▾ + 引线延伸到全高；**点击**标签 / 引线 → onTimingClick（EditorView 弹浮窗）。

import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { HitObject, TimingPointRow } from '../beatmap/types';
import type { EditorClockLike } from '../core/editorClock';
import { effectiveCanvasDpr, minCanvasFrameIntervalMs } from '../core/renderBudget';
import { FrameGate } from '../core/frameGate';
import { formatTime } from '../core/formatTime';
import type { EditorSelection } from '../core/selection';
import type { PartFocus } from '../hitsound/nodeFocus';
import type { QuickHitsoundGesture } from '../hitsound/quickHitsound';
import type { GhostState } from '../input/tools';
import { CIRCLE_BODY_RATIO } from '../playfield/circleSize';
import { applyGeometryPreview, MAX_SLIDER_SPAN_COUNT, resizeSliderSpanArrays, type GeometryPreview } from '../playfield/geometryEditing';
import type { DerivedObject, EditorDerivedState } from '../playfield/derivedState';
import type { BitmapNumberFont } from '../playfield/numberFont';
import type { CustomSkinRenderer } from '../skin/skinRenderer';
import { comboColourOf } from '../beatmap/combo';
import { hitTestTimelineObjectPart, type PartHit } from '../playfield/sliderParts';
import { acquireActiveDragCursor } from '../../lib/customCursors';
import { activeRedLineIndex, generateGridTicks, snapTimeToGridLine, tickStyle, type TickStyle } from './grid';

/** 细分线深色衬底不透明度（2026-10-08）。 */
const TICK_HALO_ALPHA = 0.55;
import {
  COLOURS,
  LAYOUT,
  OBJECT_ROW_RADIUS,
  buildKiaiIntervals,
  firstMatchingIndex,
  queryKiaiIntervals,
  type PreparedKiaiIntervals,
  queryObjectsTouchingWindow,
  waveformBand,
  type WaveformSource,
} from './lanes';
import { pickQuickTarget, QUICK_ADD_TOLERANCE_PX, quickMatchMs, type QuickAddHit } from './quickTiming';
import { remapTimingMarks, timingMarkRuns, type TimingMarks } from './timingMarks';
import {
  buildTimingDragCollisionIndex, type TimingDragCollisionIndex,
  buildGreenLineMoves, collectDraggableTimingLines, collectRedLineSegmentScope, resolveTimingLineDragDelta, type GreenLineMove,
} from './greenLineDrag';
import { drawTimelineObjectRow } from './objectRowRender';
import { drawSliderPlacementPreview, sliderPlacementPreview, type SliderPlacementPreview } from './placementPreview';
import {
  approachHover,
  hexToRgb,
  layoutTimingMarkers,
  LEFT_MARGIN_PX,
  prepareTimingRows,
  type PreparedTimingRows,
  MARKER,
  markerInk,
  pickTimingMarker,
  timingMarkerKey,
  type TimingMarker,
} from './timingMarkers';
import { visibleMsToZoom, type TimelineViewport } from './viewport';
import { objectTimeDragDelta, previewObjectTimes, type ObjectTimeChange } from './objectTimeDrag';
import './TimelineCanvas.css';
import { drawRangeHighlights, type RangeHighlight } from './rangeHighlights';
import { drawTimelineLiveOverlay, type LiveCanvasOverlaySource } from '../live/liveCanvasOverlay';

/** 红 / 绿线标签字体。 */
const MARKER_FONT = '600 9px "Segoe UI", "Trebuchet MS", sans-serif';

/** 红 / 绿线浮窗锚点（视口坐标：线 x、控制条下沿、时间轴左右界）。 */
export interface TimingAnchor {
  x: number;
  top: number;
  minX: number;
  maxX: number;
}

function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha))})`;
}

/** 旗形标签路径：贴引线一侧小圆角（旗杆），另一侧大圆角。 */
function flagPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, flipped: boolean): void {
  const rFree = Math.min(4, w / 2, h / 2);
  const rPole = Math.min(1, w / 2);
  const rl = flipped ? rFree : rPole;
  const rr = flipped ? rPole : rFree;
  ctx.beginPath();
  ctx.moveTo(x + rl, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rl);
  ctx.arcTo(x, y, x + w, y, rl);
  ctx.closePath();
}

export interface TimelineCanvasOptions {
  getSkin?: () => CustomSkinRenderer | null;
  getRangeHighlights?: () => readonly RangeHighlight[];
  derived: EditorDerivedState;
  clock: EditorClockLike;
  viewport: TimelineViewport;
  selection: EditorSelection;
  /** 拍吸附 divisor（EditorView 工具栏状态）。 */
  getDivisor?: () => number;
  /** 绘制中滑条的显示草稿，独立于实际物件命中与选择。 */
  ghostProvider?: () => GhostState;
  /** 波形层（Phase 5 填充；缺省画占位背景）。 */
  waveform?: WaveformSource | null;
  /** 是否画波形（2026-10-08「视图 → 时间轴波形」；false = 只留红绿线标签道 + 物件轨，缺省 true）。 */
  getWaveformVisible?: () => boolean;
  /** 缩放变化回调（持久化/工具栏显示）。 */
  onZoomChange?: (zoom: number) => void;
  /** 部位聚焦（物件行选中复刻：聚焦节点红环 / 身子色带红描边；2026-10-07）。 */
  getPartFocus?: () => PartFocus | null;
  /** combo 数字位图字体（未就绪 → null 回退 fillText）。 */
  getNumberFont?: () => BitmapNumberFont | null;
  /**
   * 部位级命中回调（2026-10-07 物件轨道部位级点选）：点中物件行物件/部位时触发；
   * wasSoleSelected = 点前是否已整选该物件（首次点 = 整选不聚焦，再点 = 聚焦部位）。
   */
  onPartHit?: (hit: PartHit, wasSoleSelected: boolean) => void;
  onEmptyClick?: () => void;
  /**
   * 时间轴左键按下（2026-10-08 红 / 绿线点击弹浮窗）：点中标签 / 引线 → { row, anchor }；
   * 按在别处 → null（EditorView 据此收起浮窗）。
   */
  onTimingClick?: (hit: { row: TimingPointRow; anchor: TimingAnchor } | null) => void;
  canDragGreenTiming?: () => boolean;
  onGreenTimingMove?: (moves: readonly GreenLineMove[], opts?: { shiftObjectsDelta?: number; shiftObjectIds?: readonly string[] }) => void;
  /** 当前打开浮窗的那条线（高亮 + 锚点上报；null = 没有）。 */
  getActiveTiming?: () => TimingPointRow | null;
  /** 打开中的线每帧上报锚点（浮窗跟着线走；调用方去重）。 */
  onActiveTimingAnchor?: (anchor: TimingAnchor) => void;
  /** 右键快速加音效开关（「功能」菜单，每次右键时查询；缺省 = 关）。 */
  isQuickHitsoundEnabled?: () => boolean;
  /** 右键手势：单击命中的部位（单个节点）/ 框选到的物件（开关关、没命中、框里没物件时不报）。 */
  onQuickHitsound?: (gesture: QuickHitsoundGesture) => void;
  /** 绘制中的右键收尾优先于时间轴快速音效与删除。 */
  onSecondaryAction?: () => boolean;
  onDeleteObject?: (id: string) => void;
  isInputBlocked?: () => boolean;
  /** 拖尾预览发布（2026-10-14 时间轴拖尾）：写入与 PlayfieldCanvas 共用的几何预览（EditorView 持有）。 */
  onGeometryPreview?: (preview: GeometryPreview | null) => void;
  /** 当前几何预览（物件行渲染合并；与 Playfield 同源，拖动中双画布同步）。 */
  getGeometryPreview?: () => GeometryPreview | null;
  /** 拖尾松手提交（EditorView 写 SetSliderSpanStateCommand，一步撤销）。 */
  onSliderTailAdjust?: (objectId: string, spanCount: number) => void;
  /** 时间拖动松手提交；只报实际变化，接收方通过历史写入模型。 */
  onObjectTimeMove?: (changes: readonly ObjectTimeChange[]) => void;
  /** 物件编辑模式开关（音效专注禁止改时间／拖尾；缺省 false = 不可拖）。 */
  isObjectEditing?: () => boolean;
  /**
   * 细分线快速加 / 删红绿线（2026-10-09）：光标在标签道以下靠近红 / 绿线（4px）→ 报「−」对准那条线；
   * 否则停在细分线上（左右 10px）→ 报「+」（视口坐标，y = 时间轴下边缘）；离开 / 拖动中 / 播放中 /
   * 指在标签引线上 → null。与中央播放头重叠时照常显示，按下仍优先拖动播放头。每帧按指针位置重算，变了才报。
   */
  onQuickAddHover?: (hit: QuickAddHit | null) => void;
  /** 绿线区域标记（每帧查询）：物件行下沿画粉色线。 */
  getTimingMarks?: () => TimingMarks;
  /** 协同直播画布覆盖层数据源（成员时间标线、选区环、时间轴光标）。 */
  getLiveOverlay?: () => LiveCanvasOverlaySource | null;
  /** 指针在时间轴上的逻辑坐标上报（timeMs + 归一化纵坐标 0..1；离开时 null）。 */
  onPointerPosition?: (pos: { timeMs: number; normY: number } | null) => void;
  /** 用户主动拖动播放头 scrub（用于自动打断直播跟随）。 */
  onUserScrub?: () => void;
  /** Whether the editor view is currently visible (Keep-Alive). When false, idle rAF skips work. */
  isActive?: () => boolean;
}

function rangeHighlightsSignature(ranges: readonly { start: number; end: number }[] | undefined): string {
  if (!ranges || ranges.length === 0) return '';
  let acc = `${ranges.length}`;
  for (let i = 0; i < ranges.length; i++) acc += `:${ranges[i].start},${ranges[i].end}`;
  return acc;
}

function partFocusSignature(focus: PartFocus | null | undefined): string {
  if (!focus) return '';
  if (focus.kind === 'body') return 'b';
  let acc = `n:${focus.nodeIndices.length}`;
  for (let i = 0; i < focus.nodeIndices.length; i++) acc += `,${focus.nodeIndices[i]}`;
  return acc;
}

interface GreenTimingPreview {
  rows: readonly TimingPointRow[];
  hasRed: boolean;
  moving: ReadonlySet<TimingPointRow>;
  keyMap: ReadonlyMap<string, string>;
  time: number;
  delta: number;
  fineStep: boolean;
  blocked: boolean;
}

type DragState =
  | { mode: 'green-timing'; startX: number; startY: number; moved: boolean; curX: number; pointerId: number;
      startTime: number; anchorRow: TimingPointRow; movingRows: readonly TimingPointRow[];
      modelRevision: number; lastDelta: number; blocked: boolean; shiftWholeMap?: boolean; fineStep?: boolean;
      movingObjectIds?: readonly string[] | null; movingObjectIdSet?: ReadonlySet<string>;
      collisionIndex?: TimingDragCollisionIndex; minObjectTime?: number; maxObjectTime?: number;
      movingObjects?: readonly HitObject[]; refreshObjects?: boolean; lastInput?: string;
      prevRedTime?: number; nextRedTime?: number; initialRowCount?: number }
  | { mode: 'scrub'; startX: number; startY: number; startedOnObject: boolean; moved: boolean; grabbedTime: number; wasPlaying: boolean }
  /** startTime 固定为按下时的时间（ppy TimelineDragBox），startX/Y 只用于区分点击与拖动；
   *  beforeIds = Ctrl/Cmd 起拖前的选择集，逐帧实时并入，否则实时替换。 */
  | { mode: 'box'; startX: number; startY: number; startTime: number; moved: boolean; additive: boolean; curX: number; beforeIds: readonly string[] | null }
  | { mode: 'quick'; startX: number; startY: number; startLocalY: number; startTime: number; moved: boolean; curX: number }
  | { mode: 'tail'; pointerId: number; startX: number; startY: number; startLocalY: number; startTime: number; moved: boolean; curX: number; objectId: string; startSpan: number; lastSpan: number; wasSoleSelected: boolean }
  | { mode: 'time'; startX: number; startY: number; moved: boolean; curX: number; pointerId: number;
      startTime: number; anchorTime: number; earliestTime: number; originals: readonly HitObject[];
      hit: PartHit; wasSoleSelected: boolean; modelRevision: number; selectionRevision: number; lastDelta: number; lastInput?: string };

export class TimelineCanvas {
  private readonly surface: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly derived: EditorDerivedState;
  private readonly beatmap: EditorBeatmap;
  private readonly clock: EditorClockLike;
  private readonly viewport: TimelineViewport;
  private readonly selection: EditorSelection;
  private readonly options: TimelineCanvasOptions;
  private readonly resizeObserver: ResizeObserver;
  private readonly unsubscribeDrag: (() => void) | undefined;
  private readonly hostWindow: Window | null;

  private rafId: number | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastActiveAt = performance.now();
  private disposed = false;
  private renderErrorLogged = false;
  private drag: DragState | null = null;
  /** Shift+点击连续范围选中的锚点物件 ID。 */
  private rangeAnchorId: string | null = null;
  /** 上一帧的红 / 绿线标签布局（命中用）。 */
  private markers: TimingMarker[] = [];
  /** 悬停中的标签键。 */
  private hoverMarkerKey: string | null = null;
  /** 各标签的悬停 / 打开动画进度（0..1；approachHover 逐帧推进）。 */
  private readonly markerAnim = new Map<string, { hover: number; active: number }>();
  private lastRenderAt: number | null = null;
  private paintedViewport: { centerTime: number; visibleDuration: number; viewWidth: number } | null = null;
  /** 指针位置（画布内 CSS px；离开 = null）——细分线快速加线每帧据此重算。 */
  private pointer: { x: number; y: number } | null = null;
  /** 上次上报的细分线命中键（去重）。 */
  private quickAddKey: string | null = null;
  private readonly textWidths = new Map<string, number>();
  /** 空闲跳帧（2026-10-10）：画面输入不变且标签动画已到位就不重画。 */
  private readonly gate = new FrameGate(2500);
  private lastPlacementGhost: GhostState = null;
  private placementRevision = -1;
  private placementPreview: SliderPlacementPreview | null = null;
  private lastGeometryPreview: GeometryPreview | null = null;
  private geometryPreviewRevision = -1;
  private geometryPreviewVersion = 0;
  private geometryPreviewObjects: readonly DerivedObject[] | null = null;
  private geometryPreviewMaxDuration = 0;
  private releaseDragCursor: (() => void) | null = null;
  private lastSkinRevision = 0;
  private lastMarked?: ReadonlySet<string>;
  private marksVersion = 0;
  private timingRevision = -1;
  private timingRows?: readonly TimingPointRow[];
  private preparedTimingRows?: PreparedTimingRows;
  private preparedKiai?: PreparedKiaiIntervals;
  private cachedValidReds?: TimingPointRow[];
  private markCache?: {
    rows: readonly TimingPointRow[];
    revision: number;
    marked: ReadonlySet<string>;
    pending: string | null;
    pendingRow?: TimingPointRow;
    layout: ReturnType<typeof timingMarkRuns>;
  };
  private cachedRedLines: TimingPointRow[] = [];
  private readonly idleStemGradients = new Map<string, CanvasGradient>();
  private readonly hostDocument: Document | null;

  private setCanvasCursor(cursor: string): void {
    this.canvas.style.cursor = cursor;
    if (cursor === 'default') {
      delete this.canvas.dataset.hsbCursor;
    } else {
      this.canvas.dataset.hsbCursor = cursor;
    }
  }

  private setActiveDragCursor(cursor: string | null): void {
    this.releaseDragCursor?.();
    this.releaseDragCursor = cursor ? acquireActiveDragCursor(cursor) : null;
  }

  private updatePlacementPreview(): void {
    const ghost = this.options.ghostProvider?.() ?? null;
    if (ghost === this.lastPlacementGhost && this.placementRevision === this.derived.revision) return;
    this.lastPlacementGhost = ghost;
    this.placementRevision = this.derived.revision;
    this.placementPreview = sliderPlacementPreview(ghost, this.beatmap.data.difficulty.sliderMultiplier,
      this.beatmap.controlPoints, this.derived.formatVersion);
  }

  private refreshGeometryPreview(): void {
    const preview = this.options.getGeometryPreview?.() ?? null;
    if (preview === this.lastGeometryPreview && this.geometryPreviewRevision === this.derived.revision) return;
    this.lastGeometryPreview = preview;
    this.geometryPreviewRevision = this.derived.revision;
    this.geometryPreviewVersion++;
    if (preview) {
      const objects = applyGeometryPreview(this.derived, preview);
      this.geometryPreviewObjects = objects;
      this.geometryPreviewMaxDuration = objects.reduce((max, item) => Math.max(max, item.endTime - item.object.time), 0);
    } else {
      this.geometryPreviewObjects = null;
      this.geometryPreviewMaxDuration = 0;
    }
  }

  constructor(container: HTMLElement, options: TimelineCanvasOptions) {
    this.options = options;
    this.derived = options.derived;
    this.beatmap = options.derived.beatmap;
    this.clock = options.clock;
    this.viewport = options.viewport;
    this.selection = options.selection;

    this.surface = document.createElement('div');
    this.surface.className = 'editor-timeline-surface';
    this.canvas = document.createElement('canvas');
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.display = 'block';
    this.canvas.style.touchAction = 'none';
    this.hostDocument = this.canvas.ownerDocument ?? null;
    this.hostWindow = this.hostDocument?.defaultView ?? null;
    this.hostWindow?.addEventListener('blur', this.onWindowBlur);
    this.hostWindow?.addEventListener('keydown', this.onWindowKeyDown);
    this.hostWindow?.addEventListener('keyup', this.onWindowKeyUp);
    this.hostDocument?.addEventListener('visibilitychange', this.onVisibilityChange);
    // 同 ppy CentreMarker：标记属于固定视口，不参与内容坐标映射或逐帧重画。
    const centreMarker = document.createElement('div');
    centreMarker.className = 'editor-timeline-centre-marker';
    centreMarker.dataset.testid = 'timeline-centre-marker';
    centreMarker.setAttribute('aria-hidden', 'true');
    centreMarker.style.color = COLOURS.playhead;
    this.surface.appendChild(this.canvas);
    this.surface.appendChild(centreMarker);
    container.appendChild(this.surface);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    // Derived state has already recomputed by the time individual events arrive.
    // Only advance a drag's revision for changes known to spare its targets.
    this.unsubscribeDrag = this.beatmap.subscribe?.(event => {
      const drag = this.drag;
      if (!drag && event.type === 'control-points-changed' && this.pointer && !this.hoverMarkerKey) {
        return this.updateCursor(this.pointer.x);
      }
      if (!drag || !('pointerId' in drag)) return;
      if (event.type === 'objects-removed' && !event.objects.length) return this.cancelInputDrag();
      if (drag.mode === 'tail' && event.type === 'control-points-changed') {
        return this.updateTailDrag(drag, drag.curX);
      }
      if (drag.mode === 'green-timing') {
        const segmentObjectsChanged = drag.shiftWholeMap &&
          (event.type === 'objects-added' || event.type === 'objects-removed' || event.type === 'objects-updated');
        if ((event.type === 'control-points-changed' || segmentObjectsChanged) && !this.rebindGreenDrag(drag)) {
          return this.cancelInputDrag();
        }
      } else if (event.type === 'objects-updated' || event.type === 'objects-removed') {
        const changed = new Set(event.objects.map(object => object.id));
        if (drag.mode === 'tail' ? changed.has(drag.objectId) : drag.originals.some(object => changed.has(object.id))) {
          return this.cancelInputDrag();
        }
      }
      if (drag.mode !== 'tail') drag.modelRevision = this.derived.revision;
    });

    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    // 兜底：capture 异常丢失（未收到 up/cancel）时收尾当前拖拽，防事务悬挂。
    this.canvas.addEventListener('lostpointercapture', this.onPointerUp);
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
    this.canvas.addEventListener('pointerleave', this.onPointerLeave);

    this.scheduleFrame();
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

  /** A foreground editor control can cancel a gesture before consuming Escape. */
  cancelInteraction(): void {
    this.cancelInputDrag();
  }

  private lastDpr = 1;

  dispose(): void {
    this.unsubscribeDrag?.();
    if (this.drag?.mode === 'time' || this.drag?.mode === 'tail' || this.drag?.mode === 'green-timing') this.cancelInputDrag();
    this.setActiveDragCursor(null);
    this.options.onQuickAddHover?.(null);
    this.hostWindow?.removeEventListener('blur', this.onWindowBlur);
    this.hostWindow?.removeEventListener('keydown', this.onWindowKeyDown);
    this.hostWindow?.removeEventListener('keyup', this.onWindowKeyUp);
    this.hostDocument?.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.idleStemGradients.clear();
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('lostpointercapture', this.onPointerUp);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.surface.remove();
  }

  private resize(): void {
    const parent = this.surface.parentElement;
    if (!parent) return;
    const dpr = effectiveCanvasDpr('timeline', window.devicePixelRatio || 1, this.hostDocument);
    this.lastDpr = dpr;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.idleStemGradients.clear();
    this.paintedViewport = null;
    this.viewport.setWidth(w);
    this.gate.invalidate();
  }

  private get divisor(): number {
    return this.options.getDivisor?.() ?? 4;
  }

  // ---- 交互 ----

  private localX(e: PointerEvent | WheelEvent | MouseEvent): number {
    const rect = this.canvas.getBoundingClientRect();
    return e.clientX - rect.left;
  }

  private localY(e: PointerEvent | MouseEvent): number {
    return e.clientY - this.canvas.getBoundingClientRect().top;
  }

  private objectRowCenterY(): number {
    const h = this.canvas.clientHeight || this.canvas.getBoundingClientRect().height;
    const objectRowTop = Math.max(0, h - LAYOUT.objectRowHeight);
    return (objectRowTop + h) / 2;
  }

  private onWheel = (e: WheelEvent): void => {
    // 同 lazer ZoomableScrollContainer 默认 focusPoint：以中央当前时间缩放。
    // 其余不拦截——冒泡到编辑器根：Ctrl+滚轮 = 节奏细分，普通滚轮 = 调时间（routeWheel）。
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1; // 行滚动 → 像素
    const factor = Math.pow(1.002, -e.deltaY * unit);
    this.viewport.zoomBy(factor);
    this.viewport.saveTimelineZoom(this.beatmap.data.editor);
    this.options.onZoomChange?.(visibleMsToZoom(this.viewport.visibleDuration));
  };

  private pickObjectPart(time: number, y: number, preferred?: ReadonlySet<string>): PartHit | null {
    const dyPx = y - this.objectRowCenterY();
    if (Math.abs(dyPx) > OBJECT_ROW_RADIUS) return null;
    const pxPerMs = this.viewport.pxPerMs;
    if (!(pxPerMs > 0)) return null;
    const radiusMs = OBJECT_ROW_RADIUS / pxPerMs;
    const tolMs = LAYOUT.hitTolerancePx / pxPerMs;
    const bodyRadiusPx = OBJECT_ROW_RADIUS / CIRCLE_BODY_RATIO;
    const vertical = {
      dyPx,
      pxPerMs,
      radiusPx: OBJECT_ROW_RADIUS,
      bodyRadiusPx,
      spinnerBodyHalfHeightPx: this.options.getSkin?.() ? bodyRadiusPx : OBJECT_ROW_RADIUS * 0.62 + 1,
    };
    const objects = queryObjectsTouchingWindow(this.derived.objects, time, time, this.derived.maxDuration, Math.max(radiusMs, tolMs));
    if (preferred && preferred.size > 0) {
      for (let i = objects.length - 1; i >= 0; i--) {
        if (!preferred.has(objects[i].object.id)) continue;
        const part = hitTestTimelineObjectPart(objects[i], time, radiusMs, tolMs, vertical);
        if (part) return { objectId: objects[i].object.id, part };
      }
    }
    for (let i = objects.length - 1; i >= 0; i--) {
      const part = hitTestTimelineObjectPart(objects[i], time, radiusMs, tolMs, vertical);
      if (part) return { objectId: objects[i].object.id, part };
    }
    return null;
  }

  private getRedLines(): TimingPointRow[] {
    const rows = this.beatmap.controlPoints.rows;
    if (this.timingRevision !== this.derived.revision || this.timingRows !== rows) {
      this.timingRows = rows;
      this.timingRevision = this.derived.revision;
      this.cachedRedLines = rows.filter(row => row.uninherited);
      this.cachedValidReds = undefined;
      this.preparedTimingRows = undefined;
      this.preparedKiai = undefined;
    }
    return this.cachedRedLines;
  }

  private validRedLines(): TimingPointRow[] {
    const reds = this.getRedLines();
    return this.cachedValidReds ??= reds.filter(row =>
      Number.isFinite(row.time) && Number.isFinite(row.beatLength) && row.beatLength > 0)
      .sort((a, b) => a.time - b.time);
  }

  private getPreparedKiai(): PreparedKiaiIntervals {
    this.getRedLines();
    return this.preparedKiai ??= buildKiaiIntervals(this.beatmap.controlPoints.rows);
  }

  private getPreparedTimingRows(): PreparedTimingRows {
    this.getRedLines();
    return this.preparedTimingRows ??= prepareTimingRows(this.beatmap.controlPoints.rows);
  }

  private nextRedLineTimeAfter(start: number, reds: readonly TimingPointRow[]): number {
    if (!reds.length) return Infinity;
    if (start < reds[0].time) return reds[0].time;
    return reds[activeRedLineIndex(start, reds) + 1]?.time ?? Infinity;
  }

  private tailDragBounds(item: DerivedObject, reds: readonly TimingPointRow[]) {
    const { object, endTime, spanDuration } = item;
    if (object.kind !== 'slider' || !Number.isFinite(object.time) || !Number.isFinite(endTime) ||
        !(spanDuration > 0) || !Number.isFinite(spanDuration)) return null;
    const next = this.nextRedLineTimeAfter(object.time, reds);
    const tolerance = Math.max(1e-6, spanDuration * 1e-9);
    const upper = Math.min(MAX_SLIDER_SPAN_COUNT, Math.floor((next - object.time + tolerance) / spanDuration));
    return endTime <= next + tolerance && object.spanCount <= upper ? { next, upper } : null;
  }

  private paintedTimeOffset(): number {
    const painted = this.paintedViewport;
    const { centerTime, visibleDuration, viewWidth } = this.viewport;
    if (!this.clock.isPlaying || !painted || painted.visibleDuration !== visibleDuration || painted.viewWidth !== viewWidth) return 0;
    return painted.centerTime - centerTime;
  }

  private pressTime(x: number): number {
    return this.viewport.xToTime(x) + this.paintedTimeOffset();
  }

  private pointerTarget(x: number, y: number, additive: boolean, shift: boolean, pressTime?: number) {
    const inRow = y >= Math.max(LAYOUT.controlRowHeight, this.canvas.clientHeight - LAYOUT.objectRowHeight);
    // Selection works across the timeline. Only the object row owns geometry drags.
    const editing = inRow && !additive && !!this.options.isObjectEditing?.();
    const hit = pressTime !== undefined || editing
      ? this.pickObjectPart(pressTime ?? this.viewport.xToTime(x), y, additive ? undefined : this.selection.ids) : null;
    const rangeSelect = shift && !additive && !!hit;
    const editable = editing && !shift && !!hit;
    const tailItem = editable && hit?.part.kind === 'tail' && this.options.onSliderTailAdjust
      ? this.derived.objects.find(candidate => candidate.object.id === hit.objectId)
      : undefined;
    const tail = !!tailItem && !!this.tailDragBounds(tailItem, this.validRedLines());
    const canMoveTime = editable && !!this.options.onObjectTimeMove;
    const scrub = !rangeSelect && !tailItem && !canMoveTime && Math.abs(x - this.centreMarkerX) <= LAYOUT.playheadGrabPx;
    return { hit, tail, tailItem, canMoveTime, rangeSelect, scrub };
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (this.options.isInputBlocked?.()) { this.cancelInputDrag(e); return; }
    if (this.drag && 'pointerId' in this.drag) {
      if (e.pointerId !== this.drag.pointerId) return;
      this.cancelInputDrag(e);
    }
    if (e.button === 2) {
      e.preventDefault?.();
      if (this.options.onSecondaryAction?.()) { this.cancelInputDrag(e); return; }
      // 右键快速加音效：单击 / 拖框，松手结算（finishQuick）。
      if (!this.options.isQuickHitsoundEnabled?.()) {
        const y = this.localY(e);
        if (y >= Math.max(LAYOUT.controlRowHeight, this.canvas.getBoundingClientRect().height - LAYOUT.objectRowHeight)) {
          const hit = this.pickObjectPart(this.pressTime(this.localX(e)), y);
          if (hit) this.options.onDeleteObject?.(hit.objectId);
        }
        return;
      }
      if (this.drag) this.finalizeDrag(this.drag);
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // 合成事件的 pointerId 可能不支持 capture
      }
      const x = this.localX(e);
      this.drag = { mode: 'quick', startX: x, startY: e.clientY, startLocalY: this.localY(e), startTime: this.pressTime(x), moved: false, curX: x };
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault?.();
    if (typeof document !== 'undefined') {
      const active = document.activeElement as HTMLElement | null;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)) {
        active.blur?.();
      }
    }
    const sel = typeof window !== 'undefined' ? window.getSelection?.() : null;
    if (sel && !sel.isCollapsed) sel.removeAllRanges?.();
    // 上一次拖拽异常中断（丢失 pointerup/cancel）时先收尾，避免事务悬挂。
    if (this.drag) this.finalizeDrag(this.drag);
    const x = this.localX(e);
    const y = this.localY(e);
    // 0. 红 / 绿线标签 / 短引线 → 点击弹浮窗（优先于播放头：标签只在控制条与时间轴上部）。
    const marker = this.pickMarker(x, y);
    if (marker) {
      if ((marker.kind === 'green' || marker.kind === 'red') &&
          this.options.canDragGreenTiming?.() && this.options.onGreenTimingMove) {
        const rows = this.beatmap.controlPoints.rows;
        // 输入框失焦可能已提交修改，不能对上一帧的过期行启动事务。
        if (!rows.includes(marker.row)) return;
        try { this.canvas.setPointerCapture(e.pointerId); } catch { /* 合成事件可能不支持 capture */ }
        const segment = marker.kind === 'red' && e.shiftKey
          ? collectRedLineSegmentScope(marker.row, rows, this.beatmap.data.hitObjects)
          : null;
        this.drag = {
          mode: 'green-timing', startX: x, startY: e.clientY, moved: false, curX: x, pointerId: e.pointerId,
          startTime: this.pressTime(x), anchorRow: marker.row,
          modelRevision: this.derived.revision, lastDelta: 0, blocked: false,
          ...(segment ? {
            movingRows: segment.movingRows, movingObjectIds: segment.movingObjectIds,
            prevRedTime: segment.prevRedTime, nextRedTime: segment.nextRedTime,
            initialRowCount: rows.length, shiftWholeMap: true, fineStep: e.ctrlKey || e.metaKey,
          } : { movingRows: collectDraggableTimingLines(marker.row, rows, this.options.getTimingMarks?.()) }),
        };
        this.prepareGreenDrag(this.drag);
        return;
      }
      this.options.onTimingClick?.({ row: marker.row, anchor: this.timingAnchor(marker.row.time) });
      return;
    }
    this.options.onTimingClick?.(null);
    this.setHoverMarker(null);
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // 合成事件的 pointerId 可能不支持 capture；不影响后续监听。
    }
    const time = this.pressTime(x);
    const additive = e.ctrlKey || e.metaKey;
    const { hit, tail, tailItem, canMoveTime, rangeSelect, scrub } = this.pointerTarget(x, y, additive, e.shiftKey, time);
    if (scrub) {
      this.paintedViewport = null;
      this.options.onUserScrub?.();
      const wasPlaying = this.clock.isPlaying;
      this.clock.pause();
      this.viewport.followTime(this.clock.currentTime);
      this.drag = {
        mode: 'scrub',
        startX: x,
        startY: e.clientY,
        startedOnObject: !!hit,
        moved: false,
        grabbedTime: this.viewport.xToTime(x),
        wasPlaying,
      };
      this.setActiveDragCursor('ew-resize');
      return;
    }

    // 2. 物件／部位：普通点击保留选择与聚焦，物件轨拖动可修改时间。
    // 部位级命中（节点圈 → 头/折返/尾，色带 → body）——首次点 = 整选，已整选再点 = 聚焦该部位
    // （物件轨道可单选特定节点；音效编辑经选中联动面板与 W/E/R 快捷键）。
    // 已选中物件优先（2026-10-14 用户定）：重叠时再点仍命中选中物件；Ctrl/Cmd 加选仍按上层。
    if (hit) {
      const wasSoleSelected = this.selection.size === 1 && this.selection.has(hit.objectId);
      if (rangeSelect) {
        const objects = this.beatmap.objects;
        const hitIdx = objects.findIndex((o) => o.id === hit.objectId);
        const anchorId = this.rangeAnchorId && this.beatmap.getObject(this.rangeAnchorId)
          ? this.rangeAnchorId
          : objects.find((o) => this.selection.has(o.id))?.id ?? null;
        const anchorIdx = anchorId ? objects.findIndex((o) => o.id === anchorId) : -1;
        if (hitIdx >= 0 && anchorIdx >= 0) {
          const from = Math.min(anchorIdx, hitIdx);
          const to = Math.max(anchorIdx, hitIdx);
          this.selection.setRange(objects.slice(from, to + 1).map((o) => o.id));
        } else {
          this.selection.select(hit.objectId);
          this.rangeAnchorId = hit.objectId;
        }
        this.options.onPartHit?.(hit, false);
        return;
      }
      if (tail && tailItem?.object.kind === 'slider') {
        this.rangeAnchorId = hit.objectId;
        if (!wasSoleSelected) this.selection.select(hit.objectId);
        this.drag = {
          mode: 'tail', pointerId: e.pointerId,
          startX: x,
          startY: e.clientY,
          startLocalY: y,
          startTime: time,
          moved: false,
          curX: x,
          objectId: hit.objectId,
          startSpan: tailItem.object.spanCount,
          lastSpan: tailItem.object.spanCount,
          wasSoleSelected,
        };
        this.setActiveDragCursor('ew-resize');
        return;
      }
      this.rangeAnchorId = hit.objectId;
      if (e.ctrlKey || e.metaKey) this.selection.toggle(hit.objectId);
      else if (!this.selection.has(hit.objectId)) this.selection.select(hit.objectId);
      else if (!canMoveTime && this.selection.size > 1) this.selection.select(hit.objectId);
      if (canMoveTime) {
        const originals = this.beatmap.objects.filter(object => this.selection.has(object.id)).map(object => structuredClone(object));
        this.drag = { mode: 'time', startX: x, startY: e.clientY, moved: false, curX: x, pointerId: e.pointerId,
          startTime: time, anchorTime: this.beatmap.getObject(hit.objectId)!.time,
          earliestTime: originals.reduce((min, object) => Math.min(min, object.time), Infinity), originals, hit, wasSoleSelected,
          modelRevision: this.derived.revision, selectionRevision: this.selection.revision, lastDelta: 0 };
        this.setActiveDragCursor('grabbing');
      } else this.options.onPartHit?.(hit, wasSoleSelected);
      return;
    }

    // 3. 空白 → 框选
    const boxAdditive = e.ctrlKey || e.metaKey;
    this.drag = {
      mode: 'box', startX: x, startY: e.clientY, startTime: time, moved: false, additive: boxAdditive, curX: x,
      beforeIds: boxAdditive ? [...this.selection.ids] : null,
    };
  };

  private onPointerLeave = (): void => {
    this.pointer = null;
    this.options.onPointerPosition?.(null);
    if (!this.drag) {
      this.setHoverMarker(null);
      this.setCanvasCursor('default');
    }
  };

  /** 静止引线下端（时间轴上部 stemIdleFrac）。 */
  private stemIdleBottom(): number {
    const controlH = LAYOUT.controlRowHeight;
    const objectRowTop = Math.max(controlH, this.canvas.clientHeight - LAYOUT.objectRowHeight);
    return controlH + (objectRowTop - controlH) * MARKER.stemIdleFrac;
  }

  /** 标签 / 短引线命中（悬停或打开中的标签按展开宽度判定）。 */
  private pickMarker(x: number, y: number): TimingMarker | null {
    const active = this.options.getActiveTiming?.() ?? null;
    return pickTimingMarker(this.markers, { x, y }, {
      stemBottom: this.stemIdleBottom(),
      expandedKey: this.hoverMarkerKey ?? (active ? active.id ?? timingMarkerKey(active) : null),
    });
  }

  /** 悬停标签变化（动画在 render 里推进）；原生 title 兜底提示「可点击」。 */
  private setHoverMarker(m: TimingMarker | null): void {
    const key = m?.id ?? null;
    if (!m && key === this.hoverMarkerKey) return;
    this.hoverMarkerKey = key;
    if (m && this.options.canDragGreenTiming?.() && this.options.onGreenTimingMove) {
      this.canvas.title = `点击编辑${m.kind === 'red' ? '红' : '绿'}线音效 · 左右拖动调整位置（吸附细分线）`;
      return;
    }
    this.canvas.title = m ? `点击编辑这条${m.kind === 'red' ? '红' : '绿'}线的音效（音效组 / 序号 / 音量）` : '';
  }

  /** 线的浮窗锚点（视口坐标）。 */
  private timingAnchor(time: number): TimingAnchor {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: rect.left + this.viewport.timeToX(time - this.paintedTimeOffset()),
      top: rect.top + LAYOUT.controlRowHeight,
      minX: rect.left,
      maxX: rect.right,
    };
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (this.drag && 'pointerId' in this.drag && e.pointerId !== this.drag.pointerId) return;
    if (this.options.isInputBlocked?.()) { this.cancelInputDrag(e); return; }
    // 鼠标左键尚未松开时再按右键，浏览器只发 pointermove（button=2/buttons=3）。
    if (e.button === 2 && (e.buttons & 2) !== 0 && this.options.onSecondaryAction?.()) {
      e.preventDefault?.();
      this.cancelInputDrag(e);
      return;
    }
    const drag = this.drag;
    if (drag?.mode === 'green-timing' && !this.greenDragValid(drag)) { this.cancelInputDrag(e); return; }
    if (drag?.mode === 'time') {
      if (!this.timeDragValid(drag)) { this.cancelInputDrag(e); return; }
    }
    this.pointer = { x: this.localX(e), y: this.localY(e) };
    if (this.options.onPointerPosition && this.canvas.clientHeight > 0) {
      this.options.onPointerPosition({
        timeMs: this.viewport.xToTime(this.pointer.x),
        normY: Math.max(0, Math.min(1, this.pointer.y / this.canvas.clientHeight)),
      });
    }
    if (!drag) {
      const x = this.localX(e);
      const hit = this.pickMarker(x, this.pointer.y);
      this.setHoverMarker(hit);
      if (hit) this.setCanvasCursor('pointer');
      else this.updateCursor(x, e);
      return;
    }
    const x = this.localX(e);
    if (!drag.moved) {
      const dy = e.clientY - drag.startY;
      if (drag.mode === 'green-timing') {
        if (Math.abs(x - drag.startX) < LAYOUT.dragThresholdPx) return;
        this.options.onTimingClick?.(null);
        this.setHoverMarker(null);
        this.setActiveDragCursor('ew-resize');
      } else if (Math.hypot(x - drag.startX, dy) < LAYOUT.dragThresholdPx) {
        return;
      }
      drag.moved = true;
    }

    const viewport = this.viewport;
    switch (drag.mode) {
      case 'green-timing':
        drag.curX = x;
        drag.fineStep = !!(drag.shiftWholeMap && (e.ctrlKey || e.metaKey));
        this.updateGreenTimingDrag(drag);
        break;
      case 'scrub': {
        // 内容跟随光标，播放头固定居中；时钟同步到中心时间。
        this.clock.seek(drag.grabbedTime - (x - viewport.viewWidth / 2) / viewport.pxPerMs);
        // 曲首／曲尾由时钟夹紧，内容要对齐实际接受的时间（含音频偏移）。
        viewport.followTime(this.clock.currentTime);
        break;
      }
      case 'box':
      case 'quick': {
        drag.curX = x;
        break;
      }
      case 'time': {
        drag.curX = x;
        this.updateTimeDrag(drag);
        break;
      }
      case 'tail':
        this.updateTailDrag(drag, x);
        break;
    }
  };

  private updateTailDrag(drag: Extract<DragState, { mode: 'tail' }>, x: number): void {
    drag.curX = x;
    const item = this.derived.objects.find(candidate => candidate.object.id === drag.objectId);
    const time = this.viewport.xToTime(x);
    if (!this.options.isObjectEditing?.() || !item || item.object.kind !== 'slider' || !Number.isFinite(time)) {
      this.cancelInputDrag();
      return;
    }
    const reds = this.validRedLines();
    const bounds = this.tailDragBounds(item, reds);
    if (!bounds) {
      this.cancelInputDrag();
      return;
    }
    if (!drag.moved) return;
    const start = item.object.time;
    const { next, upper } = bounds;
    const pointer = Math.min(next, Math.max(start, time));
    const snapped = Math.min(next, snapTimeToGridLine(pointer, reds, this.divisor));
    const lower = x >= drag.startX ? drag.startSpan : 1;
    const spanCount = Math.max(lower, Math.min(upper, Math.round((snapped - start) / item.spanDuration)));
    if (spanCount === drag.lastSpan) return;
    drag.lastSpan = spanCount;
    const slider = structuredClone(item.object);
    slider.spanCount = spanCount;
    resizeSliderSpanArrays(slider, spanCount);
    this.options.onGeometryPreview?.({ objects: [slider] });
  }

  private onPointerUp = (e?: PointerEvent): void => {
    const drag = this.drag;
    if (drag && 'pointerId' in drag && e && e.pointerId !== drag.pointerId) return;
    if (e?.type === 'pointercancel' || e?.type === 'lostpointercapture') { this.cancelInputDrag(e); return; }
    if (this.options.isInputBlocked?.()) { this.cancelInputDrag(e); return; }
    if (drag?.mode === 'tail' && drag.moved && e) {
      this.updateTailDrag(drag, this.localX(e));
      if (!this.drag) return;
    }
    if (drag?.mode === 'green-timing') {
      if (!this.greenDragValid(drag)) { this.cancelInputDrag(e); return; }
      if (drag.moved && e) {
        drag.curX = this.localX(e);
        drag.fineStep = !!(drag.shiftWholeMap && (e.ctrlKey || e.metaKey));
        this.updateGreenTimingDrag(drag);
      }
    }
    if (drag?.mode === 'time') {
      if (!this.timeDragValid(drag)) {
        this.cancelInputDrag(e); return;
      }
      if (drag.moved && e) {
        // 只更新松手坐标，沿用最后一帧可见视口，避免把卡顿时间写入物件。
        drag.curX = this.localX(e);
        this.updateTimeDrag(drag);
      }
    }
    this.drag = null;
    this.setActiveDragCursor(null);
    if (this.pointer) {
      const hit = this.pickMarker(this.pointer.x, this.pointer.y);
      if (hit) this.setCanvasCursor('pointer');
      else this.updateCursor(this.pointer.x, e);
    }
    if (!drag) return;
    // 最后一帧到松手之间播放可能继续推进，指针也可能移动：用最新时钟和松手位置终算。
    // 起点的谱面时间不变，不因播放、缩放或起点离屏而重取。
    if (e && (drag.mode === 'box' || drag.mode === 'quick') && drag.moved) {
      this.viewport.followTime(this.clock.currentTime);
      drag.curX = this.localX(e);
    }
    this.finalizeDrag(drag);
  };

  /** 输入被接管或草稿收尾时取消旧手势，不补做旧框选或音效。 */
  private cancelInputDrag(e?: PointerEvent): void {
    const drag = this.drag;
    this.drag = null;
    this.pointer = null;
    this.setActiveDragCursor(null);
    this.setHoverMarker(null);
    this.setCanvasCursor('default');
    if (drag?.mode === 'scrub' && drag.wasPlaying) this.clock.play();
    if (drag?.mode === 'tail' || drag?.mode === 'time' || (drag?.mode === 'green-timing' && drag.shiftWholeMap)) {
      this.options.onGeometryPreview?.(null);
    }
    const pointerId = drag && 'pointerId' in drag ? drag.pointerId : e?.pointerId;
    if (drag && pointerId !== undefined) {
      try { this.canvas.releasePointerCapture(pointerId); } catch { /* capture may already be released */ }
    }
    if (drag) this.gate.invalidate();
  }

  private onWindowBlur = (): void => { if (this.drag) this.cancelInputDrag(); };
  private onWindowKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.drag) this.cancelInputDrag();
    else this.updateTimingDragModifier(event);
  };
  private onWindowKeyUp = (event: KeyboardEvent): void => {
    this.updateTimingDragModifier(event);
  };

  private updateTimingDragModifier(event: KeyboardEvent): void {
    if (event.key !== 'Control' && event.key !== 'Meta') return;
    const drag = this.drag;
    if (drag?.mode !== 'green-timing' || !drag.shiftWholeMap) return;
    if (!this.greenDragValid(drag)) { this.cancelInputDrag(); return; }
    const nextFine = !!(event.ctrlKey || event.metaKey);
    if (Boolean(drag.fineStep) === nextFine) return;
    drag.fineStep = nextFine;
    if (drag.moved) {
      this.updateGreenTimingDrag(drag);
      this.gate.invalidate();
    }
  }

  // Even identical lines at one timestamp have independent live identities.
  private prepareGreenDrag(drag: Extract<DragState, { mode: 'green-timing' }>): void {
    drag.lastInput = undefined;
    drag.collisionIndex = buildTimingDragCollisionIndex(drag.movingRows, this.beatmap.controlPoints.rows);
    if (!drag.shiftWholeMap) return;
    const objects = this.beatmap.data.hitObjects;
    const ids = drag.movingObjectIds == null ? null : (drag.movingObjectIdSet ??= new Set(drag.movingObjectIds));
    drag.movingObjects = ids ? objects.filter(object => ids.has(object.id)) : objects;
    drag.minObjectTime = Infinity;
    drag.maxObjectTime = -Infinity;
    for (const object of drag.movingObjects) {
      drag.minObjectTime = Math.min(drag.minObjectTime, object.time);
      drag.maxObjectTime = Math.max(drag.maxObjectTime, object.time);
    }
  }

  private rebindGreenDrag(drag: Extract<DragState, { mode: 'green-timing' }>): boolean {
    const rows = this.beatmap.controlPoints.rows;
    if (drag.initialRowCount !== undefined && rows.length !== drag.initialRowCount) return false;
    const moving: TimingPointRow[] = [];
    for (const before of drag.movingRows) {
      const row = before.id && this.beatmap.getTimingPointById(before.id);
      if (!row || row.uninherited !== before.uninherited || row.time !== before.time ||
          !Object.is(row.beatLength, before.beatLength) || row.meter !== before.meter ||
          row.sampleSet !== before.sampleSet || row.sampleIndex !== before.sampleIndex ||
          row.volume !== before.volume || row.effects !== before.effects) return false;
      moving.push(row);
    }
    const anchor = moving.find(row => row.id === drag.anchorRow.id);
    if (!anchor) return false;
    if (drag.movingObjectIds != null) {
      // 远端可能移动了相邻红线，或把一条绿线移入本段，行数仍然相同。
      const scope = collectRedLineSegmentScope(anchor, rows, this.beatmap.data.hitObjects);
      if (scope.prevRedTime !== drag.prevRedTime || scope.nextRedTime !== drag.nextRedTime ||
          scope.movingRows.length !== moving.length) return false;
      const ids = drag.movingObjectIdSet ??= new Set(drag.movingObjectIds);
      if (scope.movingObjectIds?.length !== ids.size || scope.movingObjectIds.some(id => !ids.has(id))) return false;
    }
    drag.anchorRow = anchor;
    drag.movingRows = moving;
    this.prepareGreenDrag(drag);
    drag.refreshObjects = drag.shiftWholeMap && drag.lastDelta !== 0;
    if (drag.lastDelta !== 0) {
      // 把上次位移当作一个完整步长，原样复查落点，避免重新吸附或回退到已被占用的位置。
      const { blocked, delta } = resolveTimingLineDragDelta({
        anchorRow: anchor, movingRows: moving, allRows: rows, collisionIndex: drag.collisionIndex,
        minObjectTime: drag.minObjectTime, maxObjectTime: drag.maxObjectTime,
        pointerDeltaMs: drag.lastDelta, stepMs: Math.abs(drag.lastDelta), lastValidDelta: 0,
        redLines: [], divisor: this.divisor, prevRedTime: drag.prevRedTime, nextRedTime: drag.nextRedTime,
      });
      if (blocked || delta !== drag.lastDelta) return false;
    }
    return true;
  }

  private greenDragValid(drag: Extract<DragState, { mode: 'green-timing' }>): boolean {
    // 仅移动时间点的空区间仍可操作。包含物件时，预览与松手提交都遵循物件编辑权限。
    const movesObjects = drag.shiftWholeMap && (drag.movingObjectIds?.length ?? this.beatmap.data.hitObjects.length) > 0;
    return !this.options.isInputBlocked?.() && !!this.options.canDragGreenTiming?.() &&
      (!movesObjects || !!this.options.isObjectEditing?.()) && this.derived.revision === drag.modelRevision;
  }

  private dragInputChanged(drag: Extract<DragState, { mode: 'time' | 'green-timing' }>): boolean {
    const { centerTime, visibleDuration, viewWidth } = this.viewport;
    const key = [drag.curX, centerTime, visibleDuration, viewWidth, drag.mode === 'green-timing' && drag.fineStep,
      this.divisor, this.derived.revision].join('|');
    if (key === drag.lastInput) return false;
    drag.lastInput = key;
    return true;
  }

  private updateGreenTimingDrag(drag: Extract<DragState, { mode: 'green-timing' }>): void {
    if (!this.dragInputChanged(drag)) return;
    const allRows = this.beatmap.controlPoints.rows;
    const { movingObjects: objects, minObjectTime, maxObjectTime, collisionIndex } = drag;
    const prevDelta = drag.lastDelta;
    const { delta, blocked } = resolveTimingLineDragDelta({
      anchorRow: drag.anchorRow, movingRows: drag.movingRows, allRows,
      pointerDeltaMs: this.viewport.xToTime(drag.curX) - drag.startTime,
      redLines: this.getRedLines(), divisor: this.divisor, lastValidDelta: drag.lastDelta, collisionIndex,
      ...(objects?.length ? { minObjectTime, maxObjectTime } : {}),
      prevRedTime: drag.prevRedTime, nextRedTime: drag.nextRedTime,
      ...(drag.fineStep ? { stepMs: 1 } : {}),
    });
    drag.lastDelta = delta;
    drag.blocked = blocked;
    if (objects && (drag.refreshObjects || (objects.length && delta !== prevDelta))) {
      drag.refreshObjects = false;
      this.options.onGeometryPreview?.(!objects.length || (delta === 0 && drag.movingObjectIds == null)
        ? null
        : { objects: previewObjectTimes(objects, delta), timeShiftDelta: delta });
    }
  }

  private timeDragValid(drag: Extract<DragState, { mode: 'time' }>): boolean {
    return !!this.options.isObjectEditing?.() && !this.options.isInputBlocked?.() &&
      this.derived.revision === drag.modelRevision && this.selection.revision === drag.selectionRevision;
  }

  private updateTimeDrag(drag: Extract<DragState, { mode: 'time' }>): void {
    if (!this.dragInputChanged(drag)) return;
    const delta = objectTimeDragDelta(drag.anchorTime, drag.earliestTime,
      this.viewport.xToTime(drag.curX) - drag.startTime, this.getRedLines(), this.divisor);
    if (delta === drag.lastDelta) return;
    drag.lastDelta = delta;
    this.options.onGeometryPreview?.(delta === 0 ? null : { objects: previewObjectTimes(drag.originals, delta) });
  }

  /** 拖拽收尾：恢复播放／框选／部位聚焦／时间移动／拖尾折返。 */
  private finalizeDrag(drag: DragState): void {
    if (drag.mode === 'green-timing') {
      if (drag.shiftWholeMap) this.options.onGeometryPreview?.(null);
      if (!this.greenDragValid(drag)) return;
      if (!drag.moved) {
        this.options.onTimingClick?.({ row: drag.anchorRow, anchor: this.timingAnchor(drag.anchorRow.time) });
      } else if (drag.lastDelta !== 0) {
        if (drag.shiftWholeMap) {
          this.options.onGreenTimingMove?.(buildGreenLineMoves(drag.movingRows, drag.lastDelta), {
            shiftObjectsDelta: drag.lastDelta,
            ...(drag.movingObjectIds != null ? { shiftObjectIds: drag.movingObjectIds } : {}),
          });
        } else {
          this.options.onGreenTimingMove?.(buildGreenLineMoves(drag.movingRows, drag.lastDelta));
        }
      }
      return;
    }
    if (drag.mode === 'time') {
      this.options.onGeometryPreview?.(null);
      if (!drag.moved) {
        if (this.selection.size > 1 && this.selection.has(drag.hit.objectId)) {
          this.selection.select(drag.hit.objectId);
        }
        this.options.onPartHit?.(drag.hit, drag.wasSoleSelected);
      } else if (drag.lastDelta !== 0 && this.timeDragValid(drag)) {
        this.options.onObjectTimeMove?.(previewObjectTimes(drag.originals, drag.lastDelta).map(object =>
          object.kind === 'spinner' ? { id: object.id, time: object.time, endTime: object.endTime } : { id: object.id, time: object.time }));
      }
      return;
    }
    if (drag.mode === 'quick') {
      this.finishQuick(drag);
      return;
    }
    if (drag.mode === 'tail') {
      this.options.onGeometryPreview?.(null);
      if (drag.moved && drag.lastSpan !== drag.startSpan) {
        this.options.onSliderTailAdjust?.(drag.objectId, drag.lastSpan);
      } else if (!drag.moved) {
        // 未拖动 = 普通部位点选（按按下前是否已整选决定只整选还是聚焦尾节点）。
        const hit = this.pickObjectPart(drag.startTime, drag.startLocalY, this.selection.ids);
        if (hit && hit.objectId === drag.objectId) this.options.onPartHit?.(hit, drag.wasSoleSelected);
      }
      return;
    }
    if (drag.moved) {
      if (drag.mode === 'scrub' && drag.wasPlaying) this.clock.play();
      // 框选：选择已在拖动中实时结算（ppy），松手只按最终位置补一次（setRange 无变化不发事件）。
      else if (drag.mode === 'box') this.updateBoxSelection(drag);
      return;
    }

    // 点击（未拖动）
    if (drag.mode === 'box') {
      if (!drag.additive) this.selection.clear();
      this.options.onEmptyClick?.();
    }
    if (drag.mode === 'scrub') {
      if (!drag.startedOnObject) this.options.onEmptyClick?.();
      if (drag.wasPlaying) this.clock.play();
    }
  }

  /** ppy TimelineDragBox：固定起点时间，终点取当前指针时间；绘制和实际选中范围共用，允许反拖及起点离屏。 */
  private boxTimeRange(drag: Extract<DragState, { mode: 'box' | 'quick' }>): [number, number] {
    const endTime = this.viewport.xToTime(drag.curX);
    return [Math.min(drag.startTime, endTime), Math.max(drag.startTime, endTime)];
  }

  /**
   * 用户最新要求：圆圈／轨道可见外缘接触范围即选中，按实际绘制半径换算时间容差；
   * 不把点击容差、选中蓝环或中点作为判据。拖动中逐帧调用（frame）与松手终算各一次；
   * Ctrl/Cmd 起拖 = 并入起拖前已选（selectionBeforeDrag 语义），否则整体替换——setRange 自带无变化不发事件。
   */
  private updateBoxSelection(drag: Extract<DragState, { mode: 'box' }>): void {
    const [t0, t1] = this.boxTimeRange(drag);
    const ids = queryObjectsTouchingWindow(this.derived.objects, t0, t1, this.derived.maxDuration,
      OBJECT_ROW_RADIUS / this.viewport.pxPerMs).map((d) => d.object.id);
    this.selection.setRange(drag.beforeIds ? [...drag.beforeIds, ...ids] : ids);
  }

  /** 右键松手：拖过 = 按与左键相同的外缘相交范围选中并报物件；没拖 = 选中并报单击命中的部位。 */
  private finishQuick(drag: Extract<DragState, { mode: 'quick' }>): void {
    if (drag.moved) {
      const [t0, t1] = this.boxTimeRange(drag);
      const ids = queryObjectsTouchingWindow(this.derived.objects, t0, t1, this.derived.maxDuration,
        OBJECT_ROW_RADIUS / this.viewport.pxPerMs).map((d) => d.object.id);
      if (ids.length === 0) return;
      this.selection.setRange(ids);
      this.options.onQuickHitsound?.({ kind: 'box', objectIds: ids });
      return;
    }
    const hit = this.pickObjectPart(drag.startTime, drag.startLocalY);
    if (!hit) return;
    this.selection.select(hit.objectId);
    this.options.onQuickHitsound?.({ kind: 'part', hit });
  }

  /** 浏览器右键菜单一律阻止（右键删除物件已于 2026-10-08 删除，右键 = 快速加音效）。 */
  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  /**
   * 细分线快速加红 / 绿线（2026-10-09）：光标在标签道以下（物件轨也算，往下移到「+」途中不消失）停在某条细分线上
   * → 报命中，y = 时间轴下边缘（「+」伸出时间轴外，不盖物件）。与中央播放头重叠时照常显示，按下仍由 scrub 接管。
   * 拖动中 / 播放中 / 平滑跳转中 / 指在红绿线标签与引线上 → null。每帧重算（内容滚动时跟着线走），命中变了才回调。
   */
  private updateQuickAdd(): void {
    const report = this.options.onQuickAddHover;
    if (!report) return;
    let hit: QuickAddHit | null = null;
    const p = this.pointer;
    if (
      p &&
      !this.drag &&
      !this.hoverMarkerKey &&
      !this.clock.isPlaying &&
      this.clock.seekAnimating !== true &&
      p.y >= LAYOUT.controlRowHeight
    ) {
      const tolMs = QUICK_ADD_TOLERANCE_PX / this.viewport.pxPerMs;
      const t = this.viewport.xToTime(p.x);
      const reds = this.getRedLines();
      const ticks = generateGridTicks(t - tolMs, t + tolMs, reds, this.divisor);
      // 红绿线（上一帧的标签布局）优先：靠近哪条就对着它出「−」；否则吸附细分线出「+」。
      const target = pickQuickTarget(p.x, this.markers, ticks, (tt) => this.viewport.timeToX(tt), QUICK_ADD_TOLERANCE_PX);
      if (target) {
        const rect = this.canvas.getBoundingClientRect();
        const spacing = this.beatmap.controlPoints.timingPointAt(target.time).beatLength / this.divisor;
        hit = {
          mode: target.mode,
          time: target.time,
          matchMs: quickMatchMs(this.viewport.pxPerMs, spacing),
          targets:
            target.mode === 'remove'
              ? { red: target.red && timingMarkerKey(target.red), green: target.green && timingMarkerKey(target.green) }
              : { red: null, green: null },
          x: rect.left + target.x,
          y: rect.bottom,
          minX: rect.left,
          maxX: rect.right,
        };
      }
    }
    const key = hit ? `${hit.mode}|${hit.time}|${hit.targets.red}|${hit.targets.green}|${Math.round(hit.x * 2)}|${Math.round(hit.y)}` : null;
    if (key === this.quickAddKey) return;
    this.quickAddKey = key;
    report(hit);
  }

  private updateCursor(x: number, event?: PointerEvent): void {
    const { tail, canMoveTime, scrub } = this.pointerTarget(x, this.pointer?.y ?? 0,
      !!(event?.ctrlKey || event?.metaKey), !!event?.shiftKey);
    this.setCanvasCursor(tail || scrub ? 'ew-resize' : canMoveTime ? 'grab' : 'default');
  }

  private get centreMarkerX(): number {
    return this.viewport.viewWidth / 2;
  }

  // ---- 渲染 ----

  private frame(): void {
    if (this.disposed) return;
    if (this.hostDocument?.hidden) return;
    if (!this.drag && this.options.isActive?.() === false) return;
    const now = performance.now();
    let activeFrame = false;

    // 同 ppy Timeline：拖动时内容决定时间；其他时候内容跟随时钟，标记始终不动。
    if (this.drag?.mode === 'scrub') {
      if (this.clock.isPlaying) this.clock.pause();
      if (this.clock.seekAnimating || this.clock.currentTime !== this.viewport.centerTime) {
        this.clock.seek(this.viewport.centerTime);
      }
    }
    // 内容各层共用一次时间快照；暂停、直接 seek 与后台完成的动画也照常对齐。
    const frameTime = this.clock.currentTime;
    this.viewport.followTime(frameTime);
    // 框选实时结算（ppy BlueprintContainer.Update：拖动中每帧按框当前时间范围刷新选择；
    // 起点固定在按下时的谱面时间，播放中随内容平移；终点仍跟随指针）。在选择版本进画面签名前完成，当帧即重画。
    if (this.drag?.mode === 'box' && this.drag.moved) this.updateBoxSelection(this.drag);
    if (this.drag?.mode === 'green-timing') {
      if (!this.greenDragValid(this.drag)) this.cancelInputDrag();
      else if (this.drag.moved) this.updateGreenTimingDrag(this.drag);
    }
    if (this.drag?.mode === 'time') {
      if (!this.timeDragValid(this.drag)) this.cancelInputDrag();
      else if (this.drag.moved) this.updateTimeDrag(this.drag);
    }

    try {
      this.updatePlacementPreview();
      const decision = this.gate.evaluate(this.frameSignature(frameTime), now, this.drag ? 0 : minCanvasFrameIntervalMs('timeline', this.hostDocument));
      activeFrame = decision !== 'idle';
      if (decision === 'draw') {
        this.render();
      } else {
        // 跳过的帧：动画计时跟上（下次悬停从当下开始，不一次跳 100ms）；打开中的浮窗照常跟线（布局可能挪动）。
        if (decision === 'idle') this.lastRenderAt = now;
        const active = this.options.getActiveTiming?.() ?? null;
        if (active) this.options.onActiveTimingAnchor?.(this.timingAnchor(active.time));
      }
      this.updateQuickAdd();
      this.renderErrorLogged = false;
    } catch (err) {
      if (!this.renderErrorLogged) {
        this.renderErrorLogged = true;
        console.error('[TimelineCanvas] render failed', err);
      }
    } finally {
      const activeTiming = this.options.getActiveTiming?.() ?? null;
      const activeKey = activeTiming ? activeTiming.id ?? timingMarkerKey(activeTiming) : null;
      const liveOverlay = this.options.getLiveOverlay?.() ?? null;
      const busy =
        activeFrame ||
        this.clock.isPlaying ||
        this.clock.seekAnimating ||
        Boolean(this.drag) ||
        !this.markerAnimSettled(activeKey) ||
        Boolean(liveOverlay?.active);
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

  /** 标签悬停 / 打开动画是否都已到位（没到位 = 还得逐帧画）。 */
  private markerAnimSettled(activeKey: string | null): boolean {
    const hoverKey = this.drag ? null : this.hoverMarkerKey;
    for (const k of [hoverKey, activeKey]) if (k && !this.markerAnim.has(k)) return false;
    for (const [k, a] of this.markerAnim) {
      if (Math.abs(a.hover - (k === hoverKey ? 1 : 0)) > 0.003) return false;
      if (Math.abs(a.active - (k === activeKey ? 1 : 0)) > 0.003) return false;
    }
    return true;
  }

  /**
   * 影响画面的全部输入（空闲跳帧签名）：尺寸、视口、播放头、细分、波形、谱面 / 选择版本、部位聚焦、
   * 标签悬停 / 打开、拖动、区域标记、字体就绪；标签动画没到位时每帧不同（一直画到到位）。
   * 新增画面输入时记得加进来（漏了最多晚 500ms 兜底重画）。
   */
  private frameSignature(frameTime: number): string {
    const o = this.options;
    this.refreshGeometryPreview();
    const active = o.getActiveTiming?.() ?? null;
    const activeKey = active ? active.id ?? timingMarkerKey(active) : null;
    const marks = o.getTimingMarks?.();
    if (this.lastMarked !== marks?.marked) {
      this.lastMarked = marks?.marked;
      this.marksVersion++;
    }
    const skinRevision = o.getSkin?.()?.revision ?? 0;
    if (skinRevision !== this.lastSkinRevision) {
      this.lastSkinRevision = skinRevision;
      this.gate.invalidate();
    }
    const drag = this.drag;
    const liveOverlay = o.getLiveOverlay?.() ?? null;
    const liveActive = Boolean(liveOverlay?.active);
    const liveAnimating = liveActive ? liveOverlay!.tick(performance.now()) : false;
    return [
      this.canvas.width,
      this.canvas.height,
      effectiveCanvasDpr('timeline', window.devicePixelRatio || 1, this.hostDocument),
      this.viewport.centerTime,
      this.viewport.visibleDuration,
      frameTime,
      this.divisor,
      o.getWaveformVisible?.() === false ? 0 : 1,
      o.waveform ? (o.waveform.revision ?? -1) : 'none',
      this.derived.revision,
      this.geometryPreviewVersion,
      this.selection.revision,
      rangeHighlightsSignature(o.getRangeHighlights?.()),
      partFocusSignature(o.getPartFocus?.() ?? null),
      o.getNumberFont?.() ? 1 : 0,
      skinRevision,
      this.hoverMarkerKey,
      activeKey,
      this.markerAnimSettled(activeKey) ? 'settled' : performance.now(),
      drag ? `${drag.mode},${drag.moved},${drag.mode === 'scrub' ? '' : drag.curX},${'startTime' in drag ? drag.startTime : ''},${drag.mode === 'time' ? drag.lastDelta : ''}` : '',
      drag?.mode === 'green-timing' ? `${drag.lastDelta},${drag.blocked},${!!drag.fineStep}` : '',
      this.marksVersion, marks?.pending,
      this.placementPreview ? `${this.placementPreview.startTime},${this.placementPreview.endTime},${this.placementPreview.valid}` : '',
      liveActive ? (liveAnimating ? `live:${performance.now()}` : `live:${liveOverlay!.version}`) : '',
    ].join('|');
  }

  private render(): void {
    const dpr = effectiveCanvasDpr('timeline', window.devicePixelRatio || 1, this.hostDocument);
    if (dpr !== this.lastDpr) this.resize();
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;

    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = COLOURS.background;
    ctx.fillRect(0, 0, w, h);

    const viewport = this.viewport;
    const { centerTime, visibleDuration, viewWidth } = viewport;
    this.paintedViewport = { centerTime, visibleDuration, viewWidth };
    const t0 = viewport.visibleStart;
    const t1 = viewport.visibleEnd;
    const toX = (t: number) => viewport.timeToX(t);
    const controlH = LAYOUT.controlRowHeight;
    const objectRowTop = Math.max(0, h - LAYOUT.objectRowHeight);

    if (this.options.getWaveformVisible?.() !== false) this.drawWaveform(ctx, t0, t1, w, h);
    this.drawBands(ctx, t0, t1, h, toX);
    drawRangeHighlights(ctx, this.options.getRangeHighlights?.() ?? [], toX, w, h, controlH);
    const preview = this.greenTimingPreview();
    this.drawGrid(ctx, t0, t1, w, h, controlH, toX, preview);
    this.drawTimingMarkers(ctx, w, h, controlH, objectRowTop, toX, preview);
    this.drawObjects(ctx, t0, t1, objectRowTop, toX, h);
    this.drawTimingMarkBar(ctx, t0, t1, h, toX, preview);
    this.drawBoxSelect(ctx, controlH, h);
    const liveOverlay = this.options.getLiveOverlay?.() ?? null;
    if (liveOverlay?.active) {
      drawTimelineLiveOverlay(ctx, liveOverlay, this.derived, t0, t1, objectRowTop, h, toX, OBJECT_ROW_RADIUS, performance.now());
    }
  }

  /** 波形层：只画在红绿线标签道与物件轨之间（lanes.waveformBand），不被标签道盖住。 */
  private drawWaveform(ctx: CanvasRenderingContext2D, t0: number, t1: number, w: number, h: number): void {
    const band = waveformBand(h);
    if (band.half <= 0) return;
    const source = this.options.waveform;
    const peaks = source?.peaks(t0, t1, Math.max(1, Math.round(w))) ?? null;
    ctx.fillStyle = COLOURS.waveformPlaceholder;
    ctx.fillRect(0, band.top, w, band.bottom - band.top);
    if (!peaks) return;

    const { mid, half } = band;
    ctx.fillStyle = 'rgba(150,180,220,0.35)';
    const colW = w / peaks.min.length;
    const rectW = Math.max(1, colW);
    ctx.beginPath();
    for (let i = 0; i < peaks.min.length; i++) {
      const yTop = mid - peaks.max[i] * half;
      const yBot = mid - peaks.min[i] * half;
      ctx.rect(i * colW, yTop, rectW, Math.max(1, yBot - yTop));
    }
    ctx.fill();
  }

  private drawBands(
    ctx: CanvasRenderingContext2D,
    t0: number,
    t1: number,
    h: number,
    toX: (t: number) => number,
  ): void {
    for (const b of this.beatmap.data.events.breaks) {
      if (b.end < t0 || b.start > t1) continue;
      ctx.fillStyle = COLOURS.breakBand;
      ctx.fillRect(toX(b.start), 0, toX(b.end) - toX(b.start), h);
    }
    for (const k of queryKiaiIntervals(this.getPreparedKiai(), t0, t1)) {
      ctx.fillStyle = COLOURS.kiaiBand;
      ctx.fillRect(toX(k.start), 0, toX(k.end) - toX(k.start), h);
    }
  }

  private drawGrid(
    ctx: CanvasRenderingContext2D,
    t0: number,
    t1: number,
    w: number,
    h: number,
    controlH: number,
    toX: (t: number) => number,
    preview: GreenTimingPreview | null,
  ): void {
    // osu! stable 风格底部对齐阶梯（grid.tickStyle：大白线全高，小白线/红蓝线从底边向上逐级缩短）。
    // 预览红线可能跨过其他红线。吸附仍以原网格为准，临时排序不写回缓存。
    const previewReds = preview?.hasRed
      ? preview.rows.filter(row => row.uninherited).sort((a, b) => a.time - b.time)
      : this.getRedLines();
    const ticks = generateGridTicks(t0, t1, previewReds, this.divisor);
    const gridH = Math.max(0, h - controlH);
    const y1 = h;
    const haloByWidth = new Map<number, number[]>();
    const ticksByStyle = new Map<string, { color: string; style: TickStyle; coords: number[] }>();
    for (const tick of ticks) {
      const x = toX(tick.time);
      if (x < -2 || x > w + 2) continue;
      const style = tickStyle(tick.level);
      const y0 = y1 - gridH * style.heightFrac;
      let halo = haloByWidth.get(style.width);
      if (!halo) {
        halo = [];
        haloByWidth.set(style.width, halo);
      }
      halo.push(x, y0, y1);
      const key = `${tick.level}|${tick.color}`;
      let group = ticksByStyle.get(key);
      if (!group) {
        group = { color: tick.color, style, coords: [] };
        ticksByStyle.set(key, group);
      }
      group.coords.push(x, y0, y1);
    }
    if (haloByWidth.size > 0) {
      ctx.globalAlpha = TICK_HALO_ALPHA;
      ctx.strokeStyle = COLOURS.background;
      for (const [width, coords] of haloByWidth) {
        ctx.lineWidth = width + 2;
        ctx.beginPath();
        for (let i = 0; i < coords.length; i += 3) {
          ctx.moveTo(coords[i], coords[i + 1]);
          ctx.lineTo(coords[i], coords[i + 2]);
        }
        ctx.stroke();
      }
    }
    for (const group of ticksByStyle.values()) {
      ctx.globalAlpha = group.style.alpha;
      ctx.strokeStyle = group.color;
      ctx.lineWidth = group.style.width;
      ctx.beginPath();
      for (let i = 0; i < group.coords.length; i += 3) {
        ctx.moveTo(group.coords[i], group.coords[i + 1]);
        ctx.lineTo(group.coords[i], group.coords[i + 2]);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  private measureMarkerText(ctx: CanvasRenderingContext2D, text: string): number {
    let width = this.textWidths.get(text);
    if (width === undefined) {
      if (this.textWidths.size > 512) this.textWidths.clear();
      width = Math.ceil(ctx.measureText(text).width);
      this.textWidths.set(text, width);
    }
    return width;
  }

  /** 悬停 / 打开动画逐帧推进（指数趋近，约 0.2s 到位；归零的条目回收）。 */
  private stepMarkerAnim(dtMs: number, activeKey: string | null): void {
    const hoverKey = this.drag ? null : this.hoverMarkerKey;
    for (const k of [hoverKey, activeKey]) {
      if (k && !this.markerAnim.has(k)) this.markerAnim.set(k, { hover: 0, active: 0 });
    }
    for (const [k, a] of this.markerAnim) {
      a.hover = approachHover(a.hover, k === hoverKey ? 1 : 0, dtMs);
      a.active = approachHover(a.active, k === activeKey ? 1 : 0, dtMs);
      if (k !== hoverKey && k !== activeKey && a.hover < 0.003 && a.active < 0.003) this.markerAnim.delete(k);
    }
  }

  /** 同一帧的标签和粉色标记共用临时行，不改动谱面和命中缓存。 */
  private greenTimingPreview(): GreenTimingPreview | null {
    const drag = this.drag;
    if (drag?.mode !== 'green-timing' || !drag.moved) return null;
    const moves = buildGreenLineMoves(drag.movingRows, drag.lastDelta);
    const replacements = new Map(moves.map(({ before, after }) => [before, after]));
    const rows = this.beatmap.controlPoints.rows;
    return {
      rows: moves.length ? rows.map(row => replacements.get(row) ?? row) : rows,
      hasRed: drag.movingRows.some(row => row.uninherited),
      moving: new Set(moves.length ? replacements.values() : drag.movingRows),
      keyMap: new Map(moves.map(({ before, after }) => [timingMarkerKey(before), timingMarkerKey(after)])),
      time: drag.anchorRow.time + drag.lastDelta,
      delta: drag.lastDelta,
      fineStep: !!drag.fineStep,
      blocked: drag.blocked,
    };
  }

  /** 展开程度（悬停 / 打开取大）。 */
  private markerEmphasis(key: string): number {
    const a = this.markerAnim.get(key);
    return a ? Math.max(a.hover, a.active) : 0;
  }

  /**
   * 红 / 绿线（2026-10-08 重做，见 timingMarkers.ts）：控制条压暗成两道「刻度尺」，红线道 BPM / 绿线道音效标签，
   * 标签下垂渐隐短引线（只到时间轴上部，不盖细分线）；悬停 / 打开时引线平滑延伸到全高。
   */
  private drawTimingMarkers(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    controlH: number,
    objectRowTop: number,
    toX: (t: number) => number,
    preview: GreenTimingPreview | null,
  ): void {
    ctx.fillStyle = COLOURS.controlStrip;
    ctx.fillRect(0, 0, w, controlH);
    ctx.fillStyle = COLOURS.controlStripLine;
    ctx.fillRect(0, controlH - 1, w, 1);
    // （2026-10-09 起不再分固定的红 / 绿两道：标签默认在正中一行，重叠才分上下，见 timingMarkers.layoutTimingMarkers）

    ctx.font = MARKER_FONT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const timingPreviewRows = preview?.rows ?? this.lastGeometryPreview?.controlPoints?.rows;
    const markers = layoutTimingMarkers(timingPreviewRows ?? this.beatmap.controlPoints.rows, {
      toX,
      viewW: w,
      measure: (text) => this.measureMarkerText(ctx, text),
      ...(!timingPreviewRows ? {
        prepared: this.getPreparedTimingRows(),
        visibleStartMs: this.viewport.xToTime(0),
        visibleEndMs: this.viewport.xToTime(w),
        leftMarginMs: LEFT_MARGIN_PX / this.viewport.pxPerMs,
      } : {}),
    });
    if (!preview) {
      this.markers = timingPreviewRows ? [] : markers;
    }

    const now = performance.now();
    const dt = this.lastRenderAt !== null ? Math.min(100, now - this.lastRenderAt) : 0;
    this.lastRenderAt = now;
    const active = this.options.getActiveTiming?.() ?? null;
    this.stepMarkerAnim(dt, active ? active.id ?? timingMarkerKey(active) : null);
    if (active) this.options.onActiveTimingAnchor?.(this.timingAnchor(active.time));

    // 引线先画（标签压在引线上）；展开中的标签最后画（压住同道邻居）。
    const idleEnd = controlH + (objectRowTop - controlH) * MARKER.stemIdleFrac;
    const emphasis = (m: TimingMarker) => preview?.moving.has(m.row) ? 1 : this.markerEmphasis(m.id);
    for (const m of markers) this.drawMarkerStem(ctx, m, emphasis(m), idleEnd, h);
    const order = markers.slice().sort((a, b) => emphasis(a) - emphasis(b));
    for (const m of order) this.drawMarkerPill(ctx, m, preview?.moving.has(m.row));
    ctx.globalAlpha = 1;
    if (preview) {
      const extra = preview.moving.size - 1;
      const time = preview.time < 0 ? '-' + formatTime(-preview.time) : formatTime(preview.time);
      const collision = preview.hasRed ? '已有同类时间点' : '已有绿线';
      const fineSuffix = preview.fineStep ? ` (${preview.delta >= 0 ? '+' : ''}${preview.delta}ms)` : '';
      const label = time + fineSuffix + (extra ? ` (+${extra})` : '') + (preview.blocked ? ' · ' + collision : '');
      ctx.save();
      ctx.font = '600 11px "Segoe UI", sans-serif';
      const width = Math.min(w - 4, Math.ceil(ctx.measureText(label).width) + 14);
      const pole = toX(preview.time);
      const x = Math.max(2, Math.min(w - width - 2, pole + width + 8 <= w ? pole + 6 : pole - width - 6));
      const y = controlH + 4;
      ctx.beginPath();
      ctx.roundRect(x, y, width, 19, 6);
      ctx.fillStyle = COLOURS.background;
      ctx.fill();
      ctx.strokeStyle = preview.blocked ? '#ff9166' : COLOURS.greenLine;
      ctx.lineWidth = preview.blocked ? 2 : 1;
      ctx.stroke();
      ctx.fillStyle = preview.blocked ? '#ffbe9d' : '#ffffff';
      ctx.fillText(label, x + 7, y + 10, Math.max(1, width - 14));
      ctx.restore();
    }
  }

  private drawMarkerStem(ctx: CanvasRenderingContext2D, m: TimingMarker, e: number, idleEnd: number, fullEnd: number): void {
    const colour = m.kind === 'red' ? COLOURS.redLine : COLOURS.greenLine;
    const top = m.pillY + MARKER.pillH;
    const end = idleEnd + (fullEnd - idleEnd) * e;
    if (end <= top) return;
    let grad: CanvasGradient | undefined;
    if (e === 0) {
      const key = `${colour}|${top}|${end}`;
      grad = this.idleStemGradients.get(key);
      if (!grad) {
        if (this.idleStemGradients.size >= 32) this.idleStemGradients.clear();
        grad = ctx.createLinearGradient(0, top, 0, end);
        grad.addColorStop(0, hexToRgba(colour, 0.9));
        grad.addColorStop(1, hexToRgba(colour, 0));
        this.idleStemGradients.set(key, grad);
      }
    } else {
      grad = ctx.createLinearGradient(0, top, 0, end);
      grad.addColorStop(0, hexToRgba(colour, 0.9));
      grad.addColorStop(1, hexToRgba(colour, 0.55 * e));
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = grad;
    ctx.fillRect(m.x - 1, top, 2, end - top);
  }

  private drawMarkerPill(ctx: CanvasRenderingContext2D, m: TimingMarker, moving = false): void {
    const a = this.markerAnim.get(m.id);
    const hov = a?.hover ?? 0;
    const act = moving ? 1 : a?.active ?? 0;
    const e = Math.max(hov, act);
    const colour = m.kind === 'red' ? COLOURS.redLine : COLOURS.greenLine;
    // 展开：宽度平滑长到「完整文字 + ▾」（小色块 / 短文字由此露出完整内容）。
    const expandedW = Math.max(m.pillW, m.fullW) + MARKER.caretW;
    const pw = m.pillW + (expandedW - m.pillW) * e;
    const ph = MARKER.pillH;
    // 贴引线一侧与引线外缘齐平（旗杆）。
    const poleX = m.flipped ? m.x + 1 : m.x - 1;
    const x0 = m.flipped ? poleX - pw : poleX;
    const y0 = m.pillY;

    ctx.save();
    // 悬停微放大（以旗杆根部为轴心）。
    const s = 1 + 0.08 * hov;
    const cy = y0 + ph / 2;
    ctx.translate(poleX, cy);
    ctx.scale(s, s);
    ctx.translate(-poleX, -cy);

    flagPath(ctx, x0, y0, pw, ph, m.flipped);
    // 不透明底（波形 / 引线不透出来）→ 色调填充（静止淡、悬停亮、打开实心）→ 描边。
    ctx.globalAlpha = 0.94;
    ctx.fillStyle = COLOURS.background;
    ctx.fill();
    const idleFill = m.compact ? 0.75 : 0.2;
    // globalAlpha 超出 [0,1] 会被忽略（保留旧值），必须夹住。
    ctx.globalAlpha = Math.min(1, idleFill + (0.45 - idleFill * 0.5) * hov + (1 - idleFill) * act);
    ctx.fillStyle = colour;
    if (act > 0.01) {
      ctx.shadowColor = colour;
      ctx.shadowBlur = 8 * act;
    }
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 0.7 + 0.3 * e;
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1;
    ctx.stroke();

    // 文字 + ▾（裁在标签内：展开过程中文字随宽度逐渐露出）。
    flagPath(ctx, x0, y0, pw, ph, m.flipped);
    ctx.clip();
    const text = e > 0.01 ? m.fullText : m.text;
    const textAlpha = m.compact ? e : 1;
    // 文字色：静止 = 线色；悬停 → 白（底变亮后保持对比）；打开 → 深色（实心底）。
    const ink = markerInk(colour, hov, act);
    if (text && textAlpha > 0.01) {
      ctx.globalAlpha = textAlpha;
      ctx.fillStyle = ink;
      ctx.fillText(text, x0 + MARKER.padX, cy + 0.5);
    }
    if (e > 0.01) {
      const cx = x0 + pw - MARKER.caretW / 2 - 1;
      ctx.globalAlpha = e;
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.moveTo(cx - 2.5, cy - 1);
      ctx.lineTo(cx + 2.5, cy - 1);
      ctx.lineTo(cx, cy + 2);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  private drawObjects(
    ctx: CanvasRenderingContext2D,
    t0: number,
    t1: number,
    objectRowTop: number,
    toX: (t: number) => number,
    canvasHeight = this.canvas.height / (effectiveCanvasDpr('timeline', window.devicePixelRatio || 1, this.hostDocument)),
  ): void {
    const laneCy = (objectRowTop + canvasHeight) / 2;
    // 物件样式/选中复刻 Playfield（objectRowRender 纯函数；2026-10-07 用户定）。
    // 几何预览（拖尾折返 / 物件区编辑）与 Playfield 同源合并，双画布同步（2026-10-14）。
    const partFocus = this.options.getPartFocus?.() ?? null;
    const focusedSliderId = partFocus && this.selection.size === 1 ? [...this.selection.ids][0] : null;
    const objects = this.geometryPreviewObjects ?? this.derived.objects;
    const maxDuration = this.geometryPreviewObjects ? this.geometryPreviewMaxDuration : this.derived.maxDuration;
    const skin = this.options.getSkin?.() ?? null;
    drawTimelineObjectRow(
      {
        skin,
        ctx,
        toX,
        laneCy,
        radius: OBJECT_ROW_RADIUS,
        comboColourOf: (obj) => {
          const info = this.beatmap.comboInfoOf(obj);
          return skin?.config.comboColours.length && info
            ? comboColourOf(info, skin.config.comboColours)
            : this.beatmap.comboColourOf(obj);
        },
        comboNumberOf: (obj) => {
          const info = this.beatmap.comboInfoOf(obj);
          return info && obj.kind !== 'spinner' ? info.indexInCurrentCombo + 1 : undefined;
        },
        isSelected: (id) => this.selection.has(id),
        focusedPart:
          partFocus && focusedSliderId !== null
            ? partFocus.kind === 'nodes'
              ? { objectId: focusedSliderId, kind: 'nodes', nodeIndices: partFocus.nodeIndices }
              : { objectId: focusedSliderId, kind: 'body' }
            : null,
        numberFont: this.options.getNumberFont?.() ?? null,
      },
      queryObjectsTouchingWindow(
        objects,
        t0,
        t1,
        maxDuration,
        OBJECT_ROW_RADIUS / this.viewport.pxPerMs,
      ),
    );
    const placementPreview = this.placementPreview;
    if (placementPreview && placementPreview.endTime >= t0 && placementPreview.startTime <= t1) {
      const previewColour = skin?.config.comboColours[0] ?? this.beatmap.data.colours.combo[0];
      drawSliderPlacementPreview(ctx, placementPreview, toX, laneCy, OBJECT_ROW_RADIUS, { skin, colour: previewColour });
    }
  }

  /**
   * 物件行下沿的粉色条连接连续标记的绿线，跨过红线，在未标记的绿线处断开。
   * 每条已标记的绿线画一根小柱，待定起点的柱子更粗更高。
   */
  private drawTimingMarkBar(
    ctx: CanvasRenderingContext2D, t0: number, t1: number, h: number, toX: (t: number) => number,
    preview: GreenTimingPreview | null,
  ): void {
    let marks = this.options.getTimingMarks?.();
    if (!marks || marks.marked.size === 0) return;
    if (preview?.keyMap.size) marks = remapTimingMarks(marks, preview.keyMap);
    const rows = preview?.rows ?? this.beatmap.controlPoints.rows;
    let cache = this.markCache;
    const { marked, pending: pendingKey } = marks;
    if (preview || !cache || cache.rows !== rows || cache.revision !== this.derived.revision ||
        cache.marked !== marked || cache.pending !== pendingKey) {
      cache = {
        rows, revision: this.derived.revision, marked, pending: pendingKey, layout: timingMarkRuns(rows, marked),
        pendingRow: pendingKey && marked.has(pendingKey)
          ? rows.find(r => !r.uninherited && timingMarkerKey(r) === pendingKey) : undefined,
      };
      if (!preview) this.markCache = cache;
    }
    const { layout: { runs, points }, pendingRow: pending } = cache;
    if (points.length === 0) return;
    const { barH, pegH, pegW, pendingH, pendingW } = LAYOUT.timingMark;
    ctx.fillStyle = COLOURS.timingMark;
    for (let i = firstMatchingIndex(runs, r => r.end >= t0); i < runs.length; i++) {
      const r = runs[i];
      if (r.start > t1) break;
      const x0 = Math.round(toX(r.start));
      ctx.fillRect(x0, h - barH, Math.round(toX(r.end)) - x0, barH);
    }
    for (let i = firstMatchingIndex(points, t => t >= t0); i < points.length; i++) {
      const t = points[i];
      if (t > t1) break;
      ctx.fillRect(Math.round(toX(t)) - pegW / 2, h - pegH, pegW, pegH);
    }
    if (pending && pending.time >= t0 && pending.time <= t1) {
      ctx.fillRect(Math.round(toX(pending.time)) - pendingW / 2, h - pendingH, pendingW, pendingH);
    }
  }

  private drawBoxSelect(ctx: CanvasRenderingContext2D, controlH: number, h: number): void {
    const drag = this.drag;
    if (!drag || (drag.mode !== 'box' && drag.mode !== 'quick') || !drag.moved) return;
    const quick = drag.mode === 'quick';
    const [t0, t1] = this.boxTimeRange(drag);
    const x0 = this.viewport.timeToX(t0);
    const x1 = this.viewport.timeToX(t1);
    ctx.fillStyle = quick ? COLOURS.quickBoxSelect : COLOURS.boxSelect;
    ctx.fillRect(x0, controlH, x1 - x0, h - controlH);
    ctx.strokeStyle = quick ? COLOURS.quickBoxSelectBorder : COLOURS.boxSelectBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(x0, controlH, x1 - x0, h - controlH);
  }

}
