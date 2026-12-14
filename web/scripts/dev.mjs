/**
 * dev.mjs — 本地开发：云端 Worker 本地运行 + Vite。
 *
 *   - Worker：`wrangler dev`（127.0.0.1:8787；D1 / R2 本地模拟，数据在 cloud/.wrangler/state；开启模拟登录
 *     /api/auth/mock?username=xxx[&role=admin|superadmin]）。与线上同一份代码（2026-10-08 起取代旧 Express server/）。
 *   - Vite：3000，/api、/sounds、/community、/sounds-extra 代理到 8787（见 vite.config.ts）。
 *   - 启动前在本地 D1 执行迁移（幂等）。本地没有音效数据时跑 `npm run dev:seed`。
 *
 * 额外参数转给 vite，例如 `npm run dev -- --port 7100`。
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLOUD = path.join(ROOT, 'cloud');
const viteArgs = process.argv.slice(2);

/** 同一 cloud/ 工作目录及持久化路径，使用独立的本地构建与资源绑定。 */
const wranglerArgs = (args) => [path.join(CLOUD, 'wrangler-run.cjs'), ...args, '--config', 'wrangler.dev.toml'];

// wrangler.toml 的 [assets] 指向 ../dist，目录不存在时 wrangler 拒绝启动
fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });

const migrate = spawnSync(process.execPath, wranglerArgs(['d1', 'migrations', 'apply', 'osl-db', '--local']), {
  cwd: CLOUD,
  stdio: ['ignore', 'inherit', 'inherit'],
  env: process.env,
});
if (migrate.status !== 0) {
  console.error('[dev] 本地 D1 迁移失败，见上方输出。');
  process.exit(migrate.status ?? 1);
}

const worker = spawn(
  process.execPath,
  wranglerArgs(['dev', '--local', '--port', '8787', '--ip', '127.0.0.1']),
  { cwd: CLOUD, stdio: 'inherit', env: process.env },
);

const vite = spawn('npx', ['vite', ...viteArgs], {
  cwd: ROOT,
  stdio: 'inherit',
  env: process.env,
  shell: process.platform === 'win32',
});

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of [vite, worker]) {
    if (child && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        /* already gone */
      }
    }
  }
  setTimeout(() => process.exit(code), 500).unref();
}

worker.on('exit', (code) => {
  if (!shuttingDown) {
    console.error(`[dev] Worker（wrangler dev）退出（code ${code}），一并关闭 vite。`);
    shutdown(code ?? 0);
  }
});
vite.on('exit', (code) => {
  if (!shuttingDown) shutdown(code ?? 0);
});
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
