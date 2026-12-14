/**
 * archiveReader.ts — 多格式压缩包统一读取器（zip/rar/7z/tar/tar.gz/tar.bz2/tar.xz）。
 *
 * 统一接口（zipGuard 直接消费 entries，scanArchiveObject 逐条 extract）：
 *   const arc = await openArchive(bucket, key, filename);
 *   arc.entries   → ZipEntryLike[]（name/dir/size/compressed）
 *   arc.extract(entry) → Uint8Array
 *   arc.dispose() → 释放 wasm 会话锁（rar）
 *
 * workerd 约束（调研结论，见 DESIGN.md §7）：
 *   - 禁止 WebAssembly.instantiate(字节) 与 eval/new Function；
 *   - wasm 必须走 CompiledWasm 模块规则：`import m from './wasm/x.wasm'` 得
 *     WebAssembly.Module，emscripten glue 用 instantiateWasm 回调接入；
 *   - esbuild 侧需要三个 onLoad 补丁（scripts/build.mjs）：
 *       patchEmbind —— node-unrar-js 的 createNamedFunction/craftInvokerFunction
 *                     依赖 new Function 代码生成，替换为直通 + 通用闭包调用器；
 *       patchXz     —— xz-decompress 内部 instantiate(字节) 改读全局预编译模块；
 *       patch7z     —— 7zz.umd.js 的 process.binding("constants") 在 workerd 未实现。
 *
 * 内存模型：ZIP 单条走R2区间流、固定输出buffer；其余格式整包输入与tar
 * 解压成品各32MiB；RAR逐文件、7z一次提取已批准清单并限制原生写入，生成WASM的工作内存
 * 亦硬顶32MiB。大容器需要转ZIP；所有实际保留输出还有共享累计预算。
 */
import { decodeBzip2 } from './boundedBzip2';
import { ArchiveOutputBudget, decodeGzip, readBoundedStream, resolveArchiveLimits, type ArchiveLimits } from './archiveBudget';
import { installBoundedOutputFs } from './boundedWasmFs';
import { XzReadableStream } from 'xz-decompress';
// @ts-expect-error 7zz.umd.js 无类型声明
import SevenZip from '7z-wasm/7zz.umd.js';
import unrarModule from './wasm/unrar.wasm';
import sevenZipModule from './wasm/7zz.wasm';
import xzModule from './wasm/xz.wasm';
import { getUnrar } from 'node-unrar-js/dist/js/unrar.singleton.js';
import { ExtractorData } from 'node-unrar-js/dist/js/ExtractorData.js';
import { readZipEntries, extractZipEntry, type ZipEntry } from './zipReader';
import { parseTarEntries, type TarEntry } from './tarReader';
import { r2Range } from './r2';
import { EXEC_RE, unsafeNameReason, type ZipEntryLike } from './zipGuard';

// ── workerd 顶层垫片 ─────────────────────────────────────────────────────────
// 7zz.umd.js 的 worker 分支读 self.location.href；xz-decompress 的实例化由
// patchXz 改读全局预编译模块。两者都需在模块加载期就位。
(globalThis as any).self ??= globalThis;
if (typeof (globalThis as any).self.location === 'undefined') {
  (globalThis as any).self.location = { href: 'file:///bundle.mjs' };
}
(globalThis as any).__OSL_XZ_MODULE__ = xzModule;

export type ArchiveFormat = 'zip' | 'rar' | '7z' | 'tar' | 'tar.gz' | 'tar.bz2' | 'tar.xz';

export const ARCHIVE_FORMAT_LABEL = 'zip / rar / 7z / tar / tar.gz / tar.bz2 / tar.xz';

const fail = (status: number, message: string) => {
  const err: any = new Error(message);
  err.status = status;
  return err;
};

// ── 格式识别：魔数优先，扩展名兜底 ────────────────────────────────────────────

const has = (b: Uint8Array, off: number, ...bytes: number[]) =>
  b.length >= off + bytes.length && bytes.every((v, i) => b[off + i] === v);

const ASCII = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** 扩展名 → 格式。多重扩展名先匹配长的。.osz（谱面包）不再支持上传，由 uploads.scanZipObject 拒收。 */
function formatFromFilename(filename: string): ArchiveFormat | null {
  const f = filename.toLowerCase();
  if (f.endsWith('.tar.gz') || f.endsWith('.tgz')) return 'tar.gz';
  if (f.endsWith('.tar.bz2')) return 'tar.bz2';
  if (f.endsWith('.tar.xz') || f.endsWith('.txz')) return 'tar.xz';
  if (f.endsWith('.zip')) return 'zip';
  if (f.endsWith('.rar')) return 'rar';
  if (f.endsWith('.7z')) return '7z';
  if (f.endsWith('.tar')) return 'tar';
  return null;
}

/**
 * 魔数 + 扩展名双重识别。魔数命中以魔数为准（内容优先于名字）；
 * 都不命中返回 null（调用方 422）。
 */
export function detectArchiveFormat(head: Uint8Array, filename = ''): ArchiveFormat | null {
  if (has(head, 0, 0x50, 0x4b, 0x03, 0x04) || has(head, 0, 0x50, 0x4b, 0x05, 0x06)) return 'zip';
  if (has(head, 0, ...ASCII('Rar!'), 0x1a, 0x07)) return 'rar'; // rar4/rar5 同前缀
  if (has(head, 0, 0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)) return '7z';
  if (has(head, 0, 0x1f, 0x8b)) return 'tar.gz';
  if (has(head, 0, ...ASCII('BZh'))) return 'tar.bz2';
  if (has(head, 0, 0xfd, ...ASCII('7zXZ'), 0x00)) return 'tar.xz';
  if (has(head, 257, ...ASCII('ustar'))) return 'tar';
  return formatFromFilename(filename);
}

// ── 统一句柄 ─────────────────────────────────────────────────────────────────

export interface ArchiveHandle<E extends ZipEntryLike = ZipEntryLike> {
  format: ArchiveFormat;
  entries: E[];
  prepareApproved?(entries: E[]): Promise<void>;
  extract(entry: E): Promise<Uint8Array>;
  dispose(): Promise<void>;
}

/** Format-neutral checks happen before any decoder creates file output. */
export function validateArchiveMetadata(entries: ZipEntryLike[], limits: ArchiveLimits) {
  if (entries.length > limits.maxEntries) throw fail(422, '压缩包文件数量超限');
  const names = new Set<string>();
  let declaredTotal = 0;
  for (const e of entries) {
    const bad = unsafeNameReason(e.name);
    if (bad) throw fail(422, bad);
    if (names.has(e.name)) throw fail(422, `压缩包有重复路径：${e.name}`);
    names.add(e.name);
    if (e.dir) continue;
    if (EXEC_RE.test(e.name)) throw fail(422, `包含可执行文件，已拒绝：${e.name}`);
    if (!Number.isSafeInteger(e.size) || e.size < 0 || !Number.isSafeInteger(e.compressed) || e.compressed < 0) {
      throw fail(422, `压缩包大小字段非法：${e.name}`);
    }
    if (e.size > limits.maxFileBytes) throw fail(422, `单个文件超过解压资源预算：${e.name}`);
    declaredTotal += e.size;
    if (declaredTotal > limits.maxTotalBytes) throw fail(422, '归档声明总量超过解压资源预算');
  }
}

/** 读 R2 对象头 N 字节用于魔数识别。 */
async function headBytes(bucket: R2Bucket, key: string, n: number): Promise<Uint8Array> {
  const b = await r2Range(bucket, key, 0, n);
  if (!b) throw fail(404, '压缩包对象不存在');
  return b;
}

async function wholeBytes(bucket: R2Bucket, key: string, limit: number): Promise<Uint8Array> {
  const head = await bucket.head(key);
  if (!head) throw fail(404, '压缩包对象不存在');
  if (head.size > limit) throw fail(422, '此格式整包读取超过32MiB内存预算，请转为ZIP');
  const obj = await bucket.get(key);
  if (!obj) throw fail(404, '压缩包对象不存在');
  return readBoundedStream(obj.body, limit, head.size);
}

/**
 * 打开 R2 里的压缩包对象。魔数从头部 264 字节识别（tar 的 ustar 在偏移 257）。
 * zip 不整包载入（区间读）；其余格式整包进内存。
 */
export async function openArchive(
  bucket: R2Bucket,
  key: string,
  filename = '',
  options: Partial<ArchiveLimits> = {},
): Promise<ArchiveHandle> {
  const limits = resolveArchiveLimits(options);
  const format = detectArchiveFormat(await headBytes(bucket, key, 264), filename);
  if (!format) {
    throw fail(422, `不支持的压缩包格式，支持 ${ARCHIVE_FORMAT_LABEL}`);
  }
  switch (format) {
    case 'zip':
      return openZip(bucket, key, limits);
    case 'tar':
      return openTar(await wholeBytes(bucket, key, Math.min(limits.maxInputBytes, limits.maxContainerBytes)), format, limits);
    case 'tar.gz':
      return openTar(await decodeGzip(new Response(await wholeBytes(bucket, key, limits.maxInputBytes)).body!, limits.maxContainerBytes), format, limits);
    case 'tar.bz2':
      return openTar(decodeBzip2(await wholeBytes(bucket, key, limits.maxInputBytes), limits.maxContainerBytes), format, limits);
    case 'tar.xz':
      return openTar(await decompressXz(await wholeBytes(bucket, key, limits.maxInputBytes), limits.maxContainerBytes), format, limits);
    case 'rar':
      return openRar(await wholeBytes(bucket, key, limits.maxInputBytes), limits);
    case '7z':
      return open7z(await wholeBytes(bucket, key, limits.maxInputBytes), limits);
  }
}

// ── zip：复用区间读实现 ──────────────────────────────────────────────────────

async function openZip(bucket: R2Bucket, key: string, limits: ArchiveLimits): Promise<ArchiveHandle<ZipEntry>> {
  const entries = await readZipEntries(bucket, key);
  // ZIP can skip unsupported/ignored entries without decoding them. Keep the caller's
  // formats-aware guard contract; enforce actual size at extract, not on skipped files.
  if (entries.length > limits.maxEntries) throw fail(422, '压缩包文件数量超限');
  const budget = new ArchiveOutputBudget(limits.maxTotalBytes, entries.reduce((n,e) => n + e.compressed, 0));
  return {
    format: 'zip',
    entries,
    extract: async (e) => {
      if (!entries.includes(e)) throw fail(422, '压缩包条目未登记');
      const out = await extractZipEntry(bucket, key, e, Math.min(limits.maxFileBytes, budget.limit - budget.used));
      budget.consume(out.length);
      return out;
    },
    dispose: async () => {},
  };
}

// ── tar（ustar + GNU 长名 'L' + pax 'x' 扩展头，解析逻辑位于 tarReader.ts）───

function openTar(buf: Uint8Array, format: ArchiveFormat, limits: ArchiveLimits): ArchiveHandle<TarEntry> {
  if (!has(buf, 257, ...ASCII('ustar'))) {
    throw fail(422, '解压后不是 tar 归档（仅支持 tar 容器）');
  }
  const entries = parseTarEntries(buf, limits.maxEntries);
  validateArchiveMetadata(entries, limits);
  const budget = new ArchiveOutputBudget(limits.maxTotalBytes, buf.length);
  return {
    format,
    entries,
    extract: async (e) => {
      if (!entries.includes(e)) throw fail(422, '压缩包条目未登记');
      budget.consume(e.size);
      return buf.subarray(e.offset, e.offset + e.size);
    },
    dispose: async () => {},
  };
}

// ── 容器解压（gz / bz2 / xz）─────────────────────────────────────────────────

async function decompressXz(buf: Uint8Array, limit: number): Promise<Uint8Array> {
  try {
    const rs = new XzReadableStream(new Response(buf).body!);
    // workerd 会在 async start 尚未 resolve 时提前 pull；等一拍让 wasm 初始化落定
    await new Promise((r) => setTimeout(r, 50));
    return await readBoundedStream(rs, limit);
  } catch (e: any) {
    if (e.status) throw e;
    throw fail(422, `xz 解压失败：${e?.message ?? e}`);
  }
}

// ── rar（node-unrar-js + CompiledWasm；embind 补丁见 scripts/build.mjs）──────

interface RarEntry extends ZipEntryLike {}

/** unrar 单例的 extractor 是模块级状态 → 用带租约的纯内存锁串行化，不跨请求 await 其他请求的 Promise。 */
const RAR_LOCK_TTL_MS = 30_000;
const RAR_WAIT_STEP_MS = 25;
const RAR_WAIT_MAX_MS = 10_000;
let rarLock: { token: symbol; until: number } | null = null;

function makeInstantiator(module: WebAssembly.Module) {
  return (imports: WebAssembly.Imports, cb: (i: WebAssembly.Instance) => void) => {
    WebAssembly.instantiate(module, imports).then(cb);
    return {};
  };
}

async function openRar(bytes: Uint8Array, limits: ArchiveLimits): Promise<ArchiveHandle<RarEntry>> {
  const deadline = Date.now() + RAR_WAIT_MAX_MS;
  while (rarLock && rarLock.until > Date.now()) {
    if (Date.now() >= deadline) throw fail(503, 'RAR 解压繁忙，请稍后重试');
    await new Promise((r) => setTimeout(r, RAR_WAIT_STEP_MS));
  }
  const token = Symbol('rar-lock');
  rarLock = { token, until: Date.now() + RAR_LOCK_TTL_MS };
  const release = () => {
    if (rarLock?.token === token) rarLock = null;
  };

  try {
    const unrar = await getUnrar({ instantiateWasm: makeInstantiator(unrarModule) } as any);
    // ExtractorData 构造函数类型写的是 ArrayBuffer，实际 Uint8Array 可用
    const extractor = new ExtractorData(unrar, bytes as any, '');
    unrar.extractor = extractor;

    const list = extractor.getFileList();
    if (list.arcHeader.flags.headerEncrypted) {
      (extractor as any).closeArc();
      throw fail(422, '暂不支持加密压缩包');
    }
    const entries: RarEntry[] = [];
    let encrypted = false;
    // fileHeaders 是生成器：必须遍历完，否则 wasm 内存泄漏
    for (const h of list.fileHeaders) {
      if (h.flags.encrypted) encrypted = true;
      entries.push({
        name: h.name,
        dir: Boolean(h.flags.directory),
        size: h.unpSize,
        compressed: h.packSize,
      });
      if (entries.length > limits.maxEntries) {
        // Close the native generator when refusing further directory growth.
        (extractor as any).closeArc();
        throw fail(422, '压缩包文件数量超限');
      }
    }

    if (encrypted) throw fail(422, '暂不支持加密条目');
    const fileLimit = Math.min(limits.maxFileBytes, limits.maxContainerBytes);
    validateArchiveMetadata(entries, { ...limits, maxFileBytes: fileLimit });
    const budget = new ArchiveOutputBudget(limits.maxTotalBytes, bytes.length);
    let target: RarEntry | null = null;
    let output = new Uint8Array();
    let written = 0;
    const rawExtractor = extractor as any;
    const baseCreate = rawExtractor.create.bind(extractor);
    rawExtractor.create = (name: string) => {
      if (!target || name !== target.name || target.size > fileLimit || target.size > budget.limit - budget.used) {
        throw fail(422, 'RAR 未获准的输出条目');
      }
      output = new Uint8Array(target.size);
      written = 0;
      const fd = baseCreate(name);
      const file = (extractor as any).dataFiles[(extractor as any).dataFileMap[fd]].file;
      file.readAll = () => output;
      return fd;
    };
    rawExtractor.write = (_fd: number, buf: number, size: number) => {
      if (!target || !Number.isSafeInteger(size) || size < 0 || written + size > target.size) {
        throw fail(422, 'RAR 实际输出超过解压资源预算或目录声明');
      }
      budget.consume(size);
      output.set(unrar.HEAPU8.subarray(buf, buf + size), written);
      written += size;
      return true;
    };

    return {
      format: 'rar',
      entries,
      extract: async (e) => {
        if (!entries.includes(e) || e.dir) throw fail(422, '压缩包条目未登记');
        target = e;
        try {
          const r = extractor.extract({ files: [e.name] });
          let out: Uint8Array | null = null;
          for (const f of r.files) {
            if (f.extraction && f.fileHeader.name === e.name) out = f.extraction;
          }
          if (!out || written !== e.size) throw fail(422, `RAR 实际大小与目录声明不符：${e.name}`);
          return out;
        } catch (err: any) {
          if (err.status) throw err;
          throw fail(422, `RAR 解压失败（损坏或超过内存预算）：${err?.message ?? err}`);
        } finally {
          target = null;
          output = new Uint8Array();
          // ExtractorData normally retains every extracted file for the entire session.
          const extractedName = rawExtractor.getExtractedFileName(e.name);
          for (const [fd, name] of Object.entries((extractor as any).dataFileMap)) {
            if (name === extractedName) delete (extractor as any).dataFileMap[fd];
          }
          delete (extractor as any).dataFiles[extractedName];
          if ((extractor as any)._archive) (extractor as any).closeArc();
        }
      },
      dispose: async () => release(),
    };
  } catch (e) {
    release();
    if ((e as any).status) throw e;
    throw fail(422, `rar 解压失败：${(e as any)?.message ?? e}`);
  }
}

// ── 7z（7z-wasm callMain 模式；list → guard → 只解批准文件）─────────────────

interface SevenEntry extends ZipEntryLike {}

/** 解析 `7z l -ba` 输出：date time attr size compressed name。 */
export function parse7zListing(stdout: string, maxEntries = 5000): SevenEntry[] {
  const entries: SevenEntry[] = [];
  for (const line of stdout.split('\n')) {
    const m = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (\S+)\s+(\d*)\s+(\d*)\s*(.*)$/.exec(
      line.trimEnd(),
    );
    if (!m) continue;
    const attr = m[2];
    const name = m[5];
    if (!name) continue;
    entries.push({
      name,
      dir: attr.includes('D'),
      size: Number(m[3] || 0),
      compressed: Number(m[4] || 0),
    });
    if (entries.length > maxEntries) throw fail(422, '压缩包文件数量超限');
  }
  return entries;
}

async function open7z(bytes: Uint8Array, limits: ArchiveLimits): Promise<ArchiveHandle<SevenEntry>> {
  let stdout = '';
  let listing = true;
  const sz = await SevenZip({
    instantiateWasm: makeInstantiator(sevenZipModule),
    print: (s: string) => {
      if (listing) {
        if (stdout.length + s.length > 1024 * 1024) throw fail(422, '7z 目录超过资源上限');
        stdout += s + '\n';
      }
    },
    printErr: () => {},
  });
  sz.FS.mkdir('/in');
  sz.FS.writeFile('/in/pack.7z', bytes);

  // 1) 只列目录（不解压）：先拿元数据给 zipGuard
  let code = 0;
  try {
    code = sz.callMain(['l', '-ba', '/in/pack.7z']);
  } catch (e: any) {
    throw fail(422, `7z 解析失败：${e?.message ?? e}`);
  }
  if (code !== 0) throw fail(422, '7z 解析失败（损坏或加密）');
  const entries = parse7zListing(stdout, limits.maxEntries);
  if (entries.length === 0) throw fail(422, '7z 目录为空或无法解析');
  const fileLimit = Math.min(limits.maxFileBytes, limits.maxContainerBytes);
  validateArchiveMetadata(entries, { ...limits, maxFileBytes: fileLimit });
  // Solid blocks may decode skipped predecessors internally. Bound the whole declaration,
  // including non-audio files; output FS and native memory enforce actual allocations.
  if (entries.reduce((n,e) => n + (e.dir ? 0 : e.size), 0) > limits.maxContainerBytes) {
    throw fail(422, '7z 解码容器声明超过32MiB内存预算，请转为ZIP');
  }
  listing = false;
  stdout = '';
  sz.FS.mkdir('/out');
  sz.FS.writeFile('/in/approved.txt', new Uint8Array());
  const budget = new ArchiveOutputBudget(limits.maxTotalBytes, bytes.length);
  const outputFs = installBoundedOutputFs(sz.FS, fileLimit, budget);
  let prepared = false;
  const approved = new Set<SevenEntry>();

  async function prepareApproved(files: SevenEntry[]) {
    if (prepared) throw fail(422, '7z 批量提取已经开始');
    prepared = true;
    for (const e of files) {
      if (!entries.includes(e) || e.dir || approved.has(e) || /[\r\n]/.test(e.name)) {
        throw fail(422, '7z 获准条目非法');
      }
      approved.add(e);
    }
    outputFs.selectMany(files.map(e => ({ path:`/out/${e.name}`, size:e.size })));
    const listBytes = new TextEncoder().encode(files.map(e => e.name).join('\n') + '\n');
    if (listBytes.length > 1024 * 1024) throw fail(422, '7z 提取清单超过资源上限');
    const listNode = sz.FS.lookupPath('/in/approved.txt').node;
    listNode.contents = listBytes;
    listNode.usedBytes = listBytes.length;
    try {
      // One decoder pass for solid archives. -spd makes each allowlist name literal.
      const code = sz.callMain(['x', '-spd', '-y', '-o/out', '-i@/in/approved.txt', '/in/pack.7z']);
      if (code !== 0) throw fail(422, '7z 解压失败（损坏、超出内存预算或需要密码）');
    } catch (err: any) {
      if (err.status) throw err;
      throw fail(422, `7z 解压失败：${err?.message ?? err}`);
    }
  }

  return {
    format: '7z',
    entries,
    prepareApproved,
    extract: async (e) => {
      if (!entries.includes(e) || e.dir) throw fail(422, '压缩包条目未登记');
      if (!prepared) await prepareApproved(entries.filter(e => !e.dir));
      if (!approved.has(e)) throw fail(422, '7z 条目未获准提取');
      const p = `/out/${e.name}`;
      try {
        const n = sz.FS.lookupPath(p).node;
        if (!sz.FS.isFile(n.mode) || n.usedBytes !== e.size) throw fail(422, `7z 实际大小与目录声明不符：${e.name}`);
        // Return a view, then unlink the node. Avoid readFile's second full-size copy.
        return n.contents ? n.contents.subarray(0, n.usedBytes) : new Uint8Array();
      } catch (err: any) {
        if (err.status) throw err;
        throw fail(422, `7z 解压失败：${err?.message ?? err}`);
      } finally {
        try { sz.FS.unlink(p); } catch { /* No output was created on early rejection. */ }
      }
    },
    dispose: async () => {
      for (const e of approved) { try { sz.FS.unlink(`/out/${e.name}`); } catch { /* already consumed */ } }
      outputFs.clear();
      outputFs.restore();
    },
  };
}
