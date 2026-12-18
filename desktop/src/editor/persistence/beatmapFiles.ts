import { collectEmbeddedFilenames } from '../hitsound/compositeSamples';
import { samplePathKey } from '../import/fileNames';
import type { DifficultySet } from '../beatmap/difficultySet';
import type { EditorBeatmapData } from '../beatmap/types';
import { osuExportFilename, serializeOsu } from '../export/osuWriter';
import { baseName, embeddedSampleSlotKey } from '../import/fileNames';
import type { ProjectAssetStore } from './localStore';

export const ALLOWED_AUDIO_EXTS = new Set(['wav', 'ogg', 'mp3', 'flac']);
export const ALLOWED_IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif']);
export const ALLOWED_OTHER_EXTS = new Set(['osb', 'txt']);

export const MAX_AUDIO_TRACK_BYTES = 64 * 1024 * 1024;
export const MAX_SINGLE_ASSET_BYTES = 32 * 1024 * 1024;
export const MAX_BATCH_ADD_FILES = 50;

const FORBIDDEN_FILE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const WINDOWS_RESERVED_STEM_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export type BeatmapFileCategory = 'all' | 'beatmap' | 'audio' | 'image' | 'sample' | 'other';
export type BeatmapFileKind = 'osu' | 'audio-track' | 'background' | 'sample' | 'extra';

export interface BeatmapFileItem {
  id: string;
  filename: string;
  kind: BeatmapFileKind;
  category: Exclude<BeatmapFileCategory, 'all'>;
  size: number | null;
  isProtected: boolean;
  protectReason?: string;
  canPreviewImage: boolean;
  canPreviewAudio: boolean;
  difficultyId?: string;
  difficultyMode?: number;
  isCurrentDifficulty?: boolean;
  isCurrentBackground?: boolean;
  sampleKey?: string;
  isReferenced?: boolean;
  blob?: Blob | null;
}

export type SanitizedUploadResult =
  | { ok: true; filename: string; ext: string; kind: 'sample' | 'image' | 'other' }
  | { ok: false; reason: string };

export function sanitizeUploadedBeatmapFilename(rawName: string): SanitizedUploadResult {
  const leaf = baseName(rawName);
  // 剥除控制字符、Windows 非法字符及首尾空白/点号
  let cleaned = '';
  for (let i = 0; i < leaf.length; i++) {
    const code = leaf.charCodeAt(i);
    if (code < 32 || code === 127) continue;
    const ch = leaf[i];
    if ('<>:"/\\|?*'.includes(ch)) continue;
    cleaned += ch;
  }
  cleaned = cleaned.trim().replace(/[. ]+$/, '');
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.length > 180) {
    return { ok: false, reason: '文件名无效或过长' };
  }
  const dot = cleaned.lastIndexOf('.');
  if (dot <= 0 || dot === cleaned.length - 1) {
    return { ok: false, reason: '文件缺少有效扩展名' };
  }
  const stem = cleaned.slice(0, dot).trimEnd();
  const ext = cleaned.slice(dot + 1).toLowerCase();
  if (!stem || FORBIDDEN_FILE_KEYS.has(stem.toLowerCase()) || FORBIDDEN_FILE_KEYS.has(cleaned.toLowerCase())) {
    return { ok: false, reason: '不允许的文件名' };
  }
  if (WINDOWS_RESERVED_STEM_RE.test(stem) || WINDOWS_RESERVED_STEM_RE.test(cleaned)) {
    return { ok: false, reason: '文件名使用了 Windows 保留设备名' };
  }
  if (ALLOWED_AUDIO_EXTS.has(ext)) {
    return { ok: true, filename: cleaned, ext, kind: 'sample' };
  }
  if (ALLOWED_IMAGE_EXTS.has(ext)) {
    return { ok: true, filename: cleaned, ext, kind: 'image' };
  }
  if (ALLOWED_OTHER_EXTS.has(ext)) {
    return { ok: true, filename: cleaned, ext, kind: 'other' };
  }
  return { ok: false, reason: `不支持的文件类型 .${ext}（仅支持音视频/位图图片/.osb/.txt）` };
}

export function validateReplacementAudioFile(file: {
  name: string;
  size: number;
}): { ok: true; filename: string } | { ok: false; reason: string } {
  const res = sanitizeUploadedBeatmapFilename(file.name);
  if (!res.ok) return res;
  if (res.kind !== 'sample') {
    return { ok: false, reason: '主音轨仅支持 .mp3 / .ogg / .wav / .flac 音频文件' };
  }
  if (file.size <= 0 || file.size > MAX_AUDIO_TRACK_BYTES) {
    return { ok: false, reason: `主音轨文件大小需在 1B 至 ${Math.round(MAX_AUDIO_TRACK_BYTES / (1024 * 1024))}MB 之间` };
  }
  return { ok: true, filename: res.filename };
}

export function isPreviewableImageFilename(filename: string): boolean {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return false;
  return ALLOWED_IMAGE_EXTS.has(filename.slice(dot + 1).toLowerCase());
}

export function isPreviewableAudioFilename(filename: string): boolean {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return false;
  return ALLOWED_AUDIO_EXTS.has(filename.slice(dot + 1).toLowerCase());
}

export function formatFileBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function filterBeatmapFileItems(
  items: readonly BeatmapFileItem[],
  category: BeatmapFileCategory,
  query: string,
): BeatmapFileItem[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (category !== 'all' && item.category !== category) return false;
    if (q && !item.filename.toLowerCase().includes(q) && !(item.sampleKey ?? '').includes(q)) return false;
    return true;
  });
}

export function resolveBeatmapFileSelectionToggle(
  deletableIds: readonly string[],
  current: ReadonlySet<string>,
  anchorId: string | null,
  clickedId: string,
  shiftKey: boolean,
): { selected: Set<string>; anchorId: string | null } {
  const clickedIdx = deletableIds.indexOf(clickedId);
  if (clickedIdx < 0) return { selected: new Set(current), anchorId };
  if (shiftKey && anchorId !== null) {
    const anchorIdx = deletableIds.indexOf(anchorId);
    if (anchorIdx >= 0) {
      const selected = new Set(current);
      const from = Math.min(anchorIdx, clickedIdx);
      const to = Math.max(anchorIdx, clickedIdx);
      for (let i = from; i <= to; i++) {
        selected.add(deletableIds[i]);
      }
      return { selected, anchorId };
    }
  }
  const selected = new Set(current);
  if (selected.has(clickedId)) selected.delete(clickedId);
  else selected.add(clickedId);
  return { selected, anchorId: clickedId };
}

export function buildBatchDeleteConfirmMessage(targets: readonly BeatmapFileItem[]): string {
  if (targets.length === 0) return '';
  if (targets.length === 1) {
    const item = targets[0];
    if (item.kind === 'osu') {
      return `确定删除难度「${item.filename}」吗？此操作不可撤销。`;
    }
    if (item.isCurrentBackground) {
      return `「${item.filename}」正被当前难度用作背景，删除后背景将被清空，确定继续吗？`;
    }
    if (item.kind === 'sample' && item.isReferenced) {
      return `音效「${item.filename}」正被当前谱面引用，删除后对应采样将无声，确定继续吗？`;
    }
    return `确定从当前图谱移除「${item.filename}」吗？`;
  }
  let osuCount = 0;
  let refSampleCount = 0;
  let hasCurBg = false;
  for (const item of targets) {
    if (item.kind === 'osu') osuCount += 1;
    if (item.kind === 'sample' && item.isReferenced) refSampleCount += 1;
    if (item.isCurrentBackground) hasCurBg = true;
  }
  const warnings: string[] = [];
  if (osuCount > 0) warnings.push(`${osuCount} 个谱面难度`);
  if (refSampleCount > 0) warnings.push(`${refSampleCount} 个已引用音效`);
  if (hasCurBg) warnings.push('当前背景');
  const suffix = warnings.length > 0 ? `（包含${warnings.join('、')}，删除后不可撤销）` : '';
  return `确定从当前图谱批量移除这 ${targets.length} 个文件吗？${suffix}`;
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export interface CollectBeatmapFilesInput {
  projectId: string | null;
  beatmap: EditorBeatmapData;
  difficultySet: DifficultySet | null;
  trackName: string | null;
  sampleMap: Readonly<Record<string, string>>;
  embeddedNames: readonly string[];
  extraFiles: readonly string[];
  assetStore: ProjectAssetStore;
  liveViewerMode?: boolean;
  liveAudioBlob?: Blob | null;
  liveBackgroundBlob?: Blob | null;
  getLiveEmbeddedBlob?: (filename: string) => Blob | null;
}

export async function collectBeatmapFileItems(input: CollectBeatmapFilesInput): Promise<BeatmapFileItem[]> {
  const { projectId, beatmap, difficultySet, trackName, sampleMap, embeddedNames, extraFiles, assetStore } = input;
  const items: BeatmapFileItem[] = [];
  const currentBgLower = (beatmap.events.background ?? '').trim().toLowerCase();
  const isViewer = Boolean(input.liveViewerMode);

  // 1. .osu 难度文件
  if (difficultySet && difficultySet.entries.length > 0) {
    for (const entry of difficultySet.entries) {
      const isCurrent = entry.id === difficultySet.currentId;
      let size: number | null = null;
      let filename = entry.filename || osuExportFilename({ ...beatmap.metadata, version: entry.version });
      if (isCurrent) {
        filename = osuExportFilename(beatmap.metadata);
        size = utf8Length(serializeOsu(beatmap, { sampleMap }));
      } else if (projectId && !isViewer) {
        const stored = await assetStore.loadDifficulty(projectId, entry.id).catch(() => null);
        if (stored?.kind === 'beatmap') {
          filename = entry.filename || osuExportFilename(stored.beatmap.metadata);
          size = utf8Length(serializeOsu(stored.beatmap, { sampleMap: stored.sampleMap }));
        } else if (stored?.kind === 'raw') {
          size = utf8Length(stored.text);
        }
      }
      items.push({
        id: `osu:${entry.id}`,
        filename,
        kind: 'osu',
        category: 'beatmap',
        size,
        isProtected: isCurrent,
        ...(isCurrent ? { protectReason: '当前正在编辑中的难度不可直接删除' } : {}),
        canPreviewImage: false,
        canPreviewAudio: false,
        difficultyId: entry.id,
        difficultyMode: entry.mode,
        isCurrentDifficulty: isCurrent,
      });
    }
  } else {
    const filename = osuExportFilename(beatmap.metadata);
    items.push({
      id: 'osu:current',
      filename,
      kind: 'osu',
      category: 'beatmap',
      size: utf8Length(serializeOsu(beatmap, { sampleMap })),
      isProtected: true,
      protectReason: '唯一正在编辑中的难度不可删除',
      canPreviewImage: false,
      canPreviewAudio: false,
      difficultyId: 'current',
      difficultyMode: 0,
      isCurrentDifficulty: true,
    });
  }

  // 2. 主音轨（保留不删，支持替换）
  const storedAudio = projectId && !isViewer ? await assetStore.loadAudio(projectId).catch(() => null) : null;
  const audioBlob = storedAudio?.blob ?? input.liveAudioBlob ?? null;
  const audioFilename = storedAudio?.filename ?? trackName ?? beatmap.general.audioFilename;
  if (audioFilename) {
    items.push({
      id: `audio:${audioFilename.toLowerCase()}`,
      filename: audioFilename,
      kind: 'audio-track',
      category: 'audio',
      size: audioBlob ? audioBlob.size : null,
      isProtected: true,
      protectReason: '主音轨不可直接删除，可使用「替换主音轨」更换音频',
      canPreviewImage: false,
      canPreviewAudio: Boolean(audioBlob),
      blob: audioBlob,
    });
  }

  // 3. 背景图 + 其余难度背景（与 extraFiles 去重）
  const seenImagesOrExtras = new Set<string>();
  const registerImageOrExtra = (filename: string, kind: 'background' | 'extra', blob: Blob | null) => {
    const norm = filename.trim().toLowerCase();
    if (!norm || seenImagesOrExtras.has(norm)) return;
    seenImagesOrExtras.add(norm);
    const isImage = isPreviewableImageFilename(filename);
    const isAudio = isPreviewableAudioFilename(filename);
    const isCurBg = currentBgLower !== '' && (norm === currentBgLower || baseName(norm) === baseName(currentBgLower));
    items.push({
      id: `${kind}:${norm}`,
      filename,
      kind,
      category: isImage ? 'image' : isAudio ? 'audio' : 'other',
      size: blob ? blob.size : null,
      isProtected: false,
      canPreviewImage: isImage && Boolean(blob),
      canPreviewAudio: isAudio && Boolean(blob),
      isCurrentBackground: isCurBg,
      blob,
    });
  };

  if (projectId && !isViewer) {
    const mainBg = await assetStore.loadBackground(projectId).catch(() => null);
    if (mainBg) registerImageOrExtra(mainBg.filename, 'background', mainBg.blob);
    const extraBgs = await assetStore.listBackgroundFiles(projectId).catch(() => []);
    for (const bg of extraBgs) registerImageOrExtra(bg.filename, 'background', bg.blob);
  } else if (beatmap.events.background && input.liveBackgroundBlob) {
    registerImageOrExtra(beatmap.events.background, 'background', input.liveBackgroundBlob);
  }

  const allExtraNames = new Set<string>(extraFiles);
  if (projectId && !isViewer) {
    for (const n of await assetStore.listExtraFiles(projectId).catch(() => [])) {
      allExtraNames.add(n);
    }
  }
  for (const filename of [...allExtraNames].sort((a, b) => a.localeCompare(b))) {
    const blob = projectId && !isViewer ? await assetStore.loadExtraFile(projectId, filename).catch(() => null) : null;
    registerImageOrExtra(filename, 'extra', blob);
  }

  // 4. 内嵌音效（含未登记/已登记进 sampleFiles 的）
  const referencedPaths = new Set(Object.values(beatmap.sampleFiles).flatMap(collectEmbeddedFilenames).map(samplePathKey));
  for (const filename of [...embeddedNames].sort((a, b) => a.localeCompare(b))) {
    const sampleKey = embeddedSampleSlotKey(filename);
    const blob =
      (projectId && !isViewer ? await assetStore.loadEmbeddedSample(projectId, filename).catch(() => null) : null) ??
      input.getLiveEmbeddedBlob?.(filename) ??
      null;
    const isReferenced = referencedPaths.has(samplePathKey(filename));
    items.push({
      id: `sample:${filename.toLowerCase()}`,
      filename,
      kind: 'sample',
      category: 'sample',
      size: blob ? blob.size : null,
      isProtected: false,
      canPreviewImage: false,
      canPreviewAudio: Boolean(blob),
      sampleKey,
      isReferenced,
      blob,
    });
  }

  return items;
}

export async function resolveStoredBackground(
  assetStore: ProjectAssetStore,
  projectId: string,
  bgName: string | undefined,
  strict = false,
): Promise<{ filename: string; blob: Blob } | null> {
  const onReadError = (error: unknown) => {
    if (strict) throw error;
    return null;
  };
  const wanted = bgName?.trim();
  if (!wanted) return null;
  const exact = await assetStore.loadBackgroundFile(projectId, wanted).catch(onReadError);
  if (exact) return exact;
  const mainBg = await assetStore.loadBackground(projectId).catch(onReadError);
  if (
    mainBg &&
    (mainBg.filename.toLowerCase() === wanted.toLowerCase() ||
      baseName(mainBg.filename).toLowerCase() === baseName(wanted).toLowerCase())
  ) {
    return mainBg;
  }
  const fromExtra = await assetStore.loadExtraFile(projectId, wanted).catch(onReadError);
  if (fromExtra) return { filename: wanted, blob: fromExtra };
  return null;
}
