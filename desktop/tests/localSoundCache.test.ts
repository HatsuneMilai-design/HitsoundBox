import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocalSoundCacheState, ReconcileLocalUserSoundsResult } from '@/desktop/tauriApi';
import {
  getLocalCachedUserInfo,
  getLocalSoundCacheSnapshot,
  hydrateAllowedCatalogs,
  initLocalSoundCache,
  reconcileAfterDownload,
  reconcileUserFolderIfPresent,
  registerLocalSoundCacheBridge,
  subscribeLocalSoundCache,
  resetLocalSoundCacheForTests,
} from '@/lib/localSoundCache';
import {
  registerNativeUserSoundDownloader,
  resetUserSoundDownloadForTests,
  startUserSoundDownload,
} from '@/lib/userSoundDownload';
import { useStore } from '@/store';
import type { CommunityLibrary, SoundEntry, User } from '@/types';

const makeLib = (id: number, ownerId: number, name: string, visibility: 'public' | 'private' = 'public'): CommunityLibrary => ({
  id,
  owner_id: ownerId,
  library_name: name,
  cover_image: '',
  tags: '',
  visibility,
  file_count: 1,
  version: '1.0',
  is_system: 0,
  created_at: '2026-11-28T00:00:00Z',
});

const makeSound = (path: string, libId: number): SoundEntry => ({
  name: path.split('/').pop() ?? path,
  path,
  category: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '',
  format: 'wav',
  size: 128,
  duration: 0.4,
  baseUrl: `/community/${libId}`,
});

afterEach(() => {
  resetLocalSoundCacheForTests();
  resetUserSoundDownloadForTests();
  useStore.setState({
    user: null,
    communityLibraries: [],
    communityFiles: {},
    communityLibrariesStatus: 'idle',
    communityLibrariesError: null,
  });
  vi.restoreAllMocks();
});

describe('localSoundCache', () => {
  const lib = makeLib(7, 42, 'First');
  const group = { id: 42, username: 'Alice', avatar: '', osuId: null, count: 2, libraries: [lib] };
  const entry = makeSound('one.wav', 7);
  const catalog = {
    userKey: 'user:42', username: 'Alice', folderName: 'Alice', updatedAt: 1,
    matchedFiles: 1, libraries: [lib], filesByLibrary: { '7': [entry] },
  };
  const disk = { existingFolders: ['Alice'], totalIndexedUrls: 1, cachedUsers: { 'user:42': catalog } };
  const empty = { existingFolders: ['Alice'], totalIndexedUrls: 0, cachedUsers: {} };
  const result = { userKey: 'user:42', folderName: 'Alice', matchedFiles: 1, totalItems: 2, catalog };
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
  }

  it('discards out-of-order initial snapshots before publishing or hydrating', async () => {
    const first = deferred<LocalSoundCacheState>();
    const getState = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(empty);
    registerLocalSoundCacheBridge({ getState, reconcileUserSounds: vi.fn() });
    const previous = initLocalSoundCache();
    await initLocalSoundCache();
    first.resolve(disk);
    await previous;
    expect(getLocalSoundCacheSnapshot().cachedUsers).toEqual({});
    expect(useStore.getState().communityFiles[7]).toBeUndefined();
  });

  it('reconciles partial coverage once per sorted library set and count and honors force', async () => {
    const second = makeLib(8, 42, 'Second');
    useStore.setState({ communityFiles: { 7: [entry], 8: [makeSound('two.wav', 8)] } });
    const reconcile = vi.fn().mockResolvedValue(result);
    registerLocalSoundCacheBridge({ getState: async () => disk, reconcileUserSounds: reconcile });
    await initLocalSoundCache();
    expect(getLocalCachedUserInfo(42, 'Alice', undefined, 2).partial).toBe(true);
    expect(getLocalCachedUserInfo(42, 'Alice').partial).toBe(false);
    await reconcileUserFolderIfPresent({ ...group, count: 1 });
    expect(reconcile).toHaveBeenCalledTimes(0);
    await reconcileUserFolderIfPresent(group);
    await reconcileUserFolderIfPresent(group);
    expect(reconcile).toHaveBeenCalledTimes(1);
    await reconcileUserFolderIfPresent({ ...group, libraries: [lib, second], count: 1 });
    await reconcileUserFolderIfPresent({ ...group, libraries: [second, lib], count: 1 });
    expect(reconcile).toHaveBeenCalledTimes(2);
    await reconcileUserFolderIfPresent(group, { force: true });
    expect(reconcile).toHaveBeenCalledTimes(3);
  });

  it('publishes a pending key once across duplicate callers, including zero disk hits', async () => {
    const pending = deferred<ReconcileLocalUserSoundsResult>();
    const reconcile = vi.fn(() => pending.promise);
    useStore.setState({ communityFiles: { 7: [entry] } });
    registerLocalSoundCacheBridge({ getState: async () => empty, reconcileUserSounds: reconcile });
    await initLocalSoundCache();
    const states: boolean[] = [];
    subscribeLocalSoundCache(() => states.push(getLocalCachedUserInfo(42, 'Alice').reconciling));
    const first = reconcileUserFolderIfPresent(group);
    const duplicate = reconcileUserFolderIfPresent(group);
    expect(getLocalSoundCacheSnapshot().reconcilingKeys).toEqual(new Set(['user:42']));
    pending.resolve({ ...result, matchedFiles: 0, catalog: null });
    await Promise.all([first, duplicate]);
    await reconcileUserFolderIfPresent(group);
    expect(states[0]).toBe(true);
    expect(states.at(-1)).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('allows expansion after metadata arrives and avoids replacing catalogs with incomplete manifests', async () => {
    const second = makeLib(8, 42, 'Second');
    const both = { ...group, libraries: [lib, second] };
    const reconcile = vi.fn().mockResolvedValue(result);
    registerLocalSoundCacheBridge({ getState: async () => empty, reconcileUserSounds: reconcile });
    await initLocalSoundCache();
    await reconcileUserFolderIfPresent(both);
    useStore.setState({ communityFiles: { 7: [entry] } });
    await reconcileUserFolderIfPresent(both);
    expect(reconcile).not.toHaveBeenCalled();
    useStore.setState({ communityFiles: { 7: [entry], 8: [makeSound('two.wav', 8)] } });
    await reconcileUserFolderIfPresent(both);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile.mock.calls[0][0].items).toHaveLength(2);
  });

  it('serializes a changed coverage request that arrives during a scan', async () => {
    const pending = deferred<ReconcileLocalUserSoundsResult>();
    const reconcile = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(result);
    registerLocalSoundCacheBridge({ getState: async () => empty, reconcileUserSounds: reconcile });
    useStore.setState({ communityFiles: { 7: [entry], 8: [makeSound('two.wav', 8)] } });
    await initLocalSoundCache();
    const first = reconcileUserFolderIfPresent(group);
    const changed = reconcileUserFolderIfPresent({ ...group, libraries: [lib, makeLib(8, 42, 'Second')] });
    pending.resolve(result);
    await Promise.all([first, changed]);
    expect(reconcile).toHaveBeenCalledTimes(2);
    expect(reconcile.mock.calls[1][0].items).toHaveLength(2);
  });

  it('isolates pending scans and their cleanup from the next account snapshot', async () => {
    const previous = deferred<ReconcileLocalUserSoundsResult>();
    const current = deferred<ReconcileLocalUserSoundsResult>();
    const reconcile = vi.fn().mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise);
    registerLocalSoundCacheBridge({ getState: async () => empty, reconcileUserSounds: reconcile });
    useStore.setState({ communityFiles: { 7: [entry] } });
    await initLocalSoundCache();
    const oldScan = reconcileUserFolderIfPresent(group);
    await vi.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
    await initLocalSoundCache();
    const newScan = reconcileUserFolderIfPresent(group);
    previous.resolve(result);
    await oldScan;
    expect(getLocalSoundCacheSnapshot().cachedUsers).toEqual({});
    current.resolve({ ...result, matchedFiles: 0, catalog: null });
    await newScan;
    expect(reconcile).toHaveBeenCalledTimes(2);
  });

  it('does not publish a late download reconciliation after reinitialization', async () => {
    const pending = deferred<ReconcileLocalUserSoundsResult>();
    const reconcile = vi.fn(() => pending.promise);
    registerLocalSoundCacheBridge({ getState: async () => empty, reconcileUserSounds: reconcile });
    await initLocalSoundCache();
    const write = reconcileAfterDownload({ kind: 'user', username: 'Alice', libraries: [lib] },
      { 7: [entry] }, [{ url: '/community/7/one.wav', relativePath: 'First/one.wav', size: 128 }]);
    await vi.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
    await initLocalSoundCache();
    pending.resolve(result);
    await write;
    expect(getLocalSoundCacheSnapshot().cachedUsers).toEqual({});
  });

  it('orders native writes across a session switch even if the old scan is slow', async () => {
    const oldWrite = deferred<ReconcileLocalUserSoundsResult>();
    const reconcile = vi.fn().mockReturnValueOnce(oldWrite.promise).mockResolvedValue(result);
    registerLocalSoundCacheBridge({ getState: async () => empty, reconcileUserSounds: reconcile });
    useStore.setState({ communityFiles: { 7: [entry] } });
    await initLocalSoundCache();
    const oldScan = reconcileUserFolderIfPresent(group);
    await vi.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
    await initLocalSoundCache();
    const newWrite = reconcileAfterDownload({ kind: 'user', username: 'Alice', libraries: [lib] },
      { 7: [entry] }, [{ url: '/community/7/one.wav', relativePath: 'First/one.wav', size: 128 }]);
    try {
      await Promise.resolve();
      expect(reconcile).toHaveBeenCalledTimes(1);
    } finally {
      oldWrite.resolve(result);
      await Promise.all([oldScan, newWrite]);
    }
    expect(reconcile).toHaveBeenCalledTimes(2);
  });

  it('ignores a private download from a signed-out account even if completion starts a new write', async () => {
    const privateLib = makeLib(7, 42, 'Private', 'private');
    const reconcile = vi.fn().mockResolvedValue(result);
    registerLocalSoundCacheBridge({ getState: async () => empty, reconcileUserSounds: reconcile });
    useStore.setState({ user: { id: 42 } as User });
    await initLocalSoundCache();
    useStore.setState({ user: null });
    await initLocalSoundCache();
    await reconcileAfterDownload({ kind: 'user', username: 'Alice', libraries: [privateLib] },
      { 7: [entry] }, [{ url: '/community/7/one.wav', relativePath: 'Private/one.wav', size: 128 }]);
    expect(reconcile).not.toHaveBeenCalled();
    expect(getLocalSoundCacheSnapshot().cachedUsers).toEqual({});
  });

  it('refreshes an undersized hydrated manifest when the library grows', async () => {
    const entries = [entry, makeSound('two.wav', 7)];
    const store = useStore.getState();
    const refresh = vi.fn(async () => entries);
    const reconcile = vi.fn().mockResolvedValue(result);
    registerLocalSoundCacheBridge({ getState: async () => disk, reconcileUserSounds: reconcile });
    await initLocalSoundCache();
    useStore.setState({ silentRefreshCommunityFiles: refresh });
    try {
      await reconcileUserFolderIfPresent({ ...group, libraries: [{ ...lib, file_count: 2 }] },
        { fetchMissingMetadata: true });
      expect(refresh).toHaveBeenCalledWith(7);
      expect(reconcile.mock.calls[0][0].items).toHaveLength(2);
    } finally {
      useStore.setState({ silentRefreshCommunityFiles: store.silentRefreshCommunityFiles });
    }
  });
  it('hydrates public catalogs into store so fetchCommunityFiles skips network and supports offline fallback', async () => {
    const publicLib = makeLib(101, 10, 'AlicePack', 'public');
    const privateLib = makeLib(102, 20, 'BobSecret', 'private');
    const aliceEntry = makeSound('Normal/hitnormal.wav', 101);
    const bobEntry = makeSound('Soft/hitclap.wav', 102);

    registerLocalSoundCacheBridge({
      getState: async () => ({
        existingFolders: ['Alice', 'Bob'],
        totalIndexedUrls: 2,
        cachedUsers: {
          'user:10': {
            userKey: 'user:10',
            username: 'Alice',
            folderName: 'Alice',
            updatedAt: 1000,
            matchedFiles: 1,
            libraries: [publicLib],
            filesByLibrary: { '101': [aliceEntry] },
          },
          'user:20': {
            userKey: 'user:20',
            username: 'Bob',
            folderName: 'Bob',
            updatedAt: 1000,
            matchedFiles: 1,
            libraries: [privateLib],
            filesByLibrary: { '102': [bobEntry] },
          },
        },
      }),
      reconcileUserSounds: vi.fn(async () => null),
    });

    await initLocalSoundCache();

    // Public catalog is hydrated; other user's private catalog is isolated
    expect(useStore.getState().communityFiles[101]).toEqual([aliceEntry]);
    expect(useStore.getState().communityFiles[102]).toBeUndefined();

    // fetchCommunityFiles(101) returns cached list without calling fetch
    const fetchSpy = vi.fn(() => Promise.reject(new Error('offline')));
    vi.stubGlobal('fetch', fetchSpy);
    const files = await useStore.getState().fetchCommunityFiles(101);
    expect(files).toEqual([aliceEntry]);
    expect(fetchSpy).not.toHaveBeenCalled();

    // fetchLibraries offline falls back to cached public libraries
    await useStore.getState().fetchLibraries();
    expect(useStore.getState().communityLibrariesStatus).toBe('ready');
    expect(useStore.getState().communityLibraries.map((l) => l.id)).toEqual([101]);

    // Switching to user 20 exposes user 20's own cached private library
    hydrateAllowedCatalogs(20);
    expect(useStore.getState().communityFiles[102]).toEqual([bobEntry]);
  });

  it('reconciles pre-existing user folders without re-downloading and updates badge state', async () => {
    const lib = makeLib(301, 30, 'LegacyPack', 'public');
    const entry = makeSound('Kick/kick.wav', 301);
    useStore.setState({ communityFiles: { 301: [entry] } });

    const reconcileMock = vi.fn(async (params) => ({
      userKey: params.userKey,
      folderName: 'LegacyUser',
      matchedFiles: 1,
      totalItems: params.items.length,
      catalog: {
        userKey: params.userKey,
        username: params.username,
        folderName: 'LegacyUser',
        updatedAt: 2000,
        matchedFiles: 1,
        libraries: params.libraries,
        filesByLibrary: params.filesByLibrary,
      },
    }));

    registerLocalSoundCacheBridge({
      getState: async () => ({
        existingFolders: ['LegacyUser'],
        cachedUsers: {},
        totalIndexedUrls: 0,
      }),
      reconcileUserSounds: reconcileMock,
    });

    await initLocalSoundCache();
    expect(getLocalCachedUserInfo(30, 'LegacyUser')).toEqual({
      cached: false,
      reconciling: false,
      partial: false,
      matchedFiles: 0,
      folderExists: true,
    });

    await reconcileUserFolderIfPresent({
      id: 30,
      username: 'LegacyUser',
      osuId: null,
      avatar: '',
      count: 1,
      libraries: [lib],
    });

    expect(reconcileMock).toHaveBeenCalledTimes(1);
    expect(getLocalCachedUserInfo(30, 'LegacyUser')).toEqual({
      cached: true,
      reconciling: false,
      partial: false,
      matchedFiles: 1,
      folderExists: true,
    });
  });

  it('triggers catalog reconciliation automatically after native user sound download', async () => {
    const lib = makeLib(401, 40, 'FreshPack', 'public');
    const entry = makeSound('hit.wav', 401);
    useStore.setState({ communityFiles: { 401: [entry] } });

    const reconcileMock = vi.fn(async (params) => ({
      userKey: params.userKey,
      folderName: 'FreshUser',
      matchedFiles: 1,
      totalItems: params.items.length,
      catalog: {
        userKey: params.userKey,
        username: params.username,
        folderName: 'FreshUser',
        updatedAt: 3000,
        matchedFiles: 1,
        libraries: params.libraries,
        filesByLibrary: params.filesByLibrary,
      },
    }));

    registerLocalSoundCacheBridge({
      getState: async () => ({ existingFolders: [], cachedUsers: {}, totalIndexedUrls: 0 }),
      reconcileUserSounds: reconcileMock,
    });
    registerNativeUserSoundDownloader({
      download: async () => ({
        folderPath: 'C:/App/Hitsound/FreshUser',
        total: 1,
        downloaded: 1,
        skipped: 0,
        failed: 0,
        cancelled: false,
        failedItems: [],
      }),
      openFolder: async () => {},
    });

    await startUserSoundDownload({ kind: 'user', username: 'FreshUser', libraries: [lib] });
    await Promise.resolve();

    expect(reconcileMock).toHaveBeenCalledTimes(1);
    expect(getLocalSoundCacheSnapshot().cachedUsers['user:40']?.matchedFiles).toBe(1);
  });
});
