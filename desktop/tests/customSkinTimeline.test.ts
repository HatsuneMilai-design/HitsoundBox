import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { SliderBodyCache } from '@/editor/playfield/sliderBody';
import { CustomSkinRenderer } from '@/editor/skin/skinRenderer';
import { DEFAULT_SKIN_CONFIG, type SkinConfig } from '@/editor/skin/types';
import { drawTimelineObjectRow } from '@/editor/timeline/objectRowRender';

let bodyGet: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  bodyGet = vi.spyOn(SliderBodyCache.prototype, 'get').mockReturnValue({
    canvas: { key: 'body' } as unknown as HTMLCanvasElement,
    minX: -16,
    minY: -16,
    width: 100,
    height: 32,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const config = (values: Partial<SkinConfig> = {}): SkinConfig => ({ ...DEFAULT_SKIN_CONFIG, comboColours: [], ...values });
const image = (key: string, size = 128) => ({ key, naturalWidth: size, naturalHeight: size, width: size, height: size }) as unknown as HTMLImageElement;

function context() {
  const calls: { kind: string; args: unknown[]; paint?: string | CanvasGradient }[] = [];
  const value = {
    fillStyle: '' as string | CanvasGradient,
    strokeStyle: '' as string | CanvasGradient,
    globalAlpha: 1,
    lineWidth: 1,
    drawImage: (...args: unknown[]) => calls.push({ kind: 'image', args }),
    fill: () => calls.push({ kind: 'fill', args: [], paint: value.fillStyle }),
    stroke: () => calls.push({ kind: 'stroke', args: [value.lineWidth], paint: value.strokeStyle }),
    fillText: (...args: unknown[]) => calls.push({ kind: 'text', args }),
    fillRect: (...args: unknown[]) => calls.push({ kind: 'band', args, paint: value.fillStyle }),
    strokeRect: (...args: unknown[]) => calls.push({ kind: 'border', args, paint: value.strokeStyle }),
    setLineDash: (...args: unknown[]) => calls.push({ kind: 'dash', args }),
    save() {},
    restore() {},
    beginPath() {},
    arc() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
  };
  return { calls, ctx: value as unknown as CanvasRenderingContext2D };
}

describe('自定义皮肤时间轴物件轨渲染', () => {
  it('滑条折返与尾圈固定使用 hitcircle + hitcircleoverlay，即使皮肤提供透明 sliderendcircle', () => {
    const data = createEmptyBeatmapData();
    data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }];
    data.hitObjects = [
      createCircle({ id: 'circle', x: 100, y: 100, time: 1000 }),
      createSlider({
        id: 'slider',
        x: 80,
        y: 180,
        time: 2000,
        spanCount: 2,
        pixelLength: 280,
        curvePoints: [{ x: 80, y: 180, type: 'L' }, { x: 360, y: 180 }],
      }),
    ];
    const derived = new EditorDerivedState(new EditorBeatmap(data));
    const skin = new CustomSkinRenderer(
      {
        hitcircle: image('hitcircle'),
        hitcircleoverlay: image('hitcircleoverlay'),
        sliderstartcircle: image('sliderstartcircle'),
        sliderendcircle: image('sliderendcircle', 1),
        reversearrow: image('reversearrow'),
        'default-7': image('default-7'),
      },
      config(),
    );

    const rec = context();
    drawTimelineObjectRow(
      {
        ctx: rec.ctx,
        skin,
        toX: time => time / 10,
        laneCy: 30,
        radius: 16,
        comboColourOf: () => [255, 255, 255],
        comboNumberOf: () => 7,
        isSelected: () => false,
      },
      derived.objects,
    );
    derived.dispose();

    const draws = rec.calls
      .filter(call => call.kind === 'image' && (call.args[0] as unknown as { key: string }).key !== 'body')
      .map(call => (call.args[0] as unknown as { key: string }).key);
    expect(draws).toEqual([
      'hitcircle',
      'default-7',
      'hitcircleoverlay',
      'sliderstartcircle',
      'default-7',
      'hitcircle',
      'hitcircleoverlay',
      'reversearrow',
      'hitcircle',
      'hitcircleoverlay',
    ]);
  });

  it('自定义皮肤转盘复用滑条身子材质与配置颜色，默认皮肤保持窄矩形轨道', () => {
    const data = createEmptyBeatmapData();
    data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }];
    data.hitObjects = [createSpinner({ id: 'spin', time: 1000, endTime: 2500 })];
    const derived = new EditorDerivedState(new EditorBeatmap(data));

    const skin = new CustomSkinRenderer(
      { hitcircle: image('hitcircle'), hitcircleoverlay: image('hitcircleoverlay') },
      config({ sliderBorder: [255, 0, 0], sliderTrackOverride: [0, 255, 0] }),
    );

    const plain = context();
    drawTimelineObjectRow(
      {
        ctx: plain.ctx,
        skin,
        toX: time => time / 10,
        laneCy: 30,
        radius: 16,
        comboColourOf: () => [255, 255, 255],
        comboNumberOf: () => undefined,
        isSelected: () => false,
      },
      derived.objects,
    );
    expect(plain.calls.filter(call => call.kind === 'band')).toHaveLength(0);
    expect(plain.calls.filter(call => call.kind === 'border')).toHaveLength(0);
    expect(bodyGet.mock.calls[0].slice(2, 7)).toEqual([16 / 1.02 * 0.92, [255, 255, 255], 'rgb(255,0,0)', 'rgb(0,255,0)', 'legacy']);
    const plainImages = plain.calls
      .filter(call => call.kind === 'image' && (call.args[0] as unknown as { key: string }).key !== 'body')
      .map(call => (call.args[0] as unknown as { key: string }).key);
    expect(plainImages).toEqual(['hitcircle', 'hitcircleoverlay', 'hitcircle', 'hitcircleoverlay']);

    bodyGet.mockClear();
    const sel = context();
    drawTimelineObjectRow(
      {
        ctx: sel.ctx,
        skin,
        toX: time => time / 10,
        laneCy: 30,
        radius: 16,
        comboColourOf: () => [255, 255, 255],
        comboNumberOf: () => undefined,
        isSelected: () => true,
      },
      derived.objects,
    );
    expect(sel.calls.filter(call => call.kind === 'band')).toHaveLength(0);
    expect(sel.calls.filter(call => call.kind === 'border')).toHaveLength(0);
    expect(bodyGet.mock.calls[0][4]).toBe('#4da3ff');
    expect(sel.calls.filter(call => call.kind === 'dash' && JSON.stringify(call.args[0]) === '[6,4]')).toHaveLength(1);
    expect(sel.calls.filter(call => call.kind === 'stroke' && call.paint === '#4da3ff')).toHaveLength(1);

    const base = context();
    drawTimelineObjectRow(
      {
        ctx: base.ctx,
        skin: null,
        toX: time => time / 10,
        laneCy: 30,
        radius: 16,
        comboColourOf: () => [255, 255, 255],
        comboNumberOf: () => undefined,
        isSelected: () => false,
      },
      derived.objects,
    );
    derived.dispose();
    expect(base.calls.filter(call => call.kind === 'band')).toHaveLength(1);
    expect(base.calls.filter(call => call.kind === 'border')).toHaveLength(1);
  });
});
