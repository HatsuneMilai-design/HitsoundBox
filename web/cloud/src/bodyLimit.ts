/** 按实际流字节限制正文；不依赖可缺失的Content-Length，超限立即取消读取。 */
export async function readBoundedBody(request: Request, max: number, message = '文件过大'): Promise<Uint8Array<ArrayBuffer>> {
  const declared = request.headers.get('Content-Length');
  const fail = () => Object.assign(new Error(message), { status: 413 });
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > max)) { await request.body?.cancel(); throw fail(); }
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength;
      if (size > max) { await reader.cancel(); throw fail(); }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}
