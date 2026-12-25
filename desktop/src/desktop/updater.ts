import { create } from 'zustand';
import { toast } from 'sonner';
import { check as tauriCheckUpdate, type DownloadEvent, type Update } from '@tauri-apps/plugin-updater';
import { relaunch as tauriRelaunch } from '@tauri-apps/plugin-process';
import type { checkForFrontendOta } from './frontendOta';
import { isTauriRuntime } from './tauriApi';
import { useDesktopStore } from './desktopStore';
import { fetchAdminDesktopReleaseApi, type AdminDesktopReleaseInfo } from '@/lib/api';
import { separateDesktopReleaseNotes } from '@/lib/releaseNotes';
import { useStore } from '@/store';

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'ready-to-install'
  | 'installing'
  | 'error';

const SKIPPED_VERSION_KEY = 'hsb.updater.skippedVersion.v1';

export function loadSkippedVersion(storage?: Pick<Storage, 'getItem'>): string | null {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return null;
    const val = store.getItem(SKIPPED_VERSION_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

export function saveSkippedVersion(
  version: string | null,
  storage?: Pick<Storage, 'setItem' | 'removeItem'>,
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return;
    if (version && version.trim()) {
      store.setItem(SKIPPED_VERSION_KEY, version.trim());
    } else {
      store.removeItem(SKIPPED_VERSION_KEY);
    }
  } catch {
    /* ignore storage errors */
  }
}

export interface UpdaterState {
  status: UpdaterStatus;
  availableVersion: string | null;
  discoverySource: 'silent' | 'manual' | null;
  releaseNotes: string;
  adminReleaseNotes: string;
  hasPublicReleaseNotes: boolean;
  pubDate: string | null;
  downloadedBytes: number;
  totalBytes: null | number;
  error: string | null;
  lastCheckedAt: number | null;
  modalOpen: boolean;
  skippedVersion: string | null;
  setModalOpen: (open: boolean) => void;
  skipAvailableVersion: () => void;
  clearSkippedVersion: () => void;
  reset: () => void;
}

export const useUpdaterStore = create<UpdaterState>()((set, get) => ({
  status: 'idle',
  availableVersion: null,
  discoverySource: null,
  releaseNotes: '',
  adminReleaseNotes: '',
  hasPublicReleaseNotes: true,
  pubDate: null,
  downloadedBytes: 0,
  totalBytes: null,
  error: null,
  lastCheckedAt: null,
  modalOpen: false,
  skippedVersion: loadSkippedVersion(),

  setModalOpen: (modalOpen) => set({ modalOpen }),
  skipAvailableVersion: () => {
    const ver = get().availableVersion;
    if (!ver) {
      set({ modalOpen: false });
      return;
    }
    saveSkippedVersion(ver);
    set({ skippedVersion: ver, modalOpen: false });
  },
  clearSkippedVersion: () => {
    saveSkippedVersion(null);
    set({ skippedVersion: null });
  },
  reset: () =>
    set({
      status: 'idle',
      availableVersion: null,
      discoverySource: null,
      releaseNotes: '',
      adminReleaseNotes: '',
      hasPublicReleaseNotes: true,
      pubDate: null,
      downloadedBytes: 0,
      totalBytes: null,
      error: null,
      lastCheckedAt: null,
      modalOpen: false,
    }),
}));

export interface UpdaterRuntimeDeps {
  checkFrontendOta: typeof checkForFrontendOta;
  isTauri: () => boolean;
  check: () => Promise<Update | null>;
  relaunch: () => Promise<void>;
  currentVersion: () => string;
  isAdminUser: () => boolean;
  fetchAdminRelease: () => Promise<AdminDesktopReleaseInfo | null>;
}

const defaultDeps: UpdaterRuntimeDeps = {
  checkFrontendOta: async (options) => (await import('./frontendOta')).checkForFrontendOta({ ...options, deferPrompt: true }),
  isTauri: isTauriRuntime,
  check: () => tauriCheckUpdate(),
  relaunch: () => tauriRelaunch(),
  currentVersion: () => useDesktopStore.getState().bootstrap?.version ?? '1.0.0',
  isAdminUser: () => {
    const role = useStore.getState().user?.role;
    return role === 'admin' || role === 'superadmin';
  },
  fetchAdminRelease: () => fetchAdminDesktopReleaseApi(),
};

let activeDeps: UpdaterRuntimeDeps = defaultDeps;
let pendingUpdate: Update | null = null;
let pendingUpdateDownloaded = false;
let installIntent = 0;
let inFlightCheck: Promise<Update | null> | null = null;
let inFlightManual: Promise<void> | null = null;

// Closing and reopening the modal must not restore consent for an earlier download.
useUpdaterStore.subscribe((state, previous) => {
  if (previous.modalOpen && !state.modalOpen) installIntent++;
});

export function setUpdaterDepsForTests(deps: Partial<UpdaterRuntimeDeps> | null): void {
  activeDeps = deps ? { ...defaultDeps, ...deps } : defaultDeps;
  if (!deps) {
    pendingUpdate = null;
    pendingUpdateDownloaded = false;
    inFlightCheck = null;
    inFlightManual = null;
  }
}

async function disposePendingUpdate(): Promise<void> {
  const prev = pendingUpdate;
  pendingUpdate = null;
  pendingUpdateDownloaded = false;
  if (prev && typeof prev.close === 'function') {
    await prev.close().catch(() => {});
  }
}

export function formatUpdaterBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function syncAdminReleaseNotes(): Promise<void> {
  const availableVersion = useUpdaterStore.getState().availableVersion;
  if (!availableVersion || !activeDeps.isAdminUser()) {
    useUpdaterStore.setState({ adminReleaseNotes: '', hasPublicReleaseNotes: true });
    return;
  }
  try {
    const info = await activeDeps.fetchAdminRelease();
    if (!info) return;
    if (!activeDeps.isAdminUser()) {
      useUpdaterStore.setState({ adminReleaseNotes: '', hasPublicReleaseNotes: true });
      return;
    }
    if (useUpdaterStore.getState().availableVersion !== availableVersion || info.version !== availableVersion) {
      return;
    }
    useUpdaterStore.setState({
      adminReleaseNotes: typeof info.adminNotes === 'string' ? info.adminNotes : '',
      hasPublicReleaseNotes: info.hasPublicNotes ?? true,
    });
  } catch {
    /* ignore admin release notes fetch error */
  }
}

export function isDesktopUpdateNotificationsEnabled(): boolean {
  return Boolean(useDesktopStore.getState().settings.updateNotifications);
}

export function clearSilentAvailableUpdate(): void {
  const state = useUpdaterStore.getState();
  if (state.status !== 'available' || state.discoverySource !== 'silent') return;
  void disposePendingUpdate();
  useUpdaterStore.setState({
    status: 'idle',
    availableVersion: null,
    discoverySource: null,
    releaseNotes: '',
    adminReleaseNotes: '',
    hasPublicReleaseNotes: true,
    pubDate: null,
    downloadedBytes: 0,
    totalBytes: null,
    error: null,
    modalOpen: false,
  });
}

export async function checkForAppUpdate(options: { silent?: boolean } = {}): Promise<void> {
  const silent = Boolean(options.silent);
  if (!activeDeps.isTauri()) {
    if (!silent) {
      toast.info('仅桌面客户端支持自动检查更新');
    }
    return;
  }

  if (silent && !inFlightCheck && !isDesktopUpdateNotificationsEnabled()) {
    return;
  }

  const curStatus = useUpdaterStore.getState().status;
  if (curStatus === 'downloading' || curStatus === 'installing' || curStatus === 'ready-to-install') {
    if (!silent) {
      useUpdaterStore.getState().setModalOpen(true);
    }
    return;
  }
  if (inFlightManual) return inFlightManual;
  inFlightCheck ??= checkNativeUpdate(silent).finally(() => { inFlightCheck = null; });
  if (silent) {
    await inFlightCheck.catch(() => {});
    return;
  }
  inFlightManual = finishManualCheck(inFlightCheck).finally(() => { inFlightManual = null; });
  return inFlightManual;
}

async function finishManualCheck(nativeCheck: Promise<Update | null>) {
  const [native, ota] = await Promise.allSettled([nativeCheck, activeDeps.checkFrontendOta({ silent: false })]);
  // Native availability already owns the modal. Keep any staged bundle for later.
  if (native.status === 'rejected') {
    // checkNativeUpdate already reported the failure. Preserve its error state.
    if (ota.status === 'fulfilled' && ota.value?.status === 'readyToApply') {
      (await import('./frontendOta')).announceFrontendOta(ota.value, false);
    }
    return;
  }
  if (native.value) return;
  if (ota.status === 'rejected') {
    const error = ota.reason instanceof Error ? ota.reason.message : String(ota.reason);
    useUpdaterStore.setState({ status: 'error', error });
    toast.error('检查前端更新失败：' + error);
    return;
  }
  const result = ota.value;
  const current = !result || (!result.otaStatus?.pendingBundleVersion &&
    (result.status === 'upToDate' || result.status === 'disabledInDev'));
  useUpdaterStore.setState({ status: current ? 'up-to-date' : 'idle' });
  if (!current && result) (await import('./frontendOta')).announceFrontendOta(result, false);
  if (current) toast.success(`当前已是最新版本 (v${activeDeps.currentVersion()})`);
}

async function checkNativeUpdate(silent: boolean): Promise<Update | null> {
  useUpdaterStore.setState({ status: 'checking', error: null });
  try {
    const update = await activeDeps.check();
    const now = Date.now();
    const effectiveSilent = silent && !inFlightManual;
    if (effectiveSilent && !isDesktopUpdateNotificationsEnabled()) {
      if (update && typeof update.close === 'function') {
        await update.close().catch(() => {});
      }
      await disposePendingUpdate();
      useUpdaterStore.setState({
        status: 'idle',
        availableVersion: null,
        discoverySource: null,
        releaseNotes: '',
        adminReleaseNotes: '',
        hasPublicReleaseNotes: true,
        pubDate: null,
        downloadedBytes: 0,
        totalBytes: null,
        error: null,
      });
      return null;
    }
    if (!update) {
      await disposePendingUpdate();
      useUpdaterStore.setState({
        status: silent && !inFlightManual ? 'up-to-date' : 'checking',
        availableVersion: null,
        discoverySource: null,
        releaseNotes: '',
        adminReleaseNotes: '',
        hasPublicReleaseNotes: true,
        pubDate: null,
        downloadedBytes: 0,
        totalBytes: null,
        error: null,
        lastCheckedAt: now,
      });
      return null;
    }

    if (pendingUpdate && pendingUpdate !== update && typeof pendingUpdate.close === 'function') {
      await pendingUpdate.close().catch(() => {});
    }
    if (pendingUpdate !== update) {
      pendingUpdateDownloaded = false;
    }
    pendingUpdate = update;

    const sep = separateDesktopReleaseNotes(update.body ?? '');
    const admin = activeDeps.isAdminUser();
    const skipped = useUpdaterStore.getState().skippedVersion;
    const isSkipped = Boolean(skipped && skipped === update.version);
    useUpdaterStore.setState({
      status: 'available',
      availableVersion: update.version,
      discoverySource: effectiveSilent ? 'silent' : 'manual',
      releaseNotes: sep.publicNotes,
      adminReleaseNotes: admin ? sep.adminNotes : '',
      hasPublicReleaseNotes: sep.hasPublicNotes,
      pubDate: update.date ?? null,
      downloadedBytes: 0,
      totalBytes: null,
      error: null,
      lastCheckedAt: now,
      modalOpen: !effectiveSilent ? true : useUpdaterStore.getState().modalOpen,
    });

    if (admin) {
      await syncAdminReleaseNotes();
    }

    const finalSilent = silent && !inFlightManual;
    if (!finalSilent) {
      useUpdaterStore.setState({
        discoverySource: 'manual',
        modalOpen: true,
      });
    }

    if (finalSilent && !isSkipped) {
      toast.info(`发现新版本 v${update.version}`, {
        description: '点击查看更新内容并一键升级',
        duration: 8000,
        action: {
          label: '查看更新',
          onClick: () => useUpdaterStore.getState().setModalOpen(true),
        },
      });
    }
    return update;
  } catch (err) {
    const effectiveSilent = silent && !inFlightManual;
    const msg = err instanceof Error ? err.message : String(err || '检查更新失败');
    useUpdaterStore.setState({
      status: 'error',
      error: msg,
      lastCheckedAt: Date.now(),
    });
    if (!effectiveSilent) {
      toast.error(`检查更新失败：${msg}`);
    }

    throw err;
  }
}

let installInFlight: Promise<void> | null = null;

export async function downloadAndInstallUpdate(
  confirmBeforeInstall: () => Promise<boolean>,
): Promise<void> {
  if (installInFlight) return installInFlight;
  const update = pendingUpdate;
  if (!update) {
    await checkForAppUpdate({ silent: false });
    return;
  }

  const st = useUpdaterStore.getState();
  if (!st.modalOpen || st.status === 'downloading' || st.status === 'installing') return;
  const intent = ++installIntent;

  const run = async (): Promise<void> => {
    try {
      if (!pendingUpdateDownloaded && st.status !== 'ready-to-install') {
        useUpdaterStore.setState({
          status: 'downloading',
          downloadedBytes: 0,
          totalBytes: null,
          error: null,
        });

        await update.download((ev: DownloadEvent) => {
          if (ev.event === 'Started') {
            useUpdaterStore.setState({
              totalBytes: ev.data.contentLength ?? null,
              downloadedBytes: 0,
            });
          } else if (ev.event === 'Progress') {
            useUpdaterStore.setState((cur) => ({
              downloadedBytes: cur.downloadedBytes + ev.data.chunkLength,
            }));
          } else if (ev.event === 'Finished') {
            useUpdaterStore.setState((cur) => ({
              downloadedBytes: cur.totalBytes ?? cur.downloadedBytes,
            }));
          }
        });

        pendingUpdateDownloaded = true;
        useUpdaterStore.setState({ status: 'ready-to-install' });
      }

      if (intent !== installIntent) return;
      const proceed = await confirmBeforeInstall();
      if (!proceed || intent !== installIntent) {
        return;
      }

      useUpdaterStore.setState({ status: 'installing', error: null });
      await update.install();
      await activeDeps.relaunch();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '更新安装失败');
      useUpdaterStore.setState({ status: 'error', error: msg });
      toast.error(`更新失败：${msg}`);
    }
  };

  const task = run().finally(() => {
    installInFlight = null;
  });
  installInFlight = task;
  return task;
}
