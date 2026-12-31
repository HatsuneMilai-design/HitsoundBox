import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitObject } from '@/editor/beatmap/types';
import { EditorClock } from '@/editor/core/editorClock';
import { EditorSelection } from '@/editor/core/selection';
import { stackOffset } from '@/editor/core/stacking';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { applyGeometryPreview, type GeometryPreview } from '@/editor/playfield/geometryEditing';
import * as renderer from '@shared/editor/playfield/objectRenderer';
import * as boundsRenderer from '@shared/editor/playfield/selectionBounds';
import { PlayfieldCanvas } from '@/editor/playfield/PlayfieldCanvas';
import { visualCircleRadius } from '@/editor/playfield/objectSkin';
import { renderedCircleRadius } from '@/editor/playfield/circleSize';
import { CustomSkinRenderer } from '@/editor/skin/skinRenderer';
import { DEFAULT_SKIN_CONFIG } from '@/editor/skin/types';
import {
  drawSelectionCorners,
  padSelectionBounds,
  selectedGeometryBounds,
  selectedSpatialBounds,
  selectionBoxCircleRadius,
  selectionCornersEligible,
} from '@/editor/playfield/selectionBounds';

function fixture(objects: HitObject[]) {
  const data = createEmptyBeatmapData();
  data.hitObjects = objects;
  data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0,
    volume: 100, uninherited: true, effects: 0 }];
  const beatmap = new EditorBeatmap(data);
  const derived = new EditorDerivedState(beatmap);
  return { beatmap, derived };
}

const circle = (id: string, x: number, y: number, time = 1000) => createCircle({ id, x, y, time });
const line = (id = 'slider', pixelLength: number | null = null) => createSlider({
  id, x: 100, y: 100, time: 1000, pixelLength,
  curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 200, y: 100 }],
});

describe('选区真实物件范围', () => {
  it('加入或移除物件适配选区，只包含已选物件的圆半径', () => {
    const { derived } = fixture([circle('a', 80, 90), circle('b', 350, 250), circle('c', 510, 380)]);
    expect(selectedSpatialBounds(derived.objects, new Set(['a']), 10, 1, 'editor'))
      .toEqual({ minX: 70, minY: 80, maxX: 90, maxY: 100 });
    expect(selectedSpatialBounds(derived.objects, new Set(['a', 'b']), 10, 1, 'editor'))
      .toEqual({ minX: 70, minY: 80, maxX: 360, maxY: 260 });
    expect(selectedSpatialBounds(derived.objects, new Set(['b']), 10, 1, 'editor'))
      .toEqual({ minX: 340, minY: 240, maxX: 360, maxY: 260 });
  });

  it('曲线取实际路径最高点，不拿 Bézier 控制点的外框', () => {
    const slider = createSlider({ id: 'curve', x: 100, y: 100, time: 1000,
      curvePoints: [{ x: 100, y: 100, type: 'B' }, { x: 200, y: 300 }, { x: 300, y: 100 }] });
    const { derived } = fixture([slider]);
    const bounds = selectedSpatialBounds(derived.objects, new Set(['curve']), 10, 1, 'editor')!;
    expect(bounds.minX).toBe(90);
    expect(bounds.maxX).toBe(310);
    expect(bounds.maxY).toBeCloseTo(210, 6);
    expect(bounds.maxY).toBeLessThan(300);
  });

  it('滑条路径按实际 pixelLength 截短或延长', () => {
    for (const [pixelLength, expectedMaxX] of [[50, 160], [300, 410]]) {
      const { derived } = fixture([line('slider', pixelLength)]);
      expect(selectedSpatialBounds(derived.objects, new Set(['slider']), 10, 1, 'editor'))
        .toEqual({ minX: 90, minY: 90, maxX: expectedMaxX, maxY: 110 });
    }
  });

  it('即使整组选中物件跨越可见时间窗，也完整保留范围', () => {
    const { derived } = fixture([circle('past', 60, 80, 1000), circle('future', 400, 300, 100000)]);
    expect(derived.visibleAt(1000, 'editor')).toHaveLength(1);
    expect(selectedSpatialBounds(derived.objects, new Set(['past', 'future']), 10, 1, 'editor'))
      .toEqual({ minX: 50, minY: 70, maxX: 410, maxY: 310 });
  });

  it('转盘不扩大范围，只有转盘或无选择时没有空间外框', () => {
    const { derived } = fixture([circle('a', 80, 90), createSpinner({ id: 'spinner', time: 2000, endTime: 4000 })]);
    expect(selectedSpatialBounds(derived.objects, new Set(['a', 'spinner']), 10, 1, 'editor'))
      .toEqual({ minX: 70, minY: 80, maxX: 90, maxY: 100 });
    expect(selectedSpatialBounds(derived.objects, new Set(['spinner']), 10, 1, 'editor')).toBeNull();
    expect(selectedSpatialBounds(derived.objects, new Set(), 10, 1, 'editor')).toBeNull();
  });

  it('游玩模式跟随堆叠偏移，编辑模式不带偏移', () => {
    const { derived } = fixture([circle('a', 100, 100)]);
    derived.objects[0].stackHeight = 2;
    const offset = stackOffset(2, 0.8);
    expect(selectedSpatialBounds(derived.objects, new Set(['a']), 10, 0.8, 'gameplay'))
      .toEqual({ minX: 90 + offset, minY: 90 + offset, maxX: 110 + offset, maxY: 110 + offset });
    expect(selectedSpatialBounds(derived.objects, new Set(['a']), 10, 0.8, 'editor'))
      .toEqual({ minX: 90, minY: 90, maxX: 110, maxY: 110 });
  });

  it('未提交的平移／形状预览即时影响范围，不改实时模型', () => {
    const slider = line();
    const { derived } = fixture([slider]);
    const preview = applyGeometryPreview(derived, { objects: [{ ...slider, x: 150, y: 170,
      curvePoints: [{ x: 150, y: 170, type: 'B' }, { x: 250, y: 370 }, { x: 350, y: 170 }] }] });
    expect(selectedSpatialBounds(preview, new Set(['slider']), 10, 1, 'editor'))
      .toEqual({ minX: 140, minY: 160, maxX: 360, maxY: 280 });
    expect(selectedSpatialBounds(derived.objects, new Set(['slider']), 10, 1, 'editor'))
      .toEqual({ minX: 90, minY: 90, maxX: 210, maxY: 110 });
  });
});

describe('四角显示与恒定尺寸', () => {
  const { derived } = fixture([circle('a', 60, 80), circle('b', 200, 240), line(),
    createSpinner({ id: 'spinner', time: 5000, endTime: 7000 })]);

  it('物件编辑的多选或整条滑条显示，单圈／转盘／音效专注不显示', () => {
    expect(selectionCornersEligible(derived.objects, new Set(['a', 'b']), 'objects', null)).toBe(true);
    expect(selectionCornersEligible(derived.objects, new Set(['slider']), 'objects', null)).toBe(true);
    expect(selectionCornersEligible(derived.objects, new Set(['a']), 'objects', null)).toBe(false);
    expect(selectionCornersEligible(derived.objects, new Set(['spinner']), 'objects', null)).toBe(false);
    expect(selectionCornersEligible(derived.objects, new Set(['a', 'spinner']), 'objects', null)).toBe(false);
    expect(selectionCornersEligible(derived.objects, new Set(['a', 'b']), 'sound', null)).toBe(false);
  });

  it('单滑条的节点或身子部位选择不显示整组选区角标', () => {
    expect(selectionCornersEligible(derived.objects, new Set(['slider']), 'objects', { kind: 'nodes', nodeIndices: [0] })).toBe(false);
    expect(selectionCornersEligible(derived.objects, new Set(['slider']), 'objects', { kind: 'body' })).toBe(false);
    // 切成多选后陈旧的单物件聚焦值不会隐藏真正的多选范围。
    expect(selectionCornersEligible(derived.objects, new Set(['a', 'slider']), 'objects', { kind: 'nodes', nodeIndices: [0] })).toBe(true);
  });

  it.each([0.5, 1, 2.25])('缩放 %s 时外框留白仍是 12 CSSpx', (scale) => {
    const raw = { minX: 30, minY: 60, maxX: 200, maxY: 350 };
    const padded = padSelectionBounds(raw, scale);
    expect((raw.minX - padded.minX) * scale).toBeCloseTo(12);
    expect((raw.minY - padded.minY) * scale).toBeCloseTo(12);
    expect((padded.maxX - raw.maxX) * scale).toBeCloseTo(12);
    expect((padded.maxY - raw.maxY) * scale).toBeCloseTo(12);
  });

  it('几何范围使用截短路径，不含半径、堆叠、未选物件或转盘', () => {
    const model = fixture([line('short', 50), circle('other', 400, 350),
      createSpinner({ id: 'spin', time: 2000, endTime: 3000 })]);
    model.derived.objects[0].stackHeight = 3;
    expect(selectedGeometryBounds(model.derived.objects, new Set(['short', 'spin'])))
      .toEqual({ minX: 100, minY: 100, maxX: 150, maxY: 100 });
    expect(selectedGeometryBounds(model.derived.objects, new Set(['spin']))).toBeNull();
  });

  it('selectionBoxCircleRadius 覆盖默认与自定义皮肤的蓝虚线环外沿', () => {
    const visualRadius = 30;
    const expectedRingOuter = visualRadius * renderer.SELECTION_RING.radiusFactor + renderer.SELECTION_RING.lineWidth / 2;
    const defaultRendered = renderedCircleRadius(visualRadius, false);
    const customRendered = renderedCircleRadius(visualRadius, true);
    expect(selectionBoxCircleRadius(visualRadius, defaultRendered)).toBe(Math.max(defaultRendered, expectedRingOuter));
    expect(selectionBoxCircleRadius(visualRadius, customRendered)).toBe(expectedRingOuter);
    expect(selectionBoxCircleRadius(visualRadius, defaultRendered)).toBeGreaterThanOrEqual(expectedRingOuter);
  });

  function drawing() {
    const paths: number[][][] = [];
    const strokes: [string, number][] = [];
    const roundRects: [number, number, number, number, number][] = [];
    const ctx = {
      strokeStyle: '', fillStyle: '', lineWidth: 0,
      save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), setLineDash: vi.fn(),
      moveTo: (x: number, y: number) => paths.push([[x, y]]),
      lineTo: (x: number, y: number) => paths.at(-1)!.push([x, y]),
      stroke: () => strokes.push([ctx.strokeStyle, ctx.lineWidth]),
      fillRect: vi.fn(), strokeRect: vi.fn(), translate: vi.fn(), rotate: vi.fn(),
      roundRect: vi.fn((x: number, y: number, w: number, h: number, r: number) => { roundRects.push([x, y, w, h, r]); }),
      arc: vi.fn(), fill: vi.fn(), fillText: vi.fn(),
    };
    return { ctx, context: ctx as unknown as CanvasRenderingContext2D, paths, strokes, roundRects };
  }

  const bounds = { minX: 100, minY: 100, maxX: 300, maxY: 200 };

  it('中性白细实线框、无 L 角标、圆角方角点与胶囊边中点手柄', () => {
    const { ctx, context, paths, strokes, roundRects } = drawing();
    drawSelectionCorners(context, bounds, 2);
    expect(ctx.setLineDash.mock.calls).toEqual([[[]]]);
    expect(paths).toEqual([[[94, 94], [306, 94], [306, 206], [94, 206], [94, 94]]]);
    expect(strokes).toContainEqual(['rgba(8, 10, 18, 0.48)', 1.5]);
    expect(strokes).toContainEqual(['rgba(255, 255, 255, 0.88)', 0.625]);
    expect(roundRects.map(([, , w, h, r]) => [w, h, r])).toEqual([
      ...Array(4).fill([3.75, 3.75, 1]),
      [7, 2, 1],
      [7, 2, 1],
      [2, 7, 1],
      [2, 7, 1],
    ]);
  });

  it.each([[3, 3, 4], [3, 4, 6], [4, 4, 8]])('极小框 %s × %s 在边长不足 28 CSSpx 时隐藏中点并避开角点热区', (w, h, count) => {
    const { ctx, context, roundRects } = drawing();
    drawSelectionCorners(context, { ...bounds, maxX: 100 + w, maxY: 100 + h }, 1);
    expect(ctx.roundRect).toHaveBeenCalledTimes(count);
    const minX = 100 - 12;
    const maxX = 100 + w + 12;
    const minY = 100 - 12;
    const maxY = 100 + h + 12;
    for (const [rx, ry, rw, rh] of roundRects.slice(4)) {
      if (rw > rh) {
        expect(rx).toBeGreaterThanOrEqual(minX + 11 - 1e-6);
        expect(rx + rw).toBeLessThanOrEqual(maxX - 11 + 1e-6);
      } else {
        expect(ry).toBeGreaterThanOrEqual(minY + 11 - 1e-6);
        expect(ry + rh).toBeLessThanOrEqual(maxY - 11 + 1e-6);
      }
    }
  });

  it('悬停边与角点时纯白高亮并放大手柄', () => {
    const { strokes, roundRects, context } = drawing();
    drawSelectionCorners(context, bounds, 1, { hoveredHandle: 'n', activeHandle: null });
    expect(strokes).toContainEqual(['rgba(255, 255, 255, 0.28)', 5]);
    expect(strokes).toContainEqual(['#ffffff', 2]);
    expect(roundRects[4].slice(2, 5)).toEqual([16, 5, 2.5]);

    const corner = drawing();
    drawSelectionCorners(corner.context, bounds, 1, { hoveredHandle: 'nw', activeHandle: null });
    expect(corner.strokes).toContainEqual(['rgba(255, 255, 255, 0.28)', 5.5]);
    expect(corner.roundRects[0].slice(2, 5)).toEqual([9.5, 9.5, 2]);
  });

  it('旋转原框、激活内衬与轴心准星，不绘制读数胶囊', () => {
    const { ctx, context, paths } = drawing();
    drawSelectionCorners(context, bounds, 1, { activeHandle: 'rotate', hoveredHandle: null,
      pivot: { x: 150, y: 150 }, activeRect: { ...bounds, maxX: 200 }, rotationDeg: 90 });
    expect(ctx.translate.mock.calls).toEqual([[150, 150], [-150, -150]]);
    expect(ctx.rotate).toHaveBeenCalledWith(Math.PI / 2);
    expect(ctx.fillRect).toHaveBeenCalledWith(100, 100, 100, 100);
    expect(paths[0][1]).toEqual([200, 100]);
    expect(paths.slice(-2)).toEqual([[[144.5, 150], [155.5, 150]], [[150, 144.5], [150, 155.5]]]);
    expect(ctx.arc).toHaveBeenCalledWith(150, 150, 2.25, 0, Math.PI * 2);
    expect(ctx.restore).toHaveBeenCalledOnce();
    expect(ctx.fillText).not.toHaveBeenCalled();
  });
});

describe('画布向浮动工具条共享当前范围', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('选择工具绘制当前悬停覆盖层，放置工具隐藏变换框', () => {
    const { beatmap, derived } = fixture([circle('a', 100, 100), circle('b', 200, 200)]);
    const selection = new EditorSelection(beatmap);
    selection.setRange(['a', 'b']);
    const ctx = { setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn() };
    const host = { clientWidth: 800, clientHeight: 600, appendChild: vi.fn() };
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    vi.stubGlobal('document', { createElement: () => ({ style: {}, parentElement: host, getContext: () => ctx, remove: vi.fn() }) });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.spyOn(renderer, 'drawDerivedObject').mockImplementation(() => {});
    vi.spyOn(renderer, 'drawPlayfieldDecorations').mockImplementation(() => {});
    const draw = vi.spyOn(boundsRenderer, 'drawSelectionCorners').mockImplementation(() => {});
    const overlay = { hoveredHandle: 'n' as const, activeHandle: null };
    let placing = false;
    const canvas = new PlayfieldCanvas(host as unknown as HTMLElement, derived, new EditorClock(), {}, {
      selection, getEditMode: () => 'objects', getTransformBoxOverlay: () => overlay,
      ghostProvider: () => placing ? { kind: 'circle', x: 50, y: 50, time: 100, valid: true, newCombo: false } : null,
    });
    try {
      canvas['frameSignature']();
      canvas['render']();
      expect(draw).toHaveBeenCalledWith(ctx, expect.any(Object), expect.any(Number), overlay);
      placing = true;
      canvas['frameSignature']();
      canvas['render']();
      expect(draw).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
      canvas.dispose();
      selection.dispose();
      derived.dispose();
    }
  });

  it('暂停时选区及 preview 下一帧同步；相同范围不反复发布', () => {
    let frame: FrameRequestCallback | null = null;
    const host = { clientWidth: 800, clientHeight: 600, appendChild: vi.fn() };
    const canvasElement = { style: {}, parentElement: host, width: 0, height: 0,
      getContext: () => null, remove: vi.fn() };
    vi.stubGlobal('window', { devicePixelRatio: 2 });
    vi.stubGlobal('document', { createElement: () => canvasElement });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const { beatmap, derived } = fixture([circle('a', 100, 100)]);
    const selection = new EditorSelection(beatmap);
    let preview: GeometryPreview | null = null;
    let hovered = false;
    let skin: CustomSkinRenderer | null = null;
    const canvas = new PlayfieldCanvas(host as unknown as HTMLElement, derived, new EditorClock(), {}, {
      selection, getRenderMode: () => 'editor', getEditMode: () => 'objects',
      getGeometryPreview: () => preview,
      getSkin: () => skin,
      getTransformBoxOverlay: () => hovered ? { hoveredHandle: 'n', activeHandle: null } : null,
    });
    const tick = () => (frame as unknown as FrameRequestCallback)(0);
    tick();
    expect(canvas['selectionBounds']).toBeNull();
    const signature = canvas['frameSignature']();
    hovered = true;
    expect(canvas['frameSignature']()).not.toBe(signature);
    selection.select('a');
    tick();
    const visualRadius = visualCircleRadius(derived.circleRadius);
    const radius = selectionBoxCircleRadius(visualRadius, renderedCircleRadius(visualRadius, false));
    expect(canvas['selectionBounds']).toEqual({ minX: 100 - radius, minY: 100 - radius,
      maxX: 100 + radius, maxY: 100 + radius });
    preview = { objects: [circle('a', 180, 160)] };
    tick();
    expect(canvas['selectionBounds']).toEqual({ minX: 180 - radius, minY: 160 - radius,
      maxX: 180 + radius, maxY: 160 + radius });
    preview = null;
    tick();
    expect(canvas['selectionBounds']).toEqual({ minX: 100 - radius, minY: 100 - radius,
      maxX: 100 + radius, maxY: 100 + radius });
    skin = new CustomSkinRenderer({}, DEFAULT_SKIN_CONFIG);
    tick();
    const customRadius = selectionBoxCircleRadius(visualRadius, renderedCircleRadius(visualRadius, true));
    expect(canvas['selectionBounds']).toEqual({ minX: 100 - customRadius, minY: 100 - customRadius,
      maxX: 100 + customRadius, maxY: 100 + customRadius });
    skin = null;
    tick();
    expect(canvas['selectionBounds']).toEqual({ minX: 100 - radius, minY: 100 - radius,
      maxX: 100 + radius, maxY: 100 + radius });
    selection.clear();
    tick();
    expect(canvas['selectionBounds']).toBeNull();
    canvas.dispose();
    selection.dispose();
    derived.dispose();
  });
});
