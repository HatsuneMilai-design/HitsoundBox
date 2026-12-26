import { describe, expect, it } from 'vitest';
import { createEmptyBeatmapData, type DifficultySettings } from '@/editor/beatmap/types';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { applyLiveOpToData, type LiveAssetManifest, type LiveAtomicOp } from '@/editor/live/protocol';
import { applyRemoteOpToBeatmap } from '@/editor/live/beatmapSync';
import { DIFFICULTY_FIELD_KEYS, normalizeDifficultyPatch } from '@/editor/core/difficulty';
import { createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EDGE_VALUES = [
  -100, -1, -0.0001, 0, 0.3999, 0.4, 0.4001, 0.4999, 0.5, 0.5001,
  3.5999, 3.6, 3.6001, 4, 7.9999, 8, 8.0001, 9.9999, 10, 10.0001, 100,
  Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
];

function expectDifficultyInBounds(d: DifficultySettings): void {
  expect(d.hp).toBeGreaterThanOrEqual(0);
  expect(d.hp).toBeLessThanOrEqual(10);
  expect(d.cs).toBeGreaterThanOrEqual(0);
  expect(d.cs).toBeLessThanOrEqual(10);
  expect(d.od).toBeGreaterThanOrEqual(0);
  expect(d.od).toBeLessThanOrEqual(10);
  expect(d.ar).toBeGreaterThanOrEqual(0);
  expect(d.ar).toBeLessThanOrEqual(10);
  expect(d.sliderMultiplier).toBeGreaterThanOrEqual(0.4);
  expect(d.sliderMultiplier).toBeLessThanOrEqual(3.6);
  expect(d.sliderTickRate).toBeGreaterThanOrEqual(0.5);
  expect(d.sliderTickRate).toBeLessThanOrEqual(8);
}

describe('P0-2 difficulty invariant (single source of truth)', () => {
  it('applyLiveOpToData and EditorBeatmap produce identical clamped difficulty across 10,000 seeded inputs', () => {
    const rng = mulberry32(0x503032);
    const pickValue = (): number => {
      const r = rng();
      if (r < 0.25) return EDGE_VALUES[Math.floor(rng() * EDGE_VALUES.length)];
      return (rng() - 0.5) * 40;
    };

    for (let i = 0; i < 10_000; i += 1) {
      const base = createEmptyBeatmapData();
      const assets: LiveAssetManifest = { audio: null, background: null, embeddedSamples: {} };
      const difficulty: DifficultySettings = {
        hp: pickValue(),
        cs: pickValue(),
        od: pickValue(),
        ar: pickValue(),
        sliderMultiplier: pickValue(),
        sliderTickRate: pickValue(),
      };
      const setOp: LiveAtomicOp = { kind: 'set-difficulty', difficulty };
      const op: LiveAtomicOp = i % 3 === 0 ? { kind: 'batch', ops: [setOp] } : setOp;

      const protoData = structuredClone(base);
      const bm = new EditorBeatmap(structuredClone(base));
      applyLiveOpToData(protoData, assets, op);
      applyRemoteOpToBeatmap(bm, op);

      expect(protoData.difficulty).toEqual(bm.data.difficulty);
      expect(protoData.difficulty).toEqual(normalizeDifficultyPatch(base.difficulty, difficulty));
      expectDifficultyInBounds(protoData.difficulty);
      for (const key of DIFFICULTY_FIELD_KEYS) {
        expect(Number.isFinite(protoData.difficulty[key])).toBe(true);
      }
    }
  });

  it('direct setDifficultyField ignores non-finite values and clamps finite values consistently', () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    bm.setDifficultyField('hp', 5);
    bm.setDifficultyField('hp', Number.NaN);
    expect(bm.data.difficulty.hp).toBe(5);
    bm.setDifficultyField('hp', Number.POSITIVE_INFINITY);
    expect(bm.data.difficulty.hp).toBe(5);
    bm.setDifficultyField('sliderMultiplier', 9);
    expect(bm.data.difficulty.sliderMultiplier).toBe(3.6);
    bm.setDifficultyField('sliderMultiplier', -1);
    expect(bm.data.difficulty.sliderMultiplier).toBe(0.4);
  });

  it('P1-4: difficulty-changed updates derived slider endTime and triggers difficultyRev subscribers', () => {
    const data = createEmptyBeatmapData();
    data.difficulty.sliderMultiplier = 1;
    data.hitObjects.push(
      createSlider({
        id: 'slider-1',
        x: 80,
        y: 180,
        time: 1000,
        spanCount: 1,
        pixelLength: 280,
        curvePoints: [{ x: 80, y: 180, type: 'L' }, { x: 360, y: 180 }],
      }),
    );
    const bm = new EditorBeatmap(data);
    const derived = new EditorDerivedState(bm);
    let beatmapRev = 0;
    let difficultyRev = 0;
    bm.subscribe((e) => {
      if (e.type === 'difficulty-changed') {
        difficultyRev += 1;
        return;
      }
      if (e.type === 'combo-recalculated' || e.type === 'metadata-changed') return;
      beatmapRev += 1;
    });
    const beforeEndTime = derived.objects[0].endTime;
    applyRemoteOpToBeatmap(bm, {
      kind: 'set-difficulty',
      difficulty: { ...data.difficulty, sliderMultiplier: 2 },
    });
    expect(beatmapRev).toBe(0);
    expect(difficultyRev).toBe(1);
    expect(derived.objects[0].endTime).toBeLessThan(beforeEndTime);
  });
});
