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

function suspenseChildren(node: ReactNode): ReactNode[] {
  return Children.toArray(node).flatMap(child => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return [];
    if (child.type === React.Suspense) return Children.toArray(child.props.children);
    return suspenseChildren(child.props.children);
  });
}

it.each(['library', 'editor', 'workshop', 'beatmaps', 'settings', 'changelog', 'profile', 'modqueue', 'admin', 'user'])(
  'waits for bootstrap and the committed %s view, cancelling on boundary unmount', shownView => {
    vi.useFakeTimers();
    vi.spyOn(native, 'isTauriRuntime').mockReturnValue(true);
    const confirm = vi.spyOn(ota, 'confirmFrontendBootOnMount').mockResolvedValue();
    const previous = useDesktopStore.getState().ready;
    const render = (ready: boolean, committed: boolean) => {
      useDesktopStore.setState({ ready });
      let mounted = false;
      const Probe = () => {
        effects.length = 0;
        const tree = DesktopShell({ shownView, shownUserId: 123 });
        const children = suspenseChildren(tree);
        if (committed && !mounted) {
          const marker = children[1];
          if (!isValidElement<{ onMounted: (value: boolean) => void }>(marker)) throw Error('missing Suspense boot marker');
          // Simulate the primary tree committing. The fallback never runs this effect.
          const start = effects.length;
          const Marker = marker.type as React.FunctionComponent<typeof marker.props>;
          Marker(marker.props);
          mounted = true;
          effects.slice(start).forEach(effect => effect());
        }
        return null;
      };
      renderToStaticMarkup(createElement(Probe));
      return effects.find(effect => effect.toString().includes('confirmFrontendBootOnMount'))?.();
    };
    try {
      render(true, false);
      vi.runAllTimers();
      expect(confirm).not.toHaveBeenCalled();
      render(false, true);
      vi.runAllTimers();
      expect(confirm).not.toHaveBeenCalled();
      const cleanup = render(true, true);
      if (typeof cleanup === 'function') cleanup();
      vi.runAllTimers();
      expect(confirm).not.toHaveBeenCalled();
      render(true, true);
      vi.runAllTimers();
      expect(confirm).toHaveBeenCalledOnce();
    } finally { useDesktopStore.setState({ ready: previous }); }
  },
);

it('confirms the editor when it commits before the startup library resolves', () => {
  vi.useFakeTimers();
  vi.spyOn(native, 'isTauriRuntime').mockReturnValue(true);
  const confirm = vi.spyOn(ota, 'confirmFrontendBootOnMount').mockResolvedValue();
  const previous = useDesktopStore.getState().ready;
  let committed = false;
  const Probe = () => {
    // Keep the same shell hook state through the route change and the editor's first commit.
    const [shownView, setShownView] = React.useState('library');
    effects.length = 0;
    const tree = DesktopShell({ shownView, shownUserId: null });
    if (shownView === 'library') {
      setShownView('editor');
    } else if (!committed) {
      const children = suspenseChildren(tree);
      // The hidden library and active editor each contribute one lazy child.
      if (children.length < 2) return null;
      const marker = children[2];
      if (!isValidElement<{ onMounted: (value: boolean) => void }>(marker)) throw Error('missing editor boot marker');
      const start = effects.length;
      const Marker = marker.type as React.FunctionComponent<typeof marker.props>;
      Marker(marker.props);
      committed = true;
      effects.slice(start).forEach(effect => effect());
    }
    return null;
  };
  try {
    useDesktopStore.setState({ ready: true });
    renderToStaticMarkup(createElement(Probe));
    expect(committed).toBe(true);
    effects.find(effect => effect.toString().includes('confirmFrontendBootOnMount'))?.();
    vi.runAllTimers();
    expect(confirm).toHaveBeenCalledOnce();
  } finally { useDesktopStore.setState({ ready: previous }); }
});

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

it.each(['downloading', 'ready-to-install', 'installing'] as const)(
  'hides OTA apply button in ClientSettingsPage during native %s even with auto-check disabled',
  (nativeStatus) => {
    useDesktopStore.setState({
      settings: { ...useDesktopStore.getState().settings, updateNotifications: false },
    });
    ota.useFrontendOtaStore.setState({
      otaStatus: {
        shellVersion: '1.1.0',
        activeBundleVersion: null,
        pendingBundleVersion: 'web-9',
        pendingNotes: null,
        pendingPubDate: null,
        lastGoodBundleVersion: null,
        usingOta: false,
        bootConfirmed: true,
      },
    });
    useUpdaterStore.setState({
      status: nativeStatus,
      availableVersion: '2.0.0',
      discoverySource: 'silent',
    });
    const html = renderToStaticMarkup(createElement(ClientSettingsPage));
    expect(html).not.toContain('立即刷新');
    expect(html).toContain('查看更新 v2.0.0');
  },
);
