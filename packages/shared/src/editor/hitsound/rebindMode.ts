// 音效库面板的「缺失重绑」模式（Phase 7）：HitsoundPanel 缺失清单「查找重绑」→ 进入，
// 在音效库面板点「重绑」把对旧条目的全部引用改写为新条目（libraryBinding.buildRebindCommands）。
// 纯 UI 态（不进 history），全部函数纯、可单测。
// 2026-10-08：旧「替换音效」模式（F 键）随自定义音效重做删除，本模块只剩重绑（原 replaceMode.ts）。

/** 音效库面板的模式状态。 */
export interface SoundPanelModes {
  /** 重绑模式：待替换的旧 entryKey；null = 未激活。 */
  rebindTarget: string | null;
}

export const SOUND_PANEL_MODES_INITIAL: SoundPanelModes = { rebindTarget: null };

/** 进入重绑模式（缺失清单「查找重绑」）。 */
export function enterRebindMode(oldKey: string): SoundPanelModes {
  return { rebindTarget: oldKey };
}

/** 退出重绑模式。未激活时原样返回。 */
export function exitRebindMode(modes: SoundPanelModes): SoundPanelModes {
  if (modes.rebindTarget === null) return modes;
  return { ...modes, rebindTarget: null };
}
