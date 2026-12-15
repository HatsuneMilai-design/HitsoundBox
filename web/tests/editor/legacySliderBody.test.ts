import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  legacyBodyLut, legacyHalfDistance, sampleLegacyBodyLut, rasterizeLegacySliderBody,
  LEGACY_BODY_MAX_SEGMENTS, LEGACY_BODY_MAX_WORK, type LegacyBodyDiagnostics, type LegacyBodyRaster,
} from '@/editor/playfield/legacySliderBody';
import { renderSliderBody, SliderBodyCache, SLIDER_BODY_CACHE_MAX_ENTRIES, type SliderBodySprite } from '@/editor/playfield/sliderBody';
import type { Vec2 } from '@/editor/objects/sliderPath';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { drawDerivedObject } from '@/editor/playfield/objectRenderer';
import { CustomSkinRenderer } from '@/editor/skin/skinRenderer';
import { DEFAULT_SKIN_CONFIG } from '@/editor/skin/types';
import type { SliderBodyCache as Cache } from '@/editor/playfield/sliderBody';

const TRACK = [4, 0, 21] as const, BORDER = [255, 255, 255, 1] as const;
const line = [{ x: .25, y: .25 }, { x: 64.25, y: .25 }];
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
afterEach(() => vi.unstubAllGlobals());

// Frozen independently by the primary-source oracle in this task's audit.
// Full-table SHA checks cover all C# float32 calculations and RGBA8 texels.
describe('pinned ppy Legacy material profile', () => {
  it.each([
    { radius: 32, track: [4, 0, 21] as const, border: BORDER, sha: 'b82409ed656d2d1169b721b9aefa49f335e8724e7cfd448ab6ccadf73cdb1e57' },
    { radius: 64, track: [120, 180, 240] as const, border: [152, 209, 218, 1] as const, sha: 'c06d798212ce864d990a45644167ab987750c9d75b801913c4ed5d09bdd15554' },
    { radius: 32, track: [0, 0, 0] as const, border: BORDER, sha: '00e1a801bae509e956ba405eb661c30326d2349aa51516a9db0bd464bc79f67a' },
  ])('matches the complete independent RGBA8 LUT for R=$radius/$sha', ({ radius, track, border, sha }) => {
    expect(digest(legacyBodyLut(radius, track, border))).toBe(sha);
  });

  it('LUT width uses local judgement radius and floor, independent of output supersampling', () => {
    expect(legacyBodyLut(32.013118743896484, TRACK, BORDER)).toHaveLength(64 * 4);
    expect(digest(legacyBodyLut(32.013118743896484, TRACK, BORDER))).toBe(digest(legacyBodyLut(32, TRACK, BORDER)));
    expect(legacyBodyLut(.5, TRACK, BORDER)).toHaveLength(2 * 4);
  });

  it('R16Float distance rounds normal/subnormal ties to even', () => {
    expect(legacyHalfDistance(.5 + 2 ** -12)).toBe(.5);
    expect(legacyHalfDistance(.5 + 3 * 2 ** -12)).toBe(.5 + 2 ** -10);
    expect(legacyHalfDistance(2 ** -25)).toBe(0);
    expect(legacyHalfDistance(2 ** -25 + 2 ** -30)).toBe(2 ** -24);
    expect(legacyHalfDistance(.02)).toBe(.0200042724609375);
  });

  it.each([
    [0, [0, 0, 0, 0]], [.005, [0, 0, 0, 0]], [.01, [0, 0, 0, 1.4013671875]],
    [.02, [0, 0, 0, 7.802734375]], [.04, [0, 0, 0, 26.787109375]],
    [5 / 64, [127.5, 127.5, 127.5, 153.5]], [.08, [158.37890625, 158.37890625, 158.37890625, 178.08203125]],
    [.12, [255, 255, 255, 255]], [.18, [249.1171875, 249.0234375, 249.46875, 253.21875]],
    [.1875, [129.5, 127.5, 137, 217]], [.2, [4.296875, .296875, 19.59375, 179]],
    [.5, [28.5, 24.5, 45.5, 179]], [1, [68, 64, 87, 179]],
  ] as const)('matches filtered, straight RGBA at u=%s', (u, expected) => {
    const actual = sampleLegacyBodyLut(legacyBodyLut(32, TRACK, BORDER), u);
    actual.forEach((value, channel) => expect(value).toBeCloseTo(expected[channel], 8));
  });
});

function pixel(raster: LegacyBodyRaster, x: number, y: number): number[] {
  const density = raster.pixelWidth / raster.width;
  const px = Math.round((x - raster.minX) * density - .5), py = Math.round((y - raster.minY) * density - .5);
  expect(raster.minX + (px + .5) / density).toBeCloseTo(x, 10);
  expect(raster.minY + (py + .5) / density).toBeCloseTo(y, 10);
  const offset = (py * raster.pixelWidth + px) * 4;
  return [...raster.pixels.slice(offset, offset + 4)];
}

describe('true segment distance and single-composite material', () => {
  it('has the official translucent grey centre, rounded caps, shadow and transparent exterior', () => {
    const raster = rasterizeLegacySliderBody(line, 32, TRACK, BORDER)!;
    expect(pixel(raster, 32.25, .25)).toEqual([68, 64, 87, 179]);
    expect(pixel(raster, -15.75, .25)).toEqual([29, 25, 46, 179]);
    expect(pixel(raster, 32.25, 28.25)).toEqual([255, 255, 255, 255]);
    const shadow = pixel(raster, 32.25, 31.25);
    expect(shadow.slice(0, 3)).toEqual([0, 0, 0]); expect(shadow[3]).toBeGreaterThan(0); expect(shadow[3]).toBeLessThan(64);
    expect(pixel(raster, 32.25, 32.75)).toEqual([0, 0, 0, 0]);
  });

  it('a complete retraced segment is byte-identical, rather than doubling alpha at overlaps', () => {
    const original = rasterizeLegacySliderBody(line, 32, TRACK, BORDER)!;
    const repeated = rasterizeLegacySliderBody([...line, line[0]], 32, TRACK, BORDER)!;
    expect(repeated.pixels).toEqual(original.pixels);
  });

  it('self-crossings retain one .7-opacity core instead of darkening from several body layers', () => {
    const cross = [line[0], line[1], { x: 32.25, y: -31.75 }, { x: 32.25, y: 32.25 }];
    const raster = rasterizeLegacySliderBody(cross, 32, TRACK, BORDER)!;
    expect(pixel(raster, 32.25, .25)).toEqual([68, 64, 87, 179]);
  });

  it('zero-length segments produce the shader-defined round point without NaN', () => {
    const raster = rasterizeLegacySliderBody([line[0], line[0]], 32, TRACK, BORDER)!;
    expect(pixel(raster, .25, .25)).toEqual([68, 64, 87, 179]);
    expect(pixel(raster, 16.25, .25)).toEqual([29, 25, 46, 179]);
  });

  it('BVH agrees with a separate brute-force geometry oracle on a dense, crossing polyline', () => {
    const path: Vec2[] = Array.from({ length: 180 }, (_, i) => ({ x: .25 + 60 * Math.sin(i * .17), y: .25 + 45 * Math.cos(i * .23) }));
    const raster = rasterizeLegacySliderBody(path, 16, TRACK, BORDER)!, lut = legacyBodyLut(16, TRACK, BORDER);
    for (let y = -50.25; y <= 50.25; y += 10.5) for (let x = -60.25; x <= 60.25; x += 10.5) {
      let nearest = Infinity;
      for (let i = 1; i < path.length; ++i) {
        const a = path[i - 1], b = path[i], dx = b.x - a.x, dy = b.y - a.y, squared = dx * dx + dy * dy;
        const t = squared < .000001 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / squared));
        nearest = Math.min(nearest, Math.hypot(x - a.x - t * dx, y - a.y - t * dy));
      }
      const expected = sampleLegacyBodyLut(lut, Math.max(0, 1 - nearest / 16));
      pixel(raster, x, y).forEach((value, channel) => expect(Math.abs(value - expected[channel])).toBeLessThanOrEqual(1));
    }
  });

  it('rejects nonfinite/oversized input before allocating an unbounded image; no flat fallback', () => {
    for (const radius of [0, -1, NaN, Infinity]) expect(rasterizeLegacySliderBody(line, radius, TRACK, BORDER)).toBeNull();
    expect(rasterizeLegacySliderBody([{ x: NaN, y: 0 }, line[1]], 32, TRACK, BORDER)).toBeNull();
    expect(rasterizeLegacySliderBody([{ x: 0, y: 0 }, { x: 1e9, y: 1e9 }], 32, TRACK, BORDER)).toBeNull();
    expect(rasterizeLegacySliderBody(Array.from({ length: LEGACY_BODY_MAX_SEGMENTS + 2 }, () => line[0]), 32, TRACK, BORDER)).toBeNull();
  });

  it('32768 exact forward/reverse copies reduce to one capsule and retain its pixels', () => {
    const diagnostics: LegacyBodyDiagnostics = {};
    const repeated = Array.from({ length: LEGACY_BODY_MAX_SEGMENTS + 1 }, (_, i) => line[i % 2]);
    const raster = rasterizeLegacySliderBody(repeated, 32, TRACK, BORDER, diagnostics)!;
    expect(diagnostics.status).toBe('ready'); expect(diagnostics.uniqueSegments).toBe(1);
    expect(raster.pixels).toEqual(rasterizeLegacySliderBody(line, 32, TRACK, BORDER)!.pixels);
  });

  // Exercise the full work budget even when parallel suites compete for CPU.
  it('bounds worst-case shared-AABB work explicitly instead of hanging or approximating the material', { timeout: 15_000 }, () => {
    const diagnostics: LegacyBodyDiagnostics = {};
    const path = Array.from({ length: LEGACY_BODY_MAX_SEGMENTS + 1 }, (_, i) => i % 2
      ? { x: 512, y: 350 - i * .000001 } : { x: 0, y: i * .000001 });
    const raster = rasterizeLegacySliderBody(path, 32, TRACK, BORDER, diagnostics,
      { clip: { minX: 0, minY: 0, maxX: 512, maxY: 384 }, density: .5 });
    expect(raster).toBeNull(); expect(diagnostics.status).toBe('work-limit');
    expect(diagnostics.workUnits).toBeLessThanOrEqual(LEGACY_BODY_MAX_WORK + 1);
  });

  it('clips only output for a huge valid path, preserving visible material and the root sample grid', () => {
    const long = [{ x: -100000, y: .25 }, { x: 100000, y: .25 }];
    const clip = { minX: -20.3, minY: -40.2, maxX: 80.7, maxY: 40.8 }, density = .75;
    const raster = rasterizeLegacySliderBody(long, 32, TRACK, BORDER, {}, { clip, density })!;
    expect(raster).not.toBeNull(); expect(raster.pixelWidth * raster.pixelHeight).toBeLessThan(10000);
    expect((raster.minX - clip.minX) * density).toBeCloseTo(Math.round((raster.minX - clip.minX) * density), 10);
    const x = raster.minX + 20.5 / density, y = raster.minY + 30.5 / density;
    const expected = sampleLegacyBodyLut(legacyBodyLut(32, TRACK, BORDER), 1 - Math.abs(y - .25) / 32);
    pixel(raster, x, y).forEach((value, channel) => expect(Math.abs(value - expected[channel])).toBeLessThanOrEqual(.5));
  });
});

function fakeCanvas() {
  const images: { data: Uint8ClampedArray; width: number; height: number }[] = [];
  const strokes: { width: number; style: string }[] = [];
  const ctx = { fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '', lineJoin: '',
    putImageData: (value: { data: Uint8ClampedArray; width: number; height: number }) => images.push(value),
    scale() {}, translate() {}, beginPath() {}, moveTo() {}, lineTo() {},
    stroke() { strokes.push({ width: this.lineWidth, style: this.strokeStyle }); },
  };
  const create = vi.fn(() => ({ width: 0, height: 0, getContext: () => ctx }));
  vi.stubGlobal('document', { createElement: create });
  vi.stubGlobal('ImageData', class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} });
  return { images, strokes, create };
}

describe('body material selection and bounded cache', () => {
  it('flat keeps its existing two opaque strokes; legacy uses one straight-RGBA bitmap', () => {
    const { images, strokes } = fakeCanvas();
    renderSliderBody(line, 32 * .92, [152, 209, 218]);
    expect(strokes).toHaveLength(2); expect(images).toHaveLength(0);
    const legacy = renderSliderBody(line, 32 * .92, [4, 0, 21], undefined, undefined, 'legacy')!;
    expect(strokes).toHaveLength(2); expect(images).toHaveLength(1);
    expect(legacy.width).toBeGreaterThan(64 + 2 * 32); // includes the full judgement-radius shadow.
  });

  it.each(['rgba(77,163,255,0.95)', 'rgba(255,68,68,0.95)'])('selection colour %s changes the rim without replacing the core', style => {
    const { images } = fakeCanvas();
    const sprite = renderSliderBody(line, 32 * .92, [4, 0, 21], style, undefined, 'legacy')!, image = images[0];
    const raster = { ...sprite, pixels: image.data, pixelWidth: image.width, pixelHeight: image.height };
    expect(pixel(raster, 32.25, .25)).toEqual([68, 64, 87, 179]);
    expect(pixel(raster, 32.25, 28.25)).toEqual(style.includes('77,') ? [77, 163, 255, 242] : [255, 68, 68, 242]);
  });

  it('cache separates flat/legacy, then reuses the same image for paused/warm draws and restores', () => {
    const { create } = fakeCanvas(), cache = new SliderBodyCache();
    const legacy = cache.get('s', line, 32 * .92, [4, 0, 21], undefined, undefined, 'legacy');
    expect(cache.get('s', line, 32 * .92, [4, 0, 21], undefined, undefined, 'legacy')).toBe(legacy);
    expect(create).toHaveBeenCalledTimes(1);
    const flat = cache.get('s', line, 32 * .92, [4, 0, 21]);
    expect(flat).not.toBe(legacy); expect(create).toHaveBeenCalledTimes(2);
    expect(cache.get('s', line, 32 * .92, [4, 0, 21], undefined, undefined, 'legacy')).toBe(legacy);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('a rejected over-budget legacy item is negatively cached instead of rebuilt every frame', () => {
    const render = vi.fn((): SliderBodySprite => ({ canvas: { width: 100, height: 100 } as HTMLCanvasElement, minX: 0, minY: 0, width: 50, height: 50 }));
    const cache = new SliderBodyCache({ render, maxPixels: 100 });
    expect(cache.get('s', line, 32, [1, 2, 3], undefined, undefined, 'legacy')).toBeNull();
    expect(cache.get('s', line, 32, [1, 2, 3], undefined, undefined, 'legacy')).toBeNull();
    expect(render).toHaveBeenCalledTimes(1); expect(cache.pixels).toBe(0);
  });

  it('zero-pixel failures obey the independent entry cap and LRU/invalidate rules', () => {
    const render = vi.fn(() => null), cache = new SliderBodyCache({ render });
    cache.get('keep', line, 32, [1, 2, 3], undefined, undefined, 'legacy');
    for (let i = 0; i < SLIDER_BODY_CACHE_MAX_ENTRIES - 1; i++) cache.get(String(i), line, 32, [1, 2, 3], undefined, undefined, 'legacy');
    cache.get('keep', line, 32, [1, 2, 3], undefined, undefined, 'legacy');
    cache.get('overflow', line, 32, [1, 2, 3], undefined, undefined, 'legacy');
    expect(cache.has('keep', undefined, undefined, 'legacy')).toBe(true);
    expect(cache.has('0', undefined, undefined, 'legacy')).toBe(false);
    expect(render).toHaveBeenCalledTimes(SLIDER_BODY_CACHE_MAX_ENTRIES + 1);
    cache.invalidate(); expect(cache.has('keep', undefined, undefined, 'legacy')).toBe(false); expect(cache.pixels).toBe(0);
  });

  it('viewport or density changes rebuild Legacy pixels; a warm identical viewport does not', () => {
    const { create } = fakeCanvas(), cache = new SliderBodyCache();
    const first = { clip: { minX: -10, minY: -10, maxX: 50, maxY: 50 }, density: 1 };
    const original = cache.get('s', line, 32 * .92, [4, 0, 21], undefined, undefined, 'legacy', first);
    expect(cache.get('s', line, 32 * .92, [4, 0, 21], undefined, undefined, 'legacy', { ...first })).toBe(original);
    expect(create).toHaveBeenCalledTimes(1);
    cache.get('s', line, 32 * .92, [4, 0, 21], undefined, undefined, 'legacy', { ...first, density: 2 });
    cache.get('s', line, 32 * .92, [4, 0, 21], undefined, undefined, 'legacy', { ...first, clip: { ...first.clip, minX: -20 } });
    expect(create).toHaveBeenCalledTimes(3);
  });
});

it('gameplay stacking subtracts its noninteger translation from the root clip and sample origin', () => {
  const data = createEmptyBeatmapData();
  data.hitObjects = [createSlider({ id: 'stacked-body', x: 0, y: 0, time: 1000, pixelLength: 100,
    curvePoints: [{ x: 0, y: 0, type: 'L' }, { x: 100, y: 0 }] })];
  const derived = new EditorDerivedState(new EditorBeatmap(data)), item = derived.objects[0]; item.stackHeight = 2;
  const get = vi.fn(() => null), ctx = { globalAlpha: 1, save() {}, restore() {}, translate() {},
    beginPath() {}, arc() {}, fill() {}, stroke() {}, fillText() {}, rotate() {}, drawImage() {} } as unknown as CanvasRenderingContext2D;
  const clip = { minX: -20.3, minY: -10.7, maxX: 520.9, maxY: 400.2 };
  for (const mode of ['gameplay', 'editor'] as const) {
    get.mockClear();
    drawDerivedObject({ ctx, time: 900, preempt: 1200, fadeIn: 400, radius: 32 * .92, scale: .5, mode,
      skin: new CustomSkinRenderer({}, DEFAULT_SKIN_CONFIG), bodyCache: { get } as unknown as Cache,
      bodyRasterOptions: { clip, density: .75 }, comboColourOf: () => [100, 180, 220], comboNumberOf: () => 1 }, item);
    const options = (get.mock.calls[0] as unknown as unknown[])[7] as { clip: typeof clip; density: number };
    const offset = mode === 'gameplay' ? -Math.fround(6.4) : 0;
    expect(options.density).toBe(.75);
    for (const side of ['minX', 'minY', 'maxX', 'maxY'] as const) expect(options.clip[side]).toBeCloseTo(clip[side] - offset, 10);
  }
  derived.dispose();
});
