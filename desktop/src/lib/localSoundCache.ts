import { useSyncExternalStore } from 'react';
import type {
  CachedUserCatalog,
  LocalSoundCacheState,
  ReconcileLocalUserSoundsParams,
  ReconcileLocalUserSoundsResult,
} from '@/desktop/tauriApi';
import type { UserLibraryGroup } from '@/lib/sounds/userLibraryTree';
import {
  buildUserSoundDownloadPlan,
  sanitizeDownloadSegment,
  type UserSoundDownloadItem,
  type UserSoundDownloadTarget,
} from '@/lib/userSoundDownload';
import { registerOfflineLibrariesProvider, useStore } from '@/store';
import type { CommunityLibrary, SoundEntry } from '@/types';

export interface LocalSoundCacheBridge {
  getState(): Promise<LocalSoundCacheState | null>;
  reconcileUserSounds(params: ReconcileLocalUserSoundsParams): Promise<ReconcileLocalUserSoundsResult | null>;
}

export interface LocalSoundCacheSnapshot {
  initialized: boolean;
  existingFolders: readonly string[];
  existingFolderSet: ReadonlySet<string>;
  cachedUsers: Readonly<Record<string, CachedUserCatalog>>;
  reconcilingKeys: ReadonlySet<string>;
}

const INITIAL_SNAPSHOT: LocalSoundCacheSnapshot = {
  initialized: false,
  existingFolders: [],
  existingFolderSet: new Set(),
  cachedUsers: {},
  reconcilingKeys: new Set(),
};

let snapshot: LocalSoundCacheSnapshot = INITIAL_SNAPSHOT;
let bridge: LocalSoundCacheBridge | null = null;
const listeners = new Set<() => void>();
const reconciledKeys = new Map<string, string>();
let generation = 0;
const inflightReconciles = new Map<string, {
  coverageKey: string;
  fetchMissing: boolean;
  promise: Promise<void>;
}>();
// Native index writes already dispatched can outlive their frontend session.
const nativeWrites = new Map<string, Promise<ReconcileLocalUserSoundsResult | null>>();

function reconcileNative(params: ReconcileLocalUserSoundsParams, run: number) {
  const dispatch = () => {
    const currentUserId = useStore.getState().user?.id ?? null;
    if (!bridge || run !== generation || !params.libraries.every((lib) => isLibraryAllowedForUser(lib, currentUserId))) {
      return Promise.resolve(null);
    }
    return bridge.reconcileUserSounds(params);
  };
  const previous = nativeWrites.get(params.userKey);
  const write = previous ? previous.then(dispatch, dispatch) : dispatch();
  nativeWrites.set(params.userKey, write);
  const release = () => {
    if (nativeWrites.get(params.userKey) === write) nativeWrites.delete(params.userKey);
  };
  void write.then(release, release);
  return write;
}

function emit(next: Partial<LocalSoundCacheSnapshot>): void {
  const existingFolders = next.existingFolders ?? snapshot.existingFolders;
  const existingFolderSet =
    next.existingFolders !== undefined
      ? new Set(existingFolders.map((f) => f.toLowerCase()))
      : snapshot.existingFolderSet;
  snapshot = {
    ...snapshot,
    ...next,
    existingFolders,
    existingFolderSet,
  };
  for (const listener of listeners) {
    listener();
  }
}

export function getLocalSoundCacheSnapshot(): LocalSoundCacheSnapshot {
  return snapshot;
}

export function subscribeLocalSoundCache(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLocalSoundCache(): LocalSoundCacheSnapshot {
  return useSyncExternalStore(
    subscribeLocalSoundCache,
    getLocalSoundCacheSnapshot,
    getLocalSoundCacheSnapshot,
  );
}

// Cache entries without review evidence are owner-only, including pre-upgrade catalogs.
export function isOfflinePublicLibrary(lib: CommunityLibrary): boolean {
  return lib.visibility === 'public' && lib.status === 'visible' &&
    (lib.is_system === 1 || lib.verification_status === 'approved' || lib.verification_status === 'verified');
}

export function isLibraryAllowedForUser(lib: CommunityLibrary, currentUserId: number | null): boolean {
  return isOfflinePublicLibrary(lib) || (currentUserId !== null && lib.owner_id === currentUserId);
}

export function hydrateAllowedCatalogs(currentUserId: number | null): void {
  const filesToHydrate: Record<number, SoundEntry[]> = {};
  for (const catalog of Object.values(snapshot.cachedUsers)) {
    for (const lib of catalog.libraries) {
      if (!isLibraryAllowedForUser(lib, currentUserId)) continue;
      const files = catalog.filesByLibrary[String(lib.id)];
      if (files) {
        filesToHydrate[lib.id] = files;
      }
    }
  }
  if (Object.keys(filesToHydrate).length > 0) {
    useStore.getState().hydrateCachedCommunityFiles(filesToHydrate);
  }
}

export function getOfflineFallbackLibraries(currentUserId: number | null): CommunityLibrary[] {
  const byId = new Map<number, CommunityLibrary>();
  for (const catalog of Object.values(snapshot.cachedUsers)) {
    for (const lib of catalog.libraries) {
      if (!isLibraryAllowedForUser(lib, currentUserId)) continue;
      if (!byId.has(lib.id)) {
        byId.set(lib.id, lib);
      }
    }
  }
  return Array.from(byId.values());
}

export function registerLocalSoundCacheBridge(nextBridge: LocalSoundCacheBridge | null): void {
  if (nextBridge !== bridge) resetSession();
  bridge = nextBridge;
  registerOfflineLibrariesProvider(nextBridge ? getOfflineFallbackLibraries : null);
}

function resetSession(): void {
  generation++;
  reconciledKeys.clear();
  inflightReconciles.clear();
  emit(INITIAL_SNAPSHOT);
}

export async function initLocalSoundCache(): Promise<void> {
  if (!bridge) return;
  resetSession();
  const run = generation;
  try {
    const state = await bridge.getState();
    if (!state || run !== generation) return;
    emit({
      initialized: true,
      existingFolders: state.existingFolders,
      cachedUsers: state.cachedUsers,
    });
    const currentUserId = useStore.getState().user?.id ?? null;
    hydrateAllowedCatalogs(currentUserId);
  } catch {
    /* ignore cache init errors */
  }
}

export function getLocalCachedUserInfo(
  userId: number,
  username: string,
  state: LocalSoundCacheSnapshot = snapshot,
  expectedFiles?: number,
) {
  const catalog = state.cachedUsers[`user:${userId}`];
  const safeFolder = sanitizeDownloadSegment(username, 'user').toLowerCase();
  const folderExists =
    state.existingFolderSet.has(safeFolder) ||
    Boolean(catalog?.folderName && state.existingFolderSet.has(catalog.folderName.toLowerCase()));
  const cached = Boolean(catalog && catalog.matchedFiles > 0 && folderExists);
  const matchedFiles = cached ? catalog.matchedFiles : 0;
  return {
    cached, matchedFiles, folderExists,
    reconciling: state.reconcilingKeys.has(`user:${userId}`),
    partial: cached && typeof expectedFiles === 'number' && expectedFiles > 0 && matchedFiles < expectedFiles,
  };
}

export function localSoundCacheBadge(
  info: ReturnType<typeof getLocalCachedUserInfo>, expectedCount: number, syncHint = '',
): { color: string; title: string; icon: 'check' | 'alert' | 'loading' } {
  if (info.partial) return {
    color: 'text-amber-400/85',
    title: `已缓存 ${info.matchedFiles}/${expectedCount} 个本地音效（其余走网络）${syncHint}`,
    icon: 'alert',
  };
  if (info.cached) return {
    color: 'text-emerald-400/85',
    title: `已缓存 ${info.matchedFiles} 个本地音效（本地直出）${syncHint}`,
    icon: 'check',
  };
  return info.reconciling
    ? { color: 'text-zinc-400/85', title: '正在识别本地 Hitsound 索引…', icon: 'loading' }
    : { color: 'text-amber-400/75', title: '本地 Hitsound 目录未匹配到索引，请点击同步更新', icon: 'alert' };
}

function publishReconcileResult(res: ReconcileLocalUserSoundsResult): void {
  const cachedUsers = { ...snapshot.cachedUsers };
  if (res.catalog) cachedUsers[res.userKey] = res.catalog;
  else delete cachedUsers[res.userKey];
  const addFolder = res.matchedFiles > 0 && !snapshot.existingFolderSet.has(res.folderName.toLowerCase());
  emit(addFolder ? { cachedUsers, existingFolders: [...snapshot.existingFolders, res.folderName] } : { cachedUsers });
}

function librarySignature(lib: CommunityLibrary) {
  return JSON.stringify([lib.id, lib.owner_id, lib.visibility, lib.status, lib.verification_status, lib.is_system, lib.version]);
}

export async function reconcileUserFolderIfPresent(
  userGroup: UserLibraryGroup,
  options: { fetchMissingMetadata?: boolean; force?: boolean } = {},
): Promise<void> {
  if (!bridge) return;
  const userKey = `user:${userGroup.id}`;
  const libraryIds = userGroup.libraries.map(librarySignature).sort();
  const coverageKey = `${userKey}:${libraryIds.join(',')}:${userGroup.count}`;
  const run = generation;
  const fetchMissing = options.fetchMissingMetadata === true;
  const pending = inflightReconciles.get(userKey);
  if (pending) {
    if (pending.coverageKey === coverageKey && (!fetchMissing || pending.fetchMissing) && !options.force) {
      return pending.promise;
    }
    await pending.promise.catch(() => {});
    if (generation === run) return reconcileUserFolderIfPresent(userGroup, options);
    return;
  }
  if (!options.force) {
    if (!getLocalCachedUserInfo(userGroup.id, userGroup.username).folderExists || reconciledKeys.get(userKey) === coverageKey) return;
    const catalog = snapshot.cachedUsers[userKey];
    if (catalog?.matchedFiles > 0 && (userGroup.count <= 0 || catalog.matchedFiles >= userGroup.count)) {
      const covered = new Set(catalog.libraries.map(librarySignature));
      if (libraryIds.length === covered.size && libraryIds.every((id) => covered.has(id))) return;
    }
  }

  // Install the pending promise before notifying subscribers or taking any early return.
  const task = Promise.resolve().then(async () => {
    const store = useStore.getState();
    const filesByLibrary: Record<number, SoundEntry[]> = {};
    for (const lib of userGroup.libraries) {
      if (run !== generation) return;
      let entries = store.communityFiles[lib.id];
      const cachedLibrary = snapshot.cachedUsers[userKey]?.libraries.find(old => old.id === lib.id);
      if (cachedLibrary && cachedLibrary.version !== lib.version) {
        // Only a successful fetch may attach a new version to a cached manifest.
        if (!fetchMissing) return;
        entries = await store.refreshCommunityFiles(lib.id);
      } else if (fetchMissing && !entries) {
        entries = await store.fetchCommunityFiles(lib.id);
      } else if (fetchMissing && entries.length < (lib.file_count ?? 0)) {
        entries = await store.silentRefreshCommunityFiles(lib.id);
      }
      // Native reconciliation replaces this user's index. An incomplete manifest must wait.
      if (!entries || entries.length < (lib.file_count ?? 0)) return;
      filesByLibrary[lib.id] = entries;
    }

    const target: UserSoundDownloadTarget = {
      kind: 'user',
      username: userGroup.username,
      libraries: userGroup.libraries,
    };
    const items = buildUserSoundDownloadPlan(target, filesByLibrary);
    if (items.length === 0 || run !== generation) return;

    const res = await reconcileNative({
      userKey,
      username: userGroup.username,
      libraries: [...userGroup.libraries],
      filesByLibrary,
      items,
    }, run);
    if (!res || run !== generation) return;
    reconciledKeys.set(userKey, coverageKey);
    publishReconcileResult(res);
    hydrateAllowedCatalogs(useStore.getState().user?.id ?? null);
  }).finally(() => {
    if (run === generation) {
      inflightReconciles.delete(userKey);
      emit({ reconcilingKeys: new Set(inflightReconciles.keys()) });
    }
  });

  inflightReconciles.set(userKey, { coverageKey, fetchMissing, promise: task });
  emit({ reconcilingKeys: new Set(inflightReconciles.keys()) });
  return task;
}

export async function reconcileAfterDownload(
  target: UserSoundDownloadTarget,
  filesByLibrary: Readonly<Record<number, readonly SoundEntry[]>>,
  items: UserSoundDownloadItem[],
): Promise<void> {
  if (!bridge || target.kind !== 'user' || items.length === 0) return;
  const ownerId = target.libraries[0]?.owner_id;
  if (ownerId == null) return;
  const userKey = `user:${ownerId}`;
  const run = generation;
  const serializedFiles: Record<string, SoundEntry[]> = {};
  for (const lib of target.libraries) {
    const entries = filesByLibrary[lib.id];
    if (entries) {
      serializedFiles[String(lib.id)] = [...entries];
    }
  }
  try {
    const res = await reconcileNative({
      userKey,
      username: target.username,
      libraries: [...target.libraries],
      filesByLibrary: serializedFiles,
      items,
    }, run);
    if (res && run === generation) {
      reconciledKeys.delete(userKey);
      publishReconcileResult(res);
    }
  } catch {
    /* ignore post-download catalog save failure */
  }
}

export function resetLocalSoundCacheForTests(): void {
  generation++;
  bridge = null;
  registerOfflineLibrariesProvider(null);
  snapshot = INITIAL_SNAPSHOT;
  reconciledKeys.clear();
  inflightReconciles.clear();
  nativeWrites.clear();
  listeners.clear();
}
