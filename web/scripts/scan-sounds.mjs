/**
 * scan-sounds.mjs — 扫描官方音效目录，生成 data/audio.json 与 data/tree.json（`npm run scan`）。
 * 只读：绝不写 / 移动 / 改名音效目录里的任何东西。
 *
 * 2026-10-08 由 server/scanner.mjs 迁出（旧 Express server/ 退役），输出格式逐字不变——
 * cloud/scripts/upload-sounds.mjs 把这两个文件传到 R2 data/ 前缀（前端 /api/sounds、/api/tree 读）。
 * 线上也可以不用本脚本：管理后台「重建索引」（/api/admin/reindex）直接按 R2 sounds/ 重建。
 *
 * 音效目录：环境变量 SOUNDS_DIR > 项目根 sounds.config.json 的 soundsDir > <项目根>/Sounds。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AUDIO_EXTS = new Set(['.wav', '.mp3', '.ogg', '.flac', '.m4a', '.aif', '.aiff']);

/** 音效目录解析：SOUNDS_DIR > sounds.config.json > <root>/Sounds。 */
export function resolveSoundsDir(root = PROJECT_ROOT, env = process.env) {
  if (env.SOUNDS_DIR && env.SOUNDS_DIR.trim()) return path.resolve(env.SOUNDS_DIR.trim());
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'sounds.config.json'), 'utf8'));
    if (cfg.soundsDir && typeof cfg.soundsDir === 'string') return path.resolve(cfg.soundsDir);
  } catch {
    /* 无配置文件 */
  }
  return path.join(root, 'Sounds');
}

/** 递归收集音频文件。 */
async function walk(dir, stats) {
  const out = [];
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (err) {
    console.warn(`  [skip] cannot read dir ${dir}: ${err.message}`);
    stats.skippedDirs++;
    return out;
  }
  for (const ent of entries) {
    const abs = path.join(dir, ent.name);
    try {
      if (ent.isDirectory()) {
        out.push(...(await walk(abs, stats)));
      } else if (ent.isFile()) {
        if (AUDIO_EXTS.has(path.extname(ent.name).toLowerCase())) out.push(abs);
        else stats.skippedFiles++;
      }
      // symlinks / others ignored
    } catch (err) {
      console.warn(`  [skip] ${abs}: ${err.message}`);
      stats.skippedFiles++;
    }
  }
  return out;
}

const toPosix = (p) => p.split(path.sep).join('/');

/** 扫描目录 → { audioJson, tree, stats }（不写文件）。 */
export async function scanSounds(soundsDir, { onProgress } = {}) {
  const { parseFile } = await import('music-metadata');
  const stats = { skippedFiles: 0, skippedDirs: 0, durationFailures: 0 };
  const absFiles = await walk(soundsDir, stats);

  const sounds = [];
  let i = 0;
  for (const abs of absFiles) {
    i++;
    const relPosix = toPosix(path.relative(soundsDir, abs));
    const name = path.basename(abs);
    const dirPosix = toPosix(path.dirname(path.relative(soundsDir, abs)));
    const category = dirPosix === '.' ? '' : dirPosix;
    const format = path.extname(abs).slice(1).toLowerCase();
    let size = 0;
    try {
      size = (await fsp.stat(abs)).size;
    } catch {
      stats.skippedFiles++;
      continue;
    }
    let duration = null;
    try {
      const meta = await parseFile(abs, { duration: true });
      duration =
        typeof meta.format.duration === 'number' && Number.isFinite(meta.format.duration) ? meta.format.duration : null;
    } catch {
      stats.durationFailures++;
      duration = null;
    }
    sounds.push({ name, path: relPosix, category, format, size, duration });
    if (onProgress && i % 250 === 0) onProgress(i, absFiles.length);
  }

  sounds.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  // 分类树：count 沿祖先链逐级累加，files = 本目录直属文件数
  const root = { name: '', path: '', count: 0, files: 0, children: [] };
  const nodeByPath = new Map([['', root]]);
  const ensureNode = (relDir) => {
    if (nodeByPath.has(relDir)) return nodeByPath.get(relDir);
    const parentDir = relDir.includes('/') ? relDir.slice(0, relDir.lastIndexOf('/')) : '';
    const parent = ensureNode(parentDir);
    const node = { name: relDir.slice(relDir.lastIndexOf('/') + 1), path: relDir, count: 0, files: 0, children: [] };
    parent.children.push(node);
    nodeByPath.set(relDir, node);
    return node;
  };
  for (const s of sounds) {
    let dir = s.category;
    ensureNode(dir);
    nodeByPath.get(dir).files++;
    while (true) {
      nodeByPath.get(dir).count++;
      if (dir === '') break;
      dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
    }
  }
  const sortTree = (node) => {
    node.children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    node.children.forEach(sortTree);
  };
  sortTree(root);

  const audioJson = { generatedAt: new Date().toISOString(), soundsDir, count: sounds.length, sounds };
  return { audioJson, tree: root, stats };
}

async function main() {
  const startedAt = Date.now();
  const soundsDir = resolveSoundsDir();
  console.log(`Scanning sounds dir: ${soundsDir}`);
  if (!fs.existsSync(soundsDir)) {
    console.error(`ERROR: sounds dir does not exist: ${soundsDir}`);
    process.exit(1);
  }
  const { audioJson, tree, stats } = await scanSounds(soundsDir, {
    onProgress: (i, n) => console.log(`  ... ${i}/${n}`),
  });
  const dataDir = path.join(PROJECT_ROOT, 'data');
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.writeFile(path.join(dataDir, 'audio.json'), JSON.stringify(audioJson));
  await fsp.writeFile(path.join(dataDir, 'tree.json'), JSON.stringify(tree, null, 2));

  const secs = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log('────────────────────────────────────');
  console.log(`Indexed:    ${audioJson.count} audio files`);
  console.log(`Skipped:    ${stats.skippedFiles} non-audio/unreadable files, ${stats.skippedDirs} unreadable dirs`);
  console.log(`Duration:   ${stats.durationFailures} per-file duration failures (null)`);
  console.log(`Took:       ${secs}s`);
  console.log('Wrote:      data/audio.json, data/tree.json');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('Scan failed:', err);
    process.exit(1);
  });
}
