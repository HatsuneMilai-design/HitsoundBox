export const CHUNK_RELOAD_KEY = 'osl-chunk-reload-at';
export const CHUNK_RELOAD_WINDOW_MS = 60_000;

const CHUNK_ERROR = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

export type ErrorMode = 'reloading' | 'chunk' | 'crash';

type ReloadStore = Pick<Storage, 'getItem' | 'setItem'>;

export function isChunkLoadError(error: unknown): boolean {
  return error instanceof Error && CHUNK_ERROR.test(error.message);
}

export function canAutoReload(storage: ReloadStore | null, now: number): boolean {
  if (!storage) return false;
  try {
    const last = Number(storage.getItem(CHUNK_RELOAD_KEY));
    return !(last > 0 && now - last < CHUNK_RELOAD_WINDOW_MS);
  } catch {
    return false;
  }
}

export function markAutoReload(storage: ReloadStore | null, now: number): boolean {
  if (!storage) return false;
  try {
    storage.setItem(CHUNK_RELOAD_KEY, String(now));
    return storage.getItem(CHUNK_RELOAD_KEY) === String(now);
  } catch {
    return false;
  }
}

export function errorMode(error: unknown, storage: ReloadStore | null, now: number): ErrorMode {
  if (!isChunkLoadError(error)) return 'crash';
  return canAutoReload(storage, now) ? 'reloading' : 'chunk';
}

export function sessionStore(): ReloadStore | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}
