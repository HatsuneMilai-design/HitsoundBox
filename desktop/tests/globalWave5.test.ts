import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GlobalVolumeHud } from '@/components/GlobalVolumeHud';
import { routeFromPath, pathForRoute, loginUrlFor } from '@/lib/route';
import * as editor from '@/lib/editorReturn';
import * as api from '@/lib/api';
import { useStore } from '@/store';
import * as native from '@/desktop/tauriApi';
import { useDesktopStore } from '@/desktop/desktopStore';

const app = readFileSync('src/App.tsx', 'utf8');
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useStore.setState(useStore.getInitialState());
});

it('canonicalizes only the self alias to /me', () => {
  expect(pathForRoute(routeFromPath('/User/Self/'))).toBe('/me');
  expect(loginUrlFor('/user/self')).toBe('/api/auth/osu?next=%2Fme');
  expect(pathForRoute(routeFromPath('/user/42'))).toBe('/user/42');
  expect(pathForRoute(routeFromPath('/user/self/x'))).toBe('/');
});

it('restores the original editor entry on blocked popstate without adopting destination state', () => {
  const pushState = vi.fn();
  const state = { oslEditorReturn: { url: '/?q=bell', scroll: [{ index: 0, top: 150, left: 0 }] }, extra: 7 };
  const history = { state: state as unknown, pushState };
  vi.stubGlobal('window', { history, location: new URL('https://example.test/editor?draft=1#t') });
  const restore = editor.captureHistoryEntry();
  history.state = { other: true };
  window.location.pathname = '/';
  restore();
  expect(pushState).toHaveBeenCalledWith(state, '', '/editor?draft=1#t');
  expect(app).toContain('restoreEntry.current()');
  expect(app).not.toContain('replaceState(null');
});

it('makes all controls in the hidden volume HUD inert', () => {
  const html = renderToStaticMarkup(createElement(GlobalVolumeHud, { isEditor: true }));
  expect(html).toMatch(/<div[^>]*inert=""/);
  expect(html).toContain('aria-hidden="true"');
});

it.each([true, false])('clears the sign-in marker and local identity on logout (offline=%s)', async offline => {
  const logout = vi.spyOn(api, 'logoutApi');
  if (offline) logout.mockRejectedValue(new Error('offline'));
  else logout.mockResolvedValue({ ok: true });
  vi.stubGlobal('document', { cookie: 'osl_signed_in=1' });
  useStore.setState({ user: { id: 4 } as never, meChecked: false });
  const before = api.apiSessionVersion();
  const pending = useStore.getState().logout();
  if (offline) await expect(pending).rejects.toThrow('本地已登出');
  else await pending;
  expect(document.cookie).toContain('osl_signed_in=; Max-Age=0');
  expect(useStore.getState()).toMatchObject({ user: null, meChecked: true, myLibraries: [] });
  expect(api.apiSessionVersion()).toBeGreaterThan(before);
});

it('ignores logout completion after switching accounts', async () => {
  vi.stubGlobal('document', { cookie: 'osl_signed_in=1' });
  vi.spyOn(api, 'logoutApi').mockResolvedValue({ ok: true });
  const pending = useStore.getState().logout();
  useStore.setState({ user: { id: 6 } as never });
  await pending;
  expect(document.cookie).toBe('osl_signed_in=1');
  expect(useStore.getState().user?.id).toBe(6);
});

it('resets the page boundary when the queue owner changes', () => {
  expect(app).toMatch(/<AppErrorBoundary resetKey=\{[^>]*modQueueOsuId/);
});

it('uses native logout and clears the bridge and desktop identity', async () => {
  const user = { id: 4 } as never;
  const bridge = { signedIn: true, user };
  vi.stubGlobal('window', { hitsoundboxDesktop: bridge });
  vi.stubGlobal('document', { cookie: 'osl_signed_in=1' });
  const snapshot = { signedIn: false, user: null, generation: 4, online: true };
  vi.spyOn(native, 'authLogout').mockResolvedValue(snapshot);
  const http = vi.spyOn(api, 'logoutApi').mockResolvedValue({ ok: true });
  useDesktopStore.setState({ auth: { ...snapshot, signedIn: true, user, generation: 3 }, unreadCount: 5 });
  useStore.setState({ user });
  await useStore.getState().logout();
  expect(http).not.toHaveBeenCalled();
  expect(bridge).toEqual({ signedIn: false, user: null });
  expect(useDesktopStore.getState()).toMatchObject({ auth: snapshot, unreadCount: 0 });
  expect(document.cookie).toContain('Max-Age=0');
});

it('defaults missing updateNotifications to true on bootstrap and settings refresh, preserving false', () => {
  const { setBootstrap, setSettings } = useDesktopStore.getState();
  const missing = { ...native.DEFAULT_CLIENT_SETTINGS, updateNotifications: undefined } as unknown as native.ClientSettings;
  setBootstrap({ settings: missing, auth: useDesktopStore.getState().auth } as native.BootstrapInfo);
  expect(useDesktopStore.getState().settings.updateNotifications).toBe(true);
  setSettings({ ...missing, updateNotifications: false });
  expect(useDesktopStore.getState().settings.updateNotifications).toBe(false);
  setSettings(missing);
  expect(useDesktopStore.getState().settings.updateNotifications).toBe(true);
});

it('checks the native snapshot after a failed revocation before clearing identity', async () => {
  vi.stubGlobal('window', { hitsoundboxDesktop: { signedIn: true } });
  const user = { id: 7 } as never;
  const current = { signedIn: true, user, generation: 5, online: true };
  useStore.setState({ user });
  useDesktopStore.setState({ auth: current });
  vi.spyOn(api, 'logoutApi').mockResolvedValue({ ok: true });
  vi.spyOn(native, 'authLogout').mockRejectedValue(new Error('offline'));
  vi.spyOn(native, 'authGetState').mockResolvedValueOnce(current)
    .mockResolvedValue({ ...current, generation: 6, user: null, signedIn: false });
  await expect(useStore.getState().logout()).rejects.toThrow();
  expect(useStore.getState().user).toBe(user);
  await expect(useStore.getState().logout()).rejects.toThrow();
  expect(useStore.getState().user).toBeNull();
});

it('clears local session state when cookie writes are blocked', async () => {
  vi.stubGlobal('document', { set cookie(value: string) { throw new Error('blocked: ' + value); } });
  vi.spyOn(api, 'logoutApi').mockResolvedValue({ ok: true });
  useStore.setState({ user: { id: 7 } as never });
  await useStore.getState().logout();
  expect(useStore.getState().user).toBeNull();
});

it.each([true, false])('returns to the filtered Library after cancelling Forward to Workshop (entry indices=%s)', indexed => {
  const library = '/?library=7&q=bell#sounds';
  const entries = [{ url: library, state: null as unknown }];
  let index = 0;
  const history = {
    get length() { return entries.length; },
    get state() { return entries[index].state; },
    pushState(state: unknown, _title: string, url: string) {
      entries.splice(++index, entries.length, { url, state: structuredClone(state) });
    },
    go(delta: number) { index += delta; },
    back() { this.go(-1); },
    forward() { this.go(1); },
  };
  vi.stubGlobal('window', {
    history,
    get location() { return new URL(entries[index].url, 'https://example.test'); },
    navigation: indexed ? {
      get currentEntry() { return { index, key: String(index) }; },
      entries: () => entries.map((_, i) => ({ index: i, key: String(i) })),
    } : undefined,
  });
  history.pushState(editor.editorReturnHistoryState(), '', '/editor');
  history.pushState(null, '', '/workshop');
  history.back();
  const cancelLeave = editor.captureHistoryEntry();
  history.forward();
  cancelLeave();
  expect(window.location.pathname).toBe('/editor');
  const fallback = vi.fn();
  editor.requestEditorReturn(fallback);
  const approved = editor.consumeEditorReturn();
  expect(entries[index].url).toBe(library);
  expect(approved).toBe(true);
  expect(fallback).not.toHaveBeenCalled();
  if (indexed) expect(entries.map(entry => entry.url)).toEqual([library, '/editor', '/workshop']);
});
