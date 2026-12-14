import { useSyncExternalStore } from 'react';

export const EDITOR_QUEUE_PREFS_KEY = 'hsb-editor-queue-prefs-v1';

export interface EditorQueuePrefs {
  autoOpenQueuePanel: boolean;
}

const DEFAULT_PREFS: EditorQueuePrefs = {
  autoOpenQueuePanel: true,
};

let cachedPrefs: EditorQueuePrefs = readEditorQueuePrefs();
const listeners = new Set<() => void>();

export function readEditorQueuePrefs(): EditorQueuePrefs {
  try {
    const raw = localStorage.getItem(EDITOR_QUEUE_PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<EditorQueuePrefs> | null;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PREFS };
    return {
      autoOpenQueuePanel:
        typeof parsed.autoOpenQueuePanel === 'boolean'
          ? parsed.autoOpenQueuePanel
          : DEFAULT_PREFS.autoOpenQueuePanel,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function writeEditorQueuePrefs(patch: Partial<EditorQueuePrefs>): EditorQueuePrefs {
  const next: EditorQueuePrefs = {
    ...readEditorQueuePrefs(),
    ...patch,
  };
  cachedPrefs = next;
  try {
    localStorage.setItem(EDITOR_QUEUE_PREFS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  for (const fn of listeners) fn();
  return next;
}

export function resetEditorQueuePrefs(): EditorQueuePrefs {
  return writeEditorQueuePrefs(DEFAULT_PREFS);
}

export function subscribeEditorQueuePrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useEditorQueuePrefs(): EditorQueuePrefs {
  return useSyncExternalStore(
    subscribeEditorQueuePrefs,
    () => cachedPrefs,
    () => DEFAULT_PREFS,
  );
}
