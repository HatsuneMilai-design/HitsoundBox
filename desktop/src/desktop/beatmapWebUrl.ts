import type { LocalBeatmapDifficulty } from './tauriApi';

export type OsuModeSlug = 'osu' | 'taiko' | 'fruits' | 'mania';

export function osuModeSlug(mode: number): OsuModeSlug {
  switch (mode) {
    case 0:
      return 'osu';
    case 1:
      return 'taiko';
    case 2:
      return 'fruits';
    case 3:
      return 'mania';
    default:
      return 'osu';
  }
}

function positiveInt(v: number | undefined): number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0;
}

export function buildLocalBeatmapWebUrl(
  diff: Pick<LocalBeatmapDifficulty, 'setId' | 'beatmapId' | 'mode'> | null | undefined,
  fallbackSetId?: number,
): string | null {
  if (!diff) return null;
  const setId = positiveInt(diff.setId) || positiveInt(fallbackSetId);
  const beatmapId = positiveInt(diff.beatmapId);
  if (setId > 0 && beatmapId > 0) {
    return `https://osu.ppy.sh/beatmapsets/${setId}#${osuModeSlug(diff.mode)}/${beatmapId}`;
  }
  if (setId > 0) {
    return `https://osu.ppy.sh/beatmapsets/${setId}`;
  }
  if (beatmapId > 0) {
    return `https://osu.ppy.sh/b/${beatmapId}`;
  }
  return null;
}
