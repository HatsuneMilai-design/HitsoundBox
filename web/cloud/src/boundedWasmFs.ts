/** Guard Emscripten MEMFS before write/truncate allocation; only exact approved paths. */
import { archiveFailure, type ArchiveOutputBudget } from './archiveBudget';

export function installBoundedOutputFs(fs: any, fileLimit: number, budget: ArchiveOutputBudget) {
  fs.writeFile('/out/.budget-probe', new Uint8Array());
  const node = fs.lookupPath('/out/.budget-probe').node;
  const streamOps = node.stream_ops;
  const nodeOps = node.node_ops;
  fs.unlink('/out/.budget-probe');
  const targets = new Map<string, number>();

  function check(n: any, end: number) {
    const declared = targets.get(fs.getPath(n));
    if (declared === undefined || !Number.isSafeInteger(end) || end < 0 || end > fileLimit || end > declared) {
      throw archiveFailure('7z 实际文件输出超过预算、目录声明或获准路径');
    }
    return declared;
  }
  const oldWrite = streamOps.write;
  const oldSetattr = nodeOps.setattr;
  const oldMmap = streamOps.mmap;
  const oldMsync = streamOps.msync;
  streamOps.write = (stream: any, buffer: Uint8Array, offset: number, length: number, position: number) => {
    const n = stream.node;
    const end = Math.max(n.usedBytes, position + length);
    const declared = check(n, end);
    if (!Number.isSafeInteger(length) || length < 0 || offset < 0 || offset + length > buffer.length) {
      throw archiveFailure('7z 写入范围非法');
    }
    budget.consume(length);
    // MEMFS's default expansion may overshoot the cap; clamp capacity before allocating.
    if (!n.contents || end > n.contents.length) {
      const capacity = Math.min(declared, fileLimit, Math.max(end, (n.contents?.length ?? 0) * 2));
      const grown = new Uint8Array(capacity);
      if (n.contents) grown.set(n.contents.subarray(0, n.usedBytes));
      n.contents = grown;
    }
    n.contents.set(buffer.subarray(offset, offset + length), position);
    n.usedBytes = end;
    n.mtime = n.ctime = Date.now();
    return length;
  };
  nodeOps.setattr = (n: any, attr: any) => {
    if (attr.size !== undefined) check(n, attr.size);
    return oldSetattr(n, attr);
  };
  // The current 7z implementation uses write; refuse alternate mapped-output paths.
  streamOps.mmap = (...args: any[]) => {
    if (targets.has(fs.getPath(args[0].node))) throw archiveFailure('7z 不支持内存映射输出');
    return oldMmap(...args);
  };
  streamOps.msync = (stream: any, buffer: Uint8Array, offset: number, length: number) =>
    streamOps.write(stream, buffer, 0, length, offset);

  return {
    select(path: string, size: number) {
      if (!Number.isSafeInteger(size) || size < 0 || size > fileLimit || size > budget.limit - budget.used) {
        throw archiveFailure('7z 文件超过解压资源预算');
      }
      targets.clear();
      targets.set(path, size);
    },
    selectMany(files: { path: string; size: number }[]) {
      targets.clear();
      let total = 0;
      for (const f of files) {
        if (!Number.isSafeInteger(f.size) || f.size < 0 || f.size > fileLimit || targets.has(f.path)) {
          throw archiveFailure('7z 文件超过解压资源预算');
        }
        total += f.size;
        if (total > budget.limit - budget.used) throw archiveFailure('7z 累计解压输出超过预算');
        targets.set(f.path, f.size);
      }
    },
    clear() { targets.clear(); },
    restore() { streamOps.write = oldWrite; nodeOps.setattr = oldSetattr; streamOps.mmap = oldMmap; streamOps.msync = oldMsync; },
  };
}
