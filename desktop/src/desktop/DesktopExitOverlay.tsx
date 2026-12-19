import { useEffect } from 'react';
import { EDITOR_MODAL_ATTR, editorModalAttr } from '@/editor/editorModal';
import { usePresence } from '@/lib/usePresence';
import './DesktopExitOverlay.css';

export type DesktopExitPromptMode = 'confirm' | 'dirty';

export interface DesktopExitOverlayProps {
  mode: DesktopExitPromptMode | null;
  closingAction: 'save' | 'discard' | null;
  onConfirmExit: () => void;
  onDismiss: () => void;
  onSaveAndExit: () => void;
  onDiscardAndExit: () => void;
}

export function DesktopExitOverlay({
  mode,
  closingAction,
  onConfirmExit,
  onDismiss,
  onSaveAndExit,
  onDiscardAndExit,
}: DesktopExitOverlayProps) {
  const presence = usePresence(mode, 220);
  const shownMode = presence.value;
  const closingBusy = closingAction !== null;

  useEffect(() => {
    if (!mode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-testid="save-target-dialog"]')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!closingBusy) onDismiss();
        return;
      }
      if (mode !== 'confirm' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '1' || e.code === 'Digit1' || e.code === 'Numpad1') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onConfirmExit();
      } else if (e.key === '2' || e.code === 'Digit2' || e.code === 'Numpad2') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onDismiss();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mode, closingBusy, onConfirmExit, onDismiss]);

  if (!shownMode) return null;

  return (
    <div
      className="hsb-exit-overlay"
      data-state={presence.state}
      data-testid="desktop-exit-overlay"
      role="alertdialog"
      aria-modal="true"
      aria-label={shownMode === 'dirty' ? '未保存的谱面修改' : '是否退出程序'}
      {...{ [EDITOR_MODAL_ATTR]: editorModalAttr(presence.state) }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !closingBusy) {
          onDismiss();
        }
      }}
    >
      <div className="hsb-exit-card">
        {shownMode === 'confirm' ? (
          <>
            <h2 className="hsb-exit-title">是否退出程序？</h2>
            <div className="hsb-exit-actions hsb-exit-actions--confirm">
              <button
                type="button"
                className="hsb-exit-btn hsb-exit-btn--primary"
                data-testid="desktop-exit-confirm"
                onClick={onConfirmExit}
              >
                <kbd className="hsb-exit-kbd">1</kbd>
                <span>确认退出</span>
              </button>
              <button
                type="button"
                className="hsb-exit-btn hsb-exit-btn--secondary"
                data-testid="desktop-exit-cancel"
                onClick={onDismiss}
              >
                <kbd className="hsb-exit-kbd">2</kbd>
                <span>不要</span>
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 className="hsb-exit-title">谱面编辑器还有未保存的修改</h2>
            <p className="hsb-exit-desc">
              关闭客户端前是否保存当前进度？你也可以直接退出或继续编辑。
            </p>
            <div className="hsb-exit-actions hsb-exit-actions--dirty">
              <button
                type="button"
                disabled={closingBusy}
                onClick={onDismiss}
                className="hsb-exit-btn hsb-exit-btn--ghost"
              >
                取消
              </button>
              <button
                type="button"
                disabled={closingBusy}
                onClick={onDiscardAndExit}
                className="hsb-exit-btn hsb-exit-btn--danger"
              >
                {closingAction === 'discard' ? '退出中…' : '不保存退出'}
              </button>
              <button
                type="button"
                disabled={closingBusy}
                onClick={onSaveAndExit}
                className="hsb-exit-btn hsb-exit-btn--primary"
              >
                {closingAction === 'save' ? '保存中…' : '保存并退出'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
