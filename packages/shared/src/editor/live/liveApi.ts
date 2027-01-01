// 协同直播客户端 HTTP API 适配器（兼容线上同源与桌面端 LocalWebServer 代理）。

import type { LiveCreateRoomResponse, LiveJoinTicketResponse } from './protocol';

export class LiveApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface LiveBlobBatchItem {
  sha256: string;
  blob: Blob;
}

async function parseResponse<T>(res: Response, fallbackMessage: string): Promise<T> {
  const data = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) throw new LiveApiError(data?.error || `${fallbackMessage}（${res.status}）`, res.status);
  return data as T;
}

function isDesktopLoopbackProxy(): boolean {
  try {
    const win = globalThis.window as {
      hitsoundboxDesktop?: { shell?: { localServer?: boolean }; localServer?: boolean };
    } | undefined;
    return Boolean(win?.hitsoundboxDesktop?.shell?.localServer ?? win?.hitsoundboxDesktop?.localServer);
  } catch {
    return false;
  }
}

export async function sha256Blob(blob: Blob | ArrayBuffer): Promise<string> {
  const buf = blob instanceof ArrayBuffer ? blob : await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function createLiveRoom(title?: string, signal?: AbortSignal): Promise<LiveCreateRoomResponse> {
  const res = await fetch('/api/live/rooms', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(title ? { title } : {}),
    signal,
  });
  return parseResponse<LiveCreateRoomResponse>(res, '开启直播失败');
}

export async function requestLiveTicket(
  code: string,
  guestName?: string,
  signal?: AbortSignal,
  guestId?: string,
): Promise<LiveJoinTicketResponse> {
  const payload: Record<string, string> = {};
  if (guestName) payload.guestName = guestName;
  if (guestId) payload.guestId = guestId;
  const res = await fetch(`/api/live/rooms/${encodeURIComponent(code)}/ticket`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  return parseResponse<LiveJoinTicketResponse>(res, '加入直播间失败');
}

export async function closeLiveRoom(code: string): Promise<void> {
  await fetch(`/api/live/rooms/${encodeURIComponent(code)}`, {
    method: 'DELETE',
    credentials: 'include',
  }).catch(() => {});
}

function resolveLiveApiUrl(path: string, baseUrl?: string | null): { url: string; external: boolean } {
  const trimmed = typeof baseUrl === 'string' ? baseUrl.trim().replace(/\/+$/, '') : '';
  if (trimmed && /^https?:\/\//i.test(trimmed)) {
    return { url: `${trimmed}${path}`, external: true };
  }
  return { url: path, external: false };
}

export async function checkLiveBlobs(
  code: string,
  hashes: readonly string[],
  editToken?: string | null,
  signal?: AbortSignal,
  blobBaseUrl?: string | null,
): Promise<{ existing: string[]; missing: string[] }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (editToken) headers['X-Live-Token'] = editToken;
  const { url, external } = resolveLiveApiUrl(`/api/live/rooms/${encodeURIComponent(code)}/blobs/check`, blobBaseUrl);
  const res = await fetch(url, {
    method: 'POST',
    credentials: external ? 'omit' : 'include',
    headers,
    body: JSON.stringify({ hashes }),
    signal,
  });
  return parseResponse<{ existing: string[]; missing: string[] }>(res, '检查直播资源失败');
}

function uploadWithXhr(
  url: string,
  method: 'PUT' | 'POST',
  body: Blob | Uint8Array<ArrayBuffer>,
  headers: Record<string, string>,
  fallbackMessage: string,
  withCredentials: boolean,
  signal?: AbortSignal,
  onProgress?: (loaded: number, total: number) => void,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    xhr.withCredentials = withCredentials;
    xhr.responseType = 'text';
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }
    const totalBytes = body instanceof Blob ? body.size : body.byteLength;
    const onAbort = () => xhr.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => signal?.removeEventListener('abort', onAbort);

    if (onProgress && xhr.upload) {
      xhr.upload.onprogress = (ev) => {
        const total = ev.lengthComputable && ev.total > 0 ? ev.total : totalBytes;
        onProgress(Math.min(ev.loaded, total), total);
      };
    }
    xhr.onload = () => {
      cleanup();
      let data: { error?: string } | null = null;
      try {
        data = xhr.responseText ? (JSON.parse(xhr.responseText) as { error?: string }) : null;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(totalBytes, totalBytes);
        resolve(data);
      } else {
        reject(new LiveApiError(data?.error || `${fallbackMessage}（${xhr.status}）`, xhr.status));
      }
    };
    xhr.onerror = () => {
      cleanup();
      reject(new Error(`${fallbackMessage}（网络异常）`));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    xhr.send(body);
  });
}

export async function uploadLiveBlob(
  code: string,
  sha256: string,
  blob: Blob,
  editToken?: string | null,
  signal?: AbortSignal,
  onProgress?: (loaded: number, total: number) => void,
  blobBaseUrl?: string | null,
): Promise<void> {
  const { url, external } = resolveLiveApiUrl(
    `/api/live/rooms/${encodeURIComponent(code)}/blobs/${encodeURIComponent(sha256)}`,
    blobBaseUrl,
  );
  const headers: Record<string, string> = {
    'Content-Type': blob.type || 'application/octet-stream',
  };
  if (editToken) headers['X-Live-Token'] = editToken;

  if (onProgress && typeof XMLHttpRequest !== 'undefined' && (external || !isDesktopLoopbackProxy())) {
    await uploadWithXhr(url, 'PUT', blob, headers, '上传直播资源失败', !external, signal, onProgress);
    return;
  }

  const res = await fetch(url, {
    method: 'PUT',
    credentials: external ? 'omit' : 'include',
    headers,
    body: blob,
    signal,
  });
  await parseResponse<unknown>(res, '上传直播资源失败');
  onProgress?.(blob.size, blob.size);
}

/** 将多个小资源打包为 4B BE headerLen + JSON header + 原始字节拼接载荷。 */
export async function encodeLiveBlobBatch(
  items: ReadonlyArray<LiveBlobBatchItem>,
): Promise<Uint8Array<ArrayBuffer>> {
  const buffers = await Promise.all(items.map((item) => item.blob.arrayBuffer()));
  const meta = items.map((item, idx) => ({
    sha256: item.sha256,
    size: buffers[idx].byteLength,
    contentType: item.blob.type || 'application/octet-stream',
  }));
  const headerBytes = new TextEncoder().encode(JSON.stringify({ items: meta }));
  let totalPayload = 0;
  for (const buf of buffers) totalPayload += buf.byteLength;
  const out = new Uint8Array(new ArrayBuffer(4 + headerBytes.byteLength + totalPayload));
  new DataView(out.buffer).setUint32(0, headerBytes.byteLength, false);
  out.set(headerBytes, 4);
  let offset = 4 + headerBytes.byteLength;
  for (const buf of buffers) {
    out.set(new Uint8Array(buf), offset);
    offset += buf.byteLength;
  }
  return out;
}

export async function uploadLiveBlobBatch(
  code: string,
  items: ReadonlyArray<LiveBlobBatchItem>,
  editToken?: string | null,
  signal?: AbortSignal,
  blobBaseUrl?: string | null,
): Promise<{ uploaded: string[]; deduplicated: string[] }> {
  const payload = await encodeLiveBlobBatch(items);
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
  };
  if (editToken) headers['X-Live-Token'] = editToken;
  const { url, external } = resolveLiveApiUrl(`/api/live/rooms/${encodeURIComponent(code)}/blobs/batch`, blobBaseUrl);
  const res = await fetch(url, {
    method: 'POST',
    credentials: external ? 'omit' : 'include',
    headers,
    body: payload,
    signal,
  });
  return parseResponse<{ uploaded: string[]; deduplicated: string[] }>(res, '批量上传直播资源失败');
}

export function liveBlobUrl(code: string, sha256: string, blobBaseUrl?: string | null): string {
  const path = `/api/live/rooms/${encodeURIComponent(code)}/blobs/${encodeURIComponent(sha256)}`;
  return resolveLiveApiUrl(path, blobBaseUrl).url;
}
