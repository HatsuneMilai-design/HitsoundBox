// Phase 9：.osz 导入（EDITOR_MIGRATION_PLAN §H.2）。
// fflate 解包（视频文件跳过解压省内存，名称保留进 skippedEntries）→ 枚举 .osu 难度
// （Mode≠0 标记不可选）→ 全量 parseOsu → 文件分类（音频轨/背景/样本/视频/storyboard/
// 皮肤）→ 样本全部内嵌并登记进谱面音效文件表（2026-10-08 自定义音效重做：查找键 =
// 根目录按小写文件名去扩展名，同键取 wav > ogg > mp3；子目录保留完整相对路径）→ 结构化导入
// 报告（不静默）。
// 2026-10-08 谱面集难度切换：选中的难度 = 当前难度，包内其余难度一并返回（osu!standard 解析为谱面、
// 音频 / 背景名同步到包内实际文件、谱面音效文件表与当前相同；其他模式保留原文，导出时原样写回）；
// 用另一个音频文件的难度不纳入（一个工程只有一条音轨），在报告里说明。
//
// 音频回退查找（mosu osz.ts 规则的强化版）：精确全路径 → basename 命中 → 包内唯一
// 音频文件 → 多音频时优先 mp3/ogg（hitsound wav 不被误选为歌曲），确定性排序。

import { Inflate, strFromU8 } from 'fflate';
import type { DifficultyEntry, DifficultySet, StoredDifficulty } from '../beatmap/difficultySet';
import { calculateOsuStandardStars, lookupDifficultyStars } from '../beatmap/starRating';
import type { EditorBeatmapData } from '../beatmap/types';
import { parseSampleFileKey } from '../hitsound/beatmapSamples';
import { baseName, embeddedSampleSlotKey, sampleArchivePath, samplePathKey } from './fileNames';
import { OsuModeError, parseOsu, type OsuParseWarning } from './osuParser';

const AUDIO_RE = /\.(mp3|ogg|wav)$/i;
const AUDIO_TRACK_RE = /\.(mp3|ogg)$/i;
const VIDEO_RE = /\.(mp4|m4v|webm|avi|mov|wmv|flv|mkv)$/i;

export interface OszDifficultyInfo {
  /** zip 内条目名（可含目录）。 */
  entryName: string;
  artist: string;
  title: string;
  creator: string;
  version: string;
  mode: number;
  /** mode === 0（osu!standard）才可选。 */
  selectable: boolean;
  beatmapId?: number;
}

export interface OszArchive {
  /** 已解压条目（视频被 filter 跳过，不在其中）。 */
  entries: Record<string, Uint8Array>;
  difficulties: OszDifficultyInfo[];
  /** 跳过解压的条目名（视频等大文件）。 */
  skippedEntries: string[];
}

/**
 * 导入时「先打开哪个难度」可选的难度（2026-10-10 用户定：不支持的模式不显示，只列 osu!standard）。
 * 其他模式的难度照样随谱面集入库、导出时原样写回，只是不出现在这个列表里。
 */
export function openableDifficulties(archive: Pick<OszArchive, 'difficulties'>): OszDifficultyInfo[] {
  return archive.difficulties.filter((d) => d.selectable);
}

/** 轻量探测 .osu 文本的 mode/metadata/audioFilename/背景/物件数（难度列表用，不做全量解析）。 */
export function probeOsuDifficulty(text: string): {
  mode: number;
  artist: string;
  title: string;
  creator: string;
  version: string;
  beatmapId?: number;
  audioFilename: string;
  /** [Events] 背景（事件类型 0）文件名；无 → ''。 */
  background: string;
  /** [HitObjects] 物件行数。 */
  objectCount: number;
} {
  const out: ReturnType<typeof probeOsuDifficulty> = { mode: 0, artist: '', title: '', creator: '', version: '', audioFilename: '', background: '', objectCount: 0 };
  let section = '';
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      section = header[1];
      continue;
    }
    if (section === 'HitObjects') {
      if (line !== '' && !line.startsWith('//')) out.objectCount++;
      continue;
    }
    if (section === 'Events') {
      const bg = /^0\s*,[^,]*,\s*"?([^",]+)"?/.exec(line);
      if (bg && out.background === '') out.background = bg[1].trim();
      continue;
    }
    if (section !== 'General' && section !== 'Metadata') continue;
    const kv = /^([A-Za-z]+)\s*:(.*)$/.exec(line);
    if (!kv) continue;
    const value = kv[2].trim();
    switch (kv[1]) {
      case 'Mode': {
        const v = Number.parseInt(value, 10);
        if (Number.isFinite(v)) out.mode = v;
        break;
      }
      case 'AudioFilename':
        out.audioFilename = value;
        break;
      case 'BeatmapID':
        if (section === 'Metadata' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) out.beatmapId = Number(value);
        break;
      case 'Artist':
        out.artist = value;
        break;
      case 'Title':
        out.title = value;
        break;
      case 'Creator':
        out.creator = value;
        break;
      case 'Version':
        out.version = value;
        break;
    }
  }
  return out;
}

export interface OszDecodeBudget {
  maxInputBytes: number;
  maxOutputBytes: number;
  maxFileBytes: number;
  maxEntries: number;
}

export const OSZ_DECODE_BUDGET: Readonly<OszDecodeBudget> = {
  maxInputBytes: 128 * 1024 * 1024,
  maxOutputBytes: 512 * 1024 * 1024,
  maxFileBytes: 128 * 1024 * 1024,
  maxEntries: 5000,
};

/** 先校验 ZIP 目录，再分块解码；不按声明大小分配，真实输出每块记账。视频不解码。 */
export function unzipOsz(data: Uint8Array, budget: OszDecodeBudget = OSZ_DECODE_BUDGET): OszArchive {
  if (data.length > budget.maxInputBytes) throw new Error('.osz 输入超过容量限制');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const badZip = () => new Error('.osz ZIP 目录损坏或格式不受支持');
  let end = data.length - 22;
  const minimum = Math.max(0, data.length - 65557);
  while (end >= minimum && (view.getUint32(end, true) !== 0x06054b50 || end + 22 + view.getUint16(end + 20, true) !== data.length)) end--;
  if (end < minimum) throw badZip();
  const count = view.getUint16(end + 10, true);
  if (count > budget.maxEntries) throw new Error('.osz 条目数量超过限制');
  if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true) || view.getUint16(end + 8, true) !== count || count === 65535) throw badZip();
  const directorySize = view.getUint32(end + 12, true);
  let cursor = view.getUint32(end + 16, true);
  if (cursor + directorySize !== end) throw badZip();
  const directoryEnd = end;
  const entries: Record<string, Uint8Array> = Object.create(null);
  const skippedEntries: string[] = [];
  const names = new Set<string>();
  let outputBytes = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > directoryEnd || view.getUint32(cursor, true) !== 0x02014b50) throw badZip();
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const packedSize = view.getUint32(cursor + 20, true);
    const originalSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const next = cursor + 46 + nameLength + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    if (next > directoryEnd || flags & 1 || (method !== 0 && method !== 8) || localOffset + 30 > view.getUint32(end + 16, true)) throw badZip();
    const name = strFromU8(data.subarray(cursor + 46, cursor + 46 + nameLength), !(flags & 2048));
    const safeName = name.replaceAll('\\', '/');
    if (!name || safeName.startsWith('/') || /^[a-z]:/i.test(safeName) || safeName.split('/').includes('..') || name.includes('\0') || names.has(safeName.toLowerCase())) throw new Error('.osz 含不安全或重复的文件路径');
    names.add(safeName.toLowerCase());
    if (view.getUint32(localOffset, true) !== 0x04034b50 || view.getUint16(localOffset + 8, true) !== method) throw badZip();
    const localNameLength = view.getUint16(localOffset + 26, true);
    const payload = localOffset + 30 + localNameLength + view.getUint16(localOffset + 28, true);
    if (payload + packedSize > view.getUint32(end + 16, true) || strFromU8(data.subarray(localOffset + 30, localOffset + 30 + localNameLength), !(flags & 2048)) !== name) throw badZip();
    cursor = next;
    if (VIDEO_RE.test(name)) { skippedEntries.push(name); continue; }
    if (originalSize > budget.maxFileBytes) throw new Error('.osz 文件超过解压限制');
    const chunks: Uint8Array[] = [];
    let size = 0;
    const collect = (chunk: Uint8Array) => {
      size += chunk.length; outputBytes += chunk.length;
      if (size > budget.maxFileBytes) throw new Error('.osz 文件超过解压限制');
      if (outputBytes > budget.maxOutputBytes) throw new Error('.osz 总解压容量超过限制');
      chunks.push(chunk);
    };
    if (method === 0) {
      for (let p = 0; p < packedSize; p += 4096) collect(data.slice(payload + p, payload + Math.min(p + 4096, packedSize)));
    }
    else {
      const inflater = new Inflate(collect);
      // 小块输入将单次 DEFLATE 的临时输出限制到数 MiB，不让伪造长度先分配巨量内存。
      for (let p = 0; p < packedSize; p += 4096) inflater.push(data.subarray(payload + p, payload + Math.min(p + 4096, packedSize)), p + 4096 >= packedSize);
      if (packedSize === 0) inflater.push(new Uint8Array(), true);
    }
    if (size !== originalSize) throw new Error('.osz 文件真实大小与声明不一致');
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    entries[name] = bytes;
  }
  if (cursor !== directoryEnd) throw badZip();
  const difficulties = Object.keys(entries)
    .filter((n) => n.toLowerCase().endsWith('.osu'))
    .map((entryName) => {
      const probe = probeOsuDifficulty(strFromU8(entries[entryName]));
      return {
        entryName,
        artist: probe.artist,
        title: probe.title,
        creator: probe.creator,
        version: probe.version,
        mode: probe.mode,
        selectable: probe.mode === 0,
        ...(probe.beatmapId !== undefined ? { beatmapId: probe.beatmapId } : {}),
      };
    });
  return { entries, difficulties, skippedEntries };
}

export interface ClassifiedOszFiles {
  audio: { entryName: string; bytes: Uint8Array; fromFallback: boolean } | null;
  background: { entryName: string; bytes: Uint8Array } | null;
  /** 样本文件（音频扩展名但不是音频轨）。 */
  samples: { entryName: string; bytes: Uint8Array }[];
  videos: string[];
  storyboards: string[];
  skins: string[];
  others: string[];
}

/** 音频文件查找：精确 → basename → 唯一音频 → 多音频优先 mp3/ogg（确定性）。 */
function findAudioEntry(
  entries: Record<string, Uint8Array>,
  audioFilename: string,
): { entryName: string; fromFallback: boolean } | null {
  const names = Object.keys(entries);
  const wanted = audioFilename.trim().toLowerCase();
  if (wanted) {
    const exact = names.find((n) => n.toLowerCase() === wanted);
    if (exact) return { entryName: exact, fromFallback: false };
    const wantedBase = baseName(wanted);
    const byBase = names.filter((n) => baseName(n).toLowerCase() === wantedBase).sort();
    if (byBase.length > 0) return { entryName: byBase[0], fromFallback: false };
  }
  const audioNames = names.filter((n) => AUDIO_RE.test(n)).sort();
  if (audioNames.length === 0) return null;
  if (audioNames.length === 1) return { entryName: audioNames[0], fromFallback: true };
  const preferred = audioNames.filter((n) => AUDIO_TRACK_RE.test(n));
  return { entryName: (preferred.length > 0 ? preferred : audioNames)[0], fromFallback: true };
}

/** 背景文件查找：精确全路径（不分大小写）→ basename 命中（确定性）；不做任意图片回退。 */
function findBackgroundEntry(entries: Record<string, Uint8Array>, backgroundFilename: string | undefined): string | null {
  const wanted = backgroundFilename?.trim().toLowerCase();
  if (!wanted) return null;
  const names = Object.keys(entries);
  const exact = names.find((n) => n.toLowerCase() === wanted);
  if (exact) return exact;
  return names.filter((n) => baseName(n).toLowerCase() === baseName(wanted)).sort()[0] ?? null;
}

/** 文件分类：音频轨 / 背景 / 样本 / 视频 / storyboard / 皮肤 / 其他。 */
export function classifyOszFiles(
  archive: OszArchive,
  options: { audioFilename: string; backgroundFilename?: string },
): ClassifiedOszFiles {
  const { entries } = archive;
  const audio = findAudioEntry(entries, options.audioFilename);
  const audioFound = audio ? { ...audio, bytes: entries[audio.entryName] } : null;

  const bgEntry = findBackgroundEntry(entries, options.backgroundFilename);
  const background: ClassifiedOszFiles['background'] = bgEntry ? { entryName: bgEntry, bytes: entries[bgEntry] } : null;

  const consumed = new Set<string>();
  if (audioFound) consumed.add(audioFound.entryName);
  if (background) consumed.add(background.entryName);

  const samples = Object.keys(entries)
    .filter((n) => AUDIO_RE.test(n) && !consumed.has(n))
    .sort()
    .map((entryName) => ({ entryName, bytes: entries[entryName] }));

  const videos = [...new Set([...Object.keys(entries).filter((n) => VIDEO_RE.test(n)), ...archive.skippedEntries])].sort();
  const storyboards = Object.keys(entries)
    .filter((n) => n.toLowerCase().endsWith('.osb'))
    .sort();
  const skins = Object.keys(entries)
    .filter((n) => {
      const b = baseName(n).toLowerCase();
      return b === 'skin.ini' || b.endsWith('.osk');
    })
    .sort();
  const others = Object.keys(entries)
    .filter(
      (n) =>
        !consumed.has(n) &&
        !AUDIO_RE.test(n) &&
        !VIDEO_RE.test(n) &&
        !n.toLowerCase().endsWith('.osu') &&
        !n.toLowerCase().endsWith('.osb') &&
        !skins.includes(n),
    )
    .sort();

  return { audio: audioFound, background, samples, videos, storyboards, skins, others };
}

// ---------------------------------------------------------------------------
// 附带文件（2026-10-09 整蛊图排查：谱面皮肤图——透明缩圈 / 光标 / 判定字等——原先被静默丢掉，重新导出后玩起来变样）
// ---------------------------------------------------------------------------

/** 原样保留的类型：图片（谱面皮肤 / storyboard 素材）与 storyboard 脚本。其余类型忽略并写进报告。 */
const PASSTHROUGH_RE = /\.(png|jpe?g|osb)$/i;

export interface PassthroughLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}

/** 个数 / 单个 / 总量上限（防异常大包撑爆本机缓存与云端配额）。 */
export const PASSTHROUGH_LIMITS: PassthroughLimits = { maxFiles: 500, maxFileBytes: 20 * 1024 * 1024, maxTotalBytes: 100 * 1024 * 1024 };

/** 从候选条目里挑出原样保留的附带文件（按名排序，确定性）；超限 / 类型不支持的放进 ignored 并说明原因。 */
export function pickPassthroughFiles(
  entries: Record<string, Uint8Array>,
  names: readonly string[],
  limits: PassthroughLimits = PASSTHROUGH_LIMITS,
): { kept: { filename: string; bytes: Uint8Array }[]; ignored: { filename: string; reason: string }[] } {
  const kept: { filename: string; bytes: Uint8Array }[] = [];
  const ignored: { filename: string; reason: string }[] = [];
  let total = 0;
  for (const filename of [...names].sort()) {
    const data = entries[filename];
    if (!data) continue;
    if (!PASSTHROUGH_RE.test(filename)) {
      ignored.push({ filename, reason: '不是谱面会用到的文件类型，已忽略（不随导出）' });
    } else if (kept.length >= limits.maxFiles) {
      ignored.push({ filename, reason: `附带文件超过 ${limits.maxFiles} 个，多出来的已忽略` });
    } else if (data.length > limits.maxFileBytes) {
      ignored.push({ filename, reason: `单个文件超过 ${Math.round(limits.maxFileBytes / 1048576)} MB，已忽略` });
    } else if (total + data.length > limits.maxTotalBytes) {
      ignored.push({ filename, reason: `附带文件总大小超过 ${Math.round(limits.maxTotalBytes / 1048576)} MB，多出来的已忽略` });
    } else {
      kept.push({ filename, bytes: data });
      total += data.length;
    }
  }
  return { kept, ignored };
}

// ---------------------------------------------------------------------------
// 导入编排
// ---------------------------------------------------------------------------

export interface OszImportReport {
  /** 实际导入的难度。 */
  difficulty: OszDifficultyInfo;
  /** 包内全部难度。 */
  difficulties: OszDifficultyInfo[];
  /** 没有纳入谱面集的难度与原因（用另一个音频文件 / 解析失败）。 */
  excludedDifficulties: { version: string; reason: string }[];
  audio: { filename: string; size: number; fromFallback: boolean } | null;
  background: { filename: string; size: number } | null;
  /** 内嵌样本（包内全部音效文件，均登记进谱面音效文件表）。 */
  samplesEmbedded: { filename: string; size: number }[];
  /** 其中合法 `{bank}-{name}{序号}` 命名、按序号被 ppy 查找的谱面音效个数。 */
  beatmapSampleCount: number;
  /** 原样保留的附带文件（皮肤图 / storyboard；随导出打包）。 */
  extraFiles: { filename: string; size: number }[];
  /** 不支持项清单（storyboard/视频/皮肤等；不静默）。 */
  unsupported: string[];
  warnings: OsuParseWarning[];
}

export interface OszImportResult {
  data: EditorBeatmapData;
  formatVersion: number;
  /** 音频轨（filename = zip 条目名；未找到 → null）。 */
  audio: { filename: string; bytes: Uint8Array } | null;
  background: { filename: string; bytes: Uint8Array } | null;
  /** 内嵌样本字节（调用方持久化到 IndexedDB）。 */
  embeddedSampleFiles: { filename: string; bytes: Uint8Array }[];
  /** 谱面集难度清单（当前 = 选中的难度）。 */
  difficultySet: DifficultySet;
  /** 谱面集其余难度（调用方存进 IndexedDB difficulties store）。 */
  siblings: OszSiblingDifficulty[];
  /** 其余难度用到、与当前难度不同的背景图（同名只一份）。 */
  extraBackgrounds: { filename: string; bytes: Uint8Array }[];
  /** 原样保留的附带文件（调用方持久化到 IndexedDB extraFiles store；filename = 包内路径）。 */
  extraFiles: { filename: string; bytes: Uint8Array }[];
  report: OszImportReport;
}

export interface OszSiblingDifficulty {
  id: string;
  stored: StoredDifficulty;
}

export interface ImportOszOptions {
  /** 指定难度条目名（缺省 = 第一个可选难度）。 */
  difficultyEntry?: string;
  difficultyStars?: Record<string, number>;
}

/** 同查找键多文件时的扩展名优先级（越小越优先）。 */
const EXT_RANK: Record<string, number> = { wav: 0, ogg: 1, mp3: 2 };
const extRank = (filename: string) => EXT_RANK[filename.slice(filename.lastIndexOf('.') + 1).toLowerCase()] ?? 9;

/** .osz 导入编排：选难度 → 解析 → 分类 → 样本内嵌并登记谱面音效文件表 → 报告。 */
export async function importOsz(archive: OszArchive, options: ImportOszOptions = {}): Promise<OszImportResult> {
  const { difficulties } = archive;
  if (difficulties.length === 0) throw new Error('压缩包中没有 .osu 谱面文件');

  let chosen: OszDifficultyInfo;
  if (options.difficultyEntry) {
    const found = difficulties.find((d) => d.entryName === options.difficultyEntry);
    if (!found) throw new Error(`压缩包中找不到难度文件：${options.difficultyEntry}`);
    if (!found.selectable) throw new OsuModeError(found.mode);
    chosen = found;
  } else {
    const first = difficulties.find((d) => d.selectable);
    if (!first) throw new OsuModeError(difficulties[0].mode);
    chosen = first;
  }

  const parsed = parseOsu(strFromU8(archive.entries[chosen.entryName]));
  const data = parsed.data;
  const classified = classifyOszFiles(archive, {
    audioFilename: data.general.audioFilename,
    backgroundFilename: data.events.background,
  });

  // 音频/背景找到后同步回模型（回退命中时 .osu 的 AudioFilename 指向真实文件）。
  if (classified.audio) data.general.audioFilename = classified.audio.entryName;
  if (classified.background) data.events.background = classified.background.entryName;

  // 样本全部内嵌（字节由调用方持久化），并按查找键登记进谱面音效文件表。
  const samplesEmbedded: OszImportReport['samplesEmbedded'] = [];
  const embeddedSampleFiles: OszImportResult['embeddedSampleFiles'] = [];
  const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const sampleFiles = Object.create(null) as EditorBeatmapData['sampleFiles'];
  const samplePaths = new Map<string, string>();
  for (const s of classified.samples) {
    const filename = sampleArchivePath(s.entryName);
    const pathKey = filename.toLowerCase();
    if (samplePaths.has(pathKey)) throw new Error(`.osz 含重复的音效文件路径：${filename}`);
    samplePaths.set(pathKey, filename);
    samplesEmbedded.push({ filename, size: s.bytes.length });
    embeddedSampleFiles.push({ filename, bytes: s.bytes });
    const key = embeddedSampleSlotKey(filename);
    if (!key || FORBIDDEN_RECORD_KEYS.has(key)) continue;
    const current = sampleFiles[key];
    if (!current || (current.kind === 'embedded' && extRank(filename) < extRank(current.filename))) {
      sampleFiles[key] = { kind: 'embedded', filename };
    }
  }
  // Editable difficulties are exported at the root. Keep their custom sample references
  // valid there, including archives that place the .osu and its sounds in a subdirectory.
  const resolveSampleReferences = (map: EditorBeatmapData, osuEntry: string) => {
    const owner = samplePathKey(osuEntry);
    const prefix = owner.slice(0, owner.lastIndexOf('/') + 1);
    for (const obj of map.hitObjects) {
      const raw = obj.hitSample.rawFilename;
      if (!raw) continue;
      const path = samplePathKey(raw);
      const actual = samplePaths.get(prefix + path) ?? samplePaths.get(path);
      if (actual) obj.hitSample.rawFilename = actual;
    }
  };
  resolveSampleReferences(data, chosen.entryName);
  data.sampleFiles = sampleFiles;
  const beatmapSampleCount = Object.keys(sampleFiles).filter((k) => parseSampleFileKey(k) !== null).length;

  const unsupported: string[] = [];
  for (const v of classified.videos) unsupported.push(`视频「${v}」：保留引用不播放，不随包导出`);
  // storyboard 文件随附带文件原样保留（见下）；这里只说明不渲染。
  for (const s of classified.skins) unsupported.push(`皮肤文件「${s}」：已忽略`);
  const sbLines = (data.raw?.extraLines?.['Events'] ?? []).filter((e) =>
    /^\s*(Sprite|Animation|Sample)\b/.test(e.line),
  ).length;
  if (sbLines > 0) unsupported.push(`谱面内 storyboard 事件行 ${sbLines} 行：保留原始数据，不支持渲染`);

  // 谱面集：包内顺序编号 d1…；当前 = 选中的难度。
  const audioEntry = classified.audio?.entryName ?? null;
  const mainBackground = classified.background?.entryName ?? null;
  const entries: DifficultyEntry[] = [];
  const siblings: OszSiblingDifficulty[] = [];
  const extraBackgrounds: OszImportResult['extraBackgrounds'] = [];
  const excludedDifficulties: OszImportReport['excludedDifficulties'] = [];
  let currentId = '';
  for (const d of difficulties) {
    const id = `d${entries.length + 1}`;
    if (d === chosen) {
      currentId = id;
      const chosenStars =
        lookupDifficultyStars(options.difficultyStars, d.entryName) ??
        calculateOsuStandardStars(strFromU8(archive.entries[d.entryName]));
      entries.push({
        id,
        version: data.metadata.version,
        mode: 0,
        objectCount: data.hitObjects.length,
        ...(chosenStars !== null ? { stars: chosenStars } : {}),
        filename: d.entryName,
      });
      continue;
    }
    const text = strFromU8(archive.entries[d.entryName]);
    const probe = probeOsuDifficulty(text);
    const ownAudio = findAudioEntry(archive.entries, probe.audioFilename)?.entryName ?? null;
    if (ownAudio !== audioEntry) {
      excludedDifficulties.push({
        version: d.version,
        reason: `使用另一个音频文件「${probe.audioFilename || '（未指定）'}」，一个工程只有一条音轨（要编辑它：重新导入 .osz 并先打开这个难度）`,
      });
      continue;
    }
    const ownBackground = findBackgroundEntry(archive.entries, probe.background);
    if (ownBackground && ownBackground !== mainBackground && !extraBackgrounds.some((b) => b.filename === ownBackground)) {
      extraBackgrounds.push({ filename: ownBackground, bytes: archive.entries[ownBackground] });
    }
    if (!d.selectable) {
      const siblingStars = lookupDifficultyStars(options.difficultyStars, d.entryName);
      entries.push({
        id,
        version: d.version,
        mode: d.mode,
        objectCount: probe.objectCount,
        ...(siblingStars !== null ? { stars: siblingStars } : {}),
        filename: d.entryName,
      });
      siblings.push({ id, stored: { kind: 'raw', text } });
      continue;
    }
    let sibling: ReturnType<typeof parseOsu>;
    try {
      sibling = parseOsu(text);
    } catch (e) {
      excludedDifficulties.push({ version: d.version, reason: `解析失败：${e instanceof Error ? e.message : String(e)}` });
      continue;
    }
    const sd = sibling.data;
    if (audioEntry) sd.general.audioFilename = audioEntry;
    if (ownBackground) sd.events.background = ownBackground;
    resolveSampleReferences(sd, d.entryName);
    sd.sampleFiles = structuredClone(sampleFiles);
    const siblingStars =
      lookupDifficultyStars(options.difficultyStars, d.entryName) ?? calculateOsuStandardStars(text);
    entries.push({
      id,
      version: sd.metadata.version,
      mode: 0,
      objectCount: sd.hitObjects.length,
      ...(siblingStars !== null ? { stars: siblingStars } : {}),
      filename: d.entryName,
    });
    siblings.push({ id, stored: { kind: 'beatmap', beatmap: sd, formatVersion: sibling.formatVersion, sampleMap: {} } });
  }

  // 附带文件：其余类型的文件（含 storyboard），排除已用作背景的图（含其余难度的背景）。
  const usedImages = new Set([mainBackground, ...extraBackgrounds.map((b) => b.filename)].filter((n): n is string => !!n).map((n) => n.toLowerCase()));
  const passthrough = pickPassthroughFiles(
    archive.entries,
    [...classified.storyboards, ...classified.others].filter((n) => !usedImages.has(n.toLowerCase())),
  );
  for (const f of passthrough.kept) {
    if (f.filename.toLowerCase().endsWith('.osb')) unsupported.push(`storyboard 文件「${f.filename}」：原样保留并随导出打包，不支持渲染`);
  }
  for (const f of passthrough.ignored) unsupported.push(`「${f.filename}」：${f.reason}`);

  const report: OszImportReport = {
    difficulty: chosen,
    difficulties,
    excludedDifficulties,
    audio: classified.audio
      ? { filename: classified.audio.entryName, size: classified.audio.bytes.length, fromFallback: classified.audio.fromFallback }
      : null,
    background: classified.background
      ? { filename: classified.background.entryName, size: classified.background.bytes.length }
      : null,
    samplesEmbedded,
    beatmapSampleCount,
    extraFiles: passthrough.kept.map((f) => ({ filename: f.filename, size: f.bytes.length })),
    unsupported,
    warnings: parsed.warnings,
  };

  return {
    data,
    formatVersion: parsed.formatVersion,
    audio: classified.audio ? { filename: classified.audio.entryName, bytes: classified.audio.bytes } : null,
    background: classified.background ? { filename: classified.background.entryName, bytes: classified.background.bytes } : null,
    embeddedSampleFiles,
    difficultySet: { currentId, entries },
    siblings,
    extraBackgrounds,
    extraFiles: passthrough.kept,
    report,
  };
}
