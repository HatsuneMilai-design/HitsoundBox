// combo 编号与颜色规则，复刻 ppy OsuHitObject.UpdateComboInformation：
// 首个物件与紧跟 spinner 的物件强制 newCombo；spinner 永不开启新 combo；
// newCombo 时 comboIndex++、comboIndexWithOffsets += comboOffset+1，上一物件标记 lastInCombo；
// 颜色 = comboIndexWithOffsets % 颜色数。

import type { ComboInfo, HitObject } from './types';

/**
 * 默认四色（2026-10-08 扁平皮肤：站点色系——粉 #ff66ab / 翡翠 #34d399 / 紫 #a78bfa / 琥珀 #ffc44d；
 * 避开选中蓝 #4da3ff）。**谱面自带 [Colours] 不用于显示**（用户定：屏蔽谱面物件颜色；数据原样保留、导出写回）。
 */
export const DEFAULT_COMBO_COLOURS: [number, number, number][] = [
  [255, 102, 171],
  [52, 211, 153],
  [167, 139, 250],
  [255, 196, 77],
];

/**
 * 全量重算所有物件的 combo 派生信息（O(n)，编辑后整体重算）。
 * 返回以物件引用为键的旁路表。
 */
export function computeCombo(objects: readonly HitObject[]): Map<HitObject, ComboInfo> {
  const result = new Map<HitObject, ComboInfo>();
  let prev: HitObject | null = null;
  let prevInfo: ComboInfo | null = null;

  for (const obj of objects) {
    let comboIndex = prevInfo?.comboIndex ?? 0;
    let comboIndexWithOffsets = prevInfo?.comboIndexWithOffsets ?? 0;
    let indexInCurrentCombo = (prevInfo?.indexInCurrentCombo ?? -1) + 1;

    if (obj.kind !== 'spinner' && (obj.newCombo || prev === null || prev.kind === 'spinner')) {
      indexInCurrentCombo = 0;
      comboIndex++;
      comboIndexWithOffsets += obj.comboOffset + 1;
      if (prevInfo) prevInfo.lastInCombo = true;
    }

    const info: ComboInfo = { comboIndex, comboIndexWithOffsets, indexInCurrentCombo, lastInCombo: false };
    result.set(obj, info);
    prev = obj;
    prevInfo = info;
  }

  return result;
}

/** combo 颜色：comboIndexWithOffsets 对颜色数取模；无配置用默认 4 色。 */
export function comboColourOf(
  info: ComboInfo,
  colours: readonly [number, number, number][],
): [number, number, number] {
  const palette = colours.length > 0 ? colours : DEFAULT_COMBO_COLOURS;
  return palette[info.comboIndexWithOffsets % palette.length];
}
