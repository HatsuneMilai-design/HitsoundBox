// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '@/App';
import { dismissBrowserAudioWarning } from '@/lib/browserCompatibility';
import { isTutorialDone } from '@/lib/tutorial';

// Render the real warning and tutorial together on a signed-in user's first visit.
vi.mock('@/store', () => {
  const state = { view: 'library', user: { id: 7, osu_id: 7 }, fetchMe: vi.fn(), closeLibraryDetail: vi.fn() };
  return { useStore: (select: (value: typeof state) => unknown) => select(state) };
});
vi.mock('@/pages/LibraryPage', () => ({ default: () => null }));
vi.mock('@/lib/siteEvents', () => ({ stopSiteEvents: vi.fn(), startSiteEvents: vi.fn() }));
vi.mock('@/lib/pageTransition', () => ({ usePageTransition: (key: string) => ({ key }) }));
vi.mock('@/lib/editorReturn', () => ({ captureHistoryEntry: vi.fn(), restoreEditorReturnScroll: vi.fn() }));
vi.mock('@/lib/useDeviceAdaptation', () => ({ useDeviceAdaptation: () => false }));
vi.mock('@/lib/webSettings', () => ({ useWebSettings: () => ({}) }));
vi.mock('@/editor/cloud/transferApi', () => ({ createEditorTransferApi: vi.fn() }));
vi.mock('@/components/editor-transfers/EditorTransferGate', () => ({ EditorTransferGate: () => null }));
vi.mock('@/components/mascot/mascotSettings', () => ({ useMascotSettings: () => ({ enabled: false }) }));
vi.mock('@/components/mascot/MascotWidget', () => ({ default: () => null }));
vi.mock('@/components/GlobalVolumeHud', () => ({ default: () => null }));
vi.mock('@/components/UserSoundDownloadTray', () => ({ default: () => null }));
vi.mock('@/components/WebCustomCursor', () => ({ WebCustomCursor: () => null }));
vi.mock('@/components/FpsOverlay', () => ({ FpsOverlay: () => null }));
vi.mock('@/components/social/NotificationPushBridge', () => ({ NotificationPushBridge: () => null }));
vi.mock('@/components/ui/sonner', () => ({ Toaster: () => null }));
vi.mock('@/components/ui/confirm-dialog', () => ({ ConfirmDialogHost: () => null, cancelAll: vi.fn() }));

let root: ReturnType<typeof createRoot>;
const warning = () => document.querySelector('[data-testid="browser-audio-warning-dialog"]');
const tutorial = () => document.querySelector('[data-tutorial-active]');
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Firefox/130');
  localStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([false, true])('keeps focus and Escape with the warning, then starts the unfinished tutorial (strict %s)', async strict => {
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  await act(async () => root.render(strict ? <StrictMode><App /></StrictMode> : <App />));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(warning()?.contains(document.activeElement)).toBe(true);
  expect.soft(tutorial()).toBeNull();
  expect.soft(focus.mock.contexts.some(el => el instanceof HTMLElement && el.closest('[data-tutorial-active]'))).toBe(false);
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  // Tutorial skip persists completion after its 320ms fade.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
  expect.soft(isTutorialDone(7, 'library')).toBe(false);
  expect.soft(warning()).toBeNull();
  expect(tutorial()?.contains(document.activeElement)).toBe(true);
});

it('starts the tutorial immediately if the warning was previously dismissed', async () => {
  dismissBrowserAudioWarning();
  await act(async () => root.render(<App />));
  expect(warning()).toBeNull();
  expect(tutorial()?.contains(document.activeElement)).toBe(true);
});
