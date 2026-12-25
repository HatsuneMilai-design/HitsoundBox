import { useSyncExternalStore } from 'react';
import { Zip, ZipPassThrough } from 'fflate';
import { toast } from 'sonner';
import { apiSessionVersion, entryUrl, fetchLibraryDetail, fetchPublicUserApi } from '@/lib/api';
import { isOfflinePublicLibrary, reconcileAfterDownload } from '@/lib/localSoundCache';
import { OFFICIAL_STABLE_SOUNDS, STABLE_INDEX_PREFIX } from '@/lib/officialStable';
import { DRUM_LIBRARY_ROOT, loadBuiltinDrumsLibrary } from '@/lib/builtinDrums';
import { useStore } from '@/store';
import type { CommunityLibrary, SoundEntry } from '@/types';

export type UserSoundDownloadTarget =
  | { kind: 'official'; username: string }
  | { kind: 'site'; username: string; categoryPrefix?: string }
  | {
      kind: 'user';
      username: string;
      libraries: readonly CommunityLibrary[];
      osuId?: number;
      librariesTotal?: number;
    };

export interface UserSoundDownloadItem {
  url: string;
  relativePath: string;
  size: number;
  sha256?: string;
  visibility?: string;
  ownerId?: number;
}

export interface UserSoundFailedItem {
  relativePath: string;
  error: string;
  item: UserSoundDownloadItem;
}

export type UserSoundDownloadMode = 'zip' | 'desktop';

export type UserSoundDownloadPhase =
  | 'idle'
  | 'preparing'
  | 'downloading'
  | 'packaging'
  | 'done'
  | 'cancelled'
  | 'error';

export interface UserSoundDownloadState {
  activeKey: string | null;
  username: string;
  mode: UserSoundDownloadMode;
  phase: UserSoundDownloadPhase;
  total: number;
  completed: number;
  downloaded: number;
  skipped: number;
  failed: number;
  bytesDownloaded: number;
  currentPath: string;
  folderPath: string | null;
  error: string | null;
  failedItems: readonly UserSoundFailedItem[];
  librariesLoaded: number;
  librariesTotal: number;
}

export interface NativeUserSoundDownloadProgress {
  total: number;
  completed: number;
  downloaded: number;
  skipped: number;
  failed: number;
  currentPath: string;
  bytesDownloaded: number;
}

export interface NativeUserSoundDownloadResult {
  folderPath: string;
  total: number;
  downloaded: number;
  skipped: number;
  failed: number;
  cancelled: boolean;
  failedItems: { relativePath: string; error: string }[];
}

export interface NativeUserSoundDownloader {
  download(params: {
    downloadId: string;
    username: string;
    items: UserSoundDownloadItem[];
    signal: AbortSignal;
    onProgress: (progress: NativeUserSoundDownloadProgress) => void;
  }): Promise<NativeUserSoundDownloadResult>;
  openFolder(folderPath: string): Promise<void>;
}

const DOWNLOAD_CONCURRENCY = 6;
const METADATA_CONCURRENCY = 4;
const MAX_RETRIES = 2;
const PROFILE_LIBRARIES_PAGE_LIMIT = 200;
const PROFILE_LIBRARIES_MAX_EXTRA_PAGES = 50;
const RESERVED_WINDOWS_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);
const FORBIDDEN_CHARS = new Set(['<', '>', ':', '"', '/', '\\', '|', '?', '*']);

let nativeDownloader: NativeUserSoundDownloader | null = null;
let activeController: AbortController | null = null;
let activeJobId = 0;
let lastDownloadContext: {
  target: UserSoundDownloadTarget;
  filesByLibrary: Readonly<Record<number, readonly SoundEntry[]>>;
  allItems: UserSoundDownloadItem[];
} | null = null;

const INITIAL_STATE: UserSoundDownloadState = {
  activeKey: null,
  username: '',
  mode: 'zip',
  phase: 'idle',
  total: 0,
  completed: 0,
  downloaded: 0,
  skipped: 0,
  failed: 0,
  bytesDownloaded: 0,
  currentPath: '',
  folderPath: null,
  error: null,
  failedItems: [],
  librariesLoaded: 0,
  librariesTotal: 0,
};

let currentState: UserSoundDownloadState = INITIAL_STATE;
const listeners = new Set<() => void>();

function emitState(patch: Partial<UserSoundDownloadState>): void {
  currentState = { ...currentState, ...patch };
  for (const listener of listeners) {
    listener();
  }
}

export function getUserSoundDownloadState(): UserSoundDownloadState {
  return currentState;
}

export function subscribeUserSoundDownload(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUserSoundDownload(): UserSoundDownloadState {
  return useSyncExternalStore(
    subscribeUserSoundDownload,
    getUserSoundDownloadState,
    getUserSoundDownloadState,
  );
}

export function registerNativeUserSoundDownloader(handler: NativeUserSoundDownloader | null): void {
  nativeDownloader = handler;
}

export function isNativeUserSoundDownloadAvailable(): boolean {
  return nativeDownloader !== null;
}

export function sanitizeDownloadSegment(raw: string, fallback = 'untitled'): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const code = raw.charCodeAt(i);
    if (FORBIDDEN_CHARS.has(ch) || code < 0x20 || code === 0x7f) {
      out += '_';
    } else {
      out += ch;
    }
  }
  out = out.trim().replace(/\.+$/, '').trim();
  if (!out || out === '.' || out === '..') {
    out = fallback;
  }
  const stem = out.split('.')[0]?.trimEnd().toUpperCase() ?? '';
  if (RESERVED_WINDOWS_NAMES.has(stem)) {
    out = `_${out}`;
  }
  return out;
}

function sanitizeRelativeArchivePath(rawPath: string): string {
  const parts = rawPath
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
  if (parts.length === 0) return 'sound.wav';
  return parts
    .map((seg, index) => sanitizeDownloadSegment(seg, index === parts.length - 1 ? 'sound' : 'folder'))
    .join('/');
}

function foldCollisionKey(value: string): string {
  return value.normalize('NFC').toUpperCase().toLowerCase();
}

function deduplicateArchivePath(path: string, seenLower: Set<string>): string {
  const lower = foldCollisionKey(path);
  if (!seenLower.has(lower)) {
    seenLower.add(lower);
    return path;
  }
  const slash = path.lastIndexOf('/');
  const dir = slash >= 0 ? path.slice(0, slash + 1) : '';
  const file = slash >= 0 ? path.slice(slash + 1) : path;
  const dot = file.lastIndexOf('.');
  const stem = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot) : '';
  let n = 2;
  for (;;) {
    const candidate = `${dir}${stem} (${n})${ext}`;
    const candidateLower = foldCollisionKey(candidate);
    if (!seenLower.has(candidateLower)) {
      seenLower.add(candidateLower);
      return candidate;
    }
    n++;
  }
}

export function buildLibraryFolderNames(
  libraries: readonly Pick<CommunityLibrary, 'id' | 'library_name'>[],
): Map<number, string> {
  const counts = new Map<string, number>();
  const sanitized = new Map<number, string>();
  for (const lib of libraries) {
    const name = sanitizeDownloadSegment(lib.library_name, `library-${lib.id}`);
    sanitized.set(lib.id, name);
    const key = foldCollisionKey(name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const result = new Map<number, string>();
  for (const lib of libraries) {
    const base = sanitized.get(lib.id)!;
    const isDup = (counts.get(foldCollisionKey(base)) ?? 0) > 1;
    result.set(lib.id, isDup ? `${base} (#${lib.id})` : base);
  }
  return result;
}

export function buildSiteSoundDownloadPlan(
  sounds: readonly SoundEntry[],
  categoryPrefix?: string,
): UserSoundDownloadItem[] {
  const items: UserSoundDownloadItem[] = [];
  const seenPaths = new Set<string>();
  const prefix = categoryPrefix || DRUM_LIBRARY_ROOT;
  for (const s of sounds) {
    if (s.category !== prefix && !s.category.startsWith(`${prefix}/`)) continue;
    const subCategory = s.category === prefix ? '' : s.category.slice(prefix.length + 1);
    const rawRel = subCategory ? `${subCategory}/${s.name}` : s.name;
    const rel = deduplicateArchivePath(sanitizeRelativeArchivePath(rawRel), seenPaths);
    items.push({
      url: entryUrl(s),
      relativePath: rel,
      size: s.size,
      ...(s.sha256 ? { sha256: s.sha256 } : {}),
      visibility: 'public',
    });
  }
  return items;
}

export function buildUserSoundDownloadPlan(
  target: UserSoundDownloadTarget,
  filesByLibrary: Readonly<Record<number, readonly SoundEntry[]>>,
): UserSoundDownloadItem[] {
  const items: UserSoundDownloadItem[] = [];
  const seenPaths = new Set<string>();

  if (target.kind === 'official') {
    for (const s of OFFICIAL_STABLE_SOUNDS) {
      const rel = deduplicateArchivePath(sanitizeRelativeArchivePath(s.path), seenPaths);
      items.push({
        url: entryUrl(s),
        relativePath: rel,
        size: s.size,
        ...(s.sha256 ? { sha256: s.sha256 } : {}),
        visibility: 'public',
      });
    }
    return items;
  }

  if (target.kind === 'site') {
    return items;
  }

  const folderNames = buildLibraryFolderNames(target.libraries);
  for (const lib of target.libraries) {
    const libFolder = folderNames.get(lib.id) ?? sanitizeDownloadSegment(lib.library_name, `library-${lib.id}`);
    const entries: SoundEntry[] = [];
    if (lib.is_system) {
      const seenUrls = new Set<string>();
      for (const s of OFFICIAL_STABLE_SOUNDS) {
        seenUrls.add(entryUrl(s));
        entries.push(s);
      }
      for (const s of filesByLibrary[lib.id] ?? []) {
        if (s.path.startsWith(STABLE_INDEX_PREFIX)) continue;
        const normalized: SoundEntry = s.baseUrl ? s : { ...s, baseUrl: `/community/${lib.id}` };
        const url = entryUrl(normalized);
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);
        entries.push(normalized);
      }
    } else {
      for (const s of filesByLibrary[lib.id] ?? []) {
        entries.push(s.baseUrl ? s : { ...s, baseUrl: `/community/${lib.id}` });
      }
    }

    for (const s of entries) {
      const relInside = sanitizeRelativeArchivePath(
        s.path.startsWith(STABLE_INDEX_PREFIX) ? s.path.slice(STABLE_INDEX_PREFIX.length) : s.path,
      );
      const rel = deduplicateArchivePath(`${libFolder}/${relInside}`, seenPaths);
      items.push({
        url: entryUrl(s),
        relativePath: rel,
        size: s.size,
        ...(s.sha256 ? { sha256: s.sha256 } : {}),
        visibility: isOfflinePublicLibrary(lib) ? 'public' : 'private',
        ownerId: lib.owner_id,
      });
    }
  }
  return items;
}

function targetActiveKey(target: UserSoundDownloadTarget): string {
  if (target.kind === 'official') return 'official';
  if (target.kind === 'site') return target.categoryPrefix ? `site:${target.categoryPrefix}` : 'site';
  const ownerId = target.libraries[0]?.owner_id;
  return ownerId != null ? `user:${ownerId}` : `user:${target.username}`;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('已取消下载', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('已取消下载', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchSoundBytesWithRetry(url: string, signal: AbortSignal): Promise<Uint8Array> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (signal.aborted) throw new DOMException('已取消下载', 'AbortError');
    if (attempt > 0) {
      await waitAbortable(attempt === 1 ? 300 : 800, signal);
    }
    try {
      const res = await fetch(url, { credentials: 'same-origin', signal });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        if (res.status === 429 || res.status >= 500) {
          lastErr = err;
          continue;
        }
        throw err;
      }
      const buf = await res.arrayBuffer();
      return new Uint8Array(buf);
    } catch (err) {
      if (isAbortError(err) || signal.aborted) {
        throw new DOMException('已取消下载', 'AbortError');
      }
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? '下载失败'));
}

async function resolveAllUserTargetLibraries(
  target: Extract<UserSoundDownloadTarget, { kind: 'user' }>,
  signal: AbortSignal,
  session = apiSessionVersion(),
): Promise<readonly CommunityLibrary[]> {
  const allLibraries: CommunityLibrary[] = [...target.libraries];
  const seenIds = new Set(allLibraries.map((lib) => lib.id));
  let expectedTotal = Math.max(allLibraries.length, target.librariesTotal ?? allLibraries.length);
  if (target.osuId == null || expectedTotal <= allLibraries.length) {
    return allLibraries;
  }

  let offset = allLibraries.length;
  let reachedEnd = false;
  for (let page = 0; page < PROFILE_LIBRARIES_MAX_EXTRA_PAGES && allLibraries.length < expectedTotal; page++) {
    if (signal.aborted || apiSessionVersion() !== session) {
      throw new DOMException('已取消下载', 'AbortError');
    }
    const profile = await fetchPublicUserApi(target.osuId, {
      librariesOffset: offset,
      librariesLimit: PROFILE_LIBRARIES_PAGE_LIMIT,
      signal,
    });
    if (signal.aborted || apiSessionVersion() !== session) {
      throw new DOMException('已取消下载', 'AbortError');
    }
    const batch = profile.libraries ?? [];
    if (batch.length === 0) {
      reachedEnd = true;
      break;
    }
    let added = 0;
    for (const lib of batch) {
      if (seenIds.has(lib.id)) continue;
      seenIds.add(lib.id);
      allLibraries.push(lib);
      added++;
    }
    offset += batch.length;
    if (typeof profile.libraries_total === 'number' && Number.isFinite(profile.libraries_total)) {
      expectedTotal = Math.max(allLibraries.length, profile.libraries_total);
      emitState({ librariesTotal: expectedTotal });
    }
    if (added === 0 || batch.length < PROFILE_LIBRARIES_PAGE_LIMIT || offset >= expectedTotal) {
      reachedEnd = true;
      break;
    }
  }
  if (!reachedEnd && allLibraries.length < expectedTotal) {
    throw new Error('该用户的音效库数量过多，未能完整拉取全部音效库列表');
  }
  return allLibraries;
}

async function resolveLibraryFilesForTarget(
  target: UserSoundDownloadTarget,
  signal: AbortSignal,
  session = apiSessionVersion(),
): Promise<Record<number, readonly SoundEntry[]>> {
  if (target.kind === 'official' || target.kind === 'site') return {};
  const cached = useStore.getState().communityFiles;
  const result: Record<number, readonly SoundEntry[]> = {};
  const missing: CommunityLibrary[] = [];

  for (const lib of target.libraries) {
    if (cached[lib.id]) {
      result[lib.id] = cached[lib.id];
    } else if (!lib.is_system) {
      missing.push(lib);
    }
  }

  emitState({
    librariesTotal: target.libraries.length,
    librariesLoaded: target.libraries.length - missing.length,
  });

  if (missing.length === 0) return result;

  let cursor = 0;
  let loaded = target.libraries.length - missing.length;

  const worker = async () => {
    while (cursor < missing.length) {
      if (signal.aborted || apiSessionVersion() !== session) {
        throw new DOMException('已取消下载', 'AbortError');
      }
      const lib = missing[cursor++];
      const detail = await fetchLibraryDetail(lib.id);
      if (signal.aborted || apiSessionVersion() !== session) {
        throw new DOMException('已取消下载', 'AbortError');
      }
      const entries: SoundEntry[] = (detail.files ?? []).map((f) => ({
        name: f.filename,
        path: f.path,
        category: f.category,
        format: f.format,
        size: f.size,
        duration: f.duration ?? null,
        tags: f.tags,
        sha256: f.sha256,
        source: f.source,
        baseUrl: `/community/${lib.id}`,
      }));
      result[lib.id] = entries;
      if (apiSessionVersion() !== session) {
        throw new DOMException('已取消下载', 'AbortError');
      }
      useStore.setState((s) => ({
        communityFiles: { ...s.communityFiles, [lib.id]: entries },
      }));
      loaded++;
      emitState({ librariesLoaded: loaded });
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(METADATA_CONCURRENCY, missing.length) }, () => worker()),
  );
  if (signal.aborted || apiSessionVersion() !== session) {
    throw new DOMException('已取消下载', 'AbortError');
  }
  return result;
}

function triggerZipDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function runItems(
  jobId: number,
  username: string,
  activeKey: string,
  items: UserSoundDownloadItem[],
  controller: AbortController,
): Promise<void> {
  const signal = controller.signal;
  const mode: UserSoundDownloadMode = nativeDownloader ? 'desktop' : 'zip';

  emitState({
    activeKey,
    username,
    mode,
    phase: 'downloading',
    total: items.length,
    completed: 0,
    downloaded: 0,
    skipped: 0,
    failed: 0,
    bytesDownloaded: 0,
    currentPath: '',
    folderPath: null,
    error: null,
    failedItems: [],
  });

  if (nativeDownloader) {
    const downloadId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `usd-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const itemByPath = new Map(items.map((item) => [item.relativePath, item]));

    const res = await nativeDownloader.download({
      downloadId,
      username,
      items,
      signal,
      onProgress: (p) => {
        if (jobId !== activeJobId) return;
        emitState({
          total: p.total,
          completed: p.completed,
          downloaded: p.downloaded,
          skipped: p.skipped,
          failed: p.failed,
          currentPath: p.currentPath,
          bytesDownloaded: p.bytesDownloaded,
        });
      },
    });

    if (jobId !== activeJobId) return;
    const failedItems: UserSoundFailedItem[] = res.failedItems
      .map((f) => {
        const item = itemByPath.get(f.relativePath);
        return item ? { relativePath: f.relativePath, error: f.error, item } : null;
      })
      .filter((x): x is UserSoundFailedItem => x !== null);

    if (res.cancelled || signal.aborted) {
      emitState({
        phase: 'cancelled',
        folderPath: res.folderPath,
        downloaded: res.downloaded,
        skipped: res.skipped,
        failed: res.failed,
        failedItems,
      });
      toast.info('已取消下载');
      return;
    }

    if (res.downloaded === 0 && res.skipped === 0 && res.failed > 0) {
      const firstErr = failedItems[0]?.error ?? '全部文件下载失败';
      emitState({
        phase: 'error',
        folderPath: res.folderPath,
        downloaded: res.downloaded,
        skipped: res.skipped,
        failed: res.failed,
        error: firstErr,
        failedItems,
      });
      toast.error(`下载失败：${firstErr}`);
      return;
    }

    emitState({
      phase: 'done',
      completed: res.total,
      downloaded: res.downloaded,
      skipped: res.skipped,
      failed: res.failed,
      folderPath: res.folderPath,
      failedItems,
    });
    if (res.downloaded + res.skipped > 0 && lastDownloadContext) {
      void reconcileAfterDownload(
        lastDownloadContext.target,
        lastDownloadContext.filesByLibrary,
        lastDownloadContext.allItems,
      );
    }
    if (res.failed > 0) {
      toast.warning(`已保存到 Hitsound/${sanitizeDownloadSegment(username, 'user')}（${res.failed} 个文件失败）`);
    } else {
      toast.success(`已下载 ${username} 的全部音效到 Hitsound 文件夹`);
    }
    return;
  }

  // Web: concurrent fetch + fflate stored ZIP
  const chunks: BlobPart[] = [];
  let zipFailure: unknown = null;
  const zip = new Zip((err, chunk) => {
    if (err) {
      zipFailure ??= err;
      return;
    }
    if (chunk.length) chunks.push(chunk as BlobPart);
  });

  let cursor = 0;
  let completed = 0;
  let downloaded = 0;
  let failed = 0;
  let bytesDownloaded = 0;
  const failedItems: UserSoundFailedItem[] = [];

  const worker = async () => {
    while (cursor < items.length) {
      if (signal.aborted || zipFailure) return;
      const item = items[cursor++];
      try {
        const bytes = await fetchSoundBytesWithRetry(item.url, signal);
        if (signal.aborted || zipFailure) return;
        const entry = new ZipPassThrough(item.relativePath);
        zip.add(entry);
        entry.push(bytes, true);
        downloaded++;
        bytesDownloaded += bytes.byteLength;
      } catch (err) {
        if (isAbortError(err) || signal.aborted) return;
        failed++;
        failedItems.push({
          relativePath: item.relativePath,
          error: err instanceof Error ? err.message : String(err),
          item,
        });
      } finally {
        if (!signal.aborted) {
          completed++;
          if (jobId === activeJobId) {
            emitState({
              completed,
              downloaded,
              failed,
              bytesDownloaded,
              currentPath: item.relativePath,
            });
          }
        }
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, items.length) }, () => worker()),
  );

  if (jobId !== activeJobId) {
    zip.terminate();
    return;
  }

  if (signal.aborted) {
    zip.terminate();
    emitState({ phase: 'cancelled', failedItems });
    toast.info('已取消下载');
    return;
  }

  if (zipFailure) {
    zip.terminate();
    const msg = zipFailure instanceof Error ? zipFailure.message : String(zipFailure);
    emitState({ phase: 'error', error: msg, failedItems });
    toast.error(`打包失败：${msg}`);
    return;
  }

  if (downloaded === 0 && failed > 0) {
    zip.terminate();
    const firstErr = failedItems[0]?.error ?? '全部文件下载失败';
    emitState({ phase: 'error', error: firstErr, failedItems });
    toast.error(`下载失败：${firstErr}`);
    return;
  }

  emitState({ phase: 'packaging' });
  zip.end();
  if (zipFailure) {
    const msg = (zipFailure as unknown) instanceof Error ? (zipFailure as Error).message : String(zipFailure);
    emitState({ phase: 'error', error: msg, failedItems });
    toast.error(`打包失败：${msg}`);
    return;
  }

  const zipBlob = new Blob(chunks, { type: 'application/zip' });
  const zipName = `${sanitizeDownloadSegment(username, 'user')}-hitsounds.zip`;
  triggerZipDownload(zipBlob, zipName);

  emitState({ phase: 'done', completed: items.length, failedItems });
  if (failed > 0) {
    toast.warning(`已打包下载 ${username} 的音效（${failed} 个文件失败）`);
  } else {
    toast.success(`已打包下载 ${username} 的全部音效`);
  }
}

export async function startUserSoundDownload(target: UserSoundDownloadTarget): Promise<void> {
  if (
    currentState.phase === 'preparing' ||
    currentState.phase === 'downloading' ||
    currentState.phase === 'packaging'
  ) {
    toast.info('已有音效下载任务正在进行中');
    return;
  }

  const jobId = ++activeJobId;
  const session = apiSessionVersion();
  const controller = new AbortController();
  activeController = controller;
  const activeKey = targetActiveKey(target);
  const mode: UserSoundDownloadMode = nativeDownloader ? 'desktop' : 'zip';

  emitState({
    ...INITIAL_STATE,
    activeKey,
    username: target.username,
    mode,
    phase: 'preparing',
    librariesTotal:
      target.kind === 'user' ? Math.max(target.libraries.length, target.librariesTotal ?? target.libraries.length) : 1,
    librariesLoaded: target.kind === 'user' ? 0 : 1,
  });

  try {
    let filesByLibrary: Record<number, readonly SoundEntry[]> = {};
    let items: UserSoundDownloadItem[];
    let resolvedTarget: UserSoundDownloadTarget = target;
    if (target.kind === 'site') {
      const library = await loadBuiltinDrumsLibrary(controller.signal);
      if (jobId !== activeJobId || apiSessionVersion() !== session) return;
      if (controller.signal.aborted) {
        emitState({ phase: 'cancelled' });
        return;
      }
      items = buildSiteSoundDownloadPlan(library.sounds, target.categoryPrefix);
    } else {
      if (target.kind === 'user') {
        resolvedTarget = {
          ...target,
          libraries: await resolveAllUserTargetLibraries(target, controller.signal, session),
        };
        if (jobId !== activeJobId || apiSessionVersion() !== session) return;
        if (controller.signal.aborted) {
          emitState({ phase: 'cancelled' });
          return;
        }
      }
      filesByLibrary = await resolveLibraryFilesForTarget(resolvedTarget, controller.signal, session);
      if (jobId !== activeJobId || apiSessionVersion() !== session) return;
      if (controller.signal.aborted) {
        emitState({ phase: 'cancelled' });
        return;
      }
      items = buildUserSoundDownloadPlan(resolvedTarget, filesByLibrary);
    }
    if (items.length === 0) {
      emitState(INITIAL_STATE);
      toast.info('暂无可下载的音效');
      return;
    }

    lastDownloadContext = { target: resolvedTarget, filesByLibrary, allItems: items };
    await runItems(jobId, target.username, activeKey, items, controller);
  } catch (err) {
    if (jobId !== activeJobId || apiSessionVersion() !== session) return;
    if (isAbortError(err) || controller.signal.aborted) {
      emitState({ phase: 'cancelled' });
      toast.info('已取消下载');
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    emitState({ phase: 'error', error: msg });
    toast.error(`下载失败：${msg}`);
  } finally {
    if (activeController === controller) {
      activeController = null;
    }
  }
}

export async function retryFailedUserSoundDownload(): Promise<void> {
  if (
    currentState.phase === 'preparing' ||
    currentState.phase === 'downloading' ||
    currentState.phase === 'packaging'
  ) {
    return;
  }
  const items = currentState.failedItems.map((f) => f.item);
  if (items.length === 0 || !currentState.username) return;

  const jobId = ++activeJobId;
  const controller = new AbortController();
  activeController = controller;
  const activeKey = currentState.activeKey ?? `user:${currentState.username}`;

  try {
    await runItems(jobId, currentState.username, activeKey, items, controller);
  } catch (err) {
    if (jobId !== activeJobId) return;
    if (isAbortError(err) || controller.signal.aborted) {
      emitState({ phase: 'cancelled' });
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    emitState({ phase: 'error', error: msg });
    toast.error(`重试失败：${msg}`);
  } finally {
    if (activeController === controller) {
      activeController = null;
    }
  }
}

export function cancelUserSoundDownload(): void {
  activeController?.abort();
}

export function dismissUserSoundDownload(): void {
  if (
    currentState.phase === 'preparing' ||
    currentState.phase === 'downloading' ||
    currentState.phase === 'packaging'
  ) {
    return;
  }
  lastDownloadContext = null;
  currentState = INITIAL_STATE;
  for (const listener of listeners) {
    listener();
  }
}

function resetUserSoundDownloadOnIdentityChange(): void {
  activeController?.abort();
  activeController = null;
  activeJobId++;
  lastDownloadContext = null;
  if (currentState !== INITIAL_STATE) {
    currentState = INITIAL_STATE;
    for (const listener of listeners) {
      listener();
    }
  }
}

if (typeof useStore.subscribe === 'function') {
  useStore.subscribe((state, previous) => {
    const identity = (u: { id: number; role?: string; status?: string } | null) =>
      u ? `${u.id}:${u.role ?? ''}:${u.status ?? ''}` : '';
    if (identity(state.user) !== identity(previous.user)) {
      resetUserSoundDownloadOnIdentityChange();
    }
  });
}

export async function openDownloadedUserSoundFolder(): Promise<void> {
  if (!nativeDownloader || !currentState.folderPath) return;
  try {
    await nativeDownloader.openFolder(currentState.folderPath);
  } catch (err) {
    toast.error(`打开文件夹失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

export function resetUserSoundDownloadForTests(): void {
  activeController?.abort();
  activeController = null;
  activeJobId++;
  nativeDownloader = null;
  lastDownloadContext = null;
  currentState = INITIAL_STATE;
  listeners.clear();
}
