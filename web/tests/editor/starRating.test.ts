import { describe, expect, it } from 'vitest';
import { parseOsu } from '@/editor/import/osuParser';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import {
  calculateEditorBeatmapStars,
  calculateOsuStandardStars,
  lookupDifficultyStars,
  normalizeDifficultyStars,
  sanitizeDifficultyStarsMap,
} from '@/editor/beatmap/starRating';

const SAMPLE_STD_OSU = [
  'osu file format v14',
  '',
  '[General]',
  'AudioFilename: song.mp3',
  'Mode: 0',
  '',
  '[Metadata]',
  'Title:Song',
  'Artist:Artist',
  'Creator:Mapper',
  'Version:Normal',
  '',
  '[Difficulty]',
  'HPDrainRate:5',
  'CircleSize:4',
  'OverallDifficulty:7',
  'ApproachRate:8',
  'SliderMultiplier:1.4',
  'SliderTickRate:1',
  '',
  '[TimingPoints]',
  '0,500,4,1,0,100,1,0',
  '',
  '[HitObjects]',
  '100,100,1000,1,0,0:0:0:0:',
  '200,200,1250,1,0,0:0:0:0:',
  '300,100,1500,1,0,0:0:0:0:',
].join('\n');

describe('starRating', () => {
  it('computes finite non-negative stars for valid osu!standard maps', () => {
    const stars = calculateOsuStandardStars(SAMPLE_STD_OSU);
    expect(typeof stars).toBe('number');
    expect(stars).toBeGreaterThan(0);
    expect(Number.isFinite(stars)).toBe(true);
  });

  it('returns null for empty, non-standard, or malformed osu text', () => {
    expect(calculateOsuStandardStars('')).toBeNull();
    expect(calculateOsuStandardStars('not an osu file')).toBeNull();
    expect(calculateOsuStandardStars(SAMPLE_STD_OSU.replace('Mode: 0', 'Mode: 1'))).toBeNull();
    const zeroObjects = SAMPLE_STD_OSU.split('[HitObjects]')[0] + '[HitObjects]\n';
    expect(calculateOsuStandardStars(zeroObjects)).toBeNull();
  });

  it('computes stars from EditorBeatmapData and returns null when empty', () => {
    expect(calculateEditorBeatmapStars(createEmptyBeatmapData())).toBeNull();
    const parsed = parseOsu(SAMPLE_STD_OSU);
    const stars = calculateEditorBeatmapStars(parsed.data);
    expect(stars).not.toBeNull();
    expect(stars!).toBeCloseTo(calculateOsuStandardStars(SAMPLE_STD_OSU)!, 4);
  });

  it('normalizes and sanitizes star values and keys safely', () => {
    expect(normalizeDifficultyStars(4.25)).toBe(4.25);
    expect(normalizeDifficultyStars(0)).toBe(0);
    expect(normalizeDifficultyStars(-1)).toBeNull();
    expect(normalizeDifficultyStars(Number.NaN)).toBeNull();
    expect(normalizeDifficultyStars(1001)).toBeNull();
    expect(normalizeDifficultyStars('4.25')).toBeNull();

    const map = sanitizeDifficultyStarsMap({
      'Sub/Hard.osu': 4.5,
      __proto__: 9.9,
      constructor: 9.9,
      prototype: 9.9,
      bad: -2,
      tooHigh: 9999,
      nan: Number.NaN,
    });
    expect(map).toBeDefined();
    expect(map!['sub/hard.osu']).toBe(4.5);
    expect(Object.hasOwn(map!, 'bad')).toBe(false);
    expect(Object.hasOwn(map!, 'toohigh')).toBe(false);
    expect(Object.hasOwn(map!, 'nan')).toBe(false);
    expect(Object.hasOwn(map!, 'constructor')).toBe(false);
    expect(Object.hasOwn(map!, 'prototype')).toBe(false);
  });

  it('looks up stars by exact path, normalized slash, and basename case-insensitively', () => {
    const map = sanitizeDifficultyStarsMap({
      'folder/map [Hard].osu': 4.82,
      'map [Normal].osu': 2.17,
    });
    expect(lookupDifficultyStars(map, 'Folder\\Map [Hard].OSU')).toBe(4.82);
    expect(lookupDifficultyStars(map, 'other/MAP [Normal].osu')).toBe(2.17);
    expect(lookupDifficultyStars(map, 'missing.osu')).toBeNull();
    expect(lookupDifficultyStars(undefined, 'map [Normal].osu')).toBeNull();
  });
});
