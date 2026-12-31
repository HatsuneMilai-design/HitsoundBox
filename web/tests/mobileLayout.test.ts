// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TopBar from '@/components/TopBar';
import { useStore } from '@/store';

describe('网页端移动端（M3 Compact <600px）第一期改造', () => {
  it('MobileBottomNav 定义 4 个主入口并绑定对应路由跳转', () => {
    const source = readFileSync('src/components/MobileBottomNav.tsx', 'utf8');
    expect(source).toContain('data-testid="mobile-bottom-nav"');
    expect(source).toContain("label: '首页'");
    expect(source).toContain("navigateLibrary('official')");
    expect(source).toContain("label: '工坊'");
    expect(source).toContain("setView('workshop')");
    expect(source).toContain("label: '活动'");
    expect(source).toContain("openModQueue(null, 'events')");
    expect(source).toContain("label: '编辑器'");
    expect(source).toContain("setView('editor')");
  });

  it('TopBar 保留桌面导航并在登录/游客菜单补充移动端次级入口', () => {
    const source = readFileSync('src/components/TopBar.tsx', 'utf8');
    expect(source).toContain('data-testid="nav-workshop"');
    expect(source).toContain('data-testid="nav-modqueue"');
    expect(source).toContain('data-testid="nav-changelog"');
    expect(source).toContain('data-testid="nav-download"');
    expect(source).toContain('data-testid="nav-github"');

    const moreMatches = source.match(/site-topbar-mobile-more-item/g) ?? [];
    expect(moreMatches.length).toBeGreaterThanOrEqual(6);
    expect(source).toContain("setView('changelog')");
    expect(source).toContain("setView('download')");
    expect(source).toContain('GitHub 开源仓库');
  });

  it('App 在非编辑器视图挂载 MobileBottomNav', () => {
    const source = readFileSync('src/App.tsx', 'utf8');
    expect(source).toContain("import MobileBottomNav from '@/components/MobileBottomNav'");
    expect(source).toContain("{shownView !== 'editor' && <MobileBottomNav />}");
  });

  it('SoundList 在 <600px 使用视口 root，LibraryPage 目录抽屉支持点击遮罩关闭与把手', () => {
    const soundList = readFileSync('src/components/SoundList.tsx', 'utf8');
    expect(soundList).toContain("'(max-width: 599px)'");
    expect(soundList).toContain('root: mq?.matches ? null : scrollRootRef.current');

    const libraryPage = readFileSync('src/pages/LibraryPage.tsx', 'utf8');
    expect(libraryPage).toContain('className="home-directory-handle"');
    expect(libraryPage).toContain('if (e.target === e.currentTarget) directoryDialog.current?.close();');
  });

  it('核心 CSS 在 <600px 隐藏桌面推广横幅、看板娘并避让底栏', () => {
    const lazer = readFileSync('src/styles/lazer.css', 'utf8');
    expect(lazer).toContain('--hsb-mobile-nav-height');
    expect(lazer).toContain('@media (max-width: 599px)');
    expect(lazer).toContain('.hsb-mascot-stage');

    const libCss = readFileSync('src/pages/LibraryPage.css', 'utf8');
    expect(libCss).toContain('.home-desktop-banner { display: none; }');
    expect(libCss).toContain('.home-sound-rows { overflow: visible; max-height: none; }');

    const volCss = readFileSync('src/components/GlobalVolumeHud.css', 'utf8');
    expect(volCss).toContain('--hsb-mobile-nav-height');

    const trayCss = readFileSync('src/components/UserSoundDownloadTray.css', 'utf8');
    expect(trayCss).toContain('--hsb-mobile-nav-height');
  });

  it('第二期：WorkshopPage 提供三段切换并保留全部 DOM 节点挂载', () => {
    const source = readFileSync('src/pages/WorkshopPage.tsx', 'utf8');
    expect(source).toContain('data-testid="workshop-mobile-tabs"');
    expect(source).toContain('data-mobile-tab={mobileTab}');
    expect(source).toContain('>工作台</button>');
    expect(source).toContain('>调参</button>');
    expect(source).toContain('>琴键</button>');

    const css = readFileSync('src/pages/WorkshopPage.css', 'utf8');
    expect(css).toContain('@media (max-width: 599px)');
    expect(css).toContain("data-mobile-tab='workspace'");
    expect(css).toContain("data-mobile-tab='inspector'");
    expect(css).toContain("data-mobile-tab='keyboard'");
    expect(css).toContain('--hsb-mobile-nav-height');
  });

  it('编辑器在 <600px 由 mobileViewer 控制面板隐藏并保留移动端样式', () => {
    const dock = readFileSync('src/editor/layout/DockWorkspace.tsx', 'utf8');
    expect(dock).not.toContain('mobileCompact');
    expect(dock).not.toContain('compact-panels');
    const editor = readFileSync('src/editor/EditorView.tsx', 'utf8');
    expect(editor).toContain('useMobileEditorViewer()');
    expect(editor).toContain('hidePanels={mobileViewer}');

    const editorCss = readFileSync('src/editor/EditorView.css', 'utf8');
    expect(editorCss).toContain('@media (max-width: 599px)');

    const controlsCss = readFileSync('src/editor/ui/controls.css', 'utf8');
    expect(controlsCss).toContain('@media (max-width: 599px)');

    const panelsCss = readFileSync('src/editor/ui/panels.css', 'utf8');
    expect(panelsCss).toContain('@media (max-width: 599px)');

    const chromeCss = readFileSync('src/editor/ui/chrome.css', 'utf8');
    expect(chromeCss).toContain('@media (max-width: 599px)');
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it('A16 + A27(lazer.css): <600px 隐藏所有真实看板娘类名且性能模式关闭移动底栏毛玻璃并降级不透明底色', () => {
    const lazer = readFileSync('src/styles/lazer.css', 'utf8');
    const mobileBlockIdx = lazer.indexOf('@media (max-width: 599px)');
    expect(mobileBlockIdx).toBeGreaterThan(-1);
    const mobileBlock = lazer.slice(mobileBlockIdx);

    // 必须覆盖真实 DOM 类名，且清除旧错误类名
    for (const cls of [
      '.hsb-mascot-stage',
      '.hsb-mascot-collapsed-pill',
      '.hsb-mascot-drawer',
      '.hsb-mascot-bubble',
      '.hsb-mascot-menu',
      '.hsb-mascot-settings',
    ]) {
      expect(mobileBlock).toContain(cls);
    }
    expect(mobileBlock).not.toContain('.hsb-mascot-collapsed-dock');
    expect(mobileBlock).not.toContain('.hsb-mascot-chat-drawer');

    // A27: 性能模式下关闭 .hsb-mobile-bottom-nav 的 backdrop-filter 并使用不透明底色
    expect(lazer).toMatch(/:root\[data-performance-mode='true'\][\s\S]*?\.hsb-mobile-bottom-nav[\s\S]*?backdrop-filter:\s*none/);
    expect(lazer).toMatch(/:root\[data-performance-mode='true'\]\s*\.hsb-mobile-bottom-nav\s*\{[^}]*background(?:-color)?:\s*#[0-9a-f]{6}/i);
  });

  it('A17: TopBar 在 admin 视图挂载 site-topbar 避免三重导航遮挡，AdminPage 与 LicensesPage 预留移动底栏与安全区空间', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    useStore.setState({ view: 'admin', user: null });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    try {
      act(() => {
        root.render(h(TopBar));
      });
      const header = container.querySelector('header');
      expect(header).toBeTruthy();
      expect(header!.classList.contains('site-topbar')).toBe(true);
    } finally {
      act(() => root.unmount());
    }

    const adminSource = readFileSync('src/pages/AdminPage.tsx', 'utf8');
    expect(adminSource).toContain('--hsb-mobile-nav-height');

    const licCss = readFileSync('src/pages/LicensesPage.css', 'utf8');
    expect(licCss).toContain('env(safe-area-inset-bottom');
    expect(licCss).toContain('--hsb-mobile-nav-height');
  });

  it('A17: WorkshopPage 移动端在调参 Tab 点击「从音效库选音」自动切回 workspace Tab 再滚动定位', () => {
    const workshopSource = readFileSync('src/pages/WorkshopPage.tsx', 'utf8');
    const pickLine = workshopSource.split('\n').find((line) => line.includes('从音效库选音'));
    expect(pickLine).toBeDefined();
    expect(pickLine).toContain("setMobileTab('workspace')");
    expect(pickLine).toContain('setLibraryOpen(true)');
    expect(pickLine).toContain('scrollIntoView');
  });
});
