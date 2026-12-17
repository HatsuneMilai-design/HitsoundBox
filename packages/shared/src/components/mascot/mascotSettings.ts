import { useSyncExternalStore } from 'react';
import type { MascotSize } from './mascotPosition';

export type MascotChatterLevel = 'quiet' | 'normal' | 'chatty';

export interface MascotSettings {
  enabled: boolean;
  /** 手动缩放比例（0.60 ~ 1.50）；null 表示自动默认（100%）。 */
  scale: number | null;
  greetOnVisit: boolean;
  editorChecks: boolean;
  soundBanter: boolean;
  chatterLevel: MascotChatterLevel;
  shareEditorContext: boolean;
}

export const DEFAULT_MASCOT_SETTINGS: MascotSettings = {
  enabled: true,
  scale: null,
  greetOnVisit: true,
  editorChecks: true,
  soundBanter: true,
  chatterLevel: 'normal',
  shareEditorContext: true,
};

export const BASE_MASCOT_SPRITE_SIZE: MascotSize = { width: 198, height: 202 };
export const MASCOT_NARROW_VIEWPORT_MAX_WIDTH = 768;
const SETTINGS_STORAGE_KEY = 'hsb.mascot.settings.v1';
const SCALE_BASE_VERSION = 2;

export function clampMascotScale(raw: number): number {
  if (!Number.isFinite(raw)) return 1;
  return Math.round(Math.min(1.5, Math.max(0.6, raw)) * 100) / 100;
}

export function resolveEffectiveScale(settings: MascotSettings, isCompactWorkspace = false): number {
  if (settings.scale !== null) return clampMascotScale(settings.scale);
  return isCompactWorkspace ? 0.72 : 1;
}

export function resolveSpriteSize(scale: number): MascotSize {
  const safe = clampMascotScale(scale);
  return {
    width: Math.round(BASE_MASCOT_SPRITE_SIZE.width * safe),
    height: Math.round(BASE_MASCOT_SPRITE_SIZE.height * safe),
  };
}

export function chatterConfig(level: MascotChatterLevel): {
  soundChance: number;
  soundCooldownMs: number;
  issueCooldownMs: number;
} {
  if (level === 'quiet') {
    return { soundChance: 0.14, soundCooldownMs: 48_000, issueCooldownMs: 18_000 };
  }
  if (level === 'chatty') {
    return { soundChance: 0.5, soundCooldownMs: 14_000, issueCooldownMs: 6_000 };
  }
  return { soundChance: 0.28, soundCooldownMs: 26_000, issueCooldownMs: 10_000 };
}

export function loadMascotSettings(): MascotSettings {
  try {
    if (typeof window === 'undefined') return DEFAULT_MASCOT_SETTINGS;
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_MASCOT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<MascotSettings> & { scaleBaseVersion?: number };
    const chatterLevel: MascotChatterLevel =
      parsed.chatterLevel === 'quiet' || parsed.chatterLevel === 'chatty' || parsed.chatterLevel === 'normal'
        ? parsed.chatterLevel
        : 'normal';
    const hasCurrentBase = parsed.scaleBaseVersion === SCALE_BASE_VERSION;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      scale:
        hasCurrentBase && typeof parsed.scale === 'number' && Number.isFinite(parsed.scale)
          ? clampMascotScale(parsed.scale)
          : null,
      greetOnVisit: typeof parsed.greetOnVisit === 'boolean' ? parsed.greetOnVisit : true,
      editorChecks: typeof parsed.editorChecks === 'boolean' ? parsed.editorChecks : true,
      soundBanter: typeof parsed.soundBanter === 'boolean' ? parsed.soundBanter : true,
      chatterLevel,
      shareEditorContext: typeof parsed.shareEditorContext === 'boolean' ? parsed.shareEditorContext : true,
    };
  } catch {
    return DEFAULT_MASCOT_SETTINGS;
  }
}

const settingsListeners = new Set<() => void>();
let cachedMascotSettings: MascotSettings = loadMascotSettings();

function sameMascotSettings(a: MascotSettings, b: MascotSettings): boolean {
  return (
    a.enabled === b.enabled &&
    a.scale === b.scale &&
    a.greetOnVisit === b.greetOnVisit &&
    a.editorChecks === b.editorChecks &&
    a.soundBanter === b.soundBanter &&
    a.chatterLevel === b.chatterLevel &&
    a.shareEditorContext === b.shareEditorContext
  );
}

const COLLAPSED_PERSIST_KEY = 'hsb.mascot.collapsed.v2';
const COLLAPSED_LEGACY_SESSION_KEY = 'hsb.mascot.collapsed.v1';

export function loadMascotCollapsed(viewportWidth?: number): boolean {
  try {
    const width =
      viewportWidth ??
      (typeof window !== 'undefined' ? window.innerWidth : 1280);
    if (width <= MASCOT_NARROW_VIEWPORT_MAX_WIDTH) {
      return true;
    }
    if (typeof window === 'undefined') return false;
    const saved = window.localStorage.getItem(COLLAPSED_PERSIST_KEY);
    if (saved === '1') return true;
    if (saved === '0') return false;
    return window.sessionStorage.getItem(COLLAPSED_LEGACY_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

let cachedCollapsed = loadMascotCollapsed();

export function saveMascotCollapsed(collapsed: boolean): void {
  const previous = cachedCollapsed;
  cachedCollapsed = collapsed;
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(COLLAPSED_PERSIST_KEY, collapsed ? '1' : '0');
  } catch {
    /* ignore */
  }
  if (previous !== collapsed) settingsListeners.forEach(listener => listener());
}

/** Automatic inspections sleep while their consumer is hidden; explicit inspection remains available. */
function subscribeInspectionVisibility(listener: () => void): () => void {
  const unsubscribe = subscribeMascotSettings(listener);
  document.addEventListener('visibilitychange', listener);
  const storageChanged = () => {
    cachedCollapsed = loadMascotCollapsed();
    getMascotSettingsSnapshot();
    listener();
  };
  window.addEventListener('storage', storageChanged);
  return () => {
    unsubscribe();
    document.removeEventListener('visibilitychange', listener);
    window.removeEventListener('storage', storageChanged);
  };
}

function automaticChecksVisible(): boolean {
  return cachedMascotSettings.enabled && cachedMascotSettings.editorChecks && !cachedCollapsed && !document.hidden;
}

export function useAutomaticMascotChecks(): boolean {
  return useSyncExternalStore(subscribeInspectionVisibility, automaticChecksVisible, () => false);
}

export function saveMascotSettings(settings: MascotSettings): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({ ...settings, scaleBaseVersion: SCALE_BASE_VERSION }),
      );
    }
  } catch {
    /* ignore */
  }
  if (!sameMascotSettings(cachedMascotSettings, settings)) {
    cachedMascotSettings = settings;
    settingsListeners.forEach((fn) => fn());
  }
}

export function setMascotEnabled(enabled: boolean): MascotSettings {
  const current = loadMascotSettings();
  const next: MascotSettings = { ...current, enabled };
  saveMascotSettings(next);
  return next;
}

export function subscribeMascotSettings(listener: () => void): () => void {
  settingsListeners.add(listener);
  return () => {
    settingsListeners.delete(listener);
  };
}

export function getMascotSettingsSnapshot(): MascotSettings {
  const fresh = loadMascotSettings();
  if (!sameMascotSettings(cachedMascotSettings, fresh)) {
    cachedMascotSettings = fresh;
  }
  return cachedMascotSettings;
}

export function useMascotSettings(): MascotSettings {
  return useSyncExternalStore(
    subscribeMascotSettings,
    getMascotSettingsSnapshot,
    () => DEFAULT_MASCOT_SETTINGS,
  );
}
