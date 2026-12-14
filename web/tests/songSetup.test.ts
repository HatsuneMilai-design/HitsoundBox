import { describe, expect, it } from 'vitest';
import { createEmptyBeatmapData, type HitObject } from '@/editor/beatmap/types';
import { nextPresence } from '@/lib/usePresence';
import {
  applySharedMetadataPatch,
  buildBeatmapFromSongSetup,
  clampCountdown,
  draftFromBeatmap,
  hexToRgb,
  nextDifficultyId,
  rgbToHex,
  sanitizeOsuSingleLine,
  validateSongSetupDraft,
} from '@/editor/beatmap/songSetup';
import { parseOsu } from '@/editor/import/osuParser';
import { serializeOsu } from '@/editor/export/osuWriter';

function sampleCircle(time: number): HitObject {
  return {
    id: `c_${time}`,
    kind: 'circle',
    x: 256,
    y: 192,
    time,
    newCombo: true,
    comboOffset: 0,
    hitSound: { whistle: false, finish: false, clap: false },
    hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0, rawFilename: '' },
  };
}

describe('songSetup 表单与模型逻辑', () => {
  it('draftFromBeatmap 在 create 模式下清空 version 并保留官方设置与颜色', () => {
    const base = createEmptyBeatmapData();
    base.metadata = {
      title: 'Test Song',
      titleUnicode: '测试曲目',
      artist: 'Artist',
      artistUnicode: '曲师',
      creator: 'Mapper',
      version: 'Insane',
      source: 'Anime',
      tags: 'tag1 tag2',
      beatmapId: 999999,
      beatmapSetId: 123456,
    };
    base.general.countdown = 2;
    base.general.letterboxInBreaks = true;
    base.general.widescreenStoryboard = true;
    base.general.epilepsyWarning = true;
    base.general.samplesMatchPlaybackRate = true;
    base.colours.custom['SliderTrackOverride'] = '12,34,56';
    base.colours.custom['SliderBorder'] = '255,255,255';
    base.events.background = 'bg.jpg';

    const createDraft = draftFromBeatmap(base, 'create');
    expect(createDraft.version).toBe('');
    expect(createDraft.countdown).toBe(2);
    expect(createDraft.letterboxInBreaks).toBe(true);
    expect(createDraft.widescreenStoryboard).toBe(true);
    expect(createDraft.epilepsyWarning).toBe(true);
    expect(createDraft.samplesMatchPlaybackRate).toBe(true);
    expect(createDraft.sliderTrackOverride).toEqual([12, 34, 56]);
    expect(createDraft.sliderBorder).toEqual([255, 255, 255]);
    expect(createDraft.backgroundFilename).toBe('bg.jpg');

    const editDraft = draftFromBeatmap(base, 'edit');
    expect(editDraft.version).toBe('Insane');
  });

  it('校验难度名：空名称拒绝，create/edit 重名大小写不敏感拦截，edit 本身允许', () => {
    const base = createEmptyBeatmapData();
    base.metadata.version = 'Hard';
    const draft = draftFromBeatmap(base, 'edit');

    expect(validateSongSetupDraft({ ...draft, version: '   \r\n  ' }, ['Hard'], 'create').ok).toBe(false);
    expect(validateSongSetupDraft({ ...draft, version: 'hard' }, ['Hard', 'Insane'], 'create').ok).toBe(false);
    expect(validateSongSetupDraft({ ...draft, version: 'HARD' }, ['Hard', 'Insane'], 'edit', 'Hard').ok).toBe(true);
    expect(validateSongSetupDraft({ ...draft, version: 'insane' }, ['Hard', 'Insane'], 'edit', 'Hard').ok).toBe(false);
  });

  it('防御 .osu 单行换行注入、原型污染键与越界数值', () => {
    expect(sanitizeOsuSingleLine('Normal\r\n[Events]\r\nVideo,0,"bad"')).toBe('Normal  [Events]  Video,0,"bad"');

    const base = createEmptyBeatmapData();
    base.metadata.beatmapId = 777777;
    base.metadata.beatmapSetId = 888888;
    base.timingPoints.push({
      time: 1000,
      beatLength: 500,
      meter: 4,
      sampleSet: 'normal',
      sampleIndex: 1,
      volume: 80,
      uninherited: true,
      effects: 0,
    });
    base.hitObjects.push(sampleCircle(1000));
    base.events.breaks.push({ start: 2000, end: 4000 });
    Object.defineProperty(base.colours.custom, '__proto__', { value: 'evil', enumerable: true });
    base.raw = {
      bom: false,
      eol: '\r\n',
      preamble: [],
      extraLines: {
        General: [
          { after: -1, line: 'Countdown: 0' },
          { after: -1, line: 'SkinPreference: Custom' },
        ],
      },
      rawSections: [],
    };

    const draft = draftFromBeatmap(base, 'create');
    draft.version = 'Extra\r\nBeatmapID: 1';
    draft.title = 'Song\nTitle';
    draft.hp = 99;
    draft.cs = -5;
    draft.sliderMultiplier = 10;
    draft.sliderTickRate = 99;
    draft.countdown = 9;
    draft.comboColours = [[300, -10, 128]];
    draft.sliderTrackOverride = [1, 2, 3];

    const emptyNew = buildBeatmapFromSongSetup(base, draft, { mode: 'create', createMode: 'empty' });
    expect(emptyNew.metadata.beatmapId).toBe(0);
    expect(emptyNew.metadata.beatmapSetId).toBe(888888);
    expect(emptyNew.metadata.version).not.toContain('\n');
    expect(emptyNew.metadata.title).not.toContain('\n');
    expect(emptyNew.hitObjects).toHaveLength(0);
    expect(emptyNew.events.breaks).toHaveLength(0);
    expect(emptyNew.timingPoints).toHaveLength(1);
    expect(emptyNew.difficulty.hp).toBe(10);
    expect(emptyNew.difficulty.cs).toBe(0);
    expect(emptyNew.difficulty.sliderMultiplier).toBe(3.6);
    expect(emptyNew.difficulty.sliderTickRate).toBe(8);
    expect(emptyNew.general.countdown).toBe(3);
    expect(emptyNew.colours.combo[0]).toEqual([255, 0, 128]);
    expect(Object.getPrototypeOf(emptyNew.colours.custom)).toBeNull();
    expect(emptyNew.raw?.extraLines?.['General']?.map((x) => x.line)).toEqual(['SkinPreference: Custom']);

    const copiedNew = buildBeatmapFromSongSetup(base, draft, { mode: 'create', createMode: 'copy' });
    expect(copiedNew.hitObjects).toHaveLength(1);
    expect(copiedNew.events.breaks).toHaveLength(1);
    expect(copiedNew.metadata.beatmapId).toBe(0);
  });

  it('共享元数据补丁只同步曲名/曲师/来源/标签且保留目标难度自身版本与物件', () => {
    const sibling = createEmptyBeatmapData();
    sibling.metadata = {
      ...sibling.metadata,
      title: 'Old',
      titleUnicode: '旧',
      artist: 'OldArtist',
      artistUnicode: '旧曲师',
      version: 'Normal',
      source: 'OldSrc',
      tags: 'old',
      beatmapId: 555,
    };
    const updated = applySharedMetadataPatch(sibling, {
      title: 'New',
      titleUnicode: '新',
      artist: 'NewArtist',
      artistUnicode: '新曲师',
      source: 'NewSrc',
      tags: 'new tags',
    });
    expect(updated.metadata.title).toBe('New');
    expect(updated.metadata.version).toBe('Normal');
    expect(updated.metadata.beatmapId).toBe(555);
  });

  it('官方 [General] 布尔与倒计时设置序列化后可无损回读', () => {
    const base = createEmptyBeatmapData();
    base.metadata.version = 'Collab';
    const draft = draftFromBeatmap(base, 'edit');
    draft.countdown = 3;
    draft.letterboxInBreaks = true;
    draft.widescreenStoryboard = true;
    draft.epilepsyWarning = true;
    draft.samplesMatchPlaybackRate = true;
    const built = buildBeatmapFromSongSetup(base, draft, { mode: 'edit' });
    const text = serializeOsu(built);
    const reparsed = parseOsu(text);
    expect(reparsed.data.general.countdown).toBe(3);
    expect(reparsed.data.general.letterboxInBreaks).toBe(true);
    expect(reparsed.data.general.widescreenStoryboard).toBe(true);
    expect(reparsed.data.general.epilepsyWarning).toBe(true);
    expect(reparsed.data.general.samplesMatchPlaybackRate).toBe(true);
  });

  it('rgb/hex 转换与 nextDifficultyId 正确避开现有 ID', () => {
    expect(rgbToHex([15, 255, 170])).toBe('#0fffaa');
    expect(hexToRgb('#0FFFAA')).toEqual([15, 255, 170]);
    expect(hexToRgb('bad')).toBeNull();
    expect(
      nextDifficultyId([
        { id: 'd1', version: 'A', mode: 0, objectCount: 1, filename: 'a.osu' },
        { id: 'd4', version: 'B', mode: 0, objectCount: 2, filename: 'b.osu' },
      ]),
    ).toBe('d5');
  });

  it('usePresence 初始关闭时 kept 为 null 且拦截 NaN 数值草稿', () => {
    const initial = nextPresence({ kept: null, exiting: false }, null);
    expect(initial.kept).toBeNull();
    expect(initial.exiting).toBe(false);
    const closing = nextPresence({ kept: true, exiting: false }, null);
    expect(closing).toEqual({ kept: true, exiting: true });

    const base = createEmptyBeatmapData();
    base.metadata.version = 'Insane';
    const draft = draftFromBeatmap(base, 'edit');
    expect(validateSongSetupDraft({ ...draft, ar: Number.NaN }, ['Insane'], 'edit', 'Insane').ok).toBe(false);
  });

  it('未设置倒计时时默认 0（无倒计时），clampCountdown 对非有限值回退 0', () => {
    const empty = createEmptyBeatmapData();
    expect(empty.general.countdown).toBeUndefined();
    expect(draftFromBeatmap(empty, 'create').countdown).toBe(0);
    expect(draftFromBeatmap(empty, 'edit').countdown).toBe(0);
    expect(clampCountdown(Number.NaN)).toBe(0);
  });
});
