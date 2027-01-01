// 谱面集难度（2026-10-08 用户要求「快捷选当前谱面集里其他难度」；对照 ppy lazer
// Editor.createDifficultySwitchMenu / groupedOrderedBeatmaps / DifficultyMenuItem / EditorState）：
// 一个工程 = 一个谱面集。当前难度 = 工程记录的 beatmap 字段；其余难度存 IndexedDB difficulties store
// （osu!standard = 解析后的谱面；其他模式 = .osu 原文，导出 .osz 时原样写回）。
// 列表按游戏模式分组、组内按难度排序——lazer 按星级，本站没有星级计算，以物件数近似（同一首歌的难度
// 物件越多通常越难）；当前难度打勾不可点；空难度名显示 (unnamed)。
// 谱面音效文件表属于谱面集（lazer 文件挂在 BeatmapSet 上）：切换难度时文件表随当前难度带过去。

import type { EditorBeatmapData } from './types';

export interface DifficultyEntry {
  /** 工程内稳定 id（导入时按包内顺序 d1、d2…）。 */
  id: string;
  /** 难度名（.osu [Metadata] Version）。 */
  version: string;
  /** 游戏模式（0 osu! / 1 taiko / 2 catch / 3 mania）。 */
  mode: number;
  /** 物件数（组内排序，近似星级）。 */
  objectCount: number;
  stars?: number | null;
  /** .osz 包内原文件名（非 osu!standard 难度导出时用原名写回）。 */
  filename: string;
  /** 仅在源目录导入或写入成功后记录，不能从元数据推断覆盖授权。 */
  sourceOsuFilename?: string;
}

export interface DifficultySet {
  currentId: string;
  entries: DifficultyEntry[];
}

export function bindSourceOsuNames(set: DifficultySet): void {
  for (const entry of set.entries) entry.sourceOsuFilename = entry.filename;
}

export function sourceSaveNames(set: DifficultySet | null, siblings: readonly { id: string }[]): (string | undefined)[] {
  const byId = new Map(set?.entries.map(entry => [entry.id, entry.sourceOsuFilename]));
  return [set?.currentId ?? 'main', ...siblings.map(d => d.id)].map(id => byId.get(id));
}

/** Match the export plan to the native commit receipt, never to ZIP traversal order. */
export function bindWrittenSourceNames(
  set: DifficultySet, ids: readonly string[], osuNames: readonly string[], writtenOsuNames: readonly string[],
): DifficultySet {
  const committed = new Set(writtenOsuNames);
  const byId = new Map(ids.map((id, i) => [id, osuNames[i]]));
  let changed = false;
  const entries = set.entries.map(entry => {
    const name = byId.get(entry.id);
    if (entry.sourceOsuFilename || !name || !committed.has(name) || !/^[^\\/:]+\.osu$/i.test(name)) return entry;
    changed = true;
    return { ...entry, sourceOsuFilename: name };
  });
  return changed ? { ...set, entries } : set;
}

export function normalizeDifficultyStars(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1000) {
    return null;
  }
  return value;
}

export function sanitizeDifficultyStarsMap(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, number> = Object.create(null);
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const normalizedKey = key.trim().toLowerCase();
    if (!normalizedKey || normalizedKey === '__proto__' || normalizedKey === 'constructor' || normalizedKey === 'prototype') {
      continue;
    }
    const stars = normalizeDifficultyStars(value);
    if (stars === null) continue;
    out[normalizedKey] = stars;
    count++;
    if (count >= 500) break;
  }
  return count > 0 ? out : undefined;
}

export function lookupDifficultyStars(
  starsByKey: Readonly<Record<string, number>> | undefined,
  entryName: string,
): number | null {
  if (!starsByKey || !entryName) return null;
  const full = entryName.trim().toLowerCase();
  const normalized = full.replaceAll('\\', '/');
  const direct = Object.hasOwn(starsByKey, full)
    ? starsByKey[full]
    : Object.hasOwn(starsByKey, normalized)
      ? starsByKey[normalized]
      : undefined;
  const normalizedDirect = normalizeDifficultyStars(direct);
  if (normalizedDirect !== null) return normalizedDirect;
  const base = normalized.split('/').pop();
  if (base && Object.hasOwn(starsByKey, base)) {
    return normalizeDifficultyStars(starsByKey[base]);
  }
  return null;
}

export function computeDifficultyRatingSignature(data: EditorBeatmapData): string {
  const d = data.difficulty;
  let h = 2166136261;
  const mix = (n: number) => {
    const v = Number.isFinite(n) ? Math.round(n * 1000) : 0;
    h ^= v | 0;
    h = Math.imul(h, 16777619);
  };
  mix(data.hitObjects.length);
  mix(d.cs);
  mix(d.od);
  mix(d.ar);
  mix(d.hp);
  mix(d.sliderMultiplier);
  mix(d.sliderTickRate);
  mix(data.timingPoints.length);
  for (const tp of data.timingPoints) {
    mix(tp.time);
    mix(tp.beatLength);
    mix(tp.uninherited ? 1 : 0);
  }
  for (const obj of data.hitObjects) {
    mix(obj.time);
    mix(obj.x);
    mix(obj.y);
    if (obj.kind === 'circle') {
      mix(1);
    } else if (obj.kind === 'slider') {
      mix(2);
      mix(obj.spanCount);
      mix(obj.pixelLength ?? -1);
      mix(obj.curvePoints.length);
      for (const pt of obj.curvePoints) {
        mix(pt.x);
        mix(pt.y);
        mix(pt.type ? pt.type.charCodeAt(0) : 0);
      }
    } else {
      mix(3);
      mix(obj.endTime);
    }
  }
  return `${data.hitObjects.length}:${(h >>> 0).toString(36)}`;
}

/** 其余难度的存档（IndexedDB difficulties store 的值）。 */
export type StoredDifficulty =
  | { kind: 'beatmap'; beatmap: EditorBeatmapData; formatVersion: number; sampleMap: Record<string, string> }
  | { kind: 'raw'; text: string };

/** 难度显示名：空名 → (unnamed)（lazer DifficultyMenuItem）。 */
export function difficultyDisplayName(version: string): string {
  return version === '' ? '(unnamed)' : version;
}

/** 按模式分组（osu!standard 在前）、组内物件数从少到多、同数按难度名、再按 id（确定性）。 */
export function orderedDifficultyGroups(entries: readonly DifficultyEntry[]): DifficultyEntry[][] {
  const byMode = new Map<number, DifficultyEntry[]>();
  for (const e of entries) {
    const group = byMode.get(e.mode);
    if (group) group.push(e);
    else byMode.set(e.mode, [e]);
  }
  const hasStars = (entry: DifficultyEntry): entry is DifficultyEntry & { stars: number } =>
    typeof entry.stars === 'number' && Number.isFinite(entry.stars);
  return [...byMode.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, group]) =>
      [...group].sort((a, b) => {
        const aRated = hasStars(a);
        const bRated = hasStars(b);
        if (aRated !== bRated) return aRated ? -1 : 1;
        if (aRated && bRated && a.stars !== b.stars) return a.stars - b.stars;
        return a.objectCount - b.objectCount || a.version.localeCompare(b.version) || a.id.localeCompare(b.id);
      }),
    );
}

/** 难度列表项不可点的原因（null = 可切换）。 */
export function difficultySwitchDisabledReason(entry: DifficultyEntry, currentId: string): string | null {
  if (entry.id === currentId) return '当前正在编辑这个难度';
  if (entry.mode !== 0) return '只能编辑 osu!standard 难度（导出 .osz 时这个难度原样保留）';
  return null;
}

/** 保存时同步当前难度的名称 / 物件数（无变化返回原对象）。 */
export function refreshCurrentEntry(
  set: DifficultySet,
  data: EditorBeatmapData,
  currentStars?: number | null,
): DifficultySet {
  const idx = set.entries.findIndex((e) => e.id === set.currentId);
  if (idx < 0) return set;
  const cur = set.entries[idx];
  const version = data.metadata.version;
  const objectCount = data.hitObjects.length;
  const hasExistingStars = cur.stars !== undefined;
  const nextStars =
    currentStars === undefined
      ? cur.stars
      : currentStars === null
        ? undefined
        : normalizeDifficultyStars(currentStars) ?? undefined;
  const starsChanged = nextStars !== cur.stars && (nextStars !== undefined || hasExistingStars);
  if (cur.version === version && cur.objectCount === objectCount && !starsChanged) return set;
  const entries = [...set.entries];
  if (nextStars === undefined) {
    const updated = { ...cur, version, objectCount };
    delete updated.stars;
    entries[idx] = updated;
  } else {
    entries[idx] = { ...cur, version, objectCount, stars: nextStars };
  }
  return { ...set, entries };
}

/** 切换目标难度：谱面音效文件表换成当前难度的（深拷贝；文件表与分组命名/固定属于谱面集）。 */
export function prepareSwitchTarget(target: EditorBeatmapData, current: EditorBeatmapData): EditorBeatmapData {
  return {
    ...target,
    sampleFiles: structuredClone(current.sampleFiles),
    sampleGroupNames: current.sampleGroupNames ? { ...current.sampleGroupNames } : undefined,
    pinnedSampleIndices: current.pinnedSampleIndices ? [...current.pinnedSampleIndices] : undefined,
    unmountedSampleKeys: current.unmountedSampleKeys ? [...current.unmountedSampleKeys] : undefined,
  };
}

/** 单难度（set = null）时当前难度在菜单里的 id。 */
const SOLO_ID = 'current';

/**
 * 难度菜单内容：有谱面集 → 当前项按实时谱面刷新后分组排序；单难度（裸 .osu / 旧工程）且有内容 →
 * 只列当前难度；空工程 → 无。
 */
export function difficultyMenuGroups(
  set: DifficultySet | null,
  current: EditorBeatmapData,
  currentStars?: number | null,
): { currentId: string; groups: DifficultyEntry[][] } {
  if (set) {
    const existing = set.entries.find((e) => e.id === set.currentId);
    const shouldOverride =
      typeof currentStars === 'number' &&
      Number.isFinite(currentStars) &&
      !(typeof existing?.stars === 'number' && Number.isFinite(existing.stars));
    return {
      currentId: set.currentId,
      groups: orderedDifficultyGroups(
        refreshCurrentEntry(set, current, shouldOverride ? currentStars : undefined).entries,
      ),
    };
  }
  if (current.hitObjects.length === 0 && current.timingPoints.length === 0) return { currentId: SOLO_ID, groups: [] };
  const solo: DifficultyEntry = {
    id: SOLO_ID,
    version: current.metadata.version,
    mode: 0,
    objectCount: current.hitObjects.length,
    stars: typeof currentStars === 'number' && Number.isFinite(currentStars) ? currentStars : null,
    filename: '',
  };
  return { currentId: SOLO_ID, groups: [[solo]] };
}
