// 快捷键面板（Sound Editor Phase 6，§十五-十七）：模态弹层，按 category 分组列出
// 全部动作（功能 / 当前键位 / 操作）；搜索框按功能名（中/英文别名）或键位过滤；
// 「修改」进入捕获态（按新键即写入，Esc 取消）；冲突行内红字提示且不写入（§十六）；
// 「重置」恢复默认；「全部重置」一键还原。面板打开期间全局快捷键由调用方挂起，
// 面板内自行捕获：Esc / ? 关闭（输入框内 ? 正常输入）。

import { useEffect, useRef, useState } from 'react';
import type { PresenceState } from '../lib/usePresence';
import { editorModalAttr } from './editorModal';
import {
  bindingFromEvent,
  filterShortcutActions,
  formatBindings,
  SHORTCUT_CATEGORY_ORDER,
  type SetBindingResult,
  type ShortcutBinding,
  type ShortcutManager,
} from './input/shortcutManager';

export interface ShortcutsPanelProps {
  manager: ShortcutManager;
  /** 修改绑定（调用方负责持久化 + 触发重渲染）；返回值原样透传（冲突信息）。 */
  onSetBinding: (actionId: string, binding: ShortcutBinding) => SetBindingResult;
  /** 恢复单个动作默认绑定（调用方持久化 + 重渲染）。 */
  onResetBinding: (actionId: string) => void;
  /** 全部恢复默认。 */
  onResetAll: () => void;
  onClose: () => void;
  /** 进 / 出场（lib/usePresence；closed = 正在播出场，不再响应按键）。 */
  presence?: PresenceState;
  /** 覆盖外层遮罩 z-index 等样式（默认 z-50）。 */
  overlayClassName?: string;
}

const rowBtn =
  'rounded px-2 py-0.5 text-[10px] transition-[background-color,border-color,color,box-shadow,opacity,transform] bg-[#1b192e] text-zinc-300 hover:bg-[#28243c] active:scale-95 cursor-pointer';

/** 捕获态忽略纯修饰键按下（等后续真实键）。 */
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta']);

export function ShortcutsPanel(props: ShortcutsPanelProps) {
  const { manager } = props;
  const [query, setQuery] = useState('');
  /** 捕获态：正在等待新键的动作 id。 */
  const [capturing, setCapturing] = useState<string | null>(null);
  /** 行内冲突提示（动作 id → 文案）；写入成功/重置/新捕获时清除。 */
  const [conflicts, setConflicts] = useState<Record<string, string>>({});
  const rootRef = useRef<HTMLDivElement>(null);

  // 打开即聚焦根节点（模态语义）；键盘处理不依赖焦点（见下 window 捕获监听）。
  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const clearConflict = (actionId: string) =>
    setConflicts((m) => {
      if (!(actionId in m)) return m;
      const next = { ...m };
      delete next[actionId];
      return next;
    });

  /**
   * 面板键盘处理挂 window 捕获阶段（capture=true）：焦点在面板内任何元素
   * （含捕获按钮卸载后落回 body）都能收到；stopPropagation 保证全局快捷键
   * （虽已挂起）与其他监听不重复响应。捕获态：Esc 取消、其余键写绑定；
   * 非捕获态：Esc / ? 关闭（输入框内 ? 正常输入）。
   */
  const closing = props.presence === 'closed';
  useEffect(() => {
    if (closing) return;
    const onKey = (e: KeyboardEvent) => {
      if (capturing) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') {
          setCapturing(null);
          return;
        }
        if (MODIFIER_KEYS.has(e.key)) return; // 纯修饰键：继续等
        const binding = bindingFromEvent(e); // 含 Alt / Ctrl 组合键
        const actionId = capturing;
        setCapturing(null);
        const result = props.onSetBinding(actionId, binding);
        if (!result.ok) {
          const other = manager.getAction(result.conflictWith).label;
          setConflicts((m) => ({ ...m, [actionId]: `快捷键冲突：与「${other}」重复` }));
        } else {
          clearConflict(actionId);
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        props.onClose();
        return;
      }
      if (e.key === '?') {
        const el = e.target as HTMLElement | null;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
        e.preventDefault();
        e.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capturing, closing]);

  const filtered = filterShortcutActions(query, manager.actions, (id) => manager.getBindings(id));

  return (
    <div
      className={`anim-overlay fixed inset-0 flex items-center justify-center bg-black/60 ${props.overlayClassName ?? 'z-50'}`}
      data-state={props.presence ?? 'open'}
      data-editor-modal={editorModalAttr(props.presence)}
      onClick={props.onClose}
    >
      <div
        ref={rootRef}
        tabIndex={-1}
        role="dialog"
        aria-label="快捷键设置"
        data-state={props.presence ?? 'open'}
        className="anim-dialog flex max-h-[78vh] w-[640px] flex-col rounded border border-[#3c375b] bg-[#151322] p-4 shadow-xl outline-hidden"
        onClick={(e) => e.stopPropagation()}
        data-testid="shortcuts-panel"
        data-wheel-scroll
      >
        <div className="mb-2 flex items-center gap-3">
          <div className="text-sm font-medium text-zinc-100">快捷键</div>
          <input
            type="text"
            value={query}
            placeholder="搜索功能或键位（如 whistle / 撤销 / Ctrl+Shift+Z）"
            className="min-w-0 flex-1 rounded border border-[#2b2842] bg-[#0d0b15] px-2 py-1 text-xs text-zinc-200 outline-hidden placeholder:text-zinc-600 focus:border-[#ff66ab]"
            data-testid="shortcuts-search"
            onChange={(e) => setQuery(e.target.value)}
          />
          <button className={rowBtn} data-testid="shortcuts-close" title="关闭（Esc / ?）" onClick={props.onClose}>
            关闭
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto rounded bg-[#0d0b15] p-2">
          {SHORTCUT_CATEGORY_ORDER.map((cat) => {
            const rows = filtered.filter((a) => a.category === cat);
            if (rows.length === 0) return null;
            return (
              <div key={cat} className="mb-2 last:mb-0" data-testid={`shortcuts-cat-${cat}`}>
                <div className="mb-1 text-[10px] font-semibold text-[#ff66ab]">{cat}</div>
                <table className="w-full border-collapse text-xs">
                  <tbody>
                    {rows.map((a) => {
                      const isCapturing = capturing === a.id;
                      const conflict = conflicts[a.id];
                      return (
                        <tr key={a.id} className="border-b border-[#1d1a31] last:border-0" data-testid={`shortcut-row-${a.id}`}>
                          <td className="py-1 pr-2 text-zinc-300">
                            {a.label}
                            {conflict && (
                              <div className="mt-0.5 text-[10px] text-[#ff6666]" data-testid={`shortcut-conflict-${a.id}`}>
                                {conflict}
                              </div>
                            )}
                          </td>
                          <td className="w-52 py-1 pr-2 text-right font-mono text-[11px] text-zinc-400" data-testid={`shortcut-keys-${a.id}`}>
                            {isCapturing ? (
                              <span className="text-[#ffcc66]">按新键…（Esc 取消）</span>
                            ) : (
                              formatBindings(manager.getBindings(a.id))
                            )}
                          </td>
                          <td className="w-28 py-1 text-right">
                            {isCapturing ? (
                              <button className={rowBtn} data-testid={`shortcut-cancel-capture-${a.id}`} onClick={() => setCapturing(null)}>
                                取消
                              </button>
                            ) : (
                              <>
                                <button
                                  className={rowBtn}
                                  data-testid={`shortcut-edit-${a.id}`}
                                  title="点击后按新键写入（Esc 取消）"
                                  onClick={() => {
                                    clearConflict(a.id);
                                    setCapturing(a.id);
                                  }}
                                >
                                  修改
                                </button>
                                {manager.isCustomized(a.id) && (
                                  <button
                                    className={`${rowBtn} ml-1`}
                                    data-testid={`shortcut-reset-${a.id}`}
                                    title="恢复默认键位"
                                    onClick={() => {
                                      clearConflict(a.id);
                                      props.onResetBinding(a.id);
                                    }}
                                  >
                                    重置
                                  </button>
                                )}
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );
          })}
          {filtered.length === 0 && (
            <div className="py-6 text-center text-[11px] text-zinc-600" data-testid="shortcuts-empty">
              没有匹配「{query}」的功能
            </div>
          )}
        </div>

        <div className="mt-2 flex items-center justify-end">
          <button
            className={rowBtn}
            data-testid="shortcuts-reset-all"
            onClick={() => {
              setConflicts({});
              setCapturing(null);
              props.onResetAll();
            }}
          >
            全部重置
          </button>
        </div>
      </div>
    </div>
  );
}
