// hitsound/sampleResolver.ts 测试。
// 覆盖：官方 stable 三 bank 命中/缺失、谱面音效文件（2026-10-08：ppy LookupNames
// 序号查找，取代旧编辑器音效槽）、sampleRef（entryKey）优先与 URL 生成（/sounds、
// /community/:id、__extra__、静态资产）、缺失清单记录与去重。

import { describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmapData, type BeatmapSampleSource, type SampleRef } from '@/editor/beatmap/types';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { SampleResolver, sampleRefUrl } from '@/editor/hitsound/sampleResolver';
import { buildAuditionSpec } from '@/editor/hitsound/audition';
import { quickHitsoundPreviewSpecs } from '@/editor/hitsound/quickHitsoundPreview';
import { createCircle, defaultHitSample } from '@/editor/objects/hitObject';
import { BEATMAP_SAMPLE_NAMES } from '@/editor/hitsound/beatmapSamples';
import { buildHitSoundEvents } from '@/editor/hitsound/eventTable';

const lib = (entryKey: string): SampleRef => ({ kind: 'library', entryKey });
/** 谱面音效文件表（查找键 → 来源）。 */
const files = (table: Record<string, BeatmapSampleSource>) => (key: string) => table[key];
const emb = (filename: string): BeatmapSampleSource => ({ kind: 'embedded', filename });
const libFile = (entryKey: string): BeatmapSampleSource => ({ kind: 'library', entryKey });

describe('自定义皮肤音效只替换默认层', () => {
  it('保留显式库引用、内嵌与本序号谱面文件的优先级', () => {
    const r = new SampleResolver({ getSkinSample: () => 'blob:skin', getEmbeddedUrl: name => name === 'map.wav' ? 'blob:map' : null,
      getSampleFile: files({ 'normal-hitnormal2': emb('map.wav') }) });
    expect(r.resolve('normal', 'hitnormal', 0, lib('|own.wav'))).toBe('/sounds/own.wav');
    expect(r.resolve('normal', 'hitnormal', 0, undefined, 'map.wav')).toBe('blob:map');
    expect(r.resolve('normal', 'hitnormal', 2)).toBe('blob:map');
    expect(r.resolve('normal', 'hitnormal', 3)).toBe('blob:skin');
    expect(r.resolve('normal', 'hitnormal', 0)).toBe('blob:skin');
  });
  it('切换/恢复默认立即改变解析结果，缺项仍使用官方音效', () => {
    let enabled = true;
    const r = new SampleResolver({ getSkinSample: (_bank, name) => enabled && name === 'hitnormal' ? 'blob:skin' : null });
    expect(r.resolve('soft', 'hitnormal', 0)).toBe('blob:skin');
    expect(r.resolve('soft', 'hitclap', 0)).toBe('/samples/official/v2/soft/hitclap.wav');
    enabled = false;
    expect(r.resolve('soft', 'hitnormal', 0)).toBe('/samples/official/v2/soft/hitnormal.wav');
  });
});

describe('sampleRefUrl：entryKey → URL', () => {
  it('无 baseUrl → /sounds/ 静态路由', () => {
    expect(sampleRefUrl(lib('|dir/a b.wav'))).toBe('/sounds/dir/a%20b.wav');
  });

  it('community baseUrl → /community/:id/…', () => {
    expect(sampleRefUrl(lib('/community/7|hits/mine#1.wav'))).toBe('/community/7/hits/mine%231.wav');
  });

  it('__extra__ 路径 → /sounds-extra', () => {
    expect(sampleRefUrl(lib('|__extra__/pack/x.wav'))).toBe('/sounds-extra/pack/x.wav');
  });

  it('官方静态资产 baseUrl 原样拼接', () => {
    expect(sampleRefUrl(lib('/samples/official/v2|normal/hitnormal.wav'))).toBe(
      '/samples/official/v2/normal/hitnormal.wav',
    );
  });

  it('畸形 entryKey（无分隔符/空路径）→ null', () => {
    expect(sampleRefUrl(lib('no-separator'))).toBeNull();
    expect(sampleRefUrl(lib('|'))).toBeNull();
  });
});

describe('SampleResolver：官方 stable bank', () => {
  it('normal/soft/drum 各命中 /samples/official/v2/{bank}/{name}.wav', () => {
    const r = new SampleResolver();
    expect(r.resolve('normal', 'hitnormal', 0)).toBe('/samples/official/v2/normal/hitnormal.wav');
    expect(r.resolve('soft', 'hitwhistle', 0)).toBe('/samples/official/v2/soft/hitwhistle.wav');
    expect(r.resolve('drum', 'hitclap', 0)).toBe('/samples/official/v2/drum/hitclap.wav');
    expect(r.resolve('soft', 'slidertick', 1)).toBe('/samples/official/v2/soft/slidertick.wav');
    expect(r.missing).toHaveLength(0);
  });

  it('清单外名称 → null 并计入缺失清单', () => {
    const r = new SampleResolver();
    expect(r.resolve('normal', 'hitflourish', 0)).toBeNull();
    expect(r.resolve('normal', 'hitflourish', 0)).toBeNull(); // 去重
    expect(r.missing).toHaveLength(1);
    expect(r.missing[0]).toMatchObject({ bank: 'normal', name: 'hitflourish' });
    r.clearMissing();
    expect(r.missing).toHaveLength(0);
  });

  it('无 bank 变体的样本（spinnerspin/spinnerbonus）→ ppy LookupNames 末项 Gameplay/{Name} 回退 spinner/', () => {
    // 2026-10-07 循环声道扩展：lazer 先查 {bank}-spinnerspin，再查无 bank 的 spinnerspin；
    // 官方清单只有 spinner/spinnerspin.wav。
    const r = new SampleResolver();
    expect(r.resolve('normal', 'spinnerspin', 0)).toBe('/samples/official/v2/spinner/spinnerspin.wav');
    expect(r.resolve('drum', 'spinnerspin', 0)).toBe('/samples/official/v2/spinner/spinnerspin.wav');
    expect(r.resolve('soft', 'spinnerbonus', 0)).toBe('/samples/official/v2/spinner/spinnerbonus.wav');
    // 有 bank 变体的样本不走回退（sliderwhistle 三 bank 均在清单内）。
    expect(r.resolve('soft', 'sliderwhistle', 0)).toBe('/samples/official/v2/soft/sliderwhistle.wav');
    expect(r.missing).toHaveLength(0);
  });
});

describe('SampleResolver：谱面音效文件（各序号独立，2026-10-13）', () => {
  const embedded = (table: Record<string, string>) => (raw: string) => table[raw.toLowerCase()] ?? null;

  it('序号 2 → {bank}-{name}2（内嵌）', () => {
    const r = new SampleResolver({
      getSampleFile: files({ 'soft-hitclap2': emb('soft-hitclap2.wav') }),
      getEmbeddedUrl: embedded({ 'soft-hitclap2.wav': 'blob:clap2' }),
    });
    expect(r.resolve('soft', 'hitclap', 2)).toBe('blob:clap2');
  });

  it('序号 0 → 不用谱面音效（即使文件存在）', () => {
    const r = new SampleResolver({
      getSampleFile: files({ 'soft-hitclap': emb('soft-hitclap.wav') }),
      getEmbeddedUrl: embedded({ 'soft-hitclap.wav': 'blob:clap' }),
    });
    expect(r.resolve('soft', 'hitclap', 0)).toBe('/samples/official/v2/soft/hitclap.wav');
  });

  it('序号 2 / 3 没有文件直接默认，存在1号和通用文件也不借用，不计缺失', () => {
    const table = { 'soft-hitclap': emb('soft-hitclap.wav'), hitclap: emb('hitclap.wav') };
    const lookup = vi.fn(files(table));
    const r = new SampleResolver({
      getSampleFile: lookup,
      getEmbeddedUrl: embedded({ 'soft-hitclap.wav': 'blob:clap', 'hitclap.wav': 'blob:generic' }),
    });
    expect(r.resolve('soft', 'hitclap', 2)).toBe('/samples/official/v2/soft/hitclap.wav');
    expect(r.resolve('soft', 'hitclap', 3)).toBe('/samples/official/v2/soft/hitclap.wav');
    expect(r.resolve('drum', 'hitclap', 3)).toBe('/samples/official/v2/drum/hitclap.wav');
    expect(lookup.mock.calls.flat()).toEqual(['soft-hitclap2', 'soft-hitclap3', 'drum-hitclap3']);
    expect(r.missing).toHaveLength(0);
  });

  it('本序号内嵌文件未加载 / 无字节时直接默认，存在1号和通用文件也不借用', () => {
    const r = new SampleResolver({
      getSampleFile: files({
        'soft-hitclap2': emb('missing-clap2.wav'), 'soft-hitclap': emb('soft-hitclap.wav'), hitclap: emb('hitclap.wav'),
      }),
      getEmbeddedUrl: embedded({ 'soft-hitclap.wav': 'blob:clap', 'hitclap.wav': 'blob:generic' }),
    });
    expect(r.resolve('soft', 'hitclap', 2)).toBe('/samples/official/v2/soft/hitclap.wav');
    expect(r.missing).toHaveLength(0);
  });

  it('序号2只设置Soft Clap时仅该音效使用自定义；其余20种组合默认，不读1号已有文件', () => {
    const table: Record<string, BeatmapSampleSource> = { 'soft-hitclap2': emb('custom2.wav') };
    for (const bank of ['normal', 'soft', 'drum'] as const) {
      for (const name of BEATMAP_SAMPLE_NAMES) {
        table[`${bank}-${name}`] = emb('index1.wav');
        table[name] = emb('index1.wav');
      }
    }
    const r = new SampleResolver({ getSampleFile: files(table), getEmbeddedUrl: embedded({ 'custom2.wav': 'blob:custom2', 'index1.wav': 'blob:index1' }) });
    for (const bank of ['normal', 'soft', 'drum'] as const) {
      for (const name of BEATMAP_SAMPLE_NAMES) {
        const expected = bank === 'soft' && name === 'hitclap' ? 'blob:custom2' : `/samples/official/v2/${bank}/${name}.wav`;
        expect(r.resolve(bank, name, 2), `${bank}/${name}`).toBe(expected);
      }
    }
    expect(r.resolve('soft', 'hitclap', 3)).toBe('/samples/official/v2/soft/hitclap.wav');
    expect(r.resolve('soft', 'hitclap', 1)).toBe('blob:index1');
    expect(r.missing).toHaveLength(0);
  });

  it('本序号库文件被删时直接默认并记录缺失，不借1号库文件或通用文件', () => {
    const r = new SampleResolver({
      getSampleFile: files({
        'drum-hitclap2': libFile('/community/3|gone.wav'), 'drum-hitclap': libFile('/community/3|clap1.wav'), hitclap: libFile('/community/3|generic.wav'),
      }),
      exists: key => key.endsWith('gone.wav') ? 'no' : 'yes',
    });
    expect(r.resolve('drum', 'hitclap', 2)).toBe('/samples/official/v2/drum/hitclap.wav');
    expect(r.missing).toHaveLength(1);
    expect(r.missing[0]).toMatchObject({ reason: 'ref-missing', customIndex: 2, sampleRef: { entryKey: '/community/3|gone.wav' } });
  });

  it('本序号库文件引用畸形时直接默认并记录缺失，不借1号文件', () => {
    const r = new SampleResolver({
      getSampleFile: files({ 'normal-hitclap2': libFile('bad'), 'normal-hitclap': libFile('/community/3|clap1.wav') }),
    });
    expect(r.resolve('normal', 'hitclap', 2)).toBe('/samples/official/v2/normal/hitclap.wav');
    expect(r.missing[0]).toMatchObject({ reason: 'ref-malformed', customIndex: 2 });
  });

  it('循环声格子的一次性试听同样按本序号查找，0号默认和1号各自规则保留', () => {
    const r = new SampleResolver({
      getSampleFile: files({
        'soft-sliderslide': emb('slide1.wav'), sliderslide: emb('generic.wav'), 'soft-sliderwhistle2': emb('whistle2.wav'),
      }),
      getEmbeddedUrl: embedded({ 'slide1.wav': 'blob:slide1', 'generic.wav': 'blob:generic', 'whistle2.wav': 'blob:whistle2' }),
    });
    expect(r.resolve('soft', 'sliderslide', 2)).toBe('/samples/official/v2/soft/sliderslide.wav');
    expect(r.resolve('soft', 'sliderwhistle', 2)).toBe('blob:whistle2');
    expect(r.resolve('soft', 'sliderslide', 1)).toBe('blob:slide1');
    expect(r.resolve('drum', 'sliderslide', 1)).toBe('blob:generic');
    expect(r.resolve('soft', 'sliderslide', 0)).toBe('/samples/official/v2/soft/sliderslide.wav');
  });

  it('面板物件试听和右键预设继承绿线序号2时，与直接解析一致，不借1号', () => {
    const r = new SampleResolver({
      getSampleFile: files({ 'soft-hitnormal': emb('normal1.wav'), 'soft-hitclap': emb('clap1.wav') }),
      getEmbeddedUrl: embedded({ 'normal1.wav': 'blob:normal1', 'clap1.wav': 'blob:clap1' }),
    });
    const sample = defaultHitSample();
    const point = { sampleSet: 'soft' as const, sampleIndex: 2, volume: 70 };
    const normal = buildAuditionSpec('hitnormal', sample, point);
    expect(normal.customIndex).toBe(2);
    expect(r.resolveSpec(normal)).toBe('/samples/official/v2/soft/hitnormal.wav');
    const data = createEmptyBeatmapData();
    data.timingPoints.push({ time: 0, beatLength: 500, meter: 4, sampleSet: 'soft', sampleIndex: 2, volume: 70, uninherited: true, effects: 0 });
    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap);
    const specs = quickHitsoundPreviewSpecs({
      beatmap, derived, selected: [], focus: null, timeMs: 1000,
      preset: { hitSample: sample, hitSound: { whistle: false, finish: false, clap: true } },
    });
    expect(specs.map(spec => r.resolveSpec(spec))).toEqual([
      '/samples/official/v2/soft/hitnormal.wav', '/samples/official/v2/soft/hitclap.wav',
    ]);
    derived.dispose();
  });

  it('绿线从1号切到2号后连续物件保持2号自己的Clap和缺项默认，下一绿线切3号才更换', () => {
    const data = createEmptyBeatmapData();
    data.timingPoints = [
      { time: 0, beatLength: 500, meter: 4, sampleSet: 'soft', sampleIndex: 1, volume: 70, uninherited: true, effects: 0 },
      { time: 1500, beatLength: -100, meter: 4, sampleSet: 'soft', sampleIndex: 2, volume: 70, uninherited: false, effects: 0 },
      { time: 3000, beatLength: -100, meter: 4, sampleSet: 'soft', sampleIndex: 3, volume: 70, uninherited: false, effects: 0 },
      { time: 6000, beatLength: -100, meter: 4, sampleSet: 'soft', sampleIndex: 2, volume: 70, uninherited: false, effects: 0 },
    ];
    data.hitObjects = [1000, 1600, 2200, 3200, 5000, 6200].map(time => createCircle({
      x: 0, y: 0, time, hitSound: { whistle: false, finish: false, clap: true }, hitSample: defaultHitSample(),
    }));
    data.sampleFiles = {
      'soft-hitnormal': emb('normal1.wav'), hitnormal: emb('generic1.wav'),
      'soft-hitclap': emb('clap1.wav'), 'soft-hitclap2': emb('clap2.wav'), 'soft-hitclap3': emb('clap3.wav'),
    };
    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap);
    const r = new SampleResolver({
      getSampleFile: files(data.sampleFiles),
      getEmbeddedUrl: embedded({ 'normal1.wav': 'blob:normal1', 'generic1.wav': 'blob:generic1', 'clap1.wav': 'blob:clap1', 'clap2.wav': 'blob:clap2', 'clap3.wav': 'blob:clap3' }),
    });
    const events = buildHitSoundEvents(beatmap, derived);
    expect(events.map(event => event.samples.map(spec => spec.customIndex))).toEqual([[1, 1], [2, 2], [2, 2], [3, 3], [3, 3], [2, 2]]);
    expect(events.map(event => event.samples.map(spec => r.resolveSpec(spec)))).toEqual([
      ['blob:normal1', 'blob:clap1'],
      ['/samples/official/v2/soft/hitnormal.wav', 'blob:clap2'],
      ['/samples/official/v2/soft/hitnormal.wav', 'blob:clap2'],
      ['/samples/official/v2/soft/hitnormal.wav', 'blob:clap3'],
      ['/samples/official/v2/soft/hitnormal.wav', 'blob:clap3'],
      ['/samples/official/v2/soft/hitnormal.wav', 'blob:clap2'],
    ]);
    expect(r.missing).toHaveLength(0);
    derived.dispose();
  });

  it('序号 1 → {bank}-{name} → {name}（无 bank 文件名）', () => {
    const r = new SampleResolver({
      getSampleFile: files({ hitwhistle: emb('hitwhistle.wav') }),
      getEmbeddedUrl: embedded({ 'hitwhistle.wav': 'blob:w' }),
    });
    expect(r.resolve('normal', 'hitwhistle', 1)).toBe('blob:w');
  });

  it('音效库来源 → 条目 URL；条目被删（exists=no）→ ref-missing 并继续回退', () => {
    const r = new SampleResolver({
      getSampleFile: files({ 'normal-hitnormal2': libFile('/community/3|kick.wav'), 'normal-hitnormal': libFile('/community/3|gone.wav') }),
      exists: (k) => (k.endsWith('gone.wav') ? 'no' : 'yes'),
    });
    expect(r.resolve('normal', 'hitnormal', 2)).toBe('/community/3/kick.wav');
    expect(r.resolve('normal', 'hitnormal', 1)).toBe('/samples/official/v2/normal/hitnormal.wav');
    expect(r.missing).toHaveLength(1);
    expect(r.missing[0]).toMatchObject({ reason: 'ref-missing', customIndex: 1 });
  });

  it('物件行尾文件名（rawFilename）优先于谱面音效查找（ppy FileHitSampleInfo）', () => {
    const r = new SampleResolver({
      getSampleFile: files({ 'soft-hitclap2': emb('soft-hitclap2.wav') }),
      getEmbeddedUrl: embedded({ 'soft-hitclap2.wav': 'blob:clap2', 'kick.wav': 'blob:kick' }),
    });
    expect(r.resolve('soft', 'hitclap', 2, undefined, 'kick.wav')).toBe('blob:kick');
  });
});

describe('SampleResolver：sampleRef 优先', () => {
  it('sampleRef 存在时覆盖 bank/name/index（含谱面音效）', () => {
    const r = new SampleResolver({ getSampleFile: files({ 'drum-hitclap2': libFile('|file.wav') }) });
    expect(r.resolve('drum', 'hitclap', 2, lib('/community/1|ref.wav'))).toBe('/community/1/ref.wav');
  });

  it('sampleRef 畸形 → null + 缺失清单', () => {
    const r = new SampleResolver();
    expect(r.resolve('normal', 'hitnormal', 0, lib('bad'))).toBeNull();
    expect(r.missing).toHaveLength(1);
    expect(r.missing[0].sampleRef?.entryKey).toBe('bad');
  });
});

describe('SampleResolver：内嵌样本通道（Phase 9 .osz 导入）', () => {
  const embedded = (files: Record<string, string>) => (raw: string) => files[raw] ?? null;

  it('rawFilename 命中内嵌样本 → ObjectURL（优先于谱面音效与官方）', () => {
    const r = new SampleResolver({
      getSampleFile: files({ 'normal-hitnormal2': libFile('/community/3|slot.wav') }),
      getEmbeddedUrl: embedded({ 'kick.wav': 'blob:https://x/embedded-kick' }),
    });
    expect(r.resolve('normal', 'hitnormal', 2, undefined, 'kick.wav')).toBe('blob:https://x/embedded-kick');
    expect(r.resolve('normal', 'hitnormal', 0, undefined, 'kick.wav')).toBe('blob:https://x/embedded-kick');
  });

  it('rawFilename 未命中内嵌 → 回退谱面音效/官方（不计缺失清单）', () => {
    const r = new SampleResolver({
      getSampleFile: files({ 'normal-hitnormal2': libFile('/community/3|slot.wav') }),
      getEmbeddedUrl: embedded({}),
    });
    expect(r.resolve('normal', 'hitnormal', 2, undefined, 'gone.wav')).toBe('/community/3/slot.wav');
    expect(r.resolve('soft', 'hitwhistle', 0, undefined, 'gone.wav')).toBe(
      '/samples/official/v2/soft/hitwhistle.wav',
    );
    expect(r.missing).toHaveLength(0);
  });

  it('sampleRef 优先于内嵌通道', () => {
    const r = new SampleResolver({ getEmbeddedUrl: embedded({ 'kick.wav': 'blob:x' }) });
    expect(r.resolve('normal', 'hitnormal', 0, lib('|ref.wav'), 'kick.wav')).toBe('/sounds/ref.wav');
  });

  it('未注入 getEmbeddedUrl → 行为不变（rawFilename 被忽略）', () => {
    const r = new SampleResolver();
    expect(r.resolve('normal', 'hitnormal', 0, undefined, 'kick.wav')).toBe(
      '/samples/official/v2/normal/hitnormal.wav',
    );
  });

  it('resolveSpec 透传 rawFilename', () => {
    const r = new SampleResolver({ getEmbeddedUrl: embedded({ 'tom.wav': 'blob:tom' }) });
    expect(
      r.resolveSpec({ name: 'hitnormal', bank: 'normal', customIndex: 0, volume: 80, layered: false, via: 'inherited', rawFilename: 'tom.wav' }),
    ).toBe('blob:tom');
  });
});

describe('SampleResolver：exists 注入（Phase 7 删除检测 → ref-missing）', () => {
  const no = () => 'no' as const;
  const yes = () => 'yes' as const;
  const unknown = () => 'unknown' as const;

  it('sampleRef 条目被删（exists=no）→ 回退官方 bank + ref-missing 入清单', () => {
    const r = new SampleResolver({ exists: no });
    expect(r.resolve('soft', 'hitwhistle', 0, lib('/community/3|gone.wav'))).toBe(
      '/samples/official/v2/soft/hitwhistle.wav',
    );
    expect(r.missing).toHaveLength(1);
    expect(r.missing[0]).toMatchObject({
      bank: 'soft',
      name: 'hitwhistle',
      reason: 'ref-missing',
      sampleRef: { entryKey: '/community/3|gone.wav' },
    });
  });

  it('exists=yes / unknown → 用 ref URL，不计缺失', () => {
    const r1 = new SampleResolver({ exists: yes });
    expect(r1.resolve('normal', 'hitnormal', 0, lib('/community/3|a.wav'))).toBe('/community/3/a.wav');
    expect(r1.missing).toHaveLength(0);
    // unknown（目录未加载）乐观放行，播放不被阻塞。
    const r2 = new SampleResolver({ exists: unknown });
    expect(r2.resolve('normal', 'hitnormal', 0, lib('/community/3|a.wav'))).toBe('/community/3/a.wav');
    expect(r2.missing).toHaveLength(0);
  });

  it('谱面音效文件引用被删（customIndex≥2）→ 回退官方无后缀 + ref-missing', () => {
    const r = new SampleResolver({ getSampleFile: files({ 'drum-hitfinish2': libFile('/community/3|gone.wav') }), exists: no });
    expect(r.resolve('drum', 'hitfinish', 2)).toBe('/samples/official/v2/drum/hitfinish.wav');
    expect(r.missing).toHaveLength(1);
    expect(r.missing[0]).toMatchObject({ reason: 'ref-missing', customIndex: 2 });
  });

  it('sampleRef 被删且官方清单外名称 → null，ref-missing 与 not-in-manifest 均记录', () => {
    const r = new SampleResolver({ exists: no });
    expect(r.resolve('normal', 'hitflourish', 0, lib('/community/3|gone.wav'))).toBeNull();
    expect(r.missing.map((m) => m.reason)).toEqual(['ref-missing', 'not-in-manifest']);
  });

  it('ref-malformed 优先级高于 exists（不查询 exists，无回退）', () => {
    let consulted = 0;
    const r = new SampleResolver({
      exists: () => {
        consulted++;
        return 'no';
      },
    });
    expect(r.resolve('normal', 'hitnormal', 0, lib('bad'))).toBeNull();
    expect(consulted).toBe(0);
    expect(r.missing[0].reason).toBe('ref-malformed');
  });

  it('未注入 exists → 行为与 Phase 6 一致（直接用 URL）', () => {
    const r = new SampleResolver();
    expect(r.resolve('normal', 'hitnormal', 0, lib('/community/3|a.wav'))).toBe('/community/3/a.wav');
    expect(r.missing).toHaveLength(0);
  });
});

describe('entryKey 外部地址防护', () => {
  it('拒绝外部 base 与 .. 段', () => {
    expect(sampleRefUrl(lib('https://evil.example|steal'))).toBeNull();
    expect(sampleRefUrl(lib('/samples/../../api/editor/blobs|x'))).toBeNull();
  });
});
