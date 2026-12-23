// Phase 9：export/oszExport.ts —— .osz 打包（F.4 权限约束）。
// 覆盖：打包内容（.osu/音频/背景/引用音效）、内嵌样本不随包且清单明示、
// 非库/畸形引用绝不入包、抓取失败降级、文件名净化与冲突去重（.osu 引用同步）、
// 下载文件名、导出报告完整性。

import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import type { EditorBeatmapData } from '@/editor/beatmap/types';
import { buildOsz, oszExportFilename, type OszExportInput } from '@/editor/export/oszExport';
import { parseOsu } from '@/editor/import/osuParser';

function osuText(): string {
  return [
    'osu file format v14',
    '',
    '[General]',
    'AudioFilename: song.mp3',
    'Mode: 0',
    '',
    '[Metadata]',
    'Title:Test Song',
    'Artist:Test Artist',
    'Creator:mapper',
    'Version:Hard',
    '',
    '[Difficulty]',
    'HPDrainRate:5',
    'CircleSize:4',
    'OverallDifficulty:8',
    'ApproachRate:9',
    'SliderMultiplier:1.4',
    'SliderTickRate:1',
    '',
    '[Events]',
    '0,0,"bg.jpg",0,0',
    '1,0,"video.mp4"',
    '',
    '[TimingPoints]',
    '0,500,4,2,1,80,1,0',
    '',
    '[HitObjects]',
    '256,192,1000,1,0,0:0:0:0:',
    '256,192,2000,1,0,0:0:0:0:',
  ].join('\n');
}

function makeBeatmap(): EditorBeatmapData {
  const data = parseOsu(osuText()).data;
  // 物件 0 绑定库条目 A；物件 1 不绑定（模拟内嵌样本引用）。
  data.hitObjects[0].hitSample.sampleRef = { kind: 'library', entryKey: '|hits/kick.wav' };
  data.hitObjects[1].hitSample.rawFilename = 'embedded-tom.wav';
  // 谱面音效文件表：导入时原有的内嵌文件（2026-10-08 起随包导出）。
  data.sampleFiles = { 'embedded-tom': { kind: 'embedded', filename: 'embedded-tom.wav' } };
  return data;
}

function bytes(tag: string, len = 16): Uint8Array {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = tag.charCodeAt(i % tag.length);
  return out;
}

function baseInput(overrides: Partial<OszExportInput> = {}): OszExportInput {
  return {
    beatmap: makeBeatmap(),
    sampleMap: { '|hits/kick.wav': 'kick.wav' },
    audio: { filename: 'song.mp3', bytes: bytes('AUDIO', 64) },
    background: { filename: 'bg.jpg', bytes: bytes('JPEG', 32) },
    loadEmbeddedSample: async (filename) => (filename === 'embedded-tom.wav' ? bytes('TOM', 20) : null),
    fetchSample: async () => bytes('SAMPLE', 24),
    ...overrides,
  };
}

describe('buildOsz：打包内容', () => {
  it('.osu + 音频 + 背景 + 引用音效全部入包；报告 files 齐全', async () => {
    const { bytes: zip, report } = await buildOsz(baseInput());
    const names = Object.keys(unzipSync(zip));
    expect(names).toContain('Test Artist - Test Song (mapper) [Hard].osu');
    expect(names).toContain('song.mp3');
    expect(names).toContain('bg.jpg');
    expect(names).toContain('kick.wav');
    expect(report.files.map((f) => f.name).sort()).toEqual([
      'Test Artist - Test Song (mapper) [Hard].osu',
      'bg.jpg',
      'embedded-tom.wav',
      'kick.wav',
      'song.mp3',
    ]);
    for (const f of report.files) expect(f.size).toBeGreaterThan(0);
  });

  it('.osu 内 hitSample 文件名 = sampleMap 映射名；AudioFilename 与包内音频一致', async () => {
    const { bytes: zip } = await buildOsz(baseInput());
    const entries = unzipSync(zip);
    const osuName = Object.keys(entries).find((n) => n.endsWith('.osu'))!;
    const text = strFromU8(entries[osuName]);
    expect(text).toContain('AudioFilename: song.mp3');
    expect(text).toContain('0:0:0:0:kick.wav');
  });

  it('谱面音效文件表随包导出（2026-10-08 用户定）：内嵌文件用原名、字节原样', async () => {
    const { bytes: zip, report } = await buildOsz(baseInput());
    const entries = unzipSync(zip);
    expect(entries['embedded-tom.wav']).toEqual(bytes('TOM', 20));
    expect(report.skipped.find((s) => s.name === 'embedded-tom.wav')).toBeUndefined();
  });

  it('音效库来源的谱面音效：按查找键命名（扩展名取条目路径），抓取入包', async () => {
    const beatmap = makeBeatmap();
    beatmap.sampleFiles['soft-hitclap2'] = { kind: 'library', entryKey: '/community/3|packs/Clap Big.ogg' };
    const fetchSample = vi.fn(async (url: string) => bytes(url.includes('Clap') ? 'CLAP' : 'S', 24));
    const { bytes: zip } = await buildOsz(baseInput({ beatmap, fetchSample }));
    const entries = unzipSync(zip);
    expect(entries['soft-hitclap2.ogg']).toEqual(bytes('CLAP', 24));
    expect(fetchSample).toHaveBeenCalledWith('/community/3/packs/Clap%20Big.ogg');
  });

  it('sampleMap 里只被谱面音效引用的条目不重复打包（逐物件段只打包物件实际引用的条目）', async () => {
    const beatmap = makeBeatmap();
    beatmap.sampleFiles['soft-hitclap2'] = { kind: 'library', entryKey: '|packs/clap.wav' };
    const fetchSample = vi.fn(async () => bytes('S', 24));
    const { bytes: zip } = await buildOsz(
      baseInput({ beatmap, fetchSample, sampleMap: { '|hits/kick.wav': 'kick.wav', '|packs/clap.wav': 'clap.wav' } }),
    );
    const names = Object.keys(unzipSync(zip));
    expect(names).toContain('soft-hitclap2.wav');
    expect(names).not.toContain('clap.wav');
    expect(fetchSample).toHaveBeenCalledTimes(2); // kick（物件）+ soft-hitclap2（谱面音效）
  });

  it('内嵌字节取不到 → 跳过清单记录（不静默）', async () => {
    const { report } = await buildOsz(baseInput({ loadEmbeddedSample: async () => null }));
    expect(report.skipped.find((s) => s.name === 'embedded-tom.wav')?.reason).toContain('谱面音效');
  });

  it('谱面音效文件名优先占用：逐物件引用音效同名时改名 -2（.osu 引用同步），谱面音效名不变', async () => {
    const beatmap = makeBeatmap();
    beatmap.sampleFiles.kick = { kind: 'embedded', filename: 'kick.wav' };
    const { bytes: zip } = await buildOsz(
      baseInput({ beatmap, loadEmbeddedSample: async (f) => (f === 'kick.wav' ? bytes('EMBKICK', 20) : bytes('TOM', 20)) }),
    );
    const entries = unzipSync(zip);
    expect(entries['kick.wav']).toEqual(bytes('EMBKICK', 20));
    expect(entries['kick-2.wav']).toBeTruthy();
    const osuName = Object.keys(entries).find((n) => n.endsWith('.osu'))!;
    expect(strFromU8(entries[osuName])).toContain('0:0:0:0:kick-2.wav');
  });

  it('畸形 entryKey（非库条目）绝不入包：不发起抓取，跳过清单记录', async () => {
    const fetchSample = vi.fn(async () => bytes('S'));
    const beatmap = makeBeatmap();
    beatmap.hitObjects[1].hitSample.sampleRef = { kind: 'library', entryKey: 'malformed-no-separator' };
    const { bytes: zip, report } = await buildOsz(
      baseInput({
        beatmap,
        sampleMap: { '|hits/kick.wav': 'kick.wav', 'malformed-no-separator': 'evil.wav' },
        fetchSample,
      }),
    );
    // 只对合法 entryKey 抓取一次。
    expect(fetchSample).toHaveBeenCalledTimes(1);
    expect(fetchSample).toHaveBeenCalledWith('/sounds/hits/kick.wav');
    expect(Object.keys(unzipSync(zip))).not.toContain('evil.wav');
    expect(report.skipped.some((s) => s.name === 'evil.wav')).toBe(true);
  });

  it('引用音效抓取失败 → 跳过清单记录，包仍产出（.osu 引用保留待重导回配）', async () => {
    const { bytes: zip, report } = await buildOsz(
      baseInput({ fetchSample: async () => Promise.reject(new Error('HTTP 404')) }),
    );
    expect(Object.keys(unzipSync(zip))).not.toContain('kick.wav');
    expect(report.skipped.find((s) => s.name === 'kick.wav')?.reason).toContain('抓取失败');
    expect(Object.keys(unzipSync(zip))).toContain('song.mp3');
  });

  it('样本名与音频名冲突 → 明确拒绝导出，避免谱面音效被改名', async () => {
    const beatmap = makeBeatmap();
    beatmap.general.audioFilename = 'kick.wav';
    await expect(buildOsz(
      baseInput({ beatmap, audio: { filename: 'kick.wav', bytes: bytes('AUDIO', 64) } }),
    )).rejects.toThrow('同名');
  });

  it('音频名含非法字符 → 净化入包且 .osu AudioFilename 同步净化', async () => {
    const beatmap = makeBeatmap();
    beatmap.general.audioFilename = 'so<ng>:.mp3';
    const { bytes: zip } = await buildOsz(
      baseInput({ beatmap, audio: { filename: 'so<ng>:.mp3', bytes: bytes('A', 64) } }),
    );
    const entries = unzipSync(zip);
    expect(Object.keys(entries)).toContain('song.mp3');
    const osuName = Object.keys(entries).find((n) => n.endsWith('.osu'))!;
    expect(strFromU8(entries[osuName])).toContain('AudioFilename: song.mp3');
  });

  it('无音频 → 跳过清单说明，包内无音频文件', async () => {
    const { bytes: zip, report } = await buildOsz(baseInput({ audio: null }));
    expect(Object.keys(unzipSync(zip))).not.toContain('song.mp3');
    expect(report.skipped.some((s) => s.reason.includes('音频'))).toBe(true);
  });

  it('视频不随包导出（保留 .osu 引用），跳过清单说明', async () => {
    const { bytes: zip, report } = await buildOsz(baseInput());
    const names = Object.keys(unzipSync(zip));
    expect(names).not.toContain('video.mp4');
    expect(report.skipped.find((s) => s.name === 'video.mp4')?.reason).toContain('视频');
    const osuName = names.find((n) => n.endsWith('.osu'))!;
    expect(strFromU8(unzipSync(zip)[osuName])).toContain('video.mp4'); // 引用保留
  });

  it('空 metadata → 文件名为 beatmap.osz 兜底；导出 .osu 仍可解包', async () => {
    const beatmap = makeBeatmap();
    beatmap.metadata = { ...beatmap.metadata, artist: '', title: '', creator: '', version: '' };
    const { filename } = await buildOsz(baseInput({ beatmap }));
    expect(filename).toBe('beatmap.osz');
  });
});

describe('buildOsz：谱面集其余难度一并导出（2026-10-08，lazer 导出谱面包）', () => {
  const HARD = 'Test Artist - Test Song (mapper) [Hard].osu';
  const EASY = 'Test Artist - Test Song (mapper) [Easy].osu';

  function easyBeatmap(bg = 'bg.jpg', version = 'Easy'): EditorBeatmapData {
    const d = parseOsu(osuText().replace('Version:Hard', `Version:${version}`).replace('"bg.jpg"', `"${bg}"`)).data;
    d.hitObjects[0].hitSample.sampleRef = { kind: 'library', entryKey: '|hits/snare.wav' };
    return d;
  }

  it('其余 osu!standard 难度各自序列化入包：AudioFilename / 背景引用与包内文件一致', async () => {
    const { bytes: zip } = await buildOsz(
      baseInput({ otherDifficulties: [{ kind: 'beatmap', beatmap: easyBeatmap(), sampleMap: { '|hits/snare.wav': 'snare.wav' } }] }),
    );
    const entries = unzipSync(zip);
    expect(Object.keys(entries)).toContain(HARD);
    const easy = strFromU8(entries[EASY]);
    expect(easy).toMatch(/Version:\s*Easy/);
    expect(easy).toContain('AudioFilename: song.mp3');
    expect(easy).toContain('"bg.jpg"');
  });

  it('其余难度逐物件引用的音效库音效也入包，.osu 引用名与包内一致', async () => {
    const fetchSample = vi.fn(async () => bytes('SAMPLE', 24));
    const { bytes: zip } = await buildOsz(
      baseInput({ fetchSample, otherDifficulties: [{ kind: 'beatmap', beatmap: easyBeatmap(), sampleMap: { '|hits/snare.wav': 'snare.wav' } }] }),
    );
    const entries = unzipSync(zip);
    expect(Object.keys(entries)).toContain('snare.wav');
    expect(Object.keys(entries)).toContain('kick.wav');
    expect(strFromU8(entries[EASY])).toContain('0:0:0:0:snare.wav');
    expect(strFromU8(entries[HARD])).toContain('0:0:0:0:kick.wav');
  });

  it('其他模式的难度：原文原名写回', async () => {
    const text = ['osu file format v14', '', '[General]', 'AudioFilename: song.mp3', 'Mode: 1', ''].join('\n');
    const { bytes: zip } = await buildOsz(baseInput({ otherDifficulties: [{ kind: 'raw', filename: 'x [Taiko].osu', text }] }));
    expect(strFromU8(unzipSync(zip)['x [Taiko].osu'])).toBe(text);
  });

  it('其余难度用不同背景 → 该背景入包且 .osu 引用一致；背景字节缺失 → 跳过清单说明', async () => {
    const withBg = await buildOsz(
      baseInput({
        otherDifficulties: [{ kind: 'beatmap', beatmap: easyBeatmap('easy.jpg'), sampleMap: {} }],
        extraBackgrounds: [{ filename: 'easy.jpg', bytes: bytes('EASY', 8) }],
      }),
    );
    const entries = unzipSync(withBg.bytes);
    expect(entries['easy.jpg']).toHaveLength(8);
    expect(strFromU8(entries[EASY])).toContain('"easy.jpg"');

    const without = await buildOsz(baseInput({ otherDifficulties: [{ kind: 'beatmap', beatmap: easyBeatmap('easy.jpg'), sampleMap: {} }] }));
    expect(without.report.skipped.some((s) => s.name === 'easy.jpg')).toBe(true);
  });

  it('难度 .osu 同名 → 去重改名，不互相覆盖', async () => {
    const { bytes: zip } = await buildOsz(baseInput({ otherDifficulties: [{ kind: 'beatmap', beatmap: easyBeatmap('bg.jpg', 'Hard'), sampleMap: {} }] }));
    const osuNames = Object.keys(unzipSync(zip)).filter((n) => n.endsWith('.osu')).sort();
    expect(osuNames).toEqual([HARD, 'Test Artist - Test Song (mapper) [Hard]-2.osu'].sort());
  });

  it('忽略兄弟难度过期 sampleFiles 快照：当前已移除的槽位不会入包或报缺失', async () => {
    const staleEasy = easyBeatmap('bg.jpg');
    staleEasy.sampleFiles = { 'normal-hitclap': { kind: 'embedded', filename: 'normal-hitclap.wav' } };
    const { bytes: zip, report } = await buildOsz(
      baseInput({ otherDifficulties: [{ kind: 'beatmap', beatmap: staleEasy, sampleMap: {} }] }),
    );
    const entries = unzipSync(zip);
    expect(entries['normal-hitclap.wav']).toBeUndefined();
    expect(report.skipped.some((s) => s.name === 'normal-hitclap.wav')).toBe(false);
  });
});

describe('oszExportFilename', () => {
  it('{artist} - {title} ({creator}).osz，非法字符净化', () => {
    const m = makeBeatmap().metadata;
    expect(oszExportFilename(m)).toBe('Test Artist - Test Song (mapper).osz');
    expect(oszExportFilename({ ...m, artist: 'A/B:C', title: 'T*?' })).toBe('ABC - T (mapper).osz');
  });
});
