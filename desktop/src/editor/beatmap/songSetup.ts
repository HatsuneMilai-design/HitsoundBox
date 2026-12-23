import {
  clamp,
  clampDifficultyValue,
  clampSliderMultiplier,
  clampSliderTickRate,
} from '../core/difficulty';
import { DEFAULT_COMBO_COLOURS } from './combo';
import type { DifficultyEntry } from './difficultySet';
import type {
  BeatmapMetadata,
  EditorBeatmapData,
  SampleSetName,
} from './types';

export type SongSetupMode = 'create' | 'edit';
export type CreateDifficultyMode = 'empty' | 'copy';
export type SongSetupTabId = 'general' | 'metadata' | 'difficulty' | 'design';

export type SongSetupErrorField =
  | 'version'
  | 'audioLeadIn'
  | 'previewTime'
  | 'sampleVolume'
  | 'stackLeniency'
  | 'countdown'
  | 'hp'
  | 'cs'
  | 'od'
  | 'ar'
  | 'sliderMultiplier'
  | 'sliderTickRate'
  | 'comboColours';

export function songSetupFieldTab(field: SongSetupErrorField): SongSetupTabId {
  switch (field) {
    case 'version':
      return 'metadata';
    case 'audioLeadIn':
    case 'previewTime':
    case 'sampleVolume':
    case 'stackLeniency':
    case 'countdown':
      return 'general';
    case 'hp':
    case 'cs':
    case 'od':
    case 'ar':
    case 'sliderMultiplier':
    case 'sliderTickRate':
      return 'difficulty';
    case 'comboColours':
      return 'design';
  }
}

export interface SongSetupDraft {
  // General
  audioFilename: string;
  audioLeadIn: number;
  previewTime: number;
  sampleSet: SampleSetName;
  sampleVolume: number;
  stackLeniency: number;
  countdown: number;
  letterboxInBreaks: boolean;
  widescreenStoryboard: boolean;
  epilepsyWarning: boolean;
  samplesMatchPlaybackRate: boolean;
  // Metadata
  artist: string;
  artistUnicode: string;
  title: string;
  titleUnicode: string;
  creator: string;
  version: string;
  source: string;
  tags: string;
  // Difficulty
  hp: number;
  cs: number;
  od: number;
  ar: number;
  sliderMultiplier: number;
  sliderTickRate: number;
  // Colours & Design
  comboColours: [number, number, number][];
  sliderTrackOverride: [number, number, number] | null;
  sliderBorder: [number, number, number] | null;
  backgroundFilename: string;
}

const FORBIDDEN_RECORD_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
]);

const MODELED_GENERAL_LINE_RE =
  /^\s*(AudioFilename|AudioLeadIn|PreviewTime|Countdown|SampleSet|SampleVolume|StackLeniency|Mode|LetterboxInBreaks|WidescreenStoryboard|EpilepsyWarning|SamplesMatchPlaybackRate)\s*:/i;

/** 剥除换行与控制字符，防止通过表单写入多行注入额外 .osu 区段或键值。 */
export function sanitizeOsuSingleLine(raw: string, maxLen = 256): string {
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code === 13 || code === 10) {
      out += ' ';
      continue;
    }
    if (code < 32 || code === 127) continue;
    out += raw[i];
  }
  return out.trim();
}

export function clampRgbTuple(rgb: readonly [number, number, number]): [number, number, number] {
  return [
    Math.round(clamp(Number.isFinite(rgb[0]) ? rgb[0] : 0, 0, 255)),
    Math.round(clamp(Number.isFinite(rgb[1]) ? rgb[1] : 0, 0, 255)),
    Math.round(clamp(Number.isFinite(rgb[2]) ? rgb[2] : 0, 0, 255)),
  ];
}

export function parseRgbString(raw: string | undefined): [number, number, number] | null {
  if (!raw) return null;
  const parts = raw.split(',');
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => Number(p.trim()));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return clampRgbTuple([nums[0], nums[1], nums[2]]);
}

export function rgbToHex(rgb: readonly [number, number, number]): string {
  const [r, g, b] = clampRgbTuple(rgb);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function clampCountdown(v: number): number {
  return Math.round(clamp(Number.isFinite(v) ? v : 0, 0, 3));
}

export function clampAudioLeadIn(v: number): number {
  return Math.round(clamp(Number.isFinite(v) ? v : 0, 0, 600_000));
}

export function clampPreviewTime(v: number): number {
  if (!Number.isFinite(v)) return -1;
  return Math.round(clamp(v, -1, 3_600_000));
}

export function clampSampleVolume(v: number): number {
  return Math.round(clamp(Number.isFinite(v) ? v : 100, 0, 100));
}

export function clampStackLeniency(v: number): number {
  const clamped = clamp(Number.isFinite(v) ? v : 0.7, 0, 1);
  return Math.round(clamped * 100) / 100;
}

export function draftFromBeatmap(data: EditorBeatmapData, mode: SongSetupMode): SongSetupDraft {
  const combo =
    data.colours.combo.length > 0
      ? data.colours.combo.slice(0, 8).map(clampRgbTuple)
      : DEFAULT_COMBO_COLOURS.map(clampRgbTuple);
  return {
    audioFilename: data.general.audioFilename,
    audioLeadIn: clampAudioLeadIn(data.general.audioLeadIn),
    previewTime: clampPreviewTime(data.general.previewTime),
    sampleSet: data.general.sampleSet,
    sampleVolume: clampSampleVolume(data.general.sampleVolume),
    stackLeniency: clampStackLeniency(data.general.stackLeniency),
    countdown: data.general.countdown !== undefined ? clampCountdown(data.general.countdown) : 0,
    letterboxInBreaks: Boolean(data.general.letterboxInBreaks),
    widescreenStoryboard: data.general.widescreenStoryboard ?? false,
    epilepsyWarning: Boolean(data.general.epilepsyWarning),
    samplesMatchPlaybackRate: Boolean(data.general.samplesMatchPlaybackRate),
    artist: data.metadata.artist,
    artistUnicode: data.metadata.artistUnicode,
    title: data.metadata.title,
    titleUnicode: data.metadata.titleUnicode,
    creator: data.metadata.creator,
    version: mode === 'create' ? '' : data.metadata.version,
    source: data.metadata.source,
    tags: data.metadata.tags,
    hp: clampDifficultyValue(data.difficulty.hp),
    cs: clampDifficultyValue(data.difficulty.cs),
    od: clampDifficultyValue(data.difficulty.od),
    ar: clampDifficultyValue(data.difficulty.ar),
    sliderMultiplier: clampSliderMultiplier(data.difficulty.sliderMultiplier),
    sliderTickRate: clampSliderTickRate(data.difficulty.sliderTickRate),
    comboColours: combo,
    sliderTrackOverride: parseRgbString(data.colours.custom['SliderTrackOverride']),
    sliderBorder: parseRgbString(data.colours.custom['SliderBorder']),
    backgroundFilename: data.events.background ?? '',
  };
}

export function validateSongSetupDraft(
  draft: SongSetupDraft,
  existingVersions: readonly string[],
  mode: SongSetupMode,
  currentVersion?: string,
): { ok: true; version: string } | { ok: false; error: string; field?: SongSetupErrorField } {
  const version = sanitizeOsuSingleLine(draft.version, 120);
  if (!version) {
    return { ok: false, error: '请填写难度名称（Version）', field: 'version' };
  }
  const normalizedTarget = version.toLowerCase();
  const normalizedCurrent = (currentVersion ?? '').trim().toLowerCase();
  let skippedCurrentOnce = false;
  for (const existing of existingVersions) {
    const norm = existing.trim().toLowerCase();
    if (!norm) continue;
    if (mode === 'edit' && !skippedCurrentOnce && norm === normalizedCurrent) {
      skippedCurrentOnce = true;
      continue;
    }
    if (norm === normalizedTarget) {
      return { ok: false, error: `同谱面集中已存在难度名「${version}」`, field: 'version' };
    }
  }
  const numericChecks: readonly { key: SongSetupErrorField; value: number; label: string }[] = [
    { key: 'audioLeadIn', value: draft.audioLeadIn, label: '开场前奏延迟（AudioLeadIn）' },
    { key: 'previewTime', value: draft.previewTime, label: '选曲预览时间点（PreviewTime）' },
    { key: 'sampleVolume', value: draft.sampleVolume, label: '默认音效音量（SampleVolume）' },
    { key: 'stackLeniency', value: draft.stackLeniency, label: '物件堆叠宽容度（StackLeniency）' },
    { key: 'countdown', value: draft.countdown, label: '开场倒计时（Countdown）' },
    { key: 'hp', value: draft.hp, label: 'HP 掉血速率' },
    { key: 'cs', value: draft.cs, label: 'CS 圆圈大小' },
    { key: 'od', value: draft.od, label: 'OD 判定严苛度' },
    { key: 'ar', value: draft.ar, label: 'AR 缩圈速度' },
    { key: 'sliderMultiplier', value: draft.sliderMultiplier, label: '滑条基础倍率（SliderMultiplier）' },
    { key: 'sliderTickRate', value: draft.sliderTickRate, label: '滑条豆密度（SliderTickRate）' },
  ];
  for (const item of numericChecks) {
    if (!Number.isFinite(item.value)) {
      return { ok: false, error: `请填写有效的${item.label}`, field: item.key };
    }
  }
  if (draft.comboColours.length > 8) {
    return { ok: false, error: 'Combo 颜色最多支持 8 组', field: 'comboColours' };
  }
  return { ok: true, version };
}

export function buildColoursFromDraft(
  existingCustom: Readonly<Record<string, string>>,
  draft: Pick<SongSetupDraft, 'comboColours' | 'sliderTrackOverride' | 'sliderBorder'>,
): EditorBeatmapData['colours'] {
  const custom = Object.create(null) as Record<string, string>;
  for (const [key, value] of Object.entries(existingCustom)) {
    if (FORBIDDEN_RECORD_KEYS.has(key.toLowerCase())) continue;
    if (key === 'SliderTrackOverride' || key === 'SliderBorder') continue;
    custom[key] = value;
  }
  if (draft.sliderTrackOverride) {
    custom['SliderTrackOverride'] = clampRgbTuple(draft.sliderTrackOverride).join(',');
  }
  if (draft.sliderBorder) {
    custom['SliderBorder'] = clampRgbTuple(draft.sliderBorder).join(',');
  }
  return {
    combo: draft.comboColours.slice(0, 8).map(clampRgbTuple),
    custom,
  };
}

export function buildGeneralFromDraft(
  sourceGeneral: EditorBeatmapData['general'],
  draft: SongSetupDraft,
): EditorBeatmapData['general'] {
  return {
    ...sourceGeneral,
    audioFilename: sourceGeneral.audioFilename,
    audioLeadIn: clampAudioLeadIn(draft.audioLeadIn),
    previewTime: clampPreviewTime(draft.previewTime),
    sampleSet: draft.sampleSet,
    sampleSetNone: draft.sampleSet === 'normal' ? sourceGeneral.sampleSetNone : undefined,
    sampleVolume: clampSampleVolume(draft.sampleVolume),
    stackLeniency: clampStackLeniency(draft.stackLeniency),
    countdown: clampCountdown(draft.countdown),
    letterboxInBreaks: Boolean(draft.letterboxInBreaks),
    widescreenStoryboard: Boolean(draft.widescreenStoryboard),
    epilepsyWarning: Boolean(draft.epilepsyWarning),
    samplesMatchPlaybackRate: Boolean(draft.samplesMatchPlaybackRate),
  };
}

export function buildMetadataFromDraft(
  sourceMetadata: BeatmapMetadata,
  draft: SongSetupDraft,
  mode: SongSetupMode,
): BeatmapMetadata {
  return {
    title: sanitizeOsuSingleLine(draft.title, 200),
    titleUnicode: sanitizeOsuSingleLine(draft.titleUnicode, 200),
    artist: sanitizeOsuSingleLine(draft.artist, 200),
    artistUnicode: sanitizeOsuSingleLine(draft.artistUnicode, 200),
    creator: sanitizeOsuSingleLine(draft.creator, 120),
    version: sanitizeOsuSingleLine(draft.version, 120),
    source: sanitizeOsuSingleLine(draft.source, 200),
    tags: sanitizeOsuSingleLine(draft.tags, 1000),
    beatmapId: mode === 'create' ? 0 : sourceMetadata.beatmapId,
    beatmapSetId: sourceMetadata.beatmapSetId,
  };
}

/** 构造新建/更新后的完整 EditorBeatmapData，保证原型隔离并清理重复 [General] extraLines。 */
export function buildBeatmapFromSongSetup(
  source: EditorBeatmapData,
  draft: SongSetupDraft,
  opts: { mode: SongSetupMode; createMode?: CreateDifficultyMode },
): EditorBeatmapData {
  const copyObjects = opts.mode === 'edit' || opts.createMode === 'copy';
  const raw = source.raw ? structuredClone(source.raw) : undefined;
  if (raw?.extraLines?.['General']) {
    const filtered = raw.extraLines['General'].filter((item) => !MODELED_GENERAL_LINE_RE.test(item.line));
    if (filtered.length > 0) raw.extraLines['General'] = filtered;
    else delete raw.extraLines['General'];
  }
  const safeSampleFiles = Object.create(null) as EditorBeatmapData['sampleFiles'];
  for (const [k, v] of Object.entries(source.sampleFiles)) {
    if (!FORBIDDEN_RECORD_KEYS.has(k.toLowerCase())) safeSampleFiles[k] = structuredClone(v);
  }
  const bg = sanitizeOsuSingleLine(draft.backgroundFilename, 260);
  return {
    general: buildGeneralFromDraft(source.general, draft),
    editor: structuredClone(source.editor),
    metadata: buildMetadataFromDraft(source.metadata, draft, opts.mode),
    difficulty: {
      hp: Math.round(clampDifficultyValue(draft.hp) * 10) / 10,
      cs: Math.round(clampDifficultyValue(draft.cs) * 10) / 10,
      od: Math.round(clampDifficultyValue(draft.od) * 10) / 10,
      ar: Math.round(clampDifficultyValue(draft.ar) * 10) / 10,
      sliderMultiplier: Math.round(clampSliderMultiplier(draft.sliderMultiplier) * 100) / 100,
      sliderTickRate: Math.round(clampSliderTickRate(draft.sliderTickRate) * 10) / 10,
    },
    timingPoints: structuredClone(source.timingPoints),
    hitObjects: copyObjects ? structuredClone(source.hitObjects) : [],
    colours: buildColoursFromDraft(source.colours.custom, draft),
    events: {
      ...(bg ? { background: bg } : {}),
      videos: structuredClone(source.events.videos),
      breaks: copyObjects ? structuredClone(source.events.breaks) : [],
    },
    sampleFiles: safeSampleFiles,
    ...(source.sampleGroupNames ? { sampleGroupNames: { ...source.sampleGroupNames } } : {}),
    ...(source.pinnedSampleIndices ? { pinnedSampleIndices: [...source.pinnedSampleIndices] } : {}),
    ...(source.unmountedSampleKeys?.length ? { unmountedSampleKeys: [...source.unmountedSampleKeys] } : {}),
    ...(raw ? { raw } : {}),
  };
}

export type SharedBeatmapMetadata = Pick<
  BeatmapMetadata,
  'title' | 'titleUnicode' | 'artist' | 'artistUnicode' | 'source' | 'tags'
>;

export function applySharedMetadataPatch(
  target: EditorBeatmapData,
  shared: SharedBeatmapMetadata,
): EditorBeatmapData {
  return {
    ...target,
    metadata: {
      ...target.metadata,
      title: shared.title,
      titleUnicode: shared.titleUnicode,
      artist: shared.artist,
      artistUnicode: shared.artistUnicode,
      source: shared.source,
      tags: shared.tags,
    },
  };
}

export function nextDifficultyId(entries: readonly DifficultyEntry[]): string {
  let maxNum = 0;
  for (const entry of entries) {
    const m = /^d(\d+)$/.exec(entry.id);
    if (m) {
      const n = Number(m[1]);
      if (Number.isSafeInteger(n) && n > maxNum) maxNum = n;
    }
  }
  let candidateNum = Math.max(maxNum + 1, entries.length + 1);
  const existing = new Set(entries.map((e) => e.id));
  while (existing.has(`d${candidateNum}`)) candidateNum++;
  return `d${candidateNum}`;
}
