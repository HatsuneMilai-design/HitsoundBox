import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WEB_SETTINGS,
  readWebSettings,
  resetWebSettings,
  subscribeWebSettings,
  WEB_SETTINGS_STORAGE_KEY,
  writeWebSettings,
} from '@/lib/webSettings';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    map,
  };
}

describe('webSettings', () => {
  it('defaults to custom drag cursors enabled and theme cursor, showFps, performanceMode disabled', () => {
    const storage = memoryStorage();
    expect(DEFAULT_WEB_SETTINGS).toEqual({
      customDragCursors: true,
      customThemeCursor: false,
      showFps: false,
      performanceMode: false,
    });
    expect(readWebSettings(storage)).toEqual(DEFAULT_WEB_SETTINGS);
  });

  it('persists partial updates, falls back safely on corrupt JSON, and resets cleanly', () => {
    const storage = memoryStorage();
    let notifications = 0;
    const unsub = subscribeWebSettings(() => { notifications += 1; });

    const updated = writeWebSettings(
      { customThemeCursor: true, showFps: true, performanceMode: true },
      storage,
    );
    expect(updated).toEqual({
      customDragCursors: true,
      customThemeCursor: true,
      showFps: true,
      performanceMode: true,
    });
    expect(readWebSettings(storage)).toEqual({
      customDragCursors: true,
      customThemeCursor: true,
      showFps: true,
      performanceMode: true,
    });
    expect(notifications).toBe(1);

    storage.setItem(WEB_SETTINGS_STORAGE_KEY, '{not-valid-json');
    expect(readWebSettings(storage)).toEqual(DEFAULT_WEB_SETTINGS);

    storage.setItem(
      WEB_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        customDragCursors: 'bad',
        customThemeCursor: true,
        showFps: 'bad',
        performanceMode: 'bad',
      }),
    );
    expect(readWebSettings(storage)).toEqual({
      customDragCursors: true,
      customThemeCursor: true,
      showFps: false,
      performanceMode: false,
    });

    const reset = resetWebSettings(storage);
    expect(reset).toEqual(DEFAULT_WEB_SETTINGS);
    expect(readWebSettings(storage)).toEqual(DEFAULT_WEB_SETTINGS);
    expect(notifications).toBe(2);

    unsub();
  });
});
