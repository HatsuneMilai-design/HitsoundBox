import { memo, useLayoutEffect, useRef } from 'react';
import { fitEditorToast } from './toastPlacement';
import { deviceAdaptationEnabled, useDeviceAdaptation } from '../lib/useDeviceAdaptation';

function publishPosition(anchor: HTMLElement, write: (prop: string, value: string | null) => void) {
  if (!deviceAdaptationEnabled()) {
    const position = fitEditorToast(anchor.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
    write('--editor-toast-left', `${position.left}px`);
    write('--editor-toast-top', `${position.top}px`);
    write('--editor-toast-width', `${position.width}px`);
    write('--editor-toast-height', null);
    write('--editor-toast-reserve', null);
    return;
  }
  const workspace = anchor.closest<HTMLElement>('[data-testid="dock-workspace"]');
  const viewer = workspace?.dataset.layout === 'viewer';
  const target = viewer ? document.querySelector<HTMLElement>('.editor-main-header') : null;
  const rawRect = target?.getBoundingClientRect();
  const rect = rawRect && rawRect.width > 0 && rawRect.height > 0 ? rawRect : null;
  const center = anchor.parentElement?.getBoundingClientRect();
  const top = rect ? rect.top + 8 : anchor.getBoundingClientRect().top;
  const position = fitEditorToast(rect ? { left: rect.left + 8, top } : anchor.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, rect ? rect.width - 16 : 360);
  write('--editor-toast-left', `${position.left}px`);
  write('--editor-toast-top', `${position.top}px`);
  write('--editor-toast-width', `${position.width}px`);
  write('--editor-toast-height', `${rect ? Math.max(48, rect.bottom - top - 8) : Math.max(48, (center?.height ?? window.innerHeight) - 192)}px`);
  // 触控大屏保持原锚点，同时为提示预留空间；电脑在上面的分支完全沿用原定位。
  // Sonner's entrance transform moves the rendered rectangle without resizing it.
  // Reserve the final position and natural height so the canvas stays clear throughout the animation.
  const toastBottom = Math.max(center?.top ?? 0, ...Array.from(document.querySelectorAll<HTMLElement>('[data-sonner-toast][data-visible="true"]')).map((toast) => position.top + toast.offsetHeight));
  write('--editor-toast-reserve', `${!viewer && center && toastBottom > center.top ? Math.min(Math.max(0, center.height - 160), toastBottom - center.top + 8) : 0}px`);
}

/** 仅发布锚点；App的同一提示容器常驻，懒加载编辑器期间也不会丢失状态提示。 */
export const EditorToaster = memo(function EditorToaster() {
  const adaptDevice = useDeviceAdaptation();
  const anchorRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const workspace = anchor.closest<HTMLElement>('[data-testid="dock-workspace"]');
    const style = document.documentElement.style;
    const applied = new Map<string, string | null>();
    const write = (prop: string, value: string | null) => {
      if (applied.get(prop) === value) return;
      if (value === null) style.removeProperty(prop);
      else style.setProperty(prop, value);
      applied.set(prop, value);
    };

    let frame: number | null = null;
    const update = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        publishPosition(anchor, write);
      });
    };
    publishPosition(anchor, write);
    const observer = new ResizeObserver(update);
    if (anchor.parentElement) observer.observe(anchor.parentElement);
    const stage = anchor.closest('[data-testid="editor-stage"]');
    if (stage) observer.observe(stage);
    const observedDockChildren = new WeakSet<Element>();
    const observeWorkspaceChildren = () => {
      if (!workspace) return;
      for (const child of Array.from(workspace.children)) {
        if (observedDockChildren.has(child)) continue;
        observedDockChildren.add(child);
        observer.observe(child);
      }
    };
    const mutationObserver = new MutationObserver(() => {
      observeWorkspaceChildren();
      update();
    });
    if (workspace) {
      observer.observe(workspace);
      observeWorkspaceChildren();
      mutationObserver.observe(workspace, { attributes: true, attributeFilter: ['data-layout'], subtree: adaptDevice, childList: true });
    }
    let toastMutation: MutationObserver | undefined;
    if (adaptDevice) {
      const observeToasts = () => {
        document.querySelectorAll<HTMLElement>('[data-sonner-toast]').forEach((toast) => observer.observe(toast));
      };
      toastMutation = new MutationObserver((records) => {
        if (records.some((record) => (record.target instanceof Element && record.target.closest('[data-sonner-toaster]')) || [...record.addedNodes, ...record.removedNodes].some((node) => node instanceof Element && (node.matches('[data-sonner-toaster]') || node.querySelector('[data-sonner-toaster]'))))) {
          observeToasts();
          update();
        }
      });
      toastMutation.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-visible', 'data-expanded', 'data-removed', 'data-mounted'] });
      observeToasts();
    }
    window.addEventListener('resize', update);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer.disconnect();
      mutationObserver.disconnect();
      toastMutation?.disconnect();
      window.removeEventListener('resize', update);
      for (const [prop, value] of applied) {
        if (value !== null) style.removeProperty(prop);
      }
      applied.clear();
    };
  }, [adaptDevice]);

  return <span ref={anchorRef} aria-hidden="true" className="pointer-events-none absolute left-[84px] top-6" data-testid="editor-toast-anchor" />;
});
