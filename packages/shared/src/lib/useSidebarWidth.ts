import { useCallback, useEffect, useRef, useState } from 'react';
import { acquireActiveDragCursor } from './customCursors';

export interface SidebarWidthOptions {
  storageKey: string;
  defaultWidth: number;
  min: number;
  max: number;
  step?: number;
}
export function clampWidth(width: number, min: number, max: number): number {
  return Number.isFinite(width) ? Math.min(max, Math.max(min, Math.round(width))) : min;
}
function readStored(key: string): number | null {
  try { const value = localStorage.getItem(key); return value && Number.isFinite(Number(value)) ? Number(value) : null; }
  catch { return null; }
}
/** 与侧栏组件分离以支持Fast Refresh；ref只由实际宽度变更写入，不在render期间赋值。 */
export function useSidebarWidth({ storageKey, defaultWidth, min, max, step = 16 }: SidebarWidthOptions) {
  const [width, setWidthState] = useState(() => clampWidth(readStored(storageKey) ?? defaultWidth, min, max));
  const widthRef = useRef(width);
  const setWidth = useCallback((value: number, persist = true) => {
    const clamped = clampWidth(value, min, max); widthRef.current = clamped; setWidthState(clamped);
    if (persist) { try { localStorage.setItem(storageKey, String(clamped)); } catch { /* 存储不可用不影响调整 */ } }
  }, [storageKey, min, max]);
  useEffect(() => {
    const resize = () => setWidth(widthRef.current);
    window.addEventListener('resize', resize); return () => window.removeEventListener('resize', resize);
  }, [setWidth]);
  const reset = useCallback(() => setWidth(defaultWidth), [setWidth, defaultWidth]);
  const nudge = useCallback((delta: number) => setWidth(widthRef.current + delta), [setWidth]);
  const handleProps = {
    role: 'separator' as const, 'aria-orientation': 'vertical' as const, 'aria-label': '调整侧栏宽度',
    'aria-valuenow': width, 'aria-valuemin': min, 'aria-valuemax': max, tabIndex: 0, onDoubleClick: reset,
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === 'ArrowLeft') { event.preventDefault(); nudge(-step); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); nudge(step); }
      else if (event.key === 'Home') { event.preventDefault(); setWidth(min); }
      else if (event.key === 'End') { event.preventDefault(); setWidth(max); }
    },
    onMouseDown: (event: React.MouseEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX, startWidth = widthRef.current;
      const previousSelect = document.body.style.userSelect, previousCursor = document.body.style.cursor;
      document.body.style.userSelect = 'none'; document.body.style.cursor = 'col-resize';
      const releaseCursor = acquireActiveDragCursor('col-resize');
      let finished = false;
      const cleanup = () => {
        if (finished) return false;
        finished = true;
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        window.removeEventListener('blur', cancel);
        document.body.style.userSelect = previousSelect;
        document.body.style.cursor = previousCursor;
        releaseCursor();
        return true;
      };
      const move = (next: MouseEvent) => setWidth(startWidth + next.clientX - startX, false);
      const up = (next: MouseEvent) => {
        if (!cleanup()) return;
        setWidth(startWidth + next.clientX - startX);
      };
      const cancel = () => { cleanup(); };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
      window.addEventListener('blur', cancel);
    },
  };
  return { width, setWidth, reset, handleProps };
}
