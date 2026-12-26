/**
 * zipReader.ts — 以「R2 区间读 + 中央目录解析」实现的 zip 读取器。
 *
 * 为什么不整包载入内存：Workers 内存 128MB，而上传上限 200MB——
 * 整包 buffer + 全量解压必然超限。这里：
 *   1. 读尾部 64KB 找 EOCD（结束目录），拿到中央目录偏移；
 *   2. 只读中央目录区段 → 逐条解析出 name/大小/本地头偏移（zipGuard 的输入）；
 *   3. 单条压缩数据走 R2 区间流与原生解码，逐块核对真实输出，不按目录扩大分配。
 * 任意时刻内存只有「一个文件的压缩+解压字节」，与 zip 总大小无关。
 *
 * zip64 不支持（EOCD 计数/尺寸出现 0xFFFF/0xFFFFFFFF 占位即拒绝）——
 * 2442 文件级别的音效库用不到 zip64。
 */
import { r2Range } from './r2';
import { MAX_ENTRIES, MAX_FILE_SIZE } from './zipGuard';
import { archiveFailure, readBoundedStream } from './archiveBudget';

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LH_SIG = 0x04034b50;
const EOCD_MIN = 22;
const TAIL_WINDOW = 66 * 1024; // EOCD 搜索窗口（注释最多 64KB）

export interface ZipEntry {
  name: string;
  dir: boolean;
  size: number; // 解压后
  compressed: number;
  method: number; // 0=store 8=deflate
  crc32: number;
  localOffset: number;
}

const fail = (status: number, message: string): Error & { status: number } => {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
};

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) =>
  (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

const crcTable = Uint32Array.from({length:256}, (_, value) => {
  for (let i=0; i<8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});
function verified(bytes: Uint8Array, entry: ZipEntry) {
  let checksum = 0xffffffff;
  for (let i=0; i<bytes.length; i++) checksum = crcTable[(checksum ^ bytes[i]) & 255] ^ (checksum >>> 8);
  if (((checksum ^ 0xffffffff) >>> 0) !== entry.crc32) throw fail(422, '压缩包文件 CRC32 校验失败');
  return bytes;
}

/** 在尾部窗口里反向搜 EOCD 签名，返回 { cdOffset, cdSize, count }。 */
function findEocd(tail: Uint8Array, totalSize: number) {
  for (let i = tail.length - EOCD_MIN; i >= 0; i--) {
    if (u32(tail, i) !== EOCD_SIG) continue;
    const count = u16(tail, i + 10);
    const cdSize = u32(tail, i + 12);
    const cdOffset = u32(tail, i + 16);
    const commentLen = u16(tail, i + 20);
    // 合法性：注释长度必须与窗口位置吻合；拒绝 zip64 占位值
    if (i + EOCD_MIN + commentLen !== tail.length) continue;
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw fail(422, '暂不支持 zip64 格式的压缩包');
    }
    if (cdOffset + cdSize > totalSize) throw fail(422, '压缩包目录损坏');
    if (count > MAX_ENTRIES || cdSize > 8 * 1024 * 1024) throw fail(422, '压缩包目录超过资源上限');
    return { cdOffset, cdSize, count };
  }
  throw fail(422, '不是有效的 zip 文件（找不到目录结尾）');
}

/** 解析中央目录区段 → 条目数组。 */
function parseCentralDirectory(cd: Uint8Array, count: number, exactSize = false): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let off = 0;
  for (let n = 0; n < count; n++) {
    if (off + 46 > cd.length || u32(cd, off) !== CD_SIG) {
      throw fail(422, '压缩包目录损坏');
    }
    const method = u16(cd, off + 10);
    const compressed = u32(cd, off + 20);
    const size = u32(cd, off + 24);
    const nameLen = u16(cd, off + 28);
    const extraLen = u16(cd, off + 30);
    const commentLen = u16(cd, off + 32);
    const localOffset = u32(cd, off + 42);
    if (off + 46 + nameLen + extraLen + commentLen > cd.length) throw fail(422, '压缩包目录损坏');
    if (u16(cd, off + 8) & 1) throw fail(422, '暂不支持加密压缩包');
    if (compressed === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      throw fail(422, '暂不支持 zip64 格式的压缩包');
    }
    const nameBytes = cd.subarray(off + 46, off + 46 + nameLen);
    const name = new TextDecoder().decode(nameBytes);
    entries.push({
      name,
      dir: name.endsWith('/'),
      size,
      compressed,
      method,
      crc32: u32(cd, off+16),
      localOffset,
    });
    off += 46 + nameLen + extraLen + commentLen;
  }
  if (exactSize && off!==cd.length) throw fail(422, '压缩包目录长度不符');
  return entries;
}

/** Admin exports are small enough to hold in memory. Use the same CRC-checked
 * member decoding and bounded streaming output as uploads. CRC only detects corruption. */
export function readMemoryZipDirectory(bytes:Uint8Array) {
  const {cdOffset,cdSize,count}=findEocd(bytes.subarray(Math.max(0,bytes.length-TAIL_WINDOW)),bytes.length);
  return {entries:parseCentralDirectory(bytes.subarray(cdOffset,cdOffset+cdSize),count,true),cdOffset};
}

export async function extractMemoryZipEntry(bytes:Uint8Array,e:ZipEntry,cdOffset:number,limit:number) {
  const o=e.localOffset;
  if(o+30>cdOffset || u32(bytes,o)!==LH_SIG || (u16(bytes,o+6)&1) || u16(bytes,o+8)!==e.method)
    throw fail(422,'备份 ZIP 本地文件头损坏');
  const nameSize=u16(bytes,o+26), start=o+30+nameSize+u16(bytes,o+28);
  if(start+e.compressed>cdOffset || e.size>limit ||
     new TextDecoder('utf-8',{fatal:true,ignoreBOM:false}).decode(bytes.subarray(o+30,o+30+nameSize))!==e.name ||
     (!(u16(bytes,o+6)&8) && (u32(bytes,o+14)!==e.crc32 || u32(bytes,o+18)!==e.compressed || u32(bytes,o+22)!==e.size)))
    throw fail(422,'备份 ZIP 条目长度或校验信息不一致');
  const raw=bytes.subarray(start,start+e.compressed);
  if(e.method===0 && raw.length===e.size) return verified(raw,e);
  if(e.method!==8) throw fail(422,'备份 ZIP 压缩方法或长度无效');
  const stream=new ReadableStream<Uint8Array>({start(c){c.enqueue(raw);c.close();}});
  return verified(await readBoundedStream(stream.pipeThrough(new DecompressionStream('deflate-raw')),limit,e.size),e);
}

/** 读取 R2 中 zip 对象的中央目录 → 条目描述列表（zipGuard 的输入）。 */
export async function readZipEntries(bucket: R2Bucket, key: string): Promise<ZipEntry[]> {
  const head = await bucket.head(key);
  if (!head) throw fail(404, 'zip 对象不存在');
  const total = head.size;
  if (total < EOCD_MIN) throw fail(422, '不是有效的 zip 文件（太小）');
  const tailLen = Math.min(TAIL_WINDOW, total);
  const tail = await r2Range(bucket, key, total - tailLen, tailLen);
  if (!tail) throw fail(404, 'zip 对象不存在');
  const { cdOffset, cdSize, count } = findEocd(tail, total);
  const cd = await r2Range(bucket, key, cdOffset, cdSize);
  if (!cd || cd.length < cdSize) throw fail(422, '压缩包目录读取失败');
  return parseCentralDirectory(cd, count);
}

/**
 * 解压单个条目（两次区间读：本地头 → 数据段）。
 * 目录大小只作为经校验的分配上界；真实输出必须完全一致，否则拒绝。
 */
export async function extractZipEntry(
  bucket: R2Bucket,
  key: string,
  entry: ZipEntry,
  limit = MAX_FILE_SIZE,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > limit) {
    throw archiveFailure(`单个文件超过解压资源预算：${entry.name}`);
  }
  if (!Number.isSafeInteger(entry.compressed) || entry.compressed < 0 ||
      !Number.isSafeInteger(entry.localOffset) || entry.localOffset < 0) throw fail(422, '压缩包目录损坏');
  const lh = await r2Range(bucket, key, entry.localOffset, 30);
  if (!lh || lh.length < 30 || u32(lh, 0) !== LH_SIG) {
    throw fail(422, `压缩包本地头损坏：${entry.name}`);
  }
  const dataStart = entry.localOffset + 30 + u16(lh, 26) + u16(lh, 28);
  const head = await bucket.head(key);
  if (!head || dataStart + entry.compressed > head.size) throw fail(422, `压缩包数据读取失败：${entry.name}`);
  if (entry.method !== 0 && entry.method !== 8) throw fail(422, `不支持的压缩方式（method=${entry.method}）：${entry.name}`);
  if (entry.compressed === 0) {
    if (entry.size === 0 && entry.method === 0) return verified(new Uint8Array(), entry);
    throw fail(422, `压缩包数据读取失败：${entry.name}`);
  }
  const obj = await bucket.get(key, { range: { offset: dataStart, length: entry.compressed } });
  if (!obj) throw fail(404, 'zip 对象不存在');
  try {
    const stream = entry.method === 0 ? obj.body : obj.body.pipeThrough(new DecompressionStream('deflate-raw'));
    return verified(await readBoundedStream(stream, limit, entry.size), entry);
  } catch (e: unknown) {
    if (typeof e === 'object' && e !== null && 'status' in e && (e as { status?: unknown }).status) throw e;
    throw fail(422, `解压失败：${entry.name}`);
  }
}
