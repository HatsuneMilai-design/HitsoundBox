export function createSidebarHoverGuard() {
  let pointerDragActive = false;
  let internalDragActive = false;
  let externalDragDepth = 0;

  function reset() {
    pointerDragActive = false;
    internalDragActive = false;
    externalDragDepth = 0;
  }

  function releasePointer() {
    pointerDragActive = false;
  }

  function isDragActive(buttons?: number) {
    return (buttons ?? 0) !== 0 || internalDragActive || externalDragDepth > 0 ||
      (buttons === undefined && pointerDragActive);
  }

  return {
    onPointerDown() { pointerDragActive = true; },
    onPointerUp: releasePointer,
    onPointerCancel: releasePointer,
    onDragStart() { internalDragActive = true; },
    onDragEnter() { externalDragDepth += 1; },
    onDragLeave(relatedTargetIsNull = false) {
      externalDragDepth = relatedTargetIsNull ? 0 : Math.max(0, externalDragDepth - 1);
    },
    onDragEnd: reset,
    onDrop: reset,
    onWindowBlur: reset,
    reset,
    isDragActive,
    canExpandOnMouseMove(buttons: number) {
      if (buttons !== 0) return false;
      reset();
      return true;
    },
    canExpandOnMouseEnter(buttons: number) {
      if (buttons === 0) releasePointer();
      return !isDragActive(buttons);
    },
  };
}

export type SidebarHoverGuard = ReturnType<typeof createSidebarHoverGuard>;

export function attachSidebarDragListeners(
  win: EventTarget,
  doc: EventTarget & Pick<Document, 'hidden'>,
  guard: SidebarHoverGuard,
) {
  const capture = { capture: true };
  const listeners: [string, EventListener][] = [
    ['pointerdown', guard.onPointerDown],
    ['mousedown', guard.onPointerDown],
    ['pointerup', guard.onPointerUp],
    ['mouseup', guard.onPointerUp],
    ['pointercancel', guard.onPointerCancel],
    ['dragstart', guard.onDragStart],
    ['dragenter', guard.onDragEnter],
    ['dragleave', event => guard.onDragLeave((event as DragEvent).relatedTarget === null)],
    ['dragend', guard.onDragEnd],
    ['drop', guard.onDrop],
    ['blur', event => { if (event.target === win) guard.onWindowBlur(); }],
  ];
  const onVisibilityChange = () => {
    if (doc.hidden) guard.reset();
  };
  for (const [type, listener] of listeners) win.addEventListener(type, listener, capture);
  doc.addEventListener('visibilitychange', onVisibilityChange, capture);
  return () => {
    for (const [type, listener] of listeners) win.removeEventListener(type, listener, capture);
    doc.removeEventListener('visibilitychange', onVisibilityChange, capture);
  };
}
