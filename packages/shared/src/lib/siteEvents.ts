/**
 * siteEvents.ts — 全站实时失效订阅客户端。
 *
 * 通过 POST /api/events/ticket 获取短期 WebSocket 地址，连接 SiteEventsDO（/api/events/ws），
 * 收到轻量级作用域失效信号后，通知当前激活页面静默热更新数据。
 */
import { useEffect, useRef } from 'react';

export type SiteEventScope =
  | 'libraries'
  | 'library_files'
  | 'official_sounds'
  | 'recommendations'
  | 'comments'
  | 'event_posts'
  | 'mod_queues'
  | 'changelog'
  | 'notifications'
  | 'follows'
  | 'favorites'
  | 'boards'
  | 'transfers'
  | 'workshop'
  | 'settings'
  | 'admin';

export interface SiteEventWireItem {
  scope: SiteEventScope;
  libraryId?: string;
}

export interface SiteEventServerMessage {
  type: 'connected' | 'invalidate';
  ts: number;
  authenticated?: boolean;
  events?: SiteEventWireItem[];
}

type SiteEventListener = (events: SiteEventWireItem[]) => void;
type ReconnectListener = () => void;

const HEARTBEAT_MS = 25_000;
const HEARTBEAT_TIMEOUT_MS = 2 * HEARTBEAT_MS;
const BASE_RETRY_MS = 1_500;
const MAX_RETRY_MS = 30_000;
const TICKET_TIMEOUT_MS = 15_000;

const listeners = new Set<SiteEventListener>();
const reconnectListeners = new Set<ReconnectListener>();
let active = false;
let currentAuthKey: string | null | undefined;
let hasConnectedOnce = false;
let ws: WebSocket | null = null;
let ticketAbort: AbortController | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let openTimer: ReturnType<typeof setTimeout> | null = null;
let lastFrameAt = 0;
let probeTimer: ReturnType<typeof setTimeout> | null = null;
let probeOnResume: (() => void) | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let retryCount = 0;
let connectSeq = 0;
let lifecycleBound = false;

function clearTimers() {
  if (probeTimer !== null) {
    clearTimeout(probeTimer);
    probeTimer = null;
  }
  probeOnResume = null;
  if (openTimer !== null) {
    clearTimeout(openTimer);
    openTimer = null;
  }
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function abortTicketRequest() {
  if (ticketAbort) {
    ticketAbort.abort();
    ticketAbort = null;
  }
}

function closeSocket() {
  abortTicketRequest();
  const current = ws;
  ws = null;
  clearTimers();
  if (current) {
    current.onopen = null;
    current.onmessage = null;
    current.onerror = null;
    current.onclose = null;
    try {
      current.close();
    } catch {
      // ignore
    }
  }
}

function emitToListeners(events: SiteEventWireItem[]) {
  if (events.length === 0) return;
  for (const listener of Array.from(listeners)) {
    try {
      listener(events);
    } catch {
      // ignore listener errors
    }
  }
}

function emitReconnect() {
  for (const listener of Array.from(reconnectListeners)) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

function scheduleReconnect() {
  if (!active || reconnectTimer !== null) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  const delay = Math.min(MAX_RETRY_MS, BASE_RETRY_MS * Math.pow(2, retryCount));
  retryCount = Math.min(retryCount + 1, 6);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (active) void connectNow();
  }, delay);
}

async function connectNow() {
  if (!active) return;
  if (typeof WebSocket === 'undefined' || typeof fetch === 'undefined') return;

  const seq = ++connectSeq;
  closeSocket();

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  ticketAbort = controller;
  const ticketTimer = controller
    ? setTimeout(() => {
        controller.abort();
      }, TICKET_TIMEOUT_MS)
    : null;

  try {
    const res = await fetch('/api/events/ticket', {
      method: 'POST',
      credentials: 'include',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!active || seq !== connectSeq) return;
    if (!res.ok) {
      scheduleReconnect();
      return;
    }
    const data = (await res.json().catch(() => null)) as { wsUrl?: string } | null;
    const wsUrl = typeof data?.wsUrl === 'string' ? data.wsUrl : '';
    if (!wsUrl || !active || seq !== connectSeq) {
      scheduleReconnect();
      return;
    }

    const socket = new WebSocket(wsUrl);
    ws = socket;
    const retrySocket = () => {
      if (ws !== socket) return;
      closeSocket();
      scheduleReconnect();
    };
    openTimer = setTimeout(retrySocket, TICKET_TIMEOUT_MS);

    socket.onopen = () => {
      if (!active || ws !== socket) {
        try {
          socket.close();
        } catch {
          // ignore
        }
        return;
      }
      const isReconnect = hasConnectedOnce;
      hasConnectedOnce = true;
      retryCount = 0;
      clearTimers();
      lastFrameAt = Date.now();
      probeOnResume = () => {
        if (ws !== socket || probeTimer !== null) return;
        probeTimer = setTimeout(retrySocket, 5000);
        try { socket.send('ping'); }
        catch { retrySocket(); }
      };
      heartbeatTimer = setInterval(() => {
        if (ws === socket && socket.readyState === WebSocket.OPEN) {
          if (Date.now() - lastFrameAt >= HEARTBEAT_TIMEOUT_MS) {
            if (probeTimer === null) retrySocket();
            return;
          }
          try {
            socket.send('ping');
          } catch {
            retrySocket();
          }
        }
      }, HEARTBEAT_MS);
      if (isReconnect) emitReconnect();
    };

    socket.onmessage = (ev) => {
      if (ws !== socket) return;
      lastFrameAt = Date.now();
      if (probeTimer !== null) {
        clearTimeout(probeTimer);
        probeTimer = null;
      }
      if (typeof ev.data !== 'string' || ev.data === 'pong') return;
      try {
        const msg = JSON.parse(ev.data) as SiteEventServerMessage;
        if (msg?.type === 'invalidate' && Array.isArray(msg.events)) {
          emitToListeners(msg.events);
        }
      } catch {
        // ignore malformed frames
      }
    };

    socket.onerror = () => {
      // onclose handles reconnect
    };

    socket.onclose = () => {
      if (ws === socket) {
        ws = null;
        clearTimers();
        if (active) scheduleReconnect();
      }
    };
  } catch {
    if (active && seq === connectSeq) scheduleReconnect();
  } finally {
    if (ticketTimer !== null) clearTimeout(ticketTimer);
    if (ticketAbort === controller) ticketAbort = null;
  }
}

function handleVisibilityOrOnline() {
  if (!active) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (ws?.readyState === WebSocket.OPEN && Date.now() - lastFrameAt >= HEARTBEAT_TIMEOUT_MS) {
    probeOnResume?.();
    return;
  }
  if ((!ws && !ticketAbort) || ws?.readyState === WebSocket.CLOSED || ws?.readyState === WebSocket.CLOSING) {
    retryCount = 0;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    void connectNow();
  }
}

function bindLifecycle() {
  if (lifecycleBound || typeof window === 'undefined') return;
  lifecycleBound = true;
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityOrOnline);
  }
  window.addEventListener('online', handleVisibilityOrOnline);
}

function unbindLifecycle() {
  if (!lifecycleBound || typeof window === 'undefined') return;
  lifecycleBound = false;
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityOrOnline);
  }
  window.removeEventListener('online', handleVisibilityOrOnline);
}

export function startSiteEvents(options?: { authKey?: string | null }): void {
  const nextAuthKey = options?.authKey ?? null;
  if (active && currentAuthKey === nextAuthKey) {
    if (!ws && !ticketAbort && reconnectTimer === null) void connectNow();
    return;
  }
  active = true;
  currentAuthKey = nextAuthKey;
  hasConnectedOnce = false;
  retryCount = 0;
  bindLifecycle();
  void connectNow();
}

export function stopSiteEvents(): void {
  active = false;
  currentAuthKey = undefined;
  hasConnectedOnce = false;
  connectSeq++;
  unbindLifecycle();
  closeSocket();
}

export function subscribeSiteEvents(listener: SiteEventListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeSiteEventsReconnect(listener: ReconnectListener): () => void {
  reconnectListeners.add(listener);
  return () => {
    reconnectListeners.delete(listener);
  };
}

export function matchesSiteEventScopes(
  events: readonly SiteEventWireItem[],
  scopes: readonly SiteEventScope[],
  libraryId?: string | number | null,
): boolean {
  if (events.length === 0 || scopes.length === 0) return false;
  const targetId = libraryId != null && String(libraryId).length > 0 ? String(libraryId) : null;
  for (const ev of events) {
    if (!scopes.includes(ev.scope)) continue;
    if (targetId !== null && ev.libraryId != null && String(ev.libraryId) !== targetId) {
      continue;
    }
    return true;
  }
  return false;
}

export function useSiteEvents(
  scopes: readonly SiteEventScope[],
  onInvalidate: (events: SiteEventWireItem[]) => void,
  options?: {
    enabled?: boolean;
    libraryId?: string | number | null;
    debounceMs?: number;
  },
): void {
  const enabled = options?.enabled ?? true;
  const libraryId = options?.libraryId ?? null;
  const debounceMs = options?.debounceMs ?? 350;
  const scopesKey = scopes.join('|');
  const callbackRef = useRef(onInvalidate);
  useEffect(() => {
    callbackRef.current = onInvalidate;
  }, [onInvalidate]);

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pending: SiteEventWireItem[] = [];
    const scopeList = scopesKey ? (scopesKey.split('|') as SiteEventScope[]) : [];

    const unsub = subscribeSiteEvents((events) => {
      if (!matchesSiteEventScopes(events, scopeList, libraryId)) return;
      pending.push(...events);
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const batch = pending;
        pending = [];
        callbackRef.current(batch);
      }, debounceMs);
    });

    return () => {
      unsub();
      if (timer !== null) clearTimeout(timer);
    };
  }, [enabled, scopesKey, libraryId, debounceMs]);
}

export function useActivePageRefresh(options: {
  active: boolean;
  scopes: readonly SiteEventScope[];
  onRefresh: () => void | Promise<void>;
  libraryId?: string | number | null;
  debounceMs?: number;
  enabled?: boolean;
  backgroundRefresh?: boolean;
}): void {
  const {
    active: isActive,
    scopes,
    onRefresh,
    libraryId = null,
    debounceMs = 350,
    enabled = true,
    backgroundRefresh = false,
  } = options;
  const dirtyRef = useRef(false);
  const wasActiveRef = useRef(isActive);
  const onRefreshRef = useRef(onRefresh);
  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  const triggerOrMarkDirty = () => {
    if (!enabled) return;
    const isVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
    if (isVisible && (isActive || backgroundRefresh)) {
      dirtyRef.current = false;
      void onRefreshRef.current();
    } else {
      dirtyRef.current = true;
    }
  };

  useSiteEvents(
    scopes,
    () => {
      triggerOrMarkDirty();
    },
    { enabled, libraryId, debounceMs },
  );

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribeSiteEventsReconnect(() => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        triggerOrMarkDirty();
      }, debounceMs);
    });
    return () => {
      unsub();
      if (timer !== null) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, debounceMs, isActive, backgroundRefresh]);

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return;
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && dirtyRef.current && (isActive || backgroundRefresh)) {
        dirtyRef.current = false;
        void Promise.resolve().then(() => onRefreshRef.current());
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [enabled, isActive, backgroundRefresh]);

  useEffect(() => {
    const prevActive = wasActiveRef.current;
    wasActiveRef.current = isActive;
    if (enabled && !prevActive && isActive && dirtyRef.current && (typeof document === 'undefined' || document.visibilityState !== 'hidden')) {
      dirtyRef.current = false;
      void Promise.resolve().then(() => onRefreshRef.current());
    }
  }, [enabled, isActive]);
}

export function __dispatchSiteEventsForTests(events: SiteEventWireItem[]): void {
  emitToListeners(events);
}

export function __dispatchSiteEventsReconnectForTests(): void {
  emitReconnect();
}

export function __resetSiteEventsForTests(): void {
  stopSiteEvents();
  listeners.clear();
  reconnectListeners.clear();
  hasConnectedOnce = false;
  retryCount = 0;
}
