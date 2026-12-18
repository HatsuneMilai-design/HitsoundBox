/** 按实际流字节限制正文；不依赖可缺失的Content-Length，超限立即取消读取。 */
export async function readBoundedBody(request: Request, max: number, message = '文件过大'): Promise<Uint8Array<ArrayBuffer>> {
  const declared = request.headers.get('Content-Length');
  const fail = () => Object.assign(new Error(message), { status: 413 });
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > max)) { await request.body?.cancel(); throw fail(); }
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  // Content-Length is only a sizing hint. Copy each chunk directly into the
  // output instead of retaining the entire stream while allocating a second copy.
  let result = new Uint8Array();
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const end = size + next.value.byteLength;
      if (end > max) { await reader.cancel(); throw fail(); }
      if (end > result.byteLength) {
        const hint = result.byteLength ? result.byteLength * 2 : Number(declared) || 64 * 1024;
        const grown = new Uint8Array(Math.min(max, Math.max(hint, end)));
        grown.set(result);
        result = grown;
      }
      result.set(next.value, size);
      size = end;
    }
  } finally { reader.releaseLock(); }
  return result.subarray(0, size);
}
