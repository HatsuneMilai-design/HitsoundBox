import type { OszArchive, OszImportResult } from './import/oszImport';
import type { OszWorkerRequest } from './oszWorker';

async function run<T>(request: OszWorkerRequest, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  if (typeof Worker === 'undefined') {
    const { processOsz } = await import('./oszWorker');
    signal?.throwIfAborted();
    return await processOsz(request) as T;
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./oszArchive.worker.ts', import.meta.url), { type: 'module' });
    const cleanup = () => {
      worker.terminate();
      signal?.removeEventListener('abort', abort);
    };
    const abort = () => {
      cleanup();
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<{ result: T } | { error: string }>) => {
      cleanup();
      if ('error' in data) reject(new Error(data.error));
      else resolve(data.result);
    };
    worker.onerror = ({ message }) => {
      cleanup();
      reject(new Error(message || '无法启动谱面压缩任务'));
    };
    worker.onmessageerror = () => {
      cleanup();
      reject(new Error('无法读取谱面压缩任务结果'));
    };
    try {
      const payload =
        request.kind === 'unpack' &&
        (request.input.byteOffset !== 0 || request.input.byteLength !== request.input.buffer.byteLength)
          ? { kind: 'unpack' as const, input: request.input.slice() }
          : request;
      const transfer = payload.kind === 'unpack' ? [payload.input.buffer as ArrayBuffer]
        : payload.kind === 'parse' ? [...new Set(Object.values(payload.archive.entries).map(bytes => bytes.buffer as ArrayBuffer))] : [];
      worker.postMessage(payload, transfer);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export function unpackOsz(input: Uint8Array, signal?: AbortSignal): Promise<OszArchive> {
  return run({ kind: 'unpack', input }, signal);
}

export function packOsz(files: Record<string, Uint8Array>, level: 0 | 6, signal?: AbortSignal): Promise<Uint8Array> {
  return run({ kind: 'pack', files, level }, signal);
}

/** Takes ownership of the unpacked entries after the difficulty chooser has finished. */
export function parseOszArchive(
  archive: OszArchive,
  difficultyEntry: string,
  signal?: AbortSignal,
  difficultyStars?: Record<string, number>,
): Promise<OszImportResult> {
  return run({ kind: 'parse', archive, difficultyEntry, ...(difficultyStars ? { difficultyStars } : {}) }, signal);
}
