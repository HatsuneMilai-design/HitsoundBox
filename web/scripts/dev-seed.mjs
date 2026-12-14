/**
 * dev-seed.mjs — 给本地开发环境灌官方音效并重建索引（`npm run dev:seed`；需先在另一个终端 `npm run dev`）。
 *
 *   npm run dev:seed                    默认灌入合成的轻量测试音效（或本地存在的 <项目根>/Sounds，几秒完成）
 *   npm run dev:seed -- --src <目录>    灌指定目录（如 sounds.config.json 里的完整官方库；文件多时较慢）
 *   其他参数：--base <Worker 地址>（默认 http://127.0.0.1:8787）、--concurrency <并发>、--persist-to <本地存储目录>
 *
 * 做法：生成「key → 文件」清单，一次 `wrangler r2 bulk put osl-sounds --local` 写进本地 R2（单进程内并发；
 * 本地模拟存储不支持多进程同时写），
 * 然后以本地模拟超级管理员调 /api/admin/reindex——与线上「重建索引」同一段代码生成 audio.json / tree.json
 * 与官方库文件行。只写本地模拟存储（cloud/.wrangler/state），不碰线上。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localWorkerBase, fetchLocalWorker } from './localWorker.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLOUD = path.join(ROOT, 'cloud');
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const explicitSrc = opt('src', null);
const DEFAULT_SRC = path.join(ROOT, 'Sounds');
const RAW_BASE = opt('base', 'http://127.0.0.1:8787');
const CONCURRENCY = Number(opt('concurrency', '20'));
/** 本地存储目录（默认与 npm run dev 相同；测试时可指向隔离目录，需与 wrangler dev 的 --persist-to 一致）。 */
const PERSIST = opt('persist-to', null);
const AUDIO_EXTS = new Set(['.wav', '.mp3', '.ogg']);

function buildSynthWav(freq = 440, sec = 0.08, rate = 16000) {
  const count = Math.max(1, Math.round(sec * rate));
  const buf = Buffer.alloc(44 + count * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + count * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) {
    const env = Math.exp((-5 * i) / count);
    const sample = Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * env * 12000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

function createSyntheticSoundsDir() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hsb-dev-seed-'));
  const specs = [
    ['Cursor/cursor-click.wav', 960],
    ['Cursor/cursor-hover.wav', 720],
    ['HitSounds/Clap/clap-hitclap.wav', 620],
    ['HitSounds/Clap/clap-hitnormal.wav', 480],
    ['HitSounds/Drum/drum-hitclap.wav', 540],
    ['HitSounds/Drum/drum-hitfinish.wav', 220],
    ['HitSounds/Drum/drum-hitnormal.wav', 180],
    ['HitSounds/Drum/drum-hitwhistle.wav', 880],
    ['HitSounds/Drum/drum-slidertick.wav', 660],
    ['HitSounds/Soft/soft-hitclap.wav', 510],
    ['HitSounds/Soft/soft-hitfinish.wav', 260],
    ['HitSounds/Soft/soft-hitnormal.wav', 320],
    ['HitSounds/Soft/soft-hitwhistle.wav', 820],
    ['HitSounds/Soft/soft-slidertick.wav', 600],
    ['Misc/metronome.wav', 1000],
    ['Misc/spinner-spin.wav', 440],
    ['UI/ui-back.wav', 360],
    ['UI/ui-confirm.wav', 760],
    ['UI/ui-select.wav', 580],
  ];
  for (const [rel, freq] of specs) {
    const target = path.join(tmpDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buildSynthWav(freq));
  }
  return tmpDir;
}

function walk(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(abs));
    else if (ent.isFile() && AUDIO_EXTS.has(path.extname(ent.name).toLowerCase())) out.push(abs);
  }
  return out;
}

/** 一次 bulk put（wrangler 单进程内并发）。 */
function bulkPutLocal(listFile) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        path.join(CLOUD, 'wrangler-run.cjs'),
        'r2', 'bulk', 'put', 'osl-sounds',
        '--filename', listFile,
        '--concurrency', String(Math.max(1, CONCURRENCY)),
        '--local', '--config', 'wrangler.dev.toml',
        ...(PERSIST ? ['--persist-to', PERSIST] : []),
      ],
      { cwd: CLOUD, stdio: 'inherit' },
    );
    child.on('exit', (code) => resolve(code === 0));
  });
}

async function main() {
  const BASE = localWorkerBase(RAW_BASE);
  try {
    const health = await fetchLocalWorker(BASE, '/api/health');
    if (!health.ok) throw new Error(String(health.status));
  } catch {
    console.error(`[dev:seed] 连不上 ${BASE}——请先在另一个终端运行 npm run dev。`);
    process.exit(1);
  }
  let srcDir = explicitSrc ? path.resolve(explicitSrc) : DEFAULT_SRC;
  let tempDir = null;
  if (!fs.existsSync(srcDir)) {
    if (explicitSrc) {
      console.error(`[dev:seed] 目录不存在：${srcDir}`);
      process.exit(1);
    }
    tempDir = createSyntheticSoundsDir();
    srcDir = tempDir;
    console.log(`[dev:seed] 未发现 ${DEFAULT_SRC}，已动态生成本地合成测试音效目录。`);
  }
  try {
    const files = walk(srcDir);
    console.log(`[dev:seed] ${srcDir} → 本地 R2 sounds/（${files.length} 个音频）`);
    const entries = files.map((file) => ({ key: `sounds/${path.relative(srcDir, file).split(path.sep).join('/')}`, file }));
    const listFile = path.join(CLOUD, '.wrangler', 'dev-seed-list.json');
    fs.mkdirSync(path.dirname(listFile), { recursive: true });
    fs.writeFileSync(listFile, JSON.stringify(entries));
    const ok = await bulkPutLocal(listFile);
    fs.rmSync(listFile, { force: true });
    if (!ok) {
      console.error('[dev:seed] 写入本地 R2 失败，见上方 wrangler 输出。');
      process.exit(1);
    }
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }

  // 本地模拟超级管理员（只在 wrangler dev 开了 OSU_MOCK_AUTH 时存在）→ 重建索引
  const login = await fetchLocalWorker(BASE, '/api/auth/mock?username=dev-superadmin&osu_id=100001&role=superadmin', {
    redirect: 'manual',
  });
  const location = login.headers.get('location');
  if (location && new URL(location, BASE).origin !== BASE) throw new Error('[dev:seed] 拒绝离开本机的登录跳转。');
  const cookie = /osl_session=[^;]+/.exec(login.headers.get('set-cookie') ?? '')?.[0];
  if (!cookie) {
    console.error('[dev:seed] 模拟登录失败（请使用 npm run dev 或 wrangler.dev.toml 的本机配置）。');
    process.exit(1);
  }
  const res = await fetchLocalWorker(BASE, '/api/admin/reindex', { method: 'POST', headers: { Cookie: cookie } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`[dev:seed] 重建索引失败（HTTP ${res.status}）：${JSON.stringify(body)}`);
    process.exit(1);
  }
  console.log(`[dev:seed] 完成：${JSON.stringify(body)}`);
}

main().catch((err) => {
  console.error('[dev:seed] 失败：', err);
  process.exit(1);
});
