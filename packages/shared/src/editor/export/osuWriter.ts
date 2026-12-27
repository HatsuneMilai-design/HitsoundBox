// Phase 8：.osu 写器（EDITOR_MIGRATION_PLAN §H.1）。
// 决策（已确认）：统一写 v14（stable 兼容底线；坐标 (int) 截断；不写 v128 扩展）。
// 已建模内容从模型生成；raw（行/尾串/edge 原串）在未修改时原样回填；
// extraLines/rawSections/preamble 按锚点回填；目标 parse→serialize→parse 深度相等 + 文本冪等。

import {
  parseEdgeSets,
  parseEdgeSounds,
  parseHitSampleTail,
  parseTimingPointLine,
} from '../import/osuParser';
import { computeSliderPath } from '../objects/sliderPath';
import { compareTimingPoints } from '../beatmap/controlPoints';
import { normalizeBookmarks } from '../beatmap/bookmarks';
import type {
  BeatmapMetadata,
  EditorBeatmapData,
  HitObject,
  HitSample,
  HitSoundFlags,
  RawPreservation,
  SampleBankPair,
  SampleSetName,
  Slider,
  TimingPointRow,
} from '../beatmap/types';

/** 写出的 .osu 格式版本（决策：统一 v14）。 */
export const WRITE_FORMAT_VERSION = 14;

export interface OsuWriteOptions {
  /** entryKey → 净化文件名（sampleRef 导出映射，F.4 侧车）。 */
  sampleMap?: Readonly<Record<string, string>>;
}

/** ppy 不变区域浮点惯例：整数无小数点；小数取最短往返表示。 */
export function trimFloat(n: number): string {
  if (Number.isNaN(n)) return 'NaN';
  return String(n);
}

const SAMPLE_SET_TO_LEGACY: Record<SampleSetName, number> = { normal: 1, soft: 2, drum: 3 };
const SAMPLE_SET_TITLE: Record<SampleSetName, string> = { normal: 'Normal', soft: 'Soft', drum: 'Drum' };

/** mosu osz.ts sanitize：剥文件系统非法字符（导出文件名/侧车文件名共用）。 */
export function sanitizeFilename(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim();
}

/** 导出 .osu 文件名：{artist} - {title} ({creator}) [{version}].osu（净化）。 */
export function osuExportFilename(metadata: BeatmapMetadata): string {
  const a = sanitizeFilename(metadata.artist);
  const t = sanitizeFilename(metadata.title);
  const c = sanitizeFilename(metadata.creator);
  const v = sanitizeFilename(metadata.version);
  const base = `${a} - ${t} (${c}) [${v}]`.trim();
  return `${a === '' && t === '' && c === '' && v === '' ? 'beatmap' : base}.osu`;
}

// ---------------------------------------------------------------------------
// raw「未修改」判定：重解析 raw 串并与模型语义比较
// ---------------------------------------------------------------------------

function banksEqual(a: SampleBankPair, b: SampleBankPair): boolean {
  return (
    a.normalSet === b.normalSet &&
    a.additionSet === b.additionSet &&
    !!a.normalSetInherit === !!b.normalSetInherit &&
    !!a.additionSetInherit === !!b.additionSetInherit
  );
}

function hitSampleEqualsParsed(model: HitSample, parsed: HitSample): boolean {
  return (
    banksEqual(model, parsed) &&
    model.customIndex === parsed.customIndex &&
    model.volume === parsed.volume &&
    (model.rawFilename ?? undefined) === (parsed.rawFilename ?? undefined) &&
    model.sampleRef === undefined
  );
}

/** 尾串 raw 是否仍等于模型（未修改 → 原样回填）。 */
function rawTailIntact(model: HitSample, raw: string): boolean {
  try {
    return hitSampleEqualsParsed(model, parseHitSampleTail(raw));
  } catch {
    return false;
  }
}

export function rawEdgeSoundsIntact(model: HitSoundFlags[], objectSound: HitSoundFlags, raw: string): boolean {
  try {
    const parsed = parseEdgeSounds(raw, model.length, objectSound);
    return parsed.length === model.length && parsed.every((f, i) => flagsEqual(f, model[i]));
  } catch {
    return false;
  }
}

export function rawEdgeSetsIntact(model: SampleBankPair[], objectBanks: SampleBankPair, raw: string): boolean {
  try {
    const parsed = parseEdgeSets(raw, model.length, objectBanks);
    return parsed.length === model.length && parsed.every((s, i) => banksEqual(s, model[i]));
  } catch {
    return false;
  }
}

/** timing 行 raw 是否仍等于模型（offset=0 重解析——模型时间已含偏移时不命中）。 */
function rawTimingRowIntact(model: TimingPointRow, raw: string, defaults: { sampleSet: SampleSetName; sampleVolume: number }): boolean {
  try {
    const p = parseTimingPointLine(raw, 0, defaults);
    return (
      p.time === model.time &&
      (p.beatLength === model.beatLength || (Number.isNaN(p.beatLength) && Number.isNaN(model.beatLength))) &&
      p.meter === model.meter &&
      p.sampleSet === model.sampleSet &&
      p.sampleIndex === model.sampleIndex &&
      p.volume === model.volume &&
      p.uninherited === model.uninherited &&
      p.effects === model.effects
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 行生成
// ---------------------------------------------------------------------------

function serializeTailBanks(banks: SampleBankPair): string {
  const n = banks.normalSetInherit ? 0 : SAMPLE_SET_TO_LEGACY[banks.normalSet];
  const a = banks.additionSetInherit ? 0 : SAMPLE_SET_TO_LEGACY[banks.additionSet];
  return `${n}:${a}`;
}

function serializeHitSampleTail(sample: HitSample, sampleMap: Readonly<Record<string, string>>): string {
  const filename = sample.sampleRef
    ? (sampleMap[sample.sampleRef.entryKey] ?? sample.rawFilename ?? '')
    : (sample.rawFilename ?? '');
  return `${serializeTailBanks(sample)}:${sample.customIndex}:${sample.volume}:${filename}`;
}

function serializeSoundType(flags: HitSoundFlags): number {
  return (flags.whistle ? 2 : 0) | (flags.finish ? 4 : 0) | (flags.clap ? 8 : 0);
}

function flagsEqual(a: HitSoundFlags, b: HitSoundFlags): boolean {
  return a.whistle === b.whistle && a.finish === b.finish && a.clap === b.clap;
}

function serializeTimingRow(row: TimingPointRow): string {
  return [
    trimFloat(row.time),
    trimFloat(row.beatLength),
    row.meter,
    SAMPLE_SET_TO_LEGACY[row.sampleSet],
    row.sampleIndex,
    row.volume,
    row.uninherited ? 1 : 0,
    row.effects,
  ].join(',');
}

function serializeCurve(slider: Slider): string {
  const parts: string[] = [];
  const points = slider.curvePoints;
  if (points[0]?.type) {
    parts.push(points[0].type);
    if (points[1]?.type) parts.push(`${Math.trunc(slider.x)}:${Math.trunc(slider.y)}`);
  }
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    if (p.type) parts.push(p.type);
    parts.push(`${trimFloat(Math.trunc(p.x))}:${trimFloat(Math.trunc(p.y))}`);
  }
  return parts.join('|');
}

function serializeObject(obj: HitObject, sampleMap: Readonly<Record<string, string>>): string {
  const typeBase =
    (obj.kind === 'circle' ? 1 : obj.kind === 'slider' ? 2 : 8) |
    (obj.newCombo ? 4 : 0) |
    (obj.comboOffset << 4);
  const head = `${trimFloat(Math.trunc(obj.x))},${trimFloat(Math.trunc(obj.y))},${Math.round(obj.time)},${typeBase},${serializeSoundType(obj.hitSound)}`;

  const tail = (): string => {
    if (obj.raw?.hitSample !== undefined && rawTailIntact(obj.hitSample, obj.raw.hitSample)) return obj.raw.hitSample;
    return serializeHitSampleTail(obj.hitSample, sampleMap);
  };

  if (obj.kind === 'circle') return `${head},${tail()}`;
  if (obj.kind === 'spinner') return `${head},${Math.round(obj.endTime)},${tail()}`;

  const s = obj as Slider;
  const curve = serializeCurve(s);
  // ppy：ExpectedDistance ?? path.Distance（按写出版本 v14 的路径语义计算）。
  const length =
    s.pixelLength ?? computeSliderPath(s.curvePoints, { expectedDistance: null, formatVersion: WRITE_FORMAT_VERSION }).distance;

  const objectBanks: SampleBankPair = {
    normalSet: s.hitSample.normalSet,
    additionSet: s.hitSample.additionSet,
    ...(s.hitSample.normalSetInherit ? { normalSetInherit: true } : null),
    ...(s.hitSample.additionSetInherit ? { additionSetInherit: true } : null),
  };
  const edgeSounds =
    s.raw?.edgeSounds !== undefined && rawEdgeSoundsIntact(s.edgeSounds, s.hitSound, s.raw.edgeSounds)
      ? s.raw.edgeSounds
      : s.edgeSounds.map((f) => serializeSoundType(f)).join('|');
  const edgeSets =
    s.raw?.edgeSets !== undefined && rawEdgeSetsIntact(s.edgeSets, objectBanks, s.raw.edgeSets)
      ? s.raw.edgeSets
      : s.edgeSets.map((b) => serializeTailBanks(b)).join('|');

  return `${head},${curve},${s.spanCount},${trimFloat(length)},${edgeSounds},${edgeSets},${tail()}`;
}

// ---------------------------------------------------------------------------
// 主序列化
// ---------------------------------------------------------------------------

interface SectionEmit {
  name: string;
  lines: string[];
}

/** extraLines 回填：after=k 的行插在已建模第 k 行之后（0=区段首行之前）。 */
function interleaveExtras(modeled: string[], extras: { after: number; line: string }[] | undefined): string[] {
  if (!extras || extras.length === 0) return modeled;
  const byAfter = new Map<number, string[]>();
  for (const e of extras) {
    const key = Math.min(e.after, modeled.length);
    (byAfter.get(key) ?? byAfter.set(key, []).get(key)!).push(e.line);
  }
  const out: string[] = [];
  for (let i = 0; i <= modeled.length; i++) {
    const extra = byAfter.get(i);
    if (extra) out.push(...extra);
    if (i < modeled.length) out.push(modeled[i]);
  }
  return out;
}

/** 序列化为 .osu 文本（统一 v14）。 */
export function serializeOsu(data: EditorBeatmapData, options: OsuWriteOptions = {}): string {
  const sampleMap = options.sampleMap ?? {};
  const raw: RawPreservation = data.raw ?? { bom: false, eol: '\n', preamble: [], rawSections: [], extraLines: {} };
  const eol = raw.eol;
  const extras = raw.extraLines;

  const sections: SectionEmit[] = [];

  // [General]
  {
    const g = data.general;
    const modeled = [
      `AudioFilename: ${g.audioFilename}`,
      `AudioLeadIn: ${g.audioLeadIn}`,
      `PreviewTime: ${g.previewTime}`,
      `SampleSet: ${g.sampleSetNone && g.sampleSet === 'normal' ? 'None' : SAMPLE_SET_TITLE[g.sampleSet]}`,
      `SampleVolume: ${g.sampleVolume}`,
      `StackLeniency: ${trimFloat(g.stackLeniency)}`,
      'Mode: 0',
      ...(g.countdown !== undefined ? [`Countdown: ${Math.min(3, Math.max(0, Math.trunc(g.countdown)))}`] : []),
      ...(g.letterboxInBreaks !== undefined ? [`LetterboxInBreaks: ${g.letterboxInBreaks ? 1 : 0}`] : []),
      ...(g.widescreenStoryboard !== undefined ? [`WidescreenStoryboard: ${g.widescreenStoryboard ? 1 : 0}`] : []),
      ...(g.epilepsyWarning !== undefined ? [`EpilepsyWarning: ${g.epilepsyWarning ? 1 : 0}`] : []),
      ...(g.samplesMatchPlaybackRate !== undefined ? [`SamplesMatchPlaybackRate: ${g.samplesMatchPlaybackRate ? 1 : 0}`] : []),
    ];
    sections.push({ name: 'General', lines: interleaveExtras(modeled, extras['General']) });
  }

  // [Editor]
  {
    const e = data.editor;
    const bookmarks = normalizeBookmarks(e.bookmarks);
    const modeled = [
      ...(bookmarks.length > 0 ? [`Bookmarks: ${bookmarks.join(',')}`] : []),
      `DistanceSpacing: ${trimFloat(e.distanceSpacing)}`,
      `BeatDivisor: ${e.beatDivisor}`,
      `GridSize: ${e.gridSize}`,
      `TimelineZoom: ${trimFloat(e.timelineZoom)}`,
    ];
    sections.push({ name: 'Editor', lines: interleaveExtras(modeled, extras['Editor']) });
  }

  // [Metadata]（ppy encoder 惯例：`Key: value` 带空格；值内 // 不剥）
  {
    const m = data.metadata;
    const modeled = [
      `Title: ${m.title}`,
      `TitleUnicode: ${m.titleUnicode}`,
      `Artist: ${m.artist}`,
      `ArtistUnicode: ${m.artistUnicode}`,
      `Creator: ${m.creator}`,
      `Version: ${m.version}`,
      `Source: ${m.source}`,
      `Tags: ${m.tags}`,
      `BeatmapID: ${m.beatmapId}`,
      `BeatmapSetID: ${m.beatmapSetId}`,
    ];
    sections.push({ name: 'Metadata', lines: interleaveExtras(modeled, extras['Metadata']) });
  }

  // [Difficulty]（ppy encoder 惯例：`Key: value` 带空格）
  {
    const d = data.difficulty;
    const modeled = [
      `HPDrainRate: ${trimFloat(d.hp)}`,
      `CircleSize: ${trimFloat(d.cs)}`,
      `OverallDifficulty: ${trimFloat(d.od)}`,
      `ApproachRate: ${trimFloat(d.ar)}`,
      `SliderMultiplier: ${trimFloat(d.sliderMultiplier)}`,
      `SliderTickRate: ${trimFloat(d.sliderTickRate)}`,
    ];
    sections.push({ name: 'Difficulty', lines: interleaveExtras(modeled, extras['Difficulty']) });
  }

  // [Events]：背景/视频/break 为已建模行（按规范序），storyboard 等其余行 raw 回填。
  {
    const ev = data.events;
    const modeled: string[] = [];
    if (ev.background) modeled.push(`0,0,"${ev.background}",0,0`);
    for (const v of ev.videos) modeled.push(`1,${v.offset},"${v.filename}"`);
    for (const b of ev.breaks) modeled.push(`2,${trimFloat(b.start)},${trimFloat(b.end)}`);
    sections.push({ name: 'Events', lines: interleaveExtras(modeled, extras['Events']) });
  }

  // [TimingPoints]：按时间稳定排序；未修改行 raw 回填。
  {
    const rows = [...data.timingPoints].sort(compareTimingPoints);
    const defaults = { sampleSet: data.general.sampleSet, sampleVolume: data.general.sampleVolume };
    const modeled = rows.map((r) =>
      r.raw !== undefined && rawTimingRowIntact(r, r.raw, defaults) ? r.raw : serializeTimingRow(r),
    );
    sections.push({ name: 'TimingPoints', lines: interleaveExtras(modeled, extras['TimingPoints']) });
  }

  // [Colours]
  {
    const c = data.colours;
    const modeled = [
      ...c.combo.map((rgb, i) => `Combo${i + 1} : ${rgb.join(',')}`),
      ...Object.entries(c.custom).map(([k, v]) => `${k} : ${v}`),
    ];
    sections.push({ name: 'Colours', lines: interleaveExtras(modeled, extras['Colours']) });
  }

  // [HitObjects]：按时间稳定排序。
  {
    const objects = [...data.hitObjects].sort((a, b) => a.time - b.time);
    const modeled = objects.map((o) => serializeObject(o, sampleMap));
    sections.push({ name: 'HitObjects', lines: interleaveExtras(modeled, extras['HitObjects']) });
  }

  // 未知 section 按 before 锚点插回。
  const withUnknown: SectionEmit[] = [];
  for (const s of sections) {
    for (const u of raw.rawSections.filter((u) => u.before === s.name)) withUnknown.push({ name: u.name, lines: u.lines });
    withUnknown.push(s);
  }
  for (const u of raw.rawSections.filter((u) => u.before === null)) withUnknown.push({ name: u.name, lines: u.lines });

  // 组装：版本头 + preamble + 区段。空行只从 extraLines/preamble 回填——写器
  // 自加的任何空行都会在二次解析时改变 extraLines/preamble，破坏深度相等。
  const out: string[] = [];
  out.push(`osu file format v${WRITE_FORMAT_VERSION}`);
  out.push(...raw.preamble);
  for (const s of withUnknown) {
    out.push(`[${s.name}]`);
    out.push(...s.lines);
  }
  if (out[out.length - 1] !== '') out.push('');

  const body = out.join(eol);
  return raw.bom ? `\uFEFF${body}` : body;
}
