import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CategoryTree from '@/components/CategoryTree';
import { EMPTY_LIBRARY_FILTERS } from '@/lib/libraryUrl';

const h = vi.hoisted(() => ({
  cursor: 0, refCursor: 0, effectCursor: 0,
  values: [] as unknown[], refs: [] as { current: unknown }[],
  effects: [] as { deps?: readonly unknown[]; cleanup?: () => void }[], jobs: [] as (() => void)[],
  search: vi.fn(), active: vi.fn(), officialHook: vi.fn(), officialMore: vi.fn(),
  official: { beatmaps: [], nextCursor: null, loaded: false, loading: true, error: null } as { beatmaps: { beatmapset_id: number }[]; nextCursor: string | null; loaded: boolean; loading: boolean; error: string | null },
  user: null as { id: number } | null,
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
vi.mock('@/lib/api', async original => ({ ...await original<typeof import('@/lib/api')>(), searchApi: h.search }));
vi.mock('@/store', async original => {
  const actual = await original<typeof import('@/store')>();
  return { ...actual, useStore: Object.assign((selector: (state: unknown) => unknown) => selector({ ...actual.useStore.getState(), user: h.user }), actual.useStore) };
});
vi.mock('@/components/useOfficialBeatmapSearch', () => ({ useOfficialBeatmapSearch: (query: string, account: number | null) => { h.officialHook(query, account); return { ...h.official, loadMore: h.officialMore }; } }));
vi.mock('@/lib/audio/audition', () => ({ stopLibraryAudition: () => {}, auditionLibrarySound: () => {} }));

type Props = Parameters<typeof CategoryTree>[0];
type Element = ReactElement<Record<string, unknown>>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children as ReactNode)];
}
function render(props: Props = {}) {
  h.cursor = h.refCursor = h.effectCursor = 0;
  const node = CategoryTree({ loadLibraries: false, onSearchActiveChange: h.active, ...props });
  h.jobs.splice(0).forEach(job => job());
  return node;
}
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks();
  h.values = []; h.refs = []; h.effects = []; h.jobs = [];
  h.user = null;
  h.official = { beatmaps: [], nextCursor: null, loaded: false, loading: true, error: null };
  h.officialMore.mockReset();
  h.search.mockResolvedValue({ files: [], libraries: [], users: [] });
});
afterEach(() => { h.effects.forEach(effect => effect.cleanup?.()); vi.useRealTimers(); });

describe('地址搜索词与筛选同步恢复', () => {
  it('首页先挂载空值，再同一轮恢复关键词和筛选，只发出一次包含全部条件的搜索', async () => {
    render({ initialQuery: '', initialFilters: EMPTY_LIBRARY_FILTERS });
    const props = { initialQuery: 'audit', initialFilters: { ...EMPTY_LIBRARY_FILTERS, format: 'wav', tag: 'kick' } };
    render(props); render(props);
    await vi.advanceTimersByTimeAsync(250);
    expect(h.search).toHaveBeenCalledExactlyOnceWith('audit', { format: 'wav', tag: 'kick' }, { signal: expect.any(AbortSignal) });
    expect(h.active).toHaveBeenLastCalledWith(true);
  });

  it('首次就有关键词及筛选也发起一次搜索；本地输入的父层回写不重复搜索', async () => {
    const props = { initialQuery: 'audit', initialFilters: { ...EMPTY_LIBRARY_FILTERS, format: 'ogg' } };
    const node = render(props);
    await vi.advanceTimersByTimeAsync(250);
    expect(h.search).toHaveBeenCalledTimes(1);
    const input = elements(node).find(element => element.type === 'input' && element.props.value === 'audit')!;
    (input.props.onChange as (event: unknown) => void)({ target: { value: 'next' } });
    render({ ...props, initialQuery: 'next', initialFilters: { ...props.initialFilters } });
    await vi.advanceTimersByTimeAsync(250);
    expect(h.search).toHaveBeenCalledTimes(2);
    expect(h.search).toHaveBeenLastCalledWith('next', { format: 'ogg' }, { signal: expect.any(AbortSignal) });
  });

  it('前进后退同时换词与条件，立即作废旧请求，旧响应在防抖期间不能覆盖新状态', async () => {
    let finish!: (value: unknown) => void;
    h.search.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render({ initialQuery: 'old', initialFilters: { ...EMPTY_LIBRARY_FILTERS, format: 'wav' } });
    await vi.advanceTimersByTimeAsync(250);
    const signal = h.search.mock.calls[0][2].signal as AbortSignal;
    const props = { initialQuery: 'new', initialFilters: { ...EMPTY_LIBRARY_FILTERS, format: 'mp3' } };
    render(props); render(props);
    expect(signal.aborted).toBe(true);
    finish({ files: [{ path: 'stale.wav' }], libraries: [], users: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.values[1]).toBeNull();
    await vi.advanceTimersByTimeAsync(250);
    expect(h.search).toHaveBeenLastCalledWith('new', { format: 'mp3' }, { signal: expect.any(AbortSignal) });
    render({ initialQuery: '', initialFilters: EMPTY_LIBRARY_FILTERS });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.search).toHaveBeenCalledTimes(2);
    expect(h.values[1]).toBeNull();
    expect(h.active).toHaveBeenLastCalledWith(false);
  });

  it('音效和谱面翻页互不取消并分别合并，谱面按 set 去重且不覆盖其他结果', async () => {
    const props = { initialQuery: 'electronic' };
    h.search.mockResolvedValueOnce({ files: Array.from({ length: 50 }, (_, index) => ({ libraryId: 1, path: `${index}.wav` })),
      libraries: [{ id: 1 }], users: [], beatmaps: [{ beatmapset_id: 101 }], beatmapNextOffset: 20 });
    render(props);
    await vi.advanceTimersByTimeAsync(250);
    let finishMaps!: (result: unknown) => void, finishFiles!: (result: unknown) => void;
    h.search.mockImplementation((_query: string, _filters: unknown, options: { scope: string }) => new Promise(resolve => {
      if (options.scope === 'beatmaps') finishMaps = resolve;
      else finishFiles = resolve;
    }));
    const buttons = elements(render(props)).filter(element => element.type === 'button');
    const mapsButton = buttons.find(element => String(element.props.className).includes('beatmap-search-more'))!;
    const filesButton = buttons.find(element => String(element.props.children).includes('加载更多（已显示'))!;
    (mapsButton.props.onClick as () => void)();
    (filesButton.props.onClick as () => void)();
    expect(h.search).toHaveBeenCalledWith('electronic', { beatmapOffset: 20 }, { signal: expect.any(AbortSignal), scope: 'beatmaps' });
    const mapsSignal = h.search.mock.calls[1][2].signal as AbortSignal;
    expect(mapsSignal.aborted).toBe(false);
    finishFiles({ files: [{ libraryId: 1, path: '50.wav' }], libraries: [], users: [] });
    finishMaps({ files: [], libraries: [], users: [], beatmaps: [{ beatmapset_id: 101 }, { beatmapset_id: 102 }], beatmapNextOffset: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.values[1]).toMatchObject({ libraries: [{ id: 1 }], beatmaps: [{ beatmapset_id: 101 }, { beatmapset_id: 102 }], beatmapNextOffset: null });
    expect((h.values[1] as { files: unknown[] }).files).toHaveLength(51);
  });

  it('清空搜索会中止谱面翻页，晚响应不能恢复旧结果', async () => {
    const props = { initialQuery: '电子' };
    h.search.mockResolvedValueOnce({ files: [], libraries: [], users: [], beatmaps: [{ beatmapset_id: 101 }], beatmapNextOffset: 20 });
    render(props); await vi.advanceTimersByTimeAsync(250);
    let finish!: (result: unknown) => void;
    h.search.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const button = elements(render(props)).find(element => element.type === 'button' && String(element.props.className).includes('beatmap-search-more'))!;
    (button.props.onClick as () => void)();
    const signal = h.search.mock.calls[1][2].signal as AbortSignal;
    render({ initialQuery: '' });
    expect(signal.aborted).toBe(true);
    finish({ files: [], libraries: [], users: [], beatmaps: [{ beatmapset_id: 102 }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.values[1]).toBeNull();
  });

  it('退出账号立即清除自己的收藏搜索结果并以匿名身份重新查询', async () => {
    h.user = { id: 1 };
    const props = { initialQuery: '电子' };
    h.search.mockResolvedValueOnce({ files: [], libraries: [], users: [], beatmaps: [{ beatmapset_id: 101, search_source: 'favorite' }] });
    render(props); await vi.advanceTimersByTimeAsync(250);
    expect(h.values[1]).toMatchObject({ beatmaps: [{ beatmapset_id: 101 }] });
    h.user = null;
    render(props);
    expect(h.values[1]).toBeNull();
    await vi.advanceTimersByTimeAsync(250);
    expect(h.search).toHaveBeenCalledTimes(2);
    expect(h.values[1]).toEqual({ files: [], libraries: [], users: [] });
  });

  it('谱面故障显示独立重试，失败和恢复都保留其他分组', async () => {
    const props = { initialQuery: '电子' };
    const oldGroups = { files: [{ libraryId: 1, path: 'keep.wav' }], libraries: [{ id: 1 }], users: [{ osu_id: 1001 }] };
    h.search.mockResolvedValueOnce({ ...oldGroups, beatmaps: [], beatmapNextOffset: null, beatmapsError: '谱面搜索暂时不可用，请稍后重试' });
    render(props); await vi.advanceTimersByTimeAsync(250);
    const retry = () => {
      const section = elements(render(props)).find(element => element.props.title === '谱面')!;
      const notice = section.props.emptyText as ReactNode;
      expect(elements(notice).some(element => element.props.role === 'status')).toBe(true);
      const button = elements(notice).find(element => element.type === 'button')!;
      (button.props.onClick as () => void)();
    };
    h.search.mockRejectedValueOnce(new Error('internal failure'));
    retry(); await vi.advanceTimersByTimeAsync(0);
    expect(h.values[1]).toMatchObject({ ...oldGroups, beatmapsError: '谱面搜索暂时不可用，请稍后重试' });
    h.search.mockResolvedValueOnce({ files: [], libraries: [], users: [], beatmaps: [{ beatmapset_id: 101 }], beatmapNextOffset: null });
    retry(); await vi.advanceTimersByTimeAsync(0);
    expect(h.search).toHaveBeenLastCalledWith('电子', { beatmapOffset: 0 }, { signal: expect.any(AbortSignal), scope: 'beatmaps' });
    expect(h.values[1]).toMatchObject({ ...oldGroups, beatmaps: [{ beatmapset_id: 101 }] });
    expect((h.values[1] as { beatmapsError?: string }).beatmapsError).toBeUndefined();
  });
});


describe('官网搜索与站内结果独立显示', () => {
  it('站内仍在请求或失败时，官网结果和独立下一页入口仍可操作', async () => {
    let fail!: (error: Error) => void;
    h.search.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    h.official = { beatmaps: [{ beatmapset_id: 101 }], nextCursor: 'official-next', loaded: true, loading: false, error: null };
    const props = { initialQuery: 'electronic' };
    render(props); await vi.advanceTimersByTimeAsync(250);
    const officialSection = (node: ReactNode) => elements(node).find(element => element.props['aria-label'] === 'osu! 官网谱面')!;
    let section = officialSection(render(props));
    expect(section).toBeDefined();
    const more = elements(section).find(element => String(element.props.className).includes('official-beatmap-search-more'))!;
    (more.props.onClick as () => void)();
    expect(h.officialMore).toHaveBeenCalledTimes(1);
    expect(h.search).toHaveBeenCalledTimes(1);
    fail(new Error('站内暂不可用')); await vi.advanceTimersByTimeAsync(0);
    section = officialSection(render(props));
    expect(section).toBeDefined();
    expect(elements(section).some(element => element.props.hit !== undefined)).toBe(true);
  });

  it('官网失败不影响站内四个分组，官网重试不重发站内查询', async () => {
    const props = { initialQuery: 'electronic' };
    h.official = { beatmaps: [], nextCursor: 'retry-cursor', loaded: true, loading: false, error: '官网繁忙' };
    h.search.mockResolvedValueOnce({ files: [{ libraryId: 1, path: 'keep.wav' }], libraries: [{ id: 1 }], users: [{ osu_id: 10 }], beatmaps: [{ beatmapset_id: 101 }], beatmapNextOffset: null });
    render(props); await vi.advanceTimersByTimeAsync(250);
    const node = render(props);
    expect(elements(node).filter(element => ['谱面', '音效', '音效库', '用户'].includes(String(element.props.title)))).toHaveLength(4);
    const retry = elements(node).find(element => String(element.props.className).includes('official-beatmap-search-retry'))!;
    (retry.props.onClick as () => void)();
    expect(h.officialMore).toHaveBeenCalledTimes(1);
    expect(h.search).toHaveBeenCalledTimes(1);
    expect(h.officialHook).toHaveBeenLastCalledWith('electronic', null);
  });

  it('同一谱面可分别出现在站内和官网分组，音效筛选不会传给官网hook', async () => {
    h.official = { beatmaps: [{ beatmapset_id: 101 }], nextCursor: null, loaded: true, loading: false, error: null };
    const props = { initialQuery: 'electronic', initialFilters: { ...EMPTY_LIBRARY_FILTERS, format: 'wav' } };
    h.search.mockResolvedValue({ files: [], libraries: [], users: [], beatmaps: [{ beatmapset_id: 101 }], beatmapNextOffset: null });
    render(props); await vi.advanceTimersByTimeAsync(250);
    const hits = elements(render(props)).filter(element => (element.props.hit as { beatmapset_id?: number } | undefined)?.beatmapset_id === 101);
    expect(hits).toHaveLength(2);
    render({ ...props, initialFilters: { ...props.initialFilters, format: 'mp3' } }); render({ ...props, initialFilters: { ...props.initialFilters, format: 'mp3' } });
    await vi.advanceTimersByTimeAsync(250);
    expect(h.officialHook.mock.calls.every(call => call.length === 2 && call[0] === 'electronic' && call[1] === null)).toBe(true);
    expect(h.search).toHaveBeenLastCalledWith('electronic', { format: 'mp3' }, { signal: expect.any(AbortSignal) });
  });
});


describe('搜索分组定位', () => {
  it('站内结果保留在官网组前，两个按钮定位各自锚点而不重查或改地址', () => {
    const node = render({ initialQuery: 'electronic' });
    const all = elements(node);
    const local = all.find(element => element.props['aria-label'] === '站内搜索结果')!;
    const official = all.find(element => element.props['aria-label'] === 'osu! 官网谱面')!;
    expect(all.indexOf(local)).toBeLessThan(all.indexOf(official));
    const localScroll = vi.fn(), officialScroll = vi.fn(), panelScroll = vi.fn();
    const viewport = { scrollTop: 20, getBoundingClientRect: () => ({ top: 100 }),
      querySelector: () => ({ offsetHeight: 48 }), scrollTo: panelScroll };
    (local.props.ref as { current: unknown }).current = { closest: () => viewport,
      getBoundingClientRect: () => ({ top: 160 }), scrollIntoView: localScroll };
    (official.props.ref as { current: unknown }).current = { closest: () => viewport,
      getBoundingClientRect: () => ({ top: 360 }), scrollIntoView: officialScroll };
    const nav = all.find(element => element.props['aria-label'] === '搜索结果分组')!;
    const buttons = elements(nav).filter(element => element.type === 'button');
    (buttons[0].props.onClick as () => void)(); (buttons[1].props.onClick as () => void)();
    expect(panelScroll).toHaveBeenCalledTimes(2);
    expect(panelScroll.mock.calls.every(call => call[0].behavior === 'smooth' && call[0].top >= 0)).toBe(true);
    expect(panelScroll.mock.calls[0][0].top).toBeLessThan(panelScroll.mock.calls[1][0].top);
    expect(localScroll).not.toHaveBeenCalled(); expect(officialScroll).not.toHaveBeenCalled();
    expect(h.search).not.toHaveBeenCalled(); expect(h.officialMore).not.toHaveBeenCalled();
  });
});
