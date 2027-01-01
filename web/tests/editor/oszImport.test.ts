// Phase 9：import/oszImport.ts —— .osz 解包/难度枚举/文件分类/样本回配编排。
// 测试内即时构造 .osz（fflate zipSync + 最小 .osu 文本 + 合成字节），不依赖外部文件。
// 覆盖：多难度枚举与 Mode≠0 不可选、无 .osu、嵌套目录、中文文件名、音频精确/回退查找、
// 样本分类（音频轨 vs 样本 vs 背景 vs 视频/storyboard/皮肤）、样本全部内嵌并登记进谱面音效文件表
// （2026-10-08：不再回配音效库）、导入报告完整性、warnings 透传。

import { strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { OsuModeError } from '@/editor/import/osuParser';
import {
  classifyOszFiles,
  importOsz,
  openableDifficulties,
  probeOsuDifficulty,
  unzipOsz,
} from '@/editor/import/oszImport';

// ---------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------

function osuText(
  overrides: { audio?: string; version?: string; mode?: number; bg?: string; extraEvents?: string[]; objects?: string[] } = {},
): string {
  const lines = [
    'osu file format v14',
    '',
    '[General]',
    `AudioFilename: ${overrides.audio ?? 'song.mp3'}`,
    ...(overrides.mode !== undefined ? [`Mode: ${overrides.mode}`] : ['Mode: 0']),
    '',
    '[Metadata]',
    'Title:Test Song',
    'Artist:Test Artist',
    'Creator:mapper',
    `Version:${overrides.version ?? 'Hard'}`,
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
    `0,0,"${overrides.bg ?? 'bg.jpg'}",0,0`,
    '1,0,"video.mp4"',
    ...(overrides.extraEvents ?? []),
    '',
    '[TimingPoints]',
    '0,500,4,2,1,80,1,0',
    '',
    '[HitObjects]',
    ...(overrides.objects ?? ['256,192,1000,1,0,0:0:0:0:']),
  ];
  return lines.join('\n');
}

/** 合成字节（内容无关，只区分文件）。 */
function bytes(tag: string, len = 16): Uint8Array {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = tag.charCodeAt(i % tag.length);
  return out;
}

function makeOsz(files: Record<string, string | Uint8Array>): Uint8Array {
  const encoded: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(files)) encoded[k] = typeof v === 'string' ? strToU8(v) : v;
  return zipSync(encoded);
}

const SAMPLE_OBJECTS = [
  '256,192,1000,1,0,0:0:0:0:kick.wav',
  '256,192,1500,1,0,0:0:0:0:kick.wav',
  '256,192,2000,1,0,0:0:0:0:multi.wav',
  '256,192,3000,1,0,0:0:0:0:mystery.wav',
];

function fullOsz(): Uint8Array {
  return makeOsz({
    'artist - title (mapper) [Hard].osu': osuText({ objects: SAMPLE_OBJECTS }),
    'song.mp3': bytes('AUDIO', 64),
    'bg.jpg': bytes('JPEG', 32),
    'kick.wav': bytes('KICK', 24),
    'multi.wav': bytes('MULTI', 24),
    'mystery.wav': bytes('MYSTERY', 24),
    'soft-hitclap2.wav': bytes('CLAP2', 24),
    'normal-hitnormal.wav': bytes('NORMAL', 24),
    'video.mp4': bytes('VIDEO', 128),
    'story.osb': strToU8('[Events]\nSprite,Pass,Centre,"sprite.png",320,240\n'),
    'skin.ini': strToU8('[General]\nName: test\n'),
  });
}

// ---------------------------------------------------------------------------
// 解包与难度枚举
// ---------------------------------------------------------------------------

describe('unzipOsz：解包与难度枚举', () => {
  it('多难度：全部枚举，Mode≠0 标记不可选', () => {
    const data = makeOsz({
      'a [Hard].osu': osuText({ version: 'Hard' }),
      'b [Easy].osu': osuText({ version: 'Easy' }),
      'c [Taiko].osu': osuText({ version: 'Taiko', mode: 1 }),
      'song.mp3': bytes('A'),
    });
    const archive = unzipOsz(data);
    expect(archive.difficulties).toHaveLength(3);
    const byVersion = Object.fromEntries(archive.difficulties.map((d) => [d.version, d]));
    expect(byVersion['Hard'].selectable).toBe(true);
    expect(byVersion['Easy'].selectable).toBe(true);
    expect(byVersion['Taiko'].selectable).toBe(false);
    expect(byVersion['Taiko'].mode).toBe(1);
    expect(byVersion['Hard'].artist).toBe('Test Artist');
    expect(byVersion['Hard'].title).toBe('Test Song');
    expect(byVersion['Hard'].creator).toBe('mapper');
  });

  it('无 .osu → difficulties 为空（importOsz 抛错）', async () => {
    const archive = unzipOsz(makeOsz({ 'song.mp3': bytes('A') }));
    expect(archive.difficulties).toHaveLength(0);
    await expect(importOsz(archive)).rejects.toThrow(/\.osu/);
  });

  it('嵌套目录内的 .osu 也能枚举（entryName 保留路径）', () => {
    const archive = unzipOsz(makeOsz({ 'nested/dir/map.osu': osuText(), 'song.mp3': bytes('A') }));
    expect(archive.difficulties).toHaveLength(1);
    expect(archive.difficulties[0].entryName).toBe('nested/dir/map.osu');
  });

  it('中文文件名（.osu 与资源）正常解包', () => {
    const archive = unzipOsz(
      makeOsz({ '测试谱面 [难].osu': osuText(), '音频文件.mp3': bytes('A'), '音效-kick.wav': bytes('K') }),
    );
    expect(archive.difficulties[0].entryName).toBe('测试谱面 [难].osu');
    expect(Object.keys(archive.entries)).toContain('音频文件.mp3');
    expect(Object.keys(archive.entries)).toContain('音效-kick.wav');
  });

  it('损坏的 zip → 抛错', () => {
    expect(() => unzipOsz(new Uint8Array([1, 2, 3, 4]))).toThrow();
  });

  it('视频文件字节跳过解压（名称进 skippedEntries，省内存）', () => {
    const archive = unzipOsz(fullOsz());
    expect(archive.skippedEntries).toContain('video.mp4');
    expect(archive.entries['video.mp4']).toBeUndefined();
  });
});

describe('probeOsuDifficulty', () => {
  it('提取 mode 与 metadata；缺 Mode 行默认 0', () => {
    const p = probeOsuDifficulty(osuText({ mode: 3 }));
    expect(p).toMatchObject({ mode: 3, artist: 'Test Artist', title: 'Test Song', creator: 'mapper', version: 'Hard' });
    const noMode = osuText().replace('Mode: 0\n', '');
    expect(probeOsuDifficulty(noMode).mode).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 文件分类与音频查找
// ---------------------------------------------------------------------------

describe('classifyOszFiles：音频轨 vs 样本 vs 其他', () => {
  it('AudioFilename 精确命中 → 音频轨；其余音频扩展名文件为样本', () => {
    const archive = unzipOsz(fullOsz());
    const c = classifyOszFiles(archive, { audioFilename: 'song.mp3', backgroundFilename: 'bg.jpg' });
    expect(c.audio?.entryName).toBe('song.mp3');
    expect(c.audio?.fromFallback).toBe(false);
    expect(c.background?.entryName).toBe('bg.jpg');
    expect(c.samples.map((s) => s.entryName).sort()).toEqual(
      ['kick.wav', 'multi.wav', 'mystery.wav', 'normal-hitnormal.wav', 'soft-hitclap2.wav'].sort(),
    );
    expect(c.videos).toEqual(['video.mp4']);
    expect(c.storyboards).toEqual(['story.osb']);
    expect(c.skins).toEqual(['skin.ini']);
  });

  it('AudioFilename 缺失 → 回退到包内唯一音频文件（fromFallback）', () => {
    const archive = unzipOsz(
      makeOsz({ 'a.osu': osuText({ audio: 'missing.mp3' }), 'only-song.ogg': bytes('SONG', 32) }),
    );
    const c = classifyOszFiles(archive, { audioFilename: 'missing.mp3', backgroundFilename: 'bg.jpg' });
    expect(c.audio?.entryName).toBe('only-song.ogg');
    expect(c.audio?.fromFallback).toBe(true);
    expect(c.samples).toHaveLength(0);
  });

  it('回退多音频文件：优先 mp3/ogg（确定性排序），hitsound wav 不被误选', () => {
    const archive = unzipOsz(
      makeOsz({
        'a.osu': osuText({ audio: 'missing.mp3' }),
        'zzz-hitsound.wav': bytes('H'),
        'real-song.mp3': bytes('S'),
      }),
    );
    const c = classifyOszFiles(archive, { audioFilename: 'missing.mp3' });
    expect(c.audio?.entryName).toBe('real-song.mp3');
    expect(c.audio?.fromFallback).toBe(true);
  });

  it('AudioFilename 大小写/目录差异 → basename 命中（非回退）', () => {
    const archive = unzipOsz(makeOsz({ 'a.osu': osuText(), 'SONG.MP3': bytes('A', 32) }));
    const c = classifyOszFiles(archive, { audioFilename: 'Song.mp3' });
    expect(c.audio?.entryName).toBe('SONG.MP3');
    expect(c.audio?.fromFallback).toBe(false);
  });

  it('无任何音频 → audio null', () => {
    const archive = unzipOsz(makeOsz({ 'a.osu': osuText() }));
    expect(classifyOszFiles(archive, { audioFilename: 'song.mp3' }).audio).toBeNull();
  });

  it('events.background 文件缺失 → background null（不做任意图片回退）', () => {
    const archive = unzipOsz(makeOsz({ 'a.osu': osuText(), 'song.mp3': bytes('A'), 'sprite.png': bytes('P') }));
    const c = classifyOszFiles(archive, { audioFilename: 'song.mp3', backgroundFilename: 'bg.jpg' });
    expect(c.background).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 导入编排
// ---------------------------------------------------------------------------

describe('importOsz：编排与导入报告', () => {
  it('样本全部内嵌并登记进谱面音效文件表；物件保留 rawFilename，不再回配音效库（2026-10-08）', async () => {
    const result = await importOsz(unzipOsz(fullOsz()));
    const objs = result.data.hitObjects;
    for (const o of objs) expect(o.hitSample.sampleRef).toBeUndefined();
    expect(objs[0].hitSample.rawFilename).toBe('kick.wav');
    expect(objs[2].hitSample.rawFilename).toBe('multi.wav');

    const r = result.report;
    expect(r.samplesEmbedded.map((x) => x.filename).sort()).toEqual(
      ['kick.wav', 'multi.wav', 'mystery.wav', 'normal-hitnormal.wav', 'soft-hitclap2.wav'].sort(),
    );
    expect(r.beatmapSampleCount).toBe(2); // 合法 {bank}-{name}{序号} 命名的谱面音效
    expect(result.embeddedSampleFiles.map((f) => f.filename).sort()).toEqual(r.samplesEmbedded.map((x) => x.filename).sort());
    expect(result.data.sampleFiles).toEqual({
      kick: { kind: 'embedded', filename: 'kick.wav' },
      multi: { kind: 'embedded', filename: 'multi.wav' },
      mystery: { kind: 'embedded', filename: 'mystery.wav' },
      'normal-hitnormal': { kind: 'embedded', filename: 'normal-hitnormal.wav' },
      'soft-hitclap2': { kind: 'embedded', filename: 'soft-hitclap2.wav' },
    });
  });

  it('同查找键多个文件（不同扩展名）→ wav 优先于 ogg / mp3', async () => {
    const result = await importOsz(
      unzipOsz(
        makeOsz({
          'a.osu': osuText(),
          'song.mp3': bytes('A'),
          'drum-hitwhistle3.ogg': bytes('O'),
          'drum-hitwhistle3.wav': bytes('W'),
          'soft-hitfinish.mp3': bytes('M'),
          'soft-hitfinish.ogg': bytes('G'),
        }),
      ),
    );
    expect(result.data.sampleFiles['drum-hitwhistle3']).toEqual({ kind: 'embedded', filename: 'drum-hitwhistle3.wav' });
    expect(result.data.sampleFiles['soft-hitfinish']).toEqual({ kind: 'embedded', filename: 'soft-hitfinish.ogg' });
  });

  it('音频与背景随结果返回；音频回退在报告中标记', async () => {
    const result = await importOsz(unzipOsz(fullOsz()));
    expect(result.audio?.filename).toBe('song.mp3');
    expect(result.audio?.bytes).toHaveLength(64);
    expect(result.background?.filename).toBe('bg.jpg');
    expect(result.report.audio).toEqual({ filename: 'song.mp3', size: 64, fromFallback: false });
    expect(result.report.background).toEqual({ filename: 'bg.jpg', size: 32 });
  });

  it('不支持清单：storyboard 文件 / 视频 / 皮肤 / 谱面内 storyboard 事件行', async () => {
    const data = makeOsz({
      'a.osu': osuText({ extraEvents: ['Sprite,Pass,Centre,"sprite.png",320,240'] }),
      'song.mp3': bytes('A'),
      'bg.jpg': bytes('J'),
      'video.mp4': bytes('V'),
      'story.osb': strToU8('[Events]\n'),
      'skin.ini': strToU8('x'),
    });
    const result = await importOsz(unzipOsz(data));
    const u = result.report.unsupported.join('\n');
    expect(u).toContain('story.osb');
    expect(u).toContain('video.mp4');
    expect(u).toContain('skin.ini');
    expect(u).toContain('storyboard');
  });

  it('多难度：选择指定难度导入；Mode≠0 的难度选择抛 OsuModeError', async () => {
    const archive = unzipOsz(
      makeOsz({
        'a [Hard].osu': osuText({ version: 'Hard' }),
        'b [Easy].osu': osuText({ version: 'Easy' }),
        'c [Taiko].osu': osuText({ version: 'Taiko', mode: 1 }),
        'song.mp3': bytes('A'),
      }),
    );
    const easy = await importOsz(archive, { difficultyEntry: 'b [Easy].osu' });
    expect(easy.data.metadata.version).toBe('Easy');
    expect(easy.report.difficulties).toHaveLength(3);
    await expect(importOsz(archive, { difficultyEntry: 'c [Taiko].osu' })).rejects.toBeInstanceOf(OsuModeError);
  });

  it('全部难度非 std → 抛 OsuModeError', async () => {
    const archive = unzipOsz(makeOsz({ 'c [Taiko].osu': osuText({ mode: 1 }), 'song.mp3': bytes('A') }));
    await expect(importOsz(archive)).rejects.toBeInstanceOf(OsuModeError);
  });

  it('解析 warnings 透传进报告', async () => {
    const archive = unzipOsz(
      makeOsz({
        'a.osu': osuText({ objects: ['broken line here', '256,192,1000,1,0,0:0:0:0:'] }),
        'song.mp3': bytes('A'),
      }),
    );
    const result = await importOsz(archive);
    expect(result.report.warnings.length).toBeGreaterThan(0);
    expect(result.data.hitObjects).toHaveLength(1);
  });

  it('嵌套目录样本保留相对路径，不覆盖根目录的隐式音效槽', async () => {
    const archive = unzipOsz(
      makeOsz({
        'a.osu': osuText({ objects: ['256,192,1000,1,0,0:0:0:0:kick.wav'] }),
        'song.mp3': bytes('A'),
        'hitsounds/Soft-HitClap2.wav': bytes('K'),
      }),
    );
    const result = await importOsz(archive);
    expect(result.embeddedSampleFiles.map((f) => f.filename)).toEqual(['hitsounds/Soft-HitClap2.wav']);
    expect(result.data.sampleFiles['hitsounds/soft-hitclap2.wav']).toEqual({ kind: 'embedded', filename: 'hitsounds/Soft-HitClap2.wav' });
    expect(result.data.sampleFiles['soft-hitclap2']).toBeUndefined();
  });

  it('导出的 .osz 可再解包（zip 结构 sanity）', () => {
    const round = unzipSync(fullOsz());
    expect(Object.keys(round)).toContain('song.mp3');
  });
});

// ---------------------------------------------------------------------------
// 谱面集其余难度（2026-10-08 切换难度：ppy lazer 文件 → 切换难度）
// ---------------------------------------------------------------------------

describe('importOsz：谱面集其余难度一并导入', () => {
  function setArchive() {
    return unzipOsz(
      makeOsz({
        'a [Hard].osu': osuText({ version: 'Hard', objects: ['256,192,1000,1,0,0:0:0:0:', '256,192,2000,1,0,0:0:0:0:'] }),
        'b [Easy].osu': osuText({ version: 'Easy', audio: 'SONG.MP3' }),
        'c [Taiko].osu': osuText({ version: 'Taiko', mode: 1, objects: ['256,192,1000,1,0,0:0:0:0:', '256,192,1500,1,0,0:0:0:0:', '256,192,2000,1,0,0:0:0:0:'] }),
        'song.mp3': bytes('A'),
        'bg.jpg': bytes('J'),
        'soft-hitclap2.wav': bytes('C'),
      }),
    );
  }

  it('difficultySet：按包内顺序编号 d1…，当前 = 选中的难度；名称 / 模式 / 物件数 / 包内文件名 / 星数', async () => {
    const r = await importOsz(setArchive(), { difficultyEntry: 'b [Easy].osu' });
    expect(r.difficultySet.currentId).toBe('d2');
    expect(r.difficultySet.entries).toMatchObject([
      { id: 'd1', version: 'Hard', mode: 0, objectCount: 2, filename: 'a [Hard].osu' },
      { id: 'd2', version: 'Easy', mode: 0, objectCount: 1, filename: 'b [Easy].osu' },
      { id: 'd3', version: 'Taiko', mode: 1, objectCount: 3, filename: 'c [Taiko].osu' },
    ]);
    expect(r.difficultySet.entries[0].stars).toBeGreaterThan(0);
    expect(r.difficultySet.entries[1].stars).toBeGreaterThan(0);
    expect(r.difficultySet.entries[2].stars).toBeUndefined();
  });

  it('其余 osu!standard 难度解析为谱面：音频 / 背景名同步到包内实际文件，谱面音效文件表与当前难度相同', async () => {
    const r = await importOsz(setArchive(), { difficultyEntry: 'b [Easy].osu' });
    const hard = r.siblings.find((s) => s.id === 'd1');
    expect(hard?.stored.kind).toBe('beatmap');
    if (hard?.stored.kind !== 'beatmap') return;
    expect(hard.stored.beatmap.metadata.version).toBe('Hard');
    expect(hard.stored.beatmap.hitObjects).toHaveLength(2);
    expect(hard.stored.beatmap.general.audioFilename).toBe('song.mp3');
    expect(hard.stored.beatmap.events.background).toBe('bg.jpg');
    expect(hard.stored.beatmap.sampleFiles).toEqual(r.data.sampleFiles);
    expect(hard.stored.beatmap.sampleFiles).not.toBe(r.data.sampleFiles);
    expect(hard.stored.formatVersion).toBe(14);
    expect(hard.stored.sampleMap).toEqual({});
  });

  it('非 osu!standard 难度保留原文（导出 .osz 时原样写回）', async () => {
    const r = await importOsz(setArchive(), { difficultyEntry: 'b [Easy].osu' });
    const taiko = r.siblings.find((s) => s.id === 'd3');
    expect(taiko?.stored).toEqual({ kind: 'raw', text: osuText({ version: 'Taiko', mode: 1, objects: ['256,192,1000,1,0,0:0:0:0:', '256,192,1500,1,0,0:0:0:0:', '256,192,2000,1,0,0:0:0:0:'] }) });
    expect(r.siblings.map((s) => s.id)).toEqual(['d1', 'd3']);
  });

  it('用另一个音频文件的难度不纳入谱面集（本工程只有一条音轨），报告说明原因', async () => {
    const archive = unzipOsz(
      makeOsz({
        'a [Hard].osu': osuText({ version: 'Hard' }),
        'b [Cut].osu': osuText({ version: 'Cut', audio: 'cut.mp3' }),
        'song.mp3': bytes('A'),
        'cut.mp3': bytes('B'),
      }),
    );
    const r = await importOsz(archive, { difficultyEntry: 'a [Hard].osu' });
    expect(r.difficultySet.entries.map((e) => e.version)).toEqual(['Hard']);
    expect(r.siblings).toEqual([]);
    expect(r.report.excludedDifficulties).toHaveLength(1);
    expect(r.report.excludedDifficulties[0].version).toBe('Cut');
    expect(r.report.excludedDifficulties[0].reason).toMatch(/音频/);
  });

  it('其余难度用的背景与当前不同 → extraBackgrounds 带上（同名只带一次；与当前相同的不带）', async () => {
    const archive = unzipOsz(
      makeOsz({
        'a [Hard].osu': osuText({ version: 'Hard' }),
        'b [Easy].osu': osuText({ version: 'Easy', bg: 'easy.jpg' }),
        'c [Normal].osu': osuText({ version: 'Normal', bg: 'EASY.jpg' }),
        'song.mp3': bytes('A'),
        'bg.jpg': bytes('J'),
        'easy.jpg': bytes('E', 8),
      }),
    );
    const r = await importOsz(archive, { difficultyEntry: 'a [Hard].osu' });
    expect(r.extraBackgrounds.map((b) => b.filename)).toEqual(['easy.jpg']);
    expect(r.extraBackgrounds[0].bytes).toHaveLength(8);
    const normal = r.siblings.find((s) => s.id === 'd3');
    expect(normal?.stored.kind === 'beatmap' && normal.stored.beatmap.events.background).toBe('easy.jpg');
  });

  it('单难度包：difficultySet 只有当前难度，没有其余难度', async () => {
    const r = await importOsz(unzipOsz(fullOsz()));
    expect(r.difficultySet.currentId).toBe('d1');
    expect(r.difficultySet.entries).toHaveLength(1);
    expect(r.siblings).toEqual([]);
    expect(r.extraBackgrounds).toEqual([]);
    expect(r.report.excludedDifficulties).toEqual([]);
  });

  it('difficultyStars 优先复用外部星数，缺失时对 osu!standard 本地计算回退', async () => {
    const archive = unzipOsz(
      makeOsz({
        'a [Hard].osu': osuText({ version: 'Hard' }),
        'b [Easy].osu': osuText({ version: 'Easy' }),
        'c [Taiko].osu': osuText({ version: 'Taiko', mode: 1 }),
        'song.mp3': bytes('A'),
      }),
    );
    const r = await importOsz(archive, {
      difficultyEntry: 'a [Hard].osu',
      difficultyStars: {
        'a [hard].osu': 4.32,
        'c [taiko].osu': 3.77,
      },
    });
    const byVersion = new Map(r.difficultySet.entries.map((e) => [e.version, e.stars]));
    expect(byVersion.get('Hard')).toBe(4.32);
    expect(byVersion.get('Taiko')).toBe(3.77);
    expect(typeof byVersion.get('Easy')).toBe('number');
    expect(byVersion.get('Easy')).toBeGreaterThan(0);
  });
});

describe('openableDifficulties：选择难度只列 osu!standard（2026-10-10 用户定）', () => {
  const d = (version: string, mode: number) => ({
    entryName: `${version}.osu`,
    artist: 'A',
    title: 'T',
    creator: 'C',
    version,
    mode,
    selectable: mode === 0,
  });

  it('其他模式不出现，顺序不变', () => {
    const list = openableDifficulties({ difficulties: [d('Insane', 0), d('Oni', 1), d('Easy', 0), d('Muzukashii', 1)] });
    expect(list.map((x) => x.version)).toEqual(['Insane', 'Easy']);
  });

  it('全是其他模式 → 空', () => {
    expect(openableDifficulties({ difficulties: [d('Oni', 1), d('Kantan', 1)] })).toEqual([]);
  });
});

it('offloads selected and sibling difficulties consistently and rejects an aborted parse', async () => {
  const { parseOszArchive } = await import('@/editor/oszArchive');
  const packed = makeOsz({ 'a [Hard].osu': osuText(), 'b [Easy].osu': osuText({ version: 'Easy' }), 'song.mp3': bytes('audio', 24) });
  const onWorker = await parseOszArchive(unzipOsz(packed), 'b [Easy].osu');
  const direct = await importOsz(unzipOsz(packed), { difficultyEntry: 'b [Easy].osu' });
  expect(onWorker.difficultySet).toEqual(direct.difficultySet);
  expect(onWorker.report).toEqual(direct.report);
  expect(onWorker.audio?.bytes).toEqual(direct.audio?.bytes);
  await expect(parseOszArchive(unzipOsz(packed), 'b [Easy].osu', AbortSignal.abort())).rejects.toThrow();
});
