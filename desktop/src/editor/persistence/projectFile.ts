// Phase 8：工程文件格式（EDITOR_MIGRATION_PLAN §F.4 侧车 + G.2 模型持久化）。
// JSON：{version, name, beatmap, formatVersion, sampleMap, audioRef?, createdAt, updatedAt}。
// sampleMap = entryKey → 净化文件名（.osu 本身不含 entryKey，保持标准格式）。
// 2026-10-08 谱面集难度切换：difficultySet = 谱面集难度清单（beatmap 字段 = 当前难度；其余难度数据在
// IndexedDB difficulties store）；null = 单难度（裸 .osu / 旧工程）。

import type { DifficultySet } from '../beatmap/difficultySet';
import type { BeatmapMetadata, EditorBeatmapData, RawPreservation } from '../beatmap/types';
import { sanitizePinnedSampleIndices, sanitizeSampleGroupNames } from '../hitsound/sampleIndexWheel';
import { parseSampleFileKey } from '../hitsound/beatmapSamples';

export const PROJECT_FILE_VERSION = 1;

export interface EditorProjectFile {
  version: number;
  name: string;
  beatmap: EditorBeatmapData;
  formatVersion: number;
  /** entryKey → 净化文件名（导出 .osu 的 hitSample filename 映射）。 */
  sampleMap: Record<string, string>;
  /** 音频引用（Phase 9 .osz 导入填充：音频 blob 存 IndexedDB，这里只留元信息）。 */
  audioRef: { filename: string } | null;
  /** Phase 9：内嵌样本文件名清单（blob 存 IndexedDB embeddedSamples store）。 */
  embeddedSamples: string[];
  /** 谱面附带文件（皮肤图 / storyboard）的包内路径（blob 存 extraFiles store；2026-10-09，旧记录没有）。 */
  extraFiles?: string[];
  /** 谱面集难度清单（null = 单难度）。 */
  difficultySet: DifficultySet | null;
  createdAt: number;
  updatedAt: number;
}

/** 文件显示名：{artist} - {title} [{version}]（2026-10-08 用户定：界面不说「工程」）。 */
export function projectNameOf(metadata: BeatmapMetadata): string {
  const base = `${metadata.artist} - ${metadata.title} [${metadata.version}]`;
  return metadata.artist === '' && metadata.title === '' && metadata.version === '' ? '未命名文件' : base;
}

export interface CreateProjectFileInit {
  beatmap: EditorBeatmapData;
  formatVersion: number;
  sampleMap: Record<string, string>;
  audioRef?: { filename: string } | null;
  embeddedSamples?: string[];
  difficultySet?: DifficultySet | null;
  now?: number;
}

export function createProjectFile(init: CreateProjectFileInit): EditorProjectFile {
  const now = init.now ?? Date.now();
  return {
    version: PROJECT_FILE_VERSION,
    name: projectNameOf(init.beatmap.metadata),
    beatmap: init.beatmap,
    formatVersion: init.formatVersion,
    sampleMap: { ...init.sampleMap },
    audioRef: init.audioRef ?? null,
    embeddedSamples: [...(init.embeddedSamples ?? [])],
    difficultySet: init.difficultySet ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

export function serializeProjectFile(project: EditorProjectFile): string {
  // JSON encodes NaN as null. Reserve that representation for inherited lines only.
  for (const row of project.beatmap.timingPoints) {
    if (row.uninherited === false && Number.isNaN(row.beatLength)) continue;
    if (!Number.isFinite(row.beatLength)) throw new Error('工程时间点 beatLength 无效');
  }
  return JSON.stringify(project);
}

function defaultRaw(): RawPreservation {
  return { bom: false, eol: '\n', preamble: [], rawSections: [], extraLines: {} };
}

function assertShape(p: unknown): asserts p is EditorProjectFile {
  const o = p as EditorProjectFile;
  if (typeof o !== 'object' || o === null) throw new Error('工程文件不是对象');
  if (o.version !== PROJECT_FILE_VERSION) throw new Error(`工程文件版本不支持: ${String(o.version)}`);
  if (typeof o.name !== 'string') throw new Error('工程文件缺 name');
  if (typeof o.formatVersion !== 'number') throw new Error('工程文件缺 formatVersion');
  if (typeof o.sampleMap !== 'object' || o.sampleMap === null) throw new Error('工程文件缺 sampleMap');
  if (typeof o.createdAt !== 'number' || typeof o.updatedAt !== 'number') throw new Error('工程文件缺时间戳');
  const bm = o.beatmap;
  if (typeof bm !== 'object' || bm === null) throw new Error('工程文件缺 beatmap');
  for (const key of ['general', 'editor', 'metadata', 'difficulty', 'colours', 'events'] as const) {
    if (typeof bm[key] !== 'object' || bm[key] === null) throw new Error(`beatmap 缺 ${key}`);
  }
  for (const key of ['timingPoints', 'hitObjects'] as const) {
    if (!Array.isArray(bm[key])) throw new Error(`beatmap 缺 ${key}`);
  }
}

/**
 * 反序列化 + 形状校验（版本不符/缺字段抛错）；容忍缺 raw/embeddedSamples/sampleFiles/difficultySet
 * （旧工程补默认；旧编辑器音效槽 customSamples 已于 2026-10-08 废弃，读入即丢弃）。
 */
export function parseProjectFile(text: string): EditorProjectFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('工程文件不是合法 JSON');
  }
  assertShape(parsed);
  for (const row of parsed.beatmap.timingPoints) {
    if (row?.uninherited === false && row.beatLength === null) row.beatLength = NaN;
    else if (!Number.isFinite(row?.beatLength)) throw new Error('工程时间点 beatLength 无效');
  }
  const p = parsed as EditorProjectFile;
  if (p.beatmap.raw === undefined || p.beatmap.raw === null) p.beatmap.raw = defaultRaw();
  if (p.audioRef === undefined) p.audioRef = null;
  if (p.embeddedSamples !== undefined && (!Array.isArray(p.embeddedSamples) || !p.embeddedSamples.every((name) => typeof name === 'string'))) throw new Error('工程文件 embeddedSamples 格式无效');
  if (!Array.isArray(p.embeddedSamples)) p.embeddedSamples = [];
  if (p.extraFiles !== undefined && (!Array.isArray(p.extraFiles) || !p.extraFiles.every((name) => typeof name === 'string'))) throw new Error('工程文件 extraFiles 格式无效');
  if (p.difficultySet === undefined) p.difficultySet = null;
  const bm = p.beatmap as EditorProjectFile['beatmap'] & { customSamples?: unknown };
  if (typeof bm.sampleFiles !== 'object' || bm.sampleFiles === null || Array.isArray(bm.sampleFiles)) bm.sampleFiles = {};
  const cleanNames = sanitizeSampleGroupNames(bm.sampleGroupNames);
  if (cleanNames) bm.sampleGroupNames = cleanNames;
  else delete bm.sampleGroupNames;
  const cleanPinned = sanitizePinnedSampleIndices(bm.pinnedSampleIndices);
  if (cleanPinned) bm.pinnedSampleIndices = cleanPinned;
  else delete bm.pinnedSampleIndices;
  const cleanUnmounted = Array.isArray(bm.unmountedSampleKeys)
    ? [...new Set(bm.unmountedSampleKeys.filter((k): k is string => typeof k === 'string' && parseSampleFileKey(k) !== null))]
    : [];
  if (cleanUnmounted.length > 0) bm.unmountedSampleKeys = cleanUnmounted;
  else delete bm.unmountedSampleKeys;
  delete bm.customSamples;
  return {
    version: p.version, name: p.name, beatmap: bm, formatVersion: p.formatVersion,
    sampleMap: p.sampleMap, audioRef: p.audioRef, embeddedSamples: p.embeddedSamples,
    ...(p.extraFiles === undefined ? {} : { extraFiles: p.extraFiles }),
    difficultySet: p.difficultySet, createdAt: p.createdAt, updatedAt: p.updatedAt,
  };
}
