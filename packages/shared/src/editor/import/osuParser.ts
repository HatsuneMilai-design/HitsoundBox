import { ensureTimingPointId } from '../beatmap/controlPoints';
// Phase 8：.osu 无损解析器（EDITOR_MIGRATION_PLAN §H.1，契约方案）。
// 语义逐条复刻：
// - osu.Game/Beatmaps/Formats/LegacyDecoder.cs（逐行容错、Section 枚举、StripComments、
//   Metadata 不剥 //、CleanFilename、SplitKeyVal trim）
// - osu.Game/Beatmaps/Formats/LegacyBeatmapDecoder.cs（EARLY_VERSION_TIMING_OFFSET=24、
//   难度 clamp、AR 缺省=OD、break 后首物件强制 NewCombo）
// - osu.Game/Rulesets/Objects/Legacy/ConvertHitObjectParser.cs（type 位、坐标 clamp+截断、
//   滑条字段序/repeat/length/零长度清 repeats/红锚点/显式段、hitSample 尾串、
//   edgeSounds/edgeSets、banksOnly）
// 与 ppy 的取舍（记入 Phase 8 报告）：
// - ppy 逐行 try/catch 吞异常 → 本解析器收集 warnings（{line, text, reason}），坏行同时
//   保留进 extraLines（编辑器不静默丢数据）。
// - ppy 未知 section 头会把后续行当 General 处理（Enum.TryParse 失败回 default）→ 本解析器
//   把未知 section 整体保留进 rawSections（无损优先）。
// - Events 中无法识别的行：ppy 静默忽略 → 本解析器记 warning + 保留。

import { clampDifficultyValue, clampSliderMultiplier, clampSliderTickRate } from '../core/difficulty';
import { createObjectId } from '../objects/hitObject';
import { normalizeBookmarks } from '../beatmap/bookmarks';
import { computeSliderPath } from '../objects/sliderPath';
import type {
  EditorBeatmapData,
  HitObject,
  HitSample,
  HitSoundFlags,
  PathPoint,
  RawPreservation,
  SampleBankPair,
  SampleSetName,
  Slider,
  TimingPointRow,
} from '../beatmap/types';

/** ppy LegacyBeatmapDecoder.EARLY_VERSION_TIMING_OFFSET。 */
export const EARLY_VERSION_TIMING_OFFSET = 24;
/** ppy LegacyDecoder.LATEST_VERSION（无版本头/无法识别时的回退版本）。 */
export const LATEST_FORMAT_VERSION = 14;
/** ppy LegacyBeatmapEncoder.FIRST_LAZER_VERSION。 */
export const FIRST_LAZER_VERSION = 128;

const MAX_PARSE_VALUE = 2147483647;
const MAX_COORDINATE_VALUE = 131072;
const MAX_SLIDER_CURVE_POINTS = 512;
const MAX_OSU_HIT_OBJECTS = 50_000;
const MAX_OSU_TOTAL_SLIDER_NODES = 200_000;
const FORBIDDEN_OSU_KEYS = new Set(['__proto__', 'constructor', 'prototype', '__definegetter__', '__definesetter__', '__lookupgetter__', '__lookupsetter__']);

export interface OsuParseWarning {
  /** 1 基行号。 */
  line: number;
  text: string;
  reason: string;
}

export interface OsuParseResult {
  data: EditorBeatmapData;
  formatVersion: number;
  warnings: OsuParseWarning[];
  /** === data.raw。 */
  raw: RawPreservation;
}

export class OsuModeError extends Error {
  readonly mode: number;
  constructor(mode: number) {
    super(`仅支持 osu!standard 谱面（Mode: ${mode} 不受支持）`);
    this.name = 'OsuModeError';
    this.mode = mode;
  }
}

class LineError extends Error {}

// ---------------------------------------------------------------------------
// 数值解析（C# int/double.Parse + Parsing.Parse* 的 limit/NaN 语义）
// ---------------------------------------------------------------------------

/** C# int.TryParse(NumberStyles.Integer)：失败返回 null（容错路径用）。 */
function tryParseInt(s: string): number | null {
  if (!/^\s*[+-]?\d+\s*$/.test(s)) return null;
  const v = Number(s);
  if (!Number.isSafeInteger(v) || v > MAX_PARSE_VALUE || v < -MAX_PARSE_VALUE) return null;
  return Math.trunc(v);
}

/** ppy Parsing.ParseInt：格式错误/溢出都抛（调用方转 warning）。 */
function parseIntStrict(s: string | undefined, limit = MAX_PARSE_VALUE): number {
  const v = s === undefined ? null : tryParseInt(s);
  if (v === null) throw new LineError(`无效整数: "${s ?? ''}"`);
  if (v > limit || v < -limit) throw new LineError(`整数超界: "${s}"`);
  return v;
}

const DOUBLE_RE = /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/;
const NAN_RE = /^\s*[+-]?nan\s*$/i;
const INFINITY_RE = /^\s*([+-]?)infinity\s*$/i;

/** ppy Parsing.ParseDouble（allowNaN 可选；Infinity 走超界抛出）。 */
function parseNumber(s: string | undefined, options: { limit?: number; allowNaN?: boolean } = {}): number {
  if (s === undefined) throw new LineError('缺少数值列');
  const limit = options.limit ?? MAX_PARSE_VALUE;
  if (NAN_RE.test(s)) {
    if (options.allowNaN) return Number.NaN;
    throw new LineError(`非法 NaN: "${s}"`);
  }
  const inf = INFINITY_RE.exec(s);
  let v: number;
  if (inf) v = inf[1] === '-' ? -Infinity : Infinity;
  else if (DOUBLE_RE.test(s)) v = Number(s);
  else throw new LineError(`无效数值: "${s}"`);
  if (v > limit || v < -limit) throw new LineError(`数值超界: "${s}"`);
  return v;
}

// ---------------------------------------------------------------------------
// 枚举映射 / 文件名
// ---------------------------------------------------------------------------

/** LegacySampleBank 数值 → bank 名（0=None→normal；未定义 → ppy IsDefined 回退 Normal）。 */
export function legacySampleBank(v: number): SampleSetName {
  switch (v) {
    case 0:
    case 1:
      return 'normal';
    case 2:
      return 'soft';
    case 3:
      return 'drum';
    default:
      return 'normal';
  }
}

/** TimingPoints sampleSet 列：越界抛（ppy 会得到垃圾 bank 名；我们选择 warning 丢行）。 */
function timingSampleBank(v: number): SampleSetName {
  if (v < 0 || v > 3) throw new LineError(`sampleSet 超界: ${v}`);
  return legacySampleBank(v);
}

/** General SampleSet：Enum.Parse 语义——精确名或 0..3 数值，其余抛。 */
function parseGeneralSampleSet(value: string): SampleSetName {
  switch (value) {
    case 'None':
    case 'Normal':
      return 'normal';
    case 'Soft':
      return 'soft';
    case 'Drum':
      return 'drum';
    default: {
      const v = tryParseInt(value);
      if (v !== null && v >= 0 && v <= 3) return legacySampleBank(v);
      throw new LineError(`未知 SampleSet: "${value}"`);
    }
  }
}

/** ppy SupportedExtensions.VIDEO_EXTENSIONS。 */
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.avi', '.flv', '.mpg', '.wmv', '.m4v']);

function fileExtension(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i).toLowerCase();
}

/** ppy CleanFilename：\\\\ → \\、剥引号、反斜杠标准化为正斜杠。 */
export function cleanFilename(path: string): string {
  return path.replace(/\\\\/g, '\\').replace(/^"+|"+$/g, '').replace(/\\/g, '/');
}

// ---------------------------------------------------------------------------
// hitSample 尾串 / edgeSounds / edgeSets（导出给 writer 做「未修改」判定）
// ---------------------------------------------------------------------------

const ALL_INHERIT: SampleBankPair = {
  normalSet: 'normal',
  additionSet: 'normal',
  normalSetInherit: true,
  additionSetInherit: true,
};

function bankOrInherit(v: number): SampleSetName | null {
  return v === 0 ? null : legacySampleBank(v);
}

/**
 * 尾串 bank 对（normalSet:additionSet）。空串返回 null（ppy readCustomSampleBanks 早退：
 * 调用方保持既有 bankInfo——物件级=全继承、节点级=物件 bank 克隆）。
 */
export function parseTailBanks(tail: string): SampleBankPair | null {
  if (tail === '') return null;
  const split = tail.split(':');
  const n = bankOrInherit(parseIntStrict(split[0]));
  const a = bankOrInherit(parseIntStrict(split[1]));
  return {
    normalSet: n ?? 'normal',
    additionSet: a ?? n ?? 'normal',
    ...(n === null ? { normalSetInherit: true } : null),
    ...(a === null ? { additionSetInherit: true } : null),
  };
}

/** 物件 hitSample 尾串（banksOnly=false：含 index/volume/filename）。 */
export function parseHitSampleTail(tail: string): HitSample {
  if (tail === '') return { ...ALL_INHERIT, customIndex: 0, volume: 0 };
  const split = tail.split(':');
  const banks = parseTailBanks(tail)!;
  const customIndex = split.length > 2 ? parseIntStrict(split[2]) : 0;
  const volume = split.length > 3 ? Math.max(0, parseIntStrict(split[3])) : 0;
  const rawFilename = split.length > 4 && split[4] !== '' ? split[4] : undefined;
  return { ...banks, customIndex, volume, ...(rawFilename !== undefined ? { rawFilename } : null) };
}

function flagsFromLegacySoundType(v: number): HitSoundFlags {
  return { whistle: (v & 2) !== 0, finish: (v & 4) !== 0, clap: (v & 8) !== 0 };
}

/** 逐节点 hitSound（缺项跟随物件；非法项按 0，ppy int.TryParse 语义）。 */
export function parseEdgeSounds(raw: string, nodes: number, objectSound: HitSoundFlags): HitSoundFlags[] {
  const adds = raw.split('|');
  const out: HitSoundFlags[] = [];
  for (let i = 0; i < nodes; i++) {
    if (i >= adds.length) out.push({ ...objectSound });
    else out.push(flagsFromLegacySoundType(tryParseInt(adds[i]) ?? 0));
  }
  return out;
}

/** 逐节点 bank 对（缺项/空项跟随物件 bank 克隆，ppy nodeBankInfos Clone 语义）。 */
export function parseEdgeSets(raw: string, nodes: number, objectBanks: SampleBankPair): SampleBankPair[] {
  const sets = raw.split('|');
  const out: SampleBankPair[] = [];
  for (let i = 0; i < nodes; i++) {
    if (i >= sets.length) {
      out.push({ ...objectBanks });
      continue;
    }
    const parsed = parseTailBanks(sets[i]);
    out.push(parsed ?? { ...objectBanks });
  }
  return out;
}

// ---------------------------------------------------------------------------
// TimingPoints 行
// ---------------------------------------------------------------------------

export interface TimingLineDefaults {
  sampleSet: SampleSetName;
  sampleVolume: number;
}

/** 解析 TimingPoints 行（offset 用于 v<5 +24ms；writer「未修改」判定时传 0）。 */
export function parseTimingPointLine(line: string, offset: number, defaults: TimingLineDefaults): TimingPointRow {
  const split = line.split(',');

  const time = parseNumber(split[0].trim()) + offset;
  const beatLength = parseNumber((split[1] ?? '').trim(), { allowNaN: true });

  let meter = 4;
  if (split.length >= 3) meter = split[2][0] === '0' ? 4 : parseIntStrict(split[2]);

  let sampleSet = defaults.sampleSet;
  if (split.length >= 4) sampleSet = timingSampleBank(parseIntStrict(split[3]));

  let sampleIndex = 0;
  if (split.length >= 5) sampleIndex = parseIntStrict(split[4]);

  let volume = defaults.sampleVolume;
  if (split.length >= 6) volume = parseIntStrict(split[5]);

  let uninherited = true;
  if (split.length >= 7) uninherited = split[6].trim()[0] === '1';

  let effects = 0;
  if (split.length >= 8) effects = parseIntStrict(split[7]);

  if (uninherited && Number.isNaN(beatLength)) throw new LineError('红线 beatLength 不能为 NaN');

  const row = { time, beatLength, meter, sampleSet, sampleIndex, volume, uninherited, effects, raw: line };
  ensureTimingPointId(row);
  return row;
}

// ---------------------------------------------------------------------------
// 滑条曲线串
// ---------------------------------------------------------------------------

function curveTypeOf(letter: string): 'L' | 'B' | 'P' | 'C' {
  // ppy convertPathType：未识别字母 default → CATMULL；B{degree} 的 degree 不入模型（v128 扩展）。
  switch (letter[0]) {
    case 'L':
      return 'L';
    case 'B':
      return 'B';
    case 'P':
      return 'P';
    default:
      return 'C';
  }
}

/** 解析滑条曲线串为绝对坐标点列（首点=头部，ppy convertPathString）。 */
export function parseCurveString(curve: string, headX: number, headY: number, legacy: boolean): PathPoint[] {
  const tokens = curve.split('|');
  const points: PathPoint[] = [];
  let pendingType: 'L' | 'B' | 'P' | 'C' | undefined;
  let pointsSinceLetter = 0;

  for (const token of tokens) {
    if (token === '') throw new LineError('曲线串含空段');
    if (/\p{L}/u.test(token[0])) {
      if (pendingType !== undefined || (points.length > 0 && pointsSinceLetter === 0))
        throw new LineError('曲线串含无点段');
      const t = curveTypeOf(token[0]);
      if (points.length === 0) {
        // 首段：头部点携带该 type（ppy 为首段前置零相对点）。
        points.push({ x: headX, y: headY, type: t });
      } else {
        pendingType = t;
      }
      pointsSinceLetter = 0;
      continue;
    }
    const vertex = token.split(':');
    let px = parseNumber(vertex[0], { limit: MAX_COORDINATE_VALUE });
    let py = parseNumber(vertex[1], { limit: MAX_COORDINATE_VALUE });
    if (legacy) {
      px = Math.trunc(px);
      py = Math.trunc(py);
    }
    const p: PathPoint = { x: px, y: py };
    if (pendingType !== undefined) {
      p.type = pendingType;
      pendingType = undefined;
    }
    points.push(p);
    if (points.length > MAX_SLIDER_CURVE_POINTS) {
      throw new LineError(`滑条控制点数超出上限（>${MAX_SLIDER_CURVE_POINTS}）`);
    }
    pointsSinceLetter++;
  }

  if (pendingType !== undefined) throw new LineError('曲线串以段字母结尾');
  if (points.length === 0) points.push({ x: headX, y: headY });
  return points;
}

// ---------------------------------------------------------------------------
// HitObjects 行
// ---------------------------------------------------------------------------

interface ObjectParseContext {
  offset: number;
  formatVersion: number;
  firstObject: boolean;
  lastWasSpinner: boolean;
  sliderNodeBudgetRemaining: number;
}

function parseHitObjectLine(line: string, ctx: ObjectParseContext): { obj: HitObject; isSpinner: boolean } {
  const split = line.split(',');
  const legacy = ctx.formatVersion < FIRST_LAZER_VERSION;

  const fx = Math.min(512, Math.max(0, parseNumber(split[0], { limit: MAX_COORDINATE_VALUE })));
  const fy = Math.min(512, Math.max(0, parseNumber(split[1], { limit: MAX_COORDINATE_VALUE })));
  // ppy：legacy 版本坐标 (int) 截断；v128+ 保留小数。
  const x = legacy ? Math.trunc(fx) : fx;
  const y = legacy ? Math.trunc(fy) : fy;

  const time = parseNumber(split[2]) + ctx.offset;
  const typeRaw = parseIntStrict(split[3]);

  const comboOffsetBits = (typeRaw & 0b1110000) >> 4;
  const newComboBit = (typeRaw & 4) !== 0;
  const hitSound = flagsFromLegacySoundType(parseIntStrict(split[4]));

  // ppy 分支序：Circle → Slider → Spinner → Hold。
  if ((typeRaw & 1) !== 0) {
    let hitSample: HitSample = { ...ALL_INHERIT, customIndex: 0, volume: 0 };
    let rawTail: string | undefined;
    if (split.length > 5) {
      rawTail = split[5];
      hitSample = parseHitSampleTail(split[5]);
    }
    const newCombo = ctx.firstObject || ctx.lastWasSpinner || newComboBit;
    return {
      obj: {
        id: createObjectId(),
        kind: 'circle',
        x,
        y,
        time,
        newCombo,
        comboOffset: newCombo ? comboOffsetBits : 0,
        hitSound,
        hitSample,
        ...(rawTail !== undefined ? { raw: { hitSample: rawTail } } : null),
      },
      isSpinner: false,
    };
  }

  if ((typeRaw & 2) !== 0) {
    const repeatRaw = parseIntStrict(split[6]);
    if (repeatRaw > 9000) throw new LineError('repeat 数过高（>9000）');
    const spanCount = Math.max(1, repeatRaw);

    let pixelLength: number | null = null;
    if (split.length > 7) {
      const len = Math.max(0, parseNumber(split[7], { limit: MAX_COORDINATE_VALUE }));
      pixelLength = len === 0 ? null : len;
    }

    let hitSample: HitSample = { ...ALL_INHERIT, customIndex: 0, volume: 0 };
    let rawTail: string | undefined;
    if (split.length > 10) {
      rawTail = split[10];
      // ppy banksOnly=true：滑条尾串只取 bank 对，index/volume/filename 不入模型。
      const banks = parseTailBanks(split[10]);
      if (banks) hitSample = { ...banks, customIndex: 0, volume: 0 };
    }

    const curvePoints = parseCurveString(split[5], x, y, legacy);
    const nodes = spanCount + 1;
    if (nodes + curvePoints.length > ctx.sliderNodeBudgetRemaining) {
      throw new LineError('谱面滑条折返节点总预算超限');
    }
    ctx.sliderNodeBudgetRemaining -= nodes + curvePoints.length;

    let edgeSounds: HitSoundFlags[] = Array.from({ length: nodes }, () => ({ ...hitSound }));
    let rawEdgeSounds: string | undefined;
    if (split.length > 8) {
      rawEdgeSounds = split[8];
      if (split[8].length > 0) edgeSounds = parseEdgeSounds(split[8], nodes, hitSound);
    }

    const objectBanks: SampleBankPair = {
      normalSet: hitSample.normalSet,
      additionSet: hitSample.additionSet,
      ...(hitSample.normalSetInherit ? { normalSetInherit: true } : null),
      ...(hitSample.additionSetInherit ? { additionSetInherit: true } : null),
    };
    let edgeSets: SampleBankPair[] = Array.from({ length: nodes }, () => ({ ...objectBanks }));
    let rawEdgeSets: string | undefined;
    if (split.length > 9) {
      rawEdgeSets = split[9];
      if (split[9].length > 0) edgeSets = parseEdgeSets(split[9], nodes, objectBanks);
    }

    // 零长度滑条清 repeats（ppy createSlider 启发式，Precision.AlmostEquals(double)=1e-7）。
    let finalSpan = spanCount;
    const distance = computeSliderPath(curvePoints, { expectedDistance: pixelLength, formatVersion: ctx.formatVersion }).distance;
    if (Math.abs(distance) <= 1e-7) {
      finalSpan = 1;
      edgeSounds = [edgeSounds[0], edgeSounds[edgeSounds.length - 1]];
      edgeSets = [edgeSets[0], edgeSets[edgeSets.length - 1]];
    }

    const newCombo = ctx.firstObject || ctx.lastWasSpinner || newComboBit;
    const slider: Slider = {
      id: createObjectId(),
      kind: 'slider',
      x,
      y,
      time,
      newCombo,
      comboOffset: newCombo ? comboOffsetBits : 0,
      hitSound,
      hitSample,
      curvePoints,
      spanCount: finalSpan,
      pixelLength,
      edgeSounds,
      edgeSets,
      ...(rawTail !== undefined || rawEdgeSounds !== undefined || rawEdgeSets !== undefined
        ? {
            raw: {
              ...(rawTail !== undefined ? { hitSample: rawTail } : null),
              ...(rawEdgeSounds !== undefined ? { edgeSounds: rawEdgeSounds } : null),
              ...(rawEdgeSets !== undefined ? { edgeSets: rawEdgeSets } : null),
            },
          }
        : null),
    };
    return { obj: slider, isSpinner: false };
  }

  if ((typeRaw & 8) !== 0) {
    const endTime = Math.max(time, parseNumber(split[5]) + ctx.offset);
    let hitSample: HitSample = { ...ALL_INHERIT, customIndex: 0, volume: 0 };
    let rawTail: string | undefined;
    if (split.length > 6) {
      rawTail = split[6];
      hitSample = parseHitSampleTail(split[6]);
    }
    return {
      obj: {
        id: createObjectId(),
        kind: 'spinner',
        // ppy：spinner 位置固定 playfield 中心；comboOffset 不可用。
        x: 256,
        y: 192,
        time,
        newCombo: newComboBit,
        comboOffset: 0,
        hitSound,
        hitSample,
        endTime,
        ...(rawTail !== undefined ? { raw: { hitSample: rawTail } } : null),
      },
      isSpinner: true,
    };
  }

  if ((typeRaw & 128) !== 0) throw new LineError('hold(128) 为 mania 物件，std 编辑器不支持');
  throw new LineError(`未知物件 type: ${typeRaw}`);
}

// ---------------------------------------------------------------------------
// 主解析流程
// ---------------------------------------------------------------------------

const KNOWN_SECTIONS = new Set([
  'General',
  'Editor',
  'Metadata',
  'Difficulty',
  'Events',
  'TimingPoints',
  'Colours',
  'HitObjects',
]);

/** LegacyEventType：数值 0..6 或精确名（ppy Enum.TryParse 区分大小写）。 */
function legacyEventType(token: string): number | null {
  switch (token) {
    case 'Background':
      return 0;
    case 'Video':
      return 1;
    case 'Break':
      return 2;
    case 'Colour':
      return 3;
    case 'Sprite':
      return 4;
    case 'Sample':
      return 5;
    case 'Animation':
      return 6;
    default: {
      const v = tryParseInt(token);
      return v !== null && v >= 0 && v <= 6 ? v : null;
    }
  }
}

/** 解析 .osu 文本。Mode≠0 抛 OsuModeError；其余坏行收集为 warnings（不中断）。 */
export function parseOsu(text: string): OsuParseResult {
  const bom = text.charCodeAt(0) === 0xfeff;
  if (bom) text = text.slice(1);

  // 行拆分（保留 \r 信息以检测主流行尾）。
  const physicalLines = text.split('\n');
  let crlf = 0;
  let lf = 0;
  for (const l of physicalLines) {
    if (l.endsWith('\r')) crlf++;
    else lf++;
  }
  const eol: '\r\n' | '\n' = crlf > lf ? '\r\n' : '\n';
  const lines = physicalLines.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  // 末尾换行产生的空尾行不是内容行。
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  const warnings: OsuParseWarning[] = [];
  const data: EditorBeatmapData = {
    general: {
      audioFilename: '',
      audioLeadIn: 0,
      previewTime: -1,
      sampleSet: 'normal',
      sampleVolume: 100,
      stackLeniency: 0.7,
    },
    editor: { bookmarks: [], distanceSpacing: 1, beatDivisor: 4, gridSize: 4, timelineZoom: 1 },
    metadata: {
      title: '',
      titleUnicode: '',
      artist: '',
      artistUnicode: '',
      creator: '',
      version: '',
      source: '',
      tags: '',
      beatmapId: 0,
      beatmapSetId: 0,
    },
    difficulty: { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 },
    timingPoints: [],
    hitObjects: [],
    colours: { combo: [], custom: Object.create(null) as Record<string, string> },
    events: { videos: [], breaks: [] },
    sampleFiles: Object.create(null),
  };

  const raw: RawPreservation = { bom, eol, preamble: [], rawSections: [], extraLines: {} };
  data.raw = raw;

  // ---- 版本头：首行非空内容包含「osu file format v」即识别（ppy 前缀匹配 + fallback v14）----
  let formatVersion = LATEST_FORMAT_VERSION;
  let bodyStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '') {
      raw.preamble.push(l);
      bodyStart = i + 1;
      continue;
    }
    if (l.includes('osu file format v')) {
      // pgy：m.Split('v').Last() → 取最后一个 'v' 之后的整数。
      const v = tryParseInt(l.slice(l.lastIndexOf('v') + 1));
      if (v !== null && v > 0) formatVersion = v;
      bodyStart = i + 1;
    }
    break;
  }
  // 版本行被消费（序列化统一重写 v14）；其前的空行已入 preamble。

  const offset = formatVersion < 5 ? EARLY_VERSION_TIMING_OFFSET : 0;

  const extra = (section: string, after: number, line: string) => {
    (raw.extraLines[section] ??= []).push({ after, line });
  };
  const warn = (lineNo: number, line: string, reason: string) => {
    warnings.push({ line: lineNo, text: line.length > 50 ? `${line.slice(0, 50)}…` : line, reason });
  };

  let section = '';
  let sawSection = false;
  let modeledCount = 0;
  let unknown: { name: string; lines: string[] } | null = null;
  const pendingUnknown: { name: string; lines: string[] }[] = [];
  const unknownSections: { name: string; lines: string[]; before: string | null }[] = [];
  const stashUnknown = () => {
    if (unknown) pendingUnknown.push(unknown);
    unknown = null;
  };
  const flushUnknown = (before: string | null) => {
    stashUnknown();
    for (const u of pendingUnknown) unknownSections.push({ ...u, before });
    pendingUnknown.length = 0;
  };

  let hasApproachRate = false;
  const objCtx: ObjectParseContext = {
    offset,
    formatVersion,
    firstObject: true,
    lastWasSpinner: false,
    sliderNodeBudgetRemaining: MAX_OSU_TOTAL_SLIDER_NODES,
  };
  const pendingObjects: HitObject[] = [];

  for (let i = bodyStart; i < lines.length; i++) {
    const lineNo = i + 1;
    const original = lines[i];
    let line = original;

    // ppy ShouldSkipLine：空行/空白行/整行注释（trim start 后 // 开头）。
    const skip = line.trim() === '' || line.trimStart().startsWith('//');
    // ppy StripComments（Metadata 除外；index>0 才剥）。
    if (!skip && section !== 'Metadata') {
      const ci = line.indexOf('//');
      if (ci > 0) line = line.slice(0, ci);
    }
    line = line.trimEnd();

    if (!skip && line.startsWith('[') && line.endsWith(']')) {
      const name = line.slice(1, -1);
      sawSection = true;
      if (KNOWN_SECTIONS.has(name)) {
        flushUnknown(name);
        section = name;
        modeledCount = 0;
      } else {
        stashUnknown();
        section = '';
        unknown = { name, lines: [] };
      }
      continue;
    }

    if (!sawSection) {
      raw.preamble.push(original);
      continue;
    }

    if (unknown) {
      unknown.lines.push(original);
      continue;
    }

    if (skip) {
      extra(section, modeledCount, original);
      continue;
    }

    let modeled = false;
    try {
      switch (section) {
        case 'General':
          modeled = handleGeneral(line, data, offset);
          break;
        case 'Editor':
          modeled = handleEditor(line, data);
          break;
        case 'Metadata':
          modeled = handleMetadata(line, data);
          break;
        case 'Difficulty': {
          const r = handleDifficulty(line, data, hasApproachRate);
          hasApproachRate = r.hasApproachRate;
          modeled = r.modeled;
          break;
        }
        case 'Events':
          modeled = handleEvent(line, data, offset);
          break;
        case 'TimingPoints':
          data.timingPoints.push(parseTimingPointLine(line, offset, data.general));
          modeled = true;
          break;
        case 'Colours':
          handleColours(line, data);
          modeled = true;
          break;
        case 'HitObjects': {
          if (pendingObjects.length >= MAX_OSU_HIT_OBJECTS) {
            throw new LineError(`谱面物件数量超出上限（>${MAX_OSU_HIT_OBJECTS}）`);
          }
          const { obj, isSpinner } = parseHitObjectLine(line, objCtx);
          objCtx.firstObject = false;
          objCtx.lastWasSpinner = isSpinner;
          pendingObjects.push(obj);
          modeled = true;
          break;
        }
        default:
          modeled = false;
      }
    } catch (e) {
      if (e instanceof OsuModeError) throw e;
      warn(lineNo, original, e instanceof Error ? e.message : String(e));
      modeled = false;
    }
    if (modeled) modeledCount++;
    else extra(section, modeledCount, original);
  }
  flushUnknown(null);
  raw.rawSections = unknownSections;

  // ---- 难度收尾（ppy applyDifficultyRestrictions + AR 缺省=OD）----
  if (!hasApproachRate) data.difficulty.ar = data.difficulty.od;
  data.difficulty.hp = clampDifficultyValue(data.difficulty.hp);
  data.difficulty.cs = clampDifficultyValue(data.difficulty.cs);
  data.difficulty.od = clampDifficultyValue(data.difficulty.od);
  data.difficulty.ar = clampDifficultyValue(data.difficulty.ar);
  data.difficulty.sliderMultiplier = clampSliderMultiplier(data.difficulty.sliderMultiplier);
  data.difficulty.sliderTickRate = clampSliderTickRate(data.difficulty.sliderTickRate);

  // ---- 物件按时间稳定排序 + break 按时间排序后执行强制 NewCombo（ppy postProcessBreaks）----
  const sorted = [...pendingObjects].sort((a, b) => a.time - b.time);
  {
    let cur = 0;
    let force = false;
    const breaks = [...data.events.breaks].sort((a, b) => a.start - b.start || a.end - b.end);
    for (const h of sorted) {
      while (cur < breaks.length && breaks[cur].end < h.time) {
        force = true;
        cur++;
      }
      h.newCombo = h.newCombo || force;
      force = false;
    }
  }
  data.hitObjects = sorted;

  return { data, formatVersion, warnings, raw };
}

// ---------------------------------------------------------------------------
// 各 section 键值行处理（返回 true=已建模；false=未建模，调用方入 extraLines）
// ---------------------------------------------------------------------------

/** SplitKeyVal：首个 ':' 拆分，两侧 trim。 */
function splitKeyVal(line: string): [string, string] {
  const i = line.indexOf(':');
  if (i < 0) return [line.trim(), ''];
  return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
}

function parseGeneralBool(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  return parseIntStrict(trimmed) !== 0;
}

function handleGeneral(line: string, data: EditorBeatmapData, offset: number): boolean {
  const [key, value] = splitKeyVal(line);
  switch (key) {
    case 'AudioFilename':
      data.general.audioFilename = value.replace(/\\/g, '/');
      return true;
    case 'AudioLeadIn':
      data.general.audioLeadIn = parseIntStrict(value);
      return true;
    case 'PreviewTime': {
      const t = parseIntStrict(value);
      data.general.previewTime = t === -1 ? -1 : t + offset;
      return true;
    }
    case 'Countdown':
      data.general.countdown = Math.min(3, Math.max(0, parseIntStrict(value)));
      return true;
    case 'SampleSet':
      data.general.sampleSet = parseGeneralSampleSet(value);
      if (value === 'None' || value === '0') data.general.sampleSetNone = true;
      return true;
    case 'SampleVolume':
      data.general.sampleVolume = parseIntStrict(value);
      return true;
    case 'StackLeniency':
      data.general.stackLeniency = parseNumber(value);
      return true;
    case 'Mode': {
      const mode = parseIntStrict(value);
      if (mode !== 0) throw new OsuModeError(mode);
      return true;
    }
    case 'LetterboxInBreaks':
      data.general.letterboxInBreaks = parseGeneralBool(value);
      return true;
    case 'WidescreenStoryboard':
      data.general.widescreenStoryboard = parseGeneralBool(value);
      return true;
    case 'EpilepsyWarning':
      data.general.epilepsyWarning = parseGeneralBool(value);
      return true;
    case 'SamplesMatchPlaybackRate':
      data.general.samplesMatchPlaybackRate = parseGeneralBool(value);
      return true;
    default:
      return false;
  }
}

function handleEditor(line: string, data: EditorBeatmapData): boolean {
  const [key, value] = splitKeyVal(line);
  switch (key) {
    case 'Bookmarks':
      data.editor.bookmarks = normalizeBookmarks(value
        .split(',')
        .map((v) => tryParseInt(v))
        .filter((v): v is number => v !== null));
      return true;
    case 'DistanceSpacing':
      data.editor.distanceSpacing = Math.max(0, parseNumber(value));
      return true;
    case 'BeatDivisor':
      data.editor.beatDivisor = Math.min(64, Math.max(1, parseIntStrict(value)));
      return true;
    case 'GridSize':
      data.editor.gridSize = parseIntStrict(value);
      return true;
    case 'TimelineZoom':
      data.editor.timelineZoom = Math.max(0, parseNumber(value));
      return true;
    default:
      return false;
  }
}

function handleMetadata(line: string, data: EditorBeatmapData): boolean {
  const [key, value] = splitKeyVal(line);
  const m = data.metadata;
  switch (key) {
    case 'Title':
      m.title = value;
      return true;
    case 'TitleUnicode':
      m.titleUnicode = value;
      return true;
    case 'Artist':
      m.artist = value;
      return true;
    case 'ArtistUnicode':
      m.artistUnicode = value;
      return true;
    case 'Creator':
      m.creator = value;
      return true;
    case 'Version':
      m.version = value;
      return true;
    case 'Source':
      m.source = value;
      return true;
    case 'Tags':
      m.tags = value;
      return true;
    case 'BeatmapID':
      m.beatmapId = parseIntStrict(value);
      return true;
    case 'BeatmapSetID':
      m.beatmapSetId = parseIntStrict(value);
      return true;
    default:
      return false;
  }
}

function handleDifficulty(
  line: string,
  data: EditorBeatmapData,
  hasApproachRate: boolean,
): { modeled: boolean; hasApproachRate: boolean } {
  const [key, value] = splitKeyVal(line);
  const d = data.difficulty;
  switch (key) {
    case 'HPDrainRate':
      d.hp = parseNumber(value);
      break;
    case 'CircleSize':
      d.cs = parseNumber(value);
      break;
    case 'OverallDifficulty':
      d.od = parseNumber(value);
      if (!hasApproachRate) d.ar = d.od;
      break;
    case 'ApproachRate':
      d.ar = parseNumber(value);
      return { modeled: true, hasApproachRate: true };
    case 'SliderMultiplier':
      d.sliderMultiplier = parseNumber(value);
      break;
    case 'SliderTickRate':
      d.sliderTickRate = parseNumber(value);
      break;
    default:
      return { modeled: false, hasApproachRate };
  }
  return { modeled: true, hasApproachRate };
}

/** 拆分 [Events] 逗号行，保留双引号包裹文件名内的逗号。 */
function splitEventFields(line: string): string[] {
  const fields: string[] = [];
  let start = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ',' && !inQuotes) {
      fields.push(line.slice(start, i));
      start = i + 1;
    }
  }
  fields.push(line.slice(start));
  return fields;
}

function handleEvent(line: string, data: EditorBeatmapData, offset: number): boolean {
  const split = splitEventFields(line);
  const type = legacyEventType(split[0]);
  if (type === null) throw new LineError(`无法识别的 Events 行: "${split[0]}"`);
  switch (type) {
    case 0: {
      // Background
      if (split.length < 3) throw new LineError('Background 行列缺失');
      data.events.background = cleanFilename(split[2]);
      return true;
    }
    case 1: {
      // Video：非视频扩展名按背景处理（ppy 特例）；视频扩展名入 videos（多视频保留）。
      if (split.length < 3) throw new LineError('Video 行列缺失');
      const filename = cleanFilename(split[2]);
      if (!VIDEO_EXTENSIONS.has(fileExtension(filename))) {
        data.events.background = filename;
      } else {
        data.events.videos.push({ filename, offset: tryParseInt(split[1] ?? '') ?? 0 });
      }
      return true;
    }
    case 2: {
      // Break：end = max(start, end)（ppy）。
      const start = parseNumber(split[1]) + offset;
      const end = Math.max(start, parseNumber(split[2]) + offset);
      data.events.breaks.push({ start, end });
      return true;
    }
    case 4:
      // Sprite：首个 sprite 在无背景时充当背景（行本体保留 raw）。
      if (!data.events.background) {
        if (split.length < 4) throw new LineError('Sprite 行列缺失');
        data.events.background = cleanFilename(split[3]);
      }
      return false;
    default:
      // Colour(3)/Sample(5)/Animation(6)：未建模 storyboard 行，保留。
      return false;
  }
}

function handleColours(line: string, data: EditorBeatmapData): void {
  const [key, value] = splitKeyVal(line);
  const split = value.split(',');
  if (split.length !== 3) throw new LineError(`颜色分量数错误: "${value}"`);
  const rgb = split.map((c) => {
    const v = tryParseInt(c);
    if (v === null || v < 0 || v > 255) throw new LineError(`颜色分量越界: "${c}"`);
    return v;
  }) as [number, number, number];

  // pgy：key[5..] TryParse 且 1..8 → combo 色（按文件序追加）；其余键 → custom。
  const comboMatch = /^Combo(\d+)$/.exec(key);
  const comboIndex = comboMatch ? Number(comboMatch[1]) : 0;
  if (comboIndex >= 1 && comboIndex <= 8) data.colours.combo.push(rgb);
  else if (!FORBIDDEN_OSU_KEYS.has(key.toLowerCase())) data.colours.custom[key] = rgb.join(',');
}
