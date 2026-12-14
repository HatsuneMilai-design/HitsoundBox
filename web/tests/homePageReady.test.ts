import { type ReactElement, type ReactNode } from 'react';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LibraryPage from '@/pages/LibraryPage';
import SoundList from '@/components/SoundList';
import { useStore } from '@/store';
import { resetApiSession } from '@/lib/api';
import type { User } from '@/types';

const harness = vi.hoisted(() => ({
  cursor: 0,
  values: [] as unknown[],
  effects: [] as { deps?: readonly unknown[]; cleanup?: () => void }[],
  pending: [] as (() => void)[],
  pageReady: vi.fn(),
}));
vi.hoisted(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } });
});
const sameDeps = (a?: readonly unknown[], b?: readonly unknown[]) => !!a && !!b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  const memo = (factory: () => unknown, deps?: readonly unknown[]) => {
    const index = harness.cursor++;
    const old = harness.values[index] as { deps?: readonly unknown[]; value: unknown } | undefined;
    if (!old || !sameDeps(old.deps, deps)) harness.values[index] = { deps, value: factory() };
    return (harness.values[index] as { value: unknown }).value;
  };
  return {
    ...actual,
    useState: (initial: unknown) => {
      const index = harness.cursor++;
      if (!(index in harness.values)) harness.values[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [harness.values[index], (next: unknown) => {
        harness.values[index] = typeof next === 'function' ? (next as (value: unknown) => unknown)(harness.values[index]) : next;
      }];
    },
    useRef: (initial: unknown) => {
      const index = harness.cursor++;
      if (!(index in harness.values)) harness.values[index] = { current: initial };
      return harness.values[index];
    },
    useMemo: memo,
    useCallback: (callback: unknown, deps?: readonly unknown[]) => memo(() => callback, deps),
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      const index = harness.cursor++;
      const previous = harness.effects[index];
      if (previous && sameDeps(previous.deps, deps)) return;
      harness.pending.push(() => {
        previous?.cleanup?.();
        const cleanup = effect();
        harness.effects[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
      });
    },
  };
});
vi.mock('@/store', async importOriginal => {
  const actual = await importOriginal<typeof import('@/store')>();
  return { ...actual, useStore: Object.assign((selector: (state: ReturnType<typeof actual.useStore.getState>) => unknown) => selector(actual.useStore.getState()), actual.useStore) };
});
vi.mock('@/components/TopBar', () => ({ default: () => null }));
vi.mock('@/components/CategoryTree', () => ({ default: () => null }));
vi.mock('@/components/SoundList', () => ({ default: () => null }));
vi.mock('@/components/BeatmapCard', () => ({ BeatmapCard: () => null }));
vi.mock('@/components/ResizableSidebar', () => ({ SidebarHandle: () => null }));
vi.mock('@/lib/useSidebarWidth', () => ({ useSidebarWidth: () => ({ width: 248, handleProps: {} }) }));
vi.mock('@/lib/useLibraryUrlState', () => ({ useLibraryUrlState: () => ({ globalQuery: '', setGlobalQuery: () => {}, searchFilters: {}, setSearchFilters: () => {} }) }));
vi.mock('@/lib/pageTransition', () => ({ usePageReady: (ready: boolean) => harness.pageReady(ready) }));

function flatten(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(flatten);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...flatten(element.props.children as ReactNode)];
}
function render() {
  harness.cursor = 0;
  const tree = LibraryPage();
  harness.pending.splice(0).forEach(effect => effect());
  return flatten(tree);
}
function visible(nodes: ReturnType<typeof render>) {
  const sections = nodes.find(node => String(node.props.className).includes('home-sections'))!;
  const waiting = nodes.find(node => node.props['data-testid'] === 'home-initial-loading');
  const main = nodes.find(node => node.type === 'main')!;
  expect(!!waiting).toBe(sections.props.hidden === true);
  expect(main.props['aria-busy']).toBe(sections.props.hidden);
  if (sections.props.hidden) {
    expect(sections.props.inert).toBe(true);
    expect(sections.props['aria-hidden']).toBe(true);
  }
  return sections.props.hidden === false;
}
function pendingFetch() {
  const calls: { url: string; resolve: (body: unknown, status?: number) => void; reject: (error: Error) => void }[] = [];
  const fetcher = vi.fn((url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    calls.push({ url, reject, resolve: (body, status = 200) => resolve(Response.json(body, { status })) });
  }));
  vi.stubGlobal('fetch', fetcher);
  return { calls, fetcher, find: (url: string) => calls.find(call => call.url === url)! };
}
async function settle() { await nextTurn(); }
const account = { id: 7, osu_id: 107, username: 'Alice', role: 'user', status: 'normal' } as User;
const detail = { files: [{ filename: 'clap.wav', path: 'target/clap.wav', category: 'target', format: 'wav', size: 16 }] };
function finishMetadata(pending: ReturnType<typeof pendingFetch>) {
  pending.find('/api/libraries').resolve({ libraries: [] });
  pending.find('/api/recommendations').resolve({ recommendations: [] });
}

beforeEach(() => {
  resetApiSession();
  useStore.setState({ user: account, view: 'editor' });
  useStore.setState({ user: null, view: 'library' });
  useStore.setState({
    communityLibraries: [], communityLibrariesStatus: 'idle', communityLibrariesError: null,
    recommendations: [], recommendationsStatus: 'idle', recommendationsError: null,
    libraryScope: 'official', selectedCategory: null, search: '', communityFiles: {},
  });
  harness.cursor = 0; harness.values = []; harness.effects = []; harness.pending = [];
  harness.pageReady.mockReset();
});
afterEach(() => {
  harness.effects.forEach(effect => effect?.cleanup?.());
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('首页目录与推荐并行读取、首次整体展示', () => {
  it.each(['libraries-first', 'recommendations-first'])('%s：两请求同时发出，只结束一个不能展示半页', async order => {
    const pending = pendingFetch();
    expect(visible(render())).toBe(false);
    expect(pending.calls.map(call => call.url)).toEqual(['/api/libraries', '/api/recommendations']);
    expect(harness.pageReady).toHaveBeenLastCalledWith(false);
    if (order === 'libraries-first') pending.find('/api/libraries').resolve({ libraries: [] });
    else pending.find('/api/recommendations').resolve({ recommendations: [] });
    await settle();
    expect(visible(render())).toBe(false);
    expect(harness.pageReady).toHaveBeenLastCalledWith(false);
    if (order === 'libraries-first') pending.find('/api/recommendations').resolve({ recommendations: [] });
    else pending.find('/api/libraries').resolve({ libraries: [] });
    await settle();
    expect(visible(render())).toBe(true);
    expect(harness.pageReady).toHaveBeenLastCalledWith(true);
    expect(useStore.getState().selectedCategory).toBeNull();
    expect(pending.calls).toHaveLength(2);
  });

  it.each(['one-error', 'both-error'])('%s：失败也是终态，等待另一请求后展示现有重试，不无限遮罩', async kind => {
    const pending = pendingFetch(); render();
    pending.find('/api/libraries').reject(new Error('directory unavailable'));
    await settle(); expect(visible(render())).toBe(false);
    if (kind === 'both-error') pending.find('/api/recommendations').reject(new Error('recommendations unavailable'));
    else pending.find('/api/recommendations').resolve({ recommendations: [] });
    await settle(); const nodes = render();
    expect(visible(nodes)).toBe(true);
    expect(useStore.getState().communityLibrariesError).toBe('directory unavailable');
    if (kind === 'both-error') expect(nodes.some(node => node.type === 'button' && node.props.children === '重试推荐谱面')).toBe(true);
    expect(harness.pageReady).toHaveBeenLastCalledWith(true);
  });

  it('超过全局12秒兜底后本页仍隐藏内容，15秒请求终态后完整展示错误', async () => {
    vi.useFakeTimers(); const pending = pendingFetch(); render();
    await vi.advanceTimersByTimeAsync(12_001);
    expect(visible(render())).toBe(false);
    expect(harness.pageReady).toHaveBeenLastCalledWith(false);
    await vi.advanceTimersByTimeAsync(2_999); await settle();
    expect(visible(render())).toBe(true);
    expect(useStore.getState().communityLibrariesStatus).toBe('error');
    expect(useStore.getState().recommendationsStatus).toBe('error');
    expect(pending.fetcher).toHaveBeenCalledTimes(2);
  });

  it('显示后同身份后台刷新或失败不闪回整页加载', async () => {
    const pending = pendingFetch(); render(); finishMetadata(pending); await settle();
    expect(visible(render())).toBe(true);
    const libraries = useStore.getState().fetchLibraries('', { force: true });
    const recommendations = useStore.getState().fetchRecommendations();
    expect(visible(render())).toBe(true);
    pending.calls[2].reject(new Error('background directory error'));
    pending.calls[3].reject(new Error('background recommendation error'));
    await Promise.all([libraries, recommendations]);
    expect(visible(render())).toBe(true);
    expect(harness.pageReady).toHaveBeenLastCalledWith(true);
  });

  it('身份切出后尚未加载完又切回原身份，也必须重新等待，不能复用旧展示锁', async () => {
    const pending = pendingFetch(); render(); finishMetadata(pending); await settle();
    expect(visible(render())).toBe(true);
    useStore.setState({ user: account }); expect(visible(render())).toBe(false);
    useStore.setState({ user: null }); expect(visible(render())).toBe(false);
    expect(pending.calls).toHaveLength(6);
    pending.calls[4].resolve({ libraries: [] }); pending.calls[5].resolve({ recommendations: [] }); await settle();
    expect(visible(render())).toBe(true);
    pending.calls[2].resolve({ libraries: [{ id: 999 }] }); pending.calls[3].resolve({ recommendations: [{ id: 999 }] }); await settle();
    expect(visible(render())).toBe(true);
    expect(useStore.getState().communityLibraries).toEqual([]);
    expect(useStore.getState().recommendations).toEqual([]);
  });

  it.each(['account', 'role', 'status'])('%s变化重置展示gate，等待新身份的两请求', async change => {
    useStore.setState({ user: account });
    const pending = pendingFetch(); render(); finishMetadata(pending); await settle();
    expect(visible(render())).toBe(true);
    const next = change === 'account' ? { ...account, id: 8, osu_id: 108 }
      : change === 'role' ? { ...account, role: 'admin' as const } : { ...account, status: 'warning' as const };
    useStore.setState({ user: next });
    expect(visible(render())).toBe(false);
    expect(pending.calls).toHaveLength(4);
    pending.calls[2].resolve({ libraries: [] }); await settle();
    expect(visible(render())).toBe(false);
    pending.calls[3].resolve({ recommendations: [] }); await settle();
    expect(visible(render())).toBe(true);
  });
});

describe('所选社区目录也须就绪或明确报错', () => {
  it('元数据先到时继续等待指定文件清单，保留深链目录与范围', async () => {
    useStore.setState({ libraryScope: { kind: 'community', id: 42 }, selectedCategory: 'target' });
    const pending = pendingFetch(); render();
    expect(pending.calls.map(call => call.url)).toEqual(['/api/libraries/42', '/api/libraries', '/api/recommendations']);
    finishMetadata(pending); await settle();
    expect(visible(render())).toBe(false);
    pending.find('/api/libraries/42').resolve(detail); await settle();
    expect(visible(render())).toBe(true);
    expect(useStore.getState().selectedCategory).toBe('target');
    expect(useStore.getState().libraryScope).toEqual({ kind: 'community', id: 42 });
  });

  it('目录失败终结等待，原SoundList明确错误保持可见', async () => {
    useStore.setState({ libraryScope: { kind: 'community', id: 42 }, selectedCategory: 'target' });
    const pending = pendingFetch(); render(); finishMetadata(pending);
    pending.find('/api/libraries/42').reject(new Error('selected directory unavailable')); await settle();
    const nodes = render(); expect(visible(nodes)).toBe(true);
    expect(nodes.find(node => node.type === SoundList)?.props.error).toBe('selected directory unavailable');
  });

  it('所选目录挂起也在15秒给出现有错误分支，迟到成功可正常补齐', async () => {
    vi.useFakeTimers();
    useStore.setState({ libraryScope: { kind: 'community', id: 42 }, selectedCategory: 'target' });
    const pending = pendingFetch(); render(); finishMetadata(pending); await settle();
    await vi.advanceTimersByTimeAsync(12_001); expect(visible(render())).toBe(false);
    await vi.advanceTimersByTimeAsync(2_999);
    const nodes = render(); expect(visible(nodes)).toBe(true);
    expect(nodes.find(node => node.type === SoundList)?.props.error).toContain('音效加载超时');
    pending.find('/api/libraries/42').resolve(detail); await settle();
    const recovered = render(); expect(visible(recovered)).toBe(true);
    expect(recovered.find(node => node.type === SoundList)?.props.error).toBeNull();
  });

  it('换号后同一深链目录不能沿用旧身份的scope错误提前展示', async () => {
    useStore.setState({ libraryScope: { kind: 'community', id: 42 }, selectedCategory: 'target' });
    const pending = pendingFetch(); render(); finishMetadata(pending);
    pending.find('/api/libraries/42').reject(new Error('old account error')); await settle();
    expect(visible(render())).toBe(true);
    useStore.setState({ user: account, libraryScope: { kind: 'community', id: 42 }, selectedCategory: 'target' });
    useStore.setState({ libraryScope: { kind: 'community', id: 42 }, selectedCategory: 'target' });
    expect(visible(render())).toBe(false);
    pending.calls.findLast(call => call.url === '/api/libraries')!.resolve({ libraries: [] });
    pending.calls.findLast(call => call.url === '/api/recommendations')!.resolve({ recommendations: [] });
    await settle(); const waiting = render(); expect(visible(waiting)).toBe(false);
    expect(waiting.find(node => node.type === SoundList)?.props.error).toBeNull();
    pending.calls.findLast(call => call.url === '/api/libraries/42')!.resolve(detail); await settle();
    expect(visible(render())).toBe(true);
  });
});
