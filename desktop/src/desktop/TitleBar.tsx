import { useCallback, useEffect } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useDesktopStore } from './desktopStore';
import {
  closeWindow,
  isTauriRuntime,
  minimizeWindow,
  saveSettings,
  startWindowDrag,
  toggleMaximizeWindow,
} from './tauriApi';
import './TitleBar.css';

interface TitleBarProps {
  onCloseRequest: () => void;
  /**
   * Merged mode: the titlebar collapses to just the window controls floating over the
   * page's own top bar (e.g. the editor header), and empty areas of that bar matched by
   * `dragSurfaceSelector` act as the window drag region instead of a separate 32px strip.
   */
  merged?: boolean;
  dragSurfaceSelector?: string;
  pageTitle?: string;
}

/** Interactive descendants of a merged drag surface never start a window drag. */
const MERGED_DRAG_EXCLUDE = [
  'button',
  'a[href]',
  'input',
  'textarea',
  'select',
  'label',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="tab"]',
  '[role="tablist"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="dialog"]',
  '[data-editor-modal]',
  '[data-no-window-drag]',
  '.editor-anchored-menu',
  '.beatmap-link-field',
  '.live-topbar-group',
  '.live-popover',
].join(',');

export function TitleBar({ onCloseRequest, merged = false, dragSurfaceSelector, pageTitle }: TitleBarProps) {
  const isMaximized = useDesktopStore((s) => s.isMaximized);
  const isFullscreen = useDesktopStore((s) => s.isFullscreen);
  const windowFocused = useDesktopStore((s) => s.windowFocused);
  const animations = useDesktopStore((s) => s.settings.sidebarAnimations);
  const setWindowState = useDesktopStore((s) => s.setWindowState);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const win = getCurrentWindow();
    let disposed = false;
    let resizeSyncTimer: number | null = null;
    let resizeSaveTimer: number | null = null;

    const syncState = async (persistWindowedSize = false) => {
      try {
        const [max, full] = await Promise.all([win.isMaximized(), win.isFullscreen()]);
        if (disposed) return;
        setWindowState({ isMaximized: max, isFullscreen: full });

        if (persistWindowedSize && !max && !full) {
          const [size, scale] = await Promise.all([win.innerSize(), win.scaleFactor()]);
          if (disposed || !Number.isFinite(scale) || scale <= 0) return;
          const width = Math.round(size.width / scale);
          const height = Math.round(size.height / scale);
          if (width < 640 || height < 360) return;
          if (resizeSaveTimer !== null) window.clearTimeout(resizeSaveTimer);
          resizeSaveTimer = window.setTimeout(() => {
            resizeSaveTimer = null;
            if (disposed) return;
            const st = useDesktopStore.getState();
            if (!st.ready || st.settings.displayMode !== 'windowed') return;
            if (st.settings.width === width && st.settings.height === height) return;
            void saveSettings({ width, height })
              .then((saved) => {
                if (!disposed) useDesktopStore.getState().setSettings(saved);
              })
              .catch(() => {});
          }, 480);
        }
      } catch {
        /* ignore */
      }
    };
    void syncState(false);

    const unlistenPromises = [
      win.onResized(() => {
        if (resizeSyncTimer !== null) window.clearTimeout(resizeSyncTimer);
        resizeSyncTimer = window.setTimeout(() => {
          resizeSyncTimer = null;
          if (!disposed) void syncState(true);
        }, 120);
      }),
      win.onFocusChanged(({ payload }) => {
        if (!disposed) setWindowState({ windowFocused: payload });
      }),
    ];

    return () => {
      disposed = true;
      if (resizeSyncTimer !== null) window.clearTimeout(resizeSyncTimer);
      if (resizeSaveTimer !== null) window.clearTimeout(resizeSaveTimer);
      for (const p of unlistenPromises) {
        void p.then((fn) => fn()).catch(() => {});
      }
    };
  }, [setWindowState]);

  const handleMinimize = useCallback(() => {
    void minimizeWindow();
  }, []);

  const handleMaximize = useCallback(async () => {
    const next = await toggleMaximizeWindow();
    setWindowState({ isMaximized: next });
  }, [setWindowState]);

  const handleClose = useCallback(() => {
    if (onCloseRequest) {
      onCloseRequest();
    } else {
      void closeWindow();
    }
  }, [onCloseRequest]);

  // Use the same pointer lifecycle for the standalone and merged title bars.
  useEffect(() => {
    if (isFullscreen) return;
    const selector = merged ? dragSurfaceSelector : '.hsb-titlebar-drag';
    if (!selector) return;
    let origin: { x: number; y: number } | null = null;

    const dragSurfaceOf = (target: EventTarget | null): Element | null => {
      if (!(target instanceof Element)) return null;
      if (target.closest(MERGED_DRAG_EXCLUDE)) return null;
      return target.closest(selector);
    };
    const onPointerDown = (e: PointerEvent) => {
      origin = e.button === 0 && e.isPrimary && dragSurfaceOf(e.target) ? { x: e.clientX, y: e.clientY } : null;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!origin || !e.isPrimary) return;
      if ((e.buttons & 1) === 0) {
        origin = null;
        return;
      }
      if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) >= 3) {
        origin = null;
        void startWindowDrag();
      }
    };
    const clear = () => {
      origin = null;
    };
    const onDoubleClick = (e: MouseEvent) => {
      if (e.button !== 0 || !dragSurfaceOf(e.target)) return;
      origin = null;
      void handleMaximize();
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', clear, true);
    window.addEventListener('pointercancel', clear, true);
    window.addEventListener('blur', clear);
    document.addEventListener('dblclick', onDoubleClick);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', clear, true);
      window.removeEventListener('pointercancel', clear, true);
      window.removeEventListener('blur', clear);
      document.removeEventListener('dblclick', onDoubleClick);
    };
  }, [merged, dragSurfaceSelector, isFullscreen, handleMaximize]);

  if (isFullscreen) return null;

  return (
    <header
      className={`hsb-titlebar ${windowFocused ? 'is-active' : 'is-inactive'} ${
        animations ? 'has-anim' : ''
      } ${isMaximized ? 'is-maximized' : ''} ${merged ? 'is-merged' : ''}`}
      data-testid="desktop-titlebar"
    >
      {!merged && (
        <div className="hsb-titlebar-drag">
          {pageTitle && <span className="hsb-titlebar-context">{pageTitle}</span>}
        </div>
      )}
      <div className="hsb-titlebar-controls">
        <button
          type="button"
          className="hsb-win-btn hsb-win-min"
          aria-label="最小化"
          title="最小化"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleMinimize}
        >
          <svg width="16" height="16" viewBox="-8 -8 16 16" aria-hidden="true">
            <rect x="-5.4" y="0" width="10.8" height="1.8" rx="0.9" fill="currentColor" />
          </svg>
        </button>
        <button
          type="button"
          className="hsb-win-btn hsb-win-max"
          aria-label={isMaximized ? '向下还原' : '最大化'}
          title={isMaximized ? '向下还原' : '最大化'}
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void handleMaximize()}
        >
          {isMaximized ? (
            <svg width="16" height="16" viewBox="-8 -8 16 16" aria-hidden="true">
              <rect
                x="-5.0"
                y="-2.8"
                width="7.8"
                height="7.6"
                rx="2.1"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.55"
              />
              <path
                d="M -2.6 -4.9 L 2.9 -4.9 Q 5.0 -4.9 5.0 -2.8 L 5.0 2.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.55"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="-8 -8 16 16" aria-hidden="true">
              <rect
                x="-5.1"
                y="-4.8"
                width="10.2"
                height="9.6"
                rx="2.7"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.55"
              />
              <rect x="-2.5" y="-2.55" width="5.0" height="1.25" rx="0.625" fill="currentColor" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="hsb-win-btn hsb-win-close"
          aria-label="关闭"
          title="关闭"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleClose}
        >
          <svg width="16" height="16" viewBox="-8 -8 16 16" aria-hidden="true">
            <path
              d="M -4.35 -4.35 L 4.35 4.35 M 4.35 -4.35 L -4.35 4.35"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
    </header>
  );
}
