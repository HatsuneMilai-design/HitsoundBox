import { useSyncExternalStore } from 'react';

export const WEB_SETTINGS_STORAGE_KEY = 'hsb-web-settings-v1';

export interface WebSettings {
  customDragCursors: boolean;
  customThemeCursor: boolean;
  showFps: boolean;
  performanceMode: boolean;
}

export const DEFAULT_WEB_SETTINGS: WebSettings = {
  customDragCursors: true,
  customThemeCursor: false,
  showFps: false,
  performanceMode: false,
};

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const listeners = new Set<() => void>();
let cachedSnapshot: WebSettings = DEFAULT_WEB_SETTINGS;

function defaultStorage(): StorageLike | undefined {
  try {
    return typeof window !== 'undefined' ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

function normalizeWebSettings(raw: unknown): WebSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_WEB_SETTINGS };
  const record = raw as Record<string, unknown>;
  return {
    customDragCursors:
      typeof record.customDragCursors === 'boolean'
        ? record.customDragCursors
        : DEFAULT_WEB_SETTINGS.customDragCursors,
    customThemeCursor:
      typeof record.customThemeCursor === 'boolean'
        ? record.customThemeCursor
        : DEFAULT_WEB_SETTINGS.customThemeCursor,
    showFps:
      typeof record.showFps === 'boolean'
        ? record.showFps
        : DEFAULT_WEB_SETTINGS.showFps,
    performanceMode:
      typeof record.performanceMode === 'boolean'
        ? record.performanceMode
        : DEFAULT_WEB_SETTINGS.performanceMode,
  };
}

export function readWebSettings(storage?: Pick<Storage, 'getItem'>): WebSettings {
  const store = storage ?? defaultStorage();
  if (!store) return { ...DEFAULT_WEB_SETTINGS };
  try {
    const raw = store.getItem(WEB_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WEB_SETTINGS };
    return normalizeWebSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_WEB_SETTINGS };
  }
}

function syncCachedSnapshot(next: WebSettings): void {
  if (
    next.customDragCursors === cachedSnapshot.customDragCursors &&
    next.customThemeCursor === cachedSnapshot.customThemeCursor &&
    next.showFps === cachedSnapshot.showFps &&
    next.performanceMode === cachedSnapshot.performanceMode
  ) {
    return;
  }
  cachedSnapshot = next;
}

export function writeWebSettings(
  patch: Partial<WebSettings>,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): WebSettings {
  const store = storage ?? defaultStorage();
  const next = normalizeWebSettings({ ...readWebSettings(store), ...patch });
  if (store) {
    try {
      store.setItem(WEB_SETTINGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore private mode / quota */
    }
  }
  if (!storage || storage === defaultStorage()) {
    syncCachedSnapshot(next);
  }
  listeners.forEach((fn) => fn());
  return next;
}

export function resetWebSettings(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): WebSettings {
  const store = storage ?? defaultStorage();
  const next = { ...DEFAULT_WEB_SETTINGS };
  if (store) {
    try {
      store.removeItem(WEB_SETTINGS_STORAGE_KEY);
    } catch {
      /* ignore private mode / quota */
    }
  }
  if (!storage || storage === defaultStorage()) {
    syncCachedSnapshot(next);
  }
  listeners.forEach((fn) => fn());
  return next;
}

export function subscribeWebSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getWebSettingsSnapshot(): WebSettings {
  const next = readWebSettings();
  syncCachedSnapshot(next);
  return cachedSnapshot;
}

export function useWebSettings(): WebSettings {
  return useSyncExternalStore(
    subscribeWebSettings,
    getWebSettingsSnapshot,
    () => DEFAULT_WEB_SETTINGS,
  );
}
