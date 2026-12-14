import { describe, expect, it } from 'vitest';
import {
  songSetupFieldTab,
  validateSongSetupDraft,
  type SongSetupDraft,
} from '../src/editor/beatmap/songSetup';

function makeValidDraft(overrides: Partial<SongSetupDraft> = {}): SongSetupDraft {
  return {
    audioFilename: 'audio.mp3',
    audioLeadIn: 0,
    previewTime: 10000,
    sampleSet: 'normal',
    sampleVolume: 100,
    stackLeniency: 0.7,
    countdown: 1,
    letterboxInBreaks: false,
    widescreenStoryboard: false,
    epilepsyWarning: false,
    samplesMatchPlaybackRate: false,
    artist: 'Artist',
    artistUnicode: 'Artist',
    title: 'Title',
    titleUnicode: 'Title',
    creator: 'Creator',
    version: 'Insane',
    source: '',
    tags: '',
    hp: 5,
    cs: 4,
    od: 8,
    ar: 9,
    sliderMultiplier: 1.4,
    sliderTickRate: 1,
    comboColours: [[255, 102, 171]],
    sliderTrackOverride: null,
    sliderBorder: null,
    backgroundFilename: '',
    ...overrides,
  };
}

describe('validateSongSetupDraft', () => {
  it('returns version field when version is empty or duplicated', () => {
    const emptyRes = validateSongSetupDraft(makeValidDraft({ version: '   ' }), ['Normal'], 'create');
    expect(emptyRes).toEqual({ ok: false, error: '请填写难度名称（Version）', field: 'version' });

    const dupRes = validateSongSetupDraft(makeValidDraft({ version: 'Normal' }), ['normal'], 'create');
    expect(dupRes).toEqual({
      ok: false,
      error: '同谱面集中已存在难度名「Normal」',
      field: 'version',
    });
  });

  it('returns exact numeric field when a numeric value is NaN', () => {
    const leadInRes = validateSongSetupDraft(makeValidDraft({ audioLeadIn: Number.NaN }), [], 'edit', 'Insane');
    expect(leadInRes).toEqual({
      ok: false,
      error: '请填写有效的开场前奏延迟（AudioLeadIn）',
      field: 'audioLeadIn',
    });

    const arRes = validateSongSetupDraft(makeValidDraft({ ar: Number.NaN }), [], 'edit', 'Insane');
    expect(arRes).toEqual({
      ok: false,
      error: '请填写有效的AR 缩圈速度',
      field: 'ar',
    });
  });

  it('returns comboColours field when more than 8 colours are provided', () => {
    const nine = Array.from({ length: 9 }, () => [255, 102, 171] as [number, number, number]);
    const res = validateSongSetupDraft(makeValidDraft({ comboColours: nine }), [], 'edit', 'Insane');
    expect(res).toEqual({ ok: false, error: 'Combo 颜色最多支持 8 组', field: 'comboColours' });
  });

  it('maps error fields to their corresponding tabs', () => {
    expect(songSetupFieldTab('version')).toBe('metadata');
    expect(songSetupFieldTab('audioLeadIn')).toBe('general');
    expect(songSetupFieldTab('ar')).toBe('difficulty');
    expect(songSetupFieldTab('comboColours')).toBe('design');
  });
});
