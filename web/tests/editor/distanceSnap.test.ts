import { describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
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

    const ref = findDistanceSnapReference(derived.objects, 3000, { replaceLeniencyMs: REPLACE_LENIENCY_MS });
    expect(ref?.object.id).toBe('s2');
    expect(ref?.endX).toBe(150);
    expect(ref?.endY).toBe(200);

    const refExcl = findDistanceSnapReference(derived.objects, 3000, { excludeIds: new Set(['s2']) });
    expect(refExcl?.object.id).toBe('c1');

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

    const ring = computeDistanceSnapRing(derived, 1000, 1.5);
    expect(ring).not.toBeNull();
    expect(ring!.cx).toBeCloseTo(240, 5);
    expect(ring!.cy).toBeCloseTo(192, 5);
    expect(ring!.radius).toBeCloseTo((1000 - 750) * 0.56 * 1.5, 4);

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

    const edgeRing = { cx: 256, cy: 50, radius: 100 };
    const clamped = snapPointToDistanceRing({ x: 256, y: -200 }, edgeRing)!;
    expect(clamped).not.toBeNull();
    expect(clamped.y).toBe(0);
    expect(Math.hypot(clamped.x - edgeRing.cx, clamped.y - edgeRing.cy)).toBeCloseTo(100, 5);
    expect(clamped.x).toBeGreaterThanOrEqual(0);
    expect(clamped.x).toBeLessThanOrEqual(512);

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

    placement.updateCursor(300, 192);
    const ghost = placement.getGhost();
    expect(ghost).toMatchObject({ kind: 'circle', x: 240, y: 192 });

    placement.updateCursor(403, 194);
    expect(placement.getGhost()).toMatchObject({ kind: 'circle', x: 400, y: 192 });

    placement.setTool('slider');
    placement.primaryClick(300, 192);
    placement.updateCursor(340, 230);
    const sliderGhost = placement.getGhost();
    expect(sliderGhost?.kind).toBe('slider');
    if (sliderGhost?.kind === 'slider') {
      expect(sliderGhost.anchors[0]).toMatchObject({ x: 240, y: 192 });
      expect(sliderGhost.cursor).toEqual({ x: 352, y: 224 });
    }
  });
});

describe('playfieldInnerRect & editor volume HUD placement', () => {
  it('checks coordinates against exact 512x384 inner border rather than outer gutters', () => {
    const wrapRect = { left: 140, top: 140, width: 1460, height: 700 };
    const inner = playfieldInnerRect(wrapRect);
    const fakeWrap = { getBoundingClientRect: () => wrapRect as DOMRect };

    expect(isClientPointInPlayfieldInnerRect(fakeWrap, inner.left + 10, inner.top + 10)).toBe(true);
    expect(isClientPointInPlayfieldInnerRect(fakeWrap, inner.right - 1, inner.bottom - 1)).toBe(true);
    expect(isClientPointInPlayfieldInnerRect(fakeWrap, inner.left - 1, inner.top + 50)).toBe(false);
    expect(isClientPointInPlayfieldInnerRect(fakeWrap, inner.right + 1, inner.top + 50)).toBe(false);
    expect(isClientPointInPlayfieldInnerRect(fakeWrap, inner.left + 50, inner.top - 1)).toBe(false);
    expect(isClientPointInPlayfieldInnerRect(fakeWrap, inner.left + 50, inner.bottom + 1)).toBe(false);
  });

  it('centers editor volume HUD in left gutter when wide and clamps clear of tool rail when narrow', () => {
    const wideWrap = { left: 140, top: 140, width: 1600, height: 700 };
    const wideInner = playfieldInnerRect(wideWrap);
    const widePos = computeEditorVolumeHudPosition(wideWrap, { width: 1740, height: 920 }, 278)!;
    expect(widePos).not.toBeNull();
    expect(widePos.left).toBe(Math.round(wideWrap.left + wideInner.ox / 2));
    expect(widePos.left - 139 - wideWrap.left).toBeGreaterThanOrEqual(16);
    expect(wideInner.left - (widePos.left + 139)).toBeGreaterThanOrEqual(16);
    expect(920 - widePos.bottom).toBeLessThan(wideInner.bottom);

    const narrowWrap = { left: 76, top: 140, width: 880, height: 600 };
    const narrowPos = computeEditorVolumeHudPosition(narrowWrap, { width: 956, height: 820 }, 278)!;
    expect(narrowPos.left - 139).toBe(narrowWrap.left + 16);
  });
});
