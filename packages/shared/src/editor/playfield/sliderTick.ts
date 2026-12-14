// 滑条 tick 的出现 / 命中动画（2026-10-08，逐条移植 ppy/osu；纯函数 f(time)）。
//
// - SliderTick.ApplyDefaultsToSelf：tick 有自己的 TimePreempt =
//   (StartTime − SpanStartTime)/2 + offset，首 span offset = 物件 TimePreempt × 0.66f，
//   后续 span offset = 200（stable 的偏移）——所以每个 span 的 tick 各自出现，折返后重新冒出来。
// - DrawableSliderTick.UpdateInitialTransforms（出现起点 = StartTime − TimePreempt）：
//   FadeIn(150) 线性 + Scale 0.5 → 1（600ms OutElasticHalf，带回弹）。
// - 命中 = 到达 tick 自己的时间（SliderInputManager：timeOffset ≥ 0 即判定；tick 时间 = 球心
//   经过 tick 的时刻，两者是同一瞬间；编辑器同样由 autoplay 判定为 Hit）：
//   FadeOut(150, OutQuint) + ScaleTo(当前 Scale × 1.5, 150, Out)，从命中那一刻的 alpha / scale 起算。
// - 外观（DrawableSliderTick 自带默认件，Triangles 皮肤使用）：直径 16（物件直径 128 的 1/8）、
//   白色边框宽 16/4、内部 combo 色 alpha 0.3。

/** ppy DrawableSliderTick.ANIM_DURATION。 */
export const TICK_ANIM_MS = 150;
/** 出现时缩放回弹时长（ANIM_DURATION × 4）。 */
export const TICK_SCALE_IN_MS = TICK_ANIM_MS * 4;
/** tick 外半径 / 物件半径（DEFAULT_TICK_SIZE 16 ÷ OBJECT_DIMENSIONS 128 = 直径比 1/8）。 */
export const TICK_RADIUS_FACTOR = 16 / 128;
/** 命中放大倍数（ScaleTo(Scale × 1.5f)）。 */
const TICK_HIT_SCALE = 1.5;

// osu-framework DefaultEasingFunction 常量。
const ELASTIC_CONST = (2 * Math.PI) / 0.3;
const ELASTIC_CONST2 = 0.3 / 4;
const ELASTIC_OFFSET_HALF = Math.pow(2, -10) * Math.sin((0.5 - ELASTIC_CONST2) * ELASTIC_CONST);

export function outElasticHalf(t: number): number {
  return Math.pow(2, -10 * t) * Math.sin((0.5 * t - ELASTIC_CONST2) * ELASTIC_CONST) + 1 - ELASTIC_OFFSET_HALF * t;
}

function outQuint(t: number): number {
  const u = t - 1;
  return u * u * u * u * u + 1;
}

function outQuad(t: number): number {
  return t * (2 - t);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** ppy SliderTick.TimePreempt（objectPreempt = 物件的 AR 预显时间）。 */
export function sliderTickPreempt(tickTime: number, spanStartTime: number, spanIndex: number, objectPreempt: number): number {
  const offset = spanIndex > 0 ? 200 : objectPreempt * Math.fround(0.66);
  return (tickTime - spanStartTime) / 2 + offset;
}

/** 出现动画（命中前）在 t 时刻的 alpha / scale。 */
function appearState(t: number, appearAt: number): { alpha: number; scale: number } {
  const since = t - appearAt;
  return {
    alpha: clamp01(since / TICK_ANIM_MS),
    scale: 0.5 + 0.5 * outElasticHalf(clamp01(since / TICK_SCALE_IN_MS)),
  };
}

/**
 * tick 在 t 时刻的 alpha / scale（相对 TICK_RADIUS_FACTOR 基础大小）；不可见 → null
 * （出现前、命中动画结束后）。
 */
export function sliderTickStateAt(t: number, tickTime: number, tickPreempt: number): { alpha: number; scale: number } | null {
  const appearAt = tickTime - tickPreempt;
  if (t < appearAt) return null;
  if (t < tickTime) return appearState(t, appearAt);
  const dt = t - tickTime;
  if (dt >= TICK_ANIM_MS) return null;
  const atHit = appearState(tickTime, appearAt);
  const p = dt / TICK_ANIM_MS;
  return {
    alpha: atHit.alpha * (1 - outQuint(p)),
    scale: atHit.scale * (1 + (TICK_HIT_SCALE - 1) * outQuad(p)),
  };
}
