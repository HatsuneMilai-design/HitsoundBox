/**
 * 指针焦点释放守卫（桌面客户端与网页端共用）：
 * 1. 鼠标 / 触控点击按钮或非文本控件后，释放其 DOM 焦点，避免残留粉色 :focus-visible 框，
 *    也避免之后在画布 / 时间轴操作时按 Space、Enter 或方向键被旧按钮拦截。
 * 2. 鼠标移出当前获焦的非文本控件到其它区域时（例如弹窗/菜单关闭恢复焦点后移动鼠标），
 *    自动释放旧控件焦点，让键盘输入始终跟随当前操作区。
 * 3. 保留键盘 Tab 导航、文本输入框（input/textarea/contenteditable）、原生 select、
 *    已展开触发器（aria-expanded="true"）以及弹窗/菜单内部焦点的完整可用性。
 */

const NON_TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  'button',
  'submit',
  'reset',
  'checkbox',
  'radio',
  'range',
  'color',
]);

const TRANSIENT_ROLES: ReadonlySet<string> = new Set([
  'button',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'switch',
  'option',
  'treeitem',
]);

const OVERLAY_CONTAINER_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"]';

export function isTransientPointerControl(el: Element | null): el is HTMLElement {
  if (!el) return false;
  const htmlEl = el as HTMLElement;
  if (typeof htmlEl.blur !== 'function' || htmlEl.isContentEditable) return false;

  const tag = htmlEl.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return false;
  if (tag === 'INPUT') {
    const type = (htmlEl.getAttribute('type') ?? (htmlEl as HTMLInputElement).type ?? 'text').toLowerCase();
    return NON_TEXT_INPUT_TYPES.has(type);
  }
  if (tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A') return true;

  const role = htmlEl.getAttribute('role')?.toLowerCase();
  return !!role && TRANSIENT_ROLES.has(role);
}

function isExpandedTrigger(el: Element): boolean {
  return el.getAttribute('aria-expanded') === 'true';
}

function isInsideOverlayContainer(el: Element): boolean {
  return typeof el.closest === 'function' && !!el.closest(OVERLAY_CONTAINER_SELECTOR);
}

function isNode(target: EventTarget | null): target is Node {
  return !!target && typeof (target as Node).nodeType === 'number';
}

function findTransientControl(target: EventTarget | null): HTMLElement | null {
  if (!isNode(target)) return null;
  let cur: Element | null = target.nodeType === 1 ? (target as Element) : target.parentElement;
  while (cur) {
    if (isTransientPointerControl(cur)) return cur;
    cur = cur.parentElement;
  }
  return null;
}

export function installPointerFocusGuard(doc: Document = document): () => void {
  let pendingBlurTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPointerDownControl: HTMLElement | null = null;

  const clearPending = () => {
    if (pendingBlurTimer !== null) {
      clearTimeout(pendingBlurTimer);
      pendingBlurTimer = null;
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === '') return;
    lastPointerDownControl = findTransientControl(e.target);

    const active = doc.activeElement;
    if (!active || active === doc.body || active === doc.documentElement) return;
    if (!isTransientPointerControl(active) || isExpandedTrigger(active) || isInsideOverlayContainer(active)) return;
    if (isNode(e.target) && active.contains(e.target)) return;
    active.blur();
  };

  const onClick = (e: MouseEvent) => {
    // 键盘 Enter / Space 触发的合成点击 detail 为 0，保留键盘焦点流。
    if (e.detail === 0) return;
    const active = doc.activeElement;
    if (!isTransientPointerControl(active) || isExpandedTrigger(active)) return;

    const clickedControl = findTransientControl(e.target);
    if (
      active === clickedControl ||
      active === lastPointerDownControl ||
      (isNode(e.target) && active.contains(e.target))
    ) {
      active.blur();
      lastPointerDownControl = null;
      clearPending();
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerType === '') return;
    const pressed = lastPointerDownControl;
    if (!pressed) return;
    clearPending();
    pendingBlurTimer = setTimeout(() => {
      pendingBlurTimer = null;
      if (lastPointerDownControl === pressed) lastPointerDownControl = null;
      const active = doc.activeElement;
      if (active === pressed && isTransientPointerControl(active) && !isExpandedTrigger(active)) {
        active.blur();
      }
    }, 0);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    const active = doc.activeElement;
    if (!active || active === doc.body || active === doc.documentElement) return;
    if (!isTransientPointerControl(active) || isExpandedTrigger(active) || isInsideOverlayContainer(active)) return;
    if (isNode(e.target) && active.contains(e.target)) return;
    active.blur();
  };

  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('pointerup', onPointerUp, true);
  doc.addEventListener('click', onClick, false);
  doc.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });

  return () => {
    clearPending();
    lastPointerDownControl = null;
    doc.removeEventListener('pointerdown', onPointerDown, true);
    doc.removeEventListener('pointerup', onPointerUp, true);
    doc.removeEventListener('click', onClick, false);
    doc.removeEventListener('pointermove', onPointerMove, true);
  };
}
