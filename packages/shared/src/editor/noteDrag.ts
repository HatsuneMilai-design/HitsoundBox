import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';

type Position = { x: number; y: number };
type Baseline = { startX: number; startY: number; origX: number; origY: number };

export function startNoteDrag(
  e: ReactPointerEvent<HTMLDivElement>,
  floatingDragRef: RefObject<Baseline | null>,
  dragCleanupRef: RefObject<(() => void) | null>,
  origin: Position | ((x: number, y: number) => Position),
  move: (x: number, y: number) => void,
) {
  if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
  e.preventDefault();
  dragCleanupRef.current?.();
  const { pointerId, clientX: startX, clientY: startY } = e;
  if (typeof origin !== 'function') {
    floatingDragRef.current = { startX, startY, origX: origin.x, origY: origin.y };
  }

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    const drag = floatingDragRef.current;
    if (!drag) {
      if (typeof origin !== 'function' || Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
      const pos = origin(ev.clientX, ev.clientY);
      floatingDragRef.current = { startX: ev.clientX, startY: ev.clientY, origX: pos.x, origY: pos.y };
      return;
    }
    move(drag.origX + (ev.clientX - drag.startX), drag.origY + (ev.clientY - drag.startY));
  };
  const onEnd = (ev: PointerEvent) => {
    if (ev.pointerId === pointerId) cleanup();
  };
  const cleanup = () => {
    floatingDragRef.current = null;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onEnd);
    window.removeEventListener('pointercancel', onEnd);
    window.removeEventListener('blur', cleanup);
    if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
  };
  dragCleanupRef.current = cleanup;
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onEnd);
  window.addEventListener('pointercancel', onEnd);
  window.addEventListener('blur', cleanup);
}
