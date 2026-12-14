// 剪贴板纯逻辑：复制（深拷贝）、粘贴（时间整体平移到目标）、Ctrl+D 复制
// （ppy/stable 语义：复制到剪贴板 + 立即粘贴在「原组合末尾 + 1 拍量化」处）、
// stable 系统剪贴板文本（`mm:ss:ms (索引…) -`）。
// 粘贴/复制只产出新物件数组，入图走 history 命令（调用方负责事务与选择联动）。

import { computeCombo } from '../beatmap/combo';
import type { ControlPoints } from '../beatmap/controlPoints';
import type { ComboInfo, HitObject } from '../beatmap/types';
import { createObjectId } from '../objects/hitObject';

export interface ClipboardContent {
  /** 深拷贝，时间为原值。 */
  objects: HitObject[];
}

/** stable 时间戳：`mm:ss:ms`（毫秒 3 位）。 */
export function formatStableTimestamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms));
  const m = Math.floor(total / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const milli = total % 1000;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(milli).padStart(3, '0')}`;
}

/**
 * Formats the earliest selected time followed by one-based numbers within each combo.
 * Numbers follow chronological order (beatmap order for ties). Spinners contribute
 * to the timestamp but are skipped when numbering; empty number lists omit parentheses.
 */
export function serializeClipboardText(
  objects: readonly HitObject[],
  allObjects: readonly HitObject[],
  comboInfoOf?: (obj: HitObject) => ComboInfo | undefined,
): string {
  if (objects.length === 0) return '';
  const indexByObj = new Map<HitObject, number>();
  allObjects.forEach((obj, index) => indexByObj.set(obj, index));
  const ordered = [...objects].sort((a, b) =>
    (a.time - b.time) ||
    ((indexByObj.get(a) ?? Number.MAX_SAFE_INTEGER) - (indexByObj.get(b) ?? Number.MAX_SAFE_INTEGER)),
  );
  const minTime = ordered[0].time;
  const comboMap = comboInfoOf ? null : computeCombo(allObjects);
  const comboNumbers: number[] = [];
  for (const obj of ordered) {
    if (obj.kind === 'spinner') continue;
    const info = comboInfoOf ? comboInfoOf(obj) : comboMap?.get(obj);
    if (info) comboNumbers.push(info.indexInCurrentCombo + 1);
  }
  if (comboNumbers.length === 0) return `${formatStableTimestamp(minTime)} -`;
  return `${formatStableTimestamp(minTime)} (${comboNumbers.join(',')}) -`;
}

/** 复制：深拷贝，之后对原物件的任何改动不影响剪贴板。 */
export function copyObjects(objects: readonly HitObject[]): ClipboardContent {
  return { objects: objects.map((o) => structuredClone(o)) };
}

/** 时间整体平移 + 新 id（spinner 的 endTime 一并顺延；位置不动）。 */
function cloneWithTimeOffset(objects: readonly HitObject[], offset: number): HitObject[] {
  return objects.map((o) => {
    const copy = structuredClone(o);
    copy.id = createObjectId();
    copy.time = o.time + offset;
    if (copy.kind === 'spinner' && o.kind === 'spinner') copy.endTime = o.endTime + offset;
    return copy;
  });
}

/** 粘贴：min(剪贴板 time) 对齐到 targetTime（= snapTime(播放头)，由调用方算好）。 */
export function pasteObjects(content: ClipboardContent, targetTime: number): HitObject[] {
  if (content.objects.length === 0) return [];
  const minTime = Math.min(...content.objects.map((o) => o.time));
  return cloneWithTimeOffset(content.objects, targetTime - minTime);
}

/**
 * Ctrl+D 复制（ppy Editor.Clone → Copy+Paste，stable 语义）：
 * 目标 = snapTime(max(选中 time) + 1 拍)（量化到拍网格），相对间隔不变。
 */
export function duplicateObjects(
  objects: readonly HitObject[],
  controlPoints: ControlPoints,
  divisor: number,
): HitObject[] {
  if (objects.length === 0) return [];
  const minTime = Math.min(...objects.map((o) => o.time));
  const maxTime = Math.max(...objects.map((o) => o.time));
  const beatLength = controlPoints.timingPointAt(maxTime).beatLength;
  const target = controlPoints.snapTime(maxTime + beatLength, divisor);
  return cloneWithTimeOffset(objects, target - minTime);
}
