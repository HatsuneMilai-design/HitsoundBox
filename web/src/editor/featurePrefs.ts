// 编辑器「功能」菜单开关的本机存储（2026-10-08）：与布局（layout/panelLayout.ts）分开存，
// 「视图 → 重置布局」不动功能开关。右键快速加音效默认关（用户定）。
// 坏数据 / 存储不可用（无痕模式、被禁用）→ 默认值；写入失败静默。

export const FEATURE_PREFS_KEY = 'osl-editor-features';

export interface EditorFeaturePrefs {
  /** 鼠标右键快速加音效（见 hitsound/quickHitsound.ts）。 */
  quickHitsound: boolean;
  /** 时间轴瞬间跳转（开启后无 300ms 平滑滚动动画，立即到位）。 */
  instantTimelineSeek: boolean;
}

export const DEFAULT_FEATURE_PREFS: EditorFeaturePrefs = {
  quickHitsound: false,
  instantTimelineSeek: false,
};

export function loadFeaturePrefs(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): EditorFeaturePrefs {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(FEATURE_PREFS_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_FEATURE_PREFS };
    const r = raw as Record<string, unknown>;
    return {
      quickHitsound: typeof r.quickHitsound === 'boolean' ? r.quickHitsound : DEFAULT_FEATURE_PREFS.quickHitsound,
      instantTimelineSeek:
        typeof r.instantTimelineSeek === 'boolean'
          ? r.instantTimelineSeek
          : DEFAULT_FEATURE_PREFS.instantTimelineSeek,
    };
  } catch {
    return { ...DEFAULT_FEATURE_PREFS };
  }
}

export function saveFeaturePrefs(p: EditorFeaturePrefs, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(FEATURE_PREFS_KEY, JSON.stringify(p));
  } catch {
    // 存储不可用：本次会话内仍生效，只是不记住
  }
}
