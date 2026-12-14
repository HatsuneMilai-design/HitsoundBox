// 滑条 tick 动画（2026-10-08，逐条对照 ppy/osu）：
// - SliderTick.ApplyDefaultsToSelf：TimePreempt = (StartTime − SpanStartTime)/2 + offset
//   （首 span offset = 物件 TimePreempt × 0.66f；后续 span offset = 200）；
// - DrawableSliderTick：出现 = FadeIn(150) + Scale 0.5→1（600ms OutElasticHalf）；
//   命中（到 tick 时间，= 球心经过 tick；编辑器也走 autoplay 判定）= FadeOut(150, OutQuint) +
//   ScaleTo(×1.5, 150, Out)；外观 = 16/128 物件直径的白边圆（边宽 = 直径/4）+ combo 色 0.3 填充。
// - 所属滑条整体在 endTime 后 240ms 淡出（DrawableSlider fade_out_time），tick 一并乘上。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState, type DerivedObject } from '@/editor/playfield/derivedState';
import { drawDerivedObject, type DrawParams, type RenderMode } from '@/editor/playfield/objectRenderer';
import type { SliderBodyCache } from '@/editor/playfield/sliderBody';
import {
  outElasticHalf,
  sliderTickPreempt,
  sliderTickStateAt,
  TICK_ANIM_MS,
  TICK_RADIUS_FACTOR,
} from '@/editor/playfield/sliderTick';

describe('sliderTickPreempt（ppy SliderTick.ApplyDefaultsToSelf）', () => {
  it('首 span：(t − spanStart)/2 + preempt × 0.66f', () => {
    expect(sliderTickPreempt(2500, 2000, 0, 1200)).toBeCloseTo(250 + 1200 * Math.fround(0.66), 9);
  });

  it('后续 span：(t − spanStart)/2 + 200（stable 的偏移）', () => {
    expect(sliderTickPreempt(3000, 2700, 1, 1200)).toBe(150 + 200);
    expect(sliderTickPreempt(3000, 2700, 3, 450)).toBe(150 + 200);
  });
});

describe('outElasticHalf（osu-framework DefaultEasingFunction）', () => {
  it('端点 0 → 0、1 → 1；中途回弹超过 1', () => {
    expect(outElasticHalf(0)).toBeCloseTo(0, 9);
    expect(outElasticHalf(1)).toBeCloseTo(1, 9);
    let max = 0;
    for (let i = 0; i <= 100; i++) max = Math.max(max, outElasticHalf(i / 100));
    expect(max).toBeGreaterThan(1.05);
  });
});

describe('sliderTickStateAt（DrawableSliderTick 变换）', () => {
  const tickTime = 2500;
  const preempt = 1000; // 出现起点 1500

  it('出现前不可见', () => {
    expect(sliderTickStateAt(1499, tickTime, preempt)).toBeNull();
  });

  it('出现：150ms 线性淡入；缩放 0.5 → 1（600ms OutElasticHalf）', () => {
    const start = sliderTickStateAt(1500, tickTime, preempt)!;
    expect(start.alpha).toBe(0);
    expect(start.scale).toBeCloseTo(0.5, 9);
    const mid = sliderTickStateAt(1575, tickTime, preempt)!;
    expect(mid.alpha).toBeCloseTo(0.5, 9);
    expect(mid.scale).toBeCloseTo(0.5 + 0.5 * outElasticHalf(75 / 600), 9);
    expect(sliderTickStateAt(1650, tickTime, preempt)!.alpha).toBe(1);
    const settled = sliderTickStateAt(2100, tickTime, preempt)!;
    expect(settled.scale).toBeCloseTo(1, 9);
    expect(settled.alpha).toBe(1);
  });

  it('到 tick 时间（球心经过）起命中动画：150ms OutQuint 淡出 + ×1.5 OutQuad 放大', () => {
    const atHit = sliderTickStateAt(tickTime, tickTime, preempt)!;
    expect(atHit.alpha).toBe(1);
    expect(atHit.scale).toBeCloseTo(1, 9);
    const half = sliderTickStateAt(tickTime + 75, tickTime, preempt)!;
    expect(half.alpha).toBeCloseTo(1 - (1 - Math.pow(0.5, 5)), 9); // OutQuint(0.5) = 0.96875
    expect(half.scale).toBeCloseTo(1 + 0.5 * 0.75, 9); // OutQuad(0.5) = 0.75
    expect(sliderTickStateAt(tickTime + TICK_ANIM_MS, tickTime, preempt)).toBeNull();
  });

  it('命中时出现动画尚未结束：从当时的 alpha / scale 起算（ScaleTo(Scale × 1.5)）', () => {
    const shortPreempt = 100; // 出现起点 2400：到 2500 时 alpha 0.667、缩放仍在回弹中
    const pre = sliderTickStateAt(tickTime - 1e-9, tickTime, shortPreempt)!;
    const hit = sliderTickStateAt(tickTime + 75, tickTime, shortPreempt)!;
    expect(hit.alpha).toBeCloseTo(pre.alpha * Math.pow(0.5, 5), 6);
    expect(hit.scale).toBeCloseTo(pre.scale * 1.375, 6);
  });
});

// ---------------------------------------------------------------------------
// 绘制：每个 tick 各自出现 / 命中消失；折返 span 的 tick 重新出现
// ---------------------------------------------------------------------------

interface Call {
  m: string;
  args: number[];
  fillStyle?: string;
  strokeStyle?: string;
  lineWidth?: number;
  alpha?: number;
}

function recordingCtx() {
  const calls: Call[] = [];
  const ctx = {
    calls,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    beginPath: () => calls.push({ m: 'beginPath', args: [] }),
    closePath: () => {},
    arc: (...args: number[]) => calls.push({ m: 'arc', args }),
    fill: () => calls.push({ m: 'fill', args: [], fillStyle: ctx.fillStyle, alpha: ctx.globalAlpha }),
    stroke: () => calls.push({ m: 'stroke', args: [], strokeStyle: ctx.strokeStyle, lineWidth: ctx.lineWidth, alpha: ctx.globalAlpha }),
    fillText: () => {},
    drawImage: () => calls.push({ m: 'drawImage', args: [] }),
    moveTo: () => {},
    lineTo: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
  };
  return ctx;
}

const redLine: TimingPointRow = {
  time: 0,
  beatLength: 500,
  meter: 4,
  sampleSet: 'normal',
  sampleIndex: 0,
  volume: 100,
  uninherited: true,
  effects: 0,
};

/** 折返滑条：2000 起、span 714.29ms、tick 距离 140px → 每个 span 一个 tick（同在 x=240）。 */
function setup() {
  const data = createEmptyBeatmapData();
  data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
  data.timingPoints = [redLine];
  data.hitObjects.push(
    createSlider({
      id: 's1',
      x: 100,
      y: 100,
      time: 2000,
      spanCount: 2,
      curvePoints: [
        { x: 100, y: 100, type: 'L' },
        { x: 300, y: 100 },
      ],
      pixelLength: 200,
    }),
  );
  const derived = new EditorDerivedState(new EditorBeatmap(data));
  return { derived, d: derived.objects[0] };
}

const bodyCache = {
  get: () => ({ canvas: {} as HTMLCanvasElement, minX: 0, minY: 0, width: 10, height: 10 }),
  invalidate: () => {},
} as unknown as SliderBodyCache;

function render(derived: EditorDerivedState, d: DerivedObject, time: number, mode: RenderMode) {
  const ctx = recordingCtx();
  const params: DrawParams = {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    time,
    preempt: derived.preempt,
    fadeIn: derived.fadeIn,
    radius: derived.circleRadius,
    scale: derived.circleScale,
    bodyCache,
    comboColourOf: () => [255, 192, 0],
    comboNumberOf: () => 1,
    mode,
  };
  drawDerivedObject(params, d);
  return ctx.calls;
}

/** tick 绘制 = 中心在 tick 位置（x≈240）的小圆（< 0.3R）。返回各个 tick 的外半径。 */
function tickRadii(calls: Call[], radius: number): number[] {
  return calls
    .filter((c) => c.m === 'arc' && Math.abs(c.args[0] - 240) < 1 && c.args[2] < radius * 0.3)
    .map((c) => c.args[2]);
}

describe('drawSlider：tick 跟 ppy 一样逐个出现 / 命中消失（两模式相同）', () => {
  const { derived, d } = setup();
  const ticks = d.events!.filter((e) => e.type === 'tick');
  const R = derived.circleRadius;

  it('fixture：两个 span 各一个 tick（同一位置）', () => {
    expect(ticks).toHaveLength(2);
    expect(ticks[0].spanIndex).toBe(0);
    expect(ticks[1].spanIndex).toBe(1);
  });

  for (const mode of ['gameplay', 'editor'] as const) {
    it(`${mode}：首 span tick 在自身出现时刻前不画，出现后画白边圆 + combo 0.3 填充`, () => {
      const appear0 = ticks[0].time - sliderTickPreempt(ticks[0].time, ticks[0].spanStartTime, 0, derived.preempt);
      expect(tickRadii(render(derived, d, appear0 - 1, mode), R)).toHaveLength(0);

      const t = appear0 + 700; // 已淡入完、回弹已结束
      const calls = render(derived, d, t, mode);
      const fills = calls.filter((c) => c.m === 'fill' && c.fillStyle === 'rgba(255,192,0,0.3)');
      expect(fills).toHaveLength(1);
      const ring = calls.find((c) => c.m === 'stroke' && c.strokeStyle === '#ffffff');
      expect(ring).toBeDefined();
      const r = R * TICK_RADIUS_FACTOR;
      expect(ring!.lineWidth).toBeCloseTo(r / 2, 6); // 边宽 = 直径 / 4
      expect(Math.max(...tickRadii(calls, R))).toBeCloseTo(r, 6);
    });

    it(`${mode}：球经过 tick（到 tick 时间）起 150ms 放大淡出，之后消失；折返 span 的 tick 再出现`, () => {
      const [t0, t1] = ticks;
      /** 画出来的 tick 个数（每个 tick 一笔 combo 0.3 填充）。 */
      const tickCount = (t: number) =>
        render(derived, d, t, mode).filter((c) => c.m === 'fill' && c.fillStyle === 'rgba(255,192,0,0.3)').length;
      // 命中动画中：放大（> 基础半径）；返程 tick 尚未出现
      const during = tickRadii(render(derived, d, t0.time + 75, mode), R);
      expect(Math.max(...during)).toBeGreaterThan(R * TICK_RADIUS_FACTOR * 1.3);
      expect(tickCount(t0.time + 75)).toBe(1);
      // 返程 tick 按自己的 preempt（含 200ms 偏移）提前出现——此刻首个 tick 的消失动画还没放完，短暂并存
      const appear1 = t1.time - sliderTickPreempt(t1.time, t1.spanStartTime, 1, derived.preempt);
      expect(appear1).toBeLessThan(t0.time + TICK_ANIM_MS);
      expect(tickCount(appear1 - 1)).toBe(1); // 只有正在消失的首个 tick
      expect(tickCount(t0.time + TICK_ANIM_MS + 1)).toBe(1); // 首个已消失，返程 tick 在
      // 返程经过后再次消失
      expect(tickCount(t1.time + TICK_ANIM_MS + 1)).toBe(0);
    });
  }
});
