import { shouldBlockBrowserKey } from '@/editor/input/browserShortcutGuard';
import { isEditableContextMenuTarget } from './contextMenuGuard';

/**
 * 桌面客户端全局 Web 框架快捷键守卫：
 * 仅在生产构建（import.meta.env.PROD）下拦截浏览器/WebView2 默认快捷键与页面级 Ctrl+滚轮缩放，
 * 保留文本输入框内的文字编辑快捷键（Ctrl+C/V/X/A/Z/Y 等）以及项目自身的全部快捷键与编辑器滚轮缩放。
 */
export function installDesktopShortcutGuard(
  win: Window | undefined = typeof window !== 'undefined' ? window : undefined,
  options?: { enabled?: boolean },
): () => void {
  const enabled = options?.enabled ?? import.meta.env.PROD;
  if (!enabled || !win) return () => {};

  const onKeyDown = (event: KeyboardEvent) => {
    if (shouldBlockBrowserKey(event, isEditableContextMenuTarget(event.target))) {
      event.preventDefault();
    }
  };

  const onWheel = (event: WheelEvent) => {
    if (event.defaultPrevented) return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
    }
  };

  win.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('wheel', onWheel, { passive: false });
  return () => {
    win.removeEventListener('keydown', onKeyDown, true);
    win.removeEventListener('wheel', onWheel);
  };
}
