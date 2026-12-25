/**
 * rarExtractor.ts — node-unrar-js 单例锁与受控提取句柄（无 .wasm 静态导入，便于独立单测与复用）。
 */
import { ArchiveOutputBudget, type ArchiveLimits } from './archiveBudget';
import type { ZipEntryLike } from './zipGuard';

const fail = (status: number, message: string) => {
  const err: any = new Error(message);
  err.status = status;
  return err;
};

export interface RarEntry extends ZipEntryLike {}

export interface RarRuntimeDeps {
  getUnrar: (options?: any) => Promise<any>;
  ExtractorData: new (unrar: any, bytes: any, password: string) => any;
  instantiateWasm?: unknown;
  validateMetadata: (entries: ZipEntryLike[], limits: ArchiveLimits) => void;
}

export interface RarArchiveHandle {
  format: 'rar';
  entries: RarEntry[];
  extract(entry: RarEntry): Promise<Uint8Array>;
  dispose(): Promise<void>;
}

/** unrar 单例的 extractor 是模块级状态 → 用带租约的纯内存锁串行化，不跨请求 await 其他请求的 Promise。 */
export const RAR_LOCK_TTL_MS = 30_000;
const RAR_WAIT_STEP_MS = 25;
const RAR_WAIT_MAX_MS = 10_000;
let rarLock: { token: symbol; until: number } | null = null;

export async function openRarArchive(
  bytes: Uint8Array,
  limits: ArchiveLimits,
  deps: RarRuntimeDeps,
): Promise<RarArchiveHandle> {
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
  const assertOwnedAndRenew = () => {
    if (rarLock?.token !== token) {
      throw fail(503, 'RAR 解压会话锁已失效，请重新上传');
    }
    rarLock.until = Date.now() + RAR_LOCK_TTL_MS;
  };

  try {
    const unrar = await deps.getUnrar(deps.instantiateWasm ? { instantiateWasm: deps.instantiateWasm } : undefined);
    assertOwnedAndRenew();
    // ExtractorData 构造函数类型写的是 ArrayBuffer，实际 Uint8Array 可用
    const extractor = new deps.ExtractorData(unrar, bytes as any, '');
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
    assertOwnedAndRenew();
    const fileLimit = Math.min(limits.maxFileBytes, limits.maxContainerBytes);
    deps.validateMetadata(entries, { ...limits, maxFileBytes: fileLimit });
    const budget = new ArchiveOutputBudget(limits.maxTotalBytes, bytes.length);
    let target: RarEntry | null = null;
    let output = new Uint8Array();
    let written = 0;
    const rawExtractor = extractor as any;
    const baseCreate = rawExtractor.create.bind(extractor);
    rawExtractor.create = (name: string) => {
      assertOwnedAndRenew();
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
      assertOwnedAndRenew();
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
        // Ownership fence: never touch shared unrar.extractor after losing rarLock, and renew TTL while active.
        assertOwnedAndRenew();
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
          if (rarLock?.token === token) {
            // ExtractorData normally retains every extracted file for the entire session.
            const extractedName = rawExtractor.getExtractedFileName(e.name);
            for (const [fd, name] of Object.entries((extractor as any).dataFileMap)) {
              if (name === extractedName) delete (extractor as any).dataFileMap[fd];
            }
            delete (extractor as any).dataFiles[extractedName];
            if ((extractor as any)._archive) (extractor as any).closeArc();
            rarLock.until = Date.now() + RAR_LOCK_TTL_MS;
          }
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
