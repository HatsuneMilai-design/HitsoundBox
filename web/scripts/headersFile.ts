// 生产构建写出 dist/_headers（2026-10-09 省额度）：静态资源不再经过 Worker（wrangler.toml run_worker_first 路径列表），
// 安全头与长缓存改由 Workers 静态资源的 _headers 规则加；内容来自 cloud/src/securityHeaders.ts（与 Worker 同一来源）。
import { writeFileSync } from 'fs';
import path from 'path';
import type { Plugin } from 'vite';
import { renderHeadersFile } from '../cloud/src/securityHeaders';

export function emitHeadersFile(): Plugin {
  let outDir = '';
  return {
    name: 'osl-headers-file',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle: {
      sequential: true,
      handler() {
        writeFileSync(path.join(outDir, '_headers'), renderHeadersFile());
        this.info?.('已写出 _headers（安全头 + 静态资源长缓存）');
      },
    },
  };
}
