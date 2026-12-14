// Port of ppy/osu DrawableSliderRepeat, LegacyReverseArrow and DefaultReverseArrow
// at 77df204df2e217cdbf884cf4ce9aaa442ce21e07 (MIT). See the reference audit.
export const SLIDER_REPEAT_FADE_MS = 150;
export const SLIDER_REPEAT_ANIMATION_MS = 300;

export interface LegacyRepeatMemory { rotation: number }
export interface SliderRepeatParams {
  time: number;
  sliderTime: number;
  repeatTime: number;
  repeatIndex: number;
  spanDuration: number;
  preempt: number;
  style: 'legacy' | 'default';
  legacyVersion?: number;
  /** The current site draws the full slider body, corresponding to snaking off. */
  snakingIn?: boolean;
  result?: 'hit' | 'miss' | 'idle';
  /** Legacy <=1 retains the last drawn idle rotation after a hit, as lazer does. */
  memory?: LegacyRepeatMemory;
}
export interface SliderRepeatState { alpha: number; scale: number; rotation: number }
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
// osu-framework Easing.Out is OutQuad. Pulse interpolation deliberately isn't
// clamped: DefaultReverseArrow also extrapolates during the last 15ms of its loop.
const easeOut = (value: number) => value * (2 - value);

export function sliderRepeatStateAt(p: SliderRepeatParams): SliderRepeatState {
  const invisible = { alpha: 0, scale: 1, rotation: p.memory?.rotation ?? 0 };
  if (![p.time, p.sliderTime, p.repeatTime, p.spanDuration, p.preempt].every(Number.isFinite) || p.spanDuration <= 0) return invisible;
  const timePreempt = p.repeatIndex === 0 ? p.preempt + p.spanDuration : 2 * p.spanDuration;
  const animationStart = p.repeatTime - timePreempt;
  if (p.time < animationStart) return invisible;
  const fadeStart = animationStart + (p.snakingIn && p.repeatIndex === 0 ? p.preempt / 3 : 0);
  const fadeDuration = p.repeatIndex === 0 ? SLIDER_REPEAT_FADE_MS : Math.min(p.spanDuration, SLIDER_REPEAT_FADE_MS);
  const sinceHit = p.time - p.repeatTime;
  const result = p.result ?? 'hit';
  if (sinceHit >= 0 && result === 'hit') {
    const progress = easeOut(clamp01(sinceHit / Math.min(SLIDER_REPEAT_ANIMATION_MS, p.spanDuration)));
    return { alpha: 1 - progress, scale: 1 + (p.style === 'legacy' ? .4 : .5) * progress,
      rotation: p.style === 'legacy' && (p.legacyVersion ?? 2.7) <= 1 ? p.memory?.rotation ?? 0 : 0 };
  }

  const loop = ((p.time - animationStart) % SLIDER_REPEAT_ANIMATION_MS + SLIDER_REPEAT_ANIMATION_MS) % SLIDER_REPEAT_ANIMATION_MS;
  let scale: number, rotation = 0;
  if (p.style === 'legacy') {
    if ((p.legacyVersion ?? 2.7) <= 1) {
      scale = 1.3 - .3 * loop / 300;
      rotation = (5.625 - 11.25 * loop / 300) * Math.PI / 180;
      if (p.memory) p.memory.rotation = rotation;
    } else scale = 1.3 - .3 * easeOut(loop / 300);
  } else scale = loop < 35 ? 1 + .3 * easeOut(loop / 35) : 1.3 - .3 * easeOut((loop - 35) / 250);
  let alpha = clamp01((p.time - fadeStart) / fadeDuration);
  if (sinceHit >= 0 && result === 'miss') alpha *= 1 - clamp01(sinceHit / Math.min(SLIDER_REPEAT_ANIMATION_MS, p.spanDuration));
  // Idle transforms start at judgement time and delay another TimePreempt.
  if (result === 'idle' && p.time >= p.repeatTime + timePreempt) alpha = 0;
  return { alpha, scale, rotation };
}
