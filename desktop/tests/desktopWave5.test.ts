import React, { createElement, type EffectCallback } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useDesktopStore } from '@/desktop/desktopStore';
import { LocalBeatmapLibraryPage } from '@/desktop/LocalBeatmapLibraryPage';

const effects = vi.hoisted(() => [] as EffectCallback[]);
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  useEffect: (effect: EffectCallback) => { effects.push(effect); },
}));
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import type { Update } from '@tauri-apps/plugin-updater';
import * as native from '@/desktop/tauriApi';
import * as bridge from '@/lib/desktopBridge';
import { useFrontendOtaStore } from '@/desktop/frontendOta';
import { checkForAppUpdate, setUpdaterDepsForTests, useUpdaterStore } from '@/desktop/updater';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), invoke,
}));
const ready: native.FrontendOtaCheckResult = {
  status: 'readyToApply', bundleVersion: 'web-2', notes: null, pubDate: null, requiredShellVersion: null,
  otaStatus: { shellVersion: '1.0.0', activeBundleVersion: null, pendingBundleVersion: 'web-2',
    pendingNotes: null, pendingPubDate: null, lastGoodBundleVersion: null, usingOta: false, bootConfirmed: true },
};

beforeEach(() => {
  useUpdaterStore.getState().reset();
  useFrontendOtaStore.setState(useFrontendOtaStore.getInitialState());
  vi.spyOn(native, 'isTauriRuntime').mockReturnValue(true);
});
afterEach(() => {
  setUpdaterDepsForTests(null);
  vi.restoreAllMocks();
});

it.each(['native', 'ota'])('gives the native modal priority when %s finishes first', async first => {
  const shell = deferred<Update | null>();
  const ota = deferred<native.FrontendOtaCheckResult>();
  const check = vi.spyOn(native, 'checkFrontendOta').mockReturnValue(ota.promise);
  const info = vi.spyOn(toast, 'info');
  setUpdaterDepsForTests({ isTauri: () => true, check: () => shell.promise });
  const manual = checkForAppUpdate();
  await vi.waitFor(() => expect(check).toHaveBeenCalledOnce());
  const update = { version: '2.0.0' } as Update;
  if (first === 'ota') {
    ota.resolve(ready);
    await vi.waitFor(() => expect(useFrontendOtaStore.getState().checking).toBe(false));
    shell.resolve(update);
  } else {
    shell.resolve(update);
    await vi.waitFor(() => expect(useUpdaterStore.getState().modalOpen).toBe(true));
    ota.resolve(ready);
  }
  await manual;
  expect(useUpdaterStore.getState()).toMatchObject({ modalOpen: true, status: 'available' });
  expect(useFrontendOtaStore.getState().otaStatus?.pendingBundleVersion).toBe('web-2');
  expect(info).not.toHaveBeenCalled();
});

it('defers the actionable OTA toast until a native miss and announces it once', async () => {
  const shell = deferred<Update | null>();
  vi.spyOn(native, 'checkFrontendOta').mockResolvedValue(ready);
  const info = vi.spyOn(toast, 'info');
  setUpdaterDepsForTests({ isTauri: () => true, check: () => shell.promise });
  const manual = checkForAppUpdate();
  await vi.waitFor(() => expect(useFrontendOtaStore.getState().lastCheck).toBe(ready));
  const premature = info.mock.calls.length;
  shell.resolve(null);
  await manual;
  expect(premature).toBe(0);
  expect(info).toHaveBeenCalledOnce();
  expect(info.mock.calls[0][1]?.action).toBeDefined();
});

it('keeps a failed OTA check from competing with an available native update', async () => {
  const error = vi.spyOn(toast, 'error');
  vi.spyOn(native, 'checkFrontendOta').mockRejectedValue(new Error('offline'));
  setUpdaterDepsForTests({ isTauri: () => true, check: async () => ({ version: '2.0.0' } as Update) });
  await checkForAppUpdate();
  expect(useUpdaterStore.getState().modalOpen).toBe(true);
  expect(error).not.toHaveBeenCalled();
});

it('publishes only successful local saves and retains the affected root for a later library mount', async () => {
  const result = { rootPath: 'D:/Songs', folderName: 'a', folderPath: 'D:/Songs/a', writtenFiles: 2 };
  const notify = vi.fn();
  const unsubscribe = bridge.subscribeLocalBeatmapSaves(notify);
  try {
    const before = bridge.localBeatmapSaveRevision('d:/songs/');
    invoke.mockRejectedValueOnce(new Error('disk')).mockResolvedValueOnce(result);
    const save = () => native.saveLocalBeatmapFolder(new Uint8Array([1]), 'a', null);
    await expect(save()).rejects.toThrow('disk');
    expect(notify).not.toHaveBeenCalled();
    expect(await save()).toBe(result);
    expect(notify).toHaveBeenCalledOnce();
    expect(bridge.localBeatmapSaveRevision('d:\\Songs\\')).toBeGreaterThan(before);
    expect(bridge.localBeatmapSaveRevision('D:/SavedSongs')).toBe(0);
    // The kept-alive library previously scanned this folder. Re-entry must bypass the warm cache.
    const library = useDesktopStore.getState();
    const scan = vi.spyOn(native, 'scanLocalBeatmaps').mockResolvedValue({
      totalSets: 0, totalDiffs: 0, skipped: 0, cancelled: false, error: '', dbReady: true, changed: false, revision: 2,
    });
    const query = vi.spyOn(native, 'queryLocalBeatmapPage').mockResolvedValue({
      sets: [], totalSets: 0, totalDiffs: 0, cacheHit: true, dbReady: true, isPreview: false, revision: 2,
      error: '', usedFts: false,
    });
    vi.spyOn(React, 'useSyncExternalStore').mockImplementation((_, getSnapshot) => getSnapshot());
    useDesktopStore.setState({ settings: { ...library.settings, localSongsFolder: result.rootPath },
      beatmapSource: 'songs', beatmapSyncedFolder: result.rootPath, beatmapRevision: 1, beatmapQueryText: 'ar>7' });
    const cleanups: ReturnType<EffectCallback>[] = [];
    try {
      const Probe = () => { LocalBeatmapLibraryPage(); return null; };
      renderToStaticMarkup(createElement(Probe));
      for (const effect of effects.splice(0)) cleanups.push(effect());
      await vi.waitFor(() => expect(scan).toHaveBeenCalledWith(result.rootPath, expect.any(Number)));
      expect(query).toHaveBeenCalledWith(expect.objectContaining({ songsFolder: result.rootPath, expression: 'ar>7' }));
      expect(useDesktopStore.getState().beatmapSyncedSaveRevision).toBe(bridge.localBeatmapSaveRevision(result.rootPath));
    } finally {
      cleanups.forEach(cleanup => cleanup?.());
      useDesktopStore.setState(library);
    }
  } finally { unsubscribe(); }
});

it('never turns a completed disk save into a failure when a subscriber throws', async () => {
  const unsubscribe = bridge.subscribeLocalBeatmapSaves(() => { throw new Error('detached view'); });
  try {
    const saved = { rootPath: 'D:/Other', folderName: 'b', folderPath: 'D:/Other/b', writtenFiles: 1 };
    invoke.mockResolvedValueOnce(saved);
    await expect(native.saveLocalBeatmapFolder(new Uint8Array([2]), 'b', null)).resolves.toBe(saved);
  } finally { unsubscribe(); }
});

it('announces a ready OTA once and preserves the native check error', async () => {
  const info = vi.spyOn(toast, 'info');
  const error = vi.spyOn(toast, 'error');
  vi.spyOn(native, 'checkFrontendOta').mockResolvedValue(ready);
  setUpdaterDepsForTests({ isTauri: () => true, check: async () => { throw new Error('native offline'); } });
  await checkForAppUpdate();
  expect(useUpdaterStore.getState()).toMatchObject({ status: 'error', error: 'native offline', modalOpen: false });
  expect(error).toHaveBeenCalledWith(expect.stringContaining('native offline'));
  expect(info).toHaveBeenCalledOnce();
  expect(info).toHaveBeenCalledWith(expect.stringContaining('web-2'),
    expect.objectContaining({ action: expect.objectContaining({ onClick: expect.any(Function) }) }));
});

function rescanButton(node: React.ReactNode): (() => void) | undefined {
  for (const child of React.Children.toArray(node)) {
    if (!React.isValidElement<{ children?: React.ReactNode; onClick?: () => void }>(child)) continue;
    const children = child.props.children;
    if (child.type === 'button' && React.Children.toArray(children).some(part =>
      typeof part === 'string' && part.trim() === '重新扫描')) return child.props.onClick;
    const click = rescanButton(children);
    if (click) return click;
  }
}

it('retries a failed post-save catalog query on an unchanged manual rescan', async () => {
  const original = useDesktopStore.getState();
  const folder = 'D:/Retry';
  const group = (setKey: string) => {
    const diff = { setKey, path: setKey + '.osu', title: setKey, stars: null } as native.LocalBeatmapDifficulty;
    return { setKey, representative: diff, coverDiff: diff, defaultDifficulty: diff,
      difficultyCount: 1, previewStars: [null], previewVersions: ['Normal'], maxStars: 0, addedMs: 0, modifiedMs: 0 };
  };
  const old = group('old');
  const saved = group('saved');
  const scanResult = { totalSets: 2, totalDiffs: 2, skipped: 0, cancelled: false, error: '',
    dbReady: true, changed: true, revision: 2 };
  const scan = vi.spyOn(native, 'scanLocalBeatmaps').mockResolvedValueOnce(scanResult)
    .mockResolvedValue({ ...scanResult, changed: false });
  const query = vi.spyOn(native, 'queryLocalBeatmapPage').mockRejectedValueOnce(new Error('index busy'))
    .mockResolvedValue({ sets: [old, saved], totalSets: 2, totalDiffs: 2, cacheHit: true,
      dbReady: true, isPreview: false, revision: 2, error: '', usedFts: false });
  vi.spyOn(React, 'useSyncExternalStore').mockImplementation((_, getSnapshot) => getSnapshot());
  const before = bridge.localBeatmapSaveRevision(folder);
  useDesktopStore.setState({ settings: { ...original.settings, localSongsFolder: folder },
    beatmapSource: 'songs', beatmapSyncedFolder: folder, beatmapLastFolder: folder,
    beatmapSets: [old], beatmapTotalSets: 1, beatmapRevision: 1, beatmapSyncedSaveRevision: before,
    beatmapFilterSignature: [folder, '', -1, 0, 'title'].join('\0'), beatmapQueryText: '',
    beatmapModeFilter: -1, beatmapStatusFilter: 0, beatmapSortBy: 'title', beatmapMyMapsOnly: false });
  bridge.notifyLocalBeatmapSave(folder);
  const cleanups: ReturnType<EffectCallback>[] = [];
  try {
    let rescan: (() => void) | undefined;
    const Probe = () => { rescan = rescanButton(LocalBeatmapLibraryPage()); return null; };
    renderToStaticMarkup(createElement(Probe));
    for (const effect of effects.splice(0)) cleanups.push(effect());
    await vi.waitFor(() => expect(query).toHaveBeenCalledOnce());
    const afterFailure = useDesktopStore.getState();
    expect(afterFailure.beatmapSets).toEqual([old]);
    rescan!();
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(2));
    expect(afterFailure.beatmapSyncedSaveRevision).toBe(before);
    expect(useDesktopStore.getState()).toMatchObject({
      beatmapSets: [old, saved], beatmapRevision: 2,
      beatmapSyncedSaveRevision: bridge.localBeatmapSaveRevision(folder),
    });
  } finally {
    cleanups.forEach(cleanup => cleanup?.());
    useDesktopStore.setState(original);
  }
});
