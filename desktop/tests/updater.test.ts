import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import type { DownloadEvent, Update } from '@tauri-apps/plugin-updater';
import {
  checkForAppUpdate,
  clearSilentAvailableUpdate,
  downloadAndInstallUpdate,
  isDesktopUpdateNotificationsEnabled,
  loadSkippedVersion,
  saveSkippedVersion,
  setUpdaterDepsForTests,
  useUpdaterStore,
} from '@/desktop/updater';
import { useDesktopStore } from '@/desktop/desktopStore';
import { DEFAULT_CLIENT_SETTINGS, type FrontendOtaCheckResult } from '@/desktop/tauriApi';
import { useNotificationPrefsStore } from '@/lib/notificationPrefs';
import { useStore } from '@/store';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe('desktop updater', () => {
  beforeEach(() => {
    useUpdaterStore.getState().reset();
    useUpdaterStore.setState({ skippedVersion: null });
    useStore.setState({ user: null });
    useNotificationPrefsStore.getState().reset();
    useDesktopStore.setState({
      settings: { ...DEFAULT_CLIENT_SETTINGS, updateNotifications: true },
    });
    setUpdaterDepsForTests({
      isAdminUser: () => false,
      fetchAdminRelease: vi.fn().mockResolvedValue(null),
    });
  });

  it.each(['readyToApply', 'upToDate', 'disabledInDev'] as const)('checks OTA before the manual latest toast (%s)', async (status) => {
    const latest = vi.spyOn(toast, 'success');
    const checkFrontendOta = vi.fn().mockResolvedValue({ status });
    setUpdaterDepsForTests({ isTauri: () => true, check: async () => null, checkFrontendOta });
    try {
      await checkForAppUpdate();
      expect(checkFrontendOta).toHaveBeenCalledWith({ silent: false });
      expect(latest).toHaveBeenCalledTimes(status === 'readyToApply' ? 0 : 1);
    } finally {
      latest.mockRestore();
    }
  });

  it('sets up-to-date when check() returns null', async () => {
    setUpdaterDepsForTests({
      isTauri: () => true,
      currentVersion: () => '1.0.0',
      check: vi.fn().mockResolvedValue(null),
      relaunch: vi.fn().mockResolvedValue(undefined),
    });

    await checkForAppUpdate({ silent: true });
    const st = useUpdaterStore.getState();
    expect(st.status).toBe('up-to-date');
    expect(st.availableVersion).toBeNull();
    expect(st.modalOpen).toBe(false);
  });

  it.each([false, true])('starts manual OTA before a failing native check settles (joins silent=%s)', async joinSilent => {
    let fail!: (err: Error) => void;
    const check = vi.fn(() => new Promise<Update | null>((_, reject) => { fail = reject; }));
    const checkFrontendOta = vi.fn().mockResolvedValue({ status: 'readyToApply' });
    setUpdaterDepsForTests({ isTauri: () => true, check, checkFrontendOta });
    const first = joinSilent ? checkForAppUpdate({ silent: true }) : undefined;
    const manual = checkForAppUpdate();
    const second = checkForAppUpdate();
    const started = checkFrontendOta.mock.calls.length;
    fail(new Error('native offline'));
    await Promise.all([first, manual, second]);
    expect(started).toBe(1);
    expect(checkFrontendOta).toHaveBeenCalledTimes(1);
    expect(checkFrontendOta).toHaveBeenCalledWith({ silent: false });
    expect(check).toHaveBeenCalledTimes(1);
    expect(useUpdaterStore.getState().status).toBe('error');
  });

  it.each([null, { version: '1.2.0' }])('preserves the native result and suppresses latest on OTA failure (%j)', async update => {
    const latest = vi.spyOn(toast, 'success');
    const checkFrontendOta = vi.fn().mockRejectedValue(new Error('OTA offline'));
    try {
      setUpdaterDepsForTests({ isTauri: () => true, check: vi.fn().mockResolvedValue(update), checkFrontendOta });
      await checkForAppUpdate();
      expect(checkFrontendOta).toHaveBeenCalledOnce();
      expect(useUpdaterStore.getState().status).toBe(update ? 'available' : 'error');
      expect(latest).not.toHaveBeenCalled();
    } finally { latest.mockRestore(); }
  });

  it('waits for OTA after a native miss and never announces latest with a pending bundle', async () => {
    const latest = vi.spyOn(toast, 'success');
    let finish!: (value: FrontendOtaCheckResult) => void;
    const checkFrontendOta = vi.fn(() => new Promise<FrontendOtaCheckResult>(resolve => { finish = resolve; }));
    try {
      setUpdaterDepsForTests({ isTauri: () => true, check: async () => null, checkFrontendOta });
      const pending = checkForAppUpdate();
      await vi.waitFor(() => expect(checkFrontendOta).toHaveBeenCalledOnce());
      const before = useUpdaterStore.getState().status;
      finish({ status: 'disabledInDev', bundleVersion: null, notes: null, pubDate: null, requiredShellVersion: null,
        otaStatus: { shellVersion: '1.1.0', activeBundleVersion: null, pendingBundleVersion: 'a', pendingNotes: null,
          pendingPubDate: null, lastGoodBundleVersion: null, usingOta: false, bootConfirmed: true } });
      await pending;
      expect(before).toBe('checking');
      expect(latest).not.toHaveBeenCalled();
    } finally { latest.mockRestore(); }
  });

  it('leaves silent OTA to its independent schedule', async () => {
    const checkFrontendOta = vi.fn().mockResolvedValue(null);
    setUpdaterDepsForTests({ isTauri: () => true, check: async () => null, checkFrontendOta });
    await checkForAppUpdate({ silent: true });
    expect(checkFrontendOta).not.toHaveBeenCalled();
  });

  it('opens modal on manual check when update exists, and tracks silent vs skipped', async () => {
    const fakeUpdate = {
      version: '1.1.0',
      body: '新增离线包导出',
      date: '2026-12-01T00:00:00Z',
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as Update;

    setUpdaterDepsForTests({
      isTauri: () => true,
      currentVersion: () => '1.0.0',
      check: vi.fn().mockResolvedValue(fakeUpdate),
      relaunch: vi.fn().mockResolvedValue(undefined),
    });

    await checkForAppUpdate({ silent: true });
    expect(useUpdaterStore.getState().status).toBe('available');
    expect(useUpdaterStore.getState().availableVersion).toBe('1.1.0');
    expect(useUpdaterStore.getState().modalOpen).toBe(false);

    await checkForAppUpdate({ silent: false });
    expect(useUpdaterStore.getState().modalOpen).toBe(true);

    useUpdaterStore.getState().skipAvailableVersion();
    expect(useUpdaterStore.getState().skippedVersion).toBe('1.1.0');
    expect(useUpdaterStore.getState().modalOpen).toBe(false);
  });

  it('downloads with progress, aborts install if confirm returns false, and installs when confirmed', async () => {
    const downloadMock = vi.fn(async (onEvent?: (ev: DownloadEvent) => void) => {
      onEvent?.({ event: 'Started', data: { contentLength: 100 } });
      onEvent?.({ event: 'Progress', data: { chunkLength: 40 } });
      onEvent?.({ event: 'Progress', data: { chunkLength: 60 } });
      onEvent?.({ event: 'Finished' });
    });
    const installMock = vi.fn().mockResolvedValue(undefined);
    const relaunchMock = vi.fn().mockResolvedValue(undefined);

    const fakeUpdate = {
      version: '1.2.0',
      body: '性能提升',
      date: '2026-12-02T00:00:00Z',
      download: downloadMock,
      install: installMock,
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as Update;

    setUpdaterDepsForTests({
      isTauri: () => true,
      currentVersion: () => '1.0.0',
      check: vi.fn().mockResolvedValue(fakeUpdate),
      relaunch: relaunchMock,
    });

    await checkForAppUpdate({ silent: false });

    // First attempt: user cancels due to dirty editor
    await downloadAndInstallUpdate(async () => false);
    expect(downloadMock).toHaveBeenCalledTimes(1);
    expect(useUpdaterStore.getState().status).toBe('ready-to-install');
    expect(useUpdaterStore.getState().downloadedBytes).toBe(100);
    expect(installMock).not.toHaveBeenCalled();

    // Second attempt: confirmed -> installs without re-downloading
    await downloadAndInstallUpdate(async () => true);
    expect(downloadMock).toHaveBeenCalledTimes(1);
    expect(installMock).toHaveBeenCalledTimes(1);
    expect(relaunchMock).toHaveBeenCalledTimes(1);
    expect(useUpdaterStore.getState().status).toBe('installing');
  });

  it.each([false, true])('revokes installation when dismissed during download (reopened=%s)', async (reopen) => {
    let finish!: () => void;
    const download = vi.fn(async (notify: (ev: DownloadEvent) => void) => {
      notify({ event: 'Started', data: { contentLength: 100 } });
      notify({ event: 'Progress', data: { chunkLength: 40 } });
      await new Promise<void>((resolve) => { finish = resolve; });
      notify({ event: 'Finished' });
    });
    const install = vi.fn();
    const relaunch = vi.fn();
    const confirm = vi.fn(async () => true);
    const check = vi.fn().mockResolvedValue({ version: '1.1.0', download, install });
    setUpdaterDepsForTests({ isTauri: () => true, check, checkFrontendOta: async () => null, relaunch });
    await checkForAppUpdate();
    const first = downloadAndInstallUpdate(confirm);
    useUpdaterStore.getState().setModalOpen(false);
    expect(useUpdaterStore.getState()).toMatchObject({ status: 'downloading', downloadedBytes: 40 });
    if (reopen) await checkForAppUpdate();
    finish();
    await first;
    expect(confirm).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    expect(relaunch).not.toHaveBeenCalled();
    expect(useUpdaterStore.getState()).toMatchObject({
      status: 'ready-to-install', modalOpen: reopen, downloadedBytes: 100, totalBytes: 100,
    });
    await checkForAppUpdate();
    await downloadAndInstallUpdate(confirm);
    expect(check).toHaveBeenCalledOnce();
    expect(download).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledOnce();
    expect(install).toHaveBeenCalledOnce();
    expect(relaunch).toHaveBeenCalledOnce();
  });

  it('ignores a late confirmation after the user closes the update dialog', async () => {
    const install = vi.fn();
    const relaunch = vi.fn();
    const check = vi.fn().mockResolvedValue({ version: '1.1.0', download: vi.fn(), install });
    setUpdaterDepsForTests({ isTauri: () => true, check, checkFrontendOta: async () => null, relaunch });
    await checkForAppUpdate();
    await downloadAndInstallUpdate(async () => {
      useUpdaterStore.getState().setModalOpen(false);
      return true;
    });
    expect(install).not.toHaveBeenCalled();
    expect(relaunch).not.toHaveBeenCalled();
    expect(useUpdaterStore.getState().status).toBe('ready-to-install');
  });

  it('sanitizes admin-only release notes for non-admins and loads admin notes for admins', async () => {
    const fetchAdminMock = vi.fn().mockResolvedValue({
      version: '1.0.1',
      notes: '优化并修复了部分使用体验。',
      adminNotes: '新增管理后台「更新日志」管理页',
      hasPublicNotes: false,
      pubDate: '2026-11-28T02:42:00Z',
      minOs: 'Windows 10 / 11 (64-bit)',
      arch: 'x86_64',
      filename: 'HitsoundBox_1.0.1_x64-setup.exe',
      size: 9000000,
      sha256: 'a'.repeat(64),
      downloadUrl: '/api/desktop/download/v1.0.1/HitsoundBox_1.0.1_x64-setup.exe',
      latestDownloadUrl: '/api/desktop/download',
    });

    const fakeUpdate = {
      version: '1.0.1',
      body: '新增管理后台「更新日志」管理页\n优化更新日志页与云端数据的同步机制，支持实时应用管理后台的修改',
      date: '2026-11-28T02:42:00Z',
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as Update;

    let isAdmin = false;
    setUpdaterDepsForTests({
      isTauri: () => true,
      currentVersion: () => '1.0.0',
      check: vi.fn().mockResolvedValue(fakeUpdate),
      relaunch: vi.fn().mockResolvedValue(undefined),
      isAdminUser: () => isAdmin,
      fetchAdminRelease: fetchAdminMock,
    });

    await checkForAppUpdate({ silent: false });
    expect(useUpdaterStore.getState().releaseNotes).toBe('优化并修复了部分使用体验。');
    expect(useUpdaterStore.getState().adminReleaseNotes).toBe('');
    expect(fetchAdminMock).not.toHaveBeenCalled();

    isAdmin = true;
    const { syncAdminReleaseNotes } = await import('@/desktop/updater');
    await syncAdminReleaseNotes();
    expect(fetchAdminMock).toHaveBeenCalledTimes(1);
    expect(useUpdaterStore.getState().adminReleaseNotes).toBe('新增管理后台「更新日志」管理页');
    expect(useUpdaterStore.getState().hasPublicReleaseNotes).toBe(false);

    isAdmin = false;
    await syncAdminReleaseNotes();
    expect(useUpdaterStore.getState().adminReleaseNotes).toBe('');
    expect(useUpdaterStore.getState().hasPublicReleaseNotes).toBe(true);
  });

  it('persists skipped version in storage helper', () => {
    const storage = createMemoryStorage();
    expect(loadSkippedVersion(storage)).toBeNull();
    saveSkippedVersion('1.0.5', storage);
    expect(loadSkippedVersion(storage)).toBe('1.0.5');
    saveSkippedVersion(null, storage);
    expect(loadSkippedVersion(storage)).toBeNull();
  });

  it('upgrades in-flight silent check to manual so modal opens, and skips re-download on retry after install error', async () => {
    let resolveCheck!: (u: Update | null) => void;
    const downloadMock = vi.fn(async (onEvent?: (ev: DownloadEvent) => void) => {
      onEvent?.({ event: 'Started', data: { contentLength: 100 } });
      onEvent?.({ event: 'Finished' });
    });
    const installMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('install failed'))
      .mockResolvedValueOnce(undefined);
    const relaunchMock = vi.fn().mockResolvedValue(undefined);
    const fakeUpdate = {
      version: '1.3.0',
      body: '稳定性修复',
      date: '2026-12-03T00:00:00Z',
      download: downloadMock,
      install: installMock,
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as Update;

    setUpdaterDepsForTests({
      isTauri: () => true,
      currentVersion: () => '1.0.0',
      check: vi.fn(() => new Promise<Update | null>((r) => { resolveCheck = r; })),
      relaunch: relaunchMock,
    });

    const silentPromise = checkForAppUpdate({ silent: true });
    const manualPromise = checkForAppUpdate({ silent: false });
    resolveCheck(fakeUpdate);
    await Promise.all([silentPromise, manualPromise]);
    expect(useUpdaterStore.getState().modalOpen).toBe(true);

    // First install attempt fails -> status is 'error'
    await downloadAndInstallUpdate(async () => true);
    expect(downloadMock).toHaveBeenCalledTimes(1);
    expect(useUpdaterStore.getState().status).toBe('error');

    // Retry install -> must NOT re-download
    await downloadAndInstallUpdate(async () => true);
    expect(downloadMock).toHaveBeenCalledTimes(1);
    expect(installMock).toHaveBeenCalledTimes(2);
    expect(relaunchMock).toHaveBeenCalledTimes(1);
  });

  it('silences silent checks and clears silent available updates when update notifications are OFF while manual checks still work', async () => {
    const checkMock = vi.fn().mockResolvedValue({
      version: '1.4.0',
      body: '后台推送测试',
      date: '2026-12-04T00:00:00Z',
      close: vi.fn().mockResolvedValue(undefined),
    } as unknown as Update);

    useDesktopStore.setState({
      settings: { ...DEFAULT_CLIENT_SETTINGS, updateNotifications: false },
    });
    setUpdaterDepsForTests({
      isTauri: () => true,
      currentVersion: () => '1.0.0',
      check: checkMock,
      relaunch: vi.fn().mockResolvedValue(undefined),
    });

    await checkForAppUpdate({ silent: true });
    expect(checkMock).not.toHaveBeenCalled();
    expect(useUpdaterStore.getState().status).toBe('idle');
    expect(useUpdaterStore.getState().availableVersion).toBeNull();

    // Turning OFF clears silent discovery but keeps manual discovery intact
    useDesktopStore.setState({
      settings: { ...DEFAULT_CLIENT_SETTINGS, updateNotifications: true },
    });
    await checkForAppUpdate({ silent: true });
    expect(useUpdaterStore.getState().status).toBe('available');
    expect(useUpdaterStore.getState().discoverySource).toBe('silent');

    clearSilentAvailableUpdate();
    expect(useUpdaterStore.getState().status).toBe('idle');
    expect(useUpdaterStore.getState().availableVersion).toBeNull();

    // Even when OFF, manual check still opens modal and preserves discovery
    useDesktopStore.setState({
      settings: { ...DEFAULT_CLIENT_SETTINGS, updateNotifications: false },
    });
    await checkForAppUpdate({ silent: false });
    expect(checkMock).toHaveBeenCalledTimes(2);
    expect(useUpdaterStore.getState().status).toBe('available');
    expect(useUpdaterStore.getState().discoverySource).toBe('manual');
    expect(useUpdaterStore.getState().modalOpen).toBe(true);

    clearSilentAvailableUpdate();
    expect(useUpdaterStore.getState().availableVersion).toBe('1.4.0');
  });

  it('determines auto-check updates solely from local settings.updateNotifications regardless of cloud notifyUpdates', () => {
    expect(DEFAULT_CLIENT_SETTINGS.updateNotifications).toBe(true);

    useStore.setState({ user: { id: 42 } as never });
    useNotificationPrefsStore.setState({
      loaded: true,
      userId: 42,
      notifyUpdates: false,
      notifyFollowedLive: false,
    });
    useDesktopStore.setState({
      settings: { ...DEFAULT_CLIENT_SETTINGS, updateNotifications: true },
    });
    expect(isDesktopUpdateNotificationsEnabled()).toBe(true);

    useNotificationPrefsStore.setState({
      loaded: true,
      userId: 42,
      notifyUpdates: true,
      notifyFollowedLive: false,
    });
    useDesktopStore.setState({
      settings: { ...DEFAULT_CLIENT_SETTINGS, updateNotifications: false },
    });
    expect(isDesktopUpdateNotificationsEnabled()).toBe(false);
  });

  it('coalesces concurrent downloadAndInstallUpdate invocations during confirm/install', async () => {
    let finishConfirm!: (ok: boolean) => void;
    const download = vi.fn().mockResolvedValue(undefined);
    const install = vi.fn().mockResolvedValue(undefined);
    const relaunch = vi.fn().mockResolvedValue(undefined);
    const confirm = vi.fn(() => new Promise<boolean>((resolve) => { finishConfirm = resolve; }));

    setUpdaterDepsForTests({
      isTauri: () => true,
      currentVersion: () => '1.0.0',
      check: vi.fn().mockResolvedValue({ version: '1.5.0', download, install }),
      checkFrontendOta: async () => null,
      relaunch,
    });

    await checkForAppUpdate({ silent: false });
    const first = downloadAndInstallUpdate(confirm);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    // Re-entrant call while status is ready-to-install and awaiting confirmBeforeInstall
    const second = downloadAndInstallUpdate(confirm);
    finishConfirm(true);
    await Promise.all([first, second]);

    expect(download).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledTimes(1);
    expect(relaunch).toHaveBeenCalledTimes(1);
  });
});
