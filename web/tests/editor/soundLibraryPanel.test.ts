// 用户直接挂分类：官方始终最先，同用户多库合并目录但保留条目身份。
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommunityLibrary, FavoriteGroups, SoundEntry, User } from '@/types';
import { OFFICIAL_STABLE_TREE } from '@/lib/officialStable';
import { SoundLibraryPanel, type SoundLibraryPanelProps } from '@/editor/SoundLibraryPanel';
import { decodeSoundEntryDrag, SOUND_ENTRY_DRAG_TYPE } from '@/editor/hitsound/addSample';
import { UserHoverCard } from '@/components/CategoryTree';
import { AvatarFallback, AvatarImage } from '@/components/ui/avatar';

const harness = vi.hoisted(() => ({
  cursor: 0,
  values: [] as unknown[],
  refCursor: 0,
  refs: [] as { current: unknown }[],
  effectCursor: 0,
  effects: [] as { deps?: readonly unknown[]; cleanup?: () => void }[],
  pendingEffects: [] as (() => void)[],
  libraries: [] as CommunityLibrary[],
  myLibraries: [] as CommunityLibrary[],
  favorites: null as FavoriteGroups | null,
  favoriteKeys: new Set<string>() as Set<string> | null,
  user: null as User | null,
  files: {} as Record<number, SoundEntry[]>,
  builtinDrumsSounds: [] as SoundEntry[],
  builtinDrumsLoaded: false,
  listLibraries: vi.fn(async () => [] as CommunityLibrary[]),
  fetchMine: vi.fn(async () => {}),
  fetchLibraries: vi.fn(async () => {}),
  silentRefreshCommunityFiles: vi.fn(async () => {}),
  refreshFavorites: vi.fn(async () => {}),
  fetchMyFavoriteKeys: vi.fn(async () => {}),
  applyFavoriteToggle: vi.fn(),
  search: vi.fn(async () => [] as Array<{ entryKey: string; name: string; path: string; category: string; format: string; duration: number | null; libraryName: string; official: boolean; entry: SoundEntry }>),
  cancelSearch: vi.fn(),
  getLibraryFiles: vi.fn<(id: number) => Promise<SoundEntry[]>>(),
  refreshLibraryFiles: vi.fn(async () => [] as SoundEntry[]),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const index = harness.cursor++;
      if (!(index in harness.values)) {
        harness.values[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      }
      return [harness.values[index], (next: unknown) => {
        harness.values[index] = typeof next === 'function'
          ? (next as (prev: unknown) => unknown)(harness.values[index]) : next;
      }];
    },
    useMemo: (factory: () => unknown) => factory(),
    useCallback: (callback: unknown) => callback,
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      const index = harness.effectCursor++;
      const previous = harness.effects[index];
      if (previous && deps && previous.deps && deps.length === previous.deps.length
        && deps.every((dep, i) => Object.is(dep, previous.deps![i]))) return;
      harness.pendingEffects.push(() => {
        previous?.cleanup?.();
        const cleanup = effect();
        harness.effects[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
      });
    },
    useRef: (initial: unknown) => {
      const index = harness.refCursor++;
      return harness.refs[index] ??= { current: initial };
    },
  };
});
vi.mock('@/editor/VirtualList', () => ({
  VirtualList: (p: { items: unknown[]; getKey: (item: unknown) => string; renderRow: (item: unknown) => ReactNode; testId?: string; className?: string }) =>
    createElement('div', { className: p.className, 'data-testid': p.testId },
      p.items.map((item) => createElement('div', { key: p.getKey(item) }, p.renderRow(item)))),
}));

vi.mock('@/store', () => {
  const getState = () => ({
    communityLibraries: harness.libraries,
    communityFiles: harness.files,
    myLibraries: harness.myLibraries,
    fetchMine: harness.fetchMine,
    fetchLibraries: harness.fetchLibraries,
    silentRefreshCommunityFiles: harness.silentRefreshCommunityFiles,
    user: harness.user,
    myFavoriteKeys: harness.favoriteKeys,
    fetchMyFavoriteKeys: harness.fetchMyFavoriteKeys,
    applyFavoriteToggle: harness.applyFavoriteToggle,
  });
  return {
    useStore: Object.assign(
      (selector: (state: unknown) => unknown) => selector(getState()),
      { getState },
    ),
  };
});
vi.mock('@/lib/builtinDrums', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/builtinDrums')>();
  return {
    ...actual,
    useBuiltinDrums: () => ({
      tree: { name: actual.SITE_LIBRARY_NAME, path: actual.DRUM_LIBRARY_ROOT, count: harness.builtinDrumsSounds.length, files: 0, children: [] },
      sounds: harness.builtinDrumsSounds,
      loaded: harness.builtinDrumsLoaded,
      loading: false,
      error: null,
      reload: vi.fn(),
    }),
  };
});
vi.mock('@/lib/useMyFavorites', () => ({
  useMyFavorites: () => ({
    groups: harness.favorites,
    error: null,
    loading: false,
    refresh: harness.refreshFavorites,
    changed: vi.fn(),
  }),
}));
vi.mock('@/lib/sounds/soundLibraryService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/sounds/soundLibraryService')>();
  return {
    ...actual,
    soundLibraryService: {
      listLibraries: harness.listLibraries,
      getLibraryFiles: harness.getLibraryFiles,
      refreshLibraryFiles: harness.refreshLibraryFiles,
      search: harness.search,
      cancelSearch: harness.cancelSearch,
    },
  };
});

function library(id: number, ownerId: number, username: string, count = 1): CommunityLibrary {
  return {
    id, owner_id: ownerId, library_name: `用户库 ${id}`, owner_username: username,
    cover_image: '', visibility: 'public', tags: '', created_at: '', file_count: count, is_system: 0,
  };
}

function file(category: string, name = 'clap.wav'): SoundEntry {
  return { name, path: category ? `${category}/${name}` : name, category, format: 'wav', size: 1, duration: null };
}

const props: SoundLibraryPanelProps = {
  selectionCount: 0, boundCounts: new Map(), rebindTarget: null, onCancelRebind: () => {},
  focusRequest: null, onAudition: () => {}, onBind: () => {},
};

function panel(overrides: Partial<SoundLibraryPanelProps> = {}): ReactElement {
  harness.cursor = 0;
  harness.refCursor = 0;
  harness.effectCursor = 0;
  const element = SoundLibraryPanel({ ...props, ...overrides });
  harness.pendingEffects.splice(0).forEach((effect) => effect());
  return element;
}

function flatten(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(flatten);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  if (typeof element.type === 'function' && typeof element.props.renderRow === 'function') {
    return [element, ...flatten((element.type as (p: unknown) => ReactNode)(element.props))];
  }
  return [element, ...flatten(element.props.children as ReactNode)];
}

function byId(root: ReactElement, id: string): ReactElement<Record<string, unknown>> {
  const element = flatten(root).find((e) => (e.props.testid ?? e.props['data-testid'] ?? e.props.testId) === id);
  expect(element, id).toBeDefined();
  return element!;
}

function click(root: ReactElement, id: string): void {
  (byId(root, id).props.onClick as () => void)();
  panel();
}

type Element = ReactElement<Record<string, unknown>>;

/** TreeRow / EntryRow 无 hooks；执行这一层检查实际 DOM 的语义和事件，而不是只检查传入 props。 */
function renderRow(element: Element): Element {
  if (typeof element.type === 'function') {
    return (element.type as (props: Record<string, unknown>) => Element)(element.props);
  }
  return element;
}

function keyEvent(key: string, fromChild = false, shiftKey = false) {
  const currentTarget = {};
  return {
    key, shiftKey, currentTarget, target: fromChild ? {} : currentTarget,
    preventDefault: vi.fn(), stopPropagation: vi.fn(),
  };
}

function press(element: Element, key: string, fromChild = false, shiftKey = false) {
  const event = keyEvent(key, fromChild, shiftKey);
  expect(element.props.onKeyDown).toBeTypeOf('function');
  (element.props.onKeyDown as (event: ReturnType<typeof keyEvent>) => void)(event);
  return event;
}

function treeItems(root: ReactElement) {
  return byId(root, 'sls-tree').props.items as Array<{
    key: string; kind: string; testid?: string; depth: number; label?: string; entry?: SoundEntry;
  }>;
}

function visibleEntries(root: ReactElement, category: string) {
  return treeItems(root).filter(item => item.kind === 'entry' && item.entry?.category === category);
}

function selectedEntry(root: ReactElement): { entry: SoundEntry; row: Element } {
  const list = byId(root, 'sls-tree');
  const items = list.props.items as { kind: string; entry?: SoundEntry }[];
  const entryItem = items.find((i) => i.kind === 'entry');
  expect(entryItem?.entry).toBeDefined();
  const element = (list.props.renderRow as (item: unknown) => Element)(entryItem);
  return { entry: entryItem!.entry!, row: renderRow(element) };
}

const settleRequests = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  harness.values = [];
  harness.cursor = 0;
  harness.refs = [];
  harness.refCursor = 0;
  harness.effects = [];
  harness.effectCursor = 0;
  harness.pendingEffects = [];
  harness.libraries = [library(1, 2, 'Lasse', 1), library(3, 2, 'Lasse', 2), library(4, 1, 'Alice'), {
    ...library(9, 9, 'osu!', 45), is_system: 1,
  }];
  harness.user = null;
  harness.myLibraries = [];
  harness.favorites = null;
  harness.favoriteKeys = new Set<string>();
  harness.builtinDrumsSounds = [];
  harness.builtinDrumsLoaded = false;
  harness.files = { 1: [file('hits/clap')], 3: [file('hits/clap'), file('', 'root.wav')], 4: [file('fx')] };
  harness.listLibraries.mockReset().mockResolvedValue(harness.libraries);
  harness.fetchMine.mockReset().mockResolvedValue(undefined);
  harness.fetchLibraries.mockReset().mockResolvedValue(undefined);
  harness.silentRefreshCommunityFiles.mockReset().mockResolvedValue(undefined);
  harness.refreshFavorites.mockReset().mockResolvedValue(undefined);
  harness.fetchMyFavoriteKeys.mockReset().mockResolvedValue(undefined);
  harness.applyFavoriteToggle.mockReset();
  harness.search.mockReset().mockResolvedValue([]);
  harness.cancelSearch.mockReset();
  harness.getLibraryFiles.mockReset().mockResolvedValue([]);
  harness.refreshLibraryFiles.mockReset().mockResolvedValue([]);
});

describe('SoundLibraryPanel 用户直接挂分类', () => {
  it('首次打开官方分类可见，用户目录默认收起，无用户文件请求', () => {
    const root = panel();
    expect(renderRow(byId(root, 'sls-cat-stable')).props['aria-expanded']).toBe(true);
    expect(treeItems(root).some(item => item.depth === 1 && item.key.startsWith('stable:'))).toBe(true);
    for (const id of ['sls-user-1', 'sls-user-2']) {
      expect(renderRow(byId(root, id)).props['aria-expanded']).toBe(false);
    }
    expect(treeItems(root).some(item => item.key.startsWith('user2:') || item.kind === 'entry')).toBe(false);
    expect(harness.getLibraryFiles).not.toHaveBeenCalled();
  });

  it('登录或权限改变后重新预热列表，昵称或头像改变不重拉', () => {
    panel();
    harness.user = { id: 7, role: 'user', status: 'normal', username: 'Alice' } as User;
    panel();
    expect(harness.listLibraries).toHaveBeenCalledTimes(2);
    harness.user = { ...harness.user, username: 'New name', avatar_url: 'new.png' };
    panel();
    expect(harness.listLibraries).toHaveBeenCalledTimes(2);
    harness.user = { ...harness.user, role: 'admin' };
    panel();
    expect(harness.listLibraries).toHaveBeenCalledTimes(3);
    harness.user = { ...harness.user, status: 'banned' };
    panel();
    expect(harness.listLibraries).toHaveBeenCalledTimes(4);
  });
  it('官方永远最先，其他顶层为用户；不出现社区库总层或用户库名层', () => {
    const html = renderToStaticMarkup(panel());
    expect(html).toContain(OFFICIAL_STABLE_TREE.name);
    expect(html).toContain('data-testid="sls-cat-stable"');
    expect(html).toContain('data-testid="sls-cat-drums"');
    expect(html).toContain('data-testid="sls-user-1"');
    expect(html).toContain('data-testid="sls-user-2"');
    expect(html.indexOf('sls-cat-stable')).toBeLessThan(html.indexOf('sls-cat-drums'));
    expect(html.indexOf('sls-cat-drums')).toBeLessThan(html.indexOf('sls-user-1'));
    expect(html.indexOf('sls-user-1')).toBeLessThan(html.indexOf('sls-user-2'));
    expect(html).not.toContain('sls-cat-community');
    expect(html).not.toContain('sls-lib-');
    expect(html).not.toContain('用户库 ');
    expect(html).not.toContain('sls-user-9');
    expect(html).not.toContain('sls-tree-count');
  });

  it('侧边栏根库行与展开子目录行均不显示音效文件统计', () => {
    click(panel(), 'sls-user-2');
    click(panel(), 'sls-cat-user2:hits');
    const html = renderToStaticMarkup(panel());
    expect(html).toContain('data-testid="sls-cat-user2:hits/clap"');
    expect(html).not.toContain('sls-tree-count');
  });

  it('官方头像不冒充用户；真实用户头像和 hover 身份对应，缺资料时保留首字回退', () => {
    harness.libraries = [
      { ...library(1, 2, 'Lasse'), owner_osu_id: 896613, owner_avatar: 'https://a.ppy.sh/896613' },
      library(4, 1, 'Alice'),
    ];
    const root = panel();
    const official = flatten(renderRow(byId(root, 'sls-cat-stable')));
    expect(official.find((element) => element.type === AvatarImage)?.props).toMatchObject({ src: '/official-library-badge.svg', alt: 'osu!音效库' });
    expect(official.some((element) => element.type === UserHoverCard)).toBe(false);

    const siteLibRow = byId(root, 'sls-cat-drums');
    const siteLib = flatten(renderRow(siteLibRow));
    expect(siteLibRow.props['data-row-kind'] ?? renderToStaticMarkup(renderRow(siteLibRow))).toContain('站内音效库');
    expect(siteLib.find((element) => element.type === AvatarImage)?.props).toMatchObject({ src: '/site-library-badge.svg', alt: '站内音效库' });
    expect(treeItems(root).find((item) => item.testid === 'sls-cat-drums')?.isOfficial).toBe(true);

    const user = flatten(renderRow(byId(root, 'sls-user-2')));
    expect(user.find((element) => element.type === UserHoverCard)?.props).toMatchObject({
      username: 'Lasse', osuId: 896613, avatar: 'https://a.ppy.sh/896613',
    });
    expect(user.find((element) => element.type === AvatarImage)?.props).toMatchObject({ src: 'https://a.ppy.sh/896613', alt: 'Lasse' });
    const unknown = flatten(renderRow(byId(root, 'sls-user-1')));
    expect(unknown.some((element) => element.type === UserHoverCard)).toBe(false);
    expect(unknown.find((element) => element.type === AvatarImage)?.props.src).toBeUndefined();
    expect(unknown.find((element) => element.type === AvatarFallback)?.props.children).toBe('A');
  });

  it('展开用户一次加载其全部库，分类直接位于用户下方', () => {
    const loadedFiles = harness.files;
    harness.files = { 4: loadedFiles[4] };
    click(panel(), 'sls-user-2');
    expect(harness.getLibraryFiles.mock.calls).toEqual([[1], [3]]);
    harness.files = loadedFiles;
    const tree = panel();
    expect(treeItems(tree).find(item => item.testid === 'sls-cat-user2:hits')).toMatchObject({ depth: 1, label: 'hits' });
    expect(byId(tree, 'sls-user-2').props.title).toBe('Lasse');
  });

  it('同用户多库的同名分类合并，选择后两个同路径文件仍有不同库身份', () => {
    click(panel(), 'sls-user-2');
    click(panel(), 'sls-cat-user2:hits');
    click(panel(), 'sls-cat-user2:hits/clap');
    const root = panel();
    const rows = visibleEntries(root, 'hits/clap');
    expect(rows.map(r => r.entry?.baseUrl)).toEqual(['/community/1', '/community/3']);
    const getKey = byId(root, 'sls-tree').props.getKey as (row: typeof rows[number]) => string;
    expect(rows.map(getKey)).toEqual(['user2:hits/clap|/community/1|hits/clap/clap.wav', 'user2:hits/clap|/community/3|hits/clap/clap.wav']);
  });

  it('根目录音效直接显示在用户下，收起用户后隐藏', () => {
    click(panel(), 'sls-user-2');
    expect(visibleEntries(panel(), '')).toMatchObject([{ depth: 1, entry: { name: 'root.wav', category: '', baseUrl: '/community/3' } }]);
    expect(renderToStaticMarkup(panel())).toContain('root');
    click(panel(), 'sls-user-2');
    expect(visibleEntries(panel(), '')).toEqual([]);
  });

  it('刷新当前用户时重拉其全部库文件', () => {
    click(panel(), 'sls-user-2');
    click(panel(), 'sls-cat-user2:hits');
    click(panel(), 'sls-cat-user2:hits/clap');
    click(panel(), 'sls-refresh');
    expect(harness.refreshLibraryFiles.mock.calls).toEqual([[1], [3]]);
  });

  it('已展开用户的库列表新增上传库后自动加载，不需收起再展开', () => {
    harness.libraries = [library(1, 2, 'Lasse')];
    harness.files = { 1: [file('hits/clap')] };
    click(panel(), 'sls-user-2');

    harness.libraries = [...harness.libraries, library(3, 2, 'Lasse')];
    panel();
    expect(harness.getLibraryFiles.mock.calls).toContainEqual([3]);

    harness.files = { ...harness.files, 3: [file('fx')] };
    const tree = panel();
    expect(treeItems(tree).find(item => item.testid === 'sls-cat-user2:fx')?.depth).toBe(1);
    expect(byId(tree, 'sls-user-2').props['aria-expanded']).toBe(true);
  });

  it('同一用户多库并行加载时，部分缓存到达不会重复请求在途文件', () => {
    harness.libraries = [library(1, 2, 'Lasse'), library(3, 2, 'Lasse')];
    harness.files = {};
    click(panel(), 'sls-user-2');
    expect(harness.getLibraryFiles.mock.calls).toEqual([[1], [3]]);

    harness.files = { 1: [file('hits/clap')] };
    panel();
    expect(harness.getLibraryFiles.mock.calls).toEqual([[1], [3]]);
  });

  it('多个库合并使原叶子成为父目录后，直接文件可从本目录选择', () => {
    harness.libraries = [library(1, 2, 'Lasse'), library(3, 2, 'Lasse')];
    harness.files = { 1: [file('fx', 'direct.wav')], 3: [file('fx/drum', 'nested.wav')] };
    click(panel(), 'sls-user-2');
    click(panel(), 'sls-cat-user2:fx');

    expect(visibleEntries(panel(), 'fx')).toMatchObject([{ depth: 2, entry: { name: 'direct.wav', baseUrl: '/community/1' } }]);
    expect(visibleEntries(panel(), 'fx/drum')).toEqual([]);
    click(panel(), 'sls-cat-user2:fx/drum');
    expect(visibleEntries(panel(), 'fx/drum')).toMatchObject([{ depth: 3, entry: { name: 'nested.wav', baseUrl: '/community/3' } }]);
    expect(visibleEntries(panel(), 'fx')).toHaveLength(1);
  });

  it('收起父级或用户后清空后代展开态并隐藏条目，再展开可找回文件', () => {
    harness.libraries = [library(1, 2, 'Lasse')];
    harness.files = { 1: [file('hits/drums/clap')] };
    click(panel(), 'sls-user-2');
    click(panel(), 'sls-cat-user2:hits');
    click(panel(), 'sls-cat-user2:hits/drums');
    click(panel(), 'sls-cat-user2:hits/drums/clap');
    expect(visibleEntries(panel(), 'hits/drums/clap')).toHaveLength(1);

    click(panel(), 'sls-cat-user2:hits');
    click(panel(), 'sls-cat-user2:hits');
    expect(byId(panel(), 'sls-cat-user2:hits/drums').props['aria-expanded']).toBe(false);
    expect(visibleEntries(panel(), 'hits/drums/clap')).toEqual([]);

    click(panel(), 'sls-user-2');
    click(panel(), 'sls-user-2');
    expect(byId(panel(), 'sls-cat-user2:hits').props['aria-expanded']).toBe(false);
    expect(visibleEntries(panel(), 'hits/drums/clap')).toEqual([]);
    for (const id of ['hits', 'hits/drums', 'hits/drums/clap']) click(panel(), 'sls-cat-user2:' + id);
    expect(visibleEntries(panel(), 'hits/drums/clap')).toMatchObject([{ entry: { name: 'clap.wav', baseUrl: '/community/1' } }]);
  });

  it('多库部分失败后显示重试，普通重渲染不重复请求，重试只拉缺失库', async () => {
    harness.libraries = [library(1, 2, 'Lasse'), library(3, 2, 'Lasse')];
    harness.files = {};
    harness.getLibraryFiles.mockImplementation(async (id) => {
      if (id === 3) throw new Error('文件读取暂时失败');
      const files = [file('hits/clap')];
      harness.files = { ...harness.files, [id]: files };
      return files;
    });
    click(panel(), 'sls-user-2');
    await settleRequests();
    expect(byId(panel(), 'sls-retry-2')).toBeDefined();
    panel();
    await settleRequests();
    panel();
    expect(harness.getLibraryFiles.mock.calls).toEqual([[1], [3]]);

    harness.getLibraryFiles.mockImplementation(async (id) => {
      const files = [file('fx')];
      harness.files = { ...harness.files, [id]: files };
      return files;
    });
    click(panel(), 'sls-retry-2');
    await settleRequests();
    const root = panel();
    expect(harness.getLibraryFiles.mock.calls).toEqual([[1], [3], [3]]);
    expect(byId(root, 'sls-cat-user2:fx')).toBeDefined();
    expect(flatten(root).some((element) => element.props['data-testid'] === 'sls-retry-2')).toBe(false);
  });

  it('切换账号后迟到的旧加载失败不能覆盖新会话错误与重试入口', async () => {
    harness.libraries = [library(1, 2, 'Lasse')];
    harness.files = {};
    harness.user = { id: 7, role: 'user', status: 'normal' } as User;
    let rejectOld!: (error: Error) => void;
    let rejectNew!: (error: Error) => void;
    harness.getLibraryFiles
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject; }))
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectNew = reject; }));
    click(panel(), 'sls-user-2');
    harness.user = { id: 8, role: 'user', status: 'normal' } as User;
    panel();
    expect(harness.getLibraryFiles.mock.calls).toEqual([[1], [1]]);

    rejectNew(new Error('新会话失败，可重试'));
    await settleRequests();
    expect(byId(panel(), 'sls-retry-2').props.title).toBe('新会话失败，可重试');
    rejectOld(new Error('旧账号请求迟到'));
    await settleRequests();
    expect(byId(panel(), 'sls-retry-2').props.title).toBe('新会话失败，可重试');
    expect(harness.getLibraryFiles).toHaveBeenCalledTimes(2);
  });
});

describe('SoundLibraryPanel 目录键盘操作', () => {
  it.each([
    ['sls-cat-stable', 'Enter'], ['sls-cat-stable', ' '],
    ['sls-user-2', 'Enter'], ['sls-user-2', ' '],
  ])('%s 使用 %s 展开收起，事件不传给编辑器播放', (id, key) => {
    const row = renderRow(byId(panel(), id));
    expect(row.props.role).toBe('button');
    expect(row.props.tabIndex).toBe(0);
    const initiallyOpen = id === 'sls-cat-stable';
    expect(row.props['aria-expanded']).toBe(initiallyOpen);
    const event = press(row, key);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(renderRow(byId(panel(), id)).props['aria-expanded']).toBe(!initiallyOpen);
    const keyPrefix = initiallyOpen ? 'stable:' : 'user2:';
    expect(treeItems(panel()).some(item => item.key.startsWith(keyPrefix))).toBe(!initiallyOpen);
    press(renderRow(byId(panel(), id)), key);
    expect(renderRow(byId(panel(), id)).props['aria-expanded']).toBe(initiallyOpen);
  });

  it.each(['Enter', ' '])('叶目录按 %s 展开和收起直属音效，父目录保持展开', (key) => {
    click(panel(), 'sls-user-2');
    press(renderRow(byId(panel(), 'sls-cat-user2:hits')), key);
    expect(visibleEntries(panel(), 'hits/clap')).toEqual([]);
    let row = renderRow(byId(panel(), 'sls-cat-user2:hits/clap'));
    expect(row.props['aria-expanded']).toBe(false);
    const event = press(row, key);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(visibleEntries(panel(), 'hits/clap').map(r => r.entry?.baseUrl)).toEqual(['/community/1', '/community/3']);
    row = renderRow(byId(panel(), 'sls-cat-user2:hits/clap'));
    expect(row.props['aria-expanded']).toBe(true);
    press(row, key);
    expect(visibleEntries(panel(), 'hits/clap')).toEqual([]);
    expect(byId(panel(), 'sls-cat-user2:hits').props['aria-expanded']).toBe(true);
  });

  it('树行忽略子控件冒泡和无关按键，不重复激活或吞方向键', () => {
    const row = renderRow(byId(panel(), 'sls-user-2'));
    for (const event of [press(row, ' ', true), press(row, 'Enter', true), press(row, 'ArrowDown')]) {
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(event.stopPropagation).not.toHaveBeenCalled();
    }
    expect(renderRow(byId(panel(), 'sls-user-2')).props['aria-expanded']).toBe(false);
  });

  it('按住 Space 不反复开合，但仍阻止播放事件冒泡', () => {
    const row = renderRow(byId(panel(), 'sls-user-2'));
    press(row, ' ');
    const event = { ...keyEvent(' '), repeat: true };
    const openRow = renderRow(byId(panel(), 'sls-user-2'));
    (openRow.props.onKeyDown as (input: typeof event) => void)(event);
    expect(renderRow(byId(panel(), 'sls-user-2')).props['aria-expanded']).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
  });

  it.each([false, true])('面板内 Tab（Shift=%s）保留浏览器焦点移动，不触发滑条节点快捷键', (shift) => {
    const root = byId(panel(), 'sound-library-panel');
    const event = press(root, 'Tab', true, shift);
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(press(root, 'w', true).stopPropagation).not.toHaveBeenCalled();
  });
});

describe('SoundLibraryPanel 保留编辑器条目动作', () => {
  it('编辑器条目提供加入音效组按钮，工坊不显示该按钮', () => {
    click(panel(), 'sls-user-2');
    click(panel(), 'sls-cat-user2:hits');
    click(panel(), 'sls-cat-user2:hits/clap');
    const onAdd = vi.fn();
    const { entry, row } = selectedEntry(panel({ onAdd }));
    const add = byId(row, 'sls-add');
    (add.props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation: () => {} });
    expect(onAdd).toHaveBeenCalledExactlyOnceWith(entry);
    const workshop = selectedEntry(panel({ onEdit: vi.fn() }));
    expect(flatten(workshop.row).some((element) => element.props['data-testid'] === 'sls-add')).toBe(false);
  });

  it('工坊的图标编辑动作与试听各自独立，条目不启用编辑器拖拽', () => {
    click(panel(), 'sls-user-2');
    click(panel(), 'sls-cat-user2:hits');
    click(panel(), 'sls-cat-user2:hits/clap');
    const onEdit = vi.fn(), onAudition = vi.fn(), onBind = vi.fn();
    const { entry, row } = selectedEntry(panel({ onEdit, onAudition, onBind }));
    expect(row.props.draggable).toBe(false);
    const edit = byId(row, 'sls-edit');
    expect(edit.props['aria-label']).toBe('编辑音效 ' + entry.name);
    (edit.props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation: () => {} });
    expect(onEdit).toHaveBeenCalledExactlyOnceWith(entry);
    expect(onAudition).not.toHaveBeenCalled(); expect(onBind).not.toHaveBeenCalled();
    (byId(row, 'sls-play').props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation: () => {} });
    expect(onAudition).toHaveBeenCalledExactlyOnceWith(entry);
  });

  it('虚拟树中的音效条目走试听回调，拖拽携带独立源库身份，普通状态无重绑按钮', () => {
    click(panel(), 'sls-user-2');
    click(panel(), 'sls-cat-user2:hits');
    click(panel(), 'sls-cat-user2:hits/clap');
    const onAudition = vi.fn();
    const { entry, row } = selectedEntry(panel({ onAudition }));
    (byId(row, 'sls-play').props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation: () => {} });
    expect(onAudition).toHaveBeenCalledExactlyOnceWith(entry);
    expect(flatten(row).some((element) => element.props['data-testid'] === 'sls-bind')).toBe(false);
    expect(row.props.draggable).toBe(true);
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
    (row.props.onDragStart as (event: { dataTransfer: typeof dataTransfer }) => void)({ dataTransfer });
    expect(dataTransfer.effectAllowed).toBe('copy');
    expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', entry.name);
    const encoded = dataTransfer.setData.mock.calls.find(([type]) => type === SOUND_ENTRY_DRAG_TYPE)?.[1];
    expect(decodeSoundEntryDrag(encoded)).toEqual({ entryKey: '/community/1|hits/clap/clap.wav', name: 'clap.wav' });
  });

  it('重绑按钮只调用原绑定回调，取消与绑定数量／选中物件数继续显示', () => {
    click(panel(), 'sls-user-2');
    click(panel(), 'sls-cat-user2:hits');
    click(panel(), 'sls-cat-user2:hits/clap');
    const onBind = vi.fn();
    const onAudition = vi.fn();
    const onCancelRebind = vi.fn();
    const root = panel({
      selectionCount: 2, boundCounts: new Map([['/community/1|hits/clap/clap.wav', 3]]),
      rebindTarget: '/community/99|missing.wav', onBind, onAudition, onCancelRebind,
    });
    const { entry, row } = selectedEntry(root);
    expect(byId(row, 'sls-bound').props.title).toBe('已绑定 3 个物件');
    expect(renderToStaticMarkup(byId(root, 'sls-status'))).toContain('选中 2 个物件');
    (byId(row, 'sls-bind').props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation: () => {} });
    expect(onBind).toHaveBeenCalledExactlyOnceWith(entry);
    expect(onAudition).not.toHaveBeenCalled();
    (byId(root, 'sls-rebind-cancel').props.onClick as () => void)();
    expect(onCancelRebind).toHaveBeenCalledOnce();
  });
});

describe('SoundLibraryPanel 我的收藏与我的音效', () => {
  it('未登录或没有收藏与上传时，不显示我的收藏和我的音效', () => {
    const loggedOutHtml = renderToStaticMarkup(panel());
    expect(loggedOutHtml).not.toContain('sls-cat-my-favorites');
    expect(loggedOutHtml).not.toContain('sls-cat-my-sounds');

    harness.user = { id: 99, role: 'user', status: 'normal', username: 'EmptyUser', osu_id: 99, avatar: '' } as User;
    harness.myLibraries = [library(88, 99, 'EmptyUser', 0)];
    harness.files = { ...harness.files, 88: [] };
    harness.favorites = { library: [], file: [], beatmap: [] };
    const emptyHtml = renderToStaticMarkup(panel());
    expect(emptyHtml).not.toContain('sls-cat-my-favorites');
    expect(emptyHtml).not.toContain('sls-cat-my-sounds');
  });

  it('收藏库与下方用户目录共享同一失败库时，两者均可独立显示重试并重新拉取', async () => {
    harness.user = { id: 1, role: 'user', status: 'normal', username: 'Alice', osu_id: 101, avatar: '' } as User;
    harness.favorites = {
      library: [{
        id: 1,
        target_type: 'library',
        target_id: '7',
        created_at: '2026-12-18',
        name: '用户库 7',
        available: true,
        is_system: false,
      }],
      file: [],
      beatmap: [],
    };
    harness.libraries = [...harness.libraries, library(7, 20, 'Bob', 2)];
    harness.getLibraryFiles.mockRejectedValueOnce(new Error('network fail'));

    click(panel(), 'sls-cat-my-favorites');
    click(panel(), 'sls-cat-my-favorites:lib-7');
    click(panel(), 'sls-user-20');
    await settleRequests();

    const failedRoot = panel();
    expect(byId(failedRoot, 'sls-retry-fav-7').props.title).toBe('network fail');
    expect(byId(failedRoot, 'sls-retry-20').props.title).toBe('network fail');
  });

  it('存在收藏与个人上传时在顶部显示【我的收藏】【我的音效】，下方玩家列表去重自己', () => {
    harness.user = { id: 1, role: 'user', status: 'normal', username: 'Alice', osu_id: 101, avatar: '' } as User;
    harness.myLibraries = [
      library(4, 1, 'Alice', 1),
      { ...library(10, 1, 'Alice', 1), visibility: 'private' },
    ];
    harness.files = {
      ...harness.files,
      10: [file('custom/snare', 'snare.wav')],
    };
    harness.favorites = {
      library: [{
        id: 1,
        target_type: 'library',
        target_id: '3',
        created_at: '2026-12-18',
        name: '用户库 3',
        available: true,
        is_system: false,
      }],
      file: [{
        id: 2,
        target_type: 'file',
        target_id: '1:hits/clap/clap.wav',
        created_at: '2026-12-18',
        libraryId: 1,
        libraryName: '用户库 1',
        path: 'hits/clap/clap.wav',
        filename: 'clap.wav',
        category: 'hits/clap',
        format: 'wav',
        size: 100,
        duration: 0.4,
        available: true,
        is_system: false,
      }],
      beatmap: [],
    };

    const initialHtml = renderToStaticMarkup(panel());
    expect(initialHtml).toContain('sls-cat-my-favorites');
    expect(initialHtml).toContain('sls-cat-my-sounds');
    expect(initialHtml).toContain('我的收藏');
    expect(initialHtml).toContain('我的音效');
    expect(initialHtml.indexOf('sls-cat-my-favorites')).toBeLessThan(initialHtml.indexOf('sls-cat-my-sounds'));
    expect(initialHtml.indexOf('sls-cat-my-sounds')).toBeLessThan(initialHtml.indexOf('sls-cat-stable'));
    // 下方玩家列表去重 Alice (user id = 1)
    expect(initialHtml).not.toContain('sls-user-1');
    expect(initialHtml).toContain('sls-user-2');

    // 展开【我的收藏】可见收藏库与收藏单曲，展开收藏库可浏览其目录
    click(panel(), 'sls-cat-my-favorites');
    click(panel(), 'sls-cat-my-favorites:lib-3');
    const favExpanded = treeItems(panel());
    expect(favExpanded.some((item) => item.kind === 'entry' && item.entry?.name === 'clap.wav' && item.key.startsWith('my-favorites|'))).toBe(true);
    expect(favExpanded.some((item) => item.kind === 'entry' && item.entry?.name === 'root.wav' && item.key.startsWith('my-favorites:lib-3|'))).toBe(true);

    // 展开【我的音效】可见包含私有库在内的个人上传目录
    click(panel(), 'sls-cat-my-sounds');
    click(panel(), 'sls-cat-my-sounds:custom');
    click(panel(), 'sls-cat-my-sounds:custom/snare');
    expect(visibleEntries(panel(), 'custom/snare').map((item) => item.entry?.baseUrl)).toEqual(['/community/10']);
  });
});

describe('SoundLibraryPanel 树内与搜索条目收藏心心', () => {
  it('树内音效行不显示时长而显示收藏心心按钮，涵盖官方、社区与站内内置音效并同步已收藏状态', async () => {
    harness.user = { id: 1, role: 'user', status: 'normal', username: 'Alice', osu_id: 101, avatar: '' } as User;
    harness.files = {
      ...harness.files,
      1: [{ ...file('hits/clap', 'clap.wav'), duration: 1.4, baseUrl: '/community/1' }],
    };
    harness.favoriteKeys = new Set([
      'file:1:hits/clap/clap.wav',
      'file:9:__stable__/normal/hitnormal.wav',
      'file:drums:black-pearl/36-Pearl-22-Kick-1.wav',
    ]);

    // 1. 社区音效行（带 duration）：树行无 sls-tree-entry-meta 时长，有实心收藏心心
    click(panel(), 'sls-user-2');
    click(panel(), 'sls-cat-user2:hits');
    click(panel(), 'sls-cat-user2:hits/clap');
    const communityRoot = panel();
    const communityHtml = renderToStaticMarkup(communityRoot);
    expect(communityHtml).not.toContain('sls-tree-entry-meta');
    expect(communityHtml).not.toContain('1.4s');
    const communityFav = byId(selectedEntry(communityRoot).row, 'sls-fav');
    expect(communityFav.props.targetId).toBe('1:hits/clap/clap.wav');
    expect(renderToStaticMarkup(communityFav)).toContain('data-favorited="true"');

    // 2. 官方音效行：目标 ID 自动映射为 <officialId>:__stable__/...
    click(panel(), `sls-cat-stable:${OFFICIAL_STABLE_TREE.children[0].path}`);
    const stableHtml = renderToStaticMarkup(panel());
    expect(stableHtml).toContain('data-testid="sls-fav"');
    expect(stableHtml).not.toContain('sls-tree-entry-meta');

    // 3. 搜索结果保留副标题时长并补上收藏心心（含站内鼓组 / 乐器）
    const drumEntry: SoundEntry = {
      name: 'Pearl 22寸底鼓 力度1.wav',
      path: 'black-pearl/36-Pearl-22-Kick-1.wav',
      category: '__drums__/真实鼓组/黑珍珠/底鼓',
      format: 'wav',
      size: 100,
      duration: 1.6,
      baseUrl: '/samples/drums',
    };
    const instEntry: SoundEntry = {
      name: '钢琴强奏 A0.wav',
      path: 'upright-kw/A0vH.wav',
      category: '__drums__/KW 立式钢琴/强奏',
      format: 'wav',
      size: 200,
      duration: 2.3,
      baseUrl: '/samples/instruments',
    };
    harness.builtinDrumsLoaded = true;
    harness.builtinDrumsSounds = [drumEntry, instEntry];
    const searchInput = byId(panel(), 'sls-search');
    (searchInput.props.onChange as (event: { target: { value: string } }) => void)({ target: { value: 'a' } });
    panel();
    await settleRequests();
    const searchHtml = renderToStaticMarkup(panel());
    expect(searchHtml).toContain('1.6s');
    expect(searchHtml).toContain('2.3s');
    expect(searchHtml).toContain('data-testid="sls-fav"');
    expect(searchHtml).toContain('data-favorited="true"');
  });

  it('我的收藏条目保留原始 target_id，不因重新推导而变成另一条收藏', () => {
    harness.user = { id: 1, role: 'user', status: 'normal', username: 'Alice', osu_id: 101, avatar: '' } as User;
    harness.favoriteKeys = new Set(['file:01:hits/clap/clap.wav']);
    harness.favorites = {
      library: [],
      file: [{
        id: 2,
        target_type: 'file',
        target_id: '01:hits/clap/clap.wav',
        created_at: '2026-12-18',
        libraryId: 1,
        libraryName: '用户库 1',
        path: 'hits/clap/clap.wav',
        filename: 'clap.wav',
        category: 'hits/clap',
        format: 'wav',
        size: 100,
        duration: 0.4,
        available: true,
        is_system: false,
      }],
      beatmap: [],
    };
    click(panel(), 'sls-cat-my-favorites');
    const favRow = selectedEntry(panel()).row;
    const favBtn = byId(favRow, 'sls-fav');
    expect(favBtn.props.targetId).toBe('01:hits/clap/clap.wav');
    expect(renderToStaticMarkup(favBtn)).toContain('data-favorited="true"');
  });
});
