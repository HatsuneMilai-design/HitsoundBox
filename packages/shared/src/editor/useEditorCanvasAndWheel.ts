import { useEffect, useLayoutEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { EditorWaveform } from './audio/waveform';
import type { EditorBeatmap } from './beatmap/editorBeatmap';
import type { TimingPointRow } from './beatmap/types';
import type { EditorClockLike } from './core/editorClock';
import type { EditorSelection } from './core/selection';
import { RemoveObjectsCommand } from './history/commands';
import type { EditorHistory } from './history/history';
import type { PartFocus } from './hitsound/nodeFocus';
import type { QuickHitsoundGesture } from './hitsound/quickHitsound';
import { REPLACE_LENIENCY_MS, type PlacementController } from './input/tools';
import { clampSeekTime, routeWheel, seekWheelDelta, shouldHandleWheel, WHEEL_STEP_THRESHOLD_PX, WheelStepAccumulator, wheelSnapSeekTime } from './input/wheelSeek';
import type { LiveCanvasOverlaySource } from './live/liveCanvasOverlay';
import { renderedCircleRadius } from './playfield/circleSize';
import type { EditorDerivedState } from './playfield/derivedState';
import { computeDistanceSnapRing, findDistanceSnapAnchor, stepDistanceSpacing, type DistanceSnapOverlay } from './playfield/distanceSnap';
import { resizeSliderSpanArrays, SetSliderSpanStateCommand, snapshotSliderSpans, type GeometryPreview } from './playfield/geometryEditing';
import { attachPlayfieldInteraction, type BoxSelectRect, type PlayfieldInteraction } from './playfield/interaction';
import type { BitmapNumberFont } from './playfield/numberFont';
import type { RenderMode } from './playfield/objectRenderer';
import { visualCircleRadius } from './playfield/objectSkin';
import { PlayfieldCanvas, playfieldTransform } from './playfield/PlayfieldCanvas';
import { isClientPointInPlayfieldInnerRect } from './playfield/playfieldRect';
import type { PositionGridPrefs } from './playfield/positionGrid';
import { selectionBoxCircleRadius } from './playfield/selectionBounds';
import type { PartHit } from './playfield/sliderParts';
import type { TransformBoxOverlay } from './playfield/transformBox';
import type { CustomSkinRenderer } from './skin/skinRenderer';
import { stepDivisor } from './timeline/grid';
import type { GreenLineMove } from './timeline/greenLineDrag';
import { MoveObjectTimesCommand } from './timeline/objectTimeDrag';
import { OverviewCanvas } from './timeline/OverviewCanvas';
import type { QuickAddHit } from './timeline/quickTiming';
import type { RangeHighlight } from './timeline/rangeHighlights';
import { TimelineCanvas, type TimingAnchor } from './timeline/TimelineCanvas';
import { resolveTimingPopover } from './timeline/timingMarkers';
import type { TimingMarks } from './timeline/timingMarks';
import { visibleMsToZoom, type TimelineViewport } from './timeline/viewport';

export interface EditorCanvasClockLike extends EditorClockLike {
  readonly targetTime: number;
  readonly seekAnimating: boolean;
  seek(timeMs: number): void;
  seekSmoothly(timeMs: number): void;
}

export interface EditorCanvasPlayerLike {
  readonly durationMs: number;
  readonly playbackRate: number;
  subscribe(listener: () => void): () => void;
}

export interface EditorCanvasLiveSessionLike {
  readonly isActive: boolean;
  readonly overlay: LiveCanvasOverlaySource;
  subscribe(listener: () => void): () => void;
  getSnapshot(): { readonly followClientId: string | null; readonly penActive: boolean };
  updateLocalPresence(
    patch: {
      area?: 'playfield' | 'timeline' | null;
      cursor?: { x: number; y: number } | null;
      timeMs?: number;
      isPlaying?: boolean;
      rate?: number;
    },
    immediate?: boolean,
  ): void;
  startBrushStroke(x: number, y: number, timeMs: number): string | null;
  appendBrushPoint(strokeId: string, x: number, y: number): void;
  endBrushStroke(strokeId: string): void;
  breakFollow(): void;
}

export interface UseEditorCanvasAndWheelParams {
  rootRef: MutableRefObject<HTMLDivElement | null>;
  playfieldHostRef: MutableRefObject<HTMLDivElement | null>;
  timelineHostRef: MutableRefObject<HTMLDivElement | null>;
  overviewHostRef: MutableRefObject<HTMLDivElement | null>;
  playfieldCanvasRef: MutableRefObject<PlayfieldCanvas | null>;
  playfieldOccludedRef?: MutableRefObject<boolean>;
  timelineCanvasRef: MutableRefObject<TimelineCanvas | null>;
  overviewCanvasRef: MutableRefObject<OverviewCanvas | null>;
  playfieldInteractionRef: MutableRefObject<PlayfieldInteraction | null>;
  cancelPlayfieldGestureRef: MutableRefObject<() => void>;
  cancelTimelineGestureRef: MutableRefObject<() => void>;
  dsButtonRef: MutableRefObject<HTMLButtonElement | null>;
  derived: EditorDerivedState;
  beatmap: EditorBeatmap;
  history: EditorHistory;
  selection: EditorSelection;
  placement: PlacementController;
  viewport: TimelineViewport;
  waveform: EditorWaveform;
  clock: EditorCanvasClockLike;
  player: EditorCanvasPlayerLike;
  scheduler: { update(): void };
  slideLoops: { update(): void };
  midiScheduler: { update(): void };
  liveSession: EditorCanvasLiveSessionLike;
  syncingFollowRef: MutableRefObject<boolean>;
  lastShownTimeRef: MutableRefObject<number>;
  setTime: (timeMs: number) => void;
  setZoom: Dispatch<SetStateAction<number>>;
  setDivisor: Dispatch<SetStateAction<number>>;
  setGeometryPreview: (preview: GeometryPreview | null) => void;
  geometryPreviewRef: MutableRefObject<GeometryPreview | null>;
  mapsetToolsPreviewRef: MutableRefObject<GeometryPreview | null>;
  positionGridRef: MutableRefObject<PositionGridPrefs>;
  isEffectiveDistanceSnapEnabled: () => boolean;
  altDsModeRef: MutableRefObject<'idle' | 'invert' | 'adjusting-ds' | 'suppressed'>;
  altDsUsedRef: MutableRefObject<boolean>;
  setAltDsMode: (next: 'idle' | 'invert' | 'adjusting-ds' | 'suppressed') => void;
  dragDistanceInfoRef: MutableRefObject<{ time: number; excludeIds: ReadonlySet<string>; targetPoint: { x: number; y: number } | null } | null>;
  distanceSpacingRef: MutableRefObject<number>;
  updateDistanceSpacing: (raw: number) => void;
  flashDsBadge: () => void;
  divisorRef: MutableRefObject<number>;
  getContentEnd: () => number;
  bgUrlRef: MutableRefObject<string | null>;
  partFocusRef: MutableRefObject<PartFocus | null>;
  renderModeRef: MutableRefObject<RenderMode>;
  numberFontRef: MutableRefObject<BitmapNumberFont | null>;
  getCustomSkinRuntime: () => { readonly renderer: CustomSkinRenderer | null } | null | undefined;
  editorActiveRef: MutableRefObject<boolean>;
  offscreenObjectIdSetRef: MutableRefObject<ReadonlySet<string>>;
  linkImportBusyRef: MutableRefObject<boolean>;
  receivedBusyRef: MutableRefObject<boolean>;
  shortcutsOpenRef: MutableRefObject<boolean>;
  editorInputBlocked: () => boolean;
  onPlayfieldPartHit: (hit: PartHit, wasSoleSelected: boolean) => void;
  onTimelinePartHit: (hit: PartHit, wasSoleSelected: boolean) => void;
  isQuickHitsoundActive: () => boolean;
  quickHitsoundRef: MutableRefObject<(g: QuickHitsoundGesture, source: 'playfield' | 'timeline') => void>;
  rangeHighlightsRef: MutableRefObject<readonly RangeHighlight[]>;
  waveformVisibleRef: MutableRefObject<boolean>;
  timingClickRef: MutableRefObject<(hit: { row: TimingPointRow; anchor: TimingAnchor } | null) => void>;
  liveReadOnlyRef: MutableRefObject<boolean>;
  moveGreenTimingRef: MutableRefObject<(moves: readonly GreenLineMove[], opts?: { shiftObjectsDelta?: number; shiftObjectIds?: readonly string[] }) => void>;
  activeTimingKeyRef: MutableRefObject<string | null>;
  activeTimingRowIdRef: MutableRefObject<string | null>;
  timingAnchorStore: { set(v: TimingAnchor | null): void };
  timingMarksRef: MutableRefObject<TimingMarks>;
  quickAddStore: { set(v: QuickAddHit | null): void };
  instantTimelineSeekRef: MutableRefObject<boolean>;
  wheelSeekRef: MutableRefObject<(e: WheelEvent) => void>;
}

export function useEditorCanvasAndWheel({
  rootRef,
  playfieldHostRef,
  timelineHostRef,
  overviewHostRef,
  playfieldCanvasRef,
  playfieldOccludedRef,
  timelineCanvasRef,
  overviewCanvasRef,
  playfieldInteractionRef,
  cancelPlayfieldGestureRef,
  cancelTimelineGestureRef,
  dsButtonRef,
  derived,
  beatmap,
  history,
  selection,
  placement,
  viewport,
  waveform,
  clock,
  player,
  scheduler,
  slideLoops,
  midiScheduler,
  liveSession,
  syncingFollowRef,
  lastShownTimeRef,
  setTime,
  setZoom,
  setDivisor,
  setGeometryPreview,
  geometryPreviewRef,
  mapsetToolsPreviewRef,
  positionGridRef,
  isEffectiveDistanceSnapEnabled,
  altDsModeRef,
  altDsUsedRef,
  setAltDsMode,
  dragDistanceInfoRef,
  distanceSpacingRef,
  updateDistanceSpacing,
  flashDsBadge,
  divisorRef,
  getContentEnd,
  bgUrlRef,
  partFocusRef,
  renderModeRef,
  numberFontRef,
  getCustomSkinRuntime,
  editorActiveRef,
  offscreenObjectIdSetRef,
  linkImportBusyRef,
  receivedBusyRef,
  shortcutsOpenRef,
  editorInputBlocked,
  onPlayfieldPartHit,
  onTimelinePartHit,
  isQuickHitsoundActive,
  quickHitsoundRef,
  rangeHighlightsRef,
  waveformVisibleRef,
  timingClickRef,
  liveReadOnlyRef,
  moveGreenTimingRef,
  activeTimingKeyRef,
  activeTimingRowIdRef,
  timingAnchorStore,
  timingMarksRef,
  quickAddStore,
  instantTimelineSeekRef,
  wheelSeekRef,
}: UseEditorCanvasAndWheelParams) {
  const onPlayfieldPartHitRef = useRef(onPlayfieldPartHit);
  const onTimelinePartHitRef = useRef(onTimelinePartHit);
  useLayoutEffect(() => {
    onPlayfieldPartHitRef.current = onPlayfieldPartHit;
    onTimelinePartHitRef.current = onTimelinePartHit;
  });
  useEffect(() => {
    const host = playfieldHostRef.current;
    if (!host) return;
    let boxSelectRect: BoxSelectRect | null = null;
    let transformBoxOverlay: TransformBoxOverlay | null = null;
    const playfield = new PlayfieldCanvas(
      host,
      derived,
      clock,
      {
        onTimeChange: (t) => {
          scheduler.update();
          slideLoops.update();
          midiScheduler.update();
          if (Math.abs(t - lastShownTimeRef.current) >= (clock.isPlaying ? 33 : 0.5)) {
            lastShownTimeRef.current = t;
            setTime(t);
          }
          if (liveSession.isActive && !syncingFollowRef.current && liveSession.getSnapshot().followClientId === null) {
            liveSession.updateLocalPresence({ timeMs: t, isPlaying: clock.isPlaying, rate: player.playbackRate });
          }
        },
      },
      {
        selection,
        isVisuallyOccluded: () => playfieldOccludedRef?.current === true,
        ghostProvider: () => placement.getGhost(),
        getEditMode: () => placement.editMode,
        getPositionGrid: () => positionGridRef.current,
        getDistanceSnapOverlay: (): DistanceSnapOverlay | null => {
          if (placement.editMode !== 'objects' || !isEffectiveDistanceSnapEnabled()) return null;
          const temporary = altDsModeRef.current === 'invert' || altDsModeRef.current === 'adjusting-ds';
          const dragInfo = dragDistanceInfoRef.current;
          if (dragInfo) {
            const ring = computeDistanceSnapRing(derived, dragInfo.time, distanceSpacingRef.current, {
              excludeIds: dragInfo.excludeIds,
            });
            return ring ? { ring, targetPoint: dragInfo.targetPoint, temporary } : null;
          }
          const ghost = placement.getGhost();
          if (ghost && (ghost.kind === 'circle' || (ghost.kind === 'slider' && ghost.anchors.length === 0))) {
            const ring = computeDistanceSnapRing(derived, ghost.time, distanceSpacingRef.current, {
              replaceLeniencyMs: REPLACE_LENIENCY_MS,
            });
            if (!ring) return null;
            const targetPoint = ghost.kind === 'circle' ? { x: ghost.x, y: ghost.y } : ghost.cursor;
            return { ring, targetPoint, temporary };
          }
          if (altDsModeRef.current === 'adjusting-ds') {
            const selectedAnchor =
              selection.size > 0 ? findDistanceSnapAnchor(beatmap.objects, selection.ids) : null;
            const ring = selectedAnchor
              ? computeDistanceSnapRing(derived, selectedAnchor.time, distanceSpacingRef.current, {
                  excludeIds: new Set(selection.ids),
                })
              : computeDistanceSnapRing(
                  derived,
                  beatmap.controlPoints.snapTime(Math.max(0, clock.currentTime), divisorRef.current),
                  distanceSpacingRef.current,
                  { replaceLeniencyMs: REPLACE_LENIENCY_MS },
                );
            return ring ? { ring, targetPoint: null, temporary: true } : null;
          }
          return null;
        },
        getGeometryPreview: () => geometryPreviewRef.current ?? mapsetToolsPreviewRef.current,
        getContentEndTime: getContentEnd,
        getBackgroundImageVisible: () => bgUrlRef.current !== null,
        getPartFocus: () => partFocusRef.current,
        getRenderMode: () => renderModeRef.current,
        getBoxSelectRect: () => boxSelectRect,
        getTransformBoxOverlay: () => transformBoxOverlay,
        getNumberFont: () => numberFontRef.current,
        getSkin: () => getCustomSkinRuntime()?.renderer ?? null,
        getLiveOverlay: () => liveSession.overlay,
        isActive: () => editorActiveRef.current,
        getOffscreenIds: () => offscreenObjectIdSetRef.current,
      },
    );
    playfieldCanvasRef.current = playfield;
    const interaction = attachPlayfieldInteraction(playfield.canvasElement, {
      derived,
      selection,
      clock,
      placement,
      history,
      onGeometryPreview: setGeometryPreview,
      getPartFocus: () => partFocusRef.current,
      getCircleRadius: () => {
        const visualRadius = visualCircleRadius(derived.circleRadius);
        return selectionBoxCircleRadius(visualRadius, renderedCircleRadius(visualRadius, !!getCustomSkinRuntime()?.renderer));
      },
      onTransformBoxOverlay: (overlay) => {
        transformBoxOverlay = overlay;
        playfield.invalidate();
      },
      getPositionGrid: () => positionGridRef.current,
      getDistanceSnap: () => ({ enabled: isEffectiveDistanceSnapEnabled(), spacing: distanceSpacingRef.current }),
      onDistanceSnapDrag: (info) => {
        dragDistanceInfoRef.current = info;
      },
      isInputBlocked: () => linkImportBusyRef.current || receivedBusyRef.current || editorInputBlocked(),
      onPartHit: (hit, wasSoleSelected) => onPlayfieldPartHitRef.current(hit, wasSoleSelected),
      getRenderMode: () => renderModeRef.current,
      onBoxChange: (rect) => {
        boxSelectRect = rect;
      },
      isQuickHitsoundEnabled: () => isQuickHitsoundActive(),
      onQuickHitsound: (g) => quickHitsoundRef.current(g, 'playfield'),
    });

    const pfCanvas = playfield.canvasElement;
    let activeStrokeId: string | null = null;
    let activeStrokePointerId = -1;
    let swallowStrokePointerId = -1;
    const finishActiveStroke = (swallowRemainingPointer: boolean) => {
      if (activeStrokeId === null) return;
      liveSession.endBrushStroke(activeStrokeId);
      if (swallowRemainingPointer && activeStrokePointerId !== -1) {
        swallowStrokePointerId = activeStrokePointerId;
        try { pfCanvas.releasePointerCapture(activeStrokePointerId); } catch { /* ignore */ }
      }
      activeStrokeId = null;
      activeStrokePointerId = -1;
    };
    const unsubscribePen = liveSession.subscribe(() => {
      if (!liveSession.getSnapshot().penActive && activeStrokeId !== null) finishActiveStroke(true);
    });
    const toOsuCoords = (e: PointerEvent): { x: number; y: number } | null => {
      const rect = pfCanvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const { scale, ox, oy } = playfieldTransform(rect.width, rect.height);
      if (scale <= 0) return null;
      return { x: (e.clientX - rect.left - ox) / scale, y: (e.clientY - rect.top - oy) / scale };
    };
    const onLivePointerDown = (e: PointerEvent) => {
      swallowStrokePointerId = -1;
      if (!liveSession.getSnapshot().penActive || e.button !== 0 || editorInputBlocked()) return;
      const pt = toOsuCoords(e);
      if (!pt) return;
      e.preventDefault();
      e.stopPropagation();
      const id = liveSession.startBrushStroke(pt.x, pt.y, clock.currentTime);
      if (!id) return;
      activeStrokeId = id;
      activeStrokePointerId = e.pointerId;
      try { pfCanvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    const onLivePointerMove = (e: PointerEvent) => {
      if (swallowStrokePointerId !== -1 && e.pointerId === swallowStrokePointerId) {
        if ((e.buttons & 1) === 0) {
          swallowStrokePointerId = -1;
        } else {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }
      if (!liveSession.isActive) return;
      const pt = toOsuCoords(e);
      if (!pt) return;
      liveSession.updateLocalPresence({
        area: 'playfield',
        cursor: pt,
        timeMs: clock.currentTime,
        isPlaying: clock.isPlaying,
        rate: player.playbackRate,
      });
      if (activeStrokeId !== null && e.pointerId === activeStrokePointerId) {
        e.preventDefault();
        e.stopPropagation();
        liveSession.appendBrushPoint(activeStrokeId, pt.x, pt.y);
      }
    };
    const onLivePointerUp = (e: PointerEvent) => {
      if (swallowStrokePointerId !== -1 && e.pointerId === swallowStrokePointerId) {
        if (e.type === 'lostpointercapture') return;
        e.preventDefault();
        e.stopPropagation();
        swallowStrokePointerId = -1;
        return;
      }
      if (activeStrokeId === null || e.pointerId !== activeStrokePointerId) return;
      e.stopPropagation();
      finishActiveStroke(false);
    };
    const onWindowLivePointerEnd = (e: PointerEvent) => {
      if (swallowStrokePointerId === -1 || e.pointerId !== swallowStrokePointerId) return;
      if (e.target === pfCanvas) return;
      swallowStrokePointerId = -1;
    };
    const onLivePointerLeave = () => {
      if (!liveSession.isActive) return;
      liveSession.updateLocalPresence({ area: null, cursor: null }, true);
    };
    pfCanvas.addEventListener('pointerdown', onLivePointerDown, true);
    pfCanvas.addEventListener('pointermove', onLivePointerMove, true);
    pfCanvas.addEventListener('pointerup', onLivePointerUp, true);
    pfCanvas.addEventListener('pointercancel', onLivePointerUp, true);
    pfCanvas.addEventListener('lostpointercapture', onLivePointerUp, true);
    pfCanvas.addEventListener('pointerleave', onLivePointerLeave);
    window.addEventListener('pointerup', onWindowLivePointerEnd, true);
    window.addEventListener('pointercancel', onWindowLivePointerEnd, true);

    playfieldInteractionRef.current = interaction;
    cancelPlayfieldGestureRef.current = interaction.cancel;
    return () => {
      unsubscribePen();
      finishActiveStroke(true);
      pfCanvas.removeEventListener('pointerdown', onLivePointerDown, true);
      pfCanvas.removeEventListener('pointermove', onLivePointerMove, true);
      pfCanvas.removeEventListener('pointerup', onLivePointerUp, true);
      pfCanvas.removeEventListener('pointercancel', onLivePointerUp, true);
      pfCanvas.removeEventListener('lostpointercapture', onLivePointerUp, true);
      pfCanvas.removeEventListener('pointerleave', onLivePointerLeave);
      window.removeEventListener('pointerup', onWindowLivePointerEnd, true);
      window.removeEventListener('pointercancel', onWindowLivePointerEnd, true);
      playfieldInteractionRef.current = null;
      dragDistanceInfoRef.current = null;
      cancelPlayfieldGestureRef.current = () => {};
      interaction.dispose();
      playfieldCanvasRef.current = null;
      playfield.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derived, clock, selection, history, beatmap, placement, player, scheduler, slideLoops]);

  useEffect(() => {
    const host = timelineHostRef.current;
    if (!host) return;
    viewport.setContentRange(0, getContentEnd());
    const timeline = new TimelineCanvas(host, {
      derived,
      clock,
      viewport,
      selection,
      getDivisor: () => divisorRef.current,
      getRangeHighlights: () => rangeHighlightsRef.current,
      ghostProvider: () => placement.getGhost(),
      waveform,
      getWaveformVisible: () => waveformVisibleRef.current,
      onZoomChange: setZoom,
      getPartFocus: () => partFocusRef.current,
      onPartHit: (hit, wasSoleSelected) => onTimelinePartHitRef.current(hit, wasSoleSelected),
      getNumberFont: () => numberFontRef.current,
      getSkin: () => getCustomSkinRuntime()?.renderer ?? null,
      onTimingClick: (hit) => timingClickRef.current(hit),
      canDragGreenTiming: () => !liveReadOnlyRef.current && !history.readOnly,
      onGreenTimingMove: (moves, opts) => moveGreenTimingRef.current(moves, opts),
      getActiveTiming: () => {
        const key = activeTimingKeyRef.current;
        return key ? resolveTimingPopover(derived.beatmap, { key, rowId: activeTimingRowIdRef.current }) : null;
      },
      onActiveTimingAnchor: (a) => timingAnchorStore.set(a),
      getTimingMarks: () => timingMarksRef.current,
      onQuickAddHover: (hit) => quickAddStore.set(hit),
      isQuickHitsoundEnabled: () => isQuickHitsoundActive(),
      onQuickHitsound: (g) => quickHitsoundRef.current(g, 'timeline'),
      onSecondaryAction: () => {
        if (!placement.isPlacing) return false;
        placement.secondaryClick();
        return true;
      },
      onDeleteObject: (id) => {
        if (placement.editMode !== 'objects') return;
        const object = beatmap.getObject(id);
        if (object) history.execute(new RemoveObjectsCommand([object]));
      },
      onGeometryPreview: setGeometryPreview,
      getGeometryPreview: () => geometryPreviewRef.current ?? mapsetToolsPreviewRef.current,
      isObjectEditing: () => placement.editMode === 'objects' && !placement.isPlacing,
      onObjectTimeMove: (changes) => {
        if (placement.editMode !== 'objects' || placement.isPlacing) return;
        history.execute(new MoveObjectTimesCommand(beatmap, changes));
      },
      onSliderTailAdjust: (id, spanCount) => {
        if (placement.editMode !== 'objects') return;
        const object = beatmap.getObject(id);
        if (!object || object.kind !== 'slider' || object.spanCount === spanCount) return;
        const updated = structuredClone(object);
        updated.spanCount = spanCount;
        resizeSliderSpanArrays(updated, spanCount);
        history.execute(new SetSliderSpanStateCommand(object, snapshotSliderSpans(updated)));
      },
      isInputBlocked: () => linkImportBusyRef.current || receivedBusyRef.current || editorInputBlocked(),
      getLiveOverlay: () => liveSession.overlay,
      onPointerPosition: (pos) => {
        if (!liveSession.isActive) return;
        liveSession.updateLocalPresence(
          pos
            ? {
                area: 'timeline',
                cursor: { x: pos.timeMs, y: pos.normY },
                timeMs: clock.currentTime,
                isPlaying: clock.isPlaying,
                rate: player.playbackRate,
              }
            : { area: null, cursor: null },
          pos === null,
        );
      },
      onUserScrub: () => liveSession.breakFollow(),
      isActive: () => editorActiveRef.current,
    });
    timelineCanvasRef.current = timeline;
    cancelTimelineGestureRef.current = () => timeline.cancelInteraction();
    const unsub = derived.subscribe(() => viewport.setContentRange(0, getContentEnd()));
    const unsubPlayer = player.subscribe(() => viewport.setContentRange(0, getContentEnd()));
    return () => {
      unsub();
      unsubPlayer();
      timelineCanvasRef.current = null;
      timeline.dispose();
      cancelTimelineGestureRef.current = () => {};
      setGeometryPreview(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derived, clock, viewport, selection, history, player, waveform]);

  useEffect(() => {
    const host = overviewHostRef.current;
    if (!host) return;
    const overview = new OverviewCanvas(host, {
      derived,
      clock,
      getTrackLength: () => player.durationMs,
      getRangeHighlights: () => rangeHighlightsRef.current,
      viewport,
      onScrub: (t) => {
        viewport.setCenterTime(t);
        lastShownTimeRef.current = t;
        setTime(t);
      },
      getLiveOverlay: () => liveSession.overlay,
      onUserScrub: () => liveSession.breakFollow(),
      isActive: () => editorActiveRef.current,
    });
    overviewCanvasRef.current = overview;
    return () => {
      overviewCanvasRef.current = null;
      overview.dispose();
    };
  }, [derived, clock, viewport, player, setTime, liveSession, editorActiveRef, lastShownTimeRef, overviewCanvasRef, overviewHostRef, rangeHighlightsRef]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const acc = new WheelStepAccumulator();
    const divisorAcc = new WheelStepAccumulator();
    const dsAcc = new WheelStepAccumulator();
    const applyWheelSeek = (e: WheelEvent) => {
      if (linkImportBusyRef.current || shortcutsOpenRef.current || editorInputBlocked()) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? WHEEL_STEP_THRESHOLD_PX : 1;
      const steps = acc.push(seekWheelDelta(e) * unit);
      if (steps === 0) return;
      const cur = clock.targetTime;
      const { beatLength, time: refTime } = beatmap.controlPoints.timingPointAt(cur);
      const divisor = clock.isPlaying ? 1 : divisorRef.current;
      const step = (beatLength / divisor) * (e.shiftKey ? 4 : 1);
      const next = clampSeekTime(wheelSnapSeekTime(cur, steps, step, refTime), getContentEnd());
      if (next === cur) return;
      liveSession.breakFollow();
      if (instantTimelineSeekRef.current) {
        clock.seek(next);
        viewport.setCenterTime(next);
      } else {
        clock.seekSmoothly(next);
        if (!clock.seekAnimating) viewport.setCenterTime(next);
      }
    };
    wheelSeekRef.current = applyWheelSeek;
    const onWheel = (e: WheelEvent) => {
      if (linkImportBusyRef.current) return;
      if (e.defaultPrevented) return;
      if (shortcutsOpenRef.current || editorInputBlocked()) return;
      const wrap = playfieldHostRef.current?.parentElement ?? null;
      const inCentral =
        !!wrap && e.target instanceof Node && wrap.contains(e.target) && isClientPointInPlayfieldInnerRect(wrap, e.clientX, e.clientY);
      const timelineRow = timelineHostRef.current?.parentElement ?? null;
      const inTimeline = (!!timelineRow && e.target instanceof Node && timelineRow.contains(e.target)) ||
        (e.target instanceof Element && !!e.target.closest('[data-testid="timeline-volume-lane"]'));
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? WHEEL_STEP_THRESHOLD_PX : 1;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && dsButtonRef.current && e.target instanceof Node && dsButtonRef.current.contains(e.target)) {
        e.preventDefault();
        const dsSteps = dsAcc.push(e.deltaY * unit);
        if (dsSteps === 0) return;
        updateDistanceSpacing(stepDistanceSpacing(distanceSpacingRef.current, -dsSteps));
        flashDsBadge();
        return;
      }
      const action = routeWheel(e, inCentral ? 'central' : inTimeline ? 'timeline' : 'other', placement.editMode);
      if (action === 'distance-spacing') {
        e.preventDefault();
        const dsSteps = dsAcc.push(e.deltaY * unit);
        if (dsSteps !== 0) {
          updateDistanceSpacing(stepDistanceSpacing(distanceSpacingRef.current, -dsSteps));
        }
        altDsUsedRef.current = true;
        setAltDsMode('adjusting-ds');
        playfieldInteractionRef.current?.refreshDrag();
        flashDsBadge();
        return;
      }
      if (action === 'divisor') {
        e.preventDefault();
        const divSteps = divisorAcc.push(e.deltaY * unit);
        if (divSteps === 0) return;
        const next = stepDivisor(divisorRef.current, -divSteps);
        if (next === divisorRef.current) return;
        beatmap.setEditorField('beatDivisor', next);
        divisorRef.current = next;
        playfieldInteractionRef.current?.refreshDrag();
        setDivisor(next);
        return;
      }
      if (action === 'zoom') {
        e.preventDefault();
        viewport.zoomBy(Math.pow(1.002, -e.deltaY * unit));
        viewport.saveTimelineZoom(beatmap.data.editor);
        setZoom(visibleMsToZoom(viewport.visibleDuration));
        return;
      }
      if (action !== 'seek') return;
      if (!shouldHandleWheel(e.target)) return;
      applyWheelSeek(e);
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      wheelSeekRef.current = () => {};
      root.removeEventListener('wheel', onWheel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beatmap, clock, viewport, player, derived]);
}
