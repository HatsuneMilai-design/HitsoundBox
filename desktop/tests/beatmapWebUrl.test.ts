import { describe, expect, it } from 'vitest';
import { buildLocalBeatmapWebUrl, osuModeSlug } from '@/desktop/beatmapWebUrl';

describe('osuModeSlug', () => {
  it('maps osu! mode codes to web URL slugs', () => {
    expect(osuModeSlug(0)).toBe('osu');
    expect(osuModeSlug(1)).toBe('taiko');
    expect(osuModeSlug(2)).toBe('fruits');
    expect(osuModeSlug(3)).toBe('mania');
    expect(osuModeSlug(99)).toBe('osu');
  });
});

describe('buildLocalBeatmapWebUrl', () => {
  it('builds a difficulty-specific URL when both setId and beatmapId are positive', () => {
    expect(buildLocalBeatmapWebUrl({ setId: 123456, beatmapId: 654321, mode: 0 })).toBe(
      'https://osu.ppy.sh/beatmapsets/123456#osu/654321',
    );
    expect(buildLocalBeatmapWebUrl({ setId: 123456, beatmapId: 654321, mode: 1 })).toBe(
      'https://osu.ppy.sh/beatmapsets/123456#taiko/654321',
    );
    expect(buildLocalBeatmapWebUrl({ setId: 123456, beatmapId: 654321, mode: 2 })).toBe(
      'https://osu.ppy.sh/beatmapsets/123456#fruits/654321',
    );
    expect(buildLocalBeatmapWebUrl({ setId: 123456, beatmapId: 654321, mode: 3 })).toBe(
      'https://osu.ppy.sh/beatmapsets/123456#mania/654321',
    );
  });

  it('falls back to the beatmapset URL when beatmapId is missing or non-positive', () => {
    expect(buildLocalBeatmapWebUrl({ setId: 123456, beatmapId: -1, mode: 0 })).toBe(
      'https://osu.ppy.sh/beatmapsets/123456',
    );
    expect(buildLocalBeatmapWebUrl({ setId: 123456, beatmapId: 0, mode: 3 })).toBe(
      'https://osu.ppy.sh/beatmapsets/123456',
    );
  });

  it('falls back to /b/{beatmapId} when only beatmapId is positive', () => {
    expect(buildLocalBeatmapWebUrl({ setId: -1, beatmapId: 654321, mode: 0 })).toBe(
      'https://osu.ppy.sh/b/654321',
    );
  });

  it('uses fallbackSetId when diff.setId is missing', () => {
    expect(buildLocalBeatmapWebUrl({ setId: -1, beatmapId: 654321, mode: 2 }, 999)).toBe(
      'https://osu.ppy.sh/beatmapsets/999#fruits/654321',
    );
    expect(buildLocalBeatmapWebUrl({ setId: 0, beatmapId: 0, mode: 0 }, 999)).toBe(
      'https://osu.ppy.sh/beatmapsets/999',
    );
  });

  it('returns null for unsubmitted or invalid beatmaps', () => {
    expect(buildLocalBeatmapWebUrl(null)).toBeNull();
    expect(buildLocalBeatmapWebUrl(undefined)).toBeNull();
    expect(buildLocalBeatmapWebUrl({ setId: -1, beatmapId: -1, mode: 0 })).toBeNull();
    expect(buildLocalBeatmapWebUrl({ setId: 0, beatmapId: 0, mode: 0 })).toBeNull();
    expect(buildLocalBeatmapWebUrl({ setId: Number.NaN, beatmapId: 1.5, mode: 0 })).toBeNull();
  });
});
