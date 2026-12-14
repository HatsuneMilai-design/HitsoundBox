/**
 * 库的身份与物理存储分开：Lasse 改为普通用户库后，既有音频继续保留在 sounds/。
 * 封面、版本快照仍在 community/<id>/，新普通库也始终使用自己的 community/<id>/。
 */
import { listAllKeys } from './r2';

export interface LibraryStorage {
  id: number;
  sound_storage?: string | null;
  is_system?: number | boolean;
  cover_image?: string | null;
  active_prefix?: string | null;
}

export const LEGACY_EXTRA_PREFIX = '__extra__/';
/** 旧封面继续可读；新封面不可变写入，再CAS切换当前指针。 */
export const LIBRARY_COVER_RE = /^cover(?:-[0-9a-f-]{36})?\.(jpe?g|png)$/i;

export function libraryLivePrefix(lib: LibraryStorage): string {
  // 指针只能由审核事务写入本库的不可变区域，备份中不合法的值不能越库。
  if (typeof lib.active_prefix === 'string' && new RegExp(`^community/${lib.id}/revisions/[0-9a-f-]{36}/$`, 'i').test(lib.active_prefix)) return lib.active_prefix;
  return lib.sound_storage === 'sounds' ? 'sounds/' : `community/${lib.id}/`;
}

export function isLibraryInternalPath(path: string): boolean {
  return /^(versions|revisions|_index)\//.test(path);
}

/** 只解析已验证的相对路径；普通库的同名 __extra__ 目录不能越库访问全局覆盖文件。 */
export function libraryFileKey(lib: LibraryStorage, path: string): string {
  if (((lib.sound_storage === 'sounds' && !lib.active_prefix) || lib.is_system) && path.startsWith(LEGACY_EXTRA_PREFIX)) {
    return `extra/${path.slice(LEGACY_EXTRA_PREFIX.length)}`;
  }
  return `${libraryLivePrefix(lib)}${path}`;
}

export interface LibraryLiveEntry {
  path: string;
  key: string;
}

/** 下载只收已登记的音频与当前封面，不扫描 R2 的历史版本或未登记对象。 */
export function registeredLibraryLiveEntries(lib: LibraryStorage, indexedPaths: Iterable<string>): LibraryLiveEntry[] {
  const entries = new Map<string, LibraryLiveEntry>();
  for (const path of indexedPaths) {
    // 备份恢复／旧索引也不能把历史快照或危险路径变成下载文件。
    if (!path || path.includes('\0') || path.includes('\\') || path.startsWith('/') || /^[a-zA-Z]:/.test(path)) continue;
    if (path.split('/').some(part => !part || part === '.' || part === '..') || isLibraryInternalPath(path)) continue;
    entries.set(path, { path, key: libraryFileKey(lib, path) });
  }
  if (lib.cover_image && LIBRARY_COVER_RE.test(lib.cover_image)) {
    const path = lib.cover_image;
    entries.set(path, { path, key: `community/${lib.id}/${path}` });
  }
  return [...entries.values()];
}

/** live 文件清单供版本快照与下载共用；旧 sounds/ 根只收库内已登记的路径。 */
export async function listLibraryLiveEntries(
  bucket: R2Bucket,
  lib: LibraryStorage,
  indexedPaths?: Iterable<string>,
): Promise<LibraryLiveEntry[]> {
  const prefix = libraryLivePrefix(lib);
  const entries = new Map<string, LibraryLiveEntry>();
  if (indexedPaths) {
    for (const path of indexedPaths) entries.set(path, { path, key: libraryFileKey(lib, path) });
  } else {
    for (const key of await listAllKeys(bucket, prefix)) {
      const path = key.slice(prefix.length);
      if (!isLibraryInternalPath(path)) entries.set(path, { path, key });
    }
  }
  if (lib.sound_storage === 'sounds') {
    const metaPrefix = `community/${lib.id}/`;
    for (const key of await listAllKeys(bucket, metaPrefix)) {
      const path = key.slice(metaPrefix.length);
      if (LIBRARY_COVER_RE.test(path)) entries.set(path, { path, key });
    }
  }
  return [...entries.values()];
}
