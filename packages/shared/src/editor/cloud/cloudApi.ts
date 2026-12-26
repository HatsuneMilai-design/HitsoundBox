import { CLOUD_MAX_BLOB_BYTES } from './cloudManifestPolicy';

// 编辑器云端保存的接口客户端（2026-10-08；后端 cloud/src/editorSaves.ts）。
// 文件按内容哈希上传（PUT 原始字节），版本 = 清单哈希 + 引用的文件哈希。会话 cookie 同站自动带上。

export interface CloudSaveMeta {
  title: string;
  titleUnicode?: string;
  artist: string;
  artistUnicode?: string;
  creator: string;
  version: string;
  difficultyCount: number;
  fileCount: number;
  thumbSha?: string | null;
  backgroundSha?: string | null;
}

export interface CloudSaveSummary {
  id: string;
  /** 本机记录 id（同一文件的各版本共用）。 */
  fileKey: string;
  name: string;
  /** 引用文件总大小（字节）。 */
  size: number;
  createdAt: number;
  /** 文件页附带保留版本数，普通版本行不含。 */
  versionCount?: number;
  meta?: CloudSaveMeta | null;
}

export interface CloudSaveDetail extends CloudSaveSummary {
  manifest: string;
  blobs: string[];
}

export interface CloudSaveList {
  saves: CloudSaveSummary[];
  usedBytes: number;
  capBytes: number;
  nextCursor?: string | null;
  /** 独立核对当前文件，不依赖其是否出现在当前分页。 */
  currentFile?: CloudSaveSummary | null;
}

export interface CloudSaveQuery { files?: boolean; fileKey?: string; cursor?: string; currentFileKey?: string }

export interface CreateSaveBody {
  fileKey: string;
  name: string;
  manifest: string;
  blobs: string[];
}

export interface CloudFileDeleteOptions {
  expectedLatestId?: string;
  expectedVersionCount?: number;
}

export interface CloudApi {
  listSaves: (query?: CloudSaveQuery, signal?: AbortSignal) => Promise<CloudSaveList>;
  getSave: (id: string, signal?: AbortSignal) => Promise<CloudSaveDetail>;
  getSaveMeta: (id: string, signal?: AbortSignal) => Promise<CloudSaveMeta | null>;
  deleteSave: (id: string) => Promise<{ deletedLastVersion?: boolean }>;
  deleteFile: (fileKey: string, opts?: CloudFileDeleteOptions) => Promise<{ deletedCount: number }>;
  /** 这些哈希里本账号还没有的。 */
  missingBlobs(shas: string[]): Promise<string[]>;
  putBlob(sha: string, blob: Blob): Promise<void>;
  createSave(body: CreateSaveBody): Promise<{ save: CloudSaveSummary; unchanged: boolean }>;
  getBlob(sha: string, signal?: AbortSignal, maxBytes?: number): Promise<Blob>;
}

export class CloudApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'CloudApiError';
    this.status = status;
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function throwIfFailed(res: Response): Promise<void> {
  if (res.ok) return;
  let message = `请求失败（${res.status}）`;
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === 'string' && body.error) message = body.error;
  } catch {
    // 非 JSON（网关页等）：用状态码文案
  }
  throw new CloudApiError(message, res.status);
}

export async function readCloudBlob(response: Response, maxBytes = CLOUD_MAX_BLOB_BYTES): Promise<Blob> {
  const tooLarge = () => new Error('地图超过安全加载限制');
  if (Number(response.headers.get('Content-Length')) > maxBytes) {
    await response.body?.cancel();
    throw tooLarge();
  }
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const reader = response.body?.getReader();
  if (reader) {
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) {
          await reader.cancel();
          throw tooLarge();
        }
        parts.push(value.buffer instanceof ArrayBuffer ? value as Uint8Array<ArrayBuffer> : value.slice());
      }
    } finally {
      reader.releaseLock();
    }
  }
  return new Blob(parts, { type: response.headers.get('Content-Type') ?? '' });
}

export function createCloudApi(fetchImpl: FetchLike = (input, init) => fetch(input, init)): CloudApi {
  const json = async <T,>(url: string, init?: RequestInit): Promise<T> => {
    const res = await fetchImpl(url, init);
    await throwIfFailed(res);
    return (await res.json()) as T;
  };
  const post = (body: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const api: CloudApi = {
    listSaves: (query = {}, signal) => {
      const params = new URLSearchParams();
      if (query.files) params.set('files', '1');
      if (query.fileKey) params.set('fileKey', query.fileKey);
      if (query.cursor) params.set('cursor', query.cursor);
      if (query.currentFileKey) params.set('currentFileKey', query.currentFileKey);
      return json<CloudSaveList>(`/api/editor/saves${params.size ? `?${params}` : ''}`, signal ? { signal } : undefined);
    },
    getSave: async (id, signal) => (await json<{ save: CloudSaveDetail }>(`/api/editor/saves/${encodeURIComponent(id)}`, signal ? { signal } : undefined)).save,
    getSaveMeta: async (id, signal) => (await json<{ meta: CloudSaveMeta | null }>(`/api/editor/saves/${encodeURIComponent(id)}/meta`, signal ? { signal } : undefined)).meta,
    deleteSave: (id) => json<{ deletedLastVersion?: boolean }>(
      `/api/editor/saves/${encodeURIComponent(id)}`, { method: 'DELETE' },
    ),
    deleteFile: async (fileKey, opts) => {
      if (!fileKey) throw new CloudApiError('参数不合法', 400);
      const params = new URLSearchParams();
      if (opts?.expectedLatestId !== undefined) params.set('expectedLatestId', opts.expectedLatestId);
      if (opts?.expectedVersionCount !== undefined) params.set('expectedVersionCount', String(opts.expectedVersionCount));
      // Older Workers ignore extra query parameters on /saves. Never downgrade a guarded delete.
      const url = params.size ? `/api/editor/files/${encodeURIComponent(fileKey)}?${params}`
        : `/api/editor/saves?fileKey=${encodeURIComponent(fileKey)}`;
      try {
        const r = await json<{ deletedCount?: number }>(url, { method: 'DELETE' });
        return { deletedCount: Number(r.deletedCount ?? 0) };
      } catch (err) {
        if (params.size || !(err instanceof CloudApiError && err.status === 404 && err.message === 'not found')) throw err;
        // 兼容尚未部署批量删除路由的线上后端：分页拉取并逐条删除。
        const ids: string[] = [];
        const seenIds = new Set<string>();
        const seenCursors = new Set<string>();
        let cursor: string | undefined;
        for (let page = 0; page < 20; page++) {
          const list = await api.listSaves({ fileKey, cursor });
          for (const save of list.saves) {
            if (save.fileKey === fileKey && !seenIds.has(save.id)) {
              seenIds.add(save.id);
              ids.push(save.id);
            }
          }
          if (!list.nextCursor || seenCursors.has(list.nextCursor)) break;
          seenCursors.add(list.nextCursor);
          cursor = list.nextCursor;
        }
        if (ids.length === 0) throw new CloudApiError('记录不存在', 404);
        for (const id of [...ids].reverse()) {
          await api.deleteSave(id);
        }
        return { deletedCount: ids.length };
      }
    },
    missingBlobs: async (shas) => {
      if (shas.length === 0) return [];
      return (await json<{ missing: string[] }>('/api/editor/blobs/check', post({ shas }))).missing;
    },
    putBlob: async (sha, blob) => {
      await json(`/api/editor/blobs/${sha}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: blob });
    },
    createSave: async (body) => {
      const r = await json<{ save: CloudSaveSummary; unchanged?: boolean }>('/api/editor/saves', post(body));
      return { save: r.save, unchanged: r.unchanged === true };
    },
    getBlob: async (sha, signal, maxBytes) => {
      const res = await fetchImpl(`/api/editor/blobs/${sha}`, signal ? { signal } : undefined);
      await throwIfFailed(res);
      return readCloudBlob(res, maxBytes);
    },
  };
  return api;
}
