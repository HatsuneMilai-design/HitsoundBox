// hitsound/beatmapSamples.ts 测试（2026-10-08 自定义音效重做 阶段 1a）：
// 谱面音效文件的 ppy 命名与查找规则——
// - 文件名 `{bank}-{name}{序号}`：序号 1 不带后缀（soft-hitclap.wav），≥2 带数字（soft-hitclap2.wav）；
// - 查找：序号 0 不用谱面音效；序号 1 → `{bank}-{name}` → `{name}`；
//   2026-10-13 用户确认每个序号独立：序号 N≥2 只查 `{bank}-{name}N`，没有直接默认。

import { describe, expect, it } from 'vitest';
import {
  BEATMAP_SAMPLE_NAMES,
  parseSampleFileKey,
  sampleFileKey,
  sampleFileKeyOf,
  sampleLookupKeys,
} from '@/editor/hitsound/beatmapSamples';

describe('sampleFileKey：自动命名', () => {
  it('序号 1 不带后缀，≥2 带数字', () => {
    expect(sampleFileKey('soft', 'hitclap', 1)).toBe('soft-hitclap');
    expect(sampleFileKey('soft', 'hitclap', 2)).toBe('soft-hitclap2');
    expect(sampleFileKey('drum', 'sliderslide', 13)).toBe('drum-sliderslide13');
  });

  it('子音效清单 = 谱面可自定义的带 bank 样本', () => {
    expect(BEATMAP_SAMPLE_NAMES).toEqual([
      'hitnormal',
      'hitwhistle',
      'hitfinish',
      'hitclap',
      'slidertick',
      'sliderslide',
      'sliderwhistle',
    ]);
  });
});

describe('sampleFileKeyOf：文件名 → 查找键（小写、去目录与扩展名）', () => {
  it('去扩展名与目录、转小写', () => {
    expect(sampleFileKeyOf('Soft-HitClap2.WAV')).toBe('soft-hitclap2');
    expect(sampleFileKeyOf('sub/dir/normal-hitnormal.ogg')).toBe('normal-hitnormal');
    expect(sampleFileKeyOf('kick')).toBe('kick');
  });
});

describe('parseSampleFileKey：识别谱面音效文件', () => {
  it('合法命名 → 音效组 / 子音效 / 序号', () => {
    expect(parseSampleFileKey('soft-hitclap')).toEqual({ bank: 'soft', name: 'hitclap', index: 1 });
    expect(parseSampleFileKey('normal-hitnormal2')).toEqual({ bank: 'normal', name: 'hitnormal', index: 2 });
    expect(parseSampleFileKey('drum-sliderwhistle15')).toEqual({ bank: 'drum', name: 'sliderwhistle', index: 15 });
  });

  it('ppy 永远查不到的名字 → null（后缀 0/1、前导 0、未知组或子音效）', () => {
    for (const k of ['soft-hitclap1', 'soft-hitclap0', 'soft-hitclap02', 'loud-hitclap', 'soft-kick2', 'hitclap', 'kick']) {
      expect(parseSampleFileKey(k), k).toBeNull();
    }
  });
});

describe('sampleLookupKeys：独立序号查找', () => {
  it('序号 0 → 不查谱面音效（只用默认）', () => {
    expect(sampleLookupKeys('soft', 'hitclap', 0)).toEqual([]);
  });

  it('序号 1 → {bank}-{name} → {name}', () => {
    expect(sampleLookupKeys('soft', 'hitclap', 1)).toEqual(['soft-hitclap', 'hitclap']);
  });

  it('序号 N≥2 只查 {bank}-{name}N，不借用序号 1 或通用文件', () => {
    expect(sampleLookupKeys('drum', 'hitwhistle', 3)).toEqual(['drum-hitwhistle3']);
    expect(sampleLookupKeys('soft', 'hitclap', 2)).toEqual(['soft-hitclap2']);
    expect(sampleLookupKeys('normal', 'sliderslide', 10)).toEqual(['normal-sliderslide10']);
  });
});
