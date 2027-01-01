import {
  difficultyBorder,
  difficultyColor,
  difficultyTextColor,
  formatDifficultyStars,
} from '../../lib/beatmapColors';
import { normalizeDifficultyStars } from '../beatmap/difficultySet';

export function DifficultyStarPill({
  stars,
  size = 'menu',
  className = '',
}: {
  stars: number | null | undefined;
  size?: 'menu' | 'trigger';
  className?: string;
}) {
  const normalized = normalizeDifficultyStars(stars);
  const background = normalized !== null ? difficultyColor(normalized) : '#28243c';
  const color = difficultyTextColor(normalized);
  const border = difficultyBorder(normalized);
  const sizeClass =
    size === 'trigger'
      ? 'h-5 px-2 text-[11px]'
      : 'h-5 min-w-[56px] px-[7px] text-[11px]';
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold leading-none tabular-nums whitespace-nowrap ${sizeClass}${className ? ` ${className}` : ''}`}
      data-testid="difficulty-star-pill"
      style={{ background, color, ...(border ? { border } : {}) }}
    >
      {formatDifficultyStars(normalized)}
    </span>
  );
}
