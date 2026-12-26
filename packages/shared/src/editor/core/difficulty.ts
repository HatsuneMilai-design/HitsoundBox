// AR/CS/OD/HP 公式与解码 clamp 规则。
// 语义逐行对照 ppy/osu：osu.Game/Beatmaps/IBeatmapDifficultyInfo.cs（分段映射）、
// osu.Game.Rulesets.Osu/Objects/OsuHitObject.cs（PREEMPT_RANGE、OBJECT_RADIUS、TimeFadeIn）、
// osu.Game.Rulesets/Objects/Legacy/LegacyRulesetExtensions.cs（CS→scale，fudge=1.00041）、
// osu.Game.Rulesets/Osu/Scoring/OsuHitWindows.cs（OD→判定窗）、
// osu.Game/Beatmaps/Formats/LegacyBeatmapDecoder.cs（applyDifficultyRestrictions）。

/** 圆圈半径基准值（ppy OsuHitObject.OBJECT_RADIUS）。 */
export const OBJECT_RADIUS = 64;

/** CS→scale 的历史修正系数（stable 宽屏取整误差补偿）。 */
export const CS_FUDGE = 1.00041;

export const PREEMPT_MIN = 450;
export const PREEMPT_MID = 1200;
export const PREEMPT_MAX = 1800;

/** miss 判定窗与 OD 无关，恒为 400ms。 */
export const MISS_WINDOW = 400;

/** 单值难度映射 [0,10] → [-1,1]。 */
export function difficultyRange(d: number): number {
  return (d - 5) / 5;
}

/** 三段分段映射：d=0→min，d=5→mid，d=10→max，两段各自线性。 */
export function difficultyRangeMapped(d: number, min: number, mid: number, max: number): number {
  if (d > 5) return mid + (max - mid) * difficultyRange(d);
  if (d < 5) return mid + (mid - min) * difficultyRange(d);
  return mid;
}

/** 分段映射后按 C# `(int)` 语义向零截断（ppy DifficultyRangeInt）。 */
export function difficultyRangeInt(d: number, min: number, mid: number, max: number): number {
  return Math.trunc(difficultyRangeMapped(d, min, mid, max));
}

/** AR → 物件提前出现时间（ms），取整后返回。 */
export function approachPreempt(ar: number): number {
  return difficultyRangeInt(ar, PREEMPT_MAX, PREEMPT_MID, PREEMPT_MIN);
}

/** preempt → 淡入时长：400 * min(1, preempt / 450)。 */
export function approachFadeIn(preempt: number): number {
  return 400 * Math.min(1, preempt / PREEMPT_MIN);
}

/**
 * CS → 圆圈缩放。复刻 ppy 的 float 精度路径：
 * (float)(1 - 0.7 * dr) / 2 * (float)1.00041。
 */
export function circleScale(cs: number): number {
  const base = Math.fround(1 - 0.7 * difficultyRange(cs));
  return Math.fround((base / 2) * Math.fround(CS_FUDGE));
}

/** CS → 圆圈半径（osu!px），ppy Radius = OBJECT_RADIUS * Scale（float 乘积）。 */
export function circleRadius(cs: number): number {
  return Math.fround(OBJECT_RADIUS * circleScale(cs));
}

export interface OsuHitWindows {
  /** 300 判定窗。 */
  great: number;
  /** 100 判定窗。 */
  ok: number;
  /** 50 判定窗。 */
  meh: number;
  /** miss 窗，恒 400。 */
  miss: number;
}

/** OD → 判定窗：floor(分段映射) − 0.5。 */
export function hitWindows(od: number): OsuHitWindows {
  return {
    great: Math.floor(difficultyRangeMapped(od, 80, 50, 20)) - 0.5,
    ok: Math.floor(difficultyRangeMapped(od, 140, 100, 60)) - 0.5,
    meh: Math.floor(difficultyRangeMapped(od, 200, 150, 100)) - 0.5,
    miss: MISS_WINDOW,
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** HP/CS/OD/AR 的解码 clamp 区间 [0, 10]。 */
export function clampDifficultyValue(v: number): number {
  return clamp(v, 0, 10);
}

export function clampSliderMultiplier(v: number): number {
  return clamp(v, 0.4, 3.6);
}

export function clampSliderTickRate(v: number): number {
  return clamp(v, 0.5, 8);
}

export interface DifficultyFields {
  hp: number;
  cs: number;
  od: number;
  ar: number;
  sliderMultiplier: number;
  sliderTickRate: number;
}

export const DIFFICULTY_FIELD_KEYS = [
  'hp',
  'cs',
  'od',
  'ar',
  'sliderMultiplier',
  'sliderTickRate',
] as const;

export const DEFAULT_DIFFICULTY_FIELDS: DifficultyFields = {
  hp: 5,
  cs: 5,
  od: 5,
  ar: 5,
  sliderMultiplier: 1.4,
  sliderTickRate: 1,
};

export const DIFFICULTY_CLAMPS: Record<keyof DifficultyFields, (v: number) => number> = {
  hp: clampDifficultyValue,
  cs: clampDifficultyValue,
  od: clampDifficultyValue,
  ar: clampDifficultyValue,
  sliderMultiplier: clampSliderMultiplier,
  sliderTickRate: clampSliderTickRate,
};

export function clampDifficultyField<K extends keyof DifficultyFields>(key: K, value: number): number {
  return DIFFICULTY_CLAMPS[key](value);
}

export function normalizeDifficultyPatch<T extends DifficultyFields>(
  base: T,
  patch: Partial<Record<keyof DifficultyFields, unknown>>,
): T {
  const next = { ...base };
  for (const key of DIFFICULTY_FIELD_KEYS) {
    const val = patch[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      next[key] = DIFFICULTY_CLAMPS[key](val);
    }
  }
  return next;
}
