import { collectLibraryEntryKeys } from './compositeSamples';
// 音效库绑定助手（Phase 7，EDITOR_MIGRATION_PLAN §F.3/F.4）。
// 纯函数：从谱面数据反查 entryKey 引用（「已绑定 N 物件」徽记）、扫描缺失引用
// （exists 注入，驱动 HitsoundPanel 缺失清单）、构造重绑命令批（一步 undo）。
// 2026-10-08：旧编辑器「自定义样本槽」废弃，改为谱面音效文件表（data.sampleFiles）
// 中来源为音效库条目的文件（kind = library）。

import type { EditorBeatmapData, HitObject, SampleRef } from '../beatmap/types';
import type { ExistsResult } from '@/lib/sounds/soundLibraryService';
import type { EditorCommand } from '../history/commands';
import { SetHitSampleCommand, SetSampleFileCommand } from '../history/commands';

export interface MissingRefInfo {
  entryKey: string;
  /** 直接引用该条目的物件数（物件级 sampleRef）。 */
  objects: number;
  /** 来源为该条目的谱面音效文件查找键（如 soft-hitclap2）。 */
  files: string[];
}

/**
 * 物件的有效库引用（物件级 sampleRef）。
 * 滑条 → 无（2026-10-08 ppy 对齐：滑条行尾 customIndex / 文件名不读，见 eventTable）。
 */
function effectiveRef(obj: HitObject): SampleRef | null {
  if (obj.kind === 'slider') return null;
  return obj.hitSample.sampleRef ?? null;
}

/** 谱面音效文件表中来源为音效库条目的 [查找键, entryKey]。 */
function libraryFiles(data: EditorBeatmapData): [string, string][] {
  const out: [string, string][] = [];
  for (const [key, source] of Object.entries(data.sampleFiles)) {
    for (const entryKey of new Set(collectLibraryEntryKeys(source))) out.push([key, entryKey]);
  }
  return out;
}

/** entryKey → 绑定物件数（物件级直接引用）。 */
export function buildBindingUsageIndex(data: EditorBeatmapData): Map<string, number> {
  const index = new Map<string, number>();
  for (const o of data.hitObjects) {
    const ref = effectiveRef(o);
    if (ref) index.set(ref.entryKey, (index.get(ref.entryKey) ?? 0) + 1);
  }
  return index;
}

/** 谱面内全部去重后的引用 entryKey（物件 + 音效库来源的谱面音效文件；预热 exists 判定用）。 */
export function collectReferencedEntryKeys(data: EditorBeatmapData): string[] {
  const keys = new Set<string>();
  for (const o of data.hitObjects) {
    if (o.hitSample.sampleRef) keys.add(o.hitSample.sampleRef.entryKey);
  }
  for (const [, entryKey] of libraryFiles(data)) keys.add(entryKey);
  return [...keys];
}

/**
 * 缺失引用清单：仅收录 exists 判定为 'no' 的引用（'unknown' 目录未加载，不误判）。
 * 物件引用与谱面音效文件引用合并到同一条目。
 */
export function findMissingRefs(
  data: EditorBeatmapData,
  exists: (entryKey: string) => ExistsResult,
): MissingRefInfo[] {
  const byKey = new Map<string, MissingRefInfo>();
  const entry = (key: string): MissingRefInfo => {
    let info = byKey.get(key);
    if (!info) {
      info = { entryKey: key, objects: 0, files: [] };
      byKey.set(key, info);
    }
    return info;
  };
  for (const o of data.hitObjects) {
    const ref = effectiveRef(o);
    if (ref && exists(ref.entryKey) === 'no') entry(ref.entryKey).objects++;
  }
  for (const [fileKey, entryKey] of libraryFiles(data)) {
    if (exists(entryKey) === 'no') entry(entryKey).files.push(fileKey);
  }
  return [...byKey.values()];
}

/**
 * 重绑命令批：把对 oldKey 的全部引用（物件级 sampleRef + 谱面音效文件）改写为 to。
 * 调用方包 history.begin/end 折叠为一步 undo。无匹配引用 → 空数组。
 */
export function buildRebindCommands(
  data: EditorBeatmapData,
  oldKey: string,
  to: SampleRef,
): EditorCommand[] {
  const cmds: EditorCommand[] = [];
  for (const o of data.hitObjects) {
    if (o.hitSample.sampleRef?.entryKey === oldKey) {
      cmds.push(new SetHitSampleCommand(o.id, o.hitSample, { ...o.hitSample, sampleRef: { ...to } }));
    }
  }
  for (const [fileKey, source] of Object.entries(data.sampleFiles)) {
    if (!collectLibraryEntryKeys(source).includes(oldKey)) continue;
    const next = source.kind === 'composite' ? {
      ...source,
      layers: source.layers.map(layer => layer.kind === 'library' && layer.entryKey === oldKey ? { ...to } : layer),
    } : { ...to };
    cmds.push(new SetSampleFileCommand(fileKey, source, next));
  }
  return cmds;
}
