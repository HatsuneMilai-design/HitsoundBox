// 整曲预览条比例映射（纯函数）：x ↔ time/trackLength。
// 布局整改 §3：预览条 = 全曲波形概览，点击/拖动按位置比例 seek。
// 有效长度 = max(轨长, 内容长度)（无音轨时按内容长度）；零长度/非法输入防御（不可交互）。

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

/** 预览条有效长度（ms）：轨长、物件和标准书签取最晚时间；负值/非法按 0。 */
export function resolveOverviewLength(trackDurationMs: number, contentEndMs: number, bookmarks: readonly number[] = []): number {
  const track = Number.isFinite(trackDurationMs) ? Math.max(0, trackDurationMs) : 0;
  const content = Number.isFinite(contentEndMs) ? Math.max(0, contentEndMs) : 0;
  let length = Math.max(track, content);
  for (const time of bookmarks) if (Number.isFinite(time)) length = Math.max(length, time);
  return length;
}

/** 像素 → 时间（ms）：越界 clamp 到 [0, length]；length/width ≤ 0 → 0。 */
export function overviewXToTime(x: number, lengthMs: number, widthPx: number): number {
  if (!(lengthMs > 0) || !(widthPx > 0)) return 0;
  if (!Number.isFinite(x)) return 0;
  return clamp01(x / widthPx) * lengthMs;
}

/** 时间 → 像素：越界 clamp 到 [0, width]；length/width ≤ 0 → 0。 */
export function overviewTimeToX(time: number, lengthMs: number, widthPx: number): number {
  if (!(lengthMs > 0) || !(widthPx > 0)) return 0;
  if (!Number.isFinite(time)) return 0;
  return clamp01(time / lengthMs) * widthPx;
}
