import { requestLeave } from './leaveGuard';
import { pathForRoute, routeFromPath } from './route';

const STATE_KEY = 'oslEditorReturn';
const SCROLL_TARGETS = 'main, .osu-scroll, [data-wheel-scroll]';
interface ScrollPosition { index: number; top: number; left: number }
interface ReturnTarget { url: string; scroll: ScrollPosition[] }

let approved: ReturnTarget | null = null;
let scrollToRestore: ReturnTarget | null = null;

function readTarget(value: unknown): ReturnTarget | null {
  if (!value || typeof value !== 'object') return null;
  const target = (value as Record<string, unknown>)[STATE_KEY] as Partial<ReturnTarget> | undefined;
  if (!target || typeof target.url !== 'string') return null;
  try {
    const url = new URL(target.url, window.location.origin);
    const route = routeFromPath(url.pathname);
    if (url.origin !== window.location.origin || route.view === 'editor' || pathForRoute(route) !== url.pathname) return null;
    const scroll = Array.isArray(target.scroll) ? target.scroll.filter(p => p && Number.isSafeInteger(p.index) && p.index >= 0 && Number.isFinite(p.top) && p.top >= 0 && Number.isFinite(p.left) && p.left >= 0).slice(0, 100) : [];
    return { url: url.pathname + url.search + url.hash, scroll };
  } catch { return null; }
}

/** Store the previous same-tab page on this editor history entry, including across refresh. */
export function editorReturnHistoryState() {
  const url = window.location.pathname + window.location.search + window.location.hash;
  const scroll = typeof document === 'undefined' ? [] : Array.from(document.querySelectorAll<HTMLElement>(SCROLL_TARGETS))
    .map((node, index) => ({ index, top: node.scrollTop, left: node.scrollLeft }))
    .filter(p => p.top > 0 || p.left > 0);
  return { [STATE_KEY]: { url, scroll } };
}

/** Ask before moving browser history, so cancelling never changes the URL or loses filters. */
export function requestEditorReturn(fallback: () => void): void {
  if (approved) return;
  const target = readTarget(window.history.state);
  if (!target || window.history.length < 2) { fallback(); return; }
  requestLeave(() => {
    approved = target;
    window.history.back();
  });
}

/** The exact approved destination bypasses only the duplicate popstate leave prompt. */
export function consumeEditorReturn(): boolean {
  const target = approved;
  approved = null;
  if (!target || target.url !== window.location.pathname + window.location.search + window.location.hash) return false;
  scrollToRestore = target;
  return true;
}

/** Restore after the destination mounts; stop as soon as ready or the user interacts. */
export function restoreEditorReturnScroll(): (() => void) | undefined {
  const target = scrollToRestore;
  if (!target || target.url !== window.location.pathname + window.location.search + window.location.hash) return;
  scrollToRestore = null;
  if (!target.scroll.length) return;
  const started = performance.now();
  const stop = () => {
    clearInterval(timer);
    window.removeEventListener('wheel', stop, true);
    window.removeEventListener('pointerdown', stop, true);
    window.removeEventListener('keydown', stop, true);
  };
  const update = () => {
    const nodes = document.querySelectorAll<HTMLElement>(SCROLL_TARGETS);
    let restored = true;
    for (const p of target.scroll) {
      const node = nodes[p.index];
      if (!node) { restored = false; continue; }
      node.scrollTop = p.top; node.scrollLeft = p.left;
      if (Math.abs(node.scrollTop - p.top) > 1 || Math.abs(node.scrollLeft - p.left) > 1) restored = false;
    }
    const loader = document.getElementById('page-loader');
    const ready = !loader || loader.getAttribute('aria-hidden') === 'true';
    if ((ready && restored) || performance.now() - started > 4000) stop();
  };
  const timer = setInterval(update, 50);
  window.addEventListener('wheel', stop, true);
  window.addEventListener('pointerdown', stop, true);
  window.addEventListener('keydown', stop, true);
  update();
  return stop;
}

/** popstate already points at the destination. Keep the entry the guard may need to restore. */
export function captureHistoryEntry() {
  const { pathname, search, hash } = window.location;
  const { state } = window.history;
  // Navigation API indices let us undo a blocked traversal without changing either stack.
  const navigation = (window as Window & { navigation?: {
    currentEntry: { index: number; key: string } | null;
    entries(): { key: string }[];
  } }).navigation;
  const entry = navigation?.currentEntry;
  return () => {
    const current = navigation?.currentEntry;
    if (entry && current && entry.index >= 0 && current.index >= 0 &&
        navigation?.entries()[entry.index]?.key === entry.key) {
      const delta = entry.index - current.index;
      if (delta) window.history.go(delta);
      return;
    }

    // Without indices, a blocked Forward can leave an unrelated page immediately
    // behind the restored editor. Rebuild the validated return pair in that case.
    const target = readTarget(state);
    const location = window.location;
    if (target && target.url !== location.pathname + location.search + location.hash) {
      window.history.pushState(null, '', target.url);
    }
    window.history.pushState(state, '', pathname + search + hash);
  };
}
