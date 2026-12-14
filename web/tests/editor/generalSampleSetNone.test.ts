// General「SampleSet: None」原样写回（2026-10-09 整蛊图往返测试发现：原先写成 Normal；按 lazer 两者等价，但原样更稳妥）。

import { describe, expect, it } from 'vitest';
import { parseOsu } from '@/editor/import/osuParser';
import { serializeOsu } from '@/editor/export/osuWriter';

const osu = (sampleSet: string) => `osu file format v14

[General]
AudioFilename: audio.mp3
SampleSet: ${sampleSet}
Mode: 0

[Metadata]
Title:t
Artist:a
Creator:c
Version:v

[Difficulty]
CircleSize:4

[TimingPoints]
0,500,4,0,0,100,1,0

[HitObjects]
256,192,1000,1,0,0:0:0:0:
`;

const generalSampleSet = (text: string) => text.match(/^SampleSet: (.+)$/m)?.[1]?.trim();

describe('General SampleSet: None', () => {
  it('None → 模型按 normal 用，导出原样写 None', () => {
    const r = parseOsu(osu('None'));
    expect(r.data.general.sampleSet).toBe('normal');
    expect(generalSampleSet(serializeOsu(r.data, { formatVersion: r.formatVersion }))).toBe('None');
  });

  it('数值 0 同 None', () => {
    const r = parseOsu(osu('0'));
    expect(generalSampleSet(serializeOsu(r.data, { formatVersion: r.formatVersion }))).toBe('None');
  });

  it('Normal 照旧写 Normal；改成别的音效组后按新值写', () => {
    const n = parseOsu(osu('Normal'));
    expect(generalSampleSet(serializeOsu(n.data, { formatVersion: n.formatVersion }))).toBe('Normal');
    const r = parseOsu(osu('None'));
    r.data.general.sampleSet = 'soft';
    expect(generalSampleSet(serializeOsu(r.data, { formatVersion: r.formatVersion }))).toBe('Soft');
  });
});
