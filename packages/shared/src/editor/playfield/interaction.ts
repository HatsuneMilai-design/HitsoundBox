// Playfield 指针交互层：点选/Ctrl 加选/框选（选择工具，矩形经 onBoxChange 上报给
// PlayfieldCanvas 绘制）+ 放置工具事件转发 + 右键快速加音效。
// 从 PlayfieldCanvas 拆出（Phase 4 的内嵌点选升级而来），canvas 本体只剩渲染。
// Sound Editor 收缩（Phase 2）：物件拖动改位置手势（及其吸附链）已删除——
// 在物件上按下只调整选择，不进入任何拖动状态。
// 2026-10-05 直点部位编辑：命中细化到部位级（滑条 头/折返/尾/身子，见 sliderParts.ts）——
// 点选语义不变（选择保持物件级），命中部位经 onPartHit 回调给调用方写部位聚焦
// （与 Tab 循环同一写口；circle/spinner = whole）。
// 2026-10-07（用户定）：onPartHit 附带 wasSoleSelected（点前是否已整选该物件）——
// 首次点 = 整滑条不聚焦，再点 = 聚焦部位；hover 白环已删（hover 追踪同步移除）。
// 2026-10-08（用户定）：右键删除物件删除，改为右键快速加音效——开关开时右键单击物件 = 报部位手势，
// 按住右键拖框（从物件上按下也算）= 报框内物件（矩形带 quick 标记，PlayfieldCanvas 画成粉色）；
// 命中 / 框到的物件同时被选中（替换原选择；2026-10-08 用户要求），空白 / 空框不改选择；本层不写历史
// （EditorView 按预设生成命令并写部位聚焦）。浏览器右键菜单一律阻止。

import { acquireActiveDragCursor } from '../../lib/customCursors';
import type { PartFocus } from '../hitsound/nodeFocus';
import { padSelectionBounds, selectedGeometryBounds, selectedSpatialBounds, selectionCornersEligible } from './selectionBounds';
import {
  applyTimingEditsToControlPoints, buildRotateAroundEntries, buildScaleXYEntries, buildScaleXYPreserveDurationEntries,
  cloneWithTransformState, type SliderSvTimingEdit, type TransformEntry,
} from './selectionTransforms';
import {
  computeTransformRotation, computeTransformScale, cursorForTransformHandle, flipTransformScaleHandle, hitTestTransformBox,
  type TransformBoxOverlay, type TransformCursorKind, type TransformHandle, type TransformRect,
} from './transformBox';
import type { EditorClockLike } from '../core/editorClock';
import type { EditorSelection } from '../core/selection';
import type { HitObject, Slider } from '../beatmap/types';
import { stackOffset } from '../core/stacking';
import { AddTimingPointCommand, CommandGroup, MoveObjectsCommand, RemoveObjectsCommand, UpdateTimingPointCommand } from '../history/commands';
import type { EditorHistory } from '../history/history';
import type { QuickHitsoundGesture } from '../hitsound/quickHitsound';
import type { PlacementController } from '../input/tools';
import { decodeSliderAnchors } from '../input/sliderConstruction';
import { computeSliderPath } from '../objects/sliderPath';
import { playfieldTransform } from './PlayfieldCanvas';
import { snapToPositionGrid, type PositionGridPrefs } from './positionGrid';
import { computeDistanceSnapRing, findDistanceSnapAnchor, snapPointToDistanceRing } from './distanceSnap';
import type { EditorDerivedState } from './derivedState';
import { EDITOR_FADE_MS, HIT_FADE } from './objectRenderer';
import { pickObjectPart, sliderNodePositions, type PartHit } from './sliderParts';
import { ObjectSnapProvider, objectSnapShape, snapObjectTranslation, snapToNearbyObject, type ObjectSnapShape } from './objectPositionSnap';
import { type GeometryPreview, type SliderGeometry } from './geometryEditing';
import { editedSliderGeometry, insertSliderAnchor, moveSliderAnchorGeometry, pickSliderAnchor, SetSliderGeometryCommand, TransformObjectsCommand } from './geometryEditing';

/** 拖拽阈值（CSS px，mosu 模式：超过才算框选拖动）。 */
const DRAG_THRESHOLD_PX = 4;

export interface PlayfieldInteractionDeps {
  derived: EditorDerivedState;
  selection: EditorSelection;
  clock: EditorClockLike;
  placement: PlacementController;
  history?: EditorHistory;
  getPositionGrid?: () => PositionGridPrefs;
  getDistanceSnap?: () => { enabled: boolean; spacing: number };
  onDistanceSnapDrag?: (info: { time: number; excludeIds: ReadonlySet<string>; targetPoint: { x: number; y: number } | null } | null) => void;
  isInputBlocked?: () => boolean;
  getPartFocus?: () => PartFocus | null;
  getCircleRadius?: () => number;
  onTransformBoxOverlay?: (overlay: TransformBoxOverlay | null) => void;
  onGeometryPreview?: (preview: GeometryPreview | null) => void;
  /** 部位级命中回调（选择工具点中物件时触发；wasSoleSelected = 点前是否已整选该物件）。 */
  onPartHit?: (hit: PartHit, wasSoleSelected: boolean) => void;
  /** 完成空白单击才通知；按下、长按物件、取消和框选都不是空白单击。 */
  onEmptyClick?: () => void;
  /** 渲染模式（2026-10-05 双模式）：editor 时间窗常显下命中/框选覆盖窗内物件；缺省 gameplay。 */
  getRenderMode?: () => 'gameplay' | 'editor';
  /**
   * 框选矩形回调（2026-10-06 新增）：框选拖动中超阈值后每次移动报当前矩形
   * （osu playfield 坐标，startOsu/curOsu 两对角，未归一），拖拽结束/取消报 null——
   * PlayfieldCanvas 每帧读取并绘制框选矩形。quick = 右键快速加音效的框（粉色）。
   */
  onBoxChange?: (rect: BoxSelectRect | null) => void;
  /** 右键快速加音效开关（「功能」菜单，每次右键时查询；缺省 = 关）。 */
  isQuickHitsoundEnabled?: () => boolean;
  /** 右键手势：单击命中的部位 / 框选到的物件（开关关、没命中、框里没物件时不报）。 */
  onQuickHitsound?: (gesture: QuickHitsoundGesture) => void;
}

/** 框选矩形（osu playfield 坐标两对角，未归一）；quick = 右键快速加音效的框。 */
export interface BoxSelectRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  quick?: boolean;
}

export interface PlayfieldInteraction {
  cancel(): void;
  refreshDrag(): void;
  dispose(): void;
}

interface GeometryDrag {
  pointerId: number;
  startCssX: number;
  startCssY: number;
  startOsu: { x: number; y: number };
  lastOsu: { x: number; y: number };
  originals: HitObject[];
  targetIds: ReadonlySet<string>;
  snapSources: readonly ObjectSnapShape[];
  moved: boolean;
  anchorIndex?: number;
  anchorOffset: number;
  preview: GeometryPreview | null;
  hit: PartHit | null;
  wasSoleSelected: boolean;
}

interface TransformBoxDrag {
  pointerId: number;
  start: { x: number; y: number; cssX: number; cssY: number; scale: number };
  last: { x: number; y: number };
  handle: TransformHandle;
  padded: TransformRect;
  geometry: TransformRect;
  visualOffset: { x: number; y: number };
  padExtentX: number;
  padExtentY: number;
  originals: Map<string, HitObject>;
  entries: TransformEntry[];
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  moved: boolean;
  cursorKind: TransformCursorKind;
  releaseCursor: () => void;
}

interface BoxDrag {
  pointerId: number;
  startCssX: number;
  startCssY: number;
  moved: boolean;
  additive: boolean;
  /** true = 右键快速加音效的框（松手报手势，不改选择）。 */
  quick: boolean;
  /** 框选开始前的选区快照（普通/Ctrl 框选实时更新与取消还原用）。 */
  beforeIds: string[] | null;
  startOsu: { x: number; y: number };
  curOsu: { x: number; y: number };
}

export function attachPlayfieldInteraction(
  canvas: HTMLCanvasElement,
  deps: PlayfieldInteractionDeps,
): PlayfieldInteraction {
  const { derived, selection, clock, placement } = deps;
  let box: BoxDrag | null = null;
  let drag: GeometryDrag | null = null;
  let transform: TransformBoxDrag | null = null;
  let hovered: TransformHandle | null = null;
  const beatmap = derived.beatmap;
  const objectSnapper = new ObjectSnapProvider(derived, selection);
  const objectEditing = (): boolean => placement.editMode === 'objects' && !!deps.history;
  const blocked = (): boolean => deps.isInputBlocked?.() ?? false;
  const hostWindow = canvas.ownerDocument?.defaultView ?? (typeof window === 'undefined' ? null : window);
  const snapGeometry = (geometry: SliderGeometry, time: number, spanCount?: number): SliderGeometry => ({
    ...geometry,
    pixelLength: placement.snapSliderLength(
      computeSliderPath(geometry.curvePoints, { formatVersion: derived.formatVersion }).calculatedDistance,
      time,
      { spanCount },
    ),
  });

  const mode = (): 'gameplay' | 'editor' => deps.getRenderMode?.() ?? 'gameplay';
  /** 框选矩形上报：拖动中超阈值后报当前两对角；结束/未超阈值报 null。 */
  const emitBox = (b: BoxDrag | null): void => {
    if (!deps.onBoxChange) return;
    if (b && b.moved) {
      deps.onBoxChange({ x0: b.startOsu.x, y0: b.startOsu.y, x1: b.curOsu.x, y1: b.curOsu.y, ...(b.quick ? { quick: true } : {}) });
    } else deps.onBoxChange(null);
  };

  const capturePointer = (e: PointerEvent): void => {
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      return;
    }
  };
  const releasePointer = (pointerId: number): void => {
    try { canvas.releasePointerCapture?.(pointerId); } catch { /* capture may already be released */ }
  };
  const setHover = (handle: TransformHandle | null): void => {
    if (hovered === handle) return;
    hovered = handle;
    if (canvas.dataset) {
      if (handle) canvas.dataset.hsbCursor = cursorForTransformHandle(handle);
      else delete canvas.dataset.hsbCursor;
    }
    deps.onTransformBoxOverlay?.(handle ? { hoveredHandle: handle, activeHandle: null } : null);
  };

  const cancel = (): void => {
    const pointerId = transform?.pointerId ?? drag?.pointerId ?? box?.pointerId;
    if (transform) {
      transform.releaseCursor();
      transform = null;
      deps.onTransformBoxOverlay?.(null);
    }
    setHover(null);
    const activeBox = box;
    drag = null;
    box = null;
    if (activeBox && !activeBox.quick && activeBox.moved && activeBox.beforeIds !== null) {
      selection.setRange(activeBox.beforeIds);
    }
    emitBox(null);
    deps.onDistanceSnapDrag?.(null);
    deps.onGeometryPreview?.(null);
    if (pointerId !== undefined) releasePointer(pointerId);
  };

  const startGeometryDrag = (
    e: PointerEvent,
    p: ReturnType<typeof toOsu>,
    originals: HitObject[],
    hit: PartHit | null,
    wasSoleSelected: boolean,
    anchorIndex?: number,
    anchorOffset = 0,
  ): void => {
    capturePointer(e);
    const ids = new Set(originals.map(object => object.id));
    const snapSources = derived.objects.filter(item => ids.has(item.object.id))
      .map(item => objectSnapShape(item, derived.circleScale, mode(), derived.formatVersion));
    drag = {
      pointerId: e.pointerId,
      startCssX: p.cssX,
      startCssY: p.cssY,
      startOsu: p,
      lastOsu: { x: p.x, y: p.y },
      originals: originals.map((object) => structuredClone(object)),
      targetIds: ids,
      snapSources,
      moved: false,
      anchorIndex,
      anchorOffset,
      preview: null,
      hit,
      wasSoleSelected,
    };
  };

  const startBox = (e: PointerEvent, p: { x: number; y: number; cssX: number; cssY: number }, quick: boolean): void => {
    capturePointer(e);
    box = {
      pointerId: e.pointerId,
      startCssX: p.cssX,
      startCssY: p.cssY,
      moved: false,
      additive: !quick && (e.ctrlKey || e.metaKey),
      quick,
      beforeIds: quick ? null : [...selection.ids],
      startOsu: { x: p.x, y: p.y },
      curOsu: { x: p.x, y: p.y },
    };
  };

  /** 框内物件（可见窗内：圆圈/转盘原点或滑条路径任意点落在矩形里）。 */
  const objectsInBox = (b: BoxDrag): string[] => {
    const x0 = Math.min(b.startOsu.x, b.curOsu.x);
    const x1 = Math.max(b.startOsu.x, b.curOsu.x);
    const y0 = Math.min(b.startOsu.y, b.curOsu.y);
    const y1 = Math.max(b.startOsu.y, b.curOsu.y);
    const currentMode = mode();
    const time = clock.currentTime;
    const inRect = (x: number, y: number): boolean => x >= x0 && x <= x1 && y >= y0 && y <= y1;
    return derived
      .visibleAt(time, currentMode)
      .filter((d) => {
        const off = currentMode === 'editor' ? 0 : stackOffset(d.stackHeight, derived.circleScale);
        if (d.object.kind !== 'slider') return inRect(d.object.x + off, d.object.y + off);
        if (time - d.endTime < HIT_FADE) {
          return d.path && d.path.path.length > 0
            ? d.path.path.some(pt => inRect(pt.x + off, pt.y + off))
            : inRect(d.object.x + off, d.object.y + off);
        }
        return sliderNodePositions(d).some((pt, i) =>
          time - (d.object.time + i * d.spanDuration) < EDITOR_FADE_MS && inRect(pt.x + off, pt.y + off));
      })
      .map((d) => d.object.id);
  };

  const applyLiveBoxSelection = (b: BoxDrag): void => {
    const ids = objectsInBox(b);
    if (b.additive) selection.setRange([...(b.beforeIds ?? []), ...ids]);
    else selection.setRange(ids);
  };

  /** 右键松手：拖过 = 选中并报框内物件；没拖 = 选中并报单击命中的部位。 */
  const finishQuick = (b: BoxDrag): void => {
    if (b.moved) {
      const ids = objectsInBox(b);
      if (ids.length === 0) return;
      selection.setRange(ids);
      deps.onQuickHitsound?.({ kind: 'box', objectIds: ids });
      return;
    }
    const hit = pickObjectPart(derived, clock.currentTime, b.startOsu.x, b.startOsu.y, mode());
    if (!hit) return;
    selection.select(hit.objectId);
    deps.onQuickHitsound?.({ kind: 'part', hit });
  };

  const toOsu = (e: PointerEvent | MouseEvent): { x: number; y: number; cssX: number; cssY: number; scale: number } => {
    const rect = canvas.getBoundingClientRect();
    const cssX = e.clientX - rect.left;
    const cssY = e.clientY - rect.top;
    const { scale, ox, oy } = playfieldTransform(rect.width, rect.height);
    return { x: (cssX - ox) / scale, y: (cssY - oy) / scale, cssX, cssY, scale };
  };

  const pickTransform = (p: ReturnType<typeof toOsu>) => {
    if (!deps.getCircleRadius && !deps.onTransformBoxOverlay) return null;
    if (!selection.size || !selectionCornersEligible(derived.objects, selection.ids, placement.editMode, deps.getPartFocus?.() ?? null)) return null;
    const bounds = selectedSpatialBounds(derived.objects, selection.ids, deps.getCircleRadius?.() ?? derived.circleRadius,
      derived.circleScale, mode());
    if (!bounds) return null;
    const padded = padSelectionBounds(bounds, p.scale);
    const handle = hitTestTransformBox(padded, p.x, p.y, p.scale);
    return handle ? { handle, padded, rawBounds: bounds } : null;
  };

  const hoverAt = (e: PointerEvent, p: ReturnType<typeof toOsu>): TransformHandle | null => {
    if (!objectEditing() || placement.activeTool !== 'select' || !selection.size) return null;
    if (pickSliderAnchor(derived, selection.ids, p.x, p.y, 8 / p.scale, mode(), clock.currentTime)) return null;
    const handle = pickTransform(p)?.handle ?? null;
    if (handle === 'rotate' && (e.ctrlKey || e.metaKey || pickObjectPart(derived, clock.currentTime, p.x, p.y, mode()))) return null;
    return handle;
  };

  const computeTransformState = (current: TransformBoxDrag): { entries: TransformEntry[]; overlay: TransformBoxOverlay; timingEdits: SliderSvTimingEdit[] } => {
    const { handle, geometry, padded, visualOffset, padExtentX, padExtentY, start, last, altKey } = current;
    const objects = [...current.originals.values()];
    const overlay: TransformBoxOverlay = { hoveredHandle: null, activeHandle: handle };
    if (handle === 'rotate') {
      const geomPivot = { x: (geometry.minX + geometry.maxX) / 2, y: (geometry.minY + geometry.maxY) / 2 };
      const visualPivot = { x: geomPivot.x + visualOffset.x, y: geomPivot.y + visualOffset.y };
      const deg = computeTransformRotation(visualPivot, start, last, altKey);
      const entries = buildRotateAroundEntries(objects, geomPivot, deg);
      overlay.pivot = visualPivot;
      overlay.activeRect = padded;
      overlay.rotationDeg = deg;
      return { entries, overlay, timingEdits: [] };
    }
    const { pivot, sx, sy } = computeTransformScale(handle, geometry, padded,
      last.x - start.x, last.y - start.y, current);
    const { entries, timingEdits } = current.ctrlKey
      ? buildScaleXYPreserveDurationEntries(objects, pivot, sx, sy, {
          formatVersion: derived.formatVersion,
          controlPoints: beatmap.controlPoints,
          sliderMultiplier: beatmap.data.difficulty.sliderMultiplier,
          general: beatmap.data.general,
          allObjects: beatmap.data.hitObjects,
        })
      : {
          entries: buildScaleXYEntries(objects, pivot, sx, sy, derived.formatVersion,
            (distance, time, spanCount) => placement.snapSliderLength(distance, time, { minGridStep: true, spanCount })),
          timingEdits: [],
        };
    const gx0 = pivot.x + (geometry.minX - pivot.x) * sx;
    const gx1 = pivot.x + (geometry.maxX - pivot.x) * sx;
    const gy0 = pivot.y + (geometry.minY - pivot.y) * sy;
    const gy1 = pivot.y + (geometry.maxY - pivot.y) * sy;
    const currentMode = mode();
    const stackOffsetById = currentMode === 'editor' ? null : new Map(
      derived.objects.map((item) => [item.object.id, stackOffset(item.stackHeight, derived.circleScale)]),
    );
    const previewById = new Map(entries.map((entry) => [entry.id, entry.after]));
    let pMinX = Infinity;
    let pMinY = Infinity;
    let pMaxX = -Infinity;
    let pMaxY = -Infinity;
    for (const object of objects) {
      const next = previewById.get(object.id);
      const off = stackOffsetById?.get(object.id) ?? 0;
      if (object.kind === 'slider') {
        const curvePoints = next?.curvePoints ?? object.curvePoints;
        const pixelLength = next ? next.pixelLength : object.pixelLength;
        const path = computeSliderPath(curvePoints, {
          expectedDistance: pixelLength ?? undefined,
          formatVersion: derived.formatVersion,
        });
        if (path.path.length > 0) {
          for (const pt of path.path) {
            pMinX = Math.min(pMinX, pt.x + off);
            pMinY = Math.min(pMinY, pt.y + off);
            pMaxX = Math.max(pMaxX, pt.x + off);
            pMaxY = Math.max(pMaxY, pt.y + off);
          }
          continue;
        }
      }
      const x = (next?.x ?? object.x) + off;
      const y = (next?.y ?? object.y) + off;
      pMinX = Math.min(pMinX, x);
      pMinY = Math.min(pMinY, y);
      pMaxX = Math.max(pMaxX, x);
      pMaxY = Math.max(pMaxY, y);
    }
    const radius = deps.getCircleRadius?.() ?? derived.circleRadius;
    overlay.activeHandle = flipTransformScaleHandle(handle, sx < 0, sy < 0);
    overlay.pivot = { x: pivot.x + visualOffset.x, y: pivot.y + visualOffset.y };
    overlay.activeRect = Number.isFinite(pMinX)
      ? padSelectionBounds({
          minX: pMinX - radius,
          maxX: pMaxX + radius,
          minY: pMinY - radius,
          maxY: pMaxY + radius,
        }, start.scale)
      : {
          minX: Math.min(gx0, gx1) + visualOffset.x - padExtentX,
          maxX: Math.max(gx0, gx1) + visualOffset.x + padExtentX,
          minY: Math.min(gy0, gy1) + visualOffset.y - padExtentY,
          maxY: Math.max(gy0, gy1) + visualOffset.y + padExtentY,
        };
    return { entries, overlay, timingEdits };
  };

  const previewTransform = (current: TransformBoxDrag): void => {
    const { entries, overlay, timingEdits } = computeTransformState(current);
    current.entries = entries;
    const nextCursor = cursorForTransformHandle(overlay.activeHandle ?? current.handle);
    if (nextCursor !== current.cursorKind) {
      current.releaseCursor();
      current.cursorKind = nextCursor;
      current.releaseCursor = acquireActiveDragCursor(nextCursor, canvas.ownerDocument?.documentElement);
    }
    deps.onGeometryPreview?.(entries.length ? {
      ...(timingEdits.length ? { controlPoints: applyTimingEditsToControlPoints(beatmap.controlPoints, timingEdits) } : {}),
      objects: entries.map(entry => cloneWithTransformState(current.originals.get(entry.id)!, entry.after)),
    } : null);
    deps.onTransformBoxOverlay?.(overlay);
  };

  const finishTransform = (e: PointerEvent, useEventPosition: boolean): void => {
    if (!transform || transform.pointerId !== e.pointerId) return;
    if (e.type === 'pointerup' && e.button !== 0 && (e.buttons & 1) !== 0) return;
    const current = transform;
    const canCommit = e.type !== 'pointercancel' && !blocked() && objectEditing() && placement.activeTool === 'select';
    cancel();
    if (!canCommit) return;
    if (useEventPosition) {
      const p = toOsu(e);
      if (!current.moved && Math.hypot(p.cssX - current.start.cssX, p.cssY - current.start.cssY) >= DRAG_THRESHOLD_PX) {
        current.moved = true;
      }
      if (!current.moved) {
        if (current.handle === 'rotate') {
          selection.clear();
          deps.onEmptyClick?.();
        }
        return;
      }
      current.last = p;
      if (typeof e.shiftKey === 'boolean') current.shiftKey = e.shiftKey;
      if (typeof e.altKey === 'boolean') current.altKey = e.altKey;
      if (typeof e.ctrlKey === 'boolean' || typeof e.metaKey === 'boolean') current.ctrlKey = Boolean(e.ctrlKey || e.metaKey);
    }
    if (!current.moved) return;
    const { entries, timingEdits } = computeTransformState(current);
    if (!entries.length || !deps.history) return;
    const label = current.handle === 'rotate' ? '旋转选区' : '缩放选区';
    const transformCommand = new TransformObjectsCommand(label, entries);
    if (!timingEdits.length) {
      deps.history.execute(transformCommand);
      return;
    }
    const timingCommands = timingEdits.map(edit => edit.kind === 'add'
      ? new AddTimingPointCommand(edit.row)
      : new UpdateTimingPointCommand(edit.before, edit.after));
    beatmap.beginBatch();
    try {
      deps.history.execute(new CommandGroup('缩放选区', [transformCommand, ...timingCommands]));
    } finally {
      beatmap.endBatch();
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (blocked()) { cancel(); return; }
    const p = toOsu(e);
    if (e.button === 2) {
      // Finish before modifiers, quick sounds, anchor deletion or object deletion can consume this press.
      if (placement.isPlacing) {
        e.preventDefault?.();
        e.stopPropagation?.();
        cancel();
        placement.updateCursor(p.x, p.y);
        placement.secondaryClick();
        return;
      }
      cancel();
      if (deps.isQuickHitsoundEnabled?.()) { startBox(e, p, true); return; }
      if (!objectEditing()) return;
      const scale = playfieldTransform(canvas.getBoundingClientRect().width, canvas.getBoundingClientRect().height).scale;
      const anchor = placement.activeTool === 'select' ? pickSliderAnchor(derived, selection.ids, p.x, p.y, 8 / scale, mode(), clock.currentTime) : null;
      if (anchor) {
        const anchors = decodeSliderAnchors(anchor.slider.curvePoints);
        // Removing an endpoint from the minimum path deletes the slider instead of leaving an invalid one.
        if (anchors.length <= 2) {
          deps.history?.execute(new RemoveObjectsCommand([anchor.slider]));
          return;
        }
        anchors.splice(anchor.index, 1);
        deps.history?.execute(new SetSliderGeometryCommand(anchor.slider, snapGeometry(editedSliderGeometry(anchor.slider, anchors), anchor.slider.time, anchor.slider.spanCount), '删除滑条锚点'));
        return;
      }
      const hit = pickObjectPart(derived, clock.currentTime, p.x, p.y, mode());
      const object = hit && beatmap.getObject(hit.objectId);
      if (object) {
        deps.history?.execute(new RemoveObjectsCommand([object]));
        return;
      }
      // ppy stable：放置工具下右键空白切 New Combo（转盘无 NC → 切回选择工具）。
      if (placement.activeTool === 'circle' || placement.activeTool === 'slider') {
        placement.setPendingNewCombo(!placement.pendingNewCombo);
      } else if (placement.activeTool === 'spinner') {
        placement.setTool('select');
      }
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
    if (box || drag || transform) cancel();
    setHover(null);

    if (placement.activeTool !== 'select') {
      placement.primaryClick(p.x, p.y);
      return;
    }

    const plain = !e.ctrlKey && !e.metaKey;
    const currentMode = mode();
    const hit = pickObjectPart(derived, clock.currentTime, p.x, p.y, currentMode, plain ? selection.ids : undefined);
    if (objectEditing()) {
      const { scale } = p;
      const anchor = pickSliderAnchor(derived, selection.ids, p.x, p.y, 8 / scale, currentMode, clock.currentTime);
      if (anchor) {
        const anchors = decodeSliderAnchors(anchor.slider.curvePoints);
        if (e.ctrlKey || e.metaKey) {
          // Only internal anchors join two segments; endpoints are never red breakpoints.
          if (anchor.index > 0 && anchor.index < anchors.length - 1) {
            anchors[anchor.index].red = !anchors[anchor.index].red;
            deps.history?.execute(new SetSliderGeometryCommand(anchor.slider, snapGeometry(editedSliderGeometry(anchor.slider, anchors), anchor.slider.time, anchor.slider.spanCount), '切换滑条红锚点'));
          }
          return;
        }
        startGeometryDrag(e, p, [anchor.slider], hit, true, anchor.index, anchor.offset);
        return;
      }
      const rawTarget = pickTransform(p);
      const target = rawTarget && (plain || rawTarget.handle !== 'rotate') ? rawTarget : null;
      if (target && (target.handle !== 'rotate' || !hit)) {
        const geometry = selectedGeometryBounds(derived.objects, selection.ids);
        if (!geometry) return;
        const originals = new Map<string, HitObject>();
        for (const id of selection.ids) {
          const object = beatmap.getObject(id);
          if (object && object.kind !== 'spinner') originals.set(id, structuredClone(object));
        }
        capturePointer(e);
        const visualOffset = {
          x: (target.rawBounds.minX + target.rawBounds.maxX) / 2 - (geometry.minX + geometry.maxX) / 2,
          y: (target.rawBounds.minY + target.rawBounds.maxY) / 2 - (geometry.minY + geometry.maxY) / 2,
        };
        const padExtentX = (target.padded.maxX - target.padded.minX - (geometry.maxX - geometry.minX)) / 2;
        const padExtentY = (target.padded.maxY - target.padded.minY - (geometry.maxY - geometry.minY)) / 2;
        const cursorKind = cursorForTransformHandle(target.handle);
        transform = {
          handle: target.handle, padded: target.padded, geometry, visualOffset, padExtentX, padExtentY,
          originals, pointerId: e.pointerId, start: p, last: p, moved: false, entries: [],
          shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: Boolean(e.ctrlKey || e.metaKey), cursorKind,
          releaseCursor: acquireActiveDragCursor(cursorKind, canvas.ownerDocument?.documentElement),
        };
        deps.onTransformBoxOverlay?.({ activeHandle: target.handle, hoveredHandle: null, activeRect: target.padded });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && selection.size === 1 && (!hit || selection.has(hit.objectId))) {
        const item = derived.objects.find((candidate) => selection.has(candidate.object.id));
        if (item?.object.kind === 'slider' && derived.isVisibleAt(item, clock.currentTime, currentMode)) {
          const offset = currentMode === 'editor' ? 0 : stackOffset(item.stackHeight, derived.circleScale);
          const free = { x: p.x - offset, y: p.y - offset };
          const grid = deps.getPositionGrid?.();
          const position = grid ? snapToPositionGrid(free, grid) : free;
          const anchors = insertSliderAnchor(decodeSliderAnchors(item.object.curvePoints), position.x, position.y);
          deps.history?.execute(new SetSliderGeometryCommand(item.object, snapGeometry(editedSliderGeometry(item.object, anchors), item.object.time, item.object.spanCount), '添加滑条锚点'));
          return;
        }
      }
    }
    if (hit) {
      const wasSoleSelected = selection.size === 1 && selection.has(hit.objectId);
      if (e.ctrlKey || e.metaKey) selection.toggle(hit.objectId);
      else if (!selection.has(hit.objectId)) selection.select(hit.objectId);
      else if (!objectEditing() && selection.size > 1) selection.select(hit.objectId);
      if (objectEditing() && plain) {
        const originals = beatmap.objects.filter((object) => selection.has(object.id) && object.kind !== 'spinner');
        if (originals.length > 0) { startGeometryDrag(e, p, originals, hit, wasSoleSelected); return; }
      }
      deps.onPartHit?.(hit, wasSoleSelected);
      return;
    }

    startBox(e, p, false);
  };

  const applyDragPreview = (p: { x: number; y: number }): void => {
    if (!drag) return;
    const objects = drag.originals.map((object) => object.kind === 'slider'
      ? { ...object, curvePoints: object.curvePoints.map((point) => ({ ...point })) }
      : { ...object });
    if (drag.anchorIndex !== undefined && objects[0]?.kind === 'slider') {
      deps.onDistanceSnapDrag?.(null);
      const slider = objects[0];
      const free = { x: Math.round(Math.min(512, Math.max(0, p.x - drag.anchorOffset))),
        y: Math.round(Math.min(384, Math.max(0, p.y - drag.anchorOffset))) };
      const snapped = snapToNearbyObject({ x: free.x + drag.anchorOffset, y: free.y + drag.anchorOffset },
        objectSnapper.getTargets(clock.currentTime, mode()));
      const grid = deps.getPositionGrid?.();
      const position = snapped && snapped.x >= 0 && snapped.x <= 512 && snapped.y >= 0 && snapped.y <= 384
        ? snapped : grid ? snapToPositionGrid(free, grid) : free;
      const geometry = snapGeometry(moveSliderAnchorGeometry(
        slider,
        drag.anchorIndex,
        position.x,
        position.y,
      ), slider.time, slider.spanCount);
      slider.curvePoints = geometry.curvePoints;
      slider.pixelLength = geometry.pixelLength;
      slider.x = geometry.curvePoints[0].x;
      slider.y = geometry.curvePoints[0].y;
    } else {
      const delta = { x: p.x - drag.startOsu.x, y: p.y - drag.startOsu.y };
      const snapped = snapObjectTranslation(drag.snapSources, delta, objectSnapper.getTargets(clock.currentTime, mode()));
      const grid = deps.getPositionGrid?.();
      const grabbedId = drag.hit?.objectId;
      const reference = drag.originals.find(object => object.id === grabbedId) ?? drag.originals[0];
      const ds = deps.getDistanceSnap?.();
      const dsAnchor = findDistanceSnapAnchor(drag.originals);
      let dsSnap: { x: number; y: number } | null = null;
      if (ds?.enabled && dsAnchor) {
        const excludeIds = new Set(drag.originals.map((object) => object.id));
        const ring = computeDistanceSnapRing(derived, dsAnchor.time, ds.spacing, { excludeIds });
        if (ring) {
          dsSnap = snapped ? null : snapPointToDistanceRing({ x: dsAnchor.x + delta.x, y: dsAnchor.y + delta.y }, ring);
          deps.onDistanceSnapDrag?.({ time: dsAnchor.time, excludeIds, targetPoint: dsSnap });
        } else {
          deps.onDistanceSnapDrag?.(null);
        }
      } else {
        deps.onDistanceSnapDrag?.(null);
      }
      const gridPosition = !snapped && !dsSnap && grid?.enabled
        ? snapToPositionGrid({ x: reference.x + delta.x, y: reference.y + delta.y }, grid)
        : null;
      const dx = snapped?.x ?? (dsSnap && dsAnchor ? dsSnap.x - dsAnchor.x : gridPosition ? gridPosition.x - reference.x : Math.round(delta.x));
      const dy = snapped?.y ?? (dsSnap && dsAnchor ? dsSnap.y - dsAnchor.y : gridPosition ? gridPosition.y - reference.y : Math.round(delta.y));
      for (const object of objects) {
        object.x += dx;
        object.y += dy;
        if (object.kind === 'slider') for (const point of object.curvePoints) { point.x += dx; point.y += dy; }
      }
    }
    drag.preview = { objects };
    deps.onGeometryPreview?.(drag.preview);
  };

  const refreshDrag = (): void => {
    if (blocked()) { cancel(); return; }
    if (transform?.moved) { previewTransform(transform); return; }
    if (!drag || !drag.moved || !objectEditing() || placement.activeTool !== 'select') return;
    applyDragPreview(drag.lastOsu);
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (blocked()) { cancel(); return; }
    const p = toOsu(e);
    // Pointer Events reports a second mouse button as a move (buttons 1 -> 3), not another down.
    // This also consumes Ctrl/Alt/Shift + right while the primary button remains held.
    if (e.button === 2 && (e.buttons & 2) !== 0 && placement.isPlacing) {
      e.preventDefault?.();
      e.stopPropagation?.();
      cancel();
      placement.updateCursor(p.x, p.y);
      placement.secondaryClick();
      return;
    }
    placement.updateCursor(p.x, p.y); // ghost 跟随（select 工具无 ghost）

    if (transform) {
      if (transform.pointerId !== e.pointerId) return;
      if ((e.buttons & 1) === 0) { finishTransform(e, false); return; }
      if (!transform.moved && Math.hypot(p.cssX - transform.start.cssX, p.cssY - transform.start.cssY) < DRAG_THRESHOLD_PX) return;
      transform.moved = true;
      transform.last = p;
      if (typeof e.shiftKey === 'boolean') transform.shiftKey = e.shiftKey;
      if (typeof e.altKey === 'boolean') transform.altKey = e.altKey;
      if (typeof e.ctrlKey === 'boolean' || typeof e.metaKey === 'boolean') transform.ctrlKey = Boolean(e.ctrlKey || e.metaKey);
      previewTransform(transform);
      return;
    }
    if (!drag && !box) {
      setHover(hoverAt(e, p));
      return;
    }

    if (drag && drag.pointerId === e.pointerId) {
      if (!objectEditing() || placement.activeTool !== 'select') { cancel(); return; }
      if (e.buttons === 0) { onPointerUp(e); return; }
      drag.lastOsu = { x: p.x, y: p.y };
      if (!drag.moved && Math.hypot(p.cssX - drag.startCssX, p.cssY - drag.startCssY) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      applyDragPreview(p);
      return;
    }

    if (!box || box.pointerId !== e.pointerId) return;
    // 拖框到浏览器窗口外松手时，pointerup / pointercancel 都不会触发（指针捕获保证 pointermove
    // 仍会送达，但 buttons 已经是 0）。在这里兜底结束拖框，避免残留框选状态。
    if (e.buttons === 0) {
      onPointerUp(e);
      return;
    }
    if (!box.moved) {
      if (Math.hypot(p.cssX - box.startCssX, p.cssY - box.startCssY) < DRAG_THRESHOLD_PX) return;
      box.moved = true;
    }
    box.curOsu = { x: p.x, y: p.y };
    emitBox(box);
    if (!box.quick) applyLiveBoxSelection(box);
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (e.type === 'pointercancel') {
      placement.cancel();
      setHover(null);
    }
    if (transform && transform.pointerId === e.pointerId) {
      finishTransform(e, true);
      return;
    }
    if (drag && drag.pointerId === e.pointerId) {
      const current = drag;
      const canCommit = e.type !== 'pointercancel' && !blocked() && objectEditing();
      cancel();
      if (!canCommit) return;
      if (!current.moved) {
        if (current.hit) {
          // ppy：多选后单击其中已选物件未拖动 → 松手收窄为仅选中该物件。
          if (selection.size > 1 && selection.has(current.hit.objectId)) selection.select(current.hit.objectId);
          deps.onPartHit?.(current.hit, current.wasSoleSelected);
        }
        return;
      }
      if (!current.preview) return;
      if (current.anchorIndex !== undefined) {
        const original = current.originals[0] as Slider;
        const updated = current.preview.objects[0] as Slider;
        if (JSON.stringify(original.curvePoints) !== JSON.stringify(updated.curvePoints)) {
          deps.history?.execute(new SetSliderGeometryCommand(original, { curvePoints: updated.curvePoints, pixelLength: updated.pixelLength }));
        }
      } else {
        const entries = current.originals.map((object, index) => ({
          id: object.id,
          from: { x: object.x, y: object.y },
          to: { x: current.preview!.objects[index].x, y: current.preview!.objects[index].y },
        })).filter((entry) => entry.from.x !== entry.to.x || entry.from.y !== entry.to.y);
        if (entries.length) {
          beatmap.beginBatch();
          try { deps.history?.execute(new MoveObjectsCommand(entries)); } finally { beatmap.endBatch(); }
        }
      }
      return;
    }
    const current = box;
    if (!current || current.pointerId !== e.pointerId) return;
    box = null;
    emitBox(null);
    releasePointer(e.pointerId);
    if (e.type === 'pointercancel' || blocked()) {
      if (!current.quick && current.moved && current.beforeIds !== null) selection.setRange(current.beforeIds);
      return;
    }

    if (current.quick) {
      if (e.type !== 'pointercancel') finishQuick(current);
      return;
    }
    if (!current.moved) {
      if (!current.additive) selection.clear();
      deps.onEmptyClick?.();
      return;
    }
    applyLiveBoxSelection(current);
  };

  /** Pointer-down already performed the gesture. Contextmenu must never apply it a second time. */
  const onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  const onBlur = (): void => { cancel(); placement.cancel(); };
  const onKey = (event: KeyboardEvent): void => {
    if (event.type === 'keydown' && event.key === 'Escape') {
      const hadTransform = transform !== null;
      const isBlocked = blocked();
      cancel();
      placement.cancel();
      if (hadTransform && !isBlocked && !event.ctrlKey && !event.metaKey) {
        event.preventDefault?.();
        selection.clear();
      }
      return;
    }
    if (!transform || !['Shift', 'Alt', 'Control', 'Meta'].includes(event.key)) return;
    if (event.key === 'Alt') event.preventDefault?.();
    if (blocked()) { cancel(); return; }
    const field = event.key === 'Shift' ? 'shiftKey' : event.key === 'Alt' ? 'altKey' : 'ctrlKey';
    const pressed = event.type === 'keydown' || (field === 'ctrlKey' && Boolean(event.ctrlKey || event.metaKey));
    if (transform[field] === pressed) return;
    transform[field] = pressed;
    if (transform.moved) previewTransform(transform);
  };
  const onLeave = (): void => setHover(null);
  const unsubscribeSelection = selection.subscribe(() => {
    if (transform) cancel();
    else setHover(null);
  });
  const onLostCapture = (): void => cancel();
  const unsubscribeBeatmap = beatmap.subscribe((event) => {
    if (event.type === 'objects-removed' && event.objects.length === 0) { cancel(); placement.cancel(); }
    else if (event.type === 'objects-updated' || event.type === 'objects-removed') {
      const targets = transform?.originals ?? drag?.targetIds;
      if (targets && event.objects.some(object => targets.has(object.id))) cancel();
      else if (hovered && event.objects.some(object => selection.has(object.id))) setHover(null);
    } else if (event.type === 'control-points-changed' || event.type === 'difficulty-changed') {
      refreshDrag();
    }
  });
  let lastMode = placement.editMode;
  let lastTool = placement.activeTool;
  const unsubscribePlacement = placement.subscribe(() => {
    if (placement.editMode !== lastMode || placement.activeTool !== lastTool) cancel();
    lastMode = placement.editMode;
    lastTool = placement.activeTool;
  });

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('lostpointercapture', onLostCapture);
  hostWindow?.addEventListener('blur', onBlur);
  hostWindow?.addEventListener('keydown', onKey);
  hostWindow?.addEventListener('keyup', onKey);

  return {
    cancel,
    refreshDrag,
    dispose(): void {
      cancel();
      unsubscribeBeatmap();
      unsubscribeSelection();
      unsubscribePlacement();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('lostpointercapture', onLostCapture);
      hostWindow?.removeEventListener('blur', onBlur);
      hostWindow?.removeEventListener('keydown', onKey);
      hostWindow?.removeEventListener('keyup', onKey);
    },
  };
}
