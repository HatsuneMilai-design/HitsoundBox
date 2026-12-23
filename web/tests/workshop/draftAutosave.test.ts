// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WorkshopPage from '@/pages/WorkshopPage';
import { DEFAULT_PATCH } from '@/workshop/model';

const { db, noteOn, error } = vi.hoisted(() => ({
  db: { get: vi.fn(), put: vi.fn(), transaction: vi.fn(), close: vi.fn() },
  noteOn: vi.fn(async () => {}), error: vi.fn(),
}));
vi.mock('idb', () => ({ openDB: async () => db }));
vi.mock('sonner', () => ({ toast: { error, success: vi.fn() } }));
vi.mock('@/store', () => {
  const state = { view: 'workshop', user: null, volume: .8 };
  return { useStore: Object.assign((select: (s: typeof state) => unknown) => select(state), {
    getState: () => state, subscribe: () => () => {},
  }) };
});
vi.mock('@/workshop/player', () => ({ WorkshopPlayer: class {
  audioContext = () => ({});
  noteOn = noteOn;
  noteOff() {}
  configure() {}
  setTrackGain() {}
  setVolume() {}
  stopPrefix() {}
  stopAll() {}
  dispose() {}
} }));
vi.mock('@/components/TopBar', () => ({ default: () => null }));
vi.mock('@/workshop/TrackWaveform', () => ({ TrackWaveform: () => null }));
vi.mock('@/workshop/WorkshopLibrary', () => ({ WorkshopLibrary: () => null }));
vi.mock('@/workshop/WorkshopCloudSave', () => ({ WorkshopCloudSave: () => null }));
vi.mock('@/workshop/WorkshopProjects', () => ({ WorkshopProjects: () => null }));

const draft = {
  version: 2, revision: 7, name: '初始组合', activeId: 'a',
  tracks: ['a', 'b'].map(id => ({ id, patch: DEFAULT_PATCH, sample: null, note: 60, included: true })),
};
let root: Root;
const store = { get: vi.fn(), put: vi.fn() };
const cards = () => document.querySelectorAll<HTMLElement>('[data-testid="workshop-track"]');
const duplicate = () => act(() => document.querySelector<HTMLButtonElement>('button[aria-label^="复制音效"]')!.click());
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(500); });

beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  db.get.mockResolvedValue(draft);
  store.get.mockResolvedValue(draft);
  db.transaction.mockReturnValue({ store, done: Promise.resolve() });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(createElement(WorkshopPage)); });
  expect(cards()).toHaveLength(2);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('仅恢复已有草稿不回写', async () => {
  await settle();
  expect(db.put).not.toHaveBeenCalled();
  expect(db.transaction).not.toHaveBeenCalled();
});

it('切轨、键盘试听和失焦不写草稿，编辑后按恢复的版本保存', async () => {
  await settle();
  vi.clearAllMocks();
  act(() => cards()[1].click());
  expect(cards()[1].dataset.active).toBe('true');
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS' })); });
  expect(noteOn).toHaveBeenCalledWith('keyboard:KeyS', 62, .8, false);
  act(() => { window.dispatchEvent(new Event('blur')); });
  await settle();
  expect(db.put).not.toHaveBeenCalled();
  expect(db.transaction).not.toHaveBeenCalled();
  await duplicate();
  await settle();
  expect(store.put).toHaveBeenCalledOnce();
  expect(store.put).toHaveBeenCalledWith(expect.objectContaining({ revision: 8, tracks: expect.any(Array) }), 'current');
  expect(store.put.mock.calls[0][0].tracks).toHaveLength(3);
});

it('冲突后保留本页编辑，提示先导出再刷新，离开保护与失焦不会覆盖新版', async () => {
  store.get.mockResolvedValue({ ...draft, name: '另一标签页', revision: 8 });
  await duplicate();
  await settle();
  expect(cards()).toHaveLength(3);
  expect(document.querySelector('.workshop-cache-status')?.textContent).toMatch(/其他标签页.*导出.*刷新/);
  expect(error).toHaveBeenCalledWith(expect.stringMatching(/其他标签页/));
  expect(document.body.textContent).not.toContain('重试缓存');
  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  act(() => { window.dispatchEvent(new Event('pagehide')); });
  await settle();
  expect(db.put).not.toHaveBeenCalled();
  expect(store.put).not.toHaveBeenCalled();
  expect(db.transaction).toHaveBeenCalledOnce();
});
