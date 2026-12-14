// 标准 .osu [Editor] Bookmarks：纯本地整数毫秒，对齐 ppy 基础书签（添加、移除最近、前后跳转）。

const MIN_BOOKMARK_TIME = -2147483648;
const MAX_BOOKMARK_TIME = 2147483647;

/** 当前时钟可以带小数，书签落到最近的整数毫秒；不将无效时间钳到谱面边缘。 */
export function normalizeBookmarkTime(time: number): number | null {
  if (!Number.isFinite(time)) return null;
  const rounded = Math.round(time);
  if (rounded < MIN_BOOKMARK_TIME || rounded > MAX_BOOKMARK_TIME) return null;
  return rounded === 0 ? 0 : rounded;
}

/** 返回独立、有序、无重复的标准书签数组；保留旧谱面的合法负时间书签。 */
export function normalizeBookmarks(bookmarks: readonly number[]): number[] {
  const unique = new Set<number>();
  for (const time of bookmarks) {
    const normalized = normalizeBookmarkTime(time);
    if (normalized !== null) unique.add(normalized);
  }
  return [...unique].sort((a, b) => a - b);
}

export function withBookmarkAdded(bookmarks: readonly number[], time: number): number[] {
  return normalizeBookmarks([...bookmarks, time]);
}

export function withBookmarkRemoved(bookmarks: readonly number[], time: number): number[] {
  const target = normalizeBookmarkTime(time);
  return normalizeBookmarks(bookmarks).filter((bookmark) => bookmark !== target);
}

/** 切换当前时刻书签：若该整数毫秒已有书签则移除，否则添加。 */
export function withBookmarkToggled(bookmarks: readonly number[], time: number): { bookmarks: number[]; added: boolean; time: number | null } {
  const target = normalizeBookmarkTime(time);
  const sorted = normalizeBookmarks(bookmarks);
  if (target === null) return { bookmarks: sorted, added: false, time: null };
  if (sorted.includes(target)) {
    return { bookmarks: sorted.filter((bookmark) => bookmark !== target), added: false, time: target };
  }
  return { bookmarks: normalizeBookmarks([...sorted, target]), added: true, time: target };
}

/** 查找距离指定时间最近的书签（等距优先更早的，对齐 ppy Remove Closest Bookmark）。 */
export function closestBookmark(bookmarks: readonly number[], time: number): number | null {
  if (!Number.isFinite(time)) return null;
  const sorted = normalizeBookmarks(bookmarks);
  if (sorted.length === 0) return null;
  let best = sorted[0];
  let bestDist = Math.abs(best - time);
  for (let i = 1; i < sorted.length; i++) {
    const dist = Math.abs(sorted[i] - time);
    if (dist < bestDist) {
      best = sorted[i];
      bestDist = dist;
    }
  }
  return best;
}

/** 移除距离指定时间最近的书签；无书签时原样返回。 */
export function withClosestBookmarkRemoved(bookmarks: readonly number[], time: number): { bookmarks: number[]; removed: number | null } {
  const sorted = normalizeBookmarks(bookmarks);
  const target = closestBookmark(sorted, time);
  if (target === null) return { bookmarks: sorted, removed: null };
  return { bookmarks: sorted.filter((bookmark) => bookmark !== target), removed: target };
}

/** 严格前一个／后一个；到边界不绕回另一端，避免连续跳转突然跨过整曲。 */
export function adjacentBookmark(bookmarks: readonly number[], time: number, direction: -1 | 1): number | null {
  if (!Number.isFinite(time)) return null;
  const sorted = normalizeBookmarks(bookmarks);
  if (direction === 1) return sorted.find((bookmark) => bookmark > time) ?? null;
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (sorted[i] < time) return sorted[i];
  }
  return null;
}
