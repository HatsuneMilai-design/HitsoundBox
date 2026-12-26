/**
 * tarReader.ts — 纯 TypeScript TAR 解析器（ustar + GNU 长名 'L' + PAX 'x' UTF-8 扩展头）。
 * 抽离自 archiveReader.ts，不依赖 WASM 模块，便于独立单测与复用。
 */
import type { ZipEntryLike } from './zipGuard';

export interface TarEntry extends ZipEntryLike {
  offset: number; // 数据段起点
}

const fail = (status: number, message: string): Error & { status: number } => {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
};

const nulStr = (b: Uint8Array, off: number, len: number) => {
  let end = off;
  const limit = off + len;
  while (end < limit && b[end] !== 0) end++;
  return new TextDecoder().decode(b.subarray(off, end));
};

/** tar size 字段：八进制 ASCII；最高位置位时是 GNU base-256 大端二进制。 */
function tarSize(b: Uint8Array, off: number, len: number): number {
  if (b[off] & 0x80) {
    let v = 0;
    for (let i = 1; i < len; i++) v = v * 256 + b[off + i];
    return v;
  }
  const s = nulStr(b, off, len).trim();
  if (s === '') return 0;
  if (!/^[0-7]+$/.test(s)) throw fail(422, 'tar 头损坏（size 字段非八进制）');
  return parseInt(s, 8);
}

/** 解析 pax 扩展头数据（"<len> key=value\n" UTF-8 字节记录流），取 path= 长名。 */
function paxPath(data: Uint8Array): string | null {
  const dec = new TextDecoder();
  let i = 0;
  while (i < data.length) {
    const sp = data.indexOf(0x20, i); // ' '
    if (sp < 0) break;
    const lenStr = dec.decode(data.subarray(i, sp));
    if (!/^\d+$/.test(lenStr)) break;
    const len = Number(lenStr);
    if (!Number.isSafeInteger(len) || len <= sp - i + 1 || i + len > data.length) break;
    const end = data[i + len - 1] === 0x0a ? i + len - 1 : i + len; // 去掉尾部 \n
    const rec = dec.decode(data.subarray(sp + 1, end));
    if (rec.startsWith('path=')) return rec.slice(5);
    i += len;
  }
  return null;
}

export function parseTarEntries(buf: Uint8Array, maxEntries = 5000): TarEntry[] {
  const entries: TarEntry[] = [];
  let off = 0;
  let gnuLong: string | null = null;
  let paxLong: string | null = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h[0] === 0) break; // 全零块 = 结束
    const size = tarSize(h, 124, 12);
    if (!Number.isSafeInteger(size) || size < 0) throw fail(422, 'tar 大小字段非法');
    const typeflag = String.fromCharCode(h[156]);
    let name = nulStr(h, 0, 100);
    if (h[257] === 0x75 && nulStr(h, 257, 6) === 'ustar') {
      const prefix = nulStr(h, 345, 155);
      if (prefix) name = `${prefix}/${name}`;
    }
    const dataOff = off + 512;
    if (dataOff + size > buf.length) throw fail(422, 'tar 数据截断');
    if (typeflag === 'L') {
      gnuLong = nulStr(buf, dataOff, size);
    } else if (typeflag === 'x') {
      paxLong = paxPath(buf.subarray(dataOff, dataOff + size));
    } else if (typeflag === '1' || typeflag === '2') {
      throw fail(422, '压缩包含链接条目（符号链接/硬链接），已拒绝');
    } else if (typeflag === '5') {
      entries.push({ name: paxLong ?? gnuLong ?? name, dir: true, size: 0, compressed: 0, offset: dataOff });
      gnuLong = paxLong = null;
    } else if (typeflag === '0' || typeflag === '\0' || typeflag === '7') {
      entries.push({
        name: paxLong ?? gnuLong ?? name,
        dir: false,
        size,
        compressed: size, // tar 无压缩，ratio=1
        offset: dataOff,
      });
      gnuLong = paxLong = null;
    }
    // 其余 typeflag（字符/块设备、fifo 等）直接跳过
    off = dataOff + Math.ceil(size / 512) * 512;
    if (entries.length > maxEntries) throw fail(422, '压缩包文件数量超限');
  }
  return entries;
}
