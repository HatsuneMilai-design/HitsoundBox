// Phase 9：.osz 导出（EDITOR_MIGRATION_PLAN §H.3 + F.4 权限约束）。
// 打包：.osu（serializeOsu）+ 音频 + 背景 + 谱面音效文件表（2026-10-08 用户定：
// 全部随包——内嵌文件用原名、音效库来源按查找键命名 {key}.{条目扩展名}；osu! 按
// 文件名查找，故谱面音效先于逐物件引用音效占用文件名、绝不改名）+ 逐物件引用音效
// （仅音效库条目，经注入的 fetchSample 抓取，生产 = audioCache.getAudioBlob）。
// 视频列入跳过清单明示，不静默。
// 2026-10-08 谱面集难度切换：导出整个谱面集（lazer「导出谱面包」）——其余 osu!standard 难度各自序列化
// （共用音频；背景与当前不同的另行入包），其他模式难度原文原名写回；逐物件引用音效按全部难度合并打包。
// 文件名净化复用 osuWriter 的 sanitizeFilename；冲突按 buildSampleMap 同款
// -2/-3 后缀去重（大小写不敏感）；改名同步回 .osu 的 AudioFilename/背景/hitSample 引用。

import { strToU8 } from 'fflate';
import { packOsz } from '../oszArchive';
import { entryKeyUrl } from '@/lib/api';
import type { BeatmapMetadata, EditorBeatmapData } from '../beatmap/types';
import { entryKeyExtension } from '../hitsound/addSample';
import { baseName, sampleArchivePath } from '../import/fileNames';
import { osuExportFilename, sanitizeFilename, serializeOsu } from './osuWriter';

export interface OszExportInput {
  beatmap: EditorBeatmapData;
  /** entryKey → 净化文件名（Phase 8 sampleMap 侧车）。 */
  sampleMap: Readonly<Record<string, string>>;
  /** 工程音频（IndexedDB 取回）；null = 无音频。 */
  audio?: { filename: string; bytes: Uint8Array } | null;
  background?: { filename: string; bytes: Uint8Array } | null;
  /** 取工程内嵌文件字节（生产 = IndexedDB embeddedSamples store；取不到 → null）。 */
  loadEmbeddedSample?: (filename: string) => Promise<Uint8Array | null>;
  /** 抓取引用音效字节（生产 = getAudioBlob(url) → arrayBuffer）。 */
  fetchSample: (url: string) => Promise<Uint8Array>;
  /** 谱面集其余难度（osu!standard = 谱面 + 它的 sampleMap；其他模式 = 包内原名 + 原文）。 */
  otherDifficulties?: OszOtherDifficulty[];
  /** 仅用于源路径保存，顺序为当前难度、其余实际打包难度。新难度没有原名。 */
  sourceOsuNames?: readonly (string | undefined)[];
  /** 其余难度用到、与当前难度不同的背景。 */
  extraBackgrounds?: { filename: string; bytes: Uint8Array }[];
  /** 谱面附带文件（皮肤图 / storyboard）的包内路径（2026-10-09）；字节经 loadExtraFile 取。 */
  extraFiles?: readonly string[];
  loadExtraFile?: (filename: string) => Promise<Uint8Array | null>;
}

/** 附带文件的包内路径：逐段净化，去掉空段 / . / ..（不让包里出现跳出目录的路径）。 */
export function safeArchivePath(path: string): string {
  return path
    .split(/[\\/]/)
    .filter((s) => s !== '' && s !== '.' && s !== '..')
    .map((s) => sanitizeFilename(s))
    .filter((s) => s !== '')
    .join('/');
}

export type OszOtherDifficulty =
  | { kind: 'beatmap'; beatmap: EditorBeatmapData; sampleMap: Readonly<Record<string, string>> }
  | { kind: 'raw'; filename: string; text: string };

export interface OszExportFileInfo {
  name: string;
  size: number;
}

export interface OszExportSkip {
  name: string;
  reason: string;
}

export interface OszExportReport {
  files: OszExportFileInfo[];
  skipped: OszExportSkip[];
}

export interface BeatmapFilesResult {
  /** Actual reserved names, current difficulty first, then otherDifficulties in input order. */
  osuNames: string[];
  files: Record<string, Uint8Array>;
  /** 下载文件名（{artist} - {title} ({creator}).osz，净化）。 */
  filename: string;
  report: OszExportReport;
}

export interface OszExportResult {
  bytes: Uint8Array;
  /** 下载文件名（{artist} - {title} ({creator}).osz，净化）。 */
  filename: string;
  report: OszExportReport;
}

/** 导出 .osz 文件名：{artist} - {title} ({creator}).osz（净化；全空回退 beatmap.osz）。 */
export function oszExportFilename(metadata: BeatmapMetadata): string {
  const a = sanitizeFilename(metadata.artist);
  const t = sanitizeFilename(metadata.title);
  const c = sanitizeFilename(metadata.creator);
  const base = `${a} - ${t} (${c})`.trim();
  return `${a === '' && t === '' && c === '' ? 'beatmap' : base}.osz`;
}

/** 客户端本地 Songs 文件夹名：{beatmapSetId} {artist} - {title}（无 SetID 时省略前缀；全空回退 beatmap）。 */
export function beatmapFolderName(metadata: BeatmapMetadata): string {
  const a = sanitizeFilename(metadata.artist);
  const t = sanitizeFilename(metadata.title);
  const titlePart = a && t ? `${a} - ${t}` : (t || a);
  const setId = typeof metadata.beatmapSetId === 'number' && Number.isFinite(metadata.beatmapSetId) && metadata.beatmapSetId > 0
    ? Math.trunc(metadata.beatmapSetId)
    : null;
  if (setId !== null && titlePart) return sanitizeFilename(`${setId} ${titlePart}`) || 'beatmap';
  if (setId !== null) return String(setId);
  return sanitizeFilename(titlePart) || 'beatmap';
}

/** 将文件表打成无压缩 Stored ZIP（level 0），供客户端本地保存极速落盘。 */
export function packStoredZip(files: Record<string, Uint8Array>): Promise<Uint8Array> {
  return packOsz(files, 0);
}

/** 收集完整谱面集文件（.osu + 音频 + 背景 + 谱面音效 + 逐物件引用音效 + 附带文件），不压缩。 */
export async function buildBeatmapFiles(input: OszExportInput): Promise<BeatmapFilesResult> {
  const { beatmap } = input;
  const files: Record<string, Uint8Array> = {};
  const skipped: OszExportSkip[] = [];
  const used = new Set<string>();

  /** 净化 + 冲突去重（大小写不敏感，-2/-3 后缀；输入序稳定）。 */
  const claim = (rawName: string, fallback: string): string => {
    const safe = sanitizeFilename(rawName) || fallback;
    const dot = safe.lastIndexOf('.');
    const stem = dot > 0 ? safe.slice(0, dot) : safe;
    const ext = dot > 0 ? safe.slice(dot) : '';
    let candidate = safe;
    let n = 2;
    while (used.has(candidate.toLowerCase())) candidate = `${stem || 'file'}-${n++}${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  };

  // Reserve original names before generating names for new difficulties.
  const originals = input.sourceOsuNames ?? [];
  for (const name of originals) {
    if (!name) continue;
    if (!/\.osu$/i.test(name) || /[\\/:]/.test(name) || used.has(name.toLowerCase())) {
      throw new Error('源谱面文件名无效或重复，请重新打开谱面');
    }
    used.add(name.toLowerCase());
  }
  const osuName = originals[0] || claim(osuExportFilename(beatmap.metadata), 'beatmap.osu');
  // 其余难度的 .osu 紧跟当前难度占名（同名去重 -2，不互相覆盖）。
  const others = input.otherDifficulties ?? [];
  const otherOsuNames = others.map((d, i) =>
    originals[i + 1] || claim(d.kind === 'beatmap' ? osuExportFilename(d.beatmap.metadata) : baseName(d.filename), 'beatmap.osu'),
  );
  const otherBeatmaps = others.flatMap((d) => (d.kind === 'beatmap' ? [d] : []));

  // 音频与谱面音效同名时，osu! 会按固定音效名查找；不能把音效静默改成 -2。
  const normalizeName = (name: string) => (sanitizeFilename(name) || name).toLowerCase();
  const reservedSampleNames = new Set<string>([
    ...Object.values(beatmap.sampleFiles).flatMap((source) => source.kind === 'embedded' ? [sampleArchivePath(source.filename).toLowerCase()] : []),
    ...Object.values(input.sampleMap).map(normalizeName),
  ]);
  const audioWanted = beatmap.general.audioFilename || input.audio?.filename || '';
  if (audioWanted && reservedSampleNames.has(normalizeName(audioWanted))) {
    throw new Error(`音频文件名与谱面音效同名（${audioWanted}），无法安全导出；请先重命名音频`);
  }

  // 音频（包内名 = 净化后的 AudioFilename；改名同步回 .osu）。
  let audioName: string | null = null;
  if (input.audio && input.audio.bytes.length > 0) {
    audioName = claim(beatmap.general.audioFilename || input.audio.filename, 'audio.mp3');
    files[audioName] = input.audio.bytes;
  } else {
    skipped.push({ name: beatmap.general.audioFilename || '(无音频)', reason: '音频缺失：工程无音频，未包含音频文件' });
  }

  // 背景。
  let backgroundName: string | null = null;
  if (input.background && beatmap.events.background && input.background.bytes.length > 0) {
    backgroundName = claim(beatmap.events.background, 'background.jpg');
    files[backgroundName] = input.background.bytes;
  } else if (beatmap.events.background) {
    skipped.push({ name: beatmap.events.background, reason: '背景缺失：工程无背景图数据，未包含' });
  }

  // 其余难度的背景：与当前同名（不分大小写）共用；不同的取 extraBackgrounds 入包。小写原名 → 包内名。
  const backgroundNames = new Map<string, string>();
  if (beatmap.events.background) backgroundNames.set(beatmap.events.background.toLowerCase(), backgroundName ?? beatmap.events.background);
  for (const d of otherBeatmaps) {
    const bg = d.beatmap.events.background;
    if (!bg || backgroundNames.has(bg.toLowerCase())) continue;
    const found = input.extraBackgrounds?.find((b) => b.filename.toLowerCase() === bg.toLowerCase());
    if (found && found.bytes.length > 0) {
      const name = claim(bg, 'background.jpg');
      files[name] = found.bytes;
      backgroundNames.set(bg.toLowerCase(), name);
    } else {
      backgroundNames.set(bg.toLowerCase(), bg);
      skipped.push({ name: bg, reason: '背景缺失：谱面集其余难度的背景图数据不在工程里，未包含' });
    }
  }

  // 谱面音效文件表（先于逐物件引用音效占名：osu! 按文件名查找，不能被 -2 改名）。
  const fetches: { name: string; url: string }[] = [];
  const exportedEmbeddedPaths = new Set<string>();
  for (const [key, source] of Object.entries(beatmap.sampleFiles)) {
    if (source.kind === 'embedded') {
      const name = sampleArchivePath(source.filename);
      const pathKey = name.toLowerCase();
      if (exportedEmbeddedPaths.has(pathKey)) continue;
      exportedEmbeddedPaths.add(pathKey);
      if (used.has(pathKey)) throw new Error(`音效文件路径冲突：${name}`);
      used.add(pathKey);
      const data = await input.loadEmbeddedSample?.(source.filename).catch(() => null);
      if (data && data.length > 0) files[name] = data;
      else skipped.push({ name: source.filename, reason: '谱面音效的内嵌文件字节缺失（工程资产未找到），未入包' });
      continue;
    }
    const url = entryKeyUrl(source.entryKey);
    if (!url) {
      skipped.push({ name: key, reason: '谱面音效引用畸形（非音效库条目），未入包' });
      continue;
    }
    fetches.push({ name: claim(`${key}${entryKeyExtension(source.entryKey)}`, `${key}.wav`), url });
  }

  // 逐物件引用音效：仅物件实际引用的音效库条目（sampleMap 也收录谱面音效来源，那些已在
  // 上一段按查找键入包，不重复）；entryKey → URL 合法才入包，畸形引用跳过。
  // 谱面集全部难度合并（当前难度的映射优先），各难度 .osu 共用同一份包内文件名。
  const objectKeys = new Set(
    [beatmap, ...otherBeatmaps.map((d) => d.beatmap)].flatMap((b) =>
      b.hitObjects.flatMap((o) => (o.hitSample.sampleRef ? [o.hitSample.sampleRef.entryKey] : [])),
    ),
  );
  const sampleMapAll: Record<string, string> = { ...input.sampleMap };
  for (const d of otherBeatmaps) {
    for (const [entryKey, filename] of Object.entries(d.sampleMap)) {
      if (!(entryKey in sampleMapAll)) sampleMapAll[entryKey] = filename;
    }
  }
  const exportSampleMap: Record<string, string> = {};
  for (const [entryKey, filename] of Object.entries(sampleMapAll)) {
    if (!objectKeys.has(entryKey)) continue;
    const url = entryKeyUrl(entryKey);
    if (!url) {
      skipped.push({ name: filename, reason: '引用畸形（非音效库条目），未入包' });
      continue;
    }
    const name = claim(filename, 'sample.wav');
    exportSampleMap[entryKey] = name;
    fetches.push({ name, url });
  }

  // .osu 文本：用调整后的音频/背景名与样本映射序列化（引用与包内文件一致）。
  const exportView: EditorBeatmapData = {
    ...beatmap,
    general: { ...beatmap.general, audioFilename: audioName ?? beatmap.general.audioFilename },
    events: { ...beatmap.events, background: backgroundName ?? beatmap.events.background },
  };
  files[osuName] = strToU8(serializeOsu(exportView, { sampleMap: exportSampleMap }));
  others.forEach((d, i) => {
    if (d.kind === 'raw') {
      files[otherOsuNames[i]] = strToU8(d.text);
      return;
    }
    const bg = d.beatmap.events.background;
    const view: EditorBeatmapData = {
      ...d.beatmap,
      general: { ...d.beatmap.general, audioFilename: audioName ?? d.beatmap.general.audioFilename },
      events: { ...d.beatmap.events, background: bg ? (backgroundNames.get(bg.toLowerCase()) ?? bg) : bg },
    };
    files[otherOsuNames[i]] = strToU8(serializeOsu(view, { sampleMap: exportSampleMap }));
  });

  for (const f of fetches) {
    try {
      files[f.name] = await input.fetchSample(f.url);
    } catch {
      skipped.push({ name: f.name, reason: '抓取失败：音效库音频不可达，未入包（.osu 引用保留，重新导入可再回配）' });
    }
  }

  // 附带文件（皮肤图 / storyboard）：原路径入包；osu! 按文件名查找，所以同名冲突时不改名、跳过并记录。
  for (const raw of input.extraFiles ?? []) {
    const name = safeArchivePath(raw);
    if (!name) {
      skipped.push({ name: raw, reason: '附带文件路径无效，未入包' });
      continue;
    }
    if (used.has(name.toLowerCase())) {
      skipped.push({ name: raw, reason: '包里已有同名文件，附带文件未入包（不改名：osu! 按文件名查找）' });
      continue;
    }
    const data = await input.loadExtraFile?.(raw).catch(() => null);
    if (!data || data.length === 0) {
      skipped.push({ name: raw, reason: '附带文件字节缺失（工程资产未找到），未入包' });
      continue;
    }
    used.add(name.toLowerCase());
    files[name] = data;
  }

  // 视频：保留 .osu 引用，不打包字节。
  for (const v of beatmap.events.videos) {
    skipped.push({ name: v.filename, reason: '视频不随包导出（.osu 内保留引用）' });
  }

  return {
    files,
    osuNames: [osuName, ...otherOsuNames],
    filename: oszExportFilename(beatmap.metadata),
    report: {
      files: Object.entries(files).map(([name, b]) => ({ name, size: b.length })),
      skipped,
    },
  };
}

/** 打包 .osz（F.4 权限约束：音效库条目只经 URL 抓取入包；谱面音效文件表全部入包）。 */
export async function buildOsz(input: OszExportInput, signal?: AbortSignal): Promise<OszExportResult> {
  const { files, filename, report } = await buildBeatmapFiles(input);
  const bytes = await packOsz(files, 6, signal);
  return { bytes, filename, report };
}
