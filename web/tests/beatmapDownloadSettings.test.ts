// @vitest-environment jsdom
import { createRoot } from 'react-dom/client';
import { WebSettingsDialog } from '@/components/WebSettingsDialog';
import { BeatmapLinkInput } from '@/editor/BeatmapLinkInput';
import { readWebBeatmapSourcePref } from '@/lib/beatmapDownload';
import { act, createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import LibraryPage from '@/pages/LibraryPage';

it('站点存储被禁用时，音效库和顶栏仍能渲染并读取设置弹窗的下载源偏好', () => {
  const denied = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('blocked', 'SecurityError');
  });
  try {
    expect(renderToString(createElement(LibraryPage))).toContain('site-topbar');
    expect(denied).toHaveBeenCalled();
  } finally {
    denied.mockRestore();
  }
});

it('keeps Tokyo selection in sync between the editor and web settings', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(BeatmapLinkInput, {
      ready: true, onImport: vi.fn(), onImportBusyChange: vi.fn(),
    })));
    await act(async () => host.querySelector('input')!.click());
    const buttons = host.querySelectorAll<HTMLButtonElement>('[data-testid="beatmap-link-source-bar"] button');
    expect(Array.from(buttons, b => b.textContent)).toEqual(['Sayo', '东京镜像', '直连']);
    await act(async () => buttons[1].click());
    expect(readWebBeatmapSourcePref()).toBe('cloud_relay_first');
    await act(async () => root.render(createElement(WebSettingsDialog, { open: true, onOpenChange: vi.fn() })));
    expect(document.querySelector('[data-testid="web-setting-source-pref"]')?.textContent).toContain('云端镜像（东京）');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    window.localStorage.removeItem('hsb.beatmapDownload.webSourcePref.v1');
    vi.unstubAllGlobals();
  }
});
