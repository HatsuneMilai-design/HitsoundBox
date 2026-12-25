import { create } from 'zustand';
import { toast } from 'sonner';
import { isDesktopUpdateNotificationsEnabled, useUpdaterStore } from './updater';
import { applyPendingFrontendOta, checkFrontendOta, confirmFrontendBootOk, isTauriRuntime,
  type FrontendOtaCheckResult, type FrontendOtaStatus } from './tauriApi';

export const useFrontendOtaStore = create<{
  checking: boolean;
  otaStatus: FrontendOtaStatus | null;
  lastCheck: FrontendOtaCheckResult | null;
  lastNotifiedVersion: string | null;
}>(() => ({ checking: false, otaStatus: null, lastCheck: null, lastNotifiedVersion: null }));

type Flush = (force: boolean) => boolean | Promise<boolean>;
let registeredFlush: Flush | undefined;
export function registerFrontendOtaReloadFlush(fn: Flush) {
  registeredFlush = fn;
  return () => { if (registeredFlush === fn) registeredFlush = undefined; };
}

function canActivateFrontendOta() {
  if (!isTauriRuntime() || import.meta.env.DEV) return false;
  return !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):1420$/i.test(window.location.origin);
}

function readLoadedOtaBootBinding(): { bootToken?: string; bundleVersion?: string } | undefined {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return undefined;
  const bootToken = document.querySelector('meta[name="hsb-ota-boot"]')?.getAttribute('content')?.trim() || undefined;
  const bundleEl = document.querySelector('meta[name="hsb-ota-bundle"]');
  const bundleVersion = bundleEl ? (bundleEl.getAttribute('content')?.trim() ?? '') : undefined;
  if (bootToken === undefined && bundleVersion === undefined) return undefined;
  return {
    ...(bootToken !== undefined ? { bootToken } : {}),
    ...(bundleVersion !== undefined ? { bundleVersion } : {}),
  };
}

export async function confirmFrontendBootOnMount() {
  if (!canActivateFrontendOta()) return;
  const previous = useFrontendOtaStore.getState().otaStatus;
  try {
    const binding = readLoadedOtaBootBinding();
    const otaStatus = binding ? await confirmFrontendBootOk(binding) : await confirmFrontendBootOk();
    if (useFrontendOtaStore.getState().otaStatus === previous) {
      useFrontendOtaStore.setState({ otaStatus });
    }
  } catch (err) {
    toast.error('确认前端启动失败：' + String(err));
  }
}

let inFlightCheck: Promise<FrontendOtaCheckResult> | null = null;
let manualRequested = false;
let deferToNative = false;

function nativeHasPriority() {
  return ['available', 'downloading', 'ready-to-install', 'installing'].includes(useUpdaterStore.getState().status);
}

export function scheduleFrontendOtaChecks() {
  if (!isTauriRuntime()) return;
  const check = () => { void checkForFrontendOta({ silent: true }).catch(() => {}); };
  const first = window.setTimeout(check, 3000);
  const interval = window.setInterval(check, 2 * 60 * 60 * 1000);
  return () => {
    window.clearTimeout(first);
    window.clearInterval(interval);
  };
}

export async function checkForFrontendOta({ silent = false, deferPrompt = false } = {}): Promise<FrontendOtaCheckResult | null> {
  if (!isTauriRuntime()) return null;
  if (!silent) manualRequested = true;
  if (deferPrompt) deferToNative = true;
  if (inFlightCheck) return inFlightCheck;
  useFrontendOtaStore.setState({ checking: true });
  inFlightCheck = runFrontendCheck().finally(() => {
    inFlightCheck = null;
    manualRequested = false;
    deferToNative = false;
    useFrontendOtaStore.setState({ checking: false });
  });
  return inFlightCheck;
}

async function runFrontendCheck() {
  const result = await checkFrontendOta();
  const silent = !manualRequested;
  useFrontendOtaStore.setState({ lastCheck: result, otaStatus: result.otaStatus,
    ...(!result.otaStatus.pendingBundleVersion && { lastNotifiedVersion: null }) });
  if (!deferToNative) announceFrontendOta(result, silent);
  return result;
}

export function announceFrontendOta(result: FrontendOtaCheckResult, silent: boolean) {
  if (useFrontendOtaStore.getState().lastCheck !== result || nativeHasPriority()) return;
  if (result.status === 'readyToApply' && result.bundleVersion) {
    const suppressed = silent && (!isDesktopUpdateNotificationsEnabled() ||
      useFrontendOtaStore.getState().lastNotifiedVersion === result.bundleVersion);
    if (!suppressed) {
      useFrontendOtaStore.setState({ lastNotifiedVersion: result.bundleVersion });
      toast.info('前端更新已就绪 ' + result.bundleVersion, {
        description: result.notes ?? undefined,
        action: { label: '立即应用', onClick: () => {
          if (!nativeHasPriority() && useFrontendOtaStore.getState().otaStatus?.pendingBundleVersion === result.bundleVersion) {
            void applyFrontendOtaAndReload();
          }
        } },
      });
    }
  } else if (!silent && result.status === 'shellTooOld') {
    toast.info('此更新需要客户端 v' + result.requiredShellVersion);
  } else if (!silent && result.status === 'skippedFailed') {
    toast.info('此版本启动失败，已跳过更新');
  }
}

let applying: Promise<boolean> | null = null;
export function applyFrontendOtaAndReload(onFlushBeforeReload = registeredFlush): Promise<boolean> {
  applying ??= applyAndReload(onFlushBeforeReload).finally(() => { applying = null; });
  return applying;
}

async function applyAndReload(onFlushBeforeReload?: Flush): Promise<boolean> {
  if (!canActivateFrontendOta() || nativeHasPriority()) return false;
  const pendingVersion = () => useFrontendOtaStore.getState().otaStatus?.pendingBundleVersion;
  const selected = pendingVersion();
  if (!selected) return false;
  try {
    // A failed network check leaves the previously verified slot available offline.
    if (inFlightCheck) await inFlightCheck.catch(() => {});
    if (nativeHasPriority() || pendingVersion() !== selected) return false;
    if (!await onFlushBeforeReload?.(true)) {
      toast.error('未能确认草稿已保存，已取消应用更新');
      return false;
    }
    if (nativeHasPriority() || pendingVersion() !== selected) return false;
    if (inFlightCheck) {
      toast.info('正在检查前端更新，请稍后重试');
      return false;
    }
    const otaStatus = await applyPendingFrontendOta();
    useFrontendOtaStore.setState({ otaStatus });
    if (otaStatus.activeBundleVersion !== selected || otaStatus.bootConfirmed) return false;
    window.location.reload();
    return true;
  } catch (err) {
    toast.error('应用前端更新失败：' + String(err));
    return false;
  }
}
