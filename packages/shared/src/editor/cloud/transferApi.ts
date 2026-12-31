import type { CloudSaveDetail } from './cloudApi';
import { CloudApiError, readCloudBlob } from './cloudApi';

export interface TransferRecipient {
  osuId: number;
  username: string;
  avatar: string | null;
}

export interface EditorTransfer {
  id: string;
  name: string;
  size: number;
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'accepted';
  sender: TransferRecipient;
}

export interface TransferApi {
  findRecipients(query: string, signal?: AbortSignal): Promise<TransferRecipient[]>;
  send(saveId: string, recipientOsuId: number): Promise<EditorTransfer>;
  list(signal?: AbortSignal): Promise<EditorTransfer[]>;
  accept(id: string, signal?: AbortSignal): Promise<{ transfer: EditorTransfer; save: CloudSaveDetail }>;
  getBlob(id: string, sha: string, signal?: AbortSignal, maxBytes?: number): Promise<Blob>;
  complete(id: string, signal?: AbortSignal): Promise<void>;
  reject(id: string): Promise<void>;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function createEditorTransferApi(fetchImpl: FetchLike = (input, init) => fetch(input, init)): TransferApi {
  const request = async (url: string, init?: RequestInit) => {
    const response = await fetchImpl(url, { ...init, cache: 'no-store' });
    if (!response.ok) {
      let message = `请求失败（${response.status}）`;
      try {
        const body = await response.json() as { error?: unknown };
        if (typeof body.error === 'string') message = body.error;
      } catch { /* 网关错误页使用状态码。 */ }
      throw new CloudApiError(message, response.status);
    }
    return response;
  };
  const json = async <T,>(url: string, init?: RequestInit): Promise<T> => (await request(url, init)).json() as Promise<T>;
  const post = (body?: unknown): RequestInit => ({
    method: 'POST',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const path = (id: string) => `/api/editor/transfers/${encodeURIComponent(id)}`;
  return {
    findRecipients: async (query, signal) => (await json<{ users: TransferRecipient[] }>(`/api/editor/recipients?q=${encodeURIComponent(query.trim())}`, { signal })).users,
    send: async (saveId, recipientOsuId) => (await json<{ transfer: EditorTransfer }>('/api/editor/transfers', post({ saveId, recipientOsuId }))).transfer,
    list: async (signal) => (await json<{ transfers: EditorTransfer[] }>('/api/editor/transfers', { signal })).transfers,
    accept: (id, signal) => json(path(id) + '/accept', { ...post(), signal }),
    getBlob: async (id, sha, signal, maxBytes) => readCloudBlob(await request(path(id) + `/blobs/${encodeURIComponent(sha)}`, { signal }), maxBytes),
    complete: async (id, signal) => { await request(path(id) + '/complete', { ...post(), signal }); },
    reject: async (id) => { await request(path(id) + '/reject', post()); },
  };
}
