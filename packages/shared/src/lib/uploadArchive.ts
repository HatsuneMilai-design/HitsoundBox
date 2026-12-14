/** 新建库／发布版本共用；与 cloud/src/uploads.ts 的直传上限一致。 */
export const DIRECT_UPLOAD_MAX = 16 * 1024 * 1024;

export async function scanArchive(file: File, options: { fetcher?: typeof fetch; signal?: AbortSignal } = {}): Promise<Response> {
  const fetcher = options.fetcher ?? fetch;
  const init = { method: 'POST', credentials: 'same-origin' as const, signal: options.signal };
  if (file.size <= DIRECT_UPLOAD_MAX) {
    const body = new FormData(); body.append('file', file);
    return fetcher('/api/uploads/scan', { ...init, body });
  }
  const json = { method: 'POST', credentials: 'same-origin' as const, headers: { 'Content-Type': 'application/json' } };
  const created = await fetcher('/api/uploads/multipart/create', { ...json, signal: options.signal, body: JSON.stringify({ size: file.size }) });
  if (!created.ok) return created;
  const { key, uploadId, partSize } = await created.json() as { key: string; uploadId: string; partSize: number };
  if (!key || !uploadId || !Number.isFinite(partSize) || partSize <= 0) {
    throw new Error('分片上传初始化返回了无效参数');
  }
  let completed = false;
  try {
    const parts: { partNumber: number; etag: string }[] = [];
    for (let i = 0; i < Math.ceil(file.size / partSize); i++) {
      const response = await fetcher(`/api/uploads/multipart/part?${new URLSearchParams({ key, uploadId, partNumber: String(i + 1) })}`,
        { ...init, body: file.slice(i * partSize, (i + 1) * partSize) });
      if (!response.ok) return response;
      parts.push({ partNumber: i + 1, etag: (await response.json()).etag });
    }
    const response = await fetcher('/api/uploads/multipart/complete', { ...json, signal: options.signal, body: JSON.stringify({ key, uploadId, parts, filename: file.name }) });
    completed = response.ok;
    return response;
  } finally {
    // complete 的网络／扫描失败也要清理；取消信号不能取消这次回收请求。
    if (!completed) await fetcher('/api/uploads/multipart/abort', { ...json, body: JSON.stringify({ key, uploadId }) }).catch(() => {});
  }
}
