// SliderEventGenerator 移植（纯函数）。
// 语义逐行对照 ppy/osu osu.Game/Rulesets/Objects/SliderEventGenerator.cs（事件序列、
// TAIL_LENIENCY=-36、max_length=100000、minDistanceFromEnd=velocity×10、reversed span 生成后反转、
// legacyLastTick 时间=max(start+duration/2, end−36) 且偶数 span 反转 progress），
// 以及 ppy/osu osu.Game.Rulesets.Osu/Objects/Slider.cs ApplyDefaultsToSelf
// （TickDistance = Velocity × 红线 beatLength 原值 / SliderTickRate，故意保留浮点误差）。

import type { ControlPoints } from '../beatmap/controlPoints';
import type { Slider } from '../beatmap/types';
import { sliderVelocityAt } from './hitObject';

/** ppy SliderEventGenerator.TAIL_LENIENCY。 */
export const TAIL_LENIENCY = -36;

/** ppy SliderEventGenerator 的 max_length（防病态图的宽松上限）。 */
export const MAX_SLIDER_LENGTH = 100000;
/** 单条滑条最多生成的 tick 数（防止超长/超多折返把事件表撑爆）。 */
export const MAX_SLIDER_TICKS = 10000;

export type SliderEventType = 'tick' | 'legacyLastTick' | 'head' | 'tail' | 'repeat';

export interface SliderEvent {
  type: SliderEventType;
  /** 事件时间（ms）。 */
  time: number;
  /** 所属 span 下标（0 起）。 */
  spanIndex: number;
  /** 所属 span 的开始时间。 */
  spanStartTime: number;
  /** 沿滑条路径的进度 [0,1]；reversed span 的 tick 该值不反转（与 ppy 一致）。 */
  pathProgress: number;
}

function generateTicks(
  spanIndex: number,
  spanStartTime: number,
  spanDuration: number,
  reversed: boolean,
  length: number,
  tickDistance: number,
  minDistanceFromEnd: number,
): SliderEvent[] {
  const ticks: SliderEvent[] = [];

  for (let d = tickDistance; d <= length; d += tickDistance) {
    if (d >= length - minDistanceFromEnd) break;

    // 始终从路径起点（而非 span 起点）生成，保证 repeat span 的 tick 与正向逐点对齐。
    const pathProgress = d / length;
    const timeProgress = reversed ? 1 - pathProgress : pathProgress;

    ticks.push({
      type: 'tick',
      spanIndex,
      spanStartTime,
      time: spanStartTime + timeProgress * spanDuration,
      pathProgress,
    });
  }

  return ticks;
}

/**
 * 复刻 SliderEventGenerator.Generate：
 * head → 逐 span（tick* → repeat?）→ legacyLastTick → tail。
 */
export function generateSliderEvents(
  startTime: number,
  spanDuration: number,
  velocity: number,
  tickDistance: number,
  totalDistance: number,
  spanCount: number,
): SliderEvent[] {
  const length = Math.min(MAX_SLIDER_LENGTH, totalDistance);
  tickDistance = Math.min(Math.max(tickDistance, 0), length);
  // 折返很多时按总预算抬高 tick 间距，避免单个滑条生成海量 tick。
  if (tickDistance > 0) {
    const budget = Math.max(1, Math.floor(MAX_SLIDER_TICKS / Math.max(1, spanCount)));
    tickDistance = Math.max(tickDistance, length / budget);
  }

  const minDistanceFromEnd = velocity * 10;

  const events: SliderEvent[] = [
    { type: 'head', spanIndex: 0, spanStartTime: startTime, time: startTime, pathProgress: 0 },
  ];

  for (let span = 0; span < spanCount; span++) {
    const spanStartTime = startTime + span * spanDuration;
    const reversed = span % 2 === 1;

    if (tickDistance !== 0) {
      let ticks = generateTicks(span, spanStartTime, spanDuration, reversed, length, tickDistance, minDistanceFromEnd);
      // repeat span 的 tick 按生成顺序是时间倒序，反转回升序。
      if (reversed) ticks = ticks.reverse();
      events.push(...ticks);
    }

    if (span < spanCount - 1) {
      events.push({
        type: 'repeat',
        spanIndex: span,
        spanStartTime: startTime + span * spanDuration,
        time: spanStartTime + spanDuration,
        pathProgress: (span + 1) % 2,
      });
    }
  }

  const totalDuration = spanCount * spanDuration;

  const finalSpanIndex = spanCount - 1;
  const finalSpanStartTime = startTime + finalSpanIndex * spanDuration;

  // finalSpanStartTime + spanDuration ≈ startTime + totalDuration；分开写以匹配 stable 的浮点精度。
  const legacyLastTickTime = Math.max(startTime + totalDuration / 2, finalSpanStartTime + spanDuration + TAIL_LENIENCY);
  let legacyLastTickProgress = (legacyLastTickTime - finalSpanStartTime) / spanDuration;

  if (spanCount % 2 === 0) legacyLastTickProgress = 1 - legacyLastTickProgress;

  events.push({
    type: 'legacyLastTick',
    spanIndex: finalSpanIndex,
    spanStartTime: finalSpanStartTime,
    time: legacyLastTickTime,
    pathProgress: legacyLastTickProgress,
  });

  events.push({
    type: 'tail',
    spanIndex: finalSpanIndex,
    spanStartTime: startTime + (spanCount - 1) * spanDuration,
    time: startTime + totalDuration,
    pathProgress: spanCount % 2,
  });

  return events;
}

export interface SliderEventContext {
  controlPoints: ControlPoints;
  sliderMultiplier: number;
  sliderTickRate: number;
}

/**
 * Slider.cs：scoringDistance = Velocity × timingPoint.BeatLength（红线原值，
 * 故意不做 BASE_SCORING_DISTANCE×SM 化简以保留 stable 浮点误差），TickDistance = scoringDistance / tickRate。
 */
export function sliderTickDistance(
  time: number,
  sliderMultiplier: number,
  sliderTickRate: number,
  controlPoints: ControlPoints,
): number {
  const velocity = sliderVelocityAt(time, sliderMultiplier, controlPoints);
  const scoringDistance = velocity * controlPoints.timingPointAt(time).beatLength;
  return scoringDistance / sliderTickRate;
}

/** 从编辑器 Slider 物件生成全部事件；pathDistance 为 Phase 3 路径几何（截短/延长后总长）。 */
export function generateSliderEventsFor(slider: Slider, pathDistance: number, ctx: SliderEventContext): SliderEvent[] {
  const velocity = sliderVelocityAt(slider.time, ctx.sliderMultiplier, ctx.controlPoints);
  const spanDuration = pathDistance / velocity;
  const tickDistance = sliderTickDistance(slider.time, ctx.sliderMultiplier, ctx.sliderTickRate, ctx.controlPoints);
  return generateSliderEvents(slider.time, spanDuration, velocity, tickDistance, pathDistance, slider.spanCount);
}
