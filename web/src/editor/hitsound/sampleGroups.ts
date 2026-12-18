// 谱面音效组面板的数据（2026-10-08 自定义音效重做 阶段 2）：纯函数，可单测。
//
// - 分组 = 有文件或未挂载项的序号 ∪ 被绿线 / 物件使用的序号（序号 0 = 只用默认，不列）；升序；
// - 每组格子 = 子音效（BEATMAP_SAMPLE_NAMES）× 组（normal/soft/drum），按独立序号查找
//   （beatmapSamples.sampleLookupKeys）给出该序号实际会播放的来源：
//   custom = 本序号自己的文件；fallback = 仅序号 1 使用的无组名文件；default = 默认音效；
//   N≥2 没有自身文件直接默认，不借用序号 1；
//   此处保留实际查找来源供核对；面板只显示 custom，其余均显示本序号未设置文件，不跨序号占格；
// - 使用统计：红绿线 sampleIndex = N 的条数（红线也带样本属性）+ 行尾 customIndex = N 的非滑条物件数
//   （滑条行尾序号 ppy 不读，见 eventTable.sliderSampleExtrasIgnored）；
// - 无法按序号查到的文件（行尾文件名引用、ppy 查不到的名字）归入 others。

import type { BeatmapSampleSource, EditorBeatmapData, SampleSetName, TimingPointRow } from '../beatmap/types';
import type { EditorCommand } from '../history/commands';
import { sameSampleSource } from './compositeSamples';
import { BEATMAP_SAMPLE_NAMES, parseSampleFileKey, sampleFileKey, sampleLookupKeys, type BeatmapSampleName } from './beatmapSamples';

export const SAMPLE_GROUP_BANKS: readonly SampleSetName[] = ['normal', 'soft', 'drum'];

export interface SampleGroupCell {
  bank: SampleSetName;
  name: BeatmapSampleName;
  state: 'custom' | 'fallback' | 'default';
  /** 实际会播放的文件查找键（default → null）。 */
  key: string | null;
  source: BeatmapSampleSource | null;
}

export interface SampleFileEntry {
  key: string;
  source: Extract<BeatmapSampleSource, { kind: 'embedded' }> | (BeatmapSampleSource & { entryKey: string });
}

// 旧面板用 entryKey 显示非内嵌行。兼容字段只在展示副本上，格子和工程保留真实来源。
function fileEntry(key: string, source: BeatmapSampleSource): SampleFileEntry {
  if (source.kind === 'embedded' || source.kind === 'library') return { key, source };
  return { key, source: { ...source, entryKey: key + '.wav' } };
}

export interface StashedSampleEntry {
  id: string;
  groupIndex: number | null;
  originKey: string;
  source: BeatmapSampleSource;
}

export function appendStashedSample(
  list: readonly StashedSampleEntry[],
  entry: Omit<StashedSampleEntry, 'id'>,
  nextId: () => string,
): StashedSampleEntry[] {
  if (list.some(item => item.groupIndex === entry.groupIndex && sameSampleSource(item.source, entry.source))) {
    return list as StashedSampleEntry[];
  }
  return [...list, { ...entry, id: nextId(), source: structuredClone(entry.source) }];
}

export type StashUpdater = (list: StashedSampleEntry[]) => StashedSampleEntry[];

/** update 必须同步执行。一次历史事务中可能先暂存旧目标，再移除拖动项。 */
export function createSampleStashCommands(update: (updater: StashUpdater) => void, nextId: () => string) {
  function makeStashCommand(originKey: string, source: BeatmapSampleSource): EditorCommand {
    const entry = { originKey, groupIndex: parseSampleFileKey(originKey)?.index ?? null, source: structuredClone(source) };
    // 重做复用同一 ID，后续拖回命令才能找到这一行。
    let id: string | undefined;
    let inserted = false;
    return {
      label: '暂存谱面音效',
      do() {
        update(list => {
          const next = appendStashedSample(list, entry, () => id ??= nextId());
          inserted = next !== list;
          return next;
        });
      },
      undo() {
        if (inserted) update(list => list.filter(item => item.id !== id));
      },
    };
  }

  function makeRemovalCommand(matches: (entry: StashedSampleEntry) => boolean): EditorCommand {
    let removed: { entry: StashedSampleEntry; index: number }[] = [];
    return {
      label: '移除暂存音效',
      do() {
        removed = [];
        update(list => {
          const next = list.filter((entry, index) => {
            if (!matches(entry)) return true;
            removed.push({ entry, index });
            return false;
          });
          return removed.length ? next : list;
        });
      },
      undo() {
        if (!removed.length) return;
        // 只恢复本次删除的行，不能回滚用户随后手动清除的其他行。
        update(list => {
          const next = [...list];
          for (const { entry, index } of removed) {
            if (!next.some(item => item.id === entry.id)) next.splice(index, 0, entry);
          }
          return next;
        });
      },
    };
  }

  return {
    makeStashCommand,
    makeUnstashCommand: (entry: StashedSampleEntry) => makeRemovalCommand(item => item.id === entry.id),
    makeDismissMatchingStashCommand: (groupIndex: number | null, source: BeatmapSampleSource) =>
      makeRemovalCommand(item => item.groupIndex === groupIndex && sameSampleSource(item.source, source)),
  };
}

export interface SampleGroup {
  index: number;
  /** 子音效 × 组（name 主序，组次序 normal/soft/drum）。 */
  cells: SampleGroupCell[];
  /** 本序号自己的文件（键名序）。 */
  files: SampleFileEntry[];
  stashedFiles?: StashedSampleEntry[];
  usage: { timingPoints: number; objects: number };
}

export interface SampleGroupsView {
  groups: SampleGroup[];
  others: SampleFileEntry[];
  othersStashed?: StashedSampleEntry[];
}

export function buildSampleGroups(
  data: EditorBeatmapData,
  stashed: readonly StashedSampleEntry[] = [],
): SampleGroupsView {
  const files = data.sampleFiles;
  const indices = new Set<number>();
  const byIndex = new Map<number, SampleFileEntry[]>();
  const others: SampleFileEntry[] = [];
  for (const key of Object.keys(files).sort()) {
    const parsed = parseSampleFileKey(key);
    if (!parsed) {
      others.push(fileEntry(key, files[key]));
      continue;
    }
    indices.add(parsed.index);
    const list = byIndex.get(parsed.index) ?? [];
    list.push(fileEntry(key, files[key]));
    byIndex.set(parsed.index, list);
  }

  // 同组已挂回的来源（例如复制到另一格）无需重复展示。
  const stashedByIndex = new Map<number, StashedSampleEntry[]>();
  const othersStashed: StashedSampleEntry[] = [];
  for (const entry of stashed) {
    const index = entry.groupIndex;
    const mounted = index === null ? others : byIndex.get(index);
    if (mounted?.some(({ key }) => sameSampleSource(files[key], entry.source))) continue;
    if (index === null) {
      othersStashed.push(entry);
    } else if (index > 0) {
      indices.add(index);
      const list = stashedByIndex.get(index) ?? [];
      list.push(entry);
      stashedByIndex.set(index, list);
    }
  }

  const tpUsage = new Map<number, number>();
  for (const tp of data.timingPoints) {
    if (tp.sampleIndex > 0) tpUsage.set(tp.sampleIndex, (tpUsage.get(tp.sampleIndex) ?? 0) + 1);
  }
  const objUsage = new Map<number, number>();
  for (const o of data.hitObjects) {
    const idx = o.hitSample.customIndex;
    if (o.kind !== 'slider' && idx > 0) objUsage.set(idx, (objUsage.get(idx) ?? 0) + 1);
  }
  for (const i of [...tpUsage.keys(), ...objUsage.keys()]) indices.add(i);

  const groups = [...indices]
    .sort((a, b) => a - b)
    .map((index): SampleGroup => {
      const cells: SampleGroupCell[] = [];
      for (const name of BEATMAP_SAMPLE_NAMES) {
        for (const bank of SAMPLE_GROUP_BANKS) {
          const own = sampleFileKey(bank, name, index);
          const hit = sampleLookupKeys(bank, name, index).find((k) => files[k] !== undefined) ?? null;
          cells.push({ bank, name, state: hit === null ? 'default' : hit === own ? 'custom' : 'fallback', key: hit, source: hit === null ? null : files[hit] });
        }
      }
      return {
        index,
        cells,
        files: byIndex.get(index) ?? [],
        stashedFiles: stashedByIndex.get(index) ?? [],
        usage: { timingPoints: tpUsage.get(index) ?? 0, objects: objUsage.get(index) ?? 0 },
      };
    });

  return { groups, others, othersStashed };
}

/**
 * 找出删除指定红/绿线后不再被任何剩余时间点或非滑条物件引用的音效组绑定的 sampleFiles key。
 * 不包含按文件名直接引用的 others（parseSampleFileKey === null）。
 */
export function collectOrphanedSampleFileKeysAfterRemovingTimings(
  data: Pick<EditorBeatmapData, 'timingPoints' | 'hitObjects' | 'sampleFiles'>,
  removedRows: readonly TimingPointRow[],
): string[] {
  const removedIndices = new Set<number>();
  for (const row of removedRows) {
    if (row.sampleIndex > 0) removedIndices.add(row.sampleIndex);
  }
  if (removedIndices.size === 0) return [];

  const removedSet = new Set(removedRows);
  const stillReferenced = new Set<number>();
  for (const tp of data.timingPoints) {
    if (!removedSet.has(tp) && tp.sampleIndex > 0) stillReferenced.add(tp.sampleIndex);
  }
  for (const obj of data.hitObjects) {
    if (obj.kind !== 'slider' && obj.hitSample.customIndex > 0) {
      stillReferenced.add(obj.hitSample.customIndex);
    }
  }

  const orphanedIndices = new Set<number>();
  for (const idx of removedIndices) {
    if (!stillReferenced.has(idx)) orphanedIndices.add(idx);
  }
  if (orphanedIndices.size === 0) return [];

  const keys: string[] = [];
  for (const key of Object.keys(data.sampleFiles).sort()) {
    const parsed = parseSampleFileKey(key);
    if (parsed && orphanedIndices.has(parsed.index)) {
      keys.push(key);
    }
  }
  return keys;
}
