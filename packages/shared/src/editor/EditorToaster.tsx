import { useLayoutEffect, useRef } from 'react';
import { fitEditorToast } from './toastPlacement';
import { deviceAdaptationEnabled, useDeviceAdaptation } from '../lib/useDeviceAdaptation';

function publishPosition(anchor: HTMLElement) {
  if (!deviceAdaptationEnabled()) {
    const position = fitEditorToast(anchor.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
    const style = document.documentElement.style;
    style.setProperty('--editor-toast-left', `${position.left}px`);
    style.setProperty('--editor-toast-top', `${position.top}px`);
    style.setProperty('--editor-toast-width', `${position.width}px`);
    style.removeProperty('--editor-toast-height');
    style.removeProperty('--editor-toast-reserve');
    return;
  }
  const workspace = anchor.closest<HTMLElement>('[data-testid="dock-workspace"]');
  const compact = workspace?.dataset.layout !== 'desktop';
  const panels = workspace?.querySelector<HTMLElement>('[data-testid="compact-panels"]');
  const target = compact ? panels && !panels.hasAttribute('data-collapsed') ? panels : document.querySelector<HTMLElement>('.editor-main-header') : null;
  const rect = target?.getBoundingClientRect();
  const center = anchor.parentElement?.getBoundingClientRect();
  const top = rect ? rect.top + (target === panels ? 52 : 8) : anchor.getBoundingClientRect().top;
  const position = fitEditorToast(rect ? { left: rect.left + 8, top } : anchor.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, rect ? rect.width - 16 : 360);
  const style = document.documentElement.style;
  style.setProperty('--editor-toast-left', `${position.left}px`);
  style.setProperty('--editor-toast-top', `${position.top}px`);
  style.setProperty('--editor-toast-width', `${position.width}px`);
  style.setProperty('--editor-toast-height', `${rect ? Math.max(48, rect.bottom - top - 8) : Math.max(48, (center?.height ?? window.innerHeight) - 192)}px`);
  // 触控大屏保持原锚点，同时为提示预留空间；电脑在上面的分支完全沿用原定位。
  // Sonner's entrance transform moves the rendered rectangle without resizing it.
  // Reserve the final position and natural height so the canvas stays clear throughout the animation.
  const toastBottom = Math.max(center?.top ?? 0, ...Array.from(document.querySelectorAll<HTMLElement>('[data-sonner-toast][data-visible="true"]')).map((toast) => position.top + toast.offsetHeight));
  style.setProperty('--editor-toast-reserve', `${compact || !center || toastBottom <= center.top ? 0 : Math.min(Math.max(0, center.height - 160), toastBottom - center.top + 8)}px`);
}

/** 仅发布锚点；App的同一提示容器常驻，懒加载编辑器期间也不会丢失状态提示。 */
export function EditorToaster() {
  const adaptDevice = useDeviceAdaptation();
  const anchorRef = useRef<HTMLSpanElement>(null);

  // 同宽侧栏从左移到右可能只改变中央区位置、不改变尺寸；每次布局提交也重新量取。
  useLayoutEffect(() => {
    if (anchorRef.current) publishPosition(anchorRef.current);
  });

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (anchor && !adaptDevice) {
      const update = () => publishPosition(anchor);
      const observer = new ResizeObserver(update);
      if (anchor.parentElement) observer.observe(anchor.parentElement);
      update();
      window.addEventListener('resize', update);
      return () => {
        observer.disconnect();
        window.removeEventListener('resize', update);
        for (const prop of ['--editor-toast-left', '--editor-toast-top', '--editor-toast-width']) document.documentElement.style.removeProperty(prop);
      };
    }
    const workspace = anchor?.closest<HTMLElement>('[data-testid="dock-workspace"]');
    if (!anchor || !workspace) return;
    const update = () => publishPosition(anchor);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(workspace);
    const mutationObserver = new MutationObserver(update);
    mutationObserver.observe(workspace, { attributes: true, attributeFilter: ['data-layout', 'data-collapsed'], subtree: true, childList: true });
    const toastObserver = new ResizeObserver(update);
    const observeToasts = () => {
      document.querySelectorAll<HTMLElement>('[data-sonner-toast]').forEach((toast) => toastObserver.observe(toast));
      update();
    };
    // Sonner may replace its list when switching from the home page's position to the editor.
    const toastMutation = new MutationObserver((records) => {
      if (records.some((record) => (record.target instanceof Element && record.target.closest('[data-sonner-toaster]')) || [...record.addedNodes, ...record.removedNodes].some((node) => node instanceof Element && (node.matches('[data-sonner-toaster]') || node.querySelector('[data-sonner-toaster]'))))) observeToasts();
    });
    toastMutation.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-visible', 'data-expanded', 'data-removed', 'data-mounted'] });
    observeToasts();
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      mutationObserver.disconnect();
      toastObserver.disconnect();
      toastMutation.disconnect();
      window.removeEventListener('resize', update);
      const style = document.documentElement.style;
      for (const prop of ['--editor-toast-left', '--editor-toast-top', '--editor-toast-width', '--editor-toast-height', '--editor-toast-reserve']) style.removeProperty(prop);
    };
  }, [adaptDevice]);

  return <span ref={anchorRef} aria-hidden="true" className="pointer-events-none absolute left-[84px] top-6" data-testid="editor-toast-anchor" />;
}
