// lib/sounds/soundLibraryService.ts 测试（Phase 7 音效库联动服务层）。
// 覆盖：stable 官方静态清单/树、旧 Lasse 引用惰性拉取与记忆化、与 store communityFiles 缓存复用、
// exists 三态（含 __stable 静态清单同步判定、社区库未知→惰性拉取）、loadExists、
// 订阅（store 变化 + 官方索引就绪）、搜索防抖（last-call-wins）、buildCategoryTree。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OFFICIAL_STABLE_SOUNDS, OFFICIAL_STABLE_TREE, STABLE_BASE_URL } from '@/lib/officialStable';
import {
  SoundLibraryService,
  soundLibraryService,
  buildCategoryTree,
  type SoundLibraryServiceDeps,
} from '@/lib/sounds/soundLibraryService';
import type { CommunityLibrary, SearchResults, SoundEntry, TreeNode } from '@/types';

const LEGACY_LASSE_FILE: SoundEntry = {
  name: 'a.wav',
  path: 'HitSounds/a.wav',
  category: 'HitSounds',
  format: 'wav',
  size: 10,
  duration: 0.1,
};

const COMMUNITY_FILES: SoundEntry[] = [
  {
    name: 'kick.wav',
    path: 'hits/kick.wav',
    category: 'hits',
    format: 'wav',
    size: 100,
    duration: 0.5,
    baseUrl: '/community/5',
  },
];

const SEARCH_RESULTS: SearchResults = {
  files: [
    {
      filename: 'hitnormal.wav',
      path: '__stable__/normal/hitnormal.wav',
      category: OFFICIAL_STABLE_SOUNDS[0].category,
      format: 'wav',
      size: 64,
      libraryId: 8,
      libraryName: '官方音效库',
      ownerName: 'osu!',
      ownerAvatar: '',
      ownerOsuId: 0,
      official: true,
      duration: 1.25,
    },
    {
      filename: 'bell_a.wav',
      path: 'bells/bell_a.wav',
      category: 'bells',
      format: 'wav',
      size: 64,
      libraryId: 1,
      libraryName: 'Lasse 音效库',
      ownerName: 'Lasse',
      ownerAvatar: '',
      ownerOsuId: 896613,
      official: false,
      duration: 1.25,
    },
    {
      filename: 'snare.wav',
      path: 'kit/snare.wav',
      category: 'kit',
      format: 'wav',
      size: 32,
      libraryId: 5,
      libraryName: '测试社区库',
      ownerName: 'someone',
      ownerAvatar: '',
      ownerOsuId: 7,
      official: false,
      duration: null,
    },
  ],
  libraries: [],
  users: [],
};

interface FakeStore {
  communityFiles: Record<number, SoundEntry[]>;
  communityLibraries: CommunityLibrary[];
  listeners: Set<() => void>;
}

function makeDeps() {
  const calls = {
    fetchSoundsIndex: 0,
    fetchOfficialTree: 0,
    fetchCommunityFilesNetwork: 0,
    refreshCommunityFiles: 0,
    fetchLibraries: 0,
    searchFiles: 0,
  };
  const store: FakeStore = {
    communityFiles: {},
    communityLibraries: [],
    listeners: new Set(),
  };
  const setFiles = (id: number, files: SoundEntry[]) => {
    store.communityFiles = { ...store.communityFiles, [id]: files };
    for (const l of store.listeners) l();
  };
  const deps: SoundLibraryServiceDeps = {
    getCommunityFiles: (id) => store.communityFiles[id],
    // 语义同 store.fetchCommunityFiles：缓存命中不发网络请求。
    fetchCommunityFiles: (id) => {
      const cached = store.communityFiles[id];
      if (cached) return Promise.resolve(cached);
      calls.fetchCommunityFilesNetwork++;
      setFiles(id, COMMUNITY_FILES);
      return Promise.resolve(COMMUNITY_FILES);
    },
    refreshCommunityFiles: (id) => {
      calls.refreshCommunityFiles++;
      setFiles(id, COMMUNITY_FILES);
      return Promise.resolve(COMMUNITY_FILES);
    },
    getCommunityLibraries: () => store.communityLibraries,
    fetchLibraries: () => {
      calls.fetchLibraries++;
      store.communityLibraries = [
        { id: 5, owner_id: 2, library_name: '测试社区库', cover_image: '', visibility: 'public', tags: '', created_at: '' },
      ];
      for (const l of store.listeners) l();
      return Promise.resolve();
    },
    subscribeStore: (listener) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    fetchSoundsIndex: () => {
      calls.fetchSoundsIndex++;
      return Promise.resolve({ generatedAt: '', soundsDir: '', count: 1, sounds: [LEGACY_LASSE_FILE] });
    },
    fetchOfficialTree: () => {
      calls.fetchOfficialTree++;
      const tree: TreeNode = { name: 'root', path: '', count: 1, files: 1, children: [] };
      return Promise.resolve(tree);
    },
    searchFiles: (q) => {
      calls.searchFiles++;
      lastQuery = q;
      return Promise.resolve(SEARCH_RESULTS);
    },
  };
  let lastQuery = '';
  const getLastQuery = () => lastQuery;
  return { deps, calls, store, setFiles, getLastQuery };
}

describe('官方索引与树（stable 静态清单）', () => {
  it('搜索绑定保留内容SHA和来源，但试听身份仍属于当前个人库', async () => {
    const { deps } = makeDeps();
    const source = { libraryId: 7, libraryName: '来源库', ownerId: 3, ownerName: 'Alice', path: 'original.wav' };
    deps.searchFiles = async () => ({ files: [{ ...SEARCH_RESULTS.files[2], sha256: 'a'.repeat(64), source }], libraries: [], users: [] });
    const [hit] = await new SoundLibraryService(deps).searchImmediate('snare');
    expect(hit.entry).toMatchObject({ name: 'snare.wav', path: 'kit/snare.wav', baseUrl: '/community/5', sha256: 'a'.repeat(64), source });
    expect(hit.entryKey).toBe('/community/5|kit/snare.wav');
  });
  it('撤销旧库可见性后不复用上一身份的目录', async () => {
    const { deps } = makeDeps();
    let revision = 0;
    deps.legacyRevision = () => revision;
    const service = new SoundLibraryService(deps);
    const key = '|' + LEGACY_LASSE_FILE.path;
    expect(await service.loadExists(key)).toBe('yes');
    revision++;
    deps.fetchSoundsIndex = () => Promise.reject(Object.assign(new Error('missing'), {status:404}));
    expect(service.exists(key)).toBe('unknown');
    expect(await service.loadExists(key)).toBe('no');
  });
  it('getOfficialSounds 只返回 stable 清单，不混入 Lasse 也不读取旧索引', async () => {
    const { deps, calls } = makeDeps();
    const svc = new SoundLibraryService(deps);
    const a = await svc.getOfficialSounds();
    expect(a).toEqual(OFFICIAL_STABLE_SOUNDS);
    expect(a.some((s) => s.path === LEGACY_LASSE_FILE.path)).toBe(false);
    expect(a.some((s) => s.baseUrl === STABLE_BASE_URL)).toBe(true);
    const b = await svc.getOfficialSounds();
    expect(b).toBe(a);
    expect(calls.fetchSoundsIndex).toBe(0);
  });

  it('getOfficialTree 返回 stable 静态树，不读取旧 Lasse 目录树', async () => {
    const { deps, calls } = makeDeps();
    const svc = new SoundLibraryService(deps);
    const t1 = await svc.getOfficialTree();
    const t2 = await svc.getOfficialTree();
    expect(t1).toEqual(OFFICIAL_STABLE_TREE);
    expect(t1).toBe(t2);
    expect(calls.fetchOfficialTree).toBe(0);
  });

  it('旧 Lasse 索引离线不影响 stable 官方库可用', async () => {
    const { deps } = makeDeps();
    deps.fetchSoundsIndex = () => Promise.reject(new Error('offline'));
    deps.fetchOfficialTree = () => Promise.reject(new Error('offline'));
    const svc = new SoundLibraryService(deps);
    await expect(svc.getOfficialSounds()).resolves.toEqual(OFFICIAL_STABLE_SOUNDS);
    await expect(svc.getOfficialTree()).resolves.toEqual(OFFICIAL_STABLE_TREE);
  });
});

describe('社区库文件（走 store 缓存）', () => {
  it('getLibraryFiles 首次拉取、二次命中缓存（不重复网络）', async () => {
    const { deps, calls } = makeDeps();
    const svc = new SoundLibraryService(deps);
    const a = await svc.getLibraryFiles(5);
    const b = await svc.getLibraryFiles(5);
    expect(a).toEqual(COMMUNITY_FILES);
    expect(b).toBe(a);
    expect(calls.fetchCommunityFilesNetwork).toBe(1);
  });

  it('refreshLibraryFiles 绕过缓存强制刷新', async () => {
    const { deps, calls } = makeDeps();
    const svc = new SoundLibraryService(deps);
    await svc.getLibraryFiles(5);
    await svc.refreshLibraryFiles(5);
    expect(calls.fetchCommunityFilesNetwork).toBe(1);
    expect(calls.refreshCommunityFiles).toBe(1);
  });

  it('listLibraries 拉取后返回 store 列表', async () => {
    const { deps, calls } = makeDeps();
    const svc = new SoundLibraryService(deps);
    const libs = await svc.listLibraries();
    expect(calls.fetchLibraries).toBe(1);
    expect(libs.map((l) => l.library_name)).toEqual(['测试社区库']);
  });
});

describe('exists 三态判定', () => {
  it('畸形 entryKey → no', () => {
    const { deps } = makeDeps();
    const svc = new SoundLibraryService(deps);
    expect(svc.exists('no-separator')).toBe('no');
    expect(svc.exists('|')).toBe('no');
  });

  it('官方 stable 静态清单：同步 yes/no（无需任何拉取）', () => {
    const { deps } = makeDeps();
    const svc = new SoundLibraryService(deps);
    expect(svc.exists(`${STABLE_BASE_URL}|normal/hitnormal.wav`)).toBe('yes');
    expect(svc.exists(`${STABLE_BASE_URL}|normal/nope.wav`)).toBe('no');
    expect(svc.exists('|__stable__/normal/hitnormal.wav')).toBe('yes');
    expect(svc.exists('|__stable__/normal/nope.wav')).toBe('no');
  });

  it('旧 Lasse 引用（空 baseUrl）：官方清单不加载它，loadExists 单独惰性拉取并复用缓存', async () => {
    const { deps, calls } = makeDeps();
    const svc = new SoundLibraryService(deps);
    expect(svc.exists('|HitSounds/a.wav')).toBe('unknown');
    await svc.getOfficialSounds();
    expect(svc.exists('|HitSounds/a.wav')).toBe('unknown');
    await expect(svc.loadExists('|HitSounds/a.wav')).resolves.toBe('yes');
    expect(svc.exists('|HitSounds/a.wav')).toBe('yes');
    expect(svc.exists('|HitSounds/gone.wav')).toBe('no');
    await expect(svc.loadExists('|HitSounds/gone.wav')).resolves.toBe('no');
    expect(calls.fetchSoundsIndex).toBe(1);
  });

  it('社区库：未加载 unknown → 已加载 yes/no', async () => {
    const { deps } = makeDeps();
    const svc = new SoundLibraryService(deps);
    expect(svc.exists('/community/5|hits/kick.wav')).toBe('unknown');
    await svc.getLibraryFiles(5);
    expect(svc.exists('/community/5|hits/kick.wav')).toBe('yes');
    expect(svc.exists('/community/5|hits/gone.wav')).toBe('no');
  });

  it('loadExists：未加载的社区库惰性拉取后判定', async () => {
    const { deps, calls } = makeDeps();
    const svc = new SoundLibraryService(deps);
    await expect(svc.loadExists('/community/5|hits/kick.wav')).resolves.toBe('yes');
    expect(calls.fetchCommunityFilesNetwork).toBe(1);
    await expect(svc.loadExists('/community/5|hits/gone.wav')).resolves.toBe('no');
  });

  it('loadExists：旧 Lasse 引用惰性拉取；拉取失败保持 unknown（不误判缺失）', async () => {
    const { deps } = makeDeps();
    const svc = new SoundLibraryService(deps);
    await expect(svc.loadExists('|HitSounds/a.wav')).resolves.toBe('yes');

    const bad = makeDeps();
    bad.deps.fetchCommunityFiles = () => Promise.reject(new Error('offline'));
    const svc2 = new SoundLibraryService(bad.deps);
    await expect(svc2.loadExists('/community/9|x.wav')).resolves.toBe('unknown');
  });

  it('loadExists：旧 Lasse 索引失败后可重试，不缓存失败', async () => {
    const { deps } = makeDeps();
    let fail = true;
    deps.fetchSoundsIndex = () => fail
      ? Promise.reject(new Error('offline'))
      : Promise.resolve({ generatedAt: '', soundsDir: '', count: 1, sounds: [LEGACY_LASSE_FILE] });
    const svc = new SoundLibraryService(deps);
    await expect(svc.loadExists('|HitSounds/a.wav')).resolves.toBe('unknown');
    fail = false;
    await expect(svc.loadExists('|HitSounds/a.wav')).resolves.toBe('yes');
  });
});

describe('订阅（库数据变化 → 编辑器可知）', () => {
  it('store communityFiles 变化触发订阅', async () => {
    const { deps, setFiles } = makeDeps();
    const svc = new SoundLibraryService(deps);
    const seen: number[] = [];
    const unsub = svc.subscribe(() => seen.push(1));
    setFiles(7, COMMUNITY_FILES);
    expect(seen).toHaveLength(1);
    unsub();
    setFiles(8, COMMUNITY_FILES);
    expect(seen).toHaveLength(1);
  });

  it('官方索引加载完成触发订阅', async () => {
    const { deps } = makeDeps();
    const svc = new SoundLibraryService(deps);
    let fired = 0;
    svc.subscribe(() => fired++);
    await svc.getOfficialSounds();
    expect(fired).toBeGreaterThan(0);
  });
});

describe('搜索（防抖 last-call-wins）', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('窗口内连续调用只发一次 API，前序调用以 null 取代', async () => {
    const { deps, calls, getLastQuery } = makeDeps();
    const svc = new SoundLibraryService(deps);
    const p1 = svc.search('ki');
    const p2 = svc.search('kick');
    await vi.advanceTimersByTimeAsync(300);
    await expect(p1).resolves.toBeNull();
    const hits = await p2;
    expect(calls.searchFiles).toBe(1);
    expect(getLastQuery()).toBe('kick');
    expect(hits).toHaveLength(3);
  });

  it('命中映射：stable 官方与静态列表同一键；Lasse 与普通库 → /community/:id 键与 entry', async () => {
    const { deps } = makeDeps();
    const svc = new SoundLibraryService(deps);
    const p = svc.search('bell', 10);
    await vi.advanceTimersByTimeAsync(20);
    const hits = (await p)!;
    expect(hits[0]).toMatchObject({
      entryKey: `${STABLE_BASE_URL}|normal/hitnormal.wav`,
      name: 'hitnormal.wav',
      duration: 1.25,
      official: true,
    });
    expect(hits[0].entry).toMatchObject({ path: 'normal/hitnormal.wav', baseUrl: STABLE_BASE_URL });
    expect(svc.exists(hits[0].entryKey)).toBe('yes');
    expect(hits[1]).toMatchObject({ entryKey: '/community/1|bells/bell_a.wav', official: false });
    expect(hits[1].entry.baseUrl).toBe('/community/1');
    expect(hits[2]).toMatchObject({ entryKey: '/community/5|kit/snare.wav', official: false });
    expect(hits[2].entry.baseUrl).toBe('/community/5');
  });

  it('空查询立即返回空数组且不发请求', async () => {
    const { deps, calls } = makeDeps();
    const svc = new SoundLibraryService(deps);
    await expect(svc.search('   ')).resolves.toEqual([]);
    expect(calls.searchFiles).toBe(0);
  });

  it('新查询取消已发出的旧请求，旧Promise立即以null落地，不等服务器响应', async () => {
    const { deps } = makeDeps();
    const signals: (AbortSignal | undefined)[] = [];
    let finishOld!: (value: SearchResults) => void;
    deps.searchFiles = (_q, signal) => {
      signals.push(signal);
      if (signals.length === 1) return new Promise((resolve) => { finishOld = resolve; });
      return Promise.resolve(SEARCH_RESULTS);
    };
    const svc = new SoundLibraryService(deps);
    const old = svc.search('old', 1);
    await vi.advanceTimersByTimeAsync(1);
    const next = svc.search('new', 1);
    expect(signals[0]?.aborted).toBe(true);
    await expect(old).resolves.toBeNull();
    finishOld(SEARCH_RESULTS);
    await vi.advanceTimersByTimeAsync(1);
    expect(await next).toHaveLength(3);
  });

  it('取消待发防抖搜索不发请求；取消在途AbortError不触发重试或本地全库加载', async () => {
    const { deps, calls } = makeDeps();
    const svc = new SoundLibraryService(deps);
    const queued = svc.search('pending');
    svc.cancelSearch();
    await expect(queued).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(300);
    expect(calls.searchFiles).toBe(0);
    deps.searchFiles = (_q, signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
    const active = svc.search('active', 1);
    await vi.advanceTimersByTimeAsync(1);
    svc.cancelSearch();
    await expect(active).resolves.toBeNull();
    expect(calls.fetchCommunityFilesNetwork).toBe(0);
  });

  it('生产服务搜索只请求files并携带可取消信号', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ files: [], libraries: [], users: [] })));
    vi.stubGlobal('fetch', fetcher);
    const pending = soundLibraryService.search('kick', 1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual([]);
    expect(fetcher.mock.calls[0][0]).toBe('/api/search?q=kick&scope=files');
    expect(fetcher.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });
});

describe('buildCategoryTree（社区库平铺文件 → 目录树）', () => {
  it('按 category 段建树，count 为子树文件数，子目录按名称排序', () => {
    const files: SoundEntry[] = [
      { name: 'k1.wav', path: 'hits/kick/k1.wav', category: 'hits/kick', format: 'wav', size: 1, duration: null },
      { name: 'k2.wav', path: 'hits/kick/k2.wav', category: 'hits/kick', format: 'wav', size: 1, duration: null },
      { name: 's1.wav', path: 'hits/snare/s1.wav', category: 'hits/snare', format: 'wav', size: 1, duration: null },
      { name: 'top.wav', path: 'top.wav', category: '', format: 'wav', size: 1, duration: null },
    ];
    const tree = buildCategoryTree(files, '测试库');
    expect(tree.count).toBe(4);
    expect(tree.files).toBe(1);
    expect(tree.children.map((c) => c.path)).toEqual(['hits']);
    const hits = tree.children[0];
    expect(hits.count).toBe(3);
    expect(hits.children.map((c) => c.name)).toEqual(['kick', 'snare']);
    expect(hits.children[0]).toMatchObject({ path: 'hits/kick', count: 2, files: 2 });
  });

  it('空列表 → 仅根节点', () => {
    const tree = buildCategoryTree([], '空库');
    expect(tree.count).toBe(0);
    expect(tree.children).toEqual([]);
  });
});

it('indexes a large directory once per published snapshot and drops obsolete paths on refresh', () => {
  const { deps, setFiles } = makeDeps();
  let reads = 0;
  const files = Array.from({length: 5000}, (_, index) => ({
    ...LEGACY_LASSE_FILE, get path() { reads++; return `file-${index}.wav`; },
  }));
  const service = new SoundLibraryService(deps);
  setFiles(9, files);
  for (let i = 0; i < files.length; i++) expect(service.exists(`/community/9|file-${i}.wav`)).toBe('yes');
  expect(reads).toBe(files.length);
  setFiles(9, []);
  expect(service.exists('/community/9|file-1.wav')).toBe('no');
});

it('ignores an old directory response which finishes after a permission change', async () => {
  const { deps } = makeDeps();
  let revision = 0;
  deps.legacyRevision = () => revision;
  let finish!: () => void;
  deps.fetchSoundsIndex = () => new Promise(resolve => {
    finish = () => resolve({generatedAt:'',soundsDir:'',count:1,sounds:[LEGACY_LASSE_FILE]});
  });
  const service = new SoundLibraryService(deps), key = '|' + LEGACY_LASSE_FILE.path;
  const old = service.loadExists(key);
  revision++;
  deps.fetchSoundsIndex = () => Promise.reject(Object.assign(new Error('forbidden'), {status:403}));
  expect(await service.loadExists(key)).toBe('no');
  finish();
  expect(await old).toBe('no');
  expect(service.exists(key)).toBe('no');
});

it('notifies mounted editors on reconnect and removes the subscription on exit', () => {
  const target = new EventTarget();
  vi.stubGlobal('window', target);
  try {
    const {deps} = makeDeps();
    const notify = vi.fn();
    const unsubscribe = new SoundLibraryService(deps).subscribe(notify);
    target.dispatchEvent(new Event('online'));
    unsubscribe();
    target.dispatchEvent(new Event('online'));
    expect(notify).toHaveBeenCalledTimes(1);
  } finally { vi.unstubAllGlobals(); }
});

it('expires an open editor directory when another client changes visibility', async () => {
  const {deps} = makeDeps();
  let invalidate!: () => void;
  const off = vi.fn();
  deps.subscribeLegacyChanges = listener => { invalidate = listener; return off; };
  const service = new SoundLibraryService(deps), key = '|' + LEGACY_LASSE_FILE.path;
  const unsubscribe = service.subscribe(vi.fn());
  expect(await service.loadExists(key)).toBe('yes');
  deps.fetchSoundsIndex = () => Promise.reject(Object.assign(new Error('hidden'), {status:404}));
  invalidate();
  expect(service.exists(key)).toBe('unknown');
  expect(await service.loadExists(key)).toBe('no');
  unsubscribe();
  expect(off).toHaveBeenCalledOnce();
});
