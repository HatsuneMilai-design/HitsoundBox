import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BeatmapRecommendation, CommunityLibrary, SoundEntry, User } from '@/types';
import type { LibraryScope } from '@/store';
import SoundList from '@/components/SoundList';
import LibraryPage from '@/pages/LibraryPage';
import CategoryTree from '@/components/CategoryTree';
import { BeatmapCard, AddRecommendationRow } from '@/components/BeatmapCard';

const harness = vi.hoisted(() => ({
  cursor: 0,
  values: [] as unknown[],
  effects: [] as (() => void | (() => void))[],
  scope: 'official' as LibraryScope,
  category: null as string | null,
  search: '',
  mobile: false,
  drawerOpen: false,
  libraries: [] as CommunityLibrary[],
  files: {} as Record<number, SoundEntry[]>,
  fetchFiles: vi.fn<(id: number) => Promise<SoundEntry[]>>(),
  setScope: vi.fn(),
  setCategory: vi.fn(),
  user: null as User | null,
  recommendations: [] as BeatmapRecommendation[],
  recommendationsStatus: 'ready' as 'idle' | 'loading' | 'ready' | 'error',
  recommendationsError: null as string | null,
  fetchLibraries: vi.fn(), fetchRecommendations: vi.fn(), addRecommendation: vi.fn(), deleteRecommendation: vi.fn(),
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const index = harness.cursor++;
      if (!(index in harness.values)) harness.values[index] = initial;
      return [harness.values[index], (next: unknown) => {
        harness.values[index] = typeof next === 'function'
          ? (next as (prev: unknown) => unknown)(harness.values[index]) : next;
      }];
    },
    useMemo: (factory: () => unknown) => factory(),
    useCallback: (callback: unknown) => callback,
    useEffect: (effect: () => void | (() => void)) => { harness.effects.push(effect); },
    useRef: () => ({ current: null }),
  };
});

// Isolate library requests from the independent drum catalog effect.
vi.mock('@/lib/builtinDrums', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/builtinDrums')>(),
  useBuiltinDrums: () => ({ loaded: false, sounds: [] }),
}));
vi.mock('@/store', () => {
  const state = () => ({
    libraryScope: harness.scope, communityLibraries: harness.libraries, communityFiles: harness.files,
    selectedCategory: harness.category, search: harness.search,
    fetchCommunityFiles: harness.fetchFiles, setLibraryScope: harness.setScope,
    setSelectedCategory: harness.setCategory, setSearch: () => {},
    user: harness.user, recommendations: harness.recommendations,
    recommendationsStatus: harness.recommendationsStatus, recommendationsError: harness.recommendationsError,
    fetchLibraries: harness.fetchLibraries, fetchRecommendations: harness.fetchRecommendations,
    addRecommendation: harness.addRecommendation, deleteRecommendation: harness.deleteRecommendation,
  });
  return { useStore: Object.assign((selector: (s: unknown) => unknown) => selector(state()), { getState: state }) };
});
vi.mock('@/components/SoundCard', () => ({ default: ({ sound }: { sound: SoundEntry }) =>
  createElement('div', { 'data-sound': sound.baseUrl + '|' + sound.path }, sound.name) }));
vi.mock('@/components/CategoryTree', () => ({ default: () => null }));
vi.mock('@/components/TopBar', () => ({ default: () => null }));
vi.mock('@/components/BeatmapCard', () => ({
  BeatmapCard: () => null, AddRecommendationRow: () => null,
}));
vi.mock('sonner', () => ({ toast: harness.toast }));
vi.mock('@/components/ResizableSidebar', () => ({ SidebarHandle: () => null }));
vi.mock('@/lib/useSidebarWidth', () => ({ useSidebarWidth: () => ({ width: 240, handleProps: {} }) }));
vi.mock('@/lib/useMediaQuery', () => ({ useIsMobile: () => harness.mobile }));
vi.mock('@/lib/pageTransition', () => ({ usePageReady: () => {} }));
vi.mock('@/lib/usePresence', () => ({ usePresence: (open: boolean) => {
  harness.drawerOpen = open;
  return { value: open, state: open ? 'open' : 'closed' };
} }));

function library(id: number, ownerId: number): CommunityLibrary {
  return {
    id, owner_id: ownerId, owner_username: `用户 ${ownerId}`, library_name: `库 ${id}`,
    cover_image: '', visibility: 'public', tags: '', created_at: '', file_count: 1, is_system: 0,
  };
}

function file(category: string, baseUrl = '/community/1', name = 'clap.wav'): SoundEntry {
  return {
    name, path: category ? `${category}/${name}` : name, category, baseUrl,
    format: 'wav', size: 1, duration: null,
  };
}

function flatten(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(flatten);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...flatten(element.props.children as ReactNode)];
}

function page() {
  harness.cursor = 0;
  harness.effects = [];
  return LibraryPage();
}

function pageList() {
  const list = flatten(page()).find((element) => element.type === SoundList)!;
  return list.props as { sounds: SoundEntry[] | null; error: string | null };
}

function list(sounds: SoundEntry[]) {
  harness.cursor = 0;
  return SoundList({ sounds, error: null });
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  harness.cursor = 0;
  harness.values = [];
  harness.effects = [];
  harness.scope = 'official';
  harness.category = null;
  harness.search = '';
  harness.mobile = false;
  harness.drawerOpen = false;
  harness.libraries = [library(1, 2), library(3, 2), library(2, 9)];
  harness.files = { 1: [file('hits')], 3: [file('hits', '/community/3')], 2: [file('other', '/community/2')] };
  harness.fetchFiles.mockReset().mockImplementation(async (id) => harness.files[id] ?? []);
  harness.setScope.mockReset();
  harness.setCategory.mockReset();
  harness.user = null; harness.recommendations = [];
  harness.recommendationsStatus = 'ready'; harness.recommendationsError = null;
  harness.fetchLibraries.mockReset().mockResolvedValue(undefined);
  harness.fetchRecommendations.mockReset().mockResolvedValue(undefined);
  harness.addRecommendation.mockReset().mockResolvedValue({ id: 4, artist: 'Artist', title: 'Title' });
  harness.deleteRecommendation.mockReset().mockResolvedValue(undefined);
  Object.values(harness.toast).forEach((fn) => fn.mockReset());
});
afterEach(() => vi.unstubAllGlobals());

describe('用户聚合音效列表', () => {
  it('合并同一 owner 的所有普通库文件，保留两个同路径文件的来源', () => {
    harness.scope = { kind: 'user', id: 2 };
    const props = pageList();
    expect(props.sounds).toHaveLength(2);
    expect(props.sounds?.map((sound) => sound.baseUrl)).toEqual(['/community/1', '/community/3']);
    harness.effects[0]();
    expect(harness.fetchFiles.mock.calls).toEqual([[1], [3]]);
  });

  it('community scope 仍只浏览指定库，不与相同数字的 owner scope 混淆', () => {
    harness.scope = { kind: 'community', id: 2 };
    expect(pageList().sounds).toEqual(harness.files[2]);
    harness.effects[0]();
    expect(harness.fetchFiles.mock.calls).toEqual([[2]]);
  });

  it('用户有一个库尚未加载时等待完整列表，并请求该用户的全部库', () => {
    harness.scope = { kind: 'user', id: 2 };
    delete harness.files[3];
    expect(pageList().sounds).toBeNull();
    harness.effects[0]();
    expect(harness.fetchFiles.mock.calls).toEqual([[1], [3]]);
  });

  it('所选用户的全部可见库消失后返回空列表，不继续加载旧缓存', () => {
    harness.scope = { kind: 'user', id: 2 };
    expect(pageList().sounds).toHaveLength(2);
    harness.libraries = harness.libraries.filter((library) => library.owner_id !== 2);
    expect(pageList().sounds).toEqual([]);
    harness.effects[0]();
    expect(harness.fetchFiles).not.toHaveBeenCalled();
    expect(harness.setScope).not.toHaveBeenCalled();
  });

  it('窄屏目录抽屉复用同一目录树，试听列表保持在首页', () => {
    harness.mobile = true;
    const nodes = flatten(page());
    expect(nodes.find((node) => node.type === CategoryTree)?.props.embedded).toBe(true);
    expect(nodes.find((node) => node.type === SoundList)).toBeDefined();
    const dialog = nodes.find((node) => node.type === 'dialog');
    expect(flatten(dialog).filter((node) => node.type === CategoryTree)).toHaveLength(1);
    expect(nodes.find((node) => node.props['aria-haspopup'] === 'dialog')).toBeDefined();
  });

  it('当前用户加载失败显示当前 scope 错误，保持用户分类', async () => {
    harness.scope = { kind: 'user', id: 2 };
    delete harness.files[3];
    harness.fetchFiles.mockRejectedValue(new Error('当前用户加载失败'));
    pageList();
    harness.effects[0]();
    await settle();
    expect(pageList().error).toBe('当前用户加载失败');
    expect(harness.setScope).not.toHaveBeenCalled();
  });

  it('用户目录重试成功补齐文件缓存后立即隐藏旧加载错误', async () => {
    harness.scope = { kind: 'user', id: 2 };
    delete harness.files[3];
    harness.fetchFiles.mockRejectedValue(new Error('新增库暂时加载失败'));
    pageList();
    harness.effects[0]();
    await settle();
    expect(pageList().error).toBe('新增库暂时加载失败');
    harness.files[3] = [file('hits', '/community/3')];
    const props = pageList();
    expect(props.sounds).toHaveLength(2);
    expect(props.error).toBeNull();
  });

  it('切换 scope 后旧请求失败不会覆盖新 scope 或令其跳回官方', async () => {
    let failOld: (error: Error) => void = () => {};
    const pending = new Promise<SoundEntry[]>((_resolve, reject) => { failOld = reject; });
    harness.fetchFiles.mockImplementation((id) => id === 2 ? pending : Promise.resolve(harness.files[id]));
    harness.scope = { kind: 'community', id: 2 };
    pageList();
    const cleanup = harness.effects[0]();
    harness.scope = { kind: 'user', id: 2 };
    if (typeof cleanup === 'function') cleanup();
    pageList();
    harness.effects[0]();
    await settle();
    failOld(new Error('旧用户加载失败'));
    await settle();
    expect(pageList().error).toBeNull();
    expect(pageList().sounds?.map((sound) => sound.baseUrl)).toEqual(['/community/1', '/community/3']);
    expect(harness.setScope).not.toHaveBeenCalled();
  });
});

describe('未分类根音效', () => {
  it('保留文件过滤和分页，但不再显示连续试听或给卡片传自动下一项回调', () => {
    harness.category = '';
    const element = list([file('')]);
    expect(renderToStaticMarkup(element)).not.toContain('连续试听');
    const card = flatten(element).find((node) => node.props.sound);
    expect(card?.props.onEnded).toBeUndefined();
  });
  it('空字符串为未分类叶子，只显示根音效并保留重名文件的库身份', () => {
    harness.category = '';
    const html = renderToStaticMarkup(list([file(''), file('', '/community/3'), file('hits')]));
    expect(html).toContain('未分类');
    expect(html).toContain('data-sound="/community/1|clap.wav"');
    expect(html).toContain('data-sound="/community/3|clap.wav"');
    expect(html).not.toContain('data-sound="/community/1|hits/clap.wav"');
    expect(html).not.toContain('从音效目录选择');
  });

  it('点击未分类 breadcrumb 仍选择空字符串', () => {
    harness.category = '';
    const crumb = flatten(list([file('')])).find((element) => element.props.children === '未分类');
    expect(crumb).toBeDefined();
    (crumb!.props.onClick as () => void)();
    expect(harness.setCategory).toHaveBeenCalledWith('');
  });

  it('社区库 null 仍表示未选择；普通父目录仍需继续选择叶子', () => {
    harness.scope = { kind: 'community', id: 1 };
    expect(renderToStaticMarkup(list([file('')]))).toContain('从音效目录选择');
    harness.category = 'hits';
    expect(renderToStaticMarkup(list([file('hits/clap')]))).toContain('该文件夹下还有子文件夹');
  });

  it('合并分类同时有直接文件与子目录时，可查看本目录音效且不混入子目录', () => {
    harness.category = 'fx';
    const html = renderToStaticMarkup(list([
      file('fx', '/community/1', 'own.wav'), file('fx', '/community/3', 'own.wav'),
      file('fx/drum', '/community/3', 'deep.wav'),
    ]));
    expect(html).toContain('data-sound="/community/1|fx/own.wav"');
    expect(html).toContain('data-sound="/community/3|fx/own.wav"');
    expect(html).not.toContain('data-sound="/community/3|fx/drum/deep.wav"');
    expect(html).not.toContain('该文件夹下还有子文件夹');
  });

  it('未分类也可搜索并显示没有匹配的音效', () => {
    harness.category = '';
    harness.search = 'absent';
    expect(renderToStaticMarkup(list([file('')]))).toContain('没有匹配的音效');
  });

  it('加载更多后切换分类即时恢复分页数量', () => {
    harness.category = '';
    const sounds = ['', 'hits'].flatMap((category) => Array.from({ length: 85 }, (_, index) =>
      file(category, '/community/1', `clap${index}.wav`)));
    const first = list(sounds);
    expect(flatten(first).filter((element) => element.props.sound)).toHaveLength(80);
    const more = flatten(first).find((element) => element.props.onLoadMore && renderToStaticMarkup(element).includes('加载更多'));
    expect(more).toBeDefined();
    (more!.props.onLoadMore as () => void)();
    expect(flatten(list(sounds)).filter((element) => element.props.sound)).toHaveLength(85);
    harness.category = 'hits';
    expect(flatten(list(sounds)).filter((element) => element.props.sound)).toHaveLength(80);
  });
});

describe('首页上下两区与推荐谱面迁移', () => {
  it('官方初始列表直接显示本地音效，未选择目录也能筛选，不依赖社区请求', () => {
    const sounds = [file('normal', '/samples', 'normal.wav'), file('soft', '/samples', 'soft.wav')];
    const initial = renderToStaticMarkup(list(sounds));
    expect(initial).toContain('官方音效');
    expect(initial).toContain('normal.wav'); expect(initial).toContain('soft.wav');
    expect(initial).not.toContain('从音效目录选择');
    expect(harness.fetchFiles).not.toHaveBeenCalled();
    harness.search = 'soft';
    const filtered = renderToStaticMarkup(list(sounds));
    expect(filtered).toContain('soft.wav'); expect(filtered).not.toContain('normal.wav');
    expect(harness.setCategory).not.toHaveBeenCalled();
    harness.search = 'no-matching-official-sound';
    expect(renderToStaticMarkup(list(sounds))).toContain('没有匹配的音效');
  });

  it('推荐等待和失败不再误显示没有推荐，并提供独立重试', () => {
    harness.recommendationsStatus = 'loading';
    const loading = renderToStaticMarkup(page());
    expect(loading).toContain('推荐谱面加载中');
    expect(loading).not.toContain('还没有推荐谱面');
    harness.recommendationsStatus = 'error'; harness.recommendationsError = '连接较慢，请重试';
    const error = renderToStaticMarkup(page());
    expect(error).toContain('连接较慢，请重试'); expect(error).not.toContain('还没有推荐谱面');
    const retry = flatten(page()).find(node => node.type === 'button' && renderToStaticMarkup(node).includes('重试推荐谱面'));
    expect(retry).toBeDefined(); (retry!.props.onClick as () => void)();
    expect(harness.fetchRecommendations).toHaveBeenCalledWith();
    harness.recommendationsStatus = 'ready';
    expect(renderToStaticMarkup(page())).toContain('还没有推荐谱面');
  });

  it('音效库大卡片在前，推荐大卡片在后，目录与试听直接在上方卡片内', () => {
    const nodes = flatten(page());
    const library = nodes.find((node) => node.props['data-home-section'] === 'library');
    const recommendations = nodes.find((node) => node.props['data-home-section'] === 'recommendations');
    expect(library).toBeDefined(); expect(recommendations).toBeDefined();
    expect(nodes.indexOf(library!)).toBeLessThan(nodes.indexOf(recommendations!));
    expect(flatten(library).find((node) => node.type === CategoryTree)).toBeDefined();
    expect(flatten(library).find((node) => node.type === SoundList)).toBeDefined();
    expect(flatten(recommendations).find((node) => node.type === AddRecommendationRow)).toBeUndefined();
  });

  it('初始首页仅加载库元数据和推荐，不预取所有普通库的音频清单', () => {
    page(); harness.effects.forEach((effect) => effect());
    expect(harness.fetchFiles).not.toHaveBeenCalled();
    expect(harness.fetchLibraries).toHaveBeenCalledWith('');
    expect(harness.fetchRecommendations).toHaveBeenCalledWith();
  });

  it.each([null, { id: 7 }, { id: 8 }])('首页对匿名、推荐者和其他用户均只展示推荐（用户：%j）', (user) => {
    harness.user = user as User | null;
    harness.recommendations = [{ id: 1, user_id: 7 }, { id: 2, user_id: 8 }] as BeatmapRecommendation[];
    const nodes = flatten(page());
    const cards = nodes.filter((node) => node.type === BeatmapCard);
    expect(cards).toHaveLength(2);
    expect(nodes.find((node) => node.type === AddRecommendationRow)).toBeUndefined();
    for (const card of cards) {
      expect(card.props.canDelete).toBeFalsy();
      expect(card.props.onDelete).toBeUndefined();
    }
    expect(harness.addRecommendation).not.toHaveBeenCalled();
    expect(harness.deleteRecommendation).not.toHaveBeenCalled();
  });
});
