// 编辑器顶部菜单栏（2026-10-08，ppy 编辑器 File / Edit 式下拉菜单）：点击菜单弹出下拉框，不再整页跳转；
// 已有菜单打开时悬停另一个菜单直接切换；选中项 / 点外面 / Esc 关闭（Esc 在捕获阶段拦下，
// 不会同时触发「取消选择」）。开合规则见 toolbarLayout.menuBarReducer（纯函数，有单测）。
// 2026-10-08：当前点了也没用的项灰掉不可点，悬停显示原因（判定见 toolbarLayout.menuItemDisabledReason）。
// 2026-10-08「视图」菜单：开关项（checkable）左侧打勾显示当前状态。

import { Fragment, useEffect, useImperativeHandle, useReducer, useRef, useState, type ReactNode, type Ref } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { menuBarReducer, type EditorMenuDef, type EditorMenuId, type MenuItemId } from './toolbarLayout';
import { usePresence } from '../lib/usePresence';
import { useViewportPopup } from './useViewportPopup';
import './EditorControls.css';

export interface EditorMenuBarHandle {
  open: (id: EditorMenuId, anchor?: HTMLButtonElement | null) => void;
  toggle: (id: EditorMenuId, anchor: HTMLButtonElement) => void;
}

export interface EditorMenuBarProps {
  controlRef?: Ref<EditorMenuBarHandle>;
  onOpenChange?: (id: EditorMenuId | null) => void;
  menuHotkeyOf?: (id: EditorMenuId) => string | undefined;
  /** 已按构建过滤（devOnly）的菜单。 */
  menus: readonly EditorMenuDef[];
  onItem: (id: MenuItemId) => void;
  /** 动态段（工程列表 / 测试图列表）渲染；close = 关闭菜单（选中后调用）。 */
  renderDynamic: (id: MenuItemId, close: () => void) => ReactNode;
  /** 下拉框顶部说明（工程菜单 = 当前工程）。 */
  renderHeader?: (id: EditorMenuId) => ReactNode;
  /** 项右侧的快捷键文案。 */
  hotkeyOf?: (id: MenuItemId) => string | undefined;
  /** 项文字后缀（保存 ● = 有未保存改动）。 */
  suffixOf?: (id: MenuItemId) => string | undefined;
  testIdOf?: (id: MenuItemId) => string;
  /** 灰掉的原因（null / 缺省 = 可点）。 */
  disabledReasonOf?: (id: MenuItemId) => string | null;
  /** 开关项当前是否打开（checkable 项左侧打勾）。 */
  checkedOf?: (id: MenuItemId) => boolean;
  /** 引导演示时临时展开的菜单（不经开合状态，点外面也不关；null / 缺省 = 正常）。 */
  demoOpen?: EditorMenuId | null;
}

const menuBtn =
  'editor-menu-trigger inline-flex h-9 cursor-pointer items-center gap-1 rounded-md px-4 text-[13px] font-medium transition-colors';

export function EditorMenuBar(props: EditorMenuBarProps) {
  const [userOpen, dispatch] = useReducer(menuBarReducer, null);
  const open = props.demoOpen ?? userOpen;
  // 下拉面板进 / 出场（2026-10-09）：关掉后保留播完出场；在菜单之间切换时直接换（不播出场）
  const panel = usePresence(open);
  const rootRef = useRef<HTMLElement>(null);
  const [externalAnchor, setExternalAnchor] = useState<HTMLButtonElement | null>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const keyboardOpenRef = useRef<EditorMenuId | null>(null);
  useViewportPopup(externalAnchor && !props.demoOpen ? anchorRef : triggerRef, popupRef, panel.value, 300);
  const close = () => dispatch({ type: 'close' });
  const onOpenChange = props.onOpenChange;
  useEffect(() => { onOpenChange?.(externalAnchor ? open : null); }, [open, onOpenChange, externalAnchor]);

  useImperativeHandle(props.controlRef, () => ({
    open(id, anchor) {
      if (anchor) { anchorRef.current = anchor; setExternalAnchor(anchor); }
      keyboardOpenRef.current = id;
      dispatch({ type: 'open', id });
      if (open === id && panel.value === id) {
        keyboardOpenRef.current = null;
        (popupRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? anchorRef.current)?.focus();
      }
    },
    toggle(id, anchor) {
      anchorRef.current = anchor;
      setExternalAnchor(anchor);
      keyboardOpenRef.current = id;
      dispatch({ type: 'click', id });
    },
  }), [open, panel.value]);

  useEffect(() => {
    if (!open || panel.value !== open || keyboardOpenRef.current !== open) return;
    keyboardOpenRef.current = null;
    (popupRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? anchorRef.current)?.focus();
  }, [open, panel.value]);

  useEffect(() => {
    if (!userOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (target instanceof Element && target.closest('[data-editor-submenu="true"]')) return;
      if (!rootRef.current?.contains(target) && !anchorRef.current?.contains(target)) dispatch({ type: 'close' });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        anchorRef.current?.focus();
        dispatch({ type: 'close' });
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.activeElement instanceof HTMLInputElement && document.activeElement.closest('[data-editor-submenu="true"]')) return;
      if (!popupRef.current?.contains(e.target as Node) && e.target !== anchorRef.current) return;
      // 菜单按钮保留 Enter / Space 的原生点击，Space 不触发编辑器播放。
      if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      const items = [...popupRef.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      if (!items.length) return;
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
        : e.key === 'ArrowDown' ? (current + 1) % items.length : (current < 0 ? items.length - 1 : (current + items.length - 1) % items.length);
      e.preventDefault();
      e.stopPropagation();
      items[next].focus();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [userOpen]);

  return (
    <nav ref={rootRef} className="editor-menubar flex items-center gap-1" data-testid="editor-menubar" aria-label="编辑器菜单">
      {props.menus.map((m) => {
        if (m.standalone && panel.value !== m.id) return null;
        const isOpen = open === m.id && (!externalAnchor || !!props.demoOpen);
        /** 菜单里有开关项时，所有项都留出打勾列（文字对齐）。 */
        const hasChecks = m.items.some((i) => i.checkable);
        return (
          <div key={m.id} className="relative">
            {!m.standalone && <button
              ref={panel.value === m.id ? triggerRef : undefined}
              className={`${menuBtn} ${isOpen ? 'bg-[#ff66ab] text-black' : 'bg-[#1b192e] text-zinc-300 hover:bg-[#28243c]'}`}
              aria-haspopup="menu"
              aria-expanded={isOpen}
              title={props.menuHotkeyOf?.(m.id) ? `${m.label}（${props.menuHotkeyOf(m.id)}）` : undefined}
              data-testid={`menu-${m.id}`}
              data-tour={m.id === 'file' ? 'editor-file' : `editor-menu-${m.id}`}
              data-tour-export={m.id === 'file' ? 'editor-export' : undefined}
              onClick={event => { anchorRef.current = event.currentTarget; setExternalAnchor(null); dispatch({ type: 'click', id: m.id }); }}
              // 悬停切换只对鼠标：触屏点按先触发 pointerenter 把菜单切过去、紧接着的 click 又判定「已打开」而关掉（2026-10-11）。
              onPointerEnter={(e) => { if (e.pointerType === 'mouse' && userOpen && !externalAnchor) { anchorRef.current = e.currentTarget; dispatch({ type: 'hover', id: m.id }); } }}
            >
              {m.label}
              <ChevronDown size={14} className={`transition-transform ${isOpen ? 'rotate-180' : ''}`} />
            </button>}
            {panel.value === m.id && (
              <div
                ref={popupRef}
                role="menu"
                aria-label={m.label}
                data-editor-modal={open ? 'true' : undefined}
                data-state={panel.state}
                className="editor-anchored-menu editor-viewport-popup anim-menu rounded-lg border border-[#2f2c49] bg-[#151322] p-1 shadow-xl shadow-black/60"
                data-testid={`menu-panel-${m.id}`}
                data-tour={`editor-menu-panel-${m.id}`}
                data-wheel-scroll
              >
                {props.renderHeader?.(m.id)}
                {m.items.map((item, index) => (
                  <Fragment key={item.id}>
                    {item.separatorBefore && index > 0 && <div className="mx-2 my-1 h-px bg-[#28243c]" />}
                    {item.dynamic ? (
                      props.renderDynamic(item.id, close)
                    ) : (
                      <button
                        disabled={!!props.disabledReasonOf?.(item.id)}
                        aria-disabled={!!props.disabledReasonOf?.(item.id)}
                        className={`flex h-9 w-full items-center gap-3 rounded-md px-3 text-left text-[13px] transition-colors enabled:cursor-pointer enabled:hover:bg-[#28243c] disabled:cursor-not-allowed disabled:opacity-35 ${
                          item.danger ? 'text-[#ff8866]' : 'text-zinc-200'
                        }`}
                        title={props.disabledReasonOf?.(item.id) ?? item.desc}
                        data-testid={props.testIdOf?.(item.id) ?? `menu-item-${item.id}`}
                        role={item.checkable ? 'menuitemcheckbox' : 'menuitem'}
                        aria-checked={item.checkable ? !!props.checkedOf?.(item.id) : undefined}
                        onClick={() => {
                          close();
                          props.onItem(item.id);
                        }}
                      >
                        {hasChecks && (
                          <span className="flex w-4 shrink-0 justify-center text-[#ff66ab]" data-testid={`menu-check-${item.id}`}>
                            {item.checkable && props.checkedOf?.(item.id) ? <Check size={14} /> : null}
                          </span>
                        )}
                        <span className="flex-1">
                          {item.label}
                          {props.suffixOf?.(item.id) ?? ''}
                        </span>
                        {props.hotkeyOf?.(item.id) && (
                          <span className="text-[11px] text-zinc-500">{props.hotkeyOf(item.id)}</span>
                        )}
                      </button>
                    )}
                  </Fragment>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}
