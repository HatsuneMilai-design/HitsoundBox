import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryBrowseTree } from '@/components/CategoryTree';
import LibraryPage from '@/pages/LibraryPage';
import { fetchCommunityLibraries } from '@/lib/api';
import { useStore } from '@/store';
import type { User } from '@/types';

const harness = vi.hoisted(() => ({
  cursor: 0,
  effects: [] as { deps?: readonly unknown[]; cleanup?: () => void }[],
  pending: [] as (() => void)[],
}));
vi.hoisted(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } });
});
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useCallback: (callback: unknown) => callback,
    useMemo: (factory: () => unknown) => factory(),
    useState: (initial: unknown) => [initial, () => {}],
    useRef: (initial: unknown) => ({ current: initial }),
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      const index = harness.cursor++;
      const previous = harness.effects[index];
      if (previous && deps && previous.deps && deps.length === previous.deps.length
        && deps.every((dep, i) => Object.is(dep, previous.deps![i]))) return;
      harness.pending.push(() => {
        previous?.cleanup?.();
        const cleanup = effect();
        harness.effects[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
      });
    },
  };
});
vi.mock('@/lib/pageTransition', () => ({ usePageReady: () => {} }));
vi.mock('@/components/ResizableSidebar', () => ({ SidebarHandle: () => null }));
vi.mock('@/lib/useSidebarWidth', () => ({ useSidebarWidth: () => ({ width: 270, handleProps: {} }) }));
vi.mock('@/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/store')>();
  const useStore = Object.assign(
    (selector: (state: ReturnType<typeof actual.useStore.getState>) => unknown) => selector(actual.useStore.getState()),
    actual.useStore,
  );
  return { ...actual, useStore };
});
function render(component: () => unknown = LibraryBrowseTree) {
  harness.cursor = 0;
  component();
  harness.pending.splice(0).forEach((effect) => effect());
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}
const user = { id: 7, username: 'Alice', role: 'user', status: 'normal' } as User;
const list = (name: string) => new Response(JSON.stringify({ libraries: [{ id: 1, owner_username: name }] }));

beforeEach(() => {
  harness.cursor = 0;
  harness.effects = [];
  harness.pending = [];
  useStore.setState({ user: null, communityLibraries: [], communityFiles: {} });
});
afterEach(() => vi.unstubAllGlobals());

describe('音效树会话更新', () => {
  it('新版首页登录后也重新加载库列表', async () => {
    const old = deferred<Response>();
    const fresh = deferred<Response>();
    let libraryCalls = 0;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url === '/api/libraries') return ++libraryCalls === 1 ? old.promise : fresh.promise;
      return Promise.resolve(new Response(JSON.stringify({ recommendations: [] })));
    }));
    render(LibraryPage);
    expect(libraryCalls).toBe(1);
    useStore.setState({ user });
    render(LibraryPage);
    expect(libraryCalls).toBe(2);
    const current = useStore.getState().fetchLibraries();
    fresh.resolve(list('登录可见'));
    old.resolve(list('匿名可见'));
    await current;
    expect(useStore.getState().communityLibraries).toMatchObject([{ owner_username: '登录可见' }]);
  });
  it('/me晚于初始列表到达时重新加载，重复消费者合并新会话在途请求', async () => {
    const me = deferred<Response>();
    const fresh = deferred<Response>();
    const fetcher = vi.fn()
      .mockReturnValueOnce(me.promise)
      .mockResolvedValueOnce(list('匿名可见'))
      .mockReturnValueOnce(fresh.promise);
    vi.stubGlobal('fetch', fetcher);
    const auth = useStore.getState().fetchMe();
    render();
    await fetchCommunityLibraries();
    expect(useStore.getState().communityLibraries).toMatchObject([{ owner_username: '匿名可见' }]);
    me.resolve(new Response(JSON.stringify({ user })));
    await auth;
    expect(useStore.getState().communityLibraries).toEqual([]);
    render();
    expect(fetcher).toHaveBeenCalledTimes(3);
    const anotherConsumer = useStore.getState().fetchLibraries();
    expect(fetcher).toHaveBeenCalledTimes(3);
    fresh.resolve(list('登录可见'));
    await anotherConsumer;
    expect(useStore.getState().communityLibraries).toMatchObject([{ owner_username: '登录可见' }]);
  });

  it('旧会话列表不能回写，同账号权限变化会失效而显示资料更新不会', async () => {
    useStore.setState({ user });
    const old = deferred<Response>();
    const fresh = deferred<Response>();
    const fetcher = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    vi.stubGlobal('fetch', fetcher);
    render();
    const previous = useStore.getState().fetchLibraries();
    useStore.setState({ user: { ...user, username: 'New name', avatar_url: 'new.png' } });
    render();
    expect(fetcher).toHaveBeenCalledTimes(1);
    useStore.setState({ user: { ...user, role: 'admin' } });
    render();
    expect(fetcher).toHaveBeenCalledTimes(2);
    const current = useStore.getState().fetchLibraries();
    expect(fetcher).toHaveBeenCalledTimes(2);
    fresh.resolve(list('新权限可见'));
    await current;
    old.resolve(list('旧权限可见'));
    await previous;
    expect(useStore.getState().communityLibraries).toMatchObject([{ owner_username: '新权限可见' }]);
  });
});
