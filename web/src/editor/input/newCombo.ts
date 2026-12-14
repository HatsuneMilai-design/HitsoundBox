import type { HitObject } from '../beatmap/types';
import { SetNewComboCommand } from '../history/commands';
import type { EditorHistory } from '../history/history';

export interface SelectionNewComboState {
  enabled: boolean;
  mixed: boolean;
  count: number;
}

/** 转盘不参与 NC；首物件与转盘后物件的强制 combo 仍由模型派生。 */
export function selectionNewComboState(objects: readonly HitObject[]): SelectionNewComboState {
  const targets = objects.filter((object) => object.kind !== 'spinner');
  const enabledCount = targets.filter((object) => object.newCombo).length;
  return {
    enabled: targets.length > 0 && enabledCount === targets.length,
    mixed: enabledCount > 0 && enabledCount < targets.length,
    count: targets.length,
  };
}

/** 混合状态全开、全开则全关；仅改标记，保留 comboOffset 与所有音效，一步撤销。 */
export function toggleSelectionNewCombo(history: EditorHistory, objects: readonly HitObject[]): void {
  const state = selectionNewComboState(objects);
  if (state.count === 0) return;
  const next = !state.enabled;
  const commands = objects
    .filter((object) => object.kind !== 'spinner' && object.newCombo !== next)
    .map((object) => new SetNewComboCommand(object.id, object.newCombo, next));
  history.begin('切换 New Combo');
  try {
    history.executeBatch(commands);
  } finally {
    history.end();
  }
}
