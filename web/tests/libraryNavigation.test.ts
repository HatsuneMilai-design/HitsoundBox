import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@/store';
import { useLibraryUrlState } from '@/lib/useLibraryUrlState';
import { setLeaveGuard } from '@/lib/leaveGuard';
import type { SoundEntry } from '@/types';

const h = vi.hoisted(() => ({
  cursor: 0, refCursor: 0, effectCursor: 0,
  values: [] as unknown[], refs: [] as { current: unknown }[],
  effects: [] as { deps?: readonly unknown[]; cleanup?: () => void }[], jobs: [] as (() => void)[],
}));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const index = h.cursor++;
    if (!(index in h.values)) h.values[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    return [h.values[index], (next: unknown) => { h.values[index] = typeof next === 'function' ? (next as (value: unknown) => unknown)(h.values[index]) : next; }];
  },
  useRef: (initial: unknown) => h.refs[h.refCursor++] ??= { current: initial },
  useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
    const index = h.effectCursor++, previous = h.effects[index];
    if (deps && previous?.deps && deps.length === previous.deps.length && deps.every((dep, i) => Object.is(dep, previous.deps![i]))) return;
    h.jobs.push(() => {
      previous?.cleanup?.();
      const cleanup = effect();
      h.effects[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
    });
  },
}));
vi.mock('@/store', async original => {
  const { useStore: actual } = await original<typeof import('@/store')>();
  return { useStore: Object.assign((select: (state: ReturnType<typeof actual.getState>) => unknown) => select(actual.getState()), actual) };
});

let url: URL;
let events: EventTarget;
let release: (() => void) | undefined;
const sound: SoundEntry = { name: 'kick.wav', path: 'drums/kick.wav', category: 'drums', format: 'wav', size: 32, duration: .1, libraryId: 7 };
function HookHarness() {
  return useLibraryUrlState();
}
function render() {
  h.cursor = h.refCursor = h.effectCursor = 0;
  const value = HookHarness();
  h.jobs.splice(0).forEach(job => job());
  return value;
}
function settle() { render(); render(); return render(); }
beforeEach(() => {
  vi.useFakeTimers(); h.values = []; h.refs = []; h.effects = []; h.jobs = [];
  url = new URL('https://local.test/user/42'); events = new EventTarget();
  vi.stubGlobal('window', {
    get location() { return url; },
    history: { pushState: vi.fn((_state, _title, next) => { url = new URL(next, url); }), replaceState: vi.fn((_state, _title, next) => { url = new URL(next, url); }) },
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
  });
  useStore.setState({ view: 'user', viewUserId: 42, libraryScope: 'official', selectedCategory: null, selectedSound: null, search: '', libraryNavigationRevision: 0 });
});
afterEach(() => { release?.(); release = undefined; h.effects.forEach(effect => effect.cleanup?.()); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('站内打开库与首页URL恢复', () => {
  it('从玩家页打开库先写目标深链，首页挂载后不再回到官方库', () => {
    expect(useStore.getState().navigateLibrary({ kind: 'community', id: 7 })).toBe(true);
    expect(url.pathname + url.search).toBe('/?library=7');
    settle();
    expect(useStore.getState()).toMatchObject({ view: 'library', libraryScope: { kind: 'community', id: 7 } });
    expect(url.search).toBe('?library=7');
  });

  it('收藏文件的范围、目录、选中条目在离开守卫通过后一次生效；取消时均不变', () => {
    useStore.setState({ view: 'editor', search: 'keep' });
    url = new URL('https://local.test/editor');
    let proceed!: () => void;
    release = setLeaveGuard(next => { proceed = next; return true; });
    expect(useStore.getState().navigateLibrary({ kind: 'community', id: 7 }, { category: sound.category, sound })).toBe(false);
    expect(useStore.getState()).toMatchObject({ view: 'editor', libraryScope: 'official', selectedSound: null, search: 'keep' });
    expect(url.pathname).toBe('/editor');
    proceed(); settle();
    expect(useStore.getState()).toMatchObject({ view: 'library', selectedCategory: 'drums', selectedSound: sound });
    expect(url.search).toBe('?library=7&category=drums');
  });

  it('同一首页内打开库或点击首页，清空旧全站搜索和筛选，保留新的目标地址', () => {
    useStore.setState({ view: 'library' });
    url = new URL('https://local.test/?q=kick&format=wav');
    expect(settle()).toMatchObject({ globalQuery: 'kick', searchFilters: { format: 'wav' } });
    useStore.getState().navigateLibrary({ kind: 'user', id: 42 }, { category: '' });
    expect(settle()).toMatchObject({ globalQuery: '', searchFilters: { format: '' } });
    expect(url.search).toBe('?user=42&category=');
    useStore.getState().navigateLibrary('official'); settle();
    expect(useStore.getState()).toMatchObject({ libraryScope: 'official', selectedCategory: null });
    expect(url.pathname + url.search).toBe('/');
  });

  it('浏览器同页前进后退仍按地址恢复库、目录、关键词和筛选', () => {
    useStore.getState().navigateLibrary({ kind: 'community', id: 7 }); settle();
    url = new URL('https://local.test/?library=8&category=other&q=snare&format=ogg');
    events.dispatchEvent(new Event('popstate'));
    expect(settle()).toMatchObject({ globalQuery: 'snare', searchFilters: { format: 'ogg' } });
    expect(useStore.getState()).toMatchObject({ libraryScope: { kind: 'community', id: 8 }, selectedCategory: 'other' });
    url = new URL('https://local.test/'); events.dispatchEvent(new Event('popstate'));
    expect(settle()).toMatchObject({ globalQuery: '', searchFilters: { format: '' } });
    expect(useStore.getState().libraryScope).toBe('official');
  });
});
