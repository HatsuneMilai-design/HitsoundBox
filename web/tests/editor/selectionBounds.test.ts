import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitObject } from '@/editor/beatmap/types';
import { EditorClock } from '@/editor/core/editorClock';
import { EditorSelection } from '@/editor/core/selection';
import { stackOffset } from '@/editor/core/stacking';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { applyGeometryPreview, type GeometryPreview } from '@/editor/playfield/geometryEditing';
import { PlayfieldCanvas } from '@/editor/playfield/PlayfieldCanvas';
import { visualCircleRadius } from '@/editor/playfield/objectSkin';
import { renderedCircleRadius } from '@/editor/playfield/circleSize';
import { CustomSkinRenderer } from '@/editor/skin/skinRenderer';
import { DEFAULT_SKIN_CONFIG } from '@/editor/skin/types';
import {
  drawSelectionCorners,
  padSelectionBounds,
  selectedSpatialBounds,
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

  it('绘制只有四个独立 ∟，每腿 20 CSSpx／蓝线 2 CSSpx，无连接框或填充', () => {
    const scale = 2;
    const paths: { x: number; y: number }[][] = [];
    const strokes: { width: number; style: string }[] = [];
    const ctx = {
      lineWidth: 0, strokeStyle: '', globalAlpha: 1, lineCap: '', lineJoin: '',
      save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), setLineDash: vi.fn(),
      moveTo: (x: number, y: number) => paths.push([{ x, y }]),
      lineTo: (x: number, y: number) => paths.at(-1)!.push({ x, y }),
      stroke: () => strokes.push({ width: ctx.lineWidth, style: ctx.strokeStyle }),
      fill: vi.fn(), rect: vi.fn(), strokeRect: vi.fn(), closePath: vi.fn(),
    };
    drawSelectionCorners(ctx as unknown as CanvasRenderingContext2D,
      { minX: 100, minY: 100, maxX: 300, maxY: 200 }, scale);
    expect(paths).toHaveLength(4);
    for (const path of paths) {
      expect(path).toHaveLength(3);
      expect(Math.hypot(path[1].x - path[0].x, path[1].y - path[0].y) * scale).toBe(20);
      expect(Math.hypot(path[2].x - path[1].x, path[2].y - path[1].y) * scale).toBe(20);
    }
    expect(strokes).toEqual([{ width: 2.5, style: 'rgba(12,17,27,0.8)' }, { width: 1, style: '#66ccff' }]);
    expect(ctx.fill).not.toHaveBeenCalled();
    expect(ctx.rect).not.toHaveBeenCalled();
    expect(ctx.strokeRect).not.toHaveBeenCalled();
    expect(ctx.closePath).not.toHaveBeenCalled();
  });

  it('窄屏上的极小选区仍保留直角间隙，不因 20px 固定腿长连成边框', () => {
    const paths: { x: number; y: number }[][] = [];
    const ctx = { save() {}, restore() {}, beginPath() {}, setLineDash() {}, stroke() {},
      moveTo: (x: number, y: number) => paths.push([{ x, y }]),
      lineTo: (x: number, y: number) => paths.at(-1)!.push({ x, y }) };
    // 4px rendered object + 24px total padding = 28px side, below two ordinary 20px legs.
    drawSelectionCorners(ctx as unknown as CanvasRenderingContext2D,
      { minX: 100, minY: 100, maxX: 110, maxY: 110 }, 0.4);
    const [topLeft, topRight, bottomLeft] = paths;
    expect(topRight[0].x - topLeft[2].x).toBeGreaterThan(0);
    expect(bottomLeft[0].y - topLeft[0].y).toBeGreaterThan(0);
    expect((topLeft[2].x - topLeft[1].x) * 0.4).toBeCloseTo(28 / 3);
  });
});

describe('画布向浮动工具条共享当前范围', () => {
  afterEach(() => vi.unstubAllGlobals());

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
    const publish = vi.fn();
    let preview: GeometryPreview | null = null;
    let skin: CustomSkinRenderer | null = null;
    const canvas = new PlayfieldCanvas(host as unknown as HTMLElement, derived, new EditorClock(), {}, {
      selection, getRenderMode: () => 'editor', getEditMode: () => 'objects',
      getGeometryPreview: () => preview, onSelectionBoundsChange: publish,
      getSkin: () => skin,
    });
    const tick = () => (frame as unknown as FrameRequestCallback)(0);
    tick();
    expect(publish).toHaveBeenLastCalledWith(null);
    selection.select('a');
    tick();
    const visualRadius = visualCircleRadius(derived.circleRadius);
    const radius = renderedCircleRadius(visualRadius);
    expect(publish).toHaveBeenLastCalledWith({ minX: 100 - radius, minY: 100 - radius,
      maxX: 100 + radius, maxY: 100 + radius });
    tick();
    tick();
    expect(publish).toHaveBeenCalledTimes(2);
    preview = { objects: [circle('a', 180, 160)] };
    tick();
    expect(publish).toHaveBeenLastCalledWith({ minX: 180 - radius, minY: 160 - radius,
      maxX: 180 + radius, maxY: 160 + radius });
    tick();
    expect(publish).toHaveBeenCalledTimes(3);
    preview = null;
    tick();
    expect(publish).toHaveBeenCalledTimes(4);
    skin = new CustomSkinRenderer({}, DEFAULT_SKIN_CONFIG);
    tick();
    expect(publish).toHaveBeenLastCalledWith({ minX: 100 - visualRadius, minY: 100 - visualRadius,
      maxX: 100 + visualRadius, maxY: 100 + visualRadius });
    skin = null;
    tick();
    expect(publish).toHaveBeenLastCalledWith({ minX: 100 - radius, minY: 100 - radius,
      maxX: 100 + radius, maxY: 100 + radius });
    selection.clear();
    tick();
    expect(publish).toHaveBeenLastCalledWith(null);
    canvas.dispose();
    selection.dispose();
    derived.dispose();
  });
});
