import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomSkinRenderer } from '@/editor/skin/skinRenderer';
import { DEFAULT_SKIN_CONFIG, type SkinConfig } from '@/editor/skin/types';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { FOCUS_RED_RIM } from '@/editor/playfield/objectRenderer';
import { EditorSelection } from '@/editor/core/selection';
import { EditorClock } from '@/editor/core/editorClock';
import { TimelineCanvas } from '@/editor/timeline/TimelineCanvas';
import { TimelineViewport } from '@/editor/timeline/viewport';
import { drawTimelineObjectRow } from '@/editor/timeline/objectRowRender';
import { SliderBodyCache } from '@/editor/playfield/sliderBody';

let bodyGet: ReturnType<typeof vi.spyOn<SliderBodyCache, 'get'>>;
beforeEach(() => {
  bodyGet = vi.spyOn(SliderBodyCache.prototype, 'get').mockReturnValue({ canvas: { key: 'body' } as unknown as HTMLCanvasElement, minX: -16, minY: -16, width: 100, height: 32 });
});

const config = (values: Partial<SkinConfig> = {}): SkinConfig => ({ ...DEFAULT_SKIN_CONFIG, comboColours: [], ...values });
const image = (key: string) => ({ key, naturalWidth: 128, naturalHeight: 128, width: 128, height: 128 }) as unknown as HTMLImageElement;

function context() {
  const calls: { kind: string; args: unknown[]; paint?: string | CanvasGradient }[] = [];
  const value = { fillStyle: '' as string | CanvasGradient, strokeStyle: '' as string | CanvasGradient, globalAlpha: 1, lineWidth: 1,
    drawImage: (...args: unknown[]) => calls.push({ kind: 'image', args }),
    fill: () => calls.push({ kind: 'fill', args: [], paint: value.fillStyle }),
    stroke: () => calls.push({ kind: 'stroke', args: [value.lineWidth], paint: value.strokeStyle }),
    fillText: (...args: unknown[]) => calls.push({ kind: 'text', args }),
    fillRect: (...args: unknown[]) => calls.push({ kind: 'band', args, paint: value.fillStyle }),
    strokeRect: (...args: unknown[]) => calls.push({ kind: 'border', args, paint: value.strokeStyle }),
    setLineDash: (...args: unknown[]) => calls.push({ kind: 'dash', args }),
    roundRect: (...args: unknown[]) => calls.push({ kind: 'capsule', args }),
    createLinearGradient: (...args: unknown[]) => {
      calls.push({ kind: 'gradient', args });
      return { addColorStop: (...stop: unknown[]) => calls.push({ kind: 'stop', args: stop }) } as unknown as CanvasGradient;
    },
    createRadialGradient: (...args: unknown[]) => {
      calls.push({ kind: 'gradient', args });
      return { addColorStop: (...stop: unknown[]) => calls.push({ kind: 'stop', args: stop }) } as unknown as CanvasGradient;
    },
    save() {}, restore() {}, beginPath() {}, arc() {}, moveTo() {}, lineTo() {}, closePath() {},
  };
  return { calls, ctx: value as unknown as CanvasRenderingContext2D };
}

function fixture() {
  const data = createEmptyBeatmapData();
  data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }];
  data.colours.combo = [[1, 2, 3, 255]];
  data.hitObjects = [createCircle({ id: 'circle', x: 100, y: 100, time: 1000 }),
    createSlider({ id: 'slider', x: 80, y: 180, time: 2000, spanCount: 2, pixelLength: 280, curvePoints: [{ x: 80, y: 180, type: 'L' }, { x: 360, y: 180 }] })];
  const beatmap = new EditorBeatmap(data);
  const derived = new EditorDerivedState(beatmap);
  return { beatmap, derived };
}

function row(skin: CustomSkinRenderer | null, selected = false) {
  const { derived } = fixture();
  const result = context();
  drawTimelineObjectRow({ ctx: result.ctx, skin, toX: time => time / 10, laneCy: 30, radius: 16,
    comboColourOf: () => [255, 255, 255], comboNumberOf: () => 7, isSelected: () => selected,
    focusedPart: selected ? { objectId: 'slider', kind: 'nodes', nodeIndices: [1] } : null }, derived.objects);
  derived.dispose();
  return result;
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('自定义皮肤同步详细时间轴物件轨', () => {
  it('圆圈、数字、overlay、滑条头及折返/尾圈使用皮肤（时间轴折返与尾固定走 hitcircle，忽略 sliderendcircle），尺寸按轨道radius', () => {
    const keys = ['hitcircle', 'hitcircleoverlay', 'sliderstartcircle', 'sliderendcircle', 'reversearrow', 'default-7'];
    const skin = new CustomSkinRenderer(Object.fromEntries(keys.map(key => [key, image(key)])), config());
    const result = row(skin);
    const draws = result.calls.filter(call => call.kind === 'image' && (call.args[0] as unknown as { key: string }).key !== 'body');
    expect(draws.map(call => (call.args[0] as unknown as { key: string }).key)).toEqual([
      'hitcircle', 'default-7', 'hitcircleoverlay', 'sliderstartcircle', 'default-7', 'hitcircle', 'hitcircleoverlay', 'reversearrow', 'hitcircle', 'hitcircleoverlay',
    ]);
    expect(draws[0].args.slice(1)).toEqual([84, 14, 32, 32]);
    expect(result.calls.filter(call => call.kind === 'fill' && call.paint !== '#000000')).toHaveLength(0);
    expect(result.calls.filter(call => call.kind === 'border')).toEqual([]);
    expect(result.calls.filter(call => call.kind === 'band')).toHaveLength(0);
    expect(result.calls.some(call => call.kind === 'capsule')).toBe(false);
    expect(bodyGet.mock.calls[0][6]).toBe('legacy');
    // 1x1 透明 sliderendcircle（常见无滑条尾皮肤）在时间轴上仍画 hitcircle + hitcircleoverlay，确保尾圈可见。
    const transparentEnd = new CustomSkinRenderer(
      {
        hitcircle: image('hitcircle'),
        hitcircleoverlay: image('hitcircleoverlay'),
        sliderendcircle: { key: 'sliderendcircle', naturalWidth: 1, naturalHeight: 1, width: 1, height: 1 } as unknown as HTMLImageElement,
        reversearrow: image('reversearrow'),
        'default-7': image('default-7'),
      },
      config(),
    );
    const transparentDraws = row(transparentEnd).calls.filter(call => call.kind === 'image' && (call.args[0] as unknown as { key: string }).key !== 'body');
    expect(transparentDraws.map(call => (call.args[0] as unknown as { key: string }).key)).toEqual([
      'hitcircle', 'default-7', 'hitcircleoverlay',
      'hitcircle', 'default-7', 'hitcircleoverlay',
      'hitcircle', 'hitcircleoverlay', 'reversearrow',
      'hitcircle', 'hitcircleoverlay',
    ]);
  });

  it('自定义皮肤转盘在时间轴复用滑条身子材质与颜色，不画矩形轨道，选中时身子变蓝且仅尾圈带蓝虚线环', () => {
    const data = createEmptyBeatmapData();
    data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }];
    data.hitObjects = [createSpinner({ id: 'spin', time: 1000, endTime: 2500 })];
    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap);

    const skin = new CustomSkinRenderer(
      { hitcircle: image('hitcircle'), hitcircleoverlay: image('hitcircleoverlay') },
      config({ sliderBorder: [255, 0, 0], sliderTrackOverride: [0, 255, 0] }),
    );

    const plain = context();
    drawTimelineObjectRow({
      ctx: plain.ctx, skin, toX: time => time / 10, laneCy: 30, radius: 16,
      comboColourOf: () => [255, 255, 255], comboNumberOf: () => undefined, isSelected: () => false,
    }, derived.objects);
    expect(plain.calls.filter(call => call.kind === 'band')).toHaveLength(0);
    expect(plain.calls.filter(call => call.kind === 'border')).toHaveLength(0);
    expect(bodyGet.mock.calls[0].slice(2, 7)).toEqual([16 / 1.02 * .92, [255, 255, 255], 'rgb(255,0,0)', 'rgb(0,255,0)', 'legacy']);
    const plainImages = plain.calls.filter(call => call.kind === 'image' && (call.args[0] as unknown as { key: string }).key !== 'body');
    expect(plainImages.map(call => (call.args[0] as unknown as { key: string }).key)).toEqual([
      'hitcircle', 'hitcircleoverlay', 'hitcircle', 'hitcircleoverlay',
    ]);

    bodyGet.mockClear();
    const sel = context();
    drawTimelineObjectRow({
      ctx: sel.ctx, skin, toX: time => time / 10, laneCy: 30, radius: 16,
      comboColourOf: () => [255, 255, 255], comboNumberOf: () => undefined, isSelected: () => true,
    }, derived.objects);
    expect(sel.calls.filter(call => call.kind === 'band')).toHaveLength(0);
    expect(sel.calls.filter(call => call.kind === 'border')).toHaveLength(0);
    expect(bodyGet.mock.calls[0][4]).toBe('#4da3ff');
    expect(sel.calls.filter(call => call.kind === 'dash' && JSON.stringify(call.args[0]) === '[6,4]')).toHaveLength(1);
    expect(sel.calls.filter(call => call.kind === 'stroke' && call.paint === '#4da3ff')).toHaveLength(1);

    // 默认皮肤转盘保持窄矩形轨道。
    const base = context();
    drawTimelineObjectRow({
      ctx: base.ctx, skin: null, toX: time => time / 10, laneCy: 30, radius: 16,
      comboColourOf: () => [255, 255, 255], comboNumberOf: () => undefined, isSelected: () => false,
    }, derived.objects);
    expect(base.calls.filter(call => call.kind === 'band')).toHaveLength(1);
    expect(base.calls.filter(call => call.kind === 'border')).toHaveLength(1);
    derived.dispose();
  });

  it('overlayAboveNumber开关同步主画布层次，缺图片仍有默认回退', () => {
    const skin = new CustomSkinRenderer({ hitcircleoverlay: image('overlay'), 'default-7': image('digit') }, config({ overlayAboveNumber: false }));
    const result = row(skin).calls;
    expect(result.slice(0, 3).map(call => call.kind)).toEqual(['fill', 'image', 'image']);
    expect((result[1].args[0] as unknown as { key: string }).key).toBe('overlay');
    expect((result[2].args[0] as unknown as { key: string }).key).toBe('digit');
    const original = row(null).calls;
    expect(original.slice(0, 3).map(call => call.kind)).toEqual(['fill', 'stroke', 'text']);
  });

  it('皮肤不覆盖选中蓝虚线、部位红环和时长胶囊的蓝描边', () => {
    const skin = new CustomSkinRenderer({ hitcircle: image('base'), hitcircleoverlay: image('overlay'), reversearrow: image('arrow') }, config());
    const result = row(skin, true).calls;
    expect(result.filter(call => call.kind === 'stroke' && call.paint === '#4da3ff' && call.args[0] !== 4)).toHaveLength(3);
    expect(result.filter(call => call.kind === 'stroke' && call.paint === FOCUS_RED_RIM)).toHaveLength(1);
    expect(bodyGet.mock.calls[0][4]).toBe('#4da3ff');
    expect(result.filter(call => call.kind === 'border')).toEqual([]);
    expect(result.filter(call => call.kind === 'band')).toHaveLength(0);
    expect(result.filter(call => call.kind === 'dash' && JSON.stringify(call.args[0]) === '[6,4]')).toHaveLength(3);
  });

  it('直线身子使用与游玩区相同的滑条边色和轨道覆盖色', () => {
    row(new CustomSkinRenderer({}, config({ sliderBorder: [255, 0, 0], sliderTrackOverride: [0, 255, 0] })));
    expect(bodyGet.mock.calls[0].slice(2, 7)).toEqual([16 / 1.02 * .92, [255, 255, 255], 'rgb(255,0,0)', 'rgb(0,255,0)', 'legacy']);
    row(new CustomSkinRenderer({}, config({ sliderBorder: [255, 0, 0] })), true);
    expect(bodyGet.mock.calls[1][4]).toBe('#4da3ff');
  });

  it('TimelineCanvas使用皮肤palette，始终不采用谱面[Colours]，暂停切换即重画', () => {
    let frame: FrameRequestCallback | null = null;
    const host = { clientWidth: 800, clientHeight: 200, appendChild() {} };
    const readContext = vi.fn(() => null);
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    vi.stubGlobal('document', { createElement: () => ({ style: {}, dataset: {}, parentElement: host,
      clientHeight: 200, width: 800, height: 200, getContext: readContext, remove() {},
      appendChild() {}, setAttribute() {}, addEventListener() {}, removeEventListener() {} }) });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const { beatmap, derived } = fixture();
    const selection = new EditorSelection(beatmap);
    const viewport = new TimelineViewport();
    let skin: CustomSkinRenderer | null = null;
    const canvas = new TimelineCanvas(host as unknown as HTMLElement, { derived, selection, viewport, clock: new EditorClock(), getSkin: () => skin });
    const tick = () => (frame as unknown as FrameRequestCallback)(0);
    tick(); expect(readContext).toHaveBeenCalledTimes(1);
    tick(); expect(readContext).toHaveBeenCalledTimes(1);
    skin = new CustomSkinRenderer({ hitcircle: image('circle') }, config({ comboColours: [[15, 25, 35]] }));
    tick(); expect(readContext).toHaveBeenCalledTimes(2);
    const draw = vi.spyOn(skin, 'draw');
    const rec = context();
    // Exercise the canvas's real draw-to-row integration while its DOM context is unavailable.
    const renderObjects = (canvas as unknown as { drawObjects(ctx: CanvasRenderingContext2D, t0: number, t1: number, top: number, toX: (time: number) => number): void }).drawObjects.bind(canvas);
    renderObjects(rec.ctx, 0, 6000, 100, time => time / 10);
    expect(draw.mock.calls.find(call => call[1] === 'hitcircle')?.[5]).toEqual([15, 25, 35]);
    const beforeSwitch = readContext.mock.calls.length;
    skin = new CustomSkinRenderer({}, config()); tick(); expect(readContext).toHaveBeenCalledTimes(beforeSwitch + 1);
    skin = null; tick(); expect(readContext).toHaveBeenCalledTimes(beforeSwitch + 2);
    const base = context(); renderObjects(base.ctx, 0, 6000, 100, time => time / 10);
    expect(base.calls.filter(call => call.kind === 'stroke').some(call => call.paint === 'rgb(1,2,3)')).toBe(false);
    canvas.dispose(); selection.dispose(); derived.dispose();
  });
});
