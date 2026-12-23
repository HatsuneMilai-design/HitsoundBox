import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@/store', () => ({ useStore: vi.fn() }));
vi.mock('@/lib/api', () => ({ fetchAdminDesktopReleaseApi: vi.fn() }));

function denySiteStorage() {
  vi.stubGlobal('window', {
    get localStorage(): Storage {
      throw new DOMException('Site storage disabled', 'SecurityError');
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('initializes the desktop store with default preferences when the storage getter throws', async () => {
  denySiteStorage();
  const store = await import('@/desktop/desktopStore');
  expect(store.loadBeatmapLibraryPrefs()).toEqual(store.DEFAULT_BEATMAP_PREFS);
  expect(() => store.saveBeatmapLibraryPrefs(store.DEFAULT_BEATMAP_PREFS)).not.toThrow();
});

it('initializes the updater and tolerates skipped-version changes when storage is disabled', async () => {
  await import('@/desktop/desktopStore');
  denySiteStorage();
  const updater = await import('@/desktop/updater');
  expect(updater.loadSkippedVersion()).toBeNull();
  expect(() => updater.saveSkippedVersion('1.2.3')).not.toThrow();
  expect(() => updater.saveSkippedVersion(null)).not.toThrow();
});
