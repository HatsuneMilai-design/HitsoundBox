import React, { Children, createElement, isValidElement, type EffectCallback, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ClientSettingsPage } from '@/desktop/ClientSettingsPage';
import { DesktopShell } from '@/desktop/DesktopShell';
import { Sidebar } from '@/desktop/Sidebar';
import { useDesktopStore } from '@/desktop/desktopStore';
import * as ota from '@/desktop/frontendOta';
import * as native from '@/desktop/tauriApi';
import { useUpdaterStore } from '@/desktop/updater';

const effects = vi.hoisted(() => [] as EffectCallback[]);
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useEffect: (effect: EffectCallback) => { effects.push(effect); },
}));

beforeEach(() => {
  vi.spyOn(React, 'useSyncExternalStore').mockImplementation((_, getSnapshot) => getSnapshot());
  ota.useFrontendOtaStore.setState(ota.useFrontendOtaStore.getInitialState());
  useUpdaterStore.getState().reset();
  useDesktopStore.setState({ settings: { ...useDesktopStore.getState().settings, updateNotifications: false } });
});
afterEach(() => { effects.length = 0; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function updateClick(node: ReactNode): (() => void) | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode; 'data-testid'?: string; onClick?: () => void }>(child)) continue;
    if (child.props['data-testid'] === 'nav-update') return child.props.onClick;
    const click = updateClick(child.props.children);
    if (click) return click;
  }
}

it('shows the OTA badge with reminders off, applies on click and gives native updates priority', () => {
  const apply = vi.spyOn(ota, 'applyFrontendOtaAndReload').mockResolvedValue(true);
  ota.useFrontendOtaStore.setState({ otaStatus: { shellVersion: '1.1.0', activeBundleVersion: null,
    pendingBundleVersion: 'web-2', pendingNotes: null, pendingPubDate: null,
    lastGoodBundleVersion: null, usingOta: false, bootConfirmed: true } });
  expect(renderToStaticMarkup(createElement(Sidebar))).toContain('hsb-update-dot');
  let click: (() => void) | undefined;
  const Probe = () => { const tree = Sidebar({ defaultMenuOpen: true }); click = updateClick(tree); return tree; };
  const html = renderToStaticMarkup(createElement(Probe));
  expect(html).toContain('刷新应用更新');
  expect(html).toContain('hsb-update-dot');
  click!();
  expect(apply).toHaveBeenCalledOnce();
  useUpdaterStore.setState({ status: 'available', availableVersion: '2.0.0', discoverySource: 'manual' });
  expect(renderToStaticMarkup(createElement(Probe))).toContain('发现更新 v2.0.0');
  click!();
  expect(useUpdaterStore.getState().modalOpen).toBe(true);
  expect(apply).toHaveBeenCalledOnce();
});

it('shows a pending OTA check in both controls while the native result is already current', () => {
  useUpdaterStore.setState({ status: 'up-to-date' });
  ota.useFrontendOtaStore.setState({ checking: true });
  expect(renderToStaticMarkup(createElement(Sidebar, { defaultMenuOpen: true }))).toContain('检查更新中');
  const settings = renderToStaticMarkup(createElement(ClientSettingsPage));
  expect(settings).toContain('正在检查更新');
  expect(settings).not.toContain('当前已是最新版本');
  ota.useFrontendOtaStore.setState({ checking: false });
  expect(renderToStaticMarkup(createElement(ClientSettingsPage))).toContain('当前已是最新版本');
});

it('mounts and cancels the 3-second and two-hour OTA timers with reminders off, including after an offline tick', async () => {
  vi.useFakeTimers();
  vi.spyOn(native, 'isTauriRuntime').mockReturnValue(true);
  const check = vi.spyOn(native, 'checkFrontendOta').mockRejectedValue(new Error('offline'));
  const Probe = () => { DesktopShell({ shownView: 'library', shownUserId: null }); return null; };
  renderToStaticMarkup(createElement(Probe));
  const mount = effects.find(effect => effect === ota.scheduleFrontendOtaChecks);
  expect(mount).toBeTypeOf('function');
  vi.stubGlobal('window', { setTimeout, clearTimeout, setInterval, clearInterval });
  const unmount = mount!();
  if (typeof unmount !== 'function') throw new Error('missing timer cleanup');
  await vi.advanceTimersByTimeAsync(2999);
  expect(check).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(check).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000 - 3000);
  expect(check).toHaveBeenCalledTimes(2);
  unmount();
  await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
  expect(check).toHaveBeenCalledTimes(2);
});

it('renders merged display-and-appearance card without window mode or resolution and separates update toggles', () => {
  const html = renderToStaticMarkup(createElement(ClientSettingsPage));
  expect(html).toContain('显示与外观');
  expect(html).toContain('显示当前帧数（FPS）');
  expect(html).toContain('自动检查客户端更新');
  expect(html).toContain('接收更新推送通知');
  expect(html).not.toContain('窗口模式');
  expect(html).not.toContain('窗口分辨率');
});
