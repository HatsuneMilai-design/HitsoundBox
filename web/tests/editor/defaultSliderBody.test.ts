import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultBodyLut, defaultBodyRadius, rasterizeDefaultSliderBody } from '@/editor/playfield/defaultSliderBody';
import { sampleLegacyBodyLut, type LegacyBodyRaster } from '@/editor/playfield/legacySliderBody';
import { renderSliderBody, SliderBodyCache } from '@/editor/playfield/sliderBody';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { drawDerivedObject } from '@/editor/playfield/objectRenderer';

const COMBO = [52, 211, 153] as const;
const line = [{ x: .25, y: .25 }, { x: 64.25, y: .25 }];
afterEach(() => vi.unstubAllGlobals());

describe('pinned current-default Argon intrinsic body material', () => {
  // Independent ppy scalar oracle, frozen in this task's audit. Hashes cover
  // complete RGBA8 LUTs rather than values derived from the product at runtime.
  it.each([
    { radius: 32, combo: COMBO, border: [...COMBO, 1] as const, hash: '628a36542d3cd317b306a6a57f12033f09633faca4023a75b0cb6af5364d3d06' },
    { radius: 64, combo: [120, 180, 240] as const, border: [120, 180, 240, 1] as const, hash: 'fc4bb52843cb110df77923f3b23e2bee85c875d001649e7a0dcb579f5fd848f8' },
    { radius: 32, combo: [0, 0, 0] as const, border: [0, 0, 0, 1] as const, hash: '0a8e7932a65154dbc697296f16d31be6b4e655f2bf6e7f65a8bc3a10c9bda30a' },
    { radius: 9.6, combo: [0, 241, 53] as const, border: [0, 241, 53, 1] as const, hash: '13e1dc30478bc2eda59e720fa1f605b828fb5977b96391032ea1ada162afc860' },
    { radius: 32, combo: COMBO, border: [77, 163, 255, .95] as const, hash: '774a7200e590ba63f56c9fc0c68e9b049c9be54facf654063deefb307451abc5' },
    { radius: 32, combo: COMBO, border: [255, 68, 68, .95] as const, hash: '47401cab64f04a45c1cf53611ece9ff809c79680bc67e051e8612573fa6ab201' },
  ])('matches the complete Argon LUT for judgement R=$radius/$hash', ({ radius, combo, border, hash }) => {
    const table = defaultBodyLut(defaultBodyRadius(radius), combo, border);
    expect(createHash('sha256').update(table).digest('hex')).toBe(hash);
  });

  it('uses the actual Argon local PathRadius and normal .98 opacity, not Legacy/default-fallback parameters', () => {
    expect(defaultBodyRadius(32)).toBe(27.586206436157227);
    expect(defaultBodyRadius(64)).toBe(55.17241287231445);
    expect(defaultBodyRadius(9.6)).toBe(8.275862693786621);
    expect(defaultBodyLut(defaultBodyRadius(32), COMBO)).toHaveLength(54 * 4);
    expect(sampleLegacyBodyLut(defaultBodyLut(defaultBodyRadius(32), COMBO), 1)).toEqual([10, 42, 31, 250]);
    expect(sampleLegacyBodyLut(defaultBodyLut(defaultBodyRadius(32), [0, 0, 0]), 1)).toEqual([0, 0, 0, 250]);
  });

  it.each([
    [0, [0, 0, 0, 0]], [.005, [52, 211, 153, 0]], [.01, [52, 211, 153, 9.667800903]],
    [.02, [52, 211, 153, 139.835601807]], [.04, [52, 211, 153, 250.246459961]],
    [.1, [52, 211, 153, 255]], [.18, [52, 211, 153, 255]],
    [.2, [39.510742188, 160.745605469, 116.721679688, 253.513183594]],
    [.21, [16.80859375, 69.396484375, 50.77734375, 250.810546875]],
    [.25, [10, 42, 31, 250]], [.5, [10, 42, 31, 250]], [1, [10, 42, 31, 250]],
  ] as const)('matches independent R16/filtered straight RGBA at u=%s', (u, expected) => {
    sampleLegacyBodyLut(defaultBodyLut(defaultBodyRadius(32), COMBO), u)
      .forEach((value, channel) => expect(value).toBeCloseTo(expected[channel], 8));
  });
});

function pixel(raster: LegacyBodyRaster, x: number, y: number): number[] {
  const density = raster.pixelWidth / raster.width;
  const px = Math.round((x - raster.minX) * density - .5), py = Math.round((y - raster.minY) * density - .5);
  const offset = (py * raster.pixelWidth + px) * 4;
  return [...raster.pixels.slice(offset, offset + 4)];
}

describe('default body uses the shared exact distance union with its own profile', () => {
  it('has a dark flat core, coloured rim, rounded cap and no Legacy shadow beyond Argon radius', () => {
    const raster = rasterizeDefaultSliderBody(line, 32, COMBO)!;
    expect(pixel(raster, 32.25, .25)).toEqual([10, 42, 31, 250]);
    expect(pixel(raster, 32.25, 16.25)).toEqual([10, 42, 31, 250]);
    expect(pixel(raster, -13.75, .25)).toEqual([10, 42, 31, 250]);
    expect(pixel(raster, 32.25, 24.25)).toEqual([52, 211, 153, 255]);
    expect(pixel(raster, 32.25, 28.25)).toEqual([0, 0, 0, 0]);
  });

  it('retracing is byte-identical and crossings keep a single 250-alpha core', () => {
    const original = rasterizeDefaultSliderBody(line, 32, COMBO)!;
    expect(rasterizeDefaultSliderBody([...line, line[0]], 32, COMBO)!.pixels).toEqual(original.pixels);
    const cross = [...line, { x: 32.25, y: -31.75 }, { x: 32.25, y: 32.25 }];
    expect(pixel(rasterizeDefaultSliderBody(cross, 32, COMBO)!, 32.25, .25)).toEqual([10, 42, 31, 250]);
  });

  it('viewport sampling is independent from local PathRadius/LUT width, even with far endpoints', () => {
    const options = { clip: { minX: -12.3, minY: -35.7, maxX: 90.8, maxY: 35.2 }, density: .75 };
    const raster = rasterizeDefaultSliderBody([{ x: -100000, y: .25 }, { x: 100000, y: .25 }], 32, COMBO, undefined, {}, options)!;
    expect(raster.pixelWidth * raster.pixelHeight).toBeLessThan(10000);
    const x = raster.minX + 20.5 / options.density, y = raster.minY + 15.5 / options.density;
    const expected = sampleLegacyBodyLut(defaultBodyLut(defaultBodyRadius(32), COMBO), 1 - Math.abs(y - .25) / defaultBodyRadius(32));
    pixel(raster, x, y).forEach((value, channel) => expect(Math.abs(value - expected[channel])).toBeLessThanOrEqual(.5));
  });
});

function fakeCanvas() {
  const images: { data: Uint8ClampedArray; width: number; height: number }[] = [];
  const context = { fillStyle: '', putImageData: (data: { data: Uint8ClampedArray; width: number; height: number }) => images.push(data) };
  const create = vi.fn(() => ({ width: 0, height: 0, getContext: () => context }));
  vi.stubGlobal('document', { createElement: create });
  vi.stubGlobal('ImageData', class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} });
  return { images, create };
}

describe('body branch and cache integration', () => {
  it('switching default/Legacy retains distinct cached pixels and never rebuilds a warm material', () => {
    const { images, create } = fakeCanvas(), cache = new SliderBodyCache();
    const get = (material: 'default' | 'legacy') => cache.get('same', line, 32 * .92, [52, 211, 153], undefined, undefined, material);
    const normal = get('default')!, custom = get('legacy')!;
    expect(normal).not.toBe(custom); expect(create).toHaveBeenCalledTimes(2);
    expect(images[0].data).not.toEqual(images[1].data);
    expect(get('default')).toBe(normal); expect(get('legacy')).toBe(custom); expect(create).toHaveBeenCalledTimes(2);
  });

  it.each(['rgba(77,163,255,0.95)', 'rgba(255,68,68,0.95)'])('selection %s changes only the default rim', style => {
    const { images } = fakeCanvas();
    const sprite = renderSliderBody(line, 32 * .92, [52, 211, 153], style, undefined, 'default')!, data = images[0];
    const raster = { ...sprite, pixels: data.data, pixelWidth: data.width, pixelHeight: data.height };
    expect(pixel(raster, 32.25, .25)).toEqual([10, 42, 31, 250]);
    expect(pixel(raster, 32.25, 24.25)).toEqual(style.includes('77,') ? [77, 163, 255, 242] : [255, 68, 68, 242]);
  });

  it.each(['editor', 'gameplay'] as const)('%s without a custom skin chooses default and corrects the viewport for stacking', mode => {
    const data = createEmptyBeatmapData();
    data.hitObjects = [createSlider({ id: 'default-stack', x: 0, y: 0, time: 1000, pixelLength: 100,
      curvePoints: [{ x: 0, y: 0, type: 'L' }, { x: 100, y: 0 }] })];
    const derived = new EditorDerivedState(new EditorBeatmap(data)), item = derived.objects[0]; item.stackHeight = 2;
    const get = vi.fn(() => null), ctx = { globalAlpha: 1, save() {}, restore() {}, translate() {}, beginPath() {},
      arc() {}, fill() {}, stroke() {}, fillText() {}, rotate() {}, drawImage() {} } as unknown as CanvasRenderingContext2D;
    const clip = { minX: -20.3, minY: -10.7, maxX: 520.9, maxY: 400.2 };
    drawDerivedObject({ ctx, time: 900, mode, preempt: 1200, fadeIn: 400, radius: 32 * .92, scale: .5,
      bodyCache: { get } as unknown as SliderBodyCache, bodyRasterOptions: { clip, density: .75 },
      comboColourOf: () => [52, 211, 153], comboNumberOf: () => 1 }, item);
    const args = get.mock.calls[0] as unknown as unknown[];
    expect(args[6]).toBe('default');
    const options = args[7] as { clip: typeof clip; density: number }, offset = mode === 'gameplay' ? -Math.fround(6.4) : 0;
    expect(options.density).toBe(.75);
    for (const side of ['minX', 'minY', 'maxX', 'maxY'] as const) expect(options.clip[side]).toBeCloseTo(clip[side] - offset, 10);
    derived.dispose();
  });
});
