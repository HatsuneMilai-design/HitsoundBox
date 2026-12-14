// 全屏屏蔽浏览器快捷键（2026-10-08 用户要求「尝试屏蔽掉浏览器自带的所有快捷键」）。
// - 全屏 + Keyboard Lock（navigator.keyboard.lock，Chrome / Edge 等 Chromium）：Ctrl+W / Ctrl+T / Ctrl+N
//   这类平时网页拦不住的组合也先交给页面；短按 Esc 也交给页面，按住 Esc 约 2 秒退出全屏（浏览器规定）。
//   Firefox / Safari 没有键盘锁定：只能拦网页本来就能拦的那部分。Ctrl+Alt+Del 等系统组合任何浏览器都拦不住。
// - 全屏期间在捕获阶段 keydown 上 preventDefault 拦浏览器默认动作；不 stopPropagation——编辑器自己的快捷键
//   （shortcutManager 不看 defaultPrevented）照常收到。输入框里打字 / 复制粘贴 / 撤销 / 光标移动照常。

export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** 输入框里放行的文字编辑组合（Ctrl / Cmd + 键）。 */
const TEXT_EDIT_KEYS = new Set(['a', 'c', 'v', 'x', 'z', 'y', 'backspace', 'delete', 'arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'home', 'end']);
/** 单按就会触发浏览器动作的键：Alt（Firefox 菜单栏）、Win / Cmd。 */
const LONE_MODIFIERS = new Set(['Alt', 'Meta', 'OS']);
/** 编辑区单按触发浏览器动作的键：Firefox 快速查找。 */
const PLAIN_BROWSER_KEYS = new Set(['/', "'"]);

const isFunctionKey = (k: string) => /^F([1-9]|1[0-9]|2[0-4])$/.test(k);

/** 这个按键的浏览器默认动作要不要拦（editable = 焦点在输入框 / 可编辑区）。 */
export function shouldBlockBrowserKey(e: KeyLike, editable: boolean): boolean {
  if (isFunctionKey(e.key) || LONE_MODIFIERS.has(e.key)) return true;
  const printable = e.key.length === 1;
  if (e.ctrlKey || e.metaKey) {
    if (!editable) return true;
    if (e.ctrlKey && e.altKey && printable) return false; // AltGr（Windows 报成 Ctrl+Alt）出字符
    return !TEXT_EDIT_KEYS.has(e.key.toLowerCase());
  }
  if (e.altKey) return editable ? !printable : true;
  return !editable && PLAIN_BROWSER_KEYS.has(e.key);
}

export function isEditableTarget(t: EventTarget | null): boolean {
  const el = t as { tagName?: string; isContentEditable?: boolean } | null;
  if (!el) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || !!el.isContentEditable;
}

/** 挂捕获阶段 keydown 守卫（isActive = 当前是否全屏）。返回解绑函数。 */
export function attachBrowserShortcutGuard(target: Window, isActive: () => boolean): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (!isActive()) return;
    if (shouldBlockBrowserKey(e, isEditableTarget(e.target))) e.preventDefault();
  };
  target.addEventListener('keydown', onKeyDown, true);
  return () => target.removeEventListener('keydown', onKeyDown, true);
}

/** Keyboard Lock API（实验性，TS lib.dom 未收录）。 */
export interface KeyboardLockLike {
  lock(keys?: string[]): Promise<void>;
  unlock(): void;
}

export interface NavigatorWithKeyboard {
  keyboard?: KeyboardLockLike;
}

export interface EnterEditorFullscreenOptions {
  /** Cancel pending entry when this editor instance leaves or begins another request. */
  signal?: AbortSignal;
}

export interface EditorFullscreenResult {
  keyboardLocked: boolean;
  cancelled?: boolean;
}

interface FullscreenAttempt {
  cancelled: boolean;
  entered: boolean;
  exitPromise?: Promise<void>;
}

// The fullscreen target is shared by editor instances; a late old request must not exit a newer one.
const fullscreenAttempts = new WeakMap<Document, FullscreenAttempt>();

function unlockKeyboard(nav: NavigatorWithKeyboard) {
  try { nav.keyboard?.unlock?.(); } catch { /* Unlock failure must not block leaving fullscreen. */ }
}

function exitAttempt(doc: Document, attempt: FullscreenAttempt) {
  if (!attempt.exitPromise) attempt.exitPromise = doc.exitFullscreen();
  return attempt.exitPromise;
}

/**
 * Fullscreen followed by keyboard lock. The desktop call without options retains its original
 * request/keyboard-lock sequence; an explicit options object opts into touch-device cancellation.
 * Cancellation cleans a late successful entry, skips keyboard lock, and reports cancelled instead
 * of a browser rejection. The caller must still explicitly exit an already completed session.
 */
export async function enterEditorFullscreen(
  doc: Document,
  nav: NavigatorWithKeyboard,
  options?: EnterEditorFullscreenOptions,
): Promise<EditorFullscreenResult> {
  if (options === undefined) {
    // Switching out of touch mode must not leave an earlier touch attempt owning this session.
    fullscreenAttempts.delete(doc);
    await doc.documentElement.requestFullscreen({ navigationUI: 'hide' });
    if (typeof nav.keyboard?.lock !== 'function') return { keyboardLocked: false };
    try {
      await nav.keyboard.lock();
      return { keyboardLocked: true };
    } catch {
      return { keyboardLocked: false };
    }
  }
  const signal = options.signal;
  const cancelledResult = (): EditorFullscreenResult => ({ keyboardLocked: false, cancelled: true });
  if (signal?.aborted) return cancelledResult();
  const previous = fullscreenAttempts.get(doc);
  if (previous) previous.cancelled = true;
  const attempt: FullscreenAttempt = { cancelled: false, entered: false };
  fullscreenAttempts.set(doc, attempt);
  const cancelled = () => attempt.cancelled || !!signal?.aborted || fullscreenAttempts.get(doc) !== attempt;
  const cleanCancelledEntry = async () => {
    if (!attempt.entered || fullscreenAttempts.get(doc) !== attempt) return;
    unlockKeyboard(nav);
    if (doc.fullscreenElement === doc.documentElement) {
      try { await exitAttempt(doc, attempt); } catch { /* A cancelled entry must not surface a late error. */ }
    }
  };
  const onAbort = () => {
    attempt.cancelled = true;
    void cleanCancelledEntry();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    // If an older owned exit has already started, let it finish before entering a new session.
    // This prevents its asynchronous completion from taking the new editor out of fullscreen.
    if (previous?.exitPromise) {
      try { await previous.exitPromise; } catch { /* A fresh request may still succeed. */ }
      if (cancelled()) return cancelledResult();
    }
    try {
      await doc.documentElement.requestFullscreen({ navigationUI: 'hide' });
    } catch (error) {
      if (cancelled()) return cancelledResult();
      throw error;
    }
    attempt.entered = true;
    if (cancelled()) { await cleanCancelledEntry(); return cancelledResult(); }
    if (doc.fullscreenElement !== doc.documentElement) return cancelledResult();
    if (typeof nav.keyboard?.lock !== 'function') return { keyboardLocked: false };
    let keyboardLocked = false;
    try { await nav.keyboard.lock(); keyboardLocked = true; } catch { /* Fullscreen remains usable without keyboard lock. */ }
    if (cancelled()) { await cleanCancelledEntry(); return cancelledResult(); }
    if (doc.fullscreenElement !== doc.documentElement) {
      unlockKeyboard(nav);
      return cancelledResult();
    }
    return { keyboardLocked };
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function exitEditorFullscreen(doc: Document, nav: NavigatorWithKeyboard): Promise<void> {
  const attempt = fullscreenAttempts.get(doc);
  if (!attempt) {
    nav.keyboard?.unlock?.();
    if (doc.fullscreenElement) await doc.exitFullscreen();
    return;
  }
  if (attempt) attempt.cancelled = true;
  unlockKeyboard(nav);
  if (doc.fullscreenElement) {
    if (attempt && doc.fullscreenElement === doc.documentElement) await exitAttempt(doc, attempt);
    else await doc.exitFullscreen();
  }
}
