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

import type { EditorClockLike } from '../core/editorClock';
import type { EditorSelection } from '../core/selection';
import type { HitObject, Slider } from '../beatmap/types';
import { stackOffset } from '../core/stacking';
import { MoveObjectsCommand, RemoveObjectsCommand } from '../history/commands';
import type { EditorHistory } from '../history/history';
import type { QuickHitsoundGesture } from '../hitsound/quickHitsound';
import type { PlacementController } from '../input/tools';
import { decodeSliderAnchors } from '../input/sliderConstruction';
import { computeSliderPath } from '../objects/sliderPath';
import { playfieldTransform } from './PlayfieldCanvas';
import { snapToPositionGrid, type PositionGridPrefs } from './positionGrid';
import { computeDistanceSnapRing, findDistanceSnapAnchor, snapPointToDistanceRing } from './distanceSnap';
import type { EditorDerivedState } from './derivedState';
import { pickObjectPart, pickSelectedOutlinePart, type PartHit } from './sliderParts';
import { ObjectSnapProvider, objectSnapShape, snapObjectTranslation, snapToNearbyObject, type ObjectSnapShape } from './objectPositionSnap';
import { type GeometryPreview, type SliderGeometry } from './geometryEditing';
import { editedSliderGeometry, insertSliderAnchor, moveSliderAnchorGeometry, pickSliderAnchor, SetSliderGeometryCommand } from './geometryEditing';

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
  const beatmap = derived.beatmap;
  const objectSnapper = new ObjectSnapProvider(derived, selection);
  const objectEditing = (): boolean => placement.editMode === 'objects' && !!deps.history;
  const blocked = (): boolean => deps.isInputBlocked?.() ?? false;
  const hostWindow = canvas.ownerDocument?.defaultView ?? (typeof window === 'undefined' ? null : window);
  const snapGeometry = (geometry: SliderGeometry, time: number): SliderGeometry => ({
    ...geometry,
    pixelLength: placement.snapSliderLength(
      computeSliderPath(geometry.curvePoints, { formatVersion: derived.formatVersion }).calculatedDistance,
      time,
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

  const releasePointer = (pointerId: number): void => {
    try { canvas.releasePointerCapture?.(pointerId); } catch { /* capture may already be released */ }
  };
  const cancel = (): void => {
    const pointerId = drag?.pointerId ?? box?.pointerId;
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
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events may not support capture */ }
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
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // 合成事件的 pointerId 可能不支持 capture
    }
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
    const inRect = (x: number, y: number): boolean => x >= x0 && x <= x1 && y >= y0 && y <= y1;
    return derived
      .visibleAt(clock.currentTime, currentMode)
      .filter((d) => {
        const off = currentMode === 'editor' ? 0 : stackOffset(d.stackHeight, derived.circleScale);
        if (inRect(d.object.x + off, d.object.y + off)) return true;
        if (d.object.kind === 'slider' && d.path && d.path.path.length > 0) {
          return d.path.path.some((pt) => inRect(pt.x + off, pt.y + off));
        }
        return false;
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

  const toOsu = (e: PointerEvent | MouseEvent): { x: number; y: number; cssX: number; cssY: number } => {
    const rect = canvas.getBoundingClientRect();
    const cssX = e.clientX - rect.left;
    const cssY = e.clientY - rect.top;
    const { scale, ox, oy } = playfieldTransform(rect.width, rect.height);
    return { x: (cssX - ox) / scale, y: (cssY - oy) / scale, cssX, cssY };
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
      const anchor = placement.activeTool === 'select' ? pickSliderAnchor(derived, selection.ids, p.x, p.y, 8 / scale, mode()) : null;
      if (anchor) {
        const anchors = decodeSliderAnchors(anchor.slider.curvePoints);
        // Removing an endpoint from the minimum path deletes the slider instead of leaving an invalid one.
        if (anchors.length <= 2) {
          deps.history?.execute(new RemoveObjectsCommand([anchor.slider]));
          return;
        }
        anchors.splice(anchor.index, 1);
        deps.history?.execute(new SetSliderGeometryCommand(anchor.slider, snapGeometry(editedSliderGeometry(anchor.slider, anchors), anchor.slider.time), '删除滑条锚点'));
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
    if (box || drag) cancel();

    if (placement.activeTool !== 'select') {
      placement.primaryClick(p.x, p.y);
      return;
    }

    const plain = !e.ctrlKey && !e.metaKey;
    const currentMode = mode();
    let hit = pickObjectPart(derived, clock.currentTime, p.x, p.y, currentMode, plain ? selection.ids : undefined);
    if (objectEditing()) {
      const outlineHit = plain && selection.size > 0 && (!hit || !selection.has(hit.objectId))
        ? pickSelectedOutlinePart(derived, selection.ids, p.x, p.y, currentMode) : null;
      if (outlineHit) hit = outlineHit;
      const bounds = canvas.getBoundingClientRect();
      const anchor = outlineHit ? null : pickSliderAnchor(derived, selection.ids, p.x, p.y, 8 / playfieldTransform(bounds.width, bounds.height).scale, currentMode);
      // 普通拖动仅编辑可见滑条的锚点；离窗后节点环拖整条，身子按空白处理。
      if (anchor && (!plain || hit?.objectId === anchor.slider.id ||
        derived.visibleAt(clock.currentTime, currentMode).some(d => d.object.id === anchor.slider.id))) {
        const anchors = decodeSliderAnchors(anchor.slider.curvePoints);
        if (e.ctrlKey || e.metaKey) {
          // Only internal anchors join two segments; endpoints are never red breakpoints.
          if (anchor.index > 0 && anchor.index < anchors.length - 1) {
            anchors[anchor.index].red = !anchors[anchor.index].red;
            deps.history?.execute(new SetSliderGeometryCommand(anchor.slider, snapGeometry(editedSliderGeometry(anchor.slider, anchors), anchor.slider.time), '切换滑条红锚点'));
          }
          return;
        }
        startGeometryDrag(e, p, [anchor.slider], hit, true, anchor.index, anchor.offset);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && selection.size === 1 && (!hit || selection.has(hit.objectId))) {
        const item = derived.objects.find((candidate) => selection.has(candidate.object.id));
        if (item?.object.kind === 'slider') {
          const offset = mode() === 'editor' ? 0 : stackOffset(item.stackHeight, derived.circleScale);
          const free = { x: p.x - offset, y: p.y - offset };
          const grid = deps.getPositionGrid?.();
          const position = grid ? snapToPositionGrid(free, grid) : free;
          const anchors = insertSliderAnchor(decodeSliderAnchors(item.object.curvePoints), position.x, position.y);
          deps.history?.execute(new SetSliderGeometryCommand(item.object, snapGeometry(editedSliderGeometry(item.object, anchors), item.object.time), '添加滑条锚点'));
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
      ), slider.time);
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
    if (e.type === 'pointercancel') placement.cancel();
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
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') { cancel(); placement.cancel(); }
  };
  const onLostCapture = (): void => cancel();
  const unsubscribeBeatmap = beatmap.subscribe((event) => {
    if (event.type === 'objects-removed' && event.objects.length === 0) { cancel(); placement.cancel(); }
    else if (drag && (event.type === 'objects-updated' || event.type === 'objects-removed')) {
      const { targetIds } = drag;
      if (event.objects.some(object => targetIds.has(object.id))) cancel();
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
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('lostpointercapture', onLostCapture);
  hostWindow?.addEventListener('blur', onBlur);
  hostWindow?.addEventListener('keydown', onKeyDown);

  return {
    cancel,
    refreshDrag,
    dispose(): void {
      cancel();
      unsubscribeBeatmap();
      unsubscribePlacement();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('lostpointercapture', onLostCapture);
      hostWindow?.removeEventListener('blur', onBlur);
      hostWindow?.removeEventListener('keydown', onKeyDown);
    },
  };
}
