// 正式静态资源与本地探针隔离（2026-10-12）：禁止 Vite 整包复制 public，
// 只复制 productionArtifacts.mjs 中登记的正式资源，并在构建末尾检查实际 JS。
// dev server 仍从完整 public/ 提供本地测试谱面和探针。
// 旧名称排除工具保留兼容；生产构建使用白名单，不再依赖测试文件的命名习惯。
import { existsSync, readdirSync, rmSync } from 'fs';
import path from 'path';
import type { Plugin } from 'vite';
import { assertProductionFrontend, copyProductionPublicAssets } from './productionArtifacts.mjs';

/** public/ 下整目录开发专用。 */
const DEV_ONLY_DIRS = ['tmp-phase9'];
/** public/ 根目录的诊断页。 */
const DEV_ONLY_ROOT_FILE_RE = /^[^/]+-probe\.html$/;

/** 相对 public/（= dist/）根的路径是否开发专用。 */
export function isDevOnlyPublicPath(rel: string): boolean {
  const p = rel.replace(/\\/g, '/');
  const top = p.split('/')[0];
  if (DEV_ONLY_DIRS.includes(top)) return true;
  return DEV_ONLY_ROOT_FILE_RE.test(p);
}

/** 从构建产物目录删除开发专用资源（只看顶层条目），返回删掉的顶层相对路径。 */
export function removeDevOnlyAssets(outDir: string): string[] {
  if (!existsSync(outDir)) return [];
  const removed: string[] = [];
  for (const name of readdirSync(outDir)) {
    if (!isDevOnlyPublicPath(name)) continue;
    rmSync(path.join(outDir, name), { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

/** Vite build 只复制登记的正式 public 资源；本地 dev 仍使用完整 public。 */
export function excludeDevOnlyAssets(): Plugin {
  let outDir = '';
  let publicDir = '';
  return {
    name: 'osl-exclude-dev-only-assets',
    apply: 'build',
    config() {
      return { build: { copyPublicDir: false } };
    },
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
      publicDir = config.publicDir;
      if (config.build.copyPublicDir) throw new Error('Production public assets must use the explicit allowlist');
    },
    closeBundle: {
      sequential: true,
      handler() {
        const copied = copyProductionPublicAssets(publicDir, outDir);
        this.info?.(`已复制 ${copied.length} 个正式静态资源，其他 public 文件仅留本地`);
      },
    },
  };
}

/** 放在 _headers 插件之后，防止污染的正式构建进入部署步骤。 */
export function verifyProductionArtifacts(): Plugin {
  let outDir = '';
  return {
    name: 'osl-verify-production-artifacts',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle: {
      sequential: true,
      handler() {
        const result = assertProductionFrontend(outDir);
        this.info?.(`生产资源隔离检查通过：${result.files} 个文件`);
      },
    },
  };
}
