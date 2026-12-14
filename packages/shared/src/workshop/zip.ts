import { Zip, ZipPassThrough } from 'fflate';

export interface StoredZipEntry {
  name: string;
  data: Blob | Uint8Array;
}

/**
 * 未压缩 ZIP（level 0）流式打包：按条目读取 Blob 分片直接推入 fflate，
 * 避免同时持有全部 WAV 字节 + 整包字节 + slice 副本。条目顺序保持不变。
 */
export async function buildStoredZip(
  entries: readonly StoredZipEntry[],
  options: { signal?: AbortSignal } = {},
): Promise<Blob> {
  const chunks: BlobPart[] = [];
  let failure: unknown = null;
  const zip = new Zip((error, chunk) => {
    if (error) {
      failure ??= error;
      return;
    }
    if (chunk.length) chunks.push(chunk as BlobPart);
  });

  try {
    for (const entry of entries) {
      options.signal?.throwIfAborted();
      if (failure) break;
      const file = new ZipPassThrough(entry.name);
      zip.add(file);
      if (entry.data instanceof Uint8Array) {
        file.push(entry.data, true);
        continue;
      }
      const reader = entry.data.stream().getReader();
      try {
        for (;;) {
          options.signal?.throwIfAborted();
          const part = await reader.read();
          if (part.done) break;
          file.push(part.value, false);
        }
      } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
      } finally {
        reader.releaseLock();
      }
      file.push(new Uint8Array(0), true);
    }
    zip.end();
  } catch (error) {
    failure ??= error;
  }
  if (failure) throw failure;
  return new Blob(chunks, { type: 'application/zip' });
}
