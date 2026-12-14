// editor 模式滑条头数字：到达头节奏点立即消失（多折返场景；圆圈物件数字行为不变）。
import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { drawDerivedObject } from '@/editor/playfield/objectRenderer';

interface Call { m: string; args: unknown[] }
function rec() {
  const calls: Call[] = [];
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get: (t, k) => {
      if (k === 'calls') return calls;
      return (...args: unknown[]) => { calls.push({ m: String(k), args }); };
    },
    set: () => true,
  });
  return { ctx, calls };
}

function setup() {
  const data = createEmptyBeatmapData();
  data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
  data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 } as never];
  const slider = createSlider({
    id: 's1', x: 100, y: 100, time: 5000, spanCount: 3,
    curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 300, y: 100 }], pixelLength: 200,
  } as never);
  const circle = createCircle({ id: 'c1', x: 400, y: 100, time: 5000 } as never);
  data.hitObjects.push(slider, circle);
  const derived = new EditorDerivedState(new EditorBeatmap(data));
  return { derived, dSlider: derived.objects[0], dCircle: derived.objects[1] };
}

function drawAt(derived: EditorDerivedState, d: (typeof derived.objects)[number], t: number) {
  const { ctx, calls } = rec();
  drawDerivedObject({
    ctx, time: t, radius: derived.circleRadius, scale: 1, preempt: derived.preempt, fadeIn: 400, mode: 'editor',
    comboColourOf: () => [255, 192, 192] as [number, number, number],
    comboNumberOf: () => 5,
    beatAt: () => ({ time: 0, beatLength: 500 }),
    bodyCache: { get: () => null, invalidate: () => {} },
  } as never, d);
  return calls.filter((c) => c.m === 'fillText').length;
}

describe('editor 滑条头数字：随头圈白化渐隐一起缓慢消失（头 = 普通圆圈物件）', () => {
  it('头节奏点前画数字；白化渐隐中数字仍在；700ms 后随头圈消失（多折返）', () => {
    const { derived, dSlider } = setup();
    expect(drawAt(derived, dSlider, 4999)).toBe(1); // 前 1ms：数字在
    expect(drawAt(derived, dSlider, 5000)).toBe(1); // 到点进入白化渐隐：数字随头圈保留
    expect(drawAt(derived, dSlider, 5350)).toBe(1); // 渐隐中（alpha≈0.5）：数字随头圈仍在
    expect(drawAt(derived, dSlider, 5701)).toBe(0); // 700ms 后随头圈一起消失
  });

  it('圆圈物件数字行为不变（到达后随物件 700ms 渐隐仍存在）', () => {
    const { derived, dCircle } = setup();
    expect(drawAt(derived, dCircle, 4999)).toBe(1);
    expect(drawAt(derived, dCircle, 5350)).toBe(1); // 圆圈数字仍保留（白底深字）
    expect(drawAt(derived, dCircle, 5701)).toBe(0); // 700ms 后随物件消失
  });
});
