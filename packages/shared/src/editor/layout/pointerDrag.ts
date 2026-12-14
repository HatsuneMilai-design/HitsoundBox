import { acquireActiveDragCursor } from '../../lib/customCursors';

// 拖动期间的全局指针监听（可拆卡片 / 时间轴下沿共用）：期间禁止选中文字、统一光标；
// 松手 / 取消时收尾（取消时 onEnd 收到 null）。

export function trackPointer(
  onMove: (e: PointerEvent) => void,
  onEnd: (e: PointerEvent | null) => void,
  cursor: string,
): () => void {
  const body = document.body.style;
  const prevSelect = body.userSelect;
  const prevCursor = body.cursor;
  body.userSelect = 'none';
  body.cursor = cursor;
  const releaseCursor = acquireActiveDragCursor(cursor);
  let finished = false;
  const done = (e: PointerEvent | null) => {
    if (finished) return;
    finished = true;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('blur', cancel);
    body.userSelect = prevSelect;
    body.cursor = prevCursor;
    releaseCursor();
    onEnd(e);
  };
  const up = (e: PointerEvent) => done(e);
  const cancel = () => done(null);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('blur', cancel);
  return cancel;
}
