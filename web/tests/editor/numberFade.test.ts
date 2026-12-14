// gameplay 爆炸中 combo 数字渐隐时长 = 65ms（独立于两层 240ms 缩放渐隐）。
import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { drawDerivedObject, HIT_FADE, NUMBER_FADE_MS } from '@/editor/playfield/objectRenderer';

interface Call { m: string; alpha?: number }
function rec() {
  const calls: Call[] = [];
  let curAlpha = 1;
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get: (t, k) => {
      if (k === 'calls') return calls;
      if (k === 'globalAlpha') return curAlpha;
      return (...args: unknown[]) => { calls.push({ m: String(k), alpha: curAlpha }); void args; };
    },
    set: (t, k, v) => {
      if (k === 'globalAlpha') curAlpha = v as number;
      return true;
    },
  });
  return { ctx, calls };
}

function setup() {
  const data = createEmptyBeatmapData();
  data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
  data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 } as never];
  data.hitObjects.push(createCircle({ id: 'c1', x: 100, y: 100, time: 5000 } as never));
  const derived = new EditorDerivedState(new EditorBeatmap(data));
  return { derived, dCircle: derived.objects[0] };
}

function drawAt(derived: EditorDerivedState, d: (typeof derived.objects)[number], t: number) {
  const { ctx, calls } = rec();
  drawDerivedObject({
    ctx, time: t, radius: derived.circleRadius, scale: 1, preempt: derived.preempt, fadeIn: 400, mode: 'gameplay',
    comboColourOf: () => [255, 192, 192] as [number, number, number],
    comboNumberOf: () => 7,
    beatAt: () => ({ time: 0, beatLength: 500 }),
    bodyCache: { get: () => null, invalidate: () => {} },
  } as never, d);
  return calls;
}

describe('gameplay 数字渐隐 = 65ms', () => {
  it('常量 = 65', () => {
    expect(NUMBER_FADE_MS).toBe(65);
  });

  it('dt=32：数字 alpha ≈ 1−32/65，两层 alpha = 1−32/240（各自独立）', () => {
    const { derived, dCircle } = setup();
    const calls = drawAt(derived, dCircle, 5032);
    const num = calls.find((c) => c.m === 'fillText')!;
    const layerFill = calls.find((c) => c.m === 'fill')!;
    expect(num.alpha).toBeCloseTo(1 - 32 / 65, 6);
    expect(layerFill.alpha).toBeCloseTo(1 - 32 / HIT_FADE, 6);
  });

  it('dt=65：数字已消失；两层仍在缩放渐隐（直到 240ms）', () => {
    const { derived, dCircle } = setup();
    const calls = drawAt(derived, dCircle, 5000 + NUMBER_FADE_MS);
    expect(calls.some((c) => c.m === 'fillText')).toBe(false);
    expect(calls.some((c) => c.m === 'fill')).toBe(true); // 两层仍在
  });

  it('editor 模式不受影响（数字随物件 700ms 渐隐）', () => {
    const { derived, dCircle } = setup();
    const { ctx, calls } = rec();
    drawDerivedObject({
      ctx, time: 5100, radius: derived.circleRadius, scale: 1, preempt: derived.preempt, fadeIn: 400, mode: 'editor',
      comboColourOf: () => [255, 192, 192] as [number, number, number],
      comboNumberOf: () => 7,
      beatAt: () => ({ time: 0, beatLength: 500 }),
      bodyCache: { get: () => null, invalidate: () => {} },
    } as never, dCircle);
    expect(calls.some((c) => c.m === 'fillText')).toBe(true); // editor 数字 100ms 后仍在
  });
});

// gameplay 滑条头数字：fadeIn 段跟随物件渐显（2026-10-06 修复「数字突然提前全亮」——
// 根因：numberAlpha 公式 clamp01(1 − (t−time)/65) 在 t < time 时恒为 1，绕过了 fadeIn 斜坡）。
describe('gameplay 滑条头数字：fadeIn 跟随物件渐显，不提前全亮', () => {
  function setupSlider() {
    const data = createEmptyBeatmapData();
    data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
    data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 } as never];
    data.hitObjects.push(
      createSlider({
        id: 's1', x: 100, y: 100, time: 5000, spanCount: 1,
        curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 300, y: 100 }], pixelLength: 200,
      } as never),
    );
    const derived = new EditorDerivedState(new EditorBeatmap(data));
    return { derived, dSlider: derived.objects[0] };
  }

  it('fadeIn 斜坡中点（物件 alpha = 0.5）：数字 alpha = 0.5（修复前恒 1 = 提前全亮）', () => {
    const { derived, dSlider } = setupSlider();
    // preempt=1200、fadeIn=400 → 斜坡窗口 [3800, 4200]，t=4000 时物件 alpha = 0.5。
    const calls = drawAt(derived, dSlider, 4000);
    const num = calls.find((c) => c.m === 'fillText')!;
    expect(num).toBeDefined();
    expect(num.alpha).toBeCloseTo(0.5, 6);
  });

  it('fadeIn 斜坡起点（物件 alpha = 0）：数字不画；到点瞬间数字 alpha = 1（65ms 渐隐起点）', () => {
    const { derived, dSlider } = setupSlider();
    const calls = drawAt(derived, dSlider, 3800);
    const num = calls.find((c) => c.m === 'fillText');
    expect(num === undefined || (num.alpha ?? 0) <= 1e-6).toBe(true);
    const atPoint = drawAt(derived, dSlider, 5000);
    const numAt = atPoint.find((c) => c.m === 'fillText')!;
    expect(numAt.alpha).toBeCloseTo(1, 6);
  });
});
