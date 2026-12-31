import { CommandGroup } from '../history/commands';
// 右键快速加音效（2026-10-08 用户定，取代右键删除物件）：没选中物件时在 Hitsound 面板设好的
// 「放置默认值」同时就是右键预设；开关在「功能」菜单（默认关）。
// - 右键单击物件 / 按住右键框选 → 预设**覆盖**到物件：Whistle/Finish/Clap 整组换成预设，
//   SampleSet / Additions 换成预设（Auto = 置继承标记）；音量 / 序号 / 自定义音效引用不动。
// - 滑条：点到头 / 折返 / 尾 = 只改该节点（Playfield 上位置重合的节点一起改，与部位聚焦同源）；
//   点身子 = 整条（本体 + 全部节点）；框选 = 整条。
// - 再次右键同一物件 / 节点（含重叠框选）恢复覆盖前的音效；恢复状态同命令一起撤销 / 重做。
//   其它入口改过 bank / flag 后以当前值为新基线，音量 / 序号 / 自定义音效引用不回退。
// - 未覆盖且已与预设一致的部分不出命令（全部一致 → 空批，不留撤销步）。
// - 2026-10-08 用户要求：右键单击 / 框选到的物件同时被选中（替换原选择，由手势采集层写选择）；
//   单击滑条节点还聚焦这些节点（quickHitsoundFocus），面板直接显示刚改的部分。
// 纯函数零 DOM，可单测；手势采集在 playfield/interaction.ts 与 timeline/TimelineCanvas.ts。

import type { HitObject, HitSoundFlags, SampleBankPair, SampleSetName, Slider } from '../beatmap/types';
import {
  SetHitSampleCommand,
  SetHitSoundCommand,
  SetSliderEdgeSetsCommand,
  SetSliderEdgeSoundCommand,
  type EditorCommand,
} from '../history/commands';
import { partToNodeIndex, type PartHit } from '../playfield/sliderParts';
import type { PartFocus } from './nodeFocus';

/** 右键预设（= 无选中时面板编辑的放置默认值；只读 bank 对，HitSample 是其超集）。 */
export interface QuickHitsoundPreset {
  hitSound: HitSoundFlags;
  hitSample: SampleBankPair;
}

/** 右键手势：单击命中的部位 / 框选到的物件。 */
export type QuickHitsoundGesture = { kind: 'part'; hit: PartHit } | { kind: 'box'; objectIds: readonly string[] };

/** 覆盖目标：nodeIndices 缺省 = 整个物件（滑条 = 本体 + 全部节点）。 */
export interface QuickHitsoundTarget {
  object: HitObject;
  nodeIndices?: number[];
}

/** bank 对换成预设：显式 bank 清继承标记；预设 Auto = 置继承标记（已存 bank 值保留，同 applyBankAuto）。 */
export function applyPresetBanks<T extends SampleBankPair>(pair: T, preset: SampleBankPair): T {
  const next: T = { ...pair };
  if (preset.normalSetInherit) next.normalSetInherit = true;
  else {
    next.normalSet = preset.normalSet;
    next.normalSetInherit = undefined;
  }
  if (preset.additionSetInherit) next.additionSetInherit = true;
  else {
    next.additionSet = preset.additionSet;
    next.additionSetInherit = undefined;
  }
  return next;
}

const sameFlags = (a: HitSoundFlags, b: HitSoundFlags) => a.whistle === b.whistle && a.finish === b.finish && a.clap === b.clap;

const sameBanks = (a: SampleBankPair, b: SampleBankPair) =>
  a.normalSet === b.normalSet &&
  a.additionSet === b.additionSet &&
  !!a.normalSetInherit === !!b.normalSetInherit &&
  !!a.additionSetInherit === !!b.additionSetInherit;

/** 预设覆盖命令（调用方经 applyOpsAsTransaction 折叠为一步撤销）。 */
export function quickHitsoundOps(targets: readonly QuickHitsoundTarget[], preset: QuickHitsoundPreset): EditorCommand[] {
  const flags = preset.hitSound;
  const cmds: EditorCommand[] = [];
  const pushNode = (s: Slider, i: number) => {
    const sound = s.edgeSounds[i];
    if (sound && !sameFlags(sound, flags)) cmds.push(new SetSliderEdgeSoundCommand(s.id, i, sound, { ...flags }));
    const sets = s.edgeSets[i];
    if (sets) {
      const next = applyPresetBanks(sets, preset.hitSample);
      if (!sameBanks(sets, next)) cmds.push(new SetSliderEdgeSetsCommand(s.id, i, sets, next));
    }
  };
  for (const { object: o, nodeIndices } of targets) {
    if (o.kind === 'slider' && nodeIndices) {
      for (const i of nodeIndices) pushNode(o, i);
      continue;
    }
    if (!sameFlags(o.hitSound, flags)) cmds.push(new SetHitSoundCommand(o.id, o.hitSound, { ...flags }));
    const sample = applyPresetBanks(o.hitSample, preset.hitSample);
    if (!sameBanks(o.hitSample, sample)) cmds.push(new SetHitSampleCommand(o.id, o.hitSample, sample));
    if (o.kind === 'slider') {
      for (let i = 0; i < Math.max(o.edgeSounds.length, o.edgeSets.length); i++) pushNode(o, i);
    }
  }
  return cmds;
}

/** 一个独立的音效位置：物件本体或滑条节点。整选与节点点击共用同一个键。 */
interface SoundPart {
  object: HitObject;
  nodeIndex: number | null;
  flags?: HitSoundFlags;
  banks?: SampleBankPair;
}

interface SoundPartSnapshot {
  flags?: HitSoundFlags;
  banks?: SampleBankPair;
}

interface QuickHitsoundOverride {
  original: SoundPartSnapshot;
  applied: SoundPartSnapshot;
}

function copyBanks(pair: SampleBankPair): SampleBankPair {
  const copy: SampleBankPair = { normalSet: pair.normalSet, additionSet: pair.additionSet };
  if ('normalSetInherit' in pair) copy.normalSetInherit = pair.normalSetInherit;
  if ('additionSetInherit' in pair) copy.additionSetInherit = pair.additionSetInherit;
  return copy;
}

function snapshotPart(part: SoundPart): SoundPartSnapshot {
  return { flags: part.flags && { ...part.flags }, banks: part.banks && copyBanks(part.banks) };
}

function matchesSnapshot(part: SoundPart, snapshot: SoundPartSnapshot): boolean {
  return (
    (!part.flags && !snapshot.flags || !!part.flags && !!snapshot.flags && sameFlags(part.flags, snapshot.flags)) &&
    (!part.banks && !snapshot.banks || !!part.banks && !!snapshot.banks && sameBanks(part.banks, snapshot.banks))
  );
}

/** 恢复 bank 的精确继承字段，并保留当前 hitSample 的序号 / 音量 / 引用。 */
function restoreBanks<T extends SampleBankPair>(pair: T, original: SampleBankPair): T {
  const next = { ...pair, normalSet: original.normalSet, additionSet: original.additionSet };
  delete next.normalSetInherit;
  delete next.additionSetInherit;
  if ('normalSetInherit' in original) next.normalSetInherit = original.normalSetInherit;
  if ('additionSetInherit' in original) next.additionSetInherit = original.additionSetInherit;
  return next;
}

function soundParts(targets: readonly QuickHitsoundTarget[]): SoundPart[] {
  const parts = new Map<string, Map<number | null, SoundPart>>();
  const add = (object: HitObject, nodeIndex: number | null) => {
    let byNode = parts.get(object.id);
    if (!byNode) parts.set(object.id, byNode = new Map());
    if (byNode.has(nodeIndex)) return;
    if (nodeIndex === null) {
      byNode.set(nodeIndex, { object, nodeIndex, flags: object.hitSound, banks: object.hitSample });
    } else if (object.kind === 'slider' && Number.isInteger(nodeIndex) && nodeIndex >= 0) {
      const flags = object.edgeSounds[nodeIndex];
      const banks = object.edgeSets[nodeIndex];
      if (flags || banks) byNode.set(nodeIndex, { object, nodeIndex, flags, banks });
    }
  };
  for (const { object, nodeIndices } of targets) {
    if (object.kind === 'slider' && nodeIndices) {
      for (const index of nodeIndices) add(object, index);
      continue;
    }
    add(object, null);
    if (object.kind === 'slider') {
      for (let index = 0; index < Math.max(object.edgeSounds.length, object.edgeSets.length); index++) add(object, index);
    }
  }
  return [...parts.values()].flatMap(byNode => [...byNode.values()]);
}

function partCommands(part: SoundPart, next: SoundPartSnapshot): EditorCommand[] {
  const cmds: EditorCommand[] = [];
  const { object, nodeIndex, flags, banks } = part;
  if (flags && next.flags && !sameFlags(flags, next.flags)) {
    cmds.push(nodeIndex === null
      ? new SetHitSoundCommand(object.id, flags, next.flags)
      : new SetSliderEdgeSoundCommand(object.id, nodeIndex, flags, next.flags));
  }
  if (banks && next.banks && !sameBanks(banks, next.banks)) {
    cmds.push(nodeIndex === null
      ? new SetHitSampleCommand(object.id, object.hitSample, restoreBanks(object.hitSample, next.banks))
      : new SetSliderEdgeSetsCommand(object.id, nodeIndex, banks, restoreBanks(banks, next.banks)));
  }
  return cmds;
}

/**
 * 右键覆盖 / 恢复控制器。只记本轮覆盖的 flag / bank，不把独立编辑过的样本引用等字段回退。
 * ops 本身不改状态：只有命令 do / undo 修改记录，因此一批混合覆盖 / 恢复始终随历史一起回放。
 * 导入 / 恢复 / 切换难度时调用 clear()；旧历史命令不能复活新基线前的记录。
 */
export class QuickHitsoundToggle {
  private overrides = new Map<string, Map<number | null, QuickHitsoundOverride>>();
  private generation = 0;

  clear(): void {
    this.overrides.clear();
    this.generation++;
  }

  ops(targets: readonly QuickHitsoundTarget[], preset: QuickHitsoundPreset): EditorCommand[] {
    const changes: {
      objectId: string;
      nodeIndex: number | null;
      before?: QuickHitsoundOverride;
      after?: QuickHitsoundOverride;
    }[] = [];
    const cmds: EditorCommand[] = [];
    for (const part of soundParts(targets)) {
      const before = this.overrides.get(part.object.id)?.get(part.nodeIndex);
      // 当前音效已被其它入口改过时，放弃旧覆盖记录，首次右键以当前值为新基线。
      const restore = before && matchesSnapshot(part, before.applied);
      const original = snapshotPart(part);
      const next: SoundPartSnapshot = restore ? before.original : {
        flags: part.flags && { ...preset.hitSound },
        banks: part.banks && copyBanks(applyPresetBanks(part.banks, preset.hitSample)),
      };
      const operations = partCommands(part, next);
      if (operations.length === 0) continue;
      cmds.push(...operations);
      changes.push({
        objectId: part.object.id,
        nodeIndex: part.nodeIndex,
        before,
        after: restore ? undefined : { original, applied: next },
      });
    }
    if (cmds.length === 0) return [];
    const generation = this.generation;
    const update = (direction: 'before' | 'after') => {
      if (this.generation !== generation) return;
      for (const change of changes) {
        const record = change[direction];
        if (record) {
          let byNode = this.overrides.get(change.objectId);
          if (!byNode) this.overrides.set(change.objectId, byNode = new Map());
          byNode.set(change.nodeIndex, record);
        } else {
          const byNode = this.overrides.get(change.objectId);
          byNode?.delete(change.nodeIndex);
          if (byNode?.size === 0) this.overrides.delete(change.objectId);
        }
      }
    };
    const group = new CommandGroup('右键加音效', cmds);
    return [{
      label: group.label,
      get conflictKeys() { return group.conflictKeys; },
      do(bm) {
        const result = group.do(bm);
        if (result.applied) update('after');
        return result;
      },
      undo(bm) {
        const result = group.undo(bm);
        if (result.applied) update('before');
        return result;
      },
    }];
  }
}

export interface QuickHitsoundLookup {
  getObject(id: string): HitObject | undefined;
  /** Playfield：点到的节点 → 同一位置重合的全部节点（缺省 = 只有该节点；时间轴不传）。 */
  coincidentNodes?(objectId: string, nodeIndex: number): number[];
}

/** 右键手势 → 覆盖目标（找不到的物件跳过）。 */
export function resolveQuickHitsoundTargets(gesture: QuickHitsoundGesture, lookup: QuickHitsoundLookup): QuickHitsoundTarget[] {
  if (gesture.kind === 'box') {
    return gesture.objectIds.flatMap((id) => {
      const object = lookup.getObject(id);
      return object ? [{ object }] : [];
    });
  }
  const { objectId, part } = gesture.hit;
  const object = lookup.getObject(objectId);
  if (!object) return [];
  if (object.kind !== 'slider') return [{ object }];
  const nodeIndex = partToNodeIndex(part, object.spanCount);
  if (nodeIndex === null) return [{ object }]; // 身子 = 整条
  return [{ object, nodeIndices: lookup.coincidentNodes?.(objectId, nodeIndex) ?? [nodeIndex] }];
}

/** 右键后的部位聚焦：单击滑条节点 = 聚焦这些节点；身子 / 圆圈 / 转盘 / 框选 = 整选（null）。 */
export function quickHitsoundFocus(gesture: QuickHitsoundGesture, targets: readonly QuickHitsoundTarget[]): PartFocus | null {
  if (gesture.kind !== 'part' || targets.length !== 1) return null;
  const nodes = targets[0].nodeIndices;
  return nodes && nodes.length > 0 ? { kind: 'nodes', nodeIndices: [...nodes] } : null;
}

const BANK_LABEL: Record<SampleSetName, string> = { normal: 'Normal', soft: 'Soft', drum: 'Drum' };

/** 面板上显示的预设文案（如「SampleSet Soft · Additions Auto · Whistle + Clap」）。 */
export function quickHitsoundPresetSummary(preset: QuickHitsoundPreset): string {
  const s = preset.hitSample;
  const normal = s.normalSetInherit ? 'Auto' : BANK_LABEL[s.normalSet];
  const addition = s.additionSetInherit ? 'Auto' : BANK_LABEL[s.additionSet];
  const on = (['whistle', 'finish', 'clap'] as const).filter((f) => preset.hitSound[f]);
  const flags = on.length > 0 ? on.map((f) => f[0].toUpperCase() + f.slice(1)).join(' + ') : '无附加音效';
  return `SampleSet ${normal} · Additions ${addition} · ${flags}`;
}
