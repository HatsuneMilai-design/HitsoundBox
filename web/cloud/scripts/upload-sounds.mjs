/**
 * upload-sounds.mjs — 把本地音效目录整树上传到 R2 桶（sounds/<posix 相对路径>）。
 *
 * 用法（在 cloud/ 目录下）：
 *   node scripts/upload-sounds.mjs [--src "I:\音效\_backup_flat_state"] [--bucket osl-sounds]
 *                                  [--concurrency 8] [--dry-run]
 *
 * 行为：
 *   - 递归收集 --src 下全部文件；key = sounds/<相对路径（/ 分隔）>；
 *   - 并发 8 个子进程跑 `npx wrangler r2 object put <bucket>/<key> --file <abs> --remote`；
 *   - 每个文件失败重试 3 次；进度写入 migrate-out/upload-sounds.progress.json，
 *     中断后重跑自动续传（已成功的 key 跳过）；
 *   - 全部成功后，把 ../data/audio.json 与 ../data/tree.json 传到 R2 data/ 前缀
 *     （前端 /api/sounds、/api/tree 读它们）；--with-index=false 可跳过。
 *   - 对 --src 只读，绝不写本地目录。
 */
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLOUD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_ROOT = path.resolve(CLOUD_DIR, '..');

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const SRC = opt('src', 'I:\\音效\\_backup_flat_state');
const BUCKET = opt('bucket', 'osl-sounds');
const CONCURRENCY = Math.max(1, Number(opt('concurrency', '8')) || 8);
const DRY_RUN = args.includes('--dry-run');
const WITH_INDEX = opt('with-index', 'true') !== 'false';
const PROGRESS_FILE = path.join(CLOUD_DIR, 'migrate-out', 'upload-sounds.progress.json');

/** 递归收集文件（posix 相对路径 + 绝对路径）。 */
function walk(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) out.push(...walk(abs, base));
    else if (st.isFile() && st.size > 0) {
      out.push({ rel: path.relative(base, abs).split(path.sep).join('/'), abs, size: st.size });
    }
  }
  return out;
}

/** wrangler 的 JS 入口：直接用 node 启动，shell:false 以 argv 数组传参，
 *  避免 Windows 下 shell:true 拼字符串把含空格/特殊字符的路径拆碎。 */
const WRANGLER_JS = path.join(CLOUD_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

/** 跑一次 wrangler r2 object put；失败抛出。 */
function putObject(key, abs) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [WRANGLER_JS, 'r2', 'object', 'put', `${BUCKET}/${key}`, '--file', abs, '--remote'],
      { cwd: CLOUD_DIR, stdio: ['ignore', 'pipe', 'pipe'], shell: false },
    );
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`exit ${code}: ${err.slice(-300)}`)),
    );
  });
}

async function putWithRetry(key, abs, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await putObject(key, abs);
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  throw last;
}

if (!existsSync(SRC)) {
  console.error(`源目录不存在：${SRC}`);
  process.exit(1);
}
mkdirSync(path.dirname(PROGRESS_FILE), { recursive: true });
const done = new Set(
  existsSync(PROGRESS_FILE) ? JSON.parse(readFileSync(PROGRESS_FILE, 'utf8')).done ?? [] : [],
);
const saveProgress = () =>
  writeFileSync(PROGRESS_FILE, JSON.stringify({ done: [...done], savedAt: new Date().toISOString() }));

const files = walk(SRC).sort((a, b) => a.rel.localeCompare(b.rel));

// 硬保护：wrangler r2 object put 的 objectPath 参数把 # 当 URL fragment 截断，
// 含 # 的 key 会被静默写到截断后的错误键上（2026-09 曾因此丢 1347 个文件，
// 后走 Workers 绑定端点重传修复——绑定本身能正确处理 # 键，wrangler CLI 不能）。
// 所以含 # 的文件一律拒绝经此脚本上传，防止再次静默损坏。
const hashFiles = files.filter((f) => f.rel.includes('#'));
if (hashFiles.length && !DRY_RUN) {
  console.error(`有 ${hashFiles.length} 个文件路径含 #（如 ${hashFiles[0].rel}）。`);
  console.error('wrangler CLI 会把 # 后的部分截断导致传错键，本脚本拒绝上传它们。');
  console.error('请改用 Workers 绑定通道（如临时 repair 端点 + wrangler dev/代理）上传这批文件。');
  process.exit(1);
}

const todo = files.filter((f) => !done.has(`sounds/${f.rel}`));
const totalBytes = files.reduce((s, f) => s + f.size, 0);
console.log(`源目录：${SRC}`);
console.log(`文件：${files.length} 个，共 ${(totalBytes / 1024 / 1024).toFixed(1)} MB`);
console.log(`待传：${todo.length} 个（已完成 ${done.size} 个，断点续传）`);
if (DRY_RUN) {
  console.log('\n--dry-run：只列出前 20 个 key，不上传');
  for (const f of todo.slice(0, 20)) console.log(`  sounds/${f.rel}`);
  process.exit(0);
}

let finished = 0;
const failures = [];
// 简单队列：原子取索引（JS 单线程，cursor++ 无竞争）
let cursor = 0;
const next = () => (cursor < todo.length ? todo[cursor++] : null);
const workers = Array.from({ length: CONCURRENCY }, async () => {
  for (;;) {
    const f = next();
    if (!f) return;
    const key = `sounds/${f.rel}`;
    try {
      await putWithRetry(key, f.abs);
      done.add(key);
      finished++;
      if (finished % 50 === 0 || finished === todo.length) {
        saveProgress();
        console.log(`  ${finished}/${todo.length}（最近：${key}）`);
      }
    } catch (e) {
      failures.push({ key, error: String(e) });
      console.error(`  FAIL ${key}: ${String(e).slice(0, 200)}`);
    }
  }
});
await Promise.all(workers);
saveProgress();

if (failures.length) {
  console.error(`\n${failures.length} 个文件失败（重跑本脚本可续传）：`);
  for (const f of failures.slice(0, 10)) console.error(`  ${f.key}`);
  process.exit(1);
}
console.log(`\n音频上传完成：${finished} 个文件。`);

if (WITH_INDEX) {
  for (const name of ['audio.json', 'tree.json']) {
    const abs = path.join(PROJECT_ROOT, 'data', name);
    if (!existsSync(abs)) {
      console.error(`缺少 ${abs}——先在项目根跑 npm run scan 生成`);
      process.exit(1);
    }
    await putWithRetry(`data/${name}`, abs);
    console.log(`  data/${name} 已上传`);
  }
}
console.log('全部完成 ✔');
