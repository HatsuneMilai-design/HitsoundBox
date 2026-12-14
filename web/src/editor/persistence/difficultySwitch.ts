// 谱面集难度切换（2026-10-08；对照 ppy lazer Editor.SwitchToDifficulty / EditorLoader）：
// 切走前当前难度（含未保存的改动）先存进 difficulties store——本站编辑即自动保存，等同 lazer
// 「保存后切换」，不弹保存确认；再读目标难度，谱面音效文件表换成谱面集的（随当前难度带过去）。
// 播放位置 / 剪贴板由调用方保留（lazer EditorState.Time / ClipboardContent）。

import {
  difficultySwitchDisabledReason,
  prepareSwitchTarget,
  refreshCurrentEntry,
  type DifficultySet,
} from '../beatmap/difficultySet';
import type { EditorBeatmapData } from '../beatmap/types';
import type { ProjectAssetStore } from './localStore';

export interface DifficultySnapshot {
  beatmap: EditorBeatmapData;
  formatVersion: number;
  sampleMap: Record<string, string>;
}

export type DifficultySwitchResult =
  | { ok: true; set: DifficultySet; target: DifficultySnapshot }
  | { ok: false; reason: string };

export async function switchDifficulty(opts: {
  assetStore: ProjectAssetStore;
  projectId: string;
  set: DifficultySet;
  targetId: string;
  current: DifficultySnapshot;
}): Promise<DifficultySwitchResult> {
  const { assetStore, projectId, set, targetId, current } = opts;
  const target = set.entries.find((e) => e.id === targetId);
  if (!target) return { ok: false, reason: '谱面集里找不到这个难度' };
  const blocked = difficultySwitchDisabledReason(target, set.currentId);
  if (blocked) return { ok: false, reason: blocked };

  await assetStore.saveDifficulty(projectId, set.currentId, {
    kind: 'beatmap',
    beatmap: current.beatmap,
    formatVersion: current.formatVersion,
    sampleMap: current.sampleMap,
  });
  const stored = await assetStore.loadDifficulty(projectId, targetId);
  if (!stored || stored.kind !== 'beatmap') return { ok: false, reason: '这个难度的数据丢失了（本地存档里找不到），请重新导入 .osz' };

  return {
    ok: true,
    set: { ...refreshCurrentEntry(set, current.beatmap), currentId: targetId },
    target: {
      beatmap: prepareSwitchTarget(stored.beatmap, current.beatmap),
      formatVersion: stored.formatVersion,
      sampleMap: stored.sampleMap,
    },
  };
}
