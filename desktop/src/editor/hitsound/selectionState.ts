// Hitsound 面板的选择状态汇总（2026-10-08 ppy 对齐）：对应 lazer
// HitObjectComposer.SelectionState.UpdateTernaryStates——遍历选中物件的全部样本组
// （enumerateAllSamples：本体 Samples + 滑条每个 NodeSamples），按三态汇总：
// - SampleSet（normal 侧，HIT_NORMAL 的 bank）：全部组一致 → 该值，否则不一致；
// - Additions（附加侧）：只看带 addition 的组（lazer：选择里没有 addition 时不改附加组
//   状态；本模型无「上次状态」，退回看全部组）；
// - Whistle/Finish/Clap：全部组都有 → all，都没有 → none，否则 some。
// 继承（.osu 0）显示为 auto：normal 侧 = 跟随红/绿线，附加侧 = 跟随 normal 侧（EditorAutoBank）。

import type { HitSoundFlags, SampleBankPair, SampleSetName } from '../beatmap/types';

/**
 * 能承载音效的对象（物件 / 放置默认值 / 聚焦的滑条节点）；只读 bank 对（HitSample 是其超集）。
 * 滑条额外带节点 edgeSounds/edgeSets。
 */
export interface SoundCarrier {
  hitSound: HitSoundFlags;
  hitSample: SampleBankPair;
  edgeSounds?: readonly (HitSoundFlags | undefined)[];
  edgeSets?: readonly (SampleBankPair | undefined)[];
}

/** '' = 选中物件不一致（lazer TernaryState.Indeterminate）。 */
export type BankDisplay = SampleSetName | 'auto' | '';
export type AdditionDisplay = 'all' | 'some' | 'none';

const NO_FLAGS: HitSoundFlags = { whistle: false, finish: false, clap: false };

interface SampleGroup {
  flags: HitSoundFlags;
  banks: SampleBankPair;
}

/** lazer enumerateAllSamples：本体 + 每个节点（节点缺 edgeSets 时随本体 bank，与事件表同源）。 */
function sampleGroups(o: SoundCarrier): SampleGroup[] {
  const groups: SampleGroup[] = [{ flags: o.hitSound, banks: o.hitSample }];
  const n = Math.max(o.edgeSounds?.length ?? 0, o.edgeSets?.length ?? 0);
  for (let i = 0; i < n; i++) {
    groups.push({ flags: o.edgeSounds?.[i] ?? NO_FLAGS, banks: o.edgeSets?.[i] ?? o.hitSample });
  }
  return groups;
}

function bankOf(banks: SampleBankPair, side: 'normal' | 'addition'): SampleSetName | 'auto' {
  return side === 'normal'
    ? banks.normalSetInherit
      ? 'auto'
      : banks.normalSet
    : banks.additionSetInherit
      ? 'auto'
      : banks.additionSet;
}

const hasAnyAddition = (f: HitSoundFlags) => f.whistle || f.finish || f.clap;

/** SampleSet / Additions 下拉显示值。空选择 → ''（调用方传放置默认值兜底）。 */
export function selectionBankState(objects: readonly SoundCarrier[], side: 'normal' | 'addition'): BankDisplay {
  let groups = objects.flatMap(sampleGroups);
  if (side === 'addition') {
    const withAdditions = groups.filter((g) => hasAnyAddition(g.flags));
    if (withAdditions.length > 0) groups = withAdditions;
  }
  if (groups.length === 0) return '';
  const first = bankOf(groups[0].banks, side);
  return groups.every((g) => bankOf(g.banks, side) === first) ? first : '';
}

/** Whistle/Finish/Clap 三态（滑条 = 本体 + 全部节点）。 */
export function selectionAdditionState(objects: readonly SoundCarrier[], flag: keyof HitSoundFlags): AdditionDisplay {
  const groups = objects.flatMap(sampleGroups);
  const count = groups.filter((g) => g.flags[flag]).length;
  if (groups.length > 0 && count === groups.length) return 'all';
  return count === 0 ? 'none' : 'some';
}
