// 谱面音效组面板的数据（2026-10-08 自定义音效重做 阶段 2）：纯函数，可单测。
//
// - 分组 = 有文件的序号 ∪ 被绿线 / 物件使用的序号（序号 0 = 只用默认，不列）；升序；
// - 每组格子 = 子音效（BEATMAP_SAMPLE_NAMES）× 组（normal/soft/drum），按独立序号查找
//   （beatmapSamples.sampleLookupKeys）给出该序号实际会播放的来源：
//   custom = 本序号自己的文件；fallback = 仅序号 1 使用的无组名文件；default = 默认音效；
//   N≥2 没有自身文件直接默认，不借用序号 1；
//   此处保留实际查找来源供核对；面板只显示 custom，其余均显示本序号未设置文件，不跨序号占格；
// - 使用统计：红绿线 sampleIndex = N 的条数（红线也带样本属性）+ 行尾 customIndex = N 的非滑条物件数
//   （滑条行尾序号 ppy 不读，见 eventTable.sliderSampleExtrasIgnored）；
// - 无法按序号查到的文件（行尾文件名引用、ppy 查不到的名字）归入 others。

import type { BeatmapSampleSource, EditorBeatmapData, SampleSetName, TimingPointRow } from '../beatmap/types';
import { BEATMAP_SAMPLE_NAMES, parseSampleFileKey, sampleFileKey, sampleLookupKeys, type BeatmapSampleName } from './beatmapSamples';

export const SAMPLE_GROUP_BANKS: readonly SampleSetName[] = ['normal', 'soft', 'drum'];

export interface SampleGroupCell {
  bank: SampleSetName;
  name: BeatmapSampleName;
  state: 'custom' | 'fallback' | 'default';
  /** 实际会播放的文件查找键（default → null）。 */
  key: string | null;
}

export interface SampleFileEntry {
  key: string;
  source: BeatmapSampleSource;
}

export interface SampleGroup {
  index: number;
  /** 子音效 × 组（name 主序，组次序 normal/soft/drum）。 */
  cells: SampleGroupCell[];
  /** 本序号自己的文件（键名序）。 */
  files: SampleFileEntry[];
  usage: { timingPoints: number; objects: number };
}

export interface SampleGroupsView {
  groups: SampleGroup[];
  others: SampleFileEntry[];
}

export function buildSampleGroups(data: EditorBeatmapData): SampleGroupsView {
  const files = data.sampleFiles;
  const indices = new Set<number>();
  const byIndex = new Map<number, SampleFileEntry[]>();
  const others: SampleFileEntry[] = [];
  for (const key of Object.keys(files).sort()) {
    const parsed = parseSampleFileKey(key);
    if (!parsed) {
      others.push({ key, source: files[key] });
      continue;
    }
    indices.add(parsed.index);
    const list = byIndex.get(parsed.index) ?? [];
    list.push({ key, source: files[key] });
    byIndex.set(parsed.index, list);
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
          cells.push({ bank, name, state: hit === null ? 'default' : hit === own ? 'custom' : 'fallback', key: hit });
        }
      }
      return {
        index,
        cells,
        files: byIndex.get(index) ?? [],
        usage: { timingPoints: tpUsage.get(index) ?? 0, objects: objUsage.get(index) ?? 0 },
      };
    });

  return { groups, others };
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
