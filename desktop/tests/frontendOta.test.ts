import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import * as api from '@/desktop/tauriApi';
import { useDesktopStore } from '@/desktop/desktopStore';
import { useUpdaterStore } from '@/desktop/updater';
import { applyFrontendOtaAndReload, checkForFrontendOta, confirmFrontendBootOnMount,
  registerFrontendOtaReloadFlush, useFrontendOtaStore } from '@/desktop/frontendOta';

const status = { shellVersion: '1.1.0', activeBundleVersion: null, pendingBundleVersion: 'a',
  pendingNotes: 'notes', pendingPubDate: null, lastGoodBundleVersion: null, usingOta: false, bootConfirmed: true };
const appliedStatus = { ...status, activeBundleVersion: 'a', pendingBundleVersion: null, usingOta: true, bootConfirmed: false };
const current = { ...status, pendingBundleVersion: null, pendingNotes: null };
const ready: api.FrontendOtaCheckResult = { status: 'readyToApply', bundleVersion: 'a', notes: 'notes',
  pubDate: null, requiredShellVersion: null, otaStatus: status };
beforeEach(() => {
  vi.stubEnv('DEV', false);
  vi.spyOn(api, 'isTauriRuntime').mockReturnValue(true);
  vi.stubGlobal('window', { location: { reload: vi.fn() } });
  useDesktopStore.setState({ editorDirty: true });
  useUpdaterStore.getState().reset();
  useFrontendOtaStore.setState({ ...useFrontendOtaStore.getInitialState(), otaStatus: status });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it.each([
  [true, 'http://tauri.localhost'],
  [false, 'http://127.0.0.1:1420'],
  [false, 'http://localhost:1420'],
] as const)('blocks dev confirmation and promotion (DEV=%s, origin=%s)', async (dev, origin) => {
  vi.stubEnv('DEV', dev);
  vi.stubGlobal('window', { location: { origin, reload: vi.fn() } });
  const confirm = vi.spyOn(api, 'confirmFrontendBootOk').mockResolvedValue(status);
  const apply = vi.spyOn(api, 'applyPendingFrontendOta').mockResolvedValue(appliedStatus);
  await confirmFrontendBootOnMount();
  await applyFrontendOtaAndReload(() => true);
  expect(confirm).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
});

it('publishes the confirmed boot status', async () => {
  const confirm = vi.spyOn(api, 'confirmFrontendBootOk').mockResolvedValue(status);
  await confirmFrontendBootOnMount();
  expect(confirm).toHaveBeenCalledOnce();
  expect(useFrontendOtaStore.getState().otaStatus).toEqual(status);
});

it('keeps dirty edits when flush is missing or declines, then flushes before apply and reload', async () => {
  const apply = vi.spyOn(api, 'applyPendingFrontendOta').mockResolvedValue(appliedStatus);
  const error = vi.spyOn(toast, 'error');
  await applyFrontendOtaAndReload();
  const flush = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const unregister = registerFrontendOtaReloadFlush(flush);
  try {
    await applyFrontendOtaAndReload();
    expect(apply).not.toHaveBeenCalled();
    expect(window.location.reload).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
    await applyFrontendOtaAndReload();
    expect(flush).toHaveBeenCalledWith(true);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(window.location.reload).toHaveBeenCalledTimes(1);
  } finally { unregister(); }
});

it('checks shell precedence and notification settings before deduplicating a silent toast', async () => {
  vi.spyOn(api, 'checkFrontendOta').mockResolvedValue({ status: 'readyToApply', bundleVersion: 'a',
    notes: 'notes', pubDate: null, requiredShellVersion: null, otaStatus: status });
  const info = vi.spyOn(toast, 'info');
  const settings = useDesktopStore.getState().settings;
  useDesktopStore.setState({ settings: { ...settings, updateNotifications: false } });
  await checkForFrontendOta({ silent: true });
  useDesktopStore.setState({ settings: { ...settings, updateNotifications: true } });
  for (const state of ['available','downloading','ready-to-install','installing'] as const) {
    useUpdaterStore.setState({ status: state });
    await checkForFrontendOta({ silent: true });
  }
  expect(info).not.toHaveBeenCalled();
  useUpdaterStore.getState().reset();
  await checkForFrontendOta({ silent: true });
  await checkForFrontendOta({ silent: true });
  expect(info).toHaveBeenCalledTimes(1);
});

it('coalesces simultaneous apply actions into one save and reload', async () => {
  vi.spyOn(api, 'applyPendingFrontendOta').mockResolvedValue(appliedStatus);
  const flush = vi.fn().mockResolvedValue(true);
  await Promise.all([applyFrontendOtaAndReload(flush), applyFrontendOtaAndReload(flush)]);
  expect(flush).toHaveBeenCalledTimes(1);
  expect(window.location.reload).toHaveBeenCalledTimes(1);
});

it('waits for a workshop-only draft and cancels reload if persistence fails', async () => {
  useDesktopStore.setState({ editorDirty: false });
  const apply = vi.spyOn(api, 'applyPendingFrontendOta').mockResolvedValue(appliedStatus);
  let complete!: (result: boolean) => void;
  const pending = applyFrontendOtaAndReload(() => new Promise<boolean>(resolve => { complete = resolve; }));
  expect(apply).not.toHaveBeenCalled();
  complete(false);
  expect(await pending).toBe(false);
  expect(window.location.reload).not.toHaveBeenCalled();
  expect(await applyFrontendOtaAndReload(async () => true)).toBe(true);
});

it('shares an in-flight check and honors a manual request while silent reminders are disabled', async () => {
  useDesktopStore.setState({ settings: { ...useDesktopStore.getState().settings, updateNotifications: false } });
  let finish!: (result: api.FrontendOtaCheckResult) => void;
  const check = vi.spyOn(api, 'checkFrontendOta').mockImplementation(() => new Promise(r => { finish = r; }));
  const info = vi.spyOn(toast, 'info');
  expect(useFrontendOtaStore.getState().checking).toBe(false);
  const silent = checkForFrontendOta({ silent: true });
  const manual = checkForFrontendOta();
  expect(useFrontendOtaStore.getState().checking).toBe(true);
  finish(ready);
  await Promise.all([silent, manual]);
  expect(check).toHaveBeenCalledTimes(1);
  expect(info).toHaveBeenCalledTimes(1);
  expect(useFrontendOtaStore.getState()).toMatchObject({ checking: false, otaStatus: status });
});

it.each(['withdrawn', 'replaced', 'offline'] as const)('rechecks the staged selection after a concurrent %s check', async outcome => {
  let finish!: (result: api.FrontendOtaCheckResult) => void;
  let fail!: (err: Error) => void;
  vi.spyOn(api, 'checkFrontendOta').mockImplementation(() => new Promise((yes, no) => { finish = yes; fail = no; }));
  const apply = vi.spyOn(api, 'applyPendingFrontendOta').mockResolvedValue(appliedStatus);
  const checking = checkForFrontendOta({ silent: true }).catch(() => null);
  const applying = applyFrontendOtaAndReload(async () => true);
  await Promise.resolve();
  expect(apply).not.toHaveBeenCalled();
  if (outcome === 'offline') fail(new Error('offline'));
  else if (outcome === 'withdrawn') finish({ ...ready, status: 'upToDate', bundleVersion: null, otaStatus: current });
  else finish({ ...ready, bundleVersion: 'b', otaStatus: { ...status, pendingBundleVersion: 'b' } });
  await checking;
  expect(await applying).toBe(outcome === 'offline');
  expect(window.location.reload).toHaveBeenCalledTimes(outcome === 'offline' ? 1 : 0);
  expect(useFrontendOtaStore.getState().checking).toBe(false);
});

it('skips the reload when the native apply found no pending slot', async () => {
  vi.spyOn(api, 'applyPendingFrontendOta').mockResolvedValue(current);
  expect(await applyFrontendOtaAndReload(async () => true)).toBe(false);
  expect(window.location.reload).not.toHaveBeenCalled();
});

it('ignores a withdrawn toast action and announces the version again if republished', async () => {
  const info = vi.spyOn(toast, 'info');
  const check = vi.spyOn(api, 'checkFrontendOta').mockResolvedValue(ready);
  const apply = vi.spyOn(api, 'applyPendingFrontendOta').mockResolvedValue(appliedStatus);
  const flush = vi.fn().mockResolvedValue(true);
  const unregister = registerFrontendOtaReloadFlush(flush);
  useDesktopStore.setState({ settings: { ...useDesktopStore.getState().settings, updateNotifications: true } });
  try {
    await checkForFrontendOta({ silent: true });
    const action = info.mock.calls[0][1]?.action as unknown as { onClick(): void };
    check.mockResolvedValueOnce({ ...ready, status: 'upToDate', otaStatus: current, bundleVersion: null });
    await checkForFrontendOta({ silent: true });
    action.onClick();
    await Promise.resolve();
    expect(flush).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    await checkForFrontendOta({ silent: true });
    expect(info).toHaveBeenCalledTimes(2);
  } finally { unregister(); }
});

it('cancels an apply if a different bundle is staged while saving', async () => {
  let finish!: (ok: boolean) => void;
  const apply = vi.spyOn(api, 'applyPendingFrontendOta').mockResolvedValue(appliedStatus);
  const applying = applyFrontendOtaAndReload(() => new Promise(resolve => { finish = resolve; }));
  vi.spyOn(api, 'checkFrontendOta').mockResolvedValue({ ...ready, bundleVersion: 'b',
    otaStatus: { ...status, pendingBundleVersion: 'b' } });
  await checkForFrontendOta({ silent: true });
  finish(true);
  expect(await applying).toBe(false);
  expect(apply).not.toHaveBeenCalled();
});

it('keeps a newly staged status when an older boot confirmation arrives late', async () => {
  let confirm!: (value: api.FrontendOtaStatus) => void;
  vi.spyOn(api, 'confirmFrontendBootOk').mockImplementation(() => new Promise(r => { confirm = r; }));
  useFrontendOtaStore.setState({ otaStatus: null });
  const confirming = confirmFrontendBootOnMount();
  vi.spyOn(api, 'checkFrontendOta').mockResolvedValue(ready);
  await checkForFrontendOta({ silent: true });
  confirm(current);
  await confirming;
  expect(useFrontendOtaStore.getState().otaStatus).toEqual(status);
});

it('binds loaded boot token and bundle version meta tags into confirmFrontendBootOk', async () => {
  const metas: Record<string, string> = {
    'meta[name="hsb-ota-boot"]': 'g2:web-20261225.1',
    'meta[name="hsb-ota-bundle"]': 'web-20261225.1',
  };
  vi.stubGlobal('document', {
    querySelector: (selector: string) =>
      selector in metas ? { getAttribute: () => metas[selector] } : null,
  });
  const confirm = vi.spyOn(api, 'confirmFrontendBootOk').mockResolvedValue(status);
  await confirmFrontendBootOnMount();
  expect(confirm).toHaveBeenCalledWith({
    bootToken: 'g2:web-20261225.1',
    bundleVersion: 'web-20261225.1',
  });
});

it.each(['available', 'downloading', 'ready-to-install', 'installing'] as const)(
  'aborts applyFrontendOtaAndReload when native updater takes priority before or during flush (%s)',
  async (nativeStatus) => {
    const apply = vi.spyOn(api, 'applyPendingFrontendOta').mockResolvedValue(appliedStatus);
    const flush = vi.fn().mockResolvedValue(true);

    // 1. Native updater already has priority before flush starts
    useUpdaterStore.setState({ status: nativeStatus });
    expect(await applyFrontendOtaAndReload(flush)).toBe(false);
    expect(flush).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    expect(window.location.reload).not.toHaveBeenCalled();

    // 2. Native updater enters priority state while flush is in progress
    useUpdaterStore.getState().reset();
    let finishFlush!: (ok: boolean) => void;
    const pending = applyFrontendOtaAndReload(() => new Promise<boolean>((resolve) => { finishFlush = resolve; }));
    useUpdaterStore.setState({ status: nativeStatus });
    finishFlush(true);
    expect(await pending).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(window.location.reload).not.toHaveBeenCalled();
  },
);
