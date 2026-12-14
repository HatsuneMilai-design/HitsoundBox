// Sound Editor Phase 8（§二十一/二十二）：端到端音效数据流回归。
// 全链路：fixture 导入 → 事件表 / Sound Lanes 验证 → 逐节点/物件级修改
// （edgeSounds / edgeSets / bank / volume / customIndex / sampleRef）→ 导出 .osu
// → 重新导入逐项等价（normalSet/additionSet/customIndex/volume/filename、edge 两串、
// inherit 标记）；导出 .osz 解包核对（引用音效在包、内嵌样本不在、.osu 引用名一致，
// F.4/§二十）并重导回配；sampleRef 工程保存/恢复（localStore 往返，§二十 Sound ID）。
//
// 滑条尾串 ppy banksOnly 语义（index/volume/filename 不入模型）由 osuParser 测试覆盖，
// 本文件物件级 volume/customIndex/sampleRef 修改只施加于圈（可全字段往返）。

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8 } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import type {
  EditorBeatmapData,
  HitObject,
  SampleRef,
  Slider,
  TimingPointRow,
} from '@/editor/beatmap/types';
import { buildOsz } from '@/editor/export/oszExport';
import { serializeOsu } from '@/editor/export/osuWriter';
import { EditorHistory } from '@/editor/history/history';
import { SetHitSampleCommand } from '@/editor/history/commands';
import { buildHitSoundEvents, type HitSoundEvent } from '@/editor/hitsound/eventTable';
import {
  applyOpsAsTransaction,
  bindSampleRefOps,
  setBankOps,
  setNodeBankOps,
  toggleNodeFlagOps,
} from '@/editor/hitsound/soundEditOps';
import { importOsz, unzipOsz } from '@/editor/import/oszImport';
import { parseOsu } from '@/editor/import/osuParser';
import { createMemoryBackend, EditorProjectStore } from '@/editor/persistence/localStore';
import { createProjectFile, parseProjectFile, serializeProjectFile } from '@/editor/persistence/projectFile';
import { buildSampleMap } from '@/editor/persistence/sampleMap';
import { EditorDerivedState } from '@/editor/playfield/derivedState';

const FIXTURES_DIR = join(__dirname, 'fixtures');
const readFixture = (name: string) => readFileSync(join(FIXTURES_DIR, name), 'utf8');

const REF_KICK: SampleRef = { kind: 'library', entryKey: '|hits/kick.wav' };
const REF_SNARE: SampleRef = { kind: 'library', entryKey: '|hits/snare.wav' };

function objectAt(data: EditorBeatmapData, time: number): HitObject {
  const o = data.hitObjects.find((h) => h.time === time);
  if (!o) throw new Error(`no object at ${time}`);
  return o;
}

function sliderAt(data: EditorBeatmapData, time: number): Slider {
  const o = objectAt(data, time);
  if (o.kind !== 'slider') throw new Error(`object at ${time} is not a slider`);
  return o;
}

function nodeEvents(events: readonly HitSoundEvent[], objectId: string): HitSoundEvent[] {
  return events.filter((e) => e.kind === 'slider-node' && e.objectId === objectId);
}

/** 音效字段视图：导出语义下 sampleRef → sampleMap 映射文件名（.osu 不含 entryKey）。 */
function soundView(data: EditorBeatmapData, sampleMap: Readonly<Record<string, string>> = {}) {
  return data.hitObjects.map((o) => {
    const hs = o.hitSample;
    const base = {
      kind: o.kind,
      hitSound: { ...o.hitSound },
      normalSet: hs.normalSet,
      additionSet: hs.additionSet,
      normalSetInherit: hs.normalSetInherit === true,
      additionSetInherit: hs.additionSetInherit === true,
      customIndex: hs.customIndex,
      volume: hs.volume,
      filename: (hs.sampleRef ? (sampleMap[hs.sampleRef.entryKey] ?? hs.rawFilename) : hs.rawFilename) ?? null,
    };
    if (o.kind !== 'slider') return base;
    const s = o as Slider;
    return {
      ...base,
      spanCount: s.spanCount,
      edgeSounds: s.edgeSounds.map((f) => ({ ...f })),
      edgeSets: s.edgeSets.map((b) => ({
        normalSet: b.normalSet,
        additionSet: b.additionSet,
        normalSetInherit: b.normalSetInherit === true,
        additionSetInherit: b.additionSetInherit === true,
      })),
    };
  });
}

function timingView(data: EditorBeatmapData) {
  return data.timingPoints.map((r: TimingPointRow) => ({
    time: r.time,
    beatLength: r.beatLength,
    meter: r.meter,
    sampleSet: r.sampleSet,
    sampleIndex: r.sampleIndex,
    volume: r.volume,
    uninherited: r.uninherited,
    effects: r.effects,
  }));
}

function bytes(tag: string, len = 16): Uint8Array {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = tag.charCodeAt(i % tag.length);
  return out;
}

// ---------------------------------------------------------------------------
// 流程 A：per-slider-node-sample-settings.osu —— 逐节点修改 → .osu 导出/重导等价
// ---------------------------------------------------------------------------

describe('流程 A：per-slider fixture 逐节点修改 → .osu 导出/重导逐项等价', () => {
  function setupA() {
    const parsed = parseOsu(readFixture('per-slider-node-sample-settings.osu'));
    const bm = new EditorBeatmap(parsed.data);
    const history = new EditorHistory(bm);
    return { bm, history };
  }

  it('事件表基线：逐节点 bank 显式/inherit 拆分、控制点音量链、节点时间', () => {
    const { bm } = setupA();
    const events = buildHitSoundEvents(bm, new EditorDerivedState(bm));
    const nodes = events.filter((e) => e.kind === 'slider-node');
    expect(nodes).toHaveLength(10); // 2+2+2+4 节点
    expect(events.filter((e) => e.kind === 'slider-tick')).toHaveLength(12);

    // spanCount=3 滑条：节点时间 = time + i*spanDuration（尾 = endTime）。
    const tail = sliderAt(bm.data, 14764);
    const tNodes = nodeEvents(events, tail.id);
    expect(tNodes.map((e) => e.nodeIndex)).toEqual([0, 1, 2, 3]);
    for (const [i, t] of [14764, 17264, 19764, 22264].entries()) {
      expect(tNodes[i].time).toBeCloseTo(t, 5);
    }
    // 逐节点 bank = edgeSets 的 3:0（normal=drum 显式，addition 继承）→ hitnormal drum；
    // 音量链走绿行（节点控制点 +5ms 容差）：5/5/50/100。
    for (const [i, v] of [5, 5, 50, 100].entries()) {
      expect(tNodes[i].samples.map((s) => [s.name, s.bank, s.volume, s.via])).toEqual([
        ['hitnormal', 'drum', v, 'explicit'],
      ]);
    }
  });

  it('逐节点（edgeSounds/edgeSets）+ 物件 bank 修改：事件表/Sound Lanes 同步，单步 undo/redo', () => {
    const { bm, history } = setupA();
    const s2265 = sliderAt(bm.data, 2265);
    const s6015 = sliderAt(bm.data, 6015);
    const s14764 = sliderAt(bm.data, 14764);

    applyOpsAsTransaction(history, '逐节点音效修改', [
      ...toggleNodeFlagOps(s2265, 0, 'whistle'),
      ...setNodeBankOps(s2265, 1, 'addition', 'drum'),
      ...setNodeBankOps(s14764, 2, 'both', 'soft'),
      ...toggleNodeFlagOps(s14764, 3, 'finish'),
      ...setBankOps([s6015], 'both', 'drum'), // 物件级 bank：只动尾串/tick，不覆盖显式节点 bank
    ]);

    const events = buildHitSoundEvents(bm, new EditorDerivedState(bm));

    // s2265 head：whistle 开启（edgeSets 1:0 → addition 继承跟随 normal）→ hitnormal + hitwhistle normal。
    const n0 = nodeEvents(events, s2265.id)[0];
    expect(n0.samples.map((s) => [s.name, s.bank])).toEqual([
      ['hitnormal', 'normal'],
      ['hitwhistle', 'normal'],
    ]);
    // s2265 tail：edgeSets 1:3（normal 显式 / addition=drum 显式）→ 无 addition flag，仅 hitnormal normal。
    expect(nodeEvents(events, s2265.id)[1].samples.map((s) => [s.name, s.bank])).toEqual([['hitnormal', 'normal']]);
    // s14764 节点 2：both soft → hitnormal soft（控制点音量 50）；节点 3：finish → hitnormal+hitfinish drum。
    const tNodes = nodeEvents(events, s14764.id);
    expect(tNodes[2].samples.map((s) => [s.name, s.bank, s.volume])).toEqual([['hitnormal', 'soft', 50]]);
    expect(tNodes[3].samples.map((s) => [s.name, s.bank, s.volume])).toEqual([
      ['hitnormal', 'drum', 100],
      ['hitfinish', 'drum', 100],
    ]);
    // 物件级 bank=drum：显式 edgeSets 的节点不受覆盖（ppy PopulateNodeSamples），tick 随本体 → drum。
    expect(nodeEvents(events, s6015.id)[0].samples[0].bank).toBe('soft');
    const ticks = events.filter((e) => e.kind === 'slider-tick' && e.objectId === s6015.id);
    expect(ticks.length).toBeGreaterThan(0);
    for (const t of ticks) expect(t.samples[0].bank).toBe('drum');

    // 单步事务：undo 全回退，redo 全恢复。
    history.undo();
    expect(sliderAt(bm.data, 2265).edgeSounds[0].whistle).toBe(false);
    expect(sliderAt(bm.data, 14764).edgeSets[2].normalSet).toBe('drum');
    expect((objectAt(bm.data, 6015) as Slider).hitSample.normalSet).toBe('soft');
    history.redo();
    expect(sliderAt(bm.data, 2265).edgeSounds[0].whistle).toBe(true);
  });

  it('导出 .osu → 重新导入：音效字段逐项等价（edge 两串 / inherit 标记 / 文本规范形）', () => {
    const { bm, history } = setupA();
    applyOpsAsTransaction(history, '逐节点音效修改', [
      ...toggleNodeFlagOps(sliderAt(bm.data, 2265), 0, 'whistle'),
      ...setNodeBankOps(sliderAt(bm.data, 2265), 1, 'addition', 'drum'),
      ...setNodeBankOps(sliderAt(bm.data, 14764), 2, 'both', 'soft'),
      ...toggleNodeFlagOps(sliderAt(bm.data, 14764), 3, 'finish'),
      ...setBankOps([sliderAt(bm.data, 6015)], 'both', 'drum'),
    ]);

    const text = serializeOsu(bm.data);
    // 修改物件从模型规范重写（raw 不再完好）：edgeSounds 2|0、edgeSets 1:0|1:3。
    expect(text).toContain('113,54,2265,6,0,L|422:55,1,300,2|0,1:0|1:3,1:0:0:0:');
    // 物件级 bank 改 drum → 尾串重写 3:3:0:0:；节点 edgeSets raw 2:0|2:0 语义未变 → 原样保留。
    expect(text).toContain('82,206,6015,2,0,L|457:204,1,350,0|0,2:0|2:0,3:3:0:0:');
    // spanCount=3：节点 2 重写 2:2、节点 3 finish → edgeSounds 0|0|0|4。
    expect(text).toContain('75,310,14764,2,0,L|435:312,3,350,0|0|0|4,3:0|3:0|2:2|3:0,3:0:0:0:');
    // 未修改物件 raw 原样。
    expect(text).toContain('75,310,10265,2,0,L|435:312,1,350,0|0,3:0|3:0,3:0:0:0:');

    const r2 = parseOsu(text);
    expect(soundView(r2.data)).toEqual(soundView(bm.data));
    expect(timingView(r2.data)).toEqual(timingView(bm.data));
  });
});

// ---------------------------------------------------------------------------
// 流程 B：controlpoint-custom-samplebank.osu —— 物件级修改 + 自定义槽控制点
//         + 0:0|0:0 edgeSets inherit 往返（Phase 7 关注点）
// ---------------------------------------------------------------------------

describe('流程 B：controlpoint fixture 物件级 bank/volume/customIndex/sampleRef → .osu 导出/重导逐项等价', () => {
  function setupB() {
    const parsed = parseOsu(readFixture('controlpoint-custom-samplebank.osu'));
    const bm = new EditorBeatmap(parsed.data);
    const history = new EditorHistory(bm);
    return { bm, history };
  }

  it('事件表基线：控制点自定义槽（index 11/8）经 inherit 生效，0:0|0:0 全继承', () => {
    const { bm } = setupB();
    const events = buildHitSoundEvents(bm, new EditorDerivedState(bm));
    const slider = sliderAt(bm.data, 18493);
    const nodes = nodeEvents(events, slider.id);
    // 0:0|0:0 全继承 → 节点 bank/index/volume 全走控制点（18287 soft i11 v80 kiai / 18595 soft i8 v80）。
    expect(nodes[0].samples.map((s) => [s.name, s.bank, s.customIndex, s.volume, s.via])).toEqual([
      ['hitnormal', 'soft', 11, 80, 'inherited'],
      ['hitclap', 'soft', 11, 80, 'inherited'],
    ]);
    expect(nodes[1].samples.map((s) => [s.name, s.bank, s.customIndex, s.volume, s.via])).toEqual([
      ['hitnormal', 'soft', 8, 80, 'inherited'],
    ]);
  });

  it('物件级修改 → 导出 → 重导：hitSample 全字段 + edge 两串 + 自定义槽控制点逐项等价', () => {
    const { bm, history } = setupB();
    // 真实 UI 语义：每次面板操作读取当前物件状态生成一批 ops（同物件多字段顺序修改
    // 不能共用同一份过期快照——后批会覆盖前批）。
    const mod2170 = (make: (o: HitObject) => ReturnType<typeof setBankOps>, label: string) =>
      applyOpsAsTransaction(history, label, make(objectAt(bm.data, 2170)));
    mod2170((o) => setBankOps([o], 'both', 'soft'), '修改 SampleSet');
    // 音量/自定义槽面板已删（2026-10-07）：数据字段仍须无损往返，直接构造命令验证。
    mod2170((o) => [new SetHitSampleCommand(o.id, o.hitSample, { ...o.hitSample, volume: 55 })], '修改音量');
    mod2170((o) => [new SetHitSampleCommand(o.id, o.hitSample, { ...o.hitSample, customIndex: 3 })], '修改自定义槽');
    mod2170((o) => bindSampleRefOps([o], REF_KICK), '绑定音效库');
    const circle = objectAt(bm.data, 2170);

    // 修改后事件表：圈@2170 hitnormal soft i3 v55 + sampleRef（显式）；custom lane 新增该事件。
    const events = buildHitSoundEvents(bm, new EditorDerivedState(bm));
    const ev = events.find((e) => e.kind === 'circle' && e.objectId === circle.id)!;
    expect(ev.samples.map((s) => [s.name, s.bank, s.customIndex, s.volume, s.via])).toEqual([
      ['hitnormal', 'soft', 3, 55, 'explicit'],
    ]);
    expect(ev.samples[0].sampleRef).toEqual(REF_KICK);

    // 导出（sampleRef → sampleMap 文件名）。
    const sampleMap = buildSampleMap([REF_KICK.entryKey]);
    expect(sampleMap).toEqual({ '|hits/kick.wav': 'kick.wav' });
    const text = serializeOsu(bm.data, { sampleMap });
    // 首物件 newCombo 位由解析器强制（ppy firstObject 语义）→ type=5。
    expect(text).toContain('255,193,2170,5,0,2:2:3:55:kick.wav');
    // 0:0|0:0 edgeSets inherit 原样往返（Phase 7 关注点）。
    expect(text).toContain('112,200,18493,6,0,L|104:248,1,35,8|0,0:0|0:0,0:0:0:0:');
    // 自定义槽/kiai 控制点行原样。
    expect(text).toContain('18287,-100,4,2,11,80,0,1');
    expect(text).toContain('18595,-100,4,2,8,80,0,1');
    // 未修改圈尾串 inherit 原样。
    expect(text).toContain('255,193,3107,1,0,0:0:0:0:');

    const r2 = parseOsu(text);
    // sampleRef 不入 .osu：重导后为 filename 引用（sampleRef=undefined），其余字段逐项等价。
    expect(objectAt(r2.data, 2170).hitSample.sampleRef).toBeUndefined();
    expect(objectAt(r2.data, 2170).hitSample.rawFilename).toBe('kick.wav');
    expect(soundView(r2.data, sampleMap)).toEqual(soundView(bm.data, sampleMap));
    expect(timingView(r2.data)).toEqual(timingView(bm.data));

    // 重导后事件表等价（kick.wav 经 rawFilename 进事件样本规格）。
    const events2 = buildHitSoundEvents(new EditorBeatmap(r2.data), new EditorDerivedState(new EditorBeatmap(r2.data)));
    const ev2 = events2.find((e) => e.kind === 'circle' && e.time === 2170)!;
    expect(ev2.samples.map((s) => [s.name, s.bank, s.customIndex, s.volume])).toEqual([['hitnormal', 'soft', 3, 55]]);
    expect(ev2.samples[0].rawFilename).toBe('kick.wav');
  });
});

// ---------------------------------------------------------------------------
// 流程 C：导出 .osz 解包核对（F.4/§二十）+ 重导回配
// ---------------------------------------------------------------------------

describe('流程 C：.osz 导出解包核对（引用在包/谱面音效内嵌文件在包/引用名一致）+ 重导', () => {
  it('解包逐项核对 → importOsz 重导：包内音效全部内嵌并登记进谱面音效文件表', async () => {
    const parsed = parseOsu(readFixture('controlpoint-custom-samplebank.osu'));
    const bm = new EditorBeatmap(parsed.data);
    const history = new EditorHistory(bm);
    applyOpsAsTransaction(history, '物件级音效修改', [
      ...bindSampleRefOps([objectAt(bm.data, 2170)], REF_KICK),
    ]);
    // 模拟 .osz 导入后的内嵌样本引用（rawFilename，非库条目；文件登记在谱面音效文件表）。
    objectAt(bm.data, 2638).hitSample.rawFilename = 'embedded-clap.wav';
    bm.data.sampleFiles = { 'embedded-clap': { kind: 'embedded', filename: 'embedded-clap.wav' } };

    const sampleMap = buildSampleMap([REF_KICK.entryKey]);
    const fetchSample = vi.fn(async () => bytes('KICK', 24));
    const { bytes: zip, report } = await buildOsz({
      beatmap: bm.data,
      sampleMap,
      audio: { filename: 'song.mp3', bytes: bytes('AUDIO', 64) },
      loadEmbeddedSample: async (f) => (f === 'embedded-clap.wav' ? bytes('CLAP', 20) : null),
      fetchSample,
    });

    const archive = unzipOsz(zip);
    const names = Object.keys(archive.entries);
    const osuName = names.find((n) => n.endsWith('.osu'))!;
    // 引用音效在包内（合法 entryKey 才抓取）；谱面音效的内嵌文件也在（2026-10-08 起随包）。
    expect(names).toContain('kick.wav');
    expect(names).toContain('song.mp3');
    expect(archive.entries['embedded-clap.wav']).toEqual(bytes('CLAP', 20));
    expect(fetchSample).toHaveBeenCalledTimes(1);
    expect(fetchSample).toHaveBeenCalledWith('/sounds/hits/kick.wav');
    expect(archive.entries['kick.wav']).toEqual(bytes('KICK', 24));
    expect(report.skipped.find((s) => s.name === 'embedded-clap.wav')).toBeUndefined();
    // .osu 内引用名一致：库引用写映射名，内嵌样本引用名原样保留。
    const text = strFromU8(archive.entries[osuName]);
    expect(text).toContain('255,193,2170,5,0,0:0:0:0:kick.wav'); // 首物件 newCombo 位强制（ppy）
    expect(text).toContain('256,191,2638,5,0,0:0:0:0:embedded-clap.wav');
    expect(text).toContain('AudioFilename: song.mp3');
    // 报告 files 与包内容一致。
    expect(report.files.map((f) => f.name).sort()).toEqual([...names].sort());

    // 重导（2026-10-08 起不再回配音效库）：包内 kick.wav 作为内嵌文件登记进谱面音效文件表，
    // 物件按 .osu 行尾文件名（rawFilename）引用它播放。
    const imported = await importOsz(archive);
    expect(imported.audio?.filename).toBe('song.mp3');
    expect(imported.report.samplesEmbedded).toEqual([
      { filename: 'embedded-clap.wav', size: 20 },
      { filename: 'kick.wav', size: 24 },
    ]);
    expect(imported.embeddedSampleFiles.map((f) => f.filename)).toEqual(['embedded-clap.wav', 'kick.wav']);
    expect(imported.data.sampleFiles).toEqual({
      'embedded-clap': { kind: 'embedded', filename: 'embedded-clap.wav' },
      kick: { kind: 'embedded', filename: 'kick.wav' },
    });
    expect(objectAt(imported.data, 2170).hitSample.sampleRef).toBeUndefined();
    expect(objectAt(imported.data, 2170).hitSample.rawFilename).toBe('kick.wav');
    expect(objectAt(imported.data, 2638).hitSample.rawFilename).toBe('embedded-clap.wav');
  });
});

// ---------------------------------------------------------------------------
// 流程 D：slider-samples.osu —— 节点覆盖统一音效语义 + 未修改导出等价
// ---------------------------------------------------------------------------

describe('流程 D：slider-samples fixture 节点覆盖统一音效（§二十一）', () => {
  it('逐节点覆盖（2|0|8 覆盖统一 clap）→ 事件表符合 ppy 语义，导出/重导等价', () => {
    const parsed = parseOsu(readFixture('slider-samples.osu'));
    const bm = new EditorBeatmap(parsed.data);
    const events = buildHitSoundEvents(bm, new EditorDerivedState(bm));

    // 统一 clap（hitSound=8，无 edgeSounds）：三节点全 clap。
    const unified = sliderAt(bm.data, 32137);
    for (const e of nodeEvents(events, unified.id)) {
      expect(e.samples.map((s) => s.name)).toEqual(['hitnormal', 'hitclap']);
    }
    // 节点覆盖（edgeSounds 2|0|8）：head=whistle、repeat=无、tail=clap（覆盖统一 clap）。
    const nodal = sliderAt(bm.data, 33696);
    const nodalNames = nodeEvents(events, nodal.id).map((e) => e.samples.map((s) => s.name));
    expect(nodalNames).toEqual([['hitnormal', 'hitwhistle'], ['hitnormal'], ['hitnormal', 'hitclap']]);
    // 全继承 → 控制点（normal i1 v25）。
    for (const e of nodeEvents(events, nodal.id)) {
      for (const s of e.samples) {
        expect([s.bank, s.customIndex, s.volume, s.via]).toEqual(['normal', 1, 25, 'inherited']);
      }
    }

    // 未修改导出：edgeSounds 原串 2|0|8 保留；重导逐项等价。
    const text = serializeOsu(bm.data);
    expect(text).toContain('168,256,33696,6,8,B|248:320|320:248,2,160,2|0|8');
    const r2 = parseOsu(text);
    expect(soundView(r2.data)).toEqual(soundView(bm.data));
  });
});

// ---------------------------------------------------------------------------
// 流程 E：sampleRef（§二十 Sound ID）工程保存/恢复 —— localStore / projectFile 往返
// ---------------------------------------------------------------------------

describe('流程 E：sampleRef 工程保存/恢复（localStore + projectFile 往返）', () => {
  function buildProject() {
    const parsed = parseOsu(readFixture('controlpoint-custom-samplebank.osu'));
    const bm = new EditorBeatmap(parsed.data);
    const history = new EditorHistory(bm);
    applyOpsAsTransaction(history, '绑定库样本', [
      ...bindSampleRefOps([objectAt(bm.data, 2170)], REF_KICK),
      ...bindSampleRefOps([objectAt(bm.data, 3576)], REF_SNARE),
    ]);
    // 谱面音效文件表（2026-10-08，取代旧音效槽）：音效库来源 + 内嵌来源各一。
    bm.data.sampleFiles = {
      'soft-hitclap2': { kind: 'library', entryKey: REF_KICK.entryKey },
      'normal-hitnormal': { kind: 'embedded', filename: 'normal-hitnormal.wav' },
    };
    return createProjectFile({
      beatmap: bm.data,
      formatVersion: parsed.formatVersion,
      sampleMap: buildSampleMap([REF_KICK.entryKey, REF_SNARE.entryKey]),
      now: 1000,
    });
  }

  function expectProjectSoundState(p: {
    beatmap: EditorBeatmapData;
    sampleMap: Record<string, string>;
  }) {
    // 物件级 sampleRef 完整（entryKey 不丢、互不影响）。
    expect(objectAt(p.beatmap, 2170).hitSample.sampleRef).toEqual(REF_KICK);
    expect(objectAt(p.beatmap, 3576).hitSample.sampleRef).toEqual(REF_SNARE);
    expect(objectAt(p.beatmap, 2638).hitSample.sampleRef).toBeUndefined();
    // 谱面音效文件表完整（两种来源）。
    expect(p.beatmap.sampleFiles).toEqual({
      'soft-hitclap2': { kind: 'library', entryKey: REF_KICK.entryKey },
      'normal-hitnormal': { kind: 'embedded', filename: 'normal-hitnormal.wav' },
    });
    // sampleMap 侧车完整。
    expect(p.sampleMap).toEqual({
      '|hits/kick.wav': 'kick.wav',
      '|hits/snare.wav': 'snare.wav',
    });
  }

  it('projectFile JSON 往返：sampleRef / sampleFiles / sampleMap 逐项等价', () => {
    const project = buildProject();
    const restored = parseProjectFile(serializeProjectFile(project));
    expectProjectSoundState(restored);
  });

  it('EditorProjectStore（localStore）保存/恢复：sampleRef 完整 + loadLast 恢复', async () => {
    const store = new EditorProjectStore(createMemoryBackend());
    const project = buildProject();
    await store.save({ ...project, id: 'p1' });

    const loaded = await store.load('p1');
    expect(loaded).not.toBeNull();
    expectProjectSoundState(loaded!);
    // 库内记录不被改写返回值影响（深拷贝语义）：改 loaded 后再读仍完整。
    objectAt(loaded!.beatmap, 2170).hitSample.sampleRef = undefined;
    const reloaded = await store.loadLast();
    expect(reloaded!.id).toBe('p1');
    expectProjectSoundState(reloaded!);
  });
});
