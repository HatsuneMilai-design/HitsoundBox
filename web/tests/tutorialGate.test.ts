import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

const harness = vi.hoisted(() => ({
  view: 'editor', osuId: null as number | null,
  cursor: 0, values: [] as unknown[],
  effects: [] as (() => void | (() => void))[],
  ready: true,
}));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.values)) harness.values[index] = typeof initial === 'function' ? initial() : initial;
    return [harness.values[index], (next: unknown) => {
      harness.values[index] = typeof next === 'function' ? next(harness.values[index]) : next;
    }];
  },
  useEffect: (effect: () => void | (() => void)) => { harness.effects.push(effect); },
  useSyncExternalStore: (subscribe: (notify: () => void) => () => void, snapshot: () => boolean) => {
    harness.effects.push(() => subscribe(() => {}));
    return snapshot();
  },
}));
vi.mock('@/store', () => ({ useStore: (select: (s: unknown) => unknown) => select({
  view: harness.view, user: harness.osuId === null ? null : { osu_id: harness.osuId },
}) }));
vi.mock('@/components/tutorial/Tutorial', () => ({ default: () => null }));
import TutorialGate from '@/components/tutorial/TutorialGate';
import { TUTORIAL_RESTART_EVENT, TUTORIAL_STEPS, isTutorialDone, markTutorialDone, resetTutorial, tutorialKey } from '@/lib/tutorial';

interface TourProps { steps: unknown[]; onDone(completed: boolean): void }
let cleanups: (() => void)[];
let restartTarget: EventTarget;
let observerCallback: (() => void) | undefined;

function render(activeView?: string) {
  harness.cursor = 0; harness.effects = [];
  return TutorialGate({ activeView }) as ReactElement<TourProps> | null;
}
function effects() {
  for (const effect of harness.effects.splice(0)) {
    const cleanup = effect(); if (typeof cleanup === 'function') cleanups.push(cleanup);
  }
}
beforeEach(() => {
  cleanups?.forEach(fn => fn()); cleanups = [];
  harness.view = 'editor'; harness.osuId = null; harness.cursor = 0; harness.values = []; harness.effects = []; harness.ready = true;
  const items = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => items.set(k, v),
    removeItem: (k: string) => items.delete(k), key: (i: number) => [...items.keys()][i] ?? null,
    get length() { return items.size; },
  });
  restartTarget = new EventTarget(); vi.stubGlobal('window', restartTarget);
  vi.stubGlobal('document', { querySelector: () => harness.ready ? {} : null, body: {} });
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: () => void) { observerCallback = callback; }
    observe() {} disconnect() {}
  });
});
afterEach(() => { cleanups.splice(0).forEach(fn => fn()); vi.unstubAllGlobals(); });

describe('编辑器首次引导门禁', () => {
  it('匿名第一次进入editor启动，完成与跳过都记guest，本次关闭；其余页仍要求登录', () => {
    const first = render(); effects(); const tour = render() ?? first;
    expect(tour).not.toBeNull(); expect(tour!.props.steps).toBe(TUTORIAL_STEPS.editor);
    tour!.props.onDone(false);
    expect(isTutorialDone('guest', 'editor')).toBe(true); expect(render()).toBeNull();
    for (const view of ['library', 'profile', 'user', 'admin']) { harness.view = view; expect(render()).toBeNull(); }
    resetTutorial('guest', 'editor'); harness.view = 'editor';
    restartTarget.dispatchEvent(new Event(TUTORIAL_RESTART_EVENT));
    const second = render(); effects(); const restarted = render() ?? second;
    expect(restarted).not.toBeNull(); restarted!.props.onDone(true);
    expect(isTutorialDone('guest', 'editor')).toBe(true);
  });

  it('换号／登录／退出马上卸载旧身份教程，新身份用独立key，回调不写错账号', () => {
    render(); effects(); const guest = render()!;
    harness.osuId = 123; const logged = render(); effects(); const loginTour = render() ?? logged;
    expect(loginTour).not.toBeNull(); expect(loginTour!.key).not.toBe(guest.key);
    loginTour!.props.onDone(true);
    expect(isTutorialDone(123, 'editor')).toBe(true); expect(isTutorialDone('guest', 'editor')).toBe(false);
    harness.osuId = 456; const other = render(); effects(); expect(render() ?? other).not.toBeNull();
    harness.osuId = null; const back = render(); effects(); expect(render() ?? back).not.toBeNull();
  });

  it('activeView跟随实际显示页面，store提前切到editor时不启动；切走立即卸载且不写完成', () => {
    expect(render('library')).toBeNull(); effects();
    const entering = render('editor'); effects(); expect(render('editor') ?? entering).not.toBeNull();
    expect(render('library')).toBeNull();
    expect(isTutorialDone('guest', 'editor')).toBe(false);
  });

  it('编辑器目标未挂载时等待，元素出现后开始，不会自动走完空页面', () => {
    harness.ready = false;
    expect(render()).toBeNull(); effects(); expect(render()).toBeNull();
    harness.ready = true; observerCallback?.();
    expect(render()).not.toBeNull(); expect(isTutorialDone('guest', 'editor')).toBe(false);
  });

  it('已有v3各页标记继续生效，登录用户本页未完成才启动', () => {
    harness.osuId = 123; harness.view = 'library';
    markTutorialDone(123, 'library'); expect(render()).toBeNull(); effects();
    expect(localStorage.getItem(tutorialKey(123, 'library'))).toBe('done');
    resetTutorial(123, 'library'); const home = render(); effects(); expect(render() ?? home).not.toBeNull();
    expect(isTutorialDone(123, 'profile')).toBe(false);
  });
});

it('waits for the lazy profile target and uses profile steps on a self visit', () => {
  harness.osuId = 123;
  harness.ready = false;
  const query = vi.spyOn(document, 'querySelector');
  expect(render('profile')).toBeNull();
  effects();
  expect(query).toHaveBeenCalledWith('[data-tour="profile-info"]');
  harness.ready = true;
  observerCallback?.();
  expect(render('profile')?.props.steps).toBe(TUTORIAL_STEPS.profile);
  expect(render('user')).toBeNull();
});
