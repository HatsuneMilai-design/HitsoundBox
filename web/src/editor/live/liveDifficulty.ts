import { assignTimingPointIds } from '../beatmap/controlPoints';
// 协同直播多难度纯辅助模块：校验按需下载的难度 JSON、解析每难度背景引用、难度菜单状态判定与主播切图协调。

import {
  difficultySwitchDisabledReason,
  type DifficultyEntry,
  type DifficultySet,
  type StoredDifficulty,
} from '../beatmap/difficultySet';
import type { EditorBeatmapData } from '../beatmap/types';
import { baseName } from '../import/fileNames';
import {
  LIVE_MAX_DIFFICULTY_BLOB_BYTES, normalizeLiveTimingPointsInPlace,
  isValidLiveHitObject, isValidLiveTimingPoint, isValidLiveSampleSource, isValidLiveColours,
  type LiveAssetManifest,
  type LiveAssetRef,
} from './protocol';

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
]);

function isSafeRecordKey(key: string): boolean {
  return key.length > 0 && key.length <= 260 && !FORBIDDEN_KEYS.has(key.toLowerCase());
}

/** 校验从直播 R2 拉取的其余难度 JSON（仅放行结构合法的 StoredDifficulty）。 */
export function parseLiveStoredDifficulty(rawText: string): StoredDifficulty {
  if (rawText.length > LIVE_MAX_DIFFICULTY_BLOB_BYTES) {
    throw new Error('难度数据超过安全大小限制');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('难度数据格式无效');
  }
  if (!isPlainObject(parsed)) {
    throw new Error('难度数据格式无效');
  }
  if (parsed.kind === 'raw') {
    if (typeof parsed.text !== 'string') throw new Error('难度原文数据损坏');
    return { kind: 'raw', text: parsed.text };
  }
  if (parsed.kind !== 'beatmap') {
    throw new Error('不支持的难度数据类型');
  }
  const bm = parsed.beatmap;
  if (
    !isPlainObject(bm) ||
    !isPlainObject(bm.general) ||
    !isPlainObject(bm.editor) ||
    !isPlainObject(bm.metadata) ||
    !isPlainObject(bm.difficulty) ||
    !isPlainObject(bm.events) ||
    !Array.isArray(bm.timingPoints) ||
    !Array.isArray(bm.hitObjects) ||
    bm.timingPoints.length > 100_000 ||
    bm.hitObjects.length > 100_000
  ) {
    throw new Error('难度谱面数据不完整');
  }
  if (!bm.timingPoints.every(isPlainObject)) throw new Error('Invalid difficulty data');
  const rows = (bm as unknown as EditorBeatmapData).timingPoints;
  normalizeLiveTimingPointsInPlace(rows);
  assignTimingPointIds(rows);
  if (!bm.timingPoints.every(isValidLiveTimingPoint) || !bm.hitObjects.every(isValidLiveHitObject)) throw new Error('Invalid difficulty data');
  if (bm.colours !== undefined && !isValidLiveColours(bm.colours)) throw new Error('Invalid colours');
  const sampleFiles: Record<string, unknown> = Object.create(null);
  if (isPlainObject(bm.sampleFiles)) {
    for (const [k, v] of Object.entries(bm.sampleFiles)) {
      if (isSafeRecordKey(k) && isValidLiveSampleSource(v)) sampleFiles[k] = v;
    }
  }
  const normalizedBeatmap = {
    ...(bm as unknown as EditorBeatmapData),
    sampleFiles: sampleFiles as EditorBeatmapData['sampleFiles'],
    ...(bm.colours === undefined ? {} : { colours: { ...(bm.colours as EditorBeatmapData['colours']), custom: Object.assign(Object.create(null), (bm.colours as EditorBeatmapData['colours']).custom) } }),
  };
  const formatVersion =
    typeof parsed.formatVersion === 'number' && Number.isFinite(parsed.formatVersion)
      ? parsed.formatVersion
      : 14;
  const sampleMap: Record<string, string> = Object.create(null);
  const hasControlChars = (s: string): boolean => {
    for (let i = 0; i < s.length; i += 1) {
      const code = s.charCodeAt(i);
      if (code < 0x20 || code === 0x7f) return true;
    }
    return false;
  };
  if (isPlainObject(parsed.sampleMap)) {
    for (const [k, v] of Object.entries(parsed.sampleMap)) {
      if (isSafeRecordKey(k) && typeof v === 'string' && v.length <= 260 && !v.includes('..') && !hasControlChars(v)) sampleMap[k] = v;
    }
  }
  return {
    kind: 'beatmap',
    beatmap: normalizedBeatmap,
    formatVersion,
    sampleMap,
  };
}

/** 根据难度 [Events] 背景文件名，在当前直播资产清单中查找对应的 R2 背景引用。 */
export function resolveLiveBackgroundRef(
  bgName: string | undefined,
  assets: LiveAssetManifest,
): LiveAssetRef | null {
  const wanted = bgName?.trim().toLowerCase();
  if (!wanted) return null;
  const wantedBase = baseName(wanted).toLowerCase();

  const valid = (ref: unknown): ref is LiveAssetRef => isPlainObject(ref) && typeof ref.filename === 'string' && ref.filename.length > 0 && ref.filename.length <= 260 && typeof ref.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(ref.sha256) && typeof ref.size === 'number' && Number.isFinite(ref.size) && ref.size >= 0;
  const files = assets.backgroundFiles;
  if (files && Object.hasOwn(files, wanted) && valid(files[wanted])) return files[wanted];
  const entries = files ? Object.entries(files).filter(([, ref]) => valid(ref)) : [];
  const exact = entries.find(([key, ref]) => key.toLowerCase() === wanted || ref.filename.toLowerCase() === wanted);
  if (exact) return exact[1];
  const main = valid(assets.background) ? assets.background : null;
  if (main?.filename.toLowerCase() === wanted) return main;
  const fallback = entries.find(([key, ref]) => baseName(key.toLowerCase()) === wantedBase || baseName(ref.filename.toLowerCase()) === wantedBase);
  if (fallback) return fallback[1];
  if (main && baseName(main.filename.toLowerCase()) === wantedBase) return main;
  return null;
}

export interface LiveDifficultyDisabledInput {
  entry: DifficultyEntry;
  currentId: string;
  isLiveViewer: boolean;
  hostDifficultyId: string | null;
  availableDifficultyIds: ReadonlySet<string> | readonly string[];
  roomClosed: boolean;
}

/** 计算难度菜单项不可点原因：非直播观众沿用本地切换规则；直播观众按远端同步可用性判定。 */
export function liveDifficultyDisabledReason(opts: LiveDifficultyDisabledInput): string | null {
  const { entry, currentId, isLiveViewer, hostDifficultyId, availableDifficultyIds, roomClosed } = opts;
  if (!isLiveViewer) {
    return difficultySwitchDisabledReason(entry, currentId);
  }
  if (entry.id === currentId) return '当前正在查看这个难度';
  if (entry.mode !== 0) return '只能查看 osu!standard 难度';
  if (hostDifficultyId !== null && entry.id === hostDifficultyId) return null;
  const hasSynced = Array.isArray(availableDifficultyIds)
    ? availableDifficultyIds.includes(entry.id)
    : (availableDifficultyIds as ReadonlySet<string>).has(entry.id);
  if (hasSynced) return null;
  return roomClosed ? '直播已结束，该难度未缓存到本地' : '主播正在同步该难度，请稍等';
}

export interface ViewerHostSwitchInput {
  prevSetId: string | null;
  nextSetId: string | null;
  viewingDifficultyId: string | null;
  prevHostDifficultyId: string | null;
  nextDifficultySet: DifficultySet | null;
}

/**
 * 主播推送新快照时，决定正在看其他难度的观众是保持本地浏览还是切到主播新图：
 * - 观众本来就在主播当前难度 -> 跟随切到主播新图
 * - 观众正在看同谱面集的其他难度，且主播切到了另一个难度（而非换新谱面集或正好切到观众正在看的难度）-> 保持本端查看不打断
 * - 主播换了新谱面集，或正好切到观众正在看的难度 -> 接入主播最新权威快照
 */
export function decideViewerHostSwitchAction(opts: ViewerHostSwitchInput): 'keep-local' | 'follow-host' {
  const { prevSetId, nextSetId, viewingDifficultyId, prevHostDifficultyId, nextDifficultySet } = opts;
  if (!viewingDifficultyId || !prevHostDifficultyId || viewingDifficultyId === prevHostDifficultyId) {
    return 'follow-host';
  }
  if (!prevSetId || !nextSetId || prevSetId !== nextSetId || !nextDifficultySet) {
    return 'follow-host';
  }
  if (nextDifficultySet.currentId === viewingDifficultyId) {
    return 'follow-host';
  }
  const stillExists = nextDifficultySet.entries.some((e) => e.id === viewingDifficultyId && e.mode === 0);
  return stillExists ? 'keep-local' : 'follow-host';
}
