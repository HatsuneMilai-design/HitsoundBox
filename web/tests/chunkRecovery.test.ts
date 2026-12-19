import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CHUNK_RELOAD_KEY,
  CHUNK_RELOAD_WINDOW_MS,
  canAutoReload,
  errorMode,
  isChunkLoadError,
  markAutoReload,
} from '../src/lib/chunkRecovery';

const memory = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
};

const broken = {
  getItem: (): string | null => { throw new Error('SecurityError'); },
  setItem: () => { throw new Error('QuotaExceededError'); },
};

const chunkError = new TypeError('Failed to fetch dynamically imported module: https://hitsoundbox.com/assets/EditorView-CAkOsrWy.js');

describe('发布后旧分包失效的恢复', () => {
  it('识别 Chromium／Firefox／Safari 的动态 import 失败与 Vite CSS 预加载失败', () => {
    for (const error of [
      chunkError,
      new TypeError('error loading dynamically imported module: https://hitsoundbox.com/assets/EditorView-CAkOsrWy.js'),
      new TypeError('Importing a module script failed.'),
      new Error('Unable to preload CSS for /assets/EditorView-KXQ0sDPw.css'),
    ]) expect(isChunkLoadError(error)).toBe(true);
  });

  it('普通渲染错误与非 Error 值不算分包失败', () => {
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'map')"))).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
    expect(errorMode(new Error('boom'), memory(), 1000)).toBe('crash');
  });

  it('首次分包失败自动刷新并记下时间', () => {
    const storage = memory();
    expect(errorMode(chunkError, storage, 1000)).toBe('reloading');
    expect(markAutoReload(storage, 1000)).toBe(true);
    expect(storage.getItem(CHUNK_RELOAD_KEY)).toBe('1000');
  });

  it('刷新后 60 秒内仍失败就显示错误页，过了窗口才再次自动刷新', () => {
    const storage = memory({ [CHUNK_RELOAD_KEY]: '1000' });
    expect(errorMode(chunkError, storage, 1000 + CHUNK_RELOAD_WINDOW_MS - 1)).toBe('chunk');
    expect(errorMode(chunkError, storage, 1000 + CHUNK_RELOAD_WINDOW_MS)).toBe('reloading');
    expect(canAutoReload(storage, 500)).toBe(false);
    expect(canAutoReload(memory({ [CHUNK_RELOAD_KEY]: 'garbage' }), 1000)).toBe(true);
  });

  it('拿不到或写不进 sessionStorage 时不自动刷新，避免无法防止循环', () => {
    expect(errorMode(chunkError, null, 1000)).toBe('chunk');
    expect(errorMode(chunkError, broken, 1000)).toBe('chunk');
    expect(markAutoReload(null, 1000)).toBe(false);
    expect(markAutoReload(broken, 1000)).toBe(false);
  });

  it('页面区按显示中的页面重置，根节点另有一层兜底', () => {
    expect(readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')).toMatch(/<AppErrorBoundary resetKey=\{shown\.key\}>\s*<Suspense fallback=\{pageFallback\}>/);
    expect(readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8')).toMatch(/<AppErrorBoundary>\s*<App \/>\s*<\/AppErrorBoundary>/);
  });
});

it('shares the error boundary cooldown with Vite preload failures', () => {
  const source = readFileSync('src/main.tsx', 'utf8');
  expect(source).not.toContain('hsb:preload-reload-at');
  expect(source).toContain('canAutoReload(storage, now)');
  expect(source).toContain('markAutoReload(storage, now)');
});
