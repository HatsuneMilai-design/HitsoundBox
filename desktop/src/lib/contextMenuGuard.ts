/**
 * 桌面客户端全局原生右键菜单守卫：
 * 仅在生产构建（import.meta.env.PROD）下拦截非文本输入区域的原生右键菜单，
 * 保留文本输入框 / 文本域 / contenteditable 的复制粘贴右键菜单与编辑器原有右键交互。
 */

const NON_TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  'button',
  'submit',
  'reset',
  'checkbox',
  'radio',
  'range',
  'color',
  'file',
  'image',
  'hidden',
]);

const CONTENT_EDITABLE_SELECTOR =
  '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';

function resolveElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== 'object') return null;
  if ('nodeType' in target && (target as Node).nodeType === 3) {
    return (target as Node).parentElement;
  }
  return 'tagName' in target ? (target as Element) : null;
}

export function isEditableContextMenuTarget(target: EventTarget | null): boolean {
  const el = resolveElement(target);
  if (!el) return false;

  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const type = (el.getAttribute('type') ?? (el as HTMLInputElement).type ?? 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  if ((el as HTMLElement).isContentEditable) return true;
  return typeof el.closest === 'function' && el.closest(CONTENT_EDITABLE_SELECTOR) !== null;
}

export function installDesktopContextMenuGuard(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
  options?: { enabled?: boolean },
): () => void {
  const enabled = options?.enabled ?? import.meta.env.PROD;
  if (!enabled || !doc) return () => {};

  const onContextMenu = (event: MouseEvent) => {
    if (event.defaultPrevented || isEditableContextMenuTarget(event.target)) return;
    event.preventDefault();
  };

  doc.addEventListener('contextmenu', onContextMenu, false);
  return () => {
    doc.removeEventListener('contextmenu', onContextMenu, false);
  };
}
