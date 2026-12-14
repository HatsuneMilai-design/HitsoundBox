export interface SliderFillRange {
  startPct: number;
  endPct: number;
}

/** 计算滑块轨道填充区间；支持从 0 起步的单向轨道与 min < 0 < max 的双向零点轨道。 */
export function computeSliderFill(
  value: number,
  min = 0,
  max = 100,
  bipolar = true,
): SliderFillRange {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    return { startPct: 0, endPct: 0 };
  }
  const clamped = Number.isNaN(value) ? min : Math.min(max, Math.max(min, value));
  // Scale before subtraction if opposite endpoints overflow.
  const scale = Number.isFinite(max - min) ? 1 : 2;
  const span = max / scale - min / scale;
  const position = ((clamped / scale - min / scale) / span) * 100;
  const origin = bipolar && min < 0 && max > 0 ? (-min / scale / span) * 100 : 0;
  return {
    startPct: Math.min(origin, position),
    endPct: Math.max(origin, position),
  };
}

export type PaginationToken = number | 'ellipsis';

export function normalizePages(page: number, total: number) {
  const safeTotal = Number.isSafeInteger(Math.floor(total)) ? Math.max(1, Math.floor(total)) : 1;
  const safePage = Number.isNaN(page) ? 1 : Math.min(safeTotal, Math.max(1, Math.floor(page)));
  return { safeTotal, safePage };
}

/** 生成包含首尾页与当前页邻域的紧凑分页序列。 */
export function getPaginationRange(page: number, totalPages: number): PaginationToken[] {
  const { safeTotal, safePage } = normalizePages(page, totalPages);
  if (safeTotal <= 7) {
    return Array.from({ length: safeTotal }, (_, i) => i + 1);
  }
  const tokens: PaginationToken[] = [1];
  const left = Math.max(2, safePage - 1);
  const right = Math.min(safeTotal - 1, safePage + 1);
  if (left > 2) tokens.push('ellipsis');
  for (let p = left; p <= right; p++) tokens.push(p);
  if (right < safeTotal - 1) tokens.push('ellipsis');
  tokens.push(safeTotal);
  return tokens;
}

export type SampleSetValue = 'normal' | 'soft' | 'drum';

export const SAMPLE_SET_OPTIONS: readonly { value: SampleSetValue; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'soft', label: 'Soft' },
  { value: 'drum', label: 'Drum' },
];
