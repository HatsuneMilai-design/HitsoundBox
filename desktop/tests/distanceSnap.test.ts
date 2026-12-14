import { describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorClock } from '@/editor/core/editorClock';
import { EditorHistory } from '@/editor/history/history';
import { PlacementController, REPLACE_LENIENCY_MS } from '@/editor/input/tools';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import {
  DEFAULT_DISTANCE_SPACING,
  DISTANCE_SNAP_STORAGE_KEY,
  MAX_DISTANCE_SPACING,
  MIN_DISTANCE_SPACING,
  computeDistanceSnapRing,
  findDistanceSnapAnchor,
  findDistanceSnapReference,
  formatDistanceSpacing,
  loadDistanceSnapEnabled,
  normalizeDistanceSpacing,
  saveDistanceSnapEnabled,
  snapPointToDistanceRing,
  stepDistanceSpacing,
} from '@/editor/playfield/distanceSnap';
import { ObjectSnapProvider, snapToNearbyObject } from '@/editor/playfield/objectPositionSnap';
import { snapToPositionGrid } from '@/editor/playfield/positionGrid';
import { EditorSelection } from '@/editor/core/selection';
import type { GeometryPreview } from '@/editor/playfield/geometryEditing';
import { attachPlayfieldInteraction } from '@/editor/playfield/interaction';
import {
  computeEditorVolumeHudPosition,
  isClientPointInPlayfieldInnerRect,
  playfieldInnerRect,
} from '@/editor/playfield/playfieldRect';

function makeBeatmap() {
  const data = createEmptyBeatmapData();
  data.difficulty.sliderMultiplier = 1.4;
  data.timingPoints.push({
    time: 0,
    beatLength: 500, // 120 BPM
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 100,
    uninherited: true,
    effects: 0,
  });
  return new EditorBeatmap(data);
}

describe('distanceSnap helpers & storage', () => {
  it('normalizes, steps and formats distance spacing safely', () => {
    expect(normalizeDistanceSpacing(Number.NaN)).toBe(DEFAULT_DISTANCE_SPACING);
    expect(normalizeDistanceSpacing(0)).toBe(DEFAULT_DISTANCE_SPACING);
    expect(normalizeDistanceSpacing(-2)).toBe(DEFAULT_DISTANCE_SPACING);
    expect(normalizeDistanceSpacing(0.01)).toBe(MIN_DISTANCE_SPACING);
    expect(normalizeDistanceSpacing(9.5)).toBe(MAX_DISTANCE_SPACING);
    expect(normalizeDistanceSpacing(1.234)).toBe(1.23);

    expect(stepDistanceSpacing(1.0, 2)).toBe(1.2);
    expect(stepDistanceSpacing(1.25, 1)).toBe(1.35);
    expect(stepDistanceSpacing(0.1, -3)).toBe(0.1);
    expect(stepDistanceSpacing(5.9, 5)).toBe(6);

    expect(formatDistanceSpacing(1)).toBe('1.0x');
    expect(formatDistanceSpacing(1.25)).toBe('1.25x');
  });

  it('persists and recovers distance snap toggle state safely', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };

    expect(loadDistanceSnapEnabled(storage)).toBe(false);
    saveDistanceSnapEnabled(true, storage);
    expect(loadDistanceSnapEnabled(storage)).toBe(true);
    store.set(DISTANCE_SNAP_STORAGE_KEY, 'not-json');
    expect(loadDistanceSnapEnabled(storage)).toBe(false);
    expect(() => saveDistanceSnapEnabled(true, { setItem: () => { throw new Error('quota'); } })).not.toThrow();
    expect(loadDistanceSnapEnabled({ getItem: () => { throw new Error('denied'); } })).toBe(false);
  });
});

describe('findDistanceSnapReference & computeDistanceSnapRing', () => {
  it('skips spinners, respects replace leniency and excludeIds, and uses slider end parity', () => {
    const beatmap = makeBeatmap();
    const c1 = createCircle({ id: 'c1', x: 100, y: 100, time: 500 });
    // Even spanCount (2) slider returns to head (150, 200)
    const s2 = createSlider({
      id: 's2',
      x: 150,
      y: 200,
      time: 1000,
      spanCount: 2,
      pixelLength: 100,
      curvePoints: [{ x: 150, y: 200, type: 'L' }, { x: 250, y: 200 }],
    });
    const sp = createSpinner({ id: 'sp', time: 2000, endTime: 2500 });
    beatmap.addObject(c1);
    beatmap.addObject(s2);
    beatmap.addObject(sp);

    const derived = new EditorDerivedState(beatmap);

    // Spinner at 2000 is skipped; reference for 3000 is slider s2 whose endX/endY is (150, 200).
    const ref = findDistanceSnapReference(derived.objects, 3000, { replaceLeniencyMs: REPLACE_LENIENCY_MS });
    expect(ref?.object.id).toBe('s2');
    expect(ref?.endX).toBe(150);
    expect(ref?.endY).toBe(200);

    // Excluding s2 falls back to c1.
    const refExcl = findDistanceSnapReference(derived.objects, 3000, { excludeIds: new Set(['s2']) });
    expect(refExcl?.object.id).toBe('c1');

    // Replace leniency excludes object at 2999 when placing at 3000.
    const cNear = createCircle({ id: 'cNear', x: 300, y: 300, time: 2999 });
    beatmap.addObject(cNear);
    const refNear = findDistanceSnapReference(derived.objects, 3000, { replaceLeniencyMs: REPLACE_LENIENCY_MS });
    expect(refNear?.object.id).toBe('s2');
  });

  it('computes ring radius with green-line SV and returns null when dt <= 0', () => {
    const beatmap = makeBeatmap();
    beatmap.addTimingPoint({
      time: 500,
      beatLength: -50, // 2.0x SV
      meter: 4,
      sampleSet: 'normal',
      sampleIndex: 0,
      volume: 100,
      uninherited: false,
      effects: 0,
    });
    const s1 = createSlider({
      id: 's1',
      x: 100,
      y: 192,
      time: 500,
      spanCount: 1,
      pixelLength: 140,
      curvePoints: [{ x: 100, y: 192, type: 'L' }, { x: 240, y: 192 }],
    });
    beatmap.addObject(s1);
    const derived = new EditorDerivedState(beatmap);

    // At 500ms, beatLength=500, SV=2, SM=1.4 -> velocity = (100 * 1.4) / 250 = 0.56 px/ms.
    // Slider length=140 -> endTime = 500 + 140/0.56 = 750ms, endPos = (240, 192).
    const ring = computeDistanceSnapRing(derived, 1000, 1.5);
    expect(ring).not.toBeNull();
    expect(ring!.cx).toBeCloseTo(240, 5);
    expect(ring!.cy).toBeCloseTo(192, 5);
    expect(ring!.radius).toBeCloseTo((1000 - 750) * 0.56 * 1.5, 4);

    // Target time <= endTime returns null.
    expect(computeDistanceSnapRing(derived, 750, 1)).toBeNull();
    expect(computeDistanceSnapRing(derived, 600, 1)).toBeNull();
  });
});

describe('findDistanceSnapAnchor', () => {
  it('picks the earliest non-spinner object regardless of selectedIds order and preserves array order on ties', () => {
    const spEarly = createSpinner({ id: 'spEarly', time: 100, endTime: 400 });
    const cLate = createCircle({ id: 'cLate', x: 300, y: 200, time: 1500 });
    const cTieA = createCircle({ id: 'cTieA', x: 120, y: 120, time: 1000 });
    const cTieB = createCircle({ id: 'cTieB', x: 200, y: 120, time: 1000 });
    const list = [spEarly, cLate, cTieA, cTieB];

    expect(findDistanceSnapAnchor(list)?.id).toBe('cTieA');
    expect(findDistanceSnapAnchor(list, new Set(['cLate', 'cTieB', 'cTieA']))?.id).toBe('cTieA');
    expect(findDistanceSnapAnchor(list, new Set(['cLate', 'spEarly']))?.id).toBe('cLate');
    expect(findDistanceSnapAnchor([spEarly])).toBeNull();
    expect(findDistanceSnapAnchor([])).toBeNull();
  });
});

describe('snapPointToDistanceRing', () => {
  it('snaps to the exact ring angle when in-bounds and converges along the ring when out-of-bounds', () => {
    const ring = { cx: 256, cy: 192, radius: 100 };
    const inBounds = snapPointToDistanceRing({ x: 356, y: 192 }, ring);
    expect(inBounds).toEqual({ x: 356, y: 192 });

    // Near top edge: cursor straight up goes out-of-bounds (256, -8) -> converges to intersection with y=0 while preserving radius 100.
    const edgeRing = { cx: 256, cy: 50, radius: 100 };
    const clamped = snapPointToDistanceRing({ x: 256, y: -200 }, edgeRing)!;
    expect(clamped).not.toBeNull();
    expect(clamped.y).toBe(0);
    expect(Math.hypot(clamped.x - edgeRing.cx, clamped.y - edgeRing.cy)).toBeCloseTo(100, 5);
    expect(clamped.x).toBeGreaterThanOrEqual(0);
    expect(clamped.x).toBeLessThanOrEqual(512);

    // Entire ring outside playfield (or enclosing playfield) returns null.
    expect(snapPointToDistanceRing({ x: 256, y: 192 }, { cx: 256, cy: 192, radius: 500 })).toBeNull();
  });
});

describe('PlacementController with DS priority & slider-anchor exemption', () => {
  it('applies DS to circle and slider-head, keeps slider-anchor free, and lets nearby object snap win', () => {
    const beatmap = makeBeatmap();
    beatmap.addObject(createCircle({ id: 'c1', x: 100, y: 192, time: 500 }));
    beatmap.addObject(createCircle({ id: 'c2', x: 400, y: 192, time: 1500 }));
    const derived = new EditorDerivedState(beatmap);
    const history = new EditorHistory(beatmap);
    const selection = new EditorSelection(beatmap);
    const objectSnapper = new ObjectSnapProvider(derived, selection);
    const playhead = 1000;
    const dsEnabled = vi.fn(() => true);

    const placement = new PlacementController({
      beatmap,
      history,
      getDivisor: () => 4,
      getPlayheadTime: () => playhead,
      getSliderMultiplier: () => beatmap.data.difficulty.sliderMultiplier,
      getPositionSnap: (position, context) => {
        const nearby = snapToNearbyObject(position, objectSnapper.getTargets(playhead, 'editor'));
        if (nearby) return nearby;
        if (context && (context.stage === 'circle' || context.stage === 'slider-head') && dsEnabled()) {
          const ring = computeDistanceSnapRing(derived, context.time, 1, { replaceLeniencyMs: REPLACE_LENIENCY_MS });
          if (ring) {
            const p = snapPointToDistanceRing(position, ring);
            if (p) return p;
          }
        }
        return snapToPositionGrid(position, { enabled: true, spacing: 32 });
      },
    });
    placement.setEditMode('objects');
    placement.setTool('circle');

    // Ring radius around c1 (100, 192) at t=1000: dt=500, velocity=(100*1.4)/500=0.28 -> radius=140.
    placement.updateCursor(300, 192);
    const ghost = placement.getGhost();
    expect(ghost).toMatchObject({ kind: 'circle', x: 240, y: 192 });

    // Moving cursor within 6.4px of c2 (400, 192) lets nearby object overlap snap win over DS.
    placement.updateCursor(403, 194);
    expect(placement.getGhost()).toMatchObject({ kind: 'circle', x: 400, y: 192 });

    // Slider head snaps to DS ring, while subsequent slider anchor does not use DS.
    placement.setTool('slider');
    placement.primaryClick(300, 192); // head committed at (240, 192)
    placement.updateCursor(340, 230);
    const sliderGhost = placement.getGhost();
    expect(sliderGhost?.kind).toBe('slider');
    if (sliderGhost?.kind === 'slider') {
      expect(sliderGhost.anchors[0]).toMatchObject({ x: 240, y: 192 });
      // Anchor uses position grid (32px from 256,192 -> 352, 224), not DS circle around c1.
      expect(sliderGhost.cursor).toEqual({ x: 352, y: 224 });
    }
  });
});

describe('playfieldInnerRect & editor volume HUD placement', () => {
  it('checks coordinates against exact 512x384 inner border rather than outer gutters', () => {
    const wrapRect = { left: 140, top: 140, width: 1460, height: 700 };
    const inner = playfieldInnerRect(wrapRect);
    const fakeWrap = { getBoundingClientRect: () => wrapRect as DOMRect };

    // Inside 512x384 inner box
    expect(isClientPointInPlayfieldInnerRect(fakeWrap, inner.left + 10, inner.top + 10)).toBe(true);
    expect(isClientPointInPlayfieldInnerRect(fakeWrap, inner.right - 1, inner.bottom - 1)).toBe(true);

    // Outside 512x384 border in all four gutters (even though still inside playfield-wrap)
    expect(isClientPointInPlayfieldInnerRect(fakeWrap, inner.left - 1, inner.top + 50)).toBe(false);
    expect(isClientPointInPlayfieldInnerRect(fakeWrap, inner.right + 1, inner.top + 50)).toBe(false);
    expect(isClientPointInPlayfieldInnerRect(fakeWrap, inner.left + 50, inner.top - 1)).toBe(false);
    expect(isClientPointInPlayfieldInnerRect(fakeWrap, inner.left + 50, inner.bottom + 1)).toBe(false);
  });

  it('centers editor volume HUD in left gutter when wide and clamps clear of tool rail when narrow', () => {
    // Wide gutter: 140..140+ox (> 278px wide)
    const wideWrap = { left: 140, top: 140, width: 1600, height: 700 };
    const wideInner = playfieldInnerRect(wideWrap);
    const widePos = computeEditorVolumeHudPosition(wideWrap, { width: 1740, height: 920 }, 278)!;
    expect(widePos).not.toBeNull();
    const expectedCenter = Math.round(wideWrap.left + wideInner.ox / 2);
    expect(widePos.left).toBe(expectedCenter);
    // Leaves symmetrical comfortable gap on left (tool rail) and right (512x384 left edge)
    expect(widePos.left - 139 - wideWrap.left).toBeGreaterThanOrEqual(16);
    expect(wideInner.left - (widePos.left + 139)).toBeGreaterThanOrEqual(16);
    // Positioned above the 512x384 bottom line
    expect(920 - widePos.bottom).toBeLessThan(wideInner.bottom);

    // Narrow gutter: only 120px wide, so clamp left edge >= wrap.left + 16 without overlapping tool rail
    const narrowWrap = { left: 76, top: 140, width: 880, height: 600 };
    const narrowPos = computeEditorVolumeHudPosition(narrowWrap, { width: 956, height: 820 }, 278)!;
    expect(narrowPos.left - 139).toBe(narrowWrap.left + 16);
  });
});

describe('multi-select distance snap drag interaction', () => {
  function setupMultiDrag(opts: { dsEnabled?: boolean; gridEnabled?: boolean; spacing?: number } = {}) {
    const beatmap = makeBeatmap();
    const c3 = createCircle({ id: 'c3', x: 100, y: 192, time: 500 });
    const c4 = createCircle({ id: 'c4', x: 200, y: 192, time: 1000 });
    const c5 = createCircle({ id: 'c5', x: 250, y: 242, time: 1500 });
    beatmap.addObject(c3);
    beatmap.addObject(c4);
    beatmap.addObject(c5);

    const clock = new EditorClock();
    clock.seek(1000);
    const selection = new EditorSelection(beatmap);
    const history = new EditorHistory(beatmap);
    const derived = new EditorDerivedState(beatmap);
    const placement = new PlacementController({
      beatmap,
      history,
      getDivisor: () => 4,
      getPlayheadTime: () => clock.currentTime,
      getSliderMultiplier: () => 1.4,
    });
    placement.setEditMode('objects');

    let dsEnabled = opts.dsEnabled ?? true;
    const dsSpacing = opts.spacing ?? 1;
    let preview: GeometryPreview | null = null;
    const onDistanceSnapDrag = vi.fn();
    const handlers = new Map<string, Set<(event: unknown) => void>>();
    const windowHandlers = new Map<string, Set<(event: unknown) => void>>();
    const target = (map: typeof handlers) => ({
      addEventListener(type: string, handler: (event: unknown) => void) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type)!.add(handler);
      },
      removeEventListener(type: string, handler: (event: unknown) => void) {
        map.get(type)?.delete(handler);
      },
    });
    const canvas = {
      ...target(handlers),
      ownerDocument: { defaultView: target(windowHandlers) },
      setPointerCapture() {},
      releasePointerCapture() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 512, height: 384 }),
    } as unknown as HTMLCanvasElement;

    const interaction = attachPlayfieldInteraction(canvas, {
      derived,
      selection,
      clock,
      placement,
      history,
      getRenderMode: () => 'editor',
      getPositionGrid: () => ({ enabled: opts.gridEnabled ?? false, spacing: 16 }),
      getDistanceSnap: () => ({ enabled: dsEnabled, spacing: dsSpacing }),
      onDistanceSnapDrag,
      onGeometryPreview: (value) => {
        preview = value;
      },
    });
    const fire = (type: string, x: number, y: number, extra: object = {}) => {
      const event = {
        type,
        pointerId: 1,
        button: 0,
        buttons: 1,
        clientX: x * 0.92 + 20.48,
        clientY: y * 0.92 + 15.36,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        ...extra,
      };
      handlers.get(type)?.forEach((handler) => handler(event));
    };
    return {
      beatmap,
      c3,
      c4,
      c5,
      selection,
      history,
      interaction,
      fire,
      onDistanceSnapDrag,
      get preview() {
        return preview;
      },
      setDsEnabled(next: boolean) {
        dsEnabled = next;
      },
    };
  }

  it('snaps earliest selected object onto ring and translates group rigidly when grabbing earliest or later object', () => {
    const s = setupMultiDrag();
    s.selection.setRange([s.c5.id, s.c4.id]);

    // Grab earliest (#4) at (200, 192) and drag right -> ring around #3 (100, 192) has radius 140 -> #4 snaps to (240, 192).
    s.fire('pointerdown', 200, 192);
    s.fire('pointermove', 300, 192);
    expect(s.preview?.objects.find((o) => o.id === s.c4.id)).toMatchObject({ x: 240, y: 192 });
    expect(s.preview?.objects.find((o) => o.id === s.c5.id)).toMatchObject({ x: 290, y: 242 });
    expect(s.onDistanceSnapDrag).toHaveBeenLastCalledWith({
      time: 1000,
      excludeIds: new Set([s.c4.id, s.c5.id]),
      targetPoint: { x: 240, y: 192 },
    });

    s.fire('pointerup', 300, 192);
    expect(s.c4).toMatchObject({ x: 240, y: 192 });
    expect(s.c5).toMatchObject({ x: 290, y: 242 });

    s.history.undo();
    expect(s.c4).toMatchObject({ x: 200, y: 192 });
    expect(s.c5).toMatchObject({ x: 250, y: 242 });
    expect(s.history.canUndo).toBe(false);

    // Now grab later object (#5) at (250, 242) and drag down by (0, 100):
    // #4 still anchors onto #3's ring (radius 140 along (100, 100) -> 45deg) and #5 keeps (+50, +50) relative offset.
    s.selection.setRange([s.c5.id, s.c4.id]);
    s.fire('pointerdown', 250, 242);
    s.fire('pointermove', 250, 342);
    const p4 = s.preview?.objects.find((o) => o.id === s.c4.id);
    const p5 = s.preview?.objects.find((o) => o.id === s.c5.id);
    expect(p4).toBeDefined();
    expect(p5).toBeDefined();
    expect(Math.hypot(p4!.x - s.c3.x, p4!.y - s.c3.y)).toBeCloseTo(140, 5);
    expect(p5!.x - p4!.x).toBeCloseTo(50, 5);
    expect(p5!.y - p4!.y).toBeCloseTo(50, 5);
    s.fire('pointercancel', 250, 342);
  });

  it('prefers nearby object overlap over DS, falls back to grabbed-object grid on refreshDrag, and converges anchor at bounds', () => {
    const s = setupMultiDrag({ gridEnabled: true });
    const cTarget = createCircle({ id: 'cTarget', x: 310, y: 192, time: 2000 });
    s.beatmap.addObject(cTarget);
    s.selection.setRange([s.c4.id, s.c5.id]);

    // Grab #5 at (250, 242), move by (+110, 0) so #4 nears cTarget (310, 192): overlap snap wins over DS.
    s.fire('pointerdown', 250, 242);
    s.fire('pointermove', 360, 242);
    expect(s.preview?.objects.find((o) => o.id === s.c4.id)).toMatchObject({ x: 310, y: 192 });
    expect(s.preview?.objects.find((o) => o.id === s.c5.id)).toMatchObject({ x: 360, y: 242 });
    expect(s.onDistanceSnapDrag).toHaveBeenLastCalledWith({
      time: 1000,
      excludeIds: new Set([s.c4.id, s.c5.id]),
      targetPoint: null,
    });

    // Move away from cTarget, then disable DS dynamically and refreshDrag() -> falls back to position grid on grabbed #5.
    s.fire('pointermove', 295, 240);
    s.setDsEnabled(false);
    s.interaction.refreshDrag();
    expect(s.onDistanceSnapDrag).toHaveBeenLastCalledWith(null);
    expect(s.preview?.objects.find((o) => o.id === s.c5.id)).toMatchObject({ x: 288, y: 240 });
    expect(s.preview?.objects.find((o) => o.id === s.c4.id)).toMatchObject({ x: 238, y: 190 });
    s.fire('pointercancel', 295, 240);

    // Out-of-bounds ring converges #4 to [0,512]x[0,384] edge while translating #5 rigidly without separate clamping.
    const edge = setupMultiDrag();
    edge.beatmap.removeObject(edge.c3.id);
    edge.beatmap.removeObject(edge.c4.id);
    edge.beatmap.removeObject(edge.c5.id);
    const e3 = createCircle({ id: 'e3', x: 256, y: 50, time: 500 });
    const e4 = createCircle({ id: 'e4', x: 256, y: 150, time: 1000 });
    const e5 = createCircle({ id: 'e5', x: 306, y: 170, time: 1500 });
    edge.beatmap.addObject(e3);
    edge.beatmap.addObject(e4);
    edge.beatmap.addObject(e5);
    edge.selection.setRange([e4.id, e5.id]);
    edge.fire('pointerdown', 256, 150);
    edge.fire('pointermove', 256, -150);
    const ep4 = edge.preview?.objects.find((o) => o.id === e4.id);
    const ep5 = edge.preview?.objects.find((o) => o.id === e5.id);
    expect(ep4).toBeDefined();
    expect(ep5).toBeDefined();
    expect(ep4!.y).toBe(0);
    expect(Math.hypot(ep4!.x - e3.x, ep4!.y - e3.y)).toBeCloseTo(140, 5);
    expect(ep5!.x - ep4!.x).toBeCloseTo(50, 5);
    expect(ep5!.y - ep4!.y).toBeCloseTo(20, 5);
    edge.fire('pointercancel', 256, -150);
  });
});
