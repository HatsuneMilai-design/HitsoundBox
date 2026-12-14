/** Narrow binary transform: only tighten the defined memory type's maximum. */
export function limitWasmMemory(bytes, maximumPages = 512) {
  if (!Number.isSafeInteger(maximumPages) || maximumPages < 1) throw new Error('Invalid WASM memory budget');
  if (bytes.length < 8 || ![0,97,115,109,1,0,0,0].every((v,i) => bytes[i] === v)) throw new Error('Invalid WASM header');
  let cursor = 8;
  const readU32 = () => {
    let n = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      if (cursor >= bytes.length) throw new Error('Truncated WASM');
      const v = bytes[cursor++];
      n += (v & 127) * 2 ** shift;
      if (!(v & 128)) {
        if (n > 0xffffffff) throw new Error('Invalid WASM integer');
        return n;
      }
    }
    throw new Error('Invalid WASM integer');
  };
  const u32 = n => {
    const out = [];
    do { const v = n % 128; n = Math.floor(n / 128); out.push(v | (n ? 128 : 0)); } while (n);
    return out;
  };
  const chunks = [bytes.subarray(0, 8)];
  let memories = 0;
  while (cursor < bytes.length) {
    const start = cursor;
    const id = bytes[cursor++];
    const size = readU32();
    const end = cursor + size;
    if (end > bytes.length) throw new Error('Truncated WASM section');
    if (id === 5) {
      const count = readU32();
      const payload = [...u32(count)];
      for (let i = 0; i < count; i++) {
        const flags = readU32();
        if (flags !== 0 && flags !== 1) throw new Error('Unsupported WASM memory type');
        const initial = readU32();
        const oldMaximum = flags & 1 ? readU32() : maximumPages;
        const maximum = Math.min(oldMaximum, maximumPages);
        if (initial > maximum) throw new Error(`WASM initial memory ${initial} exceeds ${maximum} pages`);
        payload.push(1, ...u32(initial), ...u32(maximum));
        memories++;
      }
      if (cursor !== end) throw new Error('Invalid WASM memory section');
      chunks.push(new Uint8Array([id, ...u32(payload.length), ...payload]));
    } else chunks.push(bytes.subarray(start, end));
    cursor = end;
  }
  if (!memories) throw new Error('WASM has no defined memory to limit');
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.length; }
  return out;
}
