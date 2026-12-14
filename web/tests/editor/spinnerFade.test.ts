// 转盘（spinner）消失时间两模式统一继承 HIT_FADE(240ms)。
import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createSpinner } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { drawDerivedObject, HIT_FADE } from '@/editor/playfield/objectRenderer';

interface Call { m: string }
function rec() {
  const calls: Call[] = [];
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get: (t, k) => {
      if (k === 'calls') return calls;
      return (...args: unknown[]) => { calls.push({ m: String(k) }); void args; };
    },
    set: () => true,
  });
  return { ctx, calls };
}

function setup() {
  const data = createEmptyBeatmapData();
  data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
  data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 } as never];
  data.hitObjects.push(createSpinner({ id: 'sp1', time: 5000, endTime: 6000 } as never));
  const derived = new EditorDerivedState(new EditorBeatmap(data));
  return { derived, dSpinner: derived.objects[0] };
}

function drawAt(derived: EditorDerivedState, d: (typeof derived.objects)[number], t: number, mode: 'editor' | 'gameplay') {
  const { ctx, calls } = rec();
  drawDerivedObject({
    ctx, time: t, radius: derived.circleRadius, scale: 1, preempt: derived.preempt, fadeIn: 400, mode,
    comboColourOf: () => [255, 192, 192] as [number, number, number],
    comboNumberOf: () => 1,
    beatAt: () => ({ time: 0, beatLength: 500 }),
    bodyCache: { get: () => null, invalidate: () => {} },
  } as never, d);
  return calls.length;
}

describe('转盘消失时间两模式统一 240ms', () => {
  for (const mode of ['editor', 'gameplay'] as const) {
    it(`${mode}：endTime 起 240ms 渐隐、endTime+240 消失`, () => {
      const { derived, dSpinner } = setup();
      expect(drawAt(derived, dSpinner, 4999, mode)).toBeGreaterThan(0); // 到达前可见
      expect(drawAt(derived, dSpinner, 5999, mode)).toBeGreaterThan(0); // 区间内可见
      expect(drawAt(derived, dSpinner, 6000, mode)).toBeGreaterThan(0); // endTime 起渐隐
      expect(drawAt(derived, dSpinner, 6000 + HIT_FADE / 2, mode)).toBeGreaterThan(0); // 渐隐中
      expect(drawAt(derived, dSpinner, 6000 + HIT_FADE, mode)).toBe(0); // 240 端点消失
      expect(drawAt(derived, dSpinner, 6000 + HIT_FADE + 100, mode)).toBe(0);
    });
  }
});
