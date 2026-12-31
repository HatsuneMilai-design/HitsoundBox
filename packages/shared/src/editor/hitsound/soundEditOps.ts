// 音效编辑共享操作（Sound Editor Phase 3）：把 EditorView 组件内的批量音效编辑
// 逻辑抽成可单测纯函数。每个 op 返回命令数组；调用方经 applyOpsAsTransaction
// （或自行 history.begin/end）折叠为一步 undo。
//
// 语义与 EditorView 既有实现对齐：
// - applyBankScope：doSetBank 的 apply 原样抽出（显式设 bank 清除对应 inherit 标记）；
//   applyBankAuto：面板 Auto（置 inherit 标记，跟随红/绿线音效组）。
// - toggleAdditionOps：ppy/lazer 全缴语义——选中物件全部已开 → 全关，否则全开
//   （旧 EditorView 逐物件 XOR 仅在混合状态多选时与此不同；单选/统一状态完全一致）。
// - 物件级 ops 只动物件级 hitSound/hitSample；Phase 7 新增节点级 ops
//   （toggleNodeFlagOps / setNodeBankOps，§二十二逐节点编辑；applyNodeToAllNodesOps 随部位卡
//   「⇉ 应用到所有节点」于 2026-10-08 删除），
//   走 SetSliderEdge* 命令，与物件级互不干扰。
// - 无选中 → 写放置默认值的逻辑留在调用方（ops 对空数组返回空数组）。
// 2026-10-07：setVolumeOps / setCustomIndexOps / clampVolume 随面板音量/自定义槽区删除。
// 2026-10-08 ppy 对齐（lazer HitObjectComposer.SelectionState / SamplePointPiece）：
// - 面板 SampleSet = scope normal（lazer SetSampleBank 只改 HIT_NORMAL，附加组 Auto 自动跟随、
//   显式附加组不动）；Auto 同理只置对应一侧继承（AutoScope 'normal' | 'addition'）。
//   scope both（两侧同设）不再由 UI 使用，保留为数据层 op。
// - W/E/R 目标值对整个选择统一判定，滑条计本体 + 全部节点（lazer hasRelevantSample）。

import type { HitObject, HitSample, HitSoundFlags, SampleBankPair, SampleRef, SampleSetName, Slider } from '../beatmap/types';
import { selectionAdditionState } from './selectionState';
import {
  SetHitSampleCommand,
  SetHitSoundCommand,
  SetSliderEdgeSetsCommand,
  SetSliderEdgeSoundCommand,
  type EditorCommand,
} from '../history/commands';
import type { EditorHistory } from '../history/history';

/** bank 作用域：normal = 面板 SampleSet / Shift+W/E/R；addition = 附加组；both = 两侧同设（数据层 op）。 */
export type BankScope = 'both' | 'addition' | 'normal';
/** Auto（继承）作用域：normal = SampleSet Auto；addition = Additions Auto；both = 两侧（数据层 op）。 */
export type AutoScope = 'both' | 'addition' | 'normal';

/**
 * 显式设 bank（清除对应 inherit 标记；0=inherit 仅在未显式设置时成立）。
 * 与 EditorView doSetBank 的 apply 逐字段等价。
 */
export function applyBankScope(sample: HitSample, scope: BankScope, bank: SampleSetName): HitSample {
  return scope === 'both'
    ? { ...sample, normalSet: bank, additionSet: bank, normalSetInherit: undefined, additionSetInherit: undefined }
    : scope === 'addition'
      ? { ...sample, additionSet: bank, additionSetInherit: undefined }
      : { ...sample, normalSet: bank, normalSetInherit: undefined };
}

/** 批量设 bank：每个物件一条 SetHitSampleCommand。 */
export function setBankOps(
  objects: readonly HitObject[],
  scope: BankScope,
  bank: SampleSetName,
): EditorCommand[] {
  return objects.map((o) => new SetHitSampleCommand(o.id, o.hitSample, applyBankScope(o.hitSample, scope, bank)));
}

/**
 * 面板「Auto」（.osu 0 语义）：置 inherit 标记——normalSetInherit = 跟随控制点（红/绿线）
 * 音效组；additionSetInherit = 跟随 normal 侧（normal 也继承时同跟随控制点）。
 * 已存 bank 值保留（显式再设 bank 时覆盖并清除标记）。
 */
export function applyBankAuto(sample: HitSample, scope: AutoScope): HitSample {
  return applyPairAuto(sample, scope);
}

/** 批量设 Auto：每个物件一条 SetHitSampleCommand。 */
export function setBankAutoOps(objects: readonly HitObject[], scope: AutoScope): EditorCommand[] {
  return objects.map((o) => new SetHitSampleCommand(o.id, o.hitSample, applyBankAuto(o.hitSample, scope)));
}

function applyPairAuto<T extends SampleBankPair>(pair: T, scope: AutoScope): T {
  return scope === 'both'
    ? { ...pair, normalSetInherit: true, additionSetInherit: true }
    : scope === 'addition'
      ? { ...pair, additionSetInherit: true }
      : { ...pair, normalSetInherit: true };
}

/**
 * toggle 目标值（ppy/lazer 全缴语义，对整个选择统一判定）：选中物件的全部样本组
 * （滑条 = 本体 + 全部节点）都已开 → false（全关），否则 true（全开）。
 * 空选择 → false（不产生命令）。供调用方挑选试听样本（与命令生成读取同一判定）。
 */
export function toggleAdditionTarget(objects: readonly HitObject[], flag: keyof HitSoundFlags): boolean {
  return objects.length > 0 && selectionAdditionState(objects, flag) !== 'all';
}

/** 批量把 addition flag 置为 to：每个物件一条 SetHitSoundCommand（只动物件本体）。 */
export function setAdditionOps(objects: readonly HitObject[], flag: keyof HitSoundFlags, to: boolean): EditorCommand[] {
  return objects.map((o) => new SetHitSoundCommand(o.id, o.hitSound, { ...o.hitSound, [flag]: to }));
}

/** 批量切换 addition flag：目标值全批一致（toggleAdditionTarget）。 */
export function toggleAdditionOps(objects: readonly HitObject[], flag: keyof HitSoundFlags): EditorCommand[] {
  return setAdditionOps(objects, flag, toggleAdditionTarget(objects, flag));
}

/** 批量绑定音效库条目（§十九 Replace 核心：写 sampleRef；ref 逐物件拷贝，互不影响）。 */
export function bindSampleRefOps(objects: readonly HitObject[], ref: SampleRef): EditorCommand[] {
  return objects.map((o) => new SetHitSampleCommand(o.id, o.hitSample, { ...o.hitSample, sampleRef: { ...ref } }));
}

// ---- 整滑条统一音效（2026-10-07 用户定：全选滑条无部位聚焦时，
// W/E/R、bank、Auto 同时覆盖所有节点 + 对象级同步）----

/** 整滑条统一 flag 目标值（ppy 全缴的滑条版）：本体 + 全部节点已开 → false（全关），否则 true（全开）。 */
export function uniformSliderFlagTarget(slider: Slider, flag: keyof HitSoundFlags): boolean {
  return toggleAdditionTarget([slider], flag);
}

/** 整滑条统一 flag：对象级同步（序列化双写一致）+ 逐节点同值覆盖（已同值节点不出命令）。 */
export function uniformSliderFlagOps(slider: Slider, flag: keyof HitSoundFlags, to: boolean): EditorCommand[] {
  const cmds: EditorCommand[] = [new SetHitSoundCommand(slider.id, slider.hitSound, { ...slider.hitSound, [flag]: to })];
  for (let i = 0; i < slider.edgeSounds.length; i++) {
    const cur = slider.edgeSounds[i];
    if (!cur || cur[flag] === to) continue;
    cmds.push(new SetSliderEdgeSoundCommand(slider.id, i, cur, { ...cur, [flag]: to }));
  }
  return cmds;
}

/** 整滑条统一 bank：对象级同步 + 逐节点 edgeSets 覆盖（显式设 bank 清 inherit；已同值节点不出命令）。 */
export function uniformSliderBankOps(slider: Slider, scope: BankScope, bank: SampleSetName): EditorCommand[] {
  const cmds: EditorCommand[] = [
    new SetHitSampleCommand(slider.id, slider.hitSample, applyBankScope(slider.hitSample, scope, bank)),
  ];
  for (let i = 0; i < slider.edgeSets.length; i++) {
    const cur = slider.edgeSets[i];
    if (!cur) continue;
    const next = applyEdgeBankScope(cur, scope, bank);
    if (!sameBankPair(cur, next)) cmds.push(new SetSliderEdgeSetsCommand(slider.id, i, cur, next));
  }
  return cmds;
}

/** 整滑条统一 Auto：对象级同步 + 逐节点置 inherit 标记（已同态节点不出命令）。 */
export function uniformSliderBankAutoOps(slider: Slider, scope: AutoScope): EditorCommand[] {
  const cmds: EditorCommand[] = [
    new SetHitSampleCommand(slider.id, slider.hitSample, applyBankAuto(slider.hitSample, scope)),
  ];
  for (let i = 0; i < slider.edgeSets.length; i++) {
    const cur = slider.edgeSets[i];
    if (!cur) continue;
    const next = applyPairAuto(cur, scope);
    if (!sameBankPair(cur, next)) cmds.push(new SetSliderEdgeSetsCommand(slider.id, i, cur, next));
  }
  return cmds;
}

/**
 * 身子聚焦 W（2026-10-07 用户定）：只切滑条本体 hitSound.whistle（= sliderwhistle 循环开关，
 * ppy CreateSlidingSamples 读本体 Samples）；finish/clap 原样、节点 edgeSounds 不出命令。
 */
export function toggleBodyWhistleOps(slider: Slider): EditorCommand[] {
  return [new SetHitSoundCommand(slider.id, slider.hitSound, { ...slider.hitSound, whistle: !slider.hitSound.whistle })];
}

// ---- 滑条节点级 ops（Phase 7，§二十二逐节点编辑；全部走 SetSliderEdge* 命令）----

/**
 * 节点级 bank 设置（edgeSets 元素 = SampleBankPair）：镜像物件级 applyBankScope
 * 语义——显式设 bank 清除对应侧 inherit 标记，未动侧（含 inherit 标记）保留。
 */
export function applyEdgeBankScope(sets: SampleBankPair, scope: BankScope, bank: SampleSetName): SampleBankPair {
  return scope === 'both'
    ? { ...sets, normalSet: bank, additionSet: bank, normalSetInherit: undefined, additionSetInherit: undefined }
    : scope === 'addition'
      ? { ...sets, additionSet: bank, additionSetInherit: undefined }
      : { ...sets, normalSet: bank, normalSetInherit: undefined };
}

/** 单节点 addition flag 切换（XOR）；越界 → 空批。 */
export function toggleNodeFlagOps(slider: Slider, nodeIndex: number, flag: keyof HitSoundFlags): EditorCommand[] {
  const cur = slider.edgeSounds[nodeIndex];
  if (!cur) return [];
  return [new SetSliderEdgeSoundCommand(slider.id, nodeIndex, cur, { ...cur, [flag]: !cur[flag] })];
}

/** 多节点 addition flag 统一置值（2026-10-07 重合位置集合编辑；越界节点跳过；已同值不出命令）。 */
export function setNodeFlagOps(slider: Slider, nodeIndices: readonly number[], flag: keyof HitSoundFlags, to: boolean): EditorCommand[] {
  const cmds: EditorCommand[] = [];
  for (const i of nodeIndices) {
    const cur = slider.edgeSounds[i];
    if (!cur || cur[flag] === to) continue;
    cmds.push(new SetSliderEdgeSoundCommand(slider.id, i, cur, { ...cur, [flag]: to }));
  }
  return cmds;
}

/** 多节点 bank 统一设置（scope 同物件级；越界节点跳过；已同态不出命令）。 */
export function setNodesBankOps(slider: Slider, nodeIndices: readonly number[], scope: BankScope, bank: SampleSetName): EditorCommand[] {
  const cmds: EditorCommand[] = [];
  for (const i of nodeIndices) {
    const cur = slider.edgeSets[i];
    if (!cur) continue;
    const next = applyEdgeBankScope(cur, scope, bank);
    if (!sameBankPair(cur, next)) cmds.push(new SetSliderEdgeSetsCommand(slider.id, i, cur, next));
  }
  return cmds;
}

/**
 * 多节点 Auto（继承）：scope normal = 节点 normal 侧跟随该节点时间的红/绿线；
 * addition = 节点附加组跟随节点 normal 侧（lazer SamplePointPiece.setAdditionBank(auto)）。
 * 越界节点跳过；已同态不出命令。
 */
export function setNodesBankAutoOps(slider: Slider, nodeIndices: readonly number[], scope: AutoScope): EditorCommand[] {
  const cmds: EditorCommand[] = [];
  for (const i of nodeIndices) {
    const cur = slider.edgeSets[i];
    if (!cur) continue;
    const next = applyPairAuto(cur, scope);
    if (!sameBankPair(cur, next)) cmds.push(new SetSliderEdgeSetsCommand(slider.id, i, cur, next));
  }
  return cmds;
}

/** 单节点 bank 设置（scope 同物件级：normal = SampleSet / addition = 附加组 / both = 两侧）；越界 → 空批。 */
export function setNodeBankOps(slider: Slider, nodeIndex: number, scope: BankScope, bank: SampleSetName): EditorCommand[] {
  const cur = slider.edgeSets[nodeIndex];
  if (!cur) return [];
  return [new SetSliderEdgeSetsCommand(slider.id, nodeIndex, cur, applyEdgeBankScope(cur, scope, bank))];
}

function sameBankPair(a: SampleBankPair, b: SampleBankPair): boolean {
  return (
    a.normalSet === b.normalSet &&
    a.additionSet === b.additionSet &&
    a.normalSetInherit === b.normalSetInherit &&
    a.additionSetInherit === b.additionSetInherit
  );
}

/** 调用方一站式事务：命令批折叠为一步 undo（空批不产生 undo 步）。 */
export function applyOpsAsTransaction(history: EditorHistory, label: string, ops: readonly EditorCommand[]): void {
  history.begin(label);
  history.executeBatch(ops);
  history.end();
}
