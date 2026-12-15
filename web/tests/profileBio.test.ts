// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import ProfilePage from '@/pages/ProfilePage';

const state = vi.hoisted(() => ({
  user: { id: 1, username: 'Alice', bio: 'old', pp: null, rank: null, accuracy: null },
  view: 'profile', recommendations: [], myLibraries: [], fetchMine: vi.fn(async () => {}),
  fetchRecommendations: vi.fn(), fetchMe: vi.fn(), refresh: vi.fn(),
}));
vi.mock('@/store', () => ({ useStore: (select: (s: typeof state) => unknown) => select(state) }));
vi.mock('@/lib/siteEvents', () => ({
  useActivePageRefresh: (opts: { scopes: string[]; onRefresh: typeof state.refresh }) => {
    if (opts.scopes.includes('libraries')) state.refresh = opts.onRefresh;
  },
}));
vi.mock('@/lib/pageTransition', () => ({ usePageReady: vi.fn() }));
vi.mock('@/lib/useDeviceAdaptation', () => ({ useDeviceAdaptation: () => false }));
vi.mock('@/lib/useMyFavorites', () => ({ useMyFavorites: () => ({}) }));
vi.mock('@/components/TopBar', () => ({ default: () => null }));
vi.mock('@/components/ProfileFavorites', () => ({ FavoriteBeatmaps: () => null, FavoriteSounds: () => null }));
vi.mock('@/components/ProfileBeatmaps', () => ({ ProfileBeatmaps: () => null }));
vi.mock('@/components/ModQueueProfileCard', () => ({ ModQueueProfileCard: () => null }));
vi.mock('@/components/UploadLibraryButton', () => ({ UploadLibraryButton: () => null }));
vi.mock('@/components/BeatmapCard', () => ({ AddRecommendationRow: () => null }));
vi.mock('@/components/VersionsDialog', () => ({ default: () => null }));
vi.mock('@/components/LibraryFilesDialog', () => ({ default: () => null }));

it('preserves bio drafts across a site refresh and resets them on account changes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = () => act(async () => root.render(createElement(ProfilePage)));
  await render();
  const input = host.querySelector('textarea')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'draft');
  await act(async () => { input.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(input.value).toBe('draft');
  state.fetchMe.mockImplementation(() => { state.user = { ...state.user }; });
  await state.refresh();
  await render();
  expect(state.fetchMe).toHaveBeenCalled();
  expect.soft(input.value).toBe('draft');
  state.user = { ...state.user, id: 2, bio: 'other' };
  await render();
  expect(input.value).toBe('other');
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
