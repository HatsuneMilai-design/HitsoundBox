import { createRequire } from 'node:module';
import { createElement as h, Profiler } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CustomCursorLayer } from '@/components/CustomCursorLayer';
import { EditorToaster } from '@/editor/EditorToaster';
import { EditorTransferGate } from '@/components/editor-transfers/EditorTransferGate';
import { openTransferInbox, clearTransferInboxRequest } from '@/editor/cloud/transferInbox';
import { GlobalVolumeHud } from '@/components/GlobalVolumeHud';
import SoundCard from '@/components/SoundCard';
import { useStore } from '@/store';
import type { SoundEntry } from '@/types';

vi.mock('@/components/social/widgets', () => ({ FavoriteButton: () => null }));
vi.mock('@/lib/siteEvents', () => ({ useSiteEvents: vi.fn() }));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: () => null, DialogContent: () => null, DialogTitle: () => null,
  DialogDescription: () => null, DialogHeader: () => null,
}));

const { JSDOM } = createRequire(new URL('../../web/package.json', import.meta.url))('jsdom');
let root: Root;
let host: HTMLElement;
const sound: SoundEntry = { name: 'clap.wav', path: 'fx/clap.wav', category: 'fx', baseUrl: '/community/5', format: 'wav', size: 8, duration: 1 };

beforeEach(() => {
  const dom = new JSDOM('', { pretendToBeVisual: true, url: 'https://example.org' });
  for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement', 'HTMLCanvasElement', 'MutationObserver',
    'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage']) vi.stubGlobal(key, dom.window[key]);
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  root.unmount();
  clearTransferInboxRequest();
  useStore.setState(useStore.getInitialState());
  vi.useRealTimers();
  vi.restoreAllMocks();
  await new Promise<void>(resolve => setImmediate(resolve));
  window.close();
  vi.unstubAllGlobals();
});

it('scopes press to the control and clears it on release, cancellation, blur and mode change', () => {
  const render = (performanceMode: boolean) => flushSync(() => root.render(h(CustomCursorLayer, { themeCursor: true, dragCursors: true, performanceMode })));
  render(false);
  const control = document.body.appendChild(document.createElement('button'));
  const child = control.appendChild(document.createElement('span'));
  const press = () => child.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, buttons: 1 }));
  for (const type of ['pointerup', 'pointercancel', 'blur', 'pointermove']) {
    press();
    expect(document.documentElement.dataset.customCursorPressed).toBeUndefined();
    expect(control.dataset.hsbCursorPressed).toBe('true');
    window.dispatchEvent(new window.PointerEvent('pointerup', { buttons: 2 }));
    expect(control.dataset.hsbCursorPressed).toBe('true');
    window.dispatchEvent(new window.PointerEvent(type, { buttons: 0, pointerType: 'mouse' }));
    expect(control.dataset.hsbCursorPressed).toBeUndefined();
  }
  const canvas = control.appendChild(document.createElement('canvas'));
  canvas.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }));
  expect(control.dataset.hsbCursorPressed).toBeUndefined();
  press();
  render(true);
  expect(control.dataset.hsbCursorPressed).toBeUndefined();
  expect(host.childElementCount).toBe(0);
});

it('bounds DOM ripples and removes them on animation end or timeout', () => {
  vi.useFakeTimers();
  flushSync(() => root.render(h(CustomCursorLayer, { themeCursor: true, dragCursors: true })));
  expect(host.querySelector('canvas')).toBeNull();
  for (let i = 0; i < 11; i++) document.body.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, clientX: i }));
  expect(document.body.dataset.hsbCursorPressed).toBeUndefined();
  const rings = () => host.querySelectorAll<HTMLElement>('.hsb-cursor-ripple');
  expect(rings()).toHaveLength(10);
  expect(rings()[0].style.left).toBe('1px');
  rings()[0].dispatchEvent(new window.Event('animationend'));
  expect(rings()).toHaveLength(9);
  vi.advanceTimersByTime(380);
  expect(rings()).toHaveLength(0);
});

it('keeps idle cards out of unrelated Zustand updates', () => {
  const commits = vi.fn();
  flushSync(() => root.render(h(Profiler, { id: 'card', onRender: commits }, h(SoundCard, { sound }))));
  commits.mockClear();
  flushSync(() => useStore.setState({ volume: 0.37 }));
  flushSync(() => useStore.setState({ playingPath: 'other', playRequest: { path: 'other', ts: 1 },
    selectedSound: { ...sound, path: 'other' }, communityLibraries: [] }));
  expect(commits).not.toHaveBeenCalled();
  flushSync(() => useStore.setState({ selectedSound: sound }));
  expect(commits).toHaveBeenCalledOnce();
});

it('publishes toast position synchronously and coalesces unchanged geometry', () => {
  let resize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { resize = cb; }
    observe() {}
    disconnect() {}
  });
  const raf = vi.fn();
  vi.stubGlobal('requestAnimationFrame', raf.mockReturnValue(7));
  const cancel = vi.fn();
  vi.stubGlobal('cancelAnimationFrame', cancel);
  const style = document.documentElement.style;
  const set = vi.spyOn(style, 'setProperty');
  const remove = vi.spyOn(style, 'removeProperty');
  flushSync(() => root.render(h(EditorToaster)));
  expect(style.getPropertyValue('--editor-toast-width')).toBeTruthy();
  set.mockClear();
  remove.mockClear();
  resize();
  window.dispatchEvent(new window.Event('resize'));
  expect(raf).toHaveBeenCalledOnce();
  raf.mock.calls[0][0]();
  expect(set).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  resize();
  flushSync(() => root.render(null));
  expect(cancel).toHaveBeenCalledWith(7);
  expect(style.getPropertyValue('--editor-toast-width')).toBe('');
});

it('remeasures a same-width stage when a dock changes sides', async () => {
  host.dataset.testid = 'dock-workspace';
  const observed: Element[] = [];
  let onResize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { onResize = cb; }
    observe(el: Element) { observed.push(el); }
    disconnect() {}
  });
  const raf = vi.fn().mockReturnValue(1);
  vi.stubGlobal('requestAnimationFrame', raf);
  flushSync(() => root.render(h('div', { 'data-testid': 'dock-workspace' }, h('aside', { 'data-testid': 'left-dock' }), h(EditorToaster))));
  const workspace = host.querySelector<HTMLElement>('[data-testid="dock-workspace"]')!;
  const leftDock = workspace.querySelector<HTMLElement>('[data-testid="left-dock"]')!;
  expect(observed).toContain(leftDock);
  const anchor = workspace.querySelector('span')!;
  vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(new window.DOMRect(140, 24, 1, 1));
  onResize();
  expect(raf).toHaveBeenCalledOnce();
  raf.mock.calls[0][0]();
  expect(document.documentElement.style.getPropertyValue('--editor-toast-left')).toBe('140px');
  raf.mockClear();
  const addedDock = document.createElement('aside');
  workspace.prepend(addedDock);
  await Promise.resolve();
  expect(observed).toContain(addedDock);
  expect(raf).toHaveBeenCalledOnce();
});

it('only observes transfer blockers while the inbox needs them', () => {
  const observe = vi.spyOn(MutationObserver.prototype, 'observe');
  const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
  const api = { list: async () => [], reject: vi.fn(), send: vi.fn(), accept: vi.fn(), complete: vi.fn(), getBlob: vi.fn(), findRecipients: vi.fn() };
  flushSync(() => root.render(h(EditorTransferGate, { userId: 5, api, onAccept: vi.fn() })));
  expect(observe).not.toHaveBeenCalled();
  flushSync(() => openTransferInbox(5));
  expect(observe).toHaveBeenCalledWith(document.body, expect.objectContaining({ subtree: true }));
  flushSync(() => clearTransferInboxRequest());
  expect(disconnect).toHaveBeenCalled();
});

it('skips tutorial, target and delta checks for ordinary scrolling', () => {
  flushSync(() => root.render(h(GlobalVolumeHud, { isEditor: false })));
  const query = vi.spyOn(document, 'querySelector');
  const closest = vi.spyOn(host, 'closest');
  const event = new window.WheelEvent('wheel', { bubbles: true, deltaY: 10 });
  const delta = vi.spyOn(event, 'deltaY', 'get');
  host.dispatchEvent(event);
  expect(query).not.toHaveBeenCalled();
  expect(closest).not.toHaveBeenCalled();
  expect(delta).not.toHaveBeenCalled();
  host.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, altKey: true }));
  expect(query).toHaveBeenCalled();
});

vi.mock('@/lib/audio/musicDucking', () => ({ musicDucking: { requestDuck: vi.fn(), releaseDuck: vi.fn() } }));
vi.mock('@/lib/playStats', () => ({ recordPlay: vi.fn() }));
vi.mock('@/lib/audio/lazySoundAudio', () => ({
  LazySoundAudio: class {
    private hooks: { load: (blob: Blob, rec: { normGain: number }) => Promise<void> };
    constructor(_url: string, hooks: { load: (blob: Blob, rec: { normGain: number }) => Promise<void> }) {
      this.hooks = hooks;
    }
    async load() {
      await this.hooks.load(new Blob(), { normGain: 1 });
      return {};
    }
    dispose() {}
  },
}));

it('evicts the least recently used idle audio and revokes its blob', async () => {
  const media = window.HTMLMediaElement.prototype;
  vi.spyOn(media, 'pause').mockImplementation(() => {});
  vi.spyOn(media, 'play').mockResolvedValue();
  vi.spyOn(media, 'load').mockImplementation(() => {});
  let id = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:' + ++id);
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const cards = Array.from({ length: 7 }, (_, i) => h(SoundCard, { key: i, sound: { ...sound, path: i + '.wav' } }));
  flushSync(() => root.render(cards));
  const rows = host.querySelectorAll<HTMLElement>('[data-sound]');
  for (const i of [0, 1, 2, 3, 4, 5, 0, 6]) {
    flushSync(() => rows[i].querySelector('button')!.click());
    await new Promise<void>(resolve => setImmediate(resolve));
    const audio = rows[i].querySelector('audio')!;
    expect(audio).toBeTruthy();
    flushSync(() => audio.dispatchEvent(new window.Event('ended')));
  }
  expect(host.querySelectorAll('audio')).toHaveLength(6);
  expect(rows[0].querySelector('audio')).toBeTruthy();
  expect(rows[1].querySelector('audio')).toBeNull();
  expect(revoke).toHaveBeenCalledWith('blob:2');
});
