// 方案 G.2 的核心类型。与 .osu 行结构一一对应（红绿线行模型 + 派生缓存层）。

export type SampleSetName = 'normal' | 'soft' | 'drum';

/** 编辑器扩展：对音效库条目的引用（不入 .osu，入工程文件）。entryKey = baseUrl + '|' + path。 */
export interface SampleRef {
  kind: 'library';
  entryKey: string;
}

/**
 * 谱面音效文件来源（2026-10-08 自定义音效重做）：osz 内嵌文件（字节在工程资产
 * store，按 filename 取）/ 音效库条目（拖入，导出时抓取入包）。
 */
export type BeatmapSampleLayer =
  | { kind: 'embedded'; filename: string }
  | { kind: 'library'; entryKey: string }
  | { kind: 'default'; bank: SampleSetName; name: string };

export type BeatmapSampleSource =
  | BeatmapSampleLayer
  | { kind: 'composite'; layers: BeatmapSampleLayer[] };

/** 与 .osu [TimingPoints] 行一一对应。 */
export interface TimingPointRow {
  /** 内部稳定行 ID，不写入 .osu。 */
  id?: string;
  /** ms，可为小数。 */
  time: number;
  /** >0 红线；<0 绿线（SV = -100/beatLength）。 */
  beatLength: number;
  /** 拍号分子。 */
  meter: number;
  sampleSet: SampleSetName;
  /** 0=默认，≥2 自定义槽。 */
  sampleIndex: number;
  /** 0=继承 General.SampleVolume。 */
  volume: number;
  /** true=红线。 */
  uninherited: boolean;
  /** bit0=kiai, bit3=omitFirstBarLine。 */
  effects: number;
  /** Phase 8：原始行文本（未修改时序列化原样回填，保留「列缺失 vs 显式 0」）。 */
  raw?: string;
}

/**
 * hitSample / edgeSets 共用的 bank 对。
 * 显式 1/2/3 = normal/soft/drum；.osu 的 0 值经 inherit 标记表达（见下）。
 */
export interface SampleBankPair {
  normalSet: SampleSetName;
  additionSet: SampleSetName;
  /** .osu normalSet=0：继承控制点 bank（ppy BankSpecified=false）。 */
  normalSetInherit?: boolean;
  /** .osu additionSet=0：跟随 normalSet（ppy EditorAutoBank；normalSet 也继承时同继承控制点）。 */
  additionSetInherit?: boolean;
}

/** 物件尾部 hitSample（normalSet:additionSet:index:volume:filename）。 */
export interface HitSample extends SampleBankPair {
  customIndex: number;
  /** 0=继承控制点音量。 */
  volume: number;
  /** 编辑器扩展：音效库引用。 */
  sampleRef?: SampleRef;
  /** .osu 往返用原始 filename 串。 */
  rawFilename?: string;
}

/** normal 恒在（叠层），这里只记录可加项。 */
export interface HitSoundFlags {
  whistle: boolean;
  finish: boolean;
  clap: boolean;
}

/** 滑条路径点；type 缺省=延续前一段（红锚点语义在 type 显式出现时生效）。 */
export interface PathPoint {
  x: number;
  y: number;
  type?: 'L' | 'B' | 'P' | 'C';
}

/** 物件级原始串保留（Phase 8 无损往返；未修改时序列化原样回填）。 */
export interface ObjectRawPreservation {
  /** hitSample 尾串原串（如 "0:0:0:0:"、"2:3:4:70:kick.wav"）。 */
  hitSample?: string;
  /** 滑条 edgeSounds 原串（如 "2|0|8"）。 */
  edgeSounds?: string;
  /** 滑条 edgeSets 原串（如 "1:0|0:0"）。 */
  edgeSets?: string;
}

export interface BaseObject {
  /** 导入顺序，用于等时物件的跨端排序。 */
  sortOrder?: number;
  /** 编辑器内部 id（选择/undo 用）。 */
  id: string;
  /** osu!px。 */
  x: number;
  y: number;
  time: number;
  newCombo: boolean;
  /** (type>>4)&7，仅 newCombo 时生效。 */
  comboOffset: number;
  hitSound: HitSoundFlags;
  hitSample: HitSample;
  /** Phase 8 无损往返原始串。 */
  raw?: ObjectRawPreservation;
}

export interface HitCircle extends BaseObject {
  kind: 'circle';
}

export interface Slider extends BaseObject {
  kind: 'slider';
  curvePoints: PathPoint[];
  /** = .osu repeat 字段原值（span 数，解析/序列化无换算；repeat=0 收敛为 1）。 */
  spanCount: number;
  /** 0/缺省 = null（ExpectedDistance 语义）。 */
  pixelLength: number | null;
  /** 逐节点 hitSound（spanCount+1 项）。 */
  edgeSounds: HitSoundFlags[];
  /** 逐节点 sample sets（spanCount+1 项；0=继承语义见 SampleBankPair 标志位）。 */
  edgeSets: SampleBankPair[];
}

export interface Spinner extends BaseObject {
  kind: 'spinner';
  endTime: number;
}

export type HitObject = HitCircle | Slider | Spinner;

/** combo 派生信息（editorBeatmap 重算维护）。 */
export interface ComboInfo {
  comboIndex: number;
  comboIndexWithOffsets: number;
  indexInCurrentCombo: number;
  lastInCombo: boolean;
}

export interface GeneralSettings {
  audioFilename: string;
  audioLeadIn: number;
  previewTime: number;
  sampleSet: SampleSetName;
  /** 原文写的是 SampleSet: None（或 0）：模型按 normal 用，导出时仍是 normal 就原样写 None（2026-10-09 整蛊图往返）。 */
  sampleSetNone?: boolean;
  sampleVolume: number;
  stackLeniency: number;
  countdown?: number;
  letterboxInBreaks?: boolean;
  widescreenStoryboard?: boolean;
  epilepsyWarning?: boolean;
  samplesMatchPlaybackRate?: boolean;
}

export interface EditorSettings {
  bookmarks: number[];
  distanceSpacing: number;
  beatDivisor: number;
  gridSize: number;
  timelineZoom: number;
}

export interface BeatmapMetadata {
  title: string;
  titleUnicode: string;
  artist: string;
  artistUnicode: string;
  creator: string;
  version: string;
  source: string;
  tags: string;
  beatmapId: number;
  beatmapSetId: number;
}

export interface DifficultySettings {
  hp: number;
  cs: number;
  od: number;
  /** ar 缺省=od（解析语义）。 */
  ar: number;
  sliderMultiplier: number;
  sliderTickRate: number;
}

/** H.1 无损往返的原始文本保留（Phase 8 解析器填充）。 */
export interface RawPreservation {
  /** 文件是否以 BOM 开头。 */
  bom: boolean;
  /** 主流行尾（序列化沿用）。 */
  eol: '\r\n' | '\n';
  /** 首个 section 头之前的额外行（版本头之后、首 section 之前；不含版本头本身）。 */
  preamble: string[];
  /**
   * 未建模 section 的原始行（按文件出现序）。before = 文件中下一个已建模 section 名
   * （null = 其后无已建模 section）；序列化插回对应位置。
   */
  rawSections: { name: string; lines: string[]; before: string | null }[];
  /**
   * 已建模 section 中的额外行（未知键/注释/空行/坏行），保留相对位置：
   * after = 该区段已建模行数锚点（0 = 区段首行之前），序列化原样回填。
   */
  extraLines: Record<string, { after: number; line: string }[]>;
}

export interface EditorBeatmapData {
  general: GeneralSettings;
  editor: EditorSettings;
  metadata: BeatmapMetadata;
  difficulty: DifficultySettings;
  timingPoints: TimingPointRow[];
  hitObjects: HitObject[];
  colours: { combo: [number, number, number][]; custom: Record<string, string> };
  events: {
    background?: string;
    /** 视频事件（ppy storyboard 支持多视频；仅保留引用不播放）。 */
    videos: { filename: string; offset: number }[];
    breaks: { start: number; end: number }[];
  };
  /**
   * 谱面音效文件表（2026-10-08，取代旧编辑器「自定义样本槽」）：查找键（小写文件名去
   * 扩展名，如 soft-hitclap2，见 hitsound/beatmapSamples）→ 来源。播放按 ppy LookupNames
   * 用序号查找；导出按键名打包进 .osz。
   */
  sampleFiles: Record<string, BeatmapSampleSource>;
  /** 自定义音效序号组名称（编辑器扩展，不写入 .osu，随工程持久化；键为非负整数序号字符串）。 */
  sampleGroupNames?: Record<string, string>;
  /** 固定显示在 Tab 圆盘的常用音效序号（编辑器扩展，不写入 .osu）。 */
  pinnedSampleIndices?: number[];
  /** 已刻意卸下/清空的标准音效槽位键（编辑器扩展，不写入 .osu；防止重开工程或导入 .hsb 时被自动补挂恢复）。 */
  unmountedSampleKeys?: string[];
  raw?: RawPreservation;
}

export function createEmptyBeatmapData(): EditorBeatmapData {
  return {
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
    colours: { combo: [], custom: {} },
    events: { videos: [], breaks: [] },
    sampleFiles: {},
  };
}

export function compareObjects(a: HitObject, b: HitObject): number {
  return a.time - b.time || (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
