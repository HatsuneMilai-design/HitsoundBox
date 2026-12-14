import { EDITOR_BLOCKING_SELECTOR } from '@/editor/editorModal';

const BLOCKER_SELECTOR = `${EDITOR_BLOCKING_SELECTOR}, [role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])`;

/** 新收件等待现有弹窗／引导关闭；自己的收件弹窗不会阻断自己。 */
export function transferOverlayBlocked(root: Pick<ParentNode, 'querySelectorAll'> = document): boolean {
  return [...root.querySelectorAll(BLOCKER_SELECTOR)]
    .some((element) => !element.closest('[data-transfer-dialog]'));
}

export const getTransferOverlayBlocked = (): boolean => document.visibilityState === 'hidden' || transferOverlayBlocked();

export const subscribeTransferOverlay = (notify: () => void): (() => void) => {
  let queued = false;
  let stopped = false;
  const schedule = () => {
    if (queued || stopped) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!stopped) notify();
    });
  };
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-editor-modal', 'data-help-dialog-active', 'data-tutorial-active', 'data-state', 'role'],
  });
  document.addEventListener('visibilitychange', schedule);
  return () => {
    stopped = true;
    observer.disconnect();
    document.removeEventListener('visibilitychange', schedule);
  };
};
