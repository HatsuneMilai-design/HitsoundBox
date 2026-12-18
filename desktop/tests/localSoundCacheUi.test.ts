import { createElement, type EffectCallback } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LibraryBrowseTree } from '@/components/CategoryTree';
import { SoundLibraryPanel } from '@/editor/SoundLibraryPanel';
import { DesktopShell } from '@/desktop/DesktopShell';
import { useDesktopStore } from '@/desktop/desktopStore';
import * as native from '@/desktop/tauriApi';
import { initLocalSoundCache, reconcileUserFolderIfPresent, registerLocalSoundCacheBridge, resetLocalSoundCacheForTests } from '@/lib/localSoundCache';
import { groupUserLibraries } from '@/lib/sounds/userLibraryTree';
import { soundLibraryService } from '@/lib/sounds/soundLibraryService';
import { useStore } from '@/store';
import type { CommunityLibrary, User } from '@/types';

const hooks = vi.hoisted(() => ({
  expanded: null as 'tree' | 'panel' | null,
  effects: [] as { run: EffectCallback; deps?: readonly unknown[] }[],
}));
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  return {
    ...react,
    useState: (initial: unknown) => {
      if (hooks.expanded === 'tree' && initial === false) return react.useState(true);
      if (hooks.expanded === 'panel' && initial && typeof initial === 'object' && 'stable' in initial) {
        return react.useState({ ...initial, user42: true });
      }
      return react.useState(initial);
    },
    useEffect: (run: EffectCallback, deps?: readonly unknown[]) => { hooks.effects.push({ run, deps }); },
    // Use the current external-store value while rendering these client components in Node.
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  };
});
vi.mock('@/lib/siteEvents', async (original) => ({
  ...await original<typeof import('@/lib/siteEvents')>(), useSiteEvents: () => {},
}));

vi.mock('@/store', async (original) => {
  const store = await original<typeof import('@/store')>();
  const current = store.useStore.getState;
  // Zustand's SSR selector otherwise reads the initial (empty) store.
  return { ...store, useStore: Object.assign(
    (select: (state: ReturnType<typeof current>) => unknown) => select(current()), store.useStore,
  ) };
});

const lib: CommunityLibrary = {
  id: 7, library_name: 'Pack', owner_id: 42, owner_username: 'Alice', file_count: 2,
  visibility: 'public', status: 'visible', verification_status: 'approved', version: '1', created_at: '', tags: '', cover_image: '', is_system: 0,
};
const files = { 7: ['kick', 'snare'].map((name) => ({
  name, path: `${name}.wav`, category: '', format: 'wav', size: 4, duration: 1,
})) };
const empty = { existingFolders: ['Alice'], totalIndexedUrls: 0, cachedUsers: {} };
const [group] = groupUserLibraries([lib]);
const panelProps = {
  boundCounts: new Map(), rebindTarget: null, selectionCount: 0, focusRequest: null,
  onCancelRebind: vi.fn(), onAudition: vi.fn(), onBind: vi.fn(),
};

function shellBootstrap() {
  // Capture the real mount effect without mounting the unrelated shell views.
  const Probe = () => { DesktopShell({ shownView: 'library', shownUserId: null }); return null; };
  renderToStaticMarkup(createElement(Probe));
  const bootstrap = hooks.effects.find(({ deps }) => deps?.includes(useDesktopStore.getState().setBootstrap));
  if (!bootstrap) throw new Error('DesktopShell bootstrap effect missing');
  const cleanup = bootstrap.run();
  if (typeof cleanup !== 'function') throw new Error('DesktopShell bootstrap cleanup missing');
  return cleanup;
}

afterEach(() => {
  hooks.expanded = null;
  hooks.effects.length = 0;
  resetLocalSoundCacheForTests();
  vi.restoreAllMocks();
  const { fetchLibraries, fetchCommunityFiles } = useStore.getInitialState();
  useStore.setState({ communityLibraries: [], communityFiles: {}, user: null, fetchLibraries, fetchCommunityFiles });
});

describe('desktop cache wiring', () => {
  it.each(['startup', 'account switch'] as const)('reconciles lists delivered before %s initialization finishes', async (phase) => {
    vi.spyOn(native, 'isTauriRuntime').mockReturnValue(true);
    vi.spyOn(native, 'getBootstrapInfo').mockResolvedValue(null);
    vi.spyOn(native, 'listenTauriEvent').mockResolvedValue(() => {});
    let release!: (state: native.LocalSoundCacheState) => void;
    const pending = new Promise<native.LocalSoundCacheState>((resolve) => { release = resolve; });
    const getState = vi.spyOn(native, 'getLocalSoundCacheStateCmd');
    if (phase === 'account switch') getState.mockResolvedValueOnce({ ...empty, existingFolders: [] });
    getState.mockReturnValue(pending);
    const reconcile = vi.spyOn(native, 'reconcileLocalUserSoundsCmd').mockResolvedValue(null);
    const cleanup = shellBootstrap();
    try {
      if (phase === 'account switch') {
        await Promise.resolve();
        useStore.setState({ user: { id: 9 } as User });
      }
      useStore.setState({ communityLibraries: [lib], communityFiles: files });
      expect(reconcile).not.toHaveBeenCalled();
      release(empty);
      await vi.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
    } finally {
      cleanup();
    }
  });

  it.each([
    [0, false, 'text-amber-400/75', '本地 Hitsound 目录未匹配到索引，请点击同步更新', 'circle-alert'],
    [0, true, 'text-zinc-400/85', '正在识别本地 Hitsound 索引…', 'loader-circle'],
    [1, false, 'text-amber-400/85', '已缓存 1/2 个本地音效（其余走网络）', 'circle-alert'],
    [2, false, 'text-emerald-400/85', '已缓存 2 个本地音效（本地直出）', 'check'],
  ] as const)('renders both cache badges with %i matches and pending=%s', async (matchedFiles, pending, color, title, iconClass) => {
    const catalog = { userKey: 'user:42', username: 'Alice', folderName: 'Alice', updatedAt: 1,
      matchedFiles, libraries: [lib], filesByLibrary: files };
    let finish!: (value: null) => void;
    const scan = new Promise<null>((resolve) => { finish = resolve; });
    registerLocalSoundCacheBridge({
      getState: async () => ({ ...empty, cachedUsers: { 'user:42': catalog } }),
      reconcileUserSounds: () => scan,
    });
    useStore.setState({ communityLibraries: [lib], communityFiles: files });
    await initLocalSoundCache();
    const work = pending ? reconcileUserFolderIfPresent(group) : undefined;
    try {
      const tree = renderToStaticMarkup(createElement(LibraryBrowseTree));
      const panel = renderToStaticMarkup(createElement(SoundLibraryPanel, panelProps));
      for (const [html, suffix] of [[panel, ''], [tree, matchedFiles ? '；点击右侧下载可增量同步更新' : '']]) {
        const badge = html.match(new RegExp(`<span[^>]+aria-label="已本地缓存"[^>]*><svg[^>]+lucide-${iconClass}`))?.[0] ?? '';
        expect(badge).toContain(color);
        expect(badge).toContain(`title="${title}${suffix}"`);
      }
    } finally {
      finish(null);
      await work;
    }
  });

  it.each(['tree', 'panel'] as const)('%s reconciles only when an expanded group has its manifest', async (component) => {
    const reconcile = vi.fn().mockResolvedValue(null);
    registerLocalSoundCacheBridge({ getState: async () => empty, reconcileUserSounds: reconcile });
    await initLocalSoundCache();
    vi.spyOn(soundLibraryService, 'listLibraries').mockResolvedValue([lib]);
    vi.spyOn(soundLibraryService, 'getLibraryFiles').mockResolvedValue([]);
    vi.spyOn(useStore.getState(), 'fetchLibraries').mockResolvedValue(undefined);
    vi.spyOn(useStore.getState(), 'fetchCommunityFiles').mockResolvedValue([]);
    useStore.setState({ communityLibraries: [lib], communityFiles: files });
    const render = async () => {
      const element = component === 'tree' ? createElement(LibraryBrowseTree) : createElement(SoundLibraryPanel, panelProps);
      renderToStaticMarkup(element);
      const cleanups = hooks.effects.splice(0).map(({ run }) => run());
      await Promise.resolve();
      for (const cleanup of cleanups) if (typeof cleanup === 'function') cleanup();
    };
    await render();
    expect(reconcile).not.toHaveBeenCalled();
    hooks.expanded = component;
    useStore.setState({ communityFiles: {} });
    await render();
    expect(reconcile).not.toHaveBeenCalled();
    useStore.setState({ communityFiles: files });
    await render();
    expect(reconcile).toHaveBeenCalledTimes(1);
  });
});
