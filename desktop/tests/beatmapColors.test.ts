import { describe, expect, it } from 'vitest';
import {
  difficultyBorder,
  difficultyColor,
  difficultyTextColor,
  formatBeatmapStatusBadge,
  formatDifficultyDuration,
  formatDifficultyMode,
  formatDifficultyStars,
} from '@/lib/beatmapColors';

describe('beatmapColors spectrum & formatting', () => {
  it('maps star ratings along the osu! spectrum', () => {
    expect(difficultyColor(null)).toBe('#514958');
    expect(difficultyColor(Number.NaN)).toBe('#514958');
    expect(difficultyColor(0.05)).toBe('#aaaaaa');
    expect(difficultyColor(0.1)).toBe('rgb(66, 144, 251)');
    expect(difficultyColor(9.5)).toBe('#18158e');
  });

  it('chooses readable text and border for high-star pills', () => {
    expect(difficultyTextColor(null)).toBe('#a5a0c0');
    expect(difficultyTextColor(6.49)).toBe('#1b1420');
    expect(difficultyTextColor(6.5)).toBe('#ffd966');
    expect(difficultyBorder(6.69)).toBeUndefined();
    expect(difficultyBorder(6.7)).toBe('1px solid #484365');
  });

  it('formats stars, mode, duration, and status badges', () => {
    expect(formatDifficultyStars(4.5)).toBe('4.50 ★');
    expect(formatDifficultyStars(null)).toBe('— ★');
    expect(formatDifficultyMode('osu')).toBe('osu!');
    expect(formatDifficultyMode('taiko')).toBe('osu!taiko');
    expect(formatDifficultyMode('fruits')).toBe('osu!catch');
    expect(formatDifficultyMode('mania')).toBe('osu!mania');
    expect(formatDifficultyDuration(184)).toBe('3:04');
    expect(formatDifficultyDuration(0)).toBe('—');
    expect(formatBeatmapStatusBadge('ranked')).toEqual({ label: 'Ranked', tone: 'ranked' });
    expect(formatBeatmapStatusBadge('loved')).toEqual({ label: 'Loved', tone: 'loved' });
    expect(formatBeatmapStatusBadge('pending')).toEqual({ label: '待审核', tone: 'pending' });
    expect(formatBeatmapStatusBadge('graveyard')).toEqual({ label: '坟图', tone: 'graveyard' });
    expect(formatBeatmapStatusBadge('unknown')).toBeNull();
  });
});
