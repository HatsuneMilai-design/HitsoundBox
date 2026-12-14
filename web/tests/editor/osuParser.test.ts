// Phase 8：.osu 解析器语义单测（ppy LegacyBeatmapDecoder + ConvertHitObjectParser 复刻）。
import { describe, expect, it } from 'vitest';
import { parseOsu } from '@/editor/import/osuParser';
import type { Slider } from '@/editor/beatmap/types';

function header(v = 14): string {
  return `osu file format v${v}\n\n`;
}

describe('头部与版本', () => {
  it('解析版本号', () => {
    expect(parseOsu(header(14)).formatVersion).toBe(14);
    expect(parseOsu(header(3)).formatVersion).toBe(3);
    expect(parseOsu(header(128)).formatVersion).toBe(128);
  });

  it('缺失头部按 v14 处理（ppy fallback decoder）', () => {
    expect(parseOsu('[Metadata]\nTitle: x\n').formatVersion).toBe(14);
  });

  it('头部行内含 osu file format v 即可识别（corrupted-header）', () => {
    expect(parseOsu('ow computerosu file format v9\n\n[Metadata]\n').formatVersion).toBe(9);
  });

  it('剥除 BOM 并记录', () => {
    const r = parseOsu('﻿osu file format v14\n');
    expect(r.formatVersion).toBe(14);
    expect(r.raw.bom).toBe(true);
    expect(parseOsu(header()).raw.bom).toBe(false);
  });

  it('检测主流行尾', () => {
    expect(parseOsu('osu file format v14\r\n\r\n[General]\r\nMode: 0\r\n').raw.eol).toBe('\r\n');
    expect(parseOsu(header()).raw.eol).toBe('\n');
  });
});

describe('Mode 校验', () => {
  it('Mode≠0 抛明确错误', () => {
    expect(() => parseOsu(`${header()}[General]\nMode: 3\n`)).toThrow(/Mode/);
    expect(() => parseOsu(`${header()}[General]\nMode: 1\n`)).toThrow();
  });

  it('Mode: 0 或缺失（默认 std）通过', () => {
    expect(parseOsu(`${header()}[General]\nMode: 0\n`).data.general).toBeTruthy();
    expect(parseOsu(header()).data.general).toBeTruthy();
  });
});

describe('[General]', () => {
  it('解析已建模键', () => {
    const r = parseOsu(
      `${header()}[General]\nAudioFilename: a b.mp3\nAudioLeadIn: 200\nPreviewTime: 1234\nSampleSet: Soft\nSampleVolume: 66\nStackLeniency: 0.5\nMode: 0\n`,
    );
    expect(r.data.general).toMatchObject({
      audioFilename: 'a b.mp3',
      audioLeadIn: 200,
      previewTime: 1234,
      sampleSet: 'soft',
      sampleVolume: 66,
      stackLeniency: 0.5,
    });
  });

  it('缺省值：sampleSet=normal / sampleVolume=100 / previewTime=-1', () => {
    const g = parseOsu(header()).data.general;
    expect(g.sampleSet).toBe('normal');
    expect(g.sampleVolume).toBe(100);
    expect(g.previewTime).toBe(-1);
  });

  it('v<5 时 PreviewTime +24（-1 不偏移）', () => {
    expect(parseOsu(`${header(4)}[General]\nPreviewTime: 100\n`).data.general.previewTime).toBe(124);
    expect(parseOsu(`${header(4)}[General]\nPreviewTime: -1\n`).data.general.previewTime).toBe(-1);
  });

  it('未知键/注释/空行进 extraLines 并保留相对位置', () => {
    const r = parseOsu(
      `${header()}[General]\n// 注释\nAudioFilename: a.mp3\n\nSkinPreference: Default\nSpecialStyle: 0\n`,
    );
    const extra = r.raw.extraLines['General'] ?? [];
    expect(extra).toEqual([
      { after: 0, line: '// 注释' },
      { after: 1, line: '' },
      { after: 1, line: 'SkinPreference: Default' },
      { after: 1, line: 'SpecialStyle: 0' },
    ]);
  });

  it('解析官方 Song Setup [General] 选项字段', () => {
    const r = parseOsu(
      `${header()}[General]\nAudioFilename: a.mp3\nCountdown: 2\nLetterboxInBreaks: 1\nWidescreenStoryboard: 1\nEpilepsyWarning: 1\nSamplesMatchPlaybackRate: 1\n`,
    );
    expect(r.data.general).toMatchObject({
      countdown: 2,
      letterboxInBreaks: true,
      widescreenStoryboard: true,
      epilepsyWarning: true,
      samplesMatchPlaybackRate: true,
    });
    expect(r.raw.extraLines['General']).toBeUndefined();
  });

  it('SampleSet 大小写敏感（ppy Enum.Parse）：非法值 → warning + 保留缺省', () => {
    const r = parseOsu(`${header()}[General]\nSampleSet: soft\n`);
    expect(r.data.general.sampleSet).toBe('normal');
    expect(r.warnings.length).toBe(1);
    expect(r.warnings[0].line).toBe(4);
  });
});

describe('[Editor]', () => {
  it('Bookmarks 逐项容错（坏项静默跳过，ppy TryParse 语义）', () => {
    const r = parseOsu(`${header()}[Editor]\nBookmarks: 1000, bad, 2500\n`);
    expect(r.data.editor.bookmarks).toEqual([1000, 2500]);
  });

  it('DistanceSpacing/TimelineZoom 负值收敛 0，BeatDivisor clamp [1,64]', () => {
    const r = parseOsu(
      `${header()}[Editor]\nDistanceSpacing: -2\nTimelineZoom: -1\nBeatDivisor: 99\nGridSize: 16\n`,
    );
    expect(r.data.editor.distanceSpacing).toBe(0);
    expect(r.data.editor.timelineZoom).toBe(0);
    expect(r.data.editor.beatDivisor).toBe(64);
    expect(r.data.editor.gridSize).toBe(16);
  });
});

describe('[Metadata]', () => {
  it('不剥行内 // 注释（ppy Metadata 例外）', () => {
    const r = parseOsu(`${header()}[Metadata]\nTitle: A // B\nArtist: C\n`);
    expect(r.data.metadata.title).toBe('A // B');
  });

  it('整行注释仍跳过（入 extraLines）', () => {
    const r = parseOsu(`${header()}[Metadata]\n// c\nTitle: X\n`);
    expect(r.data.metadata.title).toBe('X');
    expect(r.raw.extraLines['Metadata']).toEqual([{ after: 0, line: '// c' }]);
  });

  it('key: value 拆分 trim，IDs 解析 int', () => {
    const r = parseOsu(`${header()}[Metadata]\nTitle:  Spaced  \nBeatmapID: 42\nBeatmapSetID: 77\n`);
    expect(r.data.metadata.title).toBe('Spaced');
    expect(r.data.metadata.beatmapId).toBe(42);
    expect(r.data.metadata.beatmapSetId).toBe(77);
  });
});

describe('[Difficulty]', () => {
  it('AR 缺省=OD（键序无关，ppy hasApproachRate 语义）', () => {
    const before = parseOsu(`${header()}[Difficulty]\nApproachRate:9\nOverallDifficulty:1\n`);
    const after = parseOsu(`${header()}[Difficulty]\nOverallDifficulty:1\nApproachRate:9\n`);
    expect(before.data.difficulty.ar).toBe(9);
    expect(after.data.difficulty.ar).toBe(9);
    const missing = parseOsu(`${header()}[Difficulty]\nOverallDifficulty:3\n`);
    expect(missing.data.difficulty.ar).toBe(3);
  });

  it('超界 clamp（ppy applyDifficultyRestrictions）', () => {
    const d = parseOsu(
      `${header()}[Difficulty]\nHPDrainRate:25\nCircleSize:25\nOverallDifficulty:25\nApproachRate:30\nSliderMultiplier:30\nSliderTickRate:30\n`,
    ).data.difficulty;
    expect(d).toMatchObject({ hp: 10, cs: 10, od: 10, ar: 10, sliderMultiplier: 3.6, sliderTickRate: 8 });
  });

  it('负值 clamp 到下界', () => {
    const d = parseOsu(`${header()}[Difficulty]\nHPDrainRate:-5\nSliderMultiplier:0.1\nSliderTickRate:0.1\n`).data.difficulty;
    expect(d.hp).toBe(0);
    expect(d.sliderMultiplier).toBe(0.4);
    expect(d.sliderTickRate).toBe(0.5);
  });
});

describe('[Events]', () => {
  it('Background 行剥引号并记录背景', () => {
    const r = parseOsu(`${header()}[Events]\n0,0,"my bg.jpg",0,0\n`);
    expect(r.data.events.background).toBe('my bg.jpg');
  });

  it('Video：视频扩展名记 videos（可多段），非视频扩展名当背景（ppy 特例）', () => {
    const v = parseOsu(`${header()}[Events]\n1,500,"intro.mp4"\nVideo,-300,"second.avi"\n`);
    expect(v.data.events.videos).toEqual([
      { filename: 'intro.mp4', offset: 500 },
      { filename: 'second.avi', offset: -300 },
    ]);
    expect(v.data.events.background).toBeUndefined();
    const b = parseOsu(`${header()}[Events]\n1,0,"still.png"\n`);
    expect(b.data.events.background).toBe('still.png');
  });

  it('首个 Sprite 在无背景时充当背景（行本身入 extraLines）', () => {
    const r = parseOsu(`${header()}[Events]\nSprite,Background,Centre,"sb.png",320,240\n`);
    expect(r.data.events.background).toBe('sb.png');
    expect(r.raw.extraLines['Events']?.some((e) => e.line.startsWith('Sprite,'))).toBe(true);
  });

  it('Break 解析 + end=max(start,end)；v<5 +24', () => {
    const r = parseOsu(`${header(4)}[Events]\n2,1000,900\n`);
    expect(r.data.events.breaks).toEqual([{ start: 1024, end: 1024 }]);
  });

  it('坏行进 warnings 且保留于 extraLines（不中断）', () => {
    const r = parseOsu(`${header()}[Events]\nbad,event,line\n2,100,200\n`);
    expect(r.data.events.breaks).toEqual([{ start: 100, end: 200 }]);
    expect(r.warnings.length).toBe(1);
    expect(r.warnings[0]).toMatchObject({ line: 4, text: 'bad,event,line' });
    expect(r.raw.extraLines['Events']?.some((e) => e.line === 'bad,event,line')).toBe(true);
  });
});

describe('[TimingPoints]', () => {
  it('8 字段全量解析', () => {
    const r = parseOsu(`${header()}[TimingPoints]\n500,333.333333333333,3,2,5,60,1,9\n`);
    expect(r.data.timingPoints).toHaveLength(1);
    expect(r.data.timingPoints[0]).toMatchObject({
      time: 500,
      beatLength: 333.333333333333,
      meter: 3,
      sampleSet: 'soft',
      sampleIndex: 5,
      volume: 60,
      uninherited: true,
      effects: 9,
      raw: '500,333.333333333333,3,2,5,60,1,9',
    });
  });

  it('缺省列语义：meter=4、sampleSet 继承 General、volume 继承 SampleVolume、uninherited=1', () => {
    const r = parseOsu(`${header()}[General]\nSampleSet: Drum\nSampleVolume: 77\n\n[TimingPoints]\n500,400\n`);
    expect(r.data.timingPoints[0]).toMatchObject({
      meter: 4,
      sampleSet: 'drum',
      sampleIndex: 0,
      volume: 77,
      uninherited: true,
      effects: 0,
    });
  });

  it('区分「列缺失」与「显式 0」：显式 0 保留 0（raw 同时保留原行）', () => {
    const r = parseOsu(`${header()}[General]\nSampleVolume: 77\n\n[TimingPoints]\n500,400,4,2,0,0,1,0\n`);
    expect(r.data.timingPoints[0].volume).toBe(0);
    expect(r.data.timingPoints[0].raw).toBe('500,400,4,2,0,0,1,0');
  });

  it('sampleSet 列 0 → normal（ppy None→normal 映射）', () => {
    const r = parseOsu(`${header()}[TimingPoints]\n500,400,4,0,0,100,1,0\n`);
    expect(r.data.timingPoints[0].sampleSet).toBe('normal');
  });

  it('meter 首字符 0 → 4（ppy split[2][0] 规则）', () => {
    const r = parseOsu(`${header()}[TimingPoints]\n500,400,0,2,0,100,1,0\n`);
    expect(r.data.timingPoints[0].meter).toBe(4);
  });

  it('红线 beatLength=NaN → warning 丢弃；绿线 NaN 保留（SV 查询=1）', () => {
    const r = parseOsu(`${header()}[TimingPoints]\n0,NaN,4,2,0,100,1,0\n1000,NaN,4,2,0,100,0,0\n`);
    expect(r.data.timingPoints).toHaveLength(1);
    expect(r.data.timingPoints[0].uninherited).toBe(false);
    expect(Number.isNaN(r.data.timingPoints[0].beatLength)).toBe(true);
    expect(r.warnings.length).toBe(1);
  });

  it('v<5 全部时间 +24（EARLY_VERSION_TIMING_OFFSET）', () => {
    const r = parseOsu(`${header(3)}[TimingPoints]\n48,500,4,1,1,100,1,0\n`);
    expect(r.data.timingPoints[0].time).toBe(72);
    expect(parseOsu(`${header(5)}[TimingPoints]\n48,500,4,1,1,100,1,0\n`).data.timingPoints[0].time).toBe(48);
  });

  it('同刻多行全部保留（行模型不合并）', () => {
    const r = parseOsu(`${header()}[TimingPoints]\n0,500,4,2,0,100,1,0\n0,-50,4,3,0,100,0,1\n`);
    expect(r.data.timingPoints).toHaveLength(2);
  });
});

describe('[Colours]', () => {
  it('Combo1..8 按文件序入 combo 列表；其余键入 custom', () => {
    const r = parseOsu(`${header()}[Colours]\nCombo1 : 255,128,128\nCombo2 : 128,255,128\nSliderBorder : 255,255,255\n`);
    expect(r.data.colours.combo).toEqual([
      [255, 128, 128],
      [128, 255, 128],
    ]);
    expect(r.data.colours.custom).toEqual({ SliderBorder: '255,255,255' });
  });

  it('坏颜色（分量数错/超 255）→ warning', () => {
    const r = parseOsu(`${header()}[Colours]\nCombo1 : 1,2\nCombo2 : 300,0,0\nCombo3 : 1,2,3\n`);
    expect(r.data.colours.combo).toEqual([[1, 2, 3]]);
    expect(r.warnings).toHaveLength(2);
  });
});

describe('[HitObjects] 基础', () => {
  it('圈：type 位解析（newCombo/comboOffset）', () => {
    const r = parseOsu(`${header()}[HitObjects]\n255,193,1000,53,10,2:3:4:70:\n`);
    const o = r.data.hitObjects[0];
    expect(o.kind).toBe('circle');
    expect(o.newCombo).toBe(true);
    expect(o.comboOffset).toBe(3);
    expect(o.hitSound).toEqual({ whistle: true, finish: false, clap: true });
  });

  it('首个物件强制 newCombo（无 NC 位也算）', () => {
    const r = parseOsu(`${header()}[HitObjects]\n100,100,1000,1,0\n100,100,2000,1,0\n`);
    expect(r.data.hitObjects[0].newCombo).toBe(true);
    expect(r.data.hitObjects[1].newCombo).toBe(false);
  });

  it('spinner 后物件强制 newCombo；spinner 自身 comboOffset 忽略', () => {
    const r = parseOsu(`${header()}[HitObjects]\n256,192,1000,44,0,2000,0:0:0:0:\n100,100,3000,1,0\n`);
    const sp = r.data.hitObjects[0];
    expect(sp.kind).toBe('spinner');
    expect(sp.comboOffset).toBe(0);
    expect(r.data.hitObjects[1].newCombo).toBe(true);
  });

  it('break 后首个物件强制 newCombo（ppy postProcessBreaks）', () => {
    const r = parseOsu(`${header()}[Events]\n2,200,1200\n\n[HitObjects]\n100,100,0,1,0\n100,100,3000,1,0\n100,100,4000,1,0\n`);
    expect(r.data.hitObjects.map((o) => o.newCombo)).toEqual([true, true, false]);
  });

  it('坐标 clamp [0,512]（含 y）并 (int) 截断（v<128）', () => {
    const r = parseOsu(`${header()}[HitObjects]\n600.7,-20.4,1000,1,0\n`);
    expect(r.data.hitObjects[0].x).toBe(512);
    expect(r.data.hitObjects[0].y).toBe(0);
    const t = parseOsu(`${header()}[HitObjects]\n256.99853,256.001,1000,1,0\n`);
    expect(t.data.hitObjects[0].x).toBe(256);
    expect(t.data.hitObjects[0].y).toBe(256);
  });

  it('v128 保留坐标小数', () => {
    const r = parseOsu(`${header(128)}[HitObjects]\n256.99853,256.001,1000,1,0\n`);
    expect(r.data.hitObjects[0].x).toBeCloseTo(256.99853, 5);
  });

  it('超界坐标（>131072）/ NaN 时间 → 整行 warning 丢弃', () => {
    const r = parseOsu(`${header()}[HitObjects]\n999999,192,1000,1,0\n256,192,NaN,1,0\n256,192,2000,1,0\n`);
    expect(r.data.hitObjects).toHaveLength(1);
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toMatchObject({ line: 4 });
    expect(r.warnings[1]).toMatchObject({ line: 5 });
  });

  it('hold(128) / 未知 type → warning 跳过并保留原行；circle 位优先于 hold（ppy 分支序）', () => {
    const r = parseOsu(`${header()}[HitObjects]\n100,100,1000,128,0,0:0:0:0:\n100,100,2000,64,0\n100,100,3000,1,0\n`);
    expect(r.data.hitObjects).toHaveLength(1);
    expect(r.warnings).toHaveLength(2);
    expect(r.raw.extraLines['HitObjects']?.some((e) => e.line.includes(',128,'))).toBe(true);
    // type 129 = Hold|Circle：ppy 分支序 Circle 优先 → 按圈解析。
    const c = parseOsu(`${header()}[HitObjects]\n100,100,1000,129,0,0:0:0:0:\n`);
    expect(c.data.hitObjects[0].kind).toBe('circle');
  });

  it('物件按时间稳定排序（ppy OrderBy StartTime）', () => {
    const r = parseOsu(`${header()}[HitObjects]\n100,100,3000,1,0\n100,100,1000,1,0\n200,200,1000,1,0\n`);
    expect(r.data.hitObjects.map((o) => [o.time, o.x])).toEqual([
      [1000, 100],
      [1000, 200],
      [3000, 100],
    ]);
  });

  it('转盘：endTime 解析、位置固定 256,192；v<5 endTime 也 +24', () => {
    const r = parseOsu(`${header(4)}[HitObjects]\n999,999,1000,8,0,2500,0:0:0:0:\n`);
    const o = r.data.hitObjects[0];
    expect(o.kind).toBe('spinner');
    expect(o.x).toBe(256);
    expect(o.y).toBe(192);
    expect(o.time).toBe(1024);
    expect(o.kind === 'spinner' && o.endTime).toBe(2524);
  });
});

describe('[HitObjects] hitSample 尾串', () => {
  it('全字段解析：normalSet:additionSet:index:volume:filename', () => {
    const r = parseOsu(`${header()}[HitObjects]\n100,100,1000,1,0,2:3:4:70:kick.wav\n`);
    expect(r.data.hitObjects[0].hitSample).toMatchObject({
      normalSet: 'soft',
      additionSet: 'drum',
      customIndex: 4,
      volume: 70,
      rawFilename: 'kick.wav',
    });
    expect(r.data.hitObjects[0].raw?.hitSample).toBe('2:3:4:70:kick.wav');
  });

  it('0=inherit 标记：normalSet/additionSet 为 0 时置 inherit 标志', () => {
    const r = parseOsu(`${header()}[HitObjects]\n100,100,1000,1,0,0:0:0:0:\n`);
    const s = r.data.hitObjects[0].hitSample;
    expect(s.normalSetInherit).toBe(true);
    expect(s.additionSetInherit).toBe(true);
  });

  it('additionSet=0 + 显式 normalSet → 跟随 normalSet（ppy EditorAutoBank）', () => {
    const r = parseOsu(`${header()}[HitObjects]\n100,100,1000,5,2,3:0:1:0:\n`);
    const s = r.data.hitObjects[0].hitSample;
    expect(s.normalSet).toBe('drum');
    expect(s.normalSetInherit).toBeUndefined();
    expect(s.additionSetInherit).toBe(true);
  });

  it('非法 bank（42）→ Normal（ppy IsDefined 回退）', () => {
    const r = parseOsu(`${header()}[HitObjects]\n100,100,1000,1,0,42:0:0:0:\n`);
    const s = r.data.hitObjects[0].hitSample;
    expect(s.normalSet).toBe('normal');
    expect(s.normalSetInherit).toBeUndefined();
  });

  it('尾串缺列：只给 bank 时 index/volume 缺省 0，无 filename', () => {
    const r = parseOsu(`${header()}[HitObjects]\n100,100,1000,1,0,2:1\n`);
    const s = r.data.hitObjects[0].hitSample;
    expect(s).toMatchObject({ normalSet: 'soft', customIndex: 0, volume: 0 });
    expect(s.rawFilename).toBeUndefined();
  });

  it('无尾串（行短）= 全继承，无 rawFilename', () => {
    const r = parseOsu(`${header()}[HitObjects]\n100,100,1000,1,0\n`);
    const s = r.data.hitObjects[0].hitSample;
    expect(s.normalSetInherit).toBe(true);
    expect(s.additionSetInherit).toBe(true);
    expect(s.rawFilename).toBeUndefined();
    expect(r.data.hitObjects[0].raw?.hitSample).toBeUndefined();
  });

  it('volume 负值收敛 0（ppy Math.Max(0,…)）', () => {
    const r = parseOsu(`${header()}[HitObjects]\n100,100,1000,1,0,1:1:0:-30:\n`);
    expect(r.data.hitObjects[0].hitSample.volume).toBe(0);
  });
});

describe('[HitObjects] 滑条', () => {
  it('字段序：curve/repeat/length/edgeSounds/edgeSets/extras', () => {
    const r = parseOsu(
      `${header()}[HitObjects]\n100,100,1000,6,8,B|200:100|200:100|300:200,2,300.5,2|0|8,1:0|0:0|2:3,0:0:0:0:\n`,
    );
    const s = r.data.hitObjects[0] as Slider;
    expect(s.kind).toBe('slider');
    expect(s.curvePoints).toEqual([
      { x: 100, y: 100, type: 'B' },
      { x: 200, y: 100 },
      { x: 200, y: 100 },
      { x: 300, y: 200 },
    ]);
    expect(s.spanCount).toBe(2);
    expect(s.pixelLength).toBe(300.5);
    expect(s.edgeSounds).toEqual([
      { whistle: true, finish: false, clap: false },
      { whistle: false, finish: false, clap: false },
      { whistle: false, finish: false, clap: true },
    ]);
    expect(s.edgeSets).toEqual([
      { normalSet: 'normal', additionSet: 'normal', additionSetInherit: true },
      { normalSet: 'normal', additionSet: 'normal', normalSetInherit: true, additionSetInherit: true },
      { normalSet: 'soft', additionSet: 'drum' },
    ]);
    expect(s.hitSound).toEqual({ whistle: false, finish: false, clap: true });
    expect(s.raw?.edgeSounds).toBe('2|0|8');
    expect(s.raw?.edgeSets).toBe('1:0|0:0|2:3');
  });

  it('repeat 原值保留（=span 数）；repeat=0 收敛 1；repeat>9000 丢弃', () => {
    const one = parseOsu(`${header()}[HitObjects]\n100,100,1000,2,0,L|200:100,1,100\n`);
    expect((one.data.hitObjects[0] as Slider).spanCount).toBe(1);
    const zero = parseOsu(`${header()}[HitObjects]\n100,100,1000,2,0,L|200:100,0,100\n`);
    expect((zero.data.hitObjects[0] as Slider).spanCount).toBe(1);
    const huge = parseOsu(`${header()}[HitObjects]\n100,100,1000,2,0,L|200:100,9001,100\n`);
    expect(huge.data.hitObjects).toHaveLength(0);
    expect(huge.warnings).toHaveLength(1);
  });

  it('length=0 → null；length 缺失 → null；负 length → null（ppy Max(0)+0→null）', () => {
    const zeroLen = parseOsu(`${header()}[HitObjects]\n78,193,1000,2,0,L|330:193,1,0\n`);
    expect((zeroLen.data.hitObjects[0] as Slider).pixelLength).toBeNull();
    const missing = parseOsu(`${header()}[HitObjects]\n78,193,1000,2,0,L|330:193,1\n`);
    expect((missing.data.hitObjects[0] as Slider).pixelLength).toBeNull();
    const neg = parseOsu(`${header()}[HitObjects]\n78,193,1000,2,0,L|330:193,1,-5\n`);
    expect((neg.data.hitObjects[0] as Slider).pixelLength).toBeNull();
  });

  it('零长度滑条清 repeats（ppy 启发式）：spanCount=1、节点收敛首尾', () => {
    const r = parseOsu(
      `${header()}[HitObjects]\n100,100,1000,2,0,L|100:100,3,0,2|0|8|0,1:0|0:0|2:3|1:1,0:0:0:0:\n`,
    );
    const s = r.data.hitObjects[0] as Slider;
    expect(s.spanCount).toBe(1);
    expect(s.edgeSounds).toHaveLength(2);
    expect(s.edgeSounds[0]).toEqual({ whistle: true, finish: false, clap: false });
    expect(s.edgeSounds[1]).toEqual({ whistle: false, finish: false, clap: false });
    expect(s.edgeSets).toHaveLength(2);
  });

  it('显式段字母标记到其后首点；红锚点重复点原样保留', () => {
    const r = parseOsu(`${header(128)}[HitObjects]\n63,301,1000,6,0,P|224:57|B|439:298|131:316,1,1040\n`);
    const s = r.data.hitObjects[0] as Slider;
    expect(s.curvePoints).toEqual([
      { x: 63, y: 301, type: 'P' },
      { x: 224, y: 57 },
      { x: 439, y: 298, type: 'B' },
      { x: 131, y: 316 },
    ]);
  });

  it('edgeSounds/edgeSets 缺省：节点跟随物件 hitSound/hitSample bank', () => {
    const r = parseOsu(`${header()}[HitObjects]\n100,100,1000,2,10,L|200:100,2,100\n`);
    const s = r.data.hitObjects[0] as Slider;
    expect(s.edgeSounds).toHaveLength(3);
    expect(s.edgeSounds[1]).toEqual({ whistle: true, finish: false, clap: true });
    expect(s.edgeSets[0]).toMatchObject({ normalSetInherit: true, additionSetInherit: true });
  });

  it('edgeSounds 条目数多于节点数时截断；非法项按 0（ppy TryParse 语义）', () => {
    const r = parseOsu(`${header()}[HitObjects]\n100,100,1000,2,0,L|200:100,1,100,abc|2|8|4\n`);
    const s = r.data.hitObjects[0] as Slider;
    expect(s.edgeSounds).toEqual([
      { whistle: false, finish: false, clap: false },
      { whistle: true, finish: false, clap: false },
    ]);
  });

  it('curve 首点可与头部重合（Catmull 首点重复）；非法曲线串 → warning', () => {
    const dup = parseOsu(`${header()}[HitObjects]\n200,304,1000,2,0,C|200:304|288:304,1,260\n`);
    const s = dup.data.hitObjects[0] as Slider;
    expect(s.curvePoints[0]).toEqual({ x: 200, y: 304, type: 'C' });
    expect(s.curvePoints[1]).toEqual({ x: 200, y: 304 });
    const bad = parseOsu(`${header()}[HitObjects]\n200,304,1000,2,0,B|,1,260\n`);
    expect(bad.data.hitObjects).toHaveLength(0);
    expect(bad.warnings).toHaveLength(1);
  });
});

describe('rawSections / preamble / 未知 section', () => {
  it('未知 section 按序保留并记录锚点（before=下一个已建模 section）', () => {
    const text = `${header()}[General]\nMode: 0\n\n[Foo]\na: b\n\n[Bar]\nc\n\n[Metadata]\nTitle: x\n\n[End]\nz\n`;
    const r = parseOsu(text);
    expect(r.raw.rawSections).toEqual([
      { name: 'Foo', lines: ['a: b', ''], before: 'Metadata' },
      { name: 'Bar', lines: ['c', ''], before: 'Metadata' },
      { name: 'End', lines: ['z'], before: null },
    ]);
  });

  it('storyboard 专用 section（Variables/Fonts）也按未知 section 保留', () => {
    const r = parseOsu(`${header()}[Variables]\n$a=1\n`);
    expect(r.raw.rawSections).toEqual([{ name: 'Variables', lines: ['$a=1'], before: null }]);
  });

  it('首 section 前的额外行进 preamble', () => {
    const r = parseOsu('osu file format v14\n\n// 顶部注释\n[General]\nMode: 0\n');
    expect(r.raw.preamble).toEqual(['', '// 顶部注释']);
  });

  it('输出结构：raw === data.raw，warnings 携带行号/原文/原因', () => {
    const r = parseOsu(`${header()}[HitObjects]\nbad\n`);
    expect(r.raw).toBe(r.data.raw);
    expect(r.warnings[0]).toMatchObject({ line: 4, text: 'bad' });
    expect(typeof r.warnings[0].reason).toBe('string');
  });
});
