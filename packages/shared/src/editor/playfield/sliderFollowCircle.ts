import type { SliderEvent } from '../objects/sliderEvents';

// osu!lazer ArgonFollowCircle，固定参考提交；只移植预览 autoplay 持续按住时的动画。
// https://github.com/ppy/osu/blob/77df204df2e217cdbf884cf4ce9aaa442ce21e07/osu.Game.Rulesets.Osu/Skinning/Argon/ArgonFollowCircle.cs
// 起点按住、tick/repeat 脉动、父滑条真正结束时松开；不用提前 36ms 的 legacyLastTick。
export const FOLLOW_CIRCLE_BASE_SCALE = 2.4;
export const FOLLOW_CIRCLE_PRESS_MS = 300;
export const FOLLOW_CIRCLE_PULSE_SCALE = 1.08;
export const FOLLOW_CIRCLE_PULSE_GATE = 0.98;
export const FOLLOW_CIRCLE_PULSE_UP_MS = 40;
export const FOLLOW_CIRCLE_PULSE_DOWN_MS = 200;
export const FOLLOW_CIRCLE_RELEASE_SCALE_MS = 300;
export const FOLLOW_CIRCLE_RELEASE_ALPHA_MS = 150;

export type SliderFollowEvent = Pick<SliderEvent, 'type' | 'time'>;
export interface SliderFollowCircleState { alpha: number; scale: number }

const NO_EVENTS: readonly SliderFollowEvent[] = [];

/** osu-framework Easing.OutQuint，规范输入限定到 [0,1]。 */
function outQuint(progress: number): number {
  const clamped = Math.max(0, Math.min(1, progress));
  return 1 - (1 - clamped) ** 5;
}

/** 最后一次脉动会打断之前的缩放；其淡入／淡出均从实际当时值连续起算。 */
function heldScaleAt(time: number, startTime: number, pulseTime: number | null, pulseFromScale: number): number {
  if (pulseTime === null) return 1 + (FOLLOW_CIRCLE_BASE_SCALE - 1) * outQuint((time - startTime) / FOLLOW_CIRCLE_PRESS_MS);
  const sincePulse = time - pulseTime;
  const peak = FOLLOW_CIRCLE_BASE_SCALE * FOLLOW_CIRCLE_PULSE_SCALE;
  if (sincePulse < FOLLOW_CIRCLE_PULSE_UP_MS) {
    return pulseFromScale + (peak - pulseFromScale) * outQuint(sincePulse / FOLLOW_CIRCLE_PULSE_UP_MS);
  }
  return peak + (FOLLOW_CIRCLE_BASE_SCALE - peak) * outQuint(
    (sincePulse - FOLLOW_CIRCLE_PULSE_UP_MS) / FOLLOW_CIRCLE_PULSE_DOWN_MS,
  );
}

/**
 * 给定时刻的跟随圈动画，无持久播放状态，暂停／向后跳转与顺序播放一致。
 * events 直接接受派生事件表；其中 tick/repeat 须按时间升序（现有生成器的顺序）。
 * 头／尾／legacyLastTick 不触发脉动。结束缩放与透明度同时起算，透明度先结束。
 */
export function sliderFollowCircleStateAt(
  time: number,
  startTime: number,
  endTime: number,
  events: readonly SliderFollowEvent[] = NO_EVENTS,
): SliderFollowCircleState | null {
  if (!Number.isFinite(time) || !Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) return null;
  if (time < startTime || time >= endTime + FOLLOW_CIRCLE_RELEASE_ALPHA_MS) return null;
  const heldUntil = Math.min(time, endTime);
  let pulseTime: number | null = null;
  let pulseFromScale = 1;
  for (const event of events) {
    if (event.type !== 'tick' && event.type !== 'repeat') continue;
    if (!Number.isFinite(event.time) || event.time < startTime || event.time > endTime) continue;
    if (event.time > heldUntil) break;
    const scale = heldScaleAt(event.time, startTime, pulseTime, pulseFromScale);
    if (scale >= FOLLOW_CIRCLE_BASE_SCALE * FOLLOW_CIRCLE_PULSE_GATE) {
      pulseTime = event.time;
      pulseFromScale = scale;
    }
  }
  const heldScale = heldScaleAt(heldUntil, startTime, pulseTime, pulseFromScale);
  const heldAlpha = outQuint((heldUntil - startTime) / FOLLOW_CIRCLE_PRESS_MS);
  if (time < endTime) return { alpha: heldAlpha, scale: heldScale };
  const sinceEnd = time - endTime;
  return {
    alpha: heldAlpha * (1 - outQuint(sinceEnd / FOLLOW_CIRCLE_RELEASE_ALPHA_MS)),
    scale: heldScale + (1 - heldScale) * outQuint(sinceEnd / FOLLOW_CIRCLE_RELEASE_SCALE_MS),
  };
}

/**
 * 球／跟随圈共用的路径进度：端点按 span 奇偶折返，结束后固定在最终落点。
 * 零时长在到点时直接采用最终落点；无效值返回起点，绝不产生 NaN 坐标。
 */
export function sliderPathProgressAt(time: number, startTime: number, endTime: number, spanCount: number): number {
  if (!Number.isFinite(time) || !Number.isFinite(startTime) || !Number.isFinite(endTime) ||
      !Number.isInteger(spanCount) || spanCount < 1) return 0;
  if (endTime < startTime || !Number.isFinite(endTime - startTime)) return 0;
  if (time < startTime) return 0;
  if (endTime === startTime || time >= endTime) return spanCount % 2;
  const spanProgress = Math.max(0, Math.min(spanCount, (time - startTime) / (endTime - startTime) * spanCount));
  const spanIndex = Math.min(Math.floor(spanProgress), spanCount - 1);
  const local = spanProgress - spanIndex;
  return spanIndex % 2 ? 1 - local : local;
}
