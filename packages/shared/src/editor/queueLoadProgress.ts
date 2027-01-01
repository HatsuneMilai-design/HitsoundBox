export interface QueueLoadProgress {
  phase: 'downloading' | 'importing';
  ratio: number | null;
}

export const DOWNLOAD_PROGRESS_MAX = 0.85;

export function computeDownloadLoadProgress(loaded: number, total: number | null): QueueLoadProgress {
  if (total !== null && Number.isFinite(total) && total > 0) {
    const safeLoaded = Number.isFinite(loaded) ? Math.max(0, loaded) : 0;
    return {
      phase: 'downloading',
      ratio: Math.min(DOWNLOAD_PROGRESS_MAX, (safeLoaded / total) * DOWNLOAD_PROGRESS_MAX),
    };
  }
  return { phase: 'downloading', ratio: null };
}

function parseContentLength(headers: Headers): number | null {
  const encoding = headers.get('Content-Encoding')?.trim().toLowerCase();
  if (encoding && encoding !== 'identity') return null;
  const header = headers.get('Content-Length');
  if (!header || !/^\d+$/.test(header.trim())) return null;
  const value = Number(header.trim());
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Aborted', 'AbortError');
  }
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function readChunkWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    reader.read().then(
      (result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export async function readResponseBlobWithProgress(
  response: Response,
  signal: AbortSignal,
  onProgress?: (progress: { loaded: number; total: number | null }) => void,
): Promise<Blob> {
  if (signal.aborted) {
    void response.body?.cancel().catch(() => {});
    throw createAbortError();
  }
  let total = parseContentLength(response.headers);
  const type = response.headers.get('Content-Type') || 'application/x-osu-beatmap-archive';
  if (!response.body) {
    onProgress?.({ loaded: 0, total });
    const blob = await response.blob();
    if (signal.aborted) throw createAbortError();
    onProgress?.({ loaded: blob.size, total: total ?? (blob.size > 0 ? blob.size : null) });
    return blob;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  let completed = false;
  try {
    onProgress?.({ loaded, total });
    while (true) {
      const next = await readChunkWithAbort(reader, signal);
      if (signal.aborted) {
        throw createAbortError();
      }
      if (next.done) break;
      const chunk = next.value;
      if (chunk.byteLength === 0) continue;
      loaded += chunk.byteLength;
      if (total !== null && loaded > total) {
        total = null;
      }
      chunks.push(chunk.slice());
      onProgress?.({ loaded, total });
    }
    completed = true;
    return new Blob(chunks, { type });
  } finally {
    if (!completed) {
      void reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      void 0;
    }
  }
}
