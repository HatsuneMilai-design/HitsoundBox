/**
 * r2.ts — R2 共享小工具（libraries/uploads/adminOps/zipDownload 共用）。
 */

/** 列出一个前缀下的全部对象 key（处理分页）。 */
export async function listAllKeys(bucket: R2Bucket, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await bucket.list({ prefix, cursor });
    for (const o of page.objects) keys.push(o.key);
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  return keys;
}

/** 批量删除（R2 delete 单次最多 1000 个 key）。 */
export async function deleteKeys(bucket: R2Bucket, keys: string[]) {
  for (let i = 0; i < keys.length; i += 1000) {
    await bucket.delete(keys.slice(i, i + 1000));
  }
}

/** 前缀用量统计（对应 adminOps.mjs 的 duSync）。 */
export async function duPrefix(bucket: R2Bucket, prefix: string) {
  let bytes = 0;
  let files = 0;
  let cursor: string | undefined;
  for (;;) {
    const page = await bucket.list({ prefix, cursor });
    for (const o of page.objects) {
      bytes += o.size;
      files += 1;
    }
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  return { bytes, files };
}

/** 区间读（R2 get range → Uint8Array）。 */
export async function r2Range(
  bucket: R2Bucket,
  key: string,
  offset: number,
  length: number,
): Promise<Uint8Array | null> {
  const obj = await bucket.get(key, { range: { offset, length } });
  if (!obj) return null;
  return new Uint8Array(await obj.arrayBuffer());
}

/** 对象拷贝（R2 无服务端 copy：get + put，保留 httpMetadata）。 */
export async function copyObject(bucket: R2Bucket, from: string, to: string) {
  const obj = await bucket.get(from);
  if (!obj) return false;
  await bucket.put(to, obj.body, { httpMetadata: obj.httpMetadata });
  return true;
}
