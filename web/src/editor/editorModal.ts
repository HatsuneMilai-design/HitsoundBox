// 编辑器模态弹窗守卫（2026-10-11 交互审查）：弹窗打开时，背后的编辑器快捷键与滚轮一律暂停。
// 原先只有快捷键面板 / 帮助 / 引导 / 链接导入会暂停，离开确认、拖入加音效、选难度、导入 / 导出报告、
// 导入警告开着时按 Delete 会删背后选中的物件、Esc 会清空选择、滚轮会让时间轴跳。
// 约定：编辑器里自己写的模态弹窗，遮罩根节点加 `data-editor-modal`（出场动画期间去掉），并用
// useModalEscape 接管 Esc。

import { useEffect, useRef } from 'react';
import { TUTORIAL_ACTIVE_SELECTOR } from '../lib/tutorial';

/** 打在弹窗遮罩根节点上的属性名。 */
export const EDITOR_MODAL_ATTR = 'data-editor-modal';

/** 任一阻断编辑器输入的浮层：编辑器自有模态框、通用帮助弹窗、新手引导。 */
export const EDITOR_BLOCKING_SELECTOR = `[${EDITOR_MODAL_ATTR}="true"], [data-help-dialog-active="true"], ${TUTORIAL_ACTIVE_SELECTOR}`;

/** 打开中的 AppSelect 下拉菜单（components/ui/app-select.tsx 的 APP_SELECT_CONTENT_ATTR）。 */
const OPEN_SELECT_MENU_SELECTOR = '[data-hsb-select-content]';

/** 属性值：打开中 = 'true'，出场动画中 = 不打（让背后立即恢复响应）。 */
export function editorModalAttr(presence: string | undefined): 'true' | undefined {
  return presence === 'closed' ? undefined : 'true';
}

/** 当前是否有阻断编辑器输入的浮层（root 默认 document；测试可注入）。 */
export function editorInputBlocked(root: Pick<ParentNode, 'querySelector'> = document): boolean {
  return root.querySelector(EDITOR_BLOCKING_SELECTOR) !== null;
}

/**
 * 弹窗接管 Esc：捕获阶段拦下（stopImmediatePropagation，同节点其他监听也收不到），
 * enabled 为 false 时不挂（出场中）。blocked 为 true 时只吞掉按键、不关闭（如上传进行中）。
 */
export function useModalEscape(enabled: boolean, onEscape: () => void, blocked = false): void {
  const latest = useRef(onEscape);
  useEffect(() => {
    latest.current = onEscape;
  });
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // 弹窗内的 AppSelect 下拉菜单打开时，Esc 先交给菜单自己关闭，不关闭整个弹窗。
      if (document.querySelector(OPEN_SELECT_MENU_SELECTOR) || document.querySelector('.hsb-confirm-dialog')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!blocked) latest.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [enabled, blocked]);
}
