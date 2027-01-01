import { BeatmapDecoder } from 'osu-parsers';
import { StandardRuleset } from 'osu-standard-stable';
import { serializeOsu } from '../export/osuWriter';
import {
  lookupDifficultyStars,
  normalizeDifficultyStars,
  sanitizeDifficultyStarsMap,
} from './difficultySet';
import type { EditorBeatmapData } from './types';

export { lookupDifficultyStars, normalizeDifficultyStars, sanitizeDifficultyStarsMap };

export function calculateOsuStandardStars(osuText: string): number | null {
  if (!osuText) return null;
  try {
    const beatmap = new BeatmapDecoder().decodeFromString(osuText);
    if (beatmap.mode !== 0 || beatmap.hitObjects.length === 0) return null;
    const ruleset = new StandardRuleset();
    const calculator = ruleset.createDifficultyCalculator(beatmap);
    const stars = calculator.calculate().starRating;
    return normalizeDifficultyStars(stars);
  } catch {
    return null;
  }
}

export function calculateEditorBeatmapStars(data: EditorBeatmapData): number | null {
  if (data.hitObjects.length === 0) return null;
  try {
    return calculateOsuStandardStars(serializeOsu(data));
  } catch {
    return null;
  }
}
