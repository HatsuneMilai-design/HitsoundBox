// hitsound 复制/粘贴（EDITOR_MIGRATION_PLAN §L）：内部 hitsound 剪贴板
// （独立于物件剪贴板）。滑条携带逐节点 edgeSounds/edgeSets；
// 跨类型粘贴自动降级：源无节点数据 → 只贴物件级；目标非滑条 → 节点数据丢弃。
// 目标滑条节点数少于源时截断（不越界写入）。

import type { EdgeSets } from '../beatmap/editorBeatmap';
import type { HitObject, HitSample, HitSoundFlags } from '../beatmap/types';
import {
  SetHitSampleCommand,
  SetHitSoundCommand,
  SetSliderEdgeSetsCommand,
  SetSliderEdgeSoundCommand,
  type EditorCommand,
} from '../history/commands';

export interface HitSoundClipboard {
  hitSound: HitSoundFlags;
  hitSample: HitSample;
  /** 滑条：逐节点（spanCount+1 项）。 */
  edgeSounds?: HitSoundFlags[];
  edgeSets?: EdgeSets[];
}

export function copyHitSoundFrom(obj: HitObject): HitSoundClipboard {
  const clip: HitSoundClipboard = {
    hitSound: { ...obj.hitSound },
    hitSample: structuredClone(obj.hitSample),
  };
  if (obj.kind === 'slider') {
    clip.edgeSounds = obj.edgeSounds.map((f) => ({ ...f }));
    clip.edgeSets = obj.edgeSets.map((s) => ({ ...s }));
  }
  return clip;
}

/**
 * 生成粘贴命令（调用方包在 history.begin/end 事务里，一次粘贴 = 一步 undo）。
 * 命令的 from 取目标当前值；目标期间被删时命令天然 no-op（模型方法按 id 查不到即返回）。
 */
export function buildPasteHitSoundCommands(
  targets: readonly HitObject[],
  clip: HitSoundClipboard,
): EditorCommand[] {
  const commands: EditorCommand[] = [];
  for (const obj of targets) {
    commands.push(new SetHitSoundCommand(obj.id, obj.hitSound, clip.hitSound));
    commands.push(new SetHitSampleCommand(obj.id, obj.hitSample, clip.hitSample));
    if (obj.kind === 'slider' && clip.edgeSounds && clip.edgeSets) {
      const nodes = Math.min(obj.edgeSounds.length, clip.edgeSounds.length);
      for (let i = 0; i < nodes; i++) {
        commands.push(new SetSliderEdgeSoundCommand(obj.id, i, obj.edgeSounds[i], clip.edgeSounds[i]));
        if (i < clip.edgeSets.length) {
          commands.push(new SetSliderEdgeSetsCommand(obj.id, i, obj.edgeSets[i], clip.edgeSets[i]));
        }
      }
    }
  }
  return commands;
}
