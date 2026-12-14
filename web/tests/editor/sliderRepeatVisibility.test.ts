import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { drawDerivedObject, type RenderMode } from '@/editor/playfield/objectRenderer';
import type { SliderBodyCache } from '@/editor/playfield/sliderBody';
import { CustomSkinRenderer } from '@/editor/skin/skinRenderer';
import { DEFAULT_SKIN_CONFIG } from '@/editor/skin/types';

const START = 1000, HEAD_X = 80, HEAD_Y = 180, RADIUS = 30;
const ATLAS = { testKey: 'lazer-atlas', width: 1024, height: 1024 } as unknown as CanvasImageSource;
type SkinKind = 'transparent-custom' | 'default' | 'custom-arrow-missing';
interface ArrowDraw { x: number; y: number; alpha: number; kind: 'custom' | 'glyph'; scale: number; rotation: number; blend: string; crop: number[] }
const isAtHead = (v: { x: number; y: number }) => Math.hypot(v.x - HEAD_X, v.y - HEAD_Y) < .01;

function record() {
  const arrows: ArrowDraw[] = [];
  let x = 0, y = 0, scale = 1, rotation = 0;
  const stack: { x: number; y: number; scale: number; rotation: number; alpha: number; blend: string }[] = [];
  const ctx = {
    globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: '', strokeStyle: '',
    lineWidth: 1, lineCap: '', lineJoin: '', font: '', textAlign: '', textBaseline: '',
    save() { stack.push({ x, y, scale, rotation, alpha: this.globalAlpha, blend: this.globalCompositeOperation }); },
    restore() { const old = stack.pop()!; ({ x, y, scale, rotation } = old); this.globalAlpha = old.alpha; this.globalCompositeOperation = old.blend; },
    translate(dx: number, dy: number) { x += dx; y += dy; },
    rotate(v: number) { rotation += v; },
    scale(v: number) { scale *= v; },
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {}, fill() {}, fillText() {}, stroke() {},
    drawImage(image: { testKey?: string; logicalWidth?: number }, ...args: number[]) {
      if (image.testKey !== 'reversearrow' && image.testKey !== 'lazer-atlas') return;
      const crop = args.length === 8, width = args[crop ? 6 : 2], height = args[crop ? 7 : 3];
      arrows.push({ x, y, alpha: this.globalAlpha, kind: image.testKey === 'reversearrow' ? 'custom' : 'glyph',
        scale: scale * (image.testKey === 'reversearrow' ? width / ((image.logicalWidth ?? 128) * RADIUS / .92 / 64) : height / (RADIUS / .92 * .7)),
        rotation, blend: this.globalCompositeOperation, crop: crop ? args.slice(0, 4) : [] });
    },
    createLinearGradient: () => ({ addColorStop() {} }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, arrows };
}

function texture(testKey: string, density = 1): HTMLImageElement {
  // A transparent head cannot conceal an early reverse-arrow drawImage.
  return { testKey, logicalWidth: 128, naturalWidth: 128 * density, naturalHeight: 128 * density,
    width: 128 * density, height: 128 * density } as unknown as HTMLImageElement;
}

function fixture({ duration = 1000, spans = 3, shape = 'long', ar = 5, density = 1, legacyVersion = 2.7 }: {
  duration?: number; spans?: number; shape?: 'long' | 'near' | 'closed'; ar?: number; density?: number; legacyVersion?: number;
} = {}) {
  const length = shape === 'closed' ? 560 : shape === 'near' ? 40 : 280;
  const data = createEmptyBeatmapData();
  data.difficulty = { ...data.difficulty, ar, cs: 5, sliderMultiplier: length * 5 / duration, sliderTickRate: 1 };
  data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }];
  data.hitObjects = [createSlider({ id: 'repeat-visibility', x: HEAD_X, y: HEAD_Y, time: START, spanCount: spans,
    pixelLength: length, curvePoints: shape === 'closed'
      ? [{ x: HEAD_X, y: HEAD_Y, type: 'L' }, { x: HEAD_X + 280, y: HEAD_Y }, { x: HEAD_X, y: HEAD_Y }]
      : [{ x: HEAD_X, y: HEAD_Y, type: 'L' }, { x: HEAD_X + length, y: HEAD_Y }] })];
  const derived = new EditorDerivedState(new EditorBeatmap(data)), item = derived.objects[0];
  const repeats = item.events!.filter(e => e.type === 'repeat');
  const skins = new Map<SkinKind, CustomSkinRenderer | null>();
  function draw(time: number, mode: RenderMode, kind: SkinKind = 'transparent-custom', existing?: ReturnType<typeof record>) {
    const result = existing ?? record(); result.arrows.length = 0;
    if (!skins.has(kind)) skins.set(kind, kind === 'default' ? null : new CustomSkinRenderer({
      hitcircle: texture('transparent-head'), hitcircleoverlay: texture('head-overlay'),
      ...(kind === 'transparent-custom' ? { reversearrow: texture('reversearrow', density) } : {}),
    }, { ...DEFAULT_SKIN_CONFIG, comboColours: [], legacyVersion }, { reversearrow: density }));
    drawDerivedObject({ ctx: result.ctx, time, mode, skin: skins.get(kind), radius: RADIUS, scale: derived.circleScale,
      preempt: derived.preempt, fadeIn: derived.fadeIn, bodyCache: { get: () => null } as unknown as SliderBodyCache,
      reverseArrowAtlas: ATLAS, comboColourOf: () => [255, 255, 255], comboNumberOf: () => 1 }, item);
    return result;
  }
  return { draw, repeats, derived, item };
}

const modes: RenderMode[] = ['editor', 'gameplay'];
const skins: SkinKind[] = ['transparent-custom', 'default', 'custom-arrow-missing'];

describe('lazer arrows through real object drawing', () => {
  it.each(skins)('%s: logical head arrow starts at S, then 75ms/.5 and 150ms/1 in both modes', kind => {
    const { draw } = fixture();
    for (const mode of modes) {
      for (const t of [START - 50, START - .01, START]) expect(draw(t, mode, kind).arrows.filter(isAtHead)).toEqual([]);
      for (const [after, alpha] of [[75, .5], [150, 1]]) {
        const r = draw(START + after, mode, kind), arrows = r.arrows.filter(isAtHead);
        expect(arrows).toHaveLength(1); expect(arrows[0].alpha).toBeCloseTo(alpha, 7);
        expect(arrows[0].kind).toBe(kind === 'transparent-custom' ? 'custom' : 'glyph');
        expect(r.ctx.globalAlpha).toBe(1); expect(r.ctx.globalCompositeOperation).toBe('source-over');
      }
    }
  });

  it.each(skins)('%s: first far arrow uses Arrow150 without ordinary circle fade-in', kind => {
    const { draw, derived } = fixture(), start = START - derived.preempt;
    for (const mode of modes) {
      const half = draw(start + 75, mode, kind).arrows;
      expect(half).toHaveLength(1); expect(half[0].alpha).toBeCloseTo(.5, 7); expect(isAtHead(half[0])).toBe(false);
      expect(draw(start + 150, mode, kind).arrows[0].alpha).toBeCloseTo(1, 7);
    }
  });

  it.each([100, 200])('%ims near path: far arrow appears before S, only logical head side waits', duration => {
    const { draw } = fixture({ duration, shape: 'near' });
    for (const mode of modes) for (const kind of skins) {
      for (const time of [START - 1, START]) {
        const before = draw(time, mode, kind).arrows;
        expect(before).toHaveLength(1); expect(before[0].x).toBeCloseTo(HEAD_X + 40); expect(before[0].alpha).toBe(1);
      }
      const after = draw(START + Math.min(duration, 150) / 2, mode, kind).arrows;
      expect(after.find(isAtHead)!.alpha).toBeCloseTo(.5, 7);
      expect(after.find(a => !isAtHead(a))!.alpha).toBe(1);
    }
  });

  it('closed path retains far-repeat identity even when endpoint centres coincide', () => {
    const { draw } = fixture({ shape: 'closed', spans: 2 });
    for (const mode of modes) for (const kind of skins) for (const t of [START - 1, START, START + 75]) {
      const arrows = draw(t, mode, kind).arrows;
      expect(arrows).toHaveLength(1); expect(arrows[0].alpha).toBe(1); expect(isAtHead(arrows[0])).toBe(true);
    }
  });

  it.each([100, 200])('%ims head fade caps at min(D,150), with its own hit animation after J', duration => {
    const { draw, repeats } = fixture({ duration });
    for (const mode of modes) {
      const half = draw(START + Math.min(duration, 150) / 2, mode).arrows.filter(isAtHead);
      expect(half).toHaveLength(1); expect(half[0].alpha).toBeCloseTo(.5, 7);
      const hit = draw(repeats[1].time + duration / 2, mode).arrows.filter(isAtHead);
      expect(hit).toHaveLength(1); expect(hit[0].alpha).toBeCloseTo(.25, 7); expect(hit[0].scale).toBeCloseTo(1.3, 7);
      expect(draw(repeats[1].time + duration, mode).arrows.filter(isAtHead)).toEqual([]);
    }
  });

  it.each(skins)('%s: both modes retain the full 300ms hit beyond circle 240ms', kind => {
    const { draw, repeats } = fixture(), judgement = repeats[1].time;
    for (const mode of modes) {
      const at = draw(judgement, mode, kind).arrows.filter(isAtHead);
      expect(at).toHaveLength(1); expect(at[0].alpha).toBe(1); expect(at[0].scale).toBeCloseTo(1, 7);
      const half = draw(judgement + 150, mode, kind).arrows.filter(isAtHead);
      expect(half).toHaveLength(1); expect(half[0].alpha).toBeCloseTo(.25, 7);
      expect(half[0].scale).toBeCloseTo(kind === 'transparent-custom' ? 1.3 : 1.375, 7);
      const late = draw(judgement + 240, mode, kind).arrows.filter(isAtHead);
      expect(late).toHaveLength(1); expect(late[0].alpha).toBeCloseTo(.04, 7);
      expect(late[0].scale).toBeCloseTo(kind === 'transparent-custom' ? 1.384 : 1.48, 7);
      expect(draw(judgement + 300, mode, kind).arrows.filter(isAtHead)).toEqual([]);
    }
  });

  it.each(skins)('%s: old same-side hit and next fade coexist at both endpoints', kind => {
    const { draw, repeats } = fixture({ spans: 5 });
    for (const mode of modes) for (const [previous, atHead] of [[0, false], [1, true]] as const) {
      const sameSide = (a: ArrowDraw) => isAtHead(a) === atHead;
      const at = draw(repeats[previous].time, mode, kind).arrows.filter(sameSide);
      // Equivalent event boundaries may differ by ~1e-12ms after T−2D.
      // Observe visible draws; don't impose an extra epsilon on product timing.
      const visible = at.filter(a => a.alpha > 1e-10);
      expect(visible).toHaveLength(1); expect(visible[0].alpha).toBe(1);
      for (const rounding of at.filter(a => a.alpha <= 1e-10)) expect(rounding.alpha).toBeCloseTo(0, 10);
      const overlap = draw(repeats[previous].time + 75, mode, kind).arrows.filter(sameSide);
      expect(overlap).toHaveLength(2);
      const alphas = overlap.map(a => a.alpha).sort((a, b) => a - b);
      expect(alphas[0]).toBeCloseTo(.5, 7); expect(alphas[1]).toBeCloseTo(.5625, 7);
      const hit = overlap.find(a => Math.abs(a.alpha - .5625) < 1e-7)!;
      expect(hit.scale).toBeCloseTo(kind === 'transparent-custom' ? 1.175 : 1.21875, 7);
    }
  });

  it('legacy latest/@2x have equal natural size and a 300ms pulse instead of beat pulse', () => {
    const normal = fixture(), dense = fixture({ density: 2 });
    for (const mode of modes) {
      const first = normal.draw(START + 75, mode).arrows.find(isAtHead)!;
      expect(first.scale).toBeCloseTo(1.16875, 7);
      expect(dense.draw(START + 75, mode).arrows.find(isAtHead)!.scale).toBeCloseTo(first.scale, 7);
    }
  });

  it('legacy version 1/@2x freezes the actual last idle rotation during hit', () => {
    const { draw, repeats } = fixture({ density: 2, legacyVersion: 1 });
    for (const mode of modes) {
      const recording = record(), judgement = repeats[1].time;
      const before = draw(judgement - 25, mode, 'transparent-custom', recording).arrows.find(isAtHead)!;
      const after = draw(judgement + 150, mode, 'transparent-custom', recording).arrows.find(isAtHead)!;
      expect(Math.abs(before.rotation)).toBeGreaterThan(.001);
      expect(after.rotation).toBeCloseTo(before.rotation, 10); expect(after.scale).toBeCloseTo(1.3, 7);
    }
  });

  it('default/missing-custom use the actual additive FontAwesome atlas rectangle', () => {
    const { draw } = fixture();
    for (const kind of ['default', 'custom-arrow-missing'] as const) {
      const glyph = draw(START + 75, 'editor', kind).arrows.find(isAtHead)!;
      expect(glyph.kind).toBe('glyph'); expect(glyph.blend).toBe('lighter'); expect(glyph.crop).toEqual([742, 696, 49, 81]);
    }
  });

  it('low AR keeps head hidden before S; latest/default seeking restores the same drawings', () => {
    const { draw, derived } = fixture({ ar: 0 }); expect(derived.preempt).toBeGreaterThan(1200);
    for (const mode of modes) for (const kind of skins) {
      const recording = record();
      expect(draw(START - 300, mode, kind, recording).arrows.filter(isAtHead)).toEqual([]);
      const before = [...draw(START + 75, mode, kind, recording).arrows];
      draw(START + 2300, mode, kind, recording); draw(START - 10, mode, kind, recording);
      expect(draw(START + 75, mode, kind, recording).arrows).toEqual(before);
    }
  });
});
