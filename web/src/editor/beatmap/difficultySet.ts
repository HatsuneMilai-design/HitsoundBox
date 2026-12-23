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
  /** .osz 包内原文件名（非 osu!standard 难度导出时用原名写回）。 */
  filename: string;
}

export interface DifficultySet {
  currentId: string;
  entries: DifficultyEntry[];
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
  return [...byMode.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, group]) =>
      [...group].sort(
        (a, b) => a.objectCount - b.objectCount || a.version.localeCompare(b.version) || a.id.localeCompare(b.id),
      ),
    );
}

/** 难度列表项不可点的原因（null = 可切换）。 */
export function difficultySwitchDisabledReason(entry: DifficultyEntry, currentId: string): string | null {
  if (entry.id === currentId) return '当前正在编辑这个难度';
  if (entry.mode !== 0) return '只能编辑 osu!standard 难度（导出 .osz 时这个难度原样保留）';
  return null;
}

/** 保存时同步当前难度的名称 / 物件数（无变化返回原对象）。 */
export function refreshCurrentEntry(set: DifficultySet, data: EditorBeatmapData): DifficultySet {
  const idx = set.entries.findIndex((e) => e.id === set.currentId);
  if (idx < 0) return set;
  const cur = set.entries[idx];
  const version = data.metadata.version;
  const objectCount = data.hitObjects.length;
  if (cur.version === version && cur.objectCount === objectCount) return set;
  const entries = [...set.entries];
  entries[idx] = { ...cur, version, objectCount };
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
): { currentId: string; groups: DifficultyEntry[][] } {
  if (set) return { currentId: set.currentId, groups: orderedDifficultyGroups(refreshCurrentEntry(set, current).entries) };
  if (current.hitObjects.length === 0 && current.timingPoints.length === 0) return { currentId: SOLO_ID, groups: [] };
  const solo: DifficultyEntry = {
    id: SOLO_ID,
    version: current.metadata.version,
    mode: 0,
    objectCount: current.hitObjects.length,
    filename: '',
  };
  return { currentId: SOLO_ID, groups: [[solo]] };
}
