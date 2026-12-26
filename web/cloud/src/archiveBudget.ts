/** Resource limits enforced on bytes as they are produced, before retaining output. */
import { MAX_ENTRIES, MAX_FILE_SIZE, MAX_TOTAL_UNCOMPRESSED, BOMB_RATIO, BOMB_MIN_UNCOMPRESSED } from './zipGuard';

export const MEMORY_ARCHIVE_CAP = 32 * 1024 * 1024;
export interface ArchiveLimits {
  maxFileBytes: number;
  maxTotalBytes: number;
  maxContainerBytes: number;
  maxInputBytes: number;
  maxEntries: number;
}

export const archiveFailure = (message: string) => Object.assign(new Error(message), { status: 422 });

export function resolveArchiveLimits(options: Partial<ArchiveLimits> = {}): ArchiveLimits {
  const limits = {
    maxFileBytes: MAX_FILE_SIZE,
    maxTotalBytes: MAX_TOTAL_UNCOMPRESSED,
    maxContainerBytes: MEMORY_ARCHIVE_CAP,
    maxInputBytes: MEMORY_ARCHIVE_CAP,
    maxEntries: MAX_ENTRIES,
    ...options,
  };
  for (const n of Object.values(limits)) {
    if (!Number.isSafeInteger(n) || n < 0) throw archiveFailure('归档资源预算非法');
  }
  return limits;
}

export class ArchiveOutputBudget {
  used = 0;
  constructor(readonly limit: number, readonly compressed: number) {}
  consume(n: number) {
    if (!Number.isSafeInteger(n) || n < 0 || this.used + n > this.limit) {
      throw archiveFailure('归档实际解压输出超过资源预算');
    }
    const next = this.used + n;
    if (this.compressed > 0 && next > BOMB_MIN_UNCOMPRESSED && next / this.compressed > BOMB_RATIO) {
      throw archiveFailure('疑似压缩炸弹（真实解压比 > 100 且超过 50MB），已拒绝');
    }
    this.used = next;
  }
}

/** Fixed-size ZIP output avoids a second full-size concatenation at the 100MiB limit. */
export async function readBoundedStream(
  stream: ReadableStream<Uint8Array>,
  limit: number,
  expectedSize?: number,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(limit) || limit < 0 || (expectedSize !== undefined &&
      (!Number.isSafeInteger(expectedSize) || expectedSize < 0 || expectedSize > limit))) {
    throw archiveFailure('归档文件超过解压资源预算');
  }
  const reader = stream.getReader();
  let out = new Uint8Array(expectedSize ?? Math.min(limit, 64 * 1024));
  let used = 0;
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) { finished = true; break; }
      const next = used + value.byteLength;
      if (next > limit || (expectedSize !== undefined && next > expectedSize)) {
        throw archiveFailure('归档实际解压输出超过资源预算或声明大小');
      }
      if (next > out.length) {
        // Unknown-size containers grow within a separate 32MiB resident-memory budget.
        const grown = new Uint8Array(Math.min(limit, Math.max(next, out.length * 2)));
        grown.set(out.subarray(0, used));
        out = grown;
      }
      out.set(value, used);
      used = next;
    }
    if (expectedSize !== undefined && used !== expectedSize) throw archiveFailure('归档实际大小与目录声明不符');
    return out.subarray(0, used);
  } finally {
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function decodeGzip(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  try {
    return await readBoundedStream(stream.pipeThrough(new DecompressionStream('gzip')), limit);
  } catch (e: unknown) {
    if (typeof e === 'object' && e !== null && 'status' in e && (e as { status?: unknown }).status) throw e;
    const message = e instanceof Error ? e.message : String(e);
    throw archiveFailure(`gzip 解压失败：${message}`);
  }
}
