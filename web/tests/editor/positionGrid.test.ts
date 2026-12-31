import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorClock } from '@/editor/core/editorClock';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { PlayfieldCanvas } from '@/editor/playfield/PlayfieldCanvas';
import * as positionGridModule from '@shared/editor/playfield/positionGrid';
import { DEFAULT_POSITION_GRID, GRID_SPACINGS, drawPositionGrid, loadPositionGrid, savePositionGrid, snapToPositionGrid, type PositionGridPrefs } from '@/editor/playfield/positionGrid';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { PlacementController } from '@/editor/input/tools';

describe('ppy square position grid', () => {
  it.each(GRID_SPACINGS)('spacing %i is centre anchored and idempotent', spacing => {
    const prefs = { enabled: true, spacing };
    const p = snapToPositionGrid({ x: 111.2, y: 277.1 }, prefs);
    expect((p.x - 256) % spacing).toBeCloseTo(0);
    expect((p.y - 192) % spacing).toBeCloseTo(0);
    expect(snapToPositionGrid(p, prefs)).toEqual(p);
    expect(snapToPositionGrid({ x: 256, y: 192 }, prefs)).toEqual({ x: 256, y: 192 });
  });
  it('matches MathF.Round midpoint-to-even on either side of the centre', () => {
    const prefs = { enabled: true, spacing: 16 as const };
    expect(snapToPositionGrid({ x: 264, y: 184 }, prefs)).toEqual({ x: 256, y: 192 });
    expect(snapToPositionGrid({ x: 280, y: 168 }, prefs)).toEqual({ x: 288, y: 160 });
    expect(snapToPositionGrid({ x: -50, y: 999 }, prefs)).toEqual({ x: 0, y: 384 });
  });
  it('disabled keeps free coordinates; defaults and old/bad storage remain usable', () => {
    const p = { x: 112.7, y: 23.1 };
    expect(snapToPositionGrid(p, DEFAULT_POSITION_GRID)).toBe(p);
    for (const raw of ['null', '{}', 'bad', '{"enabled":"true","spacing":0}', '{"enabled":false,"spacing":1e100}']) {
      expect(loadPositionGrid({ getItem: () => raw })).toEqual(DEFAULT_POSITION_GRID);
    }
    expect(loadPositionGrid({ getItem: () => { throw Error(); } })).toEqual(DEFAULT_POSITION_GRID);
    const setItem = vi.fn();
    savePositionGrid({ enabled: true, spacing: 8 }, { setItem });
    expect(loadPositionGrid({ getItem: () => setItem.mock.calls[0][1] })).toEqual({ enabled: true, spacing: 8 });
    expect(() => savePositionGrid(DEFAULT_POSITION_GRID, { setItem: () => { throw Error(); } })).not.toThrow();
  });
  it('always draws identically regardless of snap toggle at constant CSS line width', () => {
    const makeCtx = () => {
      const styles: string[] = [];
      let strokeStyle = '';
      const ctx = {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(() => { styles.push(strokeStyle); }),
        lineWidth: 0,
        get strokeStyle() { return strokeStyle; },
        set strokeStyle(value: string) { strokeStyle = value; },
      };
      return { ctx, styles };
    };
    const disabled = makeCtx();
    drawPositionGrid(disabled.ctx as unknown as CanvasRenderingContext2D, 2, DEFAULT_POSITION_GRID);
    const enabled = makeCtx();
    drawPositionGrid(enabled.ctx as unknown as CanvasRenderingContext2D, 2, { enabled: true, spacing: 16 });
    expect(disabled.ctx.lineWidth).toBe(.5);
    expect(disabled.ctx.moveTo).toHaveBeenCalledWith(256, 0);
    expect(disabled.ctx.moveTo).toHaveBeenCalledWith(0, 192);
    expect(disabled.ctx.restore).toHaveBeenCalledOnce();
    expect(disabled.ctx.moveTo.mock.calls).toEqual(enabled.ctx.moveTo.mock.calls);
    expect(disabled.ctx.lineTo.mock.calls).toEqual(enabled.ctx.lineTo.mock.calls);
    expect(disabled.styles).toEqual(enabled.styles);
    expect(snapToPositionGrid({ x: 112.7, y: 23.1 }, DEFAULT_POSITION_GRID)).toEqual({ x: 112.7, y: 23.1 });
  });
  it('placement ghost and committed circle use the same position; no change in sound mode', () => {
    const beatmap = new EditorBeatmap(createEmptyBeatmapData());
    const history = new EditorHistory(beatmap);
    const placement = new PlacementController({ beatmap, history, getDivisor: () => 4, getPlayheadTime: () => 1000,
      getSliderMultiplier: () => 1.4, getPositionSnap: p => snapToPositionGrid(p, { enabled: true, spacing: 16 }) });
    placement.setEditMode('objects');
    placement.setTool('circle');
    placement.updateCursor(117, 231);
    expect(placement.getGhost()).toMatchObject({ x: 112, y: 224 });
    placement.primaryClick(117, 231);
    expect(beatmap.objects[0]).toMatchObject({ x: 112, y: 224 });
    history.undo();
    expect(beatmap.objects).toHaveLength(0);
    placement.setEditMode('sound');
    placement.primaryClick(117, 231);
    expect(beatmap.objects).toHaveLength(0);
  });
});

describe('PlayfieldCanvas position grid visibility', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function makeCanvasHost() {
    const ctx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
    };
    const host = { clientWidth: 800, clientHeight: 600, appendChild: vi.fn() };
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    vi.stubGlobal('document', { createElement: () => ({ style: {}, parentElement: host, getContext: () => ctx, remove: vi.fn() }) });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    return { host, ctx };
  }

  it('draws grid in both sound and objects modes and only invalidates signature on spacing change', () => {
    const { host } = makeCanvasHost();
    const beatmap = new EditorBeatmap(createEmptyBeatmapData());
    const derived = new EditorDerivedState(beatmap);
    const drawSpy = vi.spyOn(positionGridModule, 'drawPositionGrid');
    let editMode: 'sound' | 'objects' = 'sound';
    let grid: PositionGridPrefs = { enabled: false, spacing: 16 };
    const canvas = new PlayfieldCanvas(host as unknown as HTMLElement, derived, new EditorClock(), {}, {
      getEditMode: () => editMode,
      getPositionGrid: () => grid,
    });
    try {
      const soundSig = canvas['frameSignature']();
      canvas['render']();
      expect(drawSpy).toHaveBeenLastCalledWith(expect.any(Object), expect.any(Number), { enabled: false, spacing: 16 });

      grid = { enabled: true, spacing: 16 };
      expect(canvas['frameSignature']()).toBe(soundSig);

      grid = { enabled: true, spacing: 8 };
      expect(canvas['frameSignature']()).not.toBe(soundSig);

      editMode = 'objects';
      grid = { enabled: false, spacing: 16 };
      canvas['render']();
      expect(drawSpy).toHaveBeenCalledTimes(2);
      expect(drawSpy).toHaveBeenLastCalledWith(expect.any(Object), expect.any(Number), { enabled: false, spacing: 16 });
    } finally {
      canvas.dispose();
      derived.dispose();
    }
  });

  it('omits grid when getPositionGrid is not provided', () => {
    const { host } = makeCanvasHost();
    const beatmap = new EditorBeatmap(createEmptyBeatmapData());
    const derived = new EditorDerivedState(beatmap);
    const drawSpy = vi.spyOn(positionGridModule, 'drawPositionGrid');
    const canvas = new PlayfieldCanvas(host as unknown as HTMLElement, derived, new EditorClock(), {}, {
      getEditMode: () => 'objects',
    });
    try {
      canvas['render']();
      expect(drawSpy).not.toHaveBeenCalled();
    } finally {
      canvas.dispose();
      derived.dispose();
    }
  });
});
