// Unified HitsoundBox Desktop (Tauri v2 single-WebView SPA) bridge.
// Preserves the hitsoundboxDesktop contract for EditorView, WorkshopPage, SkinDialog,
// HelpButton and AdminPage while routing desktop actions directly in-process & via Tauri IPC.

import { SIGNED_IN_COOKIE, clearSignedInCookie } from './signedIn';

export interface DesktopShellCapabilities {
  hideTopNav?: boolean;
  hideEditorNav?: boolean;
  hideEditorHelpMenu?: boolean;
  sidebarNav?: boolean;
  hideHelpButton?: boolean;
  localServer?: boolean;
}

export interface HitsoundboxDesktopBridge {
  version: string;
  shell?: DesktopShellCapabilities;
  signedIn?: boolean;
  user?: Record<string, unknown> | null;
  postMessage: (msg: Record<string, unknown>) => void;
}

export type DesktopHostMessage = Record<string, unknown> & { type?: string };

declare global {
  interface Window {
    hitsoundboxDesktop?: HitsoundboxDesktopBridge;
    __hsbPendingHostMessages?: DesktopHostMessage[];
  }
}

type OutboundHandler = (msg: Record<string, unknown>) => void;
let outboundHandler: OutboundHandler | null = null;
let publicSiteOriginOverride: string | null = null;

export function registerDesktopOutboundHandler(handler: OutboundHandler | null): void {
  outboundHandler = handler;
}

export function setDesktopPublicOrigin(origin: string | null): void {
  const clean = typeof origin === 'string' ? origin.trim().replace(/\/+$/, '') : '';
  publicSiteOriginOverride = /^https?:\/\//i.test(clean) ? clean : null;
}

/**
 * Public web origin for shareable URLs and provenance metadata.
 * In the desktop app (which serves UI from http://127.0.0.1:<port>), resolves to
 * the configured cloud origin (default https://hitsoundbox.com).
 */
export function getPublicSiteOrigin(): string {
  if (publicSiteOriginOverride) return publicSiteOriginOverride;
  if (getDesktopShell()?.localServer) return 'https://hitsoundbox.com';
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin;
  return 'https://hitsoundbox.com';
}

/**
 * Install the desktop bridge synchronously at startup before React mounts,
 * so TopBar, EditorView, SkinDialog and HelpButton render cleanly on frame 1.
 */
export function installTauriDesktopBridge(): void {
  if (typeof window === 'undefined') return;
  if (!window.hitsoundboxDesktop) {
    window.hitsoundboxDesktop = {
      version: '1.0.0-tauri',
      shell: {
        hideTopNav: true,
        hideEditorNav: true,
        hideEditorHelpMenu: true,
        sidebarNav: true,
        hideHelpButton: true,
        localServer: true,
      },
      signedIn: false,
      user: null,
      postMessage(msg: Record<string, unknown>) {
        if (outboundHandler) {
          outboundHandler(msg);
        }
      },
    };
  }
  installDesktopHtmlFlags();
}

export function getDesktopBridge(): HitsoundboxDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  return window.hitsoundboxDesktop ?? null;
}

export function getDesktopShell(): DesktopShellCapabilities | null {
  return getDesktopBridge()?.shell ?? null;
}

export function getDesktopUser<T = Record<string, unknown>>(): T | null {
  const raw = getDesktopBridge()?.user;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = (raw as { id?: unknown }).id;
  if (typeof id !== 'number' || !Number.isFinite(id) || id <= 0) return null;
  return raw as T;
}

export function setDesktopBridgeIdentity(signedIn: boolean, user?: unknown): void {
  const bridge = getDesktopBridge();
  if (!bridge) return;
  bridge.signedIn = signedIn;
  if (!signedIn) {
    bridge.user = null;
  } else if (user && typeof user === 'object' && !Array.isArray(user)) {
    bridge.user = user as Record<string, unknown>;
  } else if (user === null) {
    bridge.user = null;
  }
}

export function isDesktopSidebarNav(): boolean {
  return Boolean(getDesktopShell()?.sidebarNav);
}

export function postDesktopMessage(msg: Record<string, unknown>): boolean {
  const bridge = getDesktopBridge();
  if (!bridge || typeof bridge.postMessage !== 'function') return false;
  try {
    bridge.postMessage(msg);
    return true;
  } catch {
    return false;
  }
}

export function syncDesktopSignedInCookie(signedIn: boolean): void {
  if (typeof document === 'undefined') return;
  if (signedIn) {
    document.cookie = `${SIGNED_IN_COOKIE}=1; Path=/; SameSite=Lax`;
  } else {
    clearSignedInCookie();
  }
}

export function installDesktopHtmlFlags(): void {
  if (typeof document === 'undefined') return;
  const bridge = getDesktopBridge();
  if (!bridge) return;
  if (bridge.shell) {
    document.documentElement.dataset.desktopShell = 'true';
  }
  if (bridge.shell?.hideTopNav) {
    document.documentElement.dataset.desktopNoTopbar = 'true';
  }
  if (bridge.shell?.hideEditorNav) {
    document.documentElement.dataset.desktopNoEditorNav = 'true';
  }
}

// In single-WebView Tauri SPA, views live inside the same React tree — no cross-WebView
// tab delegation is needed (returning false lets Zustand update `view` directly in-place).
export function tryDelegateDesktopView(_currentView: string, _targetView: string): boolean {
  return false;
}

export function tryDelegateDesktopUser(_currentView: string, _osuId: number): boolean {
  return false;
}

export function tryDelegateDesktopLibrary(_currentView: string, _urlPath: string): boolean {
  return false;
}

function normalizeHostMessage(data: unknown): DesktopHostMessage | null {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return data as DesktopHostMessage;
  }
  if (typeof data === 'string') {
    try {
      const parsed = JSON.parse(data) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as DesktopHostMessage;
      }
    } catch {
      return null;
    }
  }
  return null;
}

type HostMessageListener = (msg: DesktopHostMessage) => void;
interface Subscription {
  listener: HostMessageListener;
  types: ReadonlySet<string> | null;
}
const subscriptions = new Set<Subscription>();
const queuedMessages: DesktopHostMessage[] = [];
const MAX_QUEUED_MESSAGES = 32;
// Ephemeral lifecycle notifications must never be queued and replayed onto a newly mounted active view.
const EPHEMERAL_HOST_MESSAGE_TYPES = new Set([
  'hostDeactivated', 'flushBeforeClose', 'cancelSaveTargetPrompt', 'flushWorkshopDraft',
]);

function matchesType(sub: Subscription, type: string | undefined): boolean {
  if (!sub.types) return true;
  return typeof type === 'string' && sub.types.has(type);
}

function enqueueMessage(msg: DesktopHostMessage): void {
  if (typeof msg.type === 'string' && EPHEMERAL_HOST_MESSAGE_TYPES.has(msg.type)) return;
  queuedMessages.push(msg);
  if (queuedMessages.length > MAX_QUEUED_MESSAGES) {
    queuedMessages.splice(0, queuedMessages.length - MAX_QUEUED_MESSAGES);
  }
}

/** Dispatch a host-to-page message inside the unified Tauri SPA (queued if target page is not mounted yet). */
export function emitDesktopHostMessage(raw: DesktopHostMessage): boolean {
  const msg = normalizeHostMessage(raw);
  if (!msg) return false;
  let delivered = false;
  for (const sub of [...subscriptions]) {
    if (!matchesType(sub, msg.type)) continue;
    delivered = true;
    try {
      sub.listener(msg);
    } catch {
      /* ignore individual listener errors */
    }
  }
  if (!delivered) {
    enqueueMessage(msg);
  }
  return delivered;
}

type FlushRequest =
  | { type: 'flushBeforeClose'; requestId: number; save: boolean }
  | { type: 'flushWorkshopDraft'; requestId: string };

function createFlushRequests<Args extends unknown[]>(makeRequest: (...args: Args) => FlushRequest) {
  const pending = new Map<number | string, (saved: boolean) => void>();
  return {
    request(...args: Args): Promise<boolean> {
      const msg = makeRequest(...args);
      return new Promise(resolve => {
        const finish = (saved: boolean) => {
          clearTimeout(timer);
          pending.delete(msg.requestId);
          resolve(saved);
        };
        // Saving may wait for a target choice and a large beatmap export.
        const saving = msg.type === 'flushBeforeClose' && msg.save;
        const timer = setTimeout(() => {
          finish(false);
          if (saving) emitDesktopHostMessage({ type: 'cancelSaveTargetPrompt', requestId: msg.requestId });
        }, saving ? 60_000 : 4000);
        pending.set(msg.requestId, finish);
        if (!emitDesktopHostMessage(msg)) finish(msg.type === 'flushBeforeClose' && !msg.save);
      });
    },
    acknowledge(id: unknown, ok: unknown) {
      if (typeof id === 'number' || typeof id === 'string') pending.get(id)?.(ok === true);
    },
  };
}

let nextEditorRequestId = 0;
export function createEditorFlushRequests() {
  return createFlushRequests((save: boolean) => ({ type: 'flushBeforeClose', requestId: ++nextEditorRequestId, save }));
}

export function createWorkshopDraftFlushRequests() {
  return createFlushRequests(() => ({ type: 'flushWorkshopDraft', requestId: crypto.randomUUID() }));
}

export async function respondToEditorFlush(msg: DesktopHostMessage, flush: (save: boolean) => Promise<boolean>) {
  const { requestId, save } = msg;
  if (typeof requestId !== 'number' || !Number.isSafeInteger(requestId) || typeof save !== 'boolean') return;
  let ok = false;
  try { ok = await flush(save); } catch { /* Return a negative acknowledgement for this request. */ }
  postDesktopMessage({ type: 'flushBeforeCloseDone', requestId, ok });
}

export function subscribeDesktopHostMessages(
  listener: HostMessageListener,
  types?: readonly string[],
): () => void {
  const sub: Subscription = {
    listener,
    types: types && types.length > 0 ? new Set(types) : null,
  };
  subscriptions.add(sub);
  if (queuedMessages.length > 0) {
    const remaining: DesktopHostMessage[] = [];
    const replay: DesktopHostMessage[] = [];
    for (const msg of queuedMessages) {
      if (matchesType(sub, msg.type)) {
        replay.push(msg);
      } else {
        remaining.push(msg);
      }
    }
    queuedMessages.length = 0;
    queuedMessages.push(...remaining);
    for (const msg of replay) {
      queueMicrotask(() => {
        if (subscriptions.has(sub)) sub.listener(msg);
      });
    }
  }
  return () => {
    subscriptions.delete(sub);
  };
}

// Keep save revisions outside React so the lazy library can catch up after a save while unmounted.
const localSaveRevisions = new Map<string, number>();
const localSaveListeners = new Set<() => void>();
const rootKey = (path: string) => path.trim().replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

export function localBeatmapSaveRevision(root: string) {
  return localSaveRevisions.get(rootKey(root)) ?? 0;
}

export function subscribeLocalBeatmapSaves(listener: () => void) {
  localSaveListeners.add(listener);
  return () => { localSaveListeners.delete(listener); };
}

export function notifyLocalBeatmapSave(root: string) {
  if (!root) return;
  localSaveRevisions.set(rootKey(root), localBeatmapSaveRevision(root) + 1);
  for (const listener of localSaveListeners) {
    try { listener(); } catch { /* The disk write already succeeded. */ }
  }
}
