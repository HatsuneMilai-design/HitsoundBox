import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { zipSync } from 'fflate';
import { verifyUpdaterSignature } from './publish-release.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const cloudDir = path.resolve(root, '../web/cloud');
const prefix = 'releases/desktop/frontend';
const maxZipSize = 64 * 1024 * 1024;
const shellVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function nativeConfig() {
  return JSON.parse(readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
}

function validateVersions(bundleVersion, minShellVersion, builtForShellVersion) {
  if (typeof bundleVersion !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z._+-]{0,47}$/.test(bundleVersion) ||
      bundleVersion.includes('..')) throw new Error('无效的 --bundle-version');
  for (const [flag, value] of [['--min-shell', minShellVersion], ['--built-for-shell', builtForShellVersion]]) {
    if (typeof value !== 'string' || !shellVersionPattern.test(value)) throw new Error('无效的 ' + flag);
  }
}

export function parseArgs(argv, defaultShell = nativeConfig().version) {
  const result = { bundleVersion: '', minShellVersion: defaultShell, builtForShellVersion: defaultShell,
    notes: '', adminNotes: '', skipBuild: false, dryRun: false };
  const values = new Map([['--bundle-version', 'bundleVersion'], ['--min-shell', 'minShellVersion'],
    ['--built-for-shell', 'builtForShellVersion'],
    ['--notes', 'notes'], ['--notes-file', 'notesFile'], ['--admin-notes', 'adminNotes'], ['--admin-notes-file', 'adminNotesFile']]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') { result.dryRun = true; continue; }
    if (arg === '--skip-build') { result.skipBuild = true; continue; }
    const eq = arg.indexOf('=');
    const key = values.get(eq < 0 ? arg : arg.slice(0, eq));
    if (!key) throw new Error('未知参数 ' + arg);
    const value = eq < 0 ? argv[++i] : arg.slice(eq + 1);
    if (value === undefined || (eq < 0 && value.startsWith('--'))) throw new Error('缺少参数值 ' + arg);
    result[key] = value;
  }
  validateVersions(result.bundleVersion, result.minShellVersion, result.builtForShellVersion);
  if (result.notesFile) result.notes = readFileSync(path.resolve(root, result.notesFile), 'utf8').trim();
  if (result.adminNotesFile) result.adminNotes = readFileSync(path.resolve(root, result.adminNotesFile), 'utf8').trim();
  return result;
}

export function packDistToZip(dir, { bundleVersion, minShellVersion, builtForShellVersion }) {
  validateVersions(bundleVersion, minShellVersion, builtForShellVersion);
  const files = Object.create(null);
  const manifest = '.hsb-ota-manifest.json';
  files[manifest] = Buffer.from(JSON.stringify({ kind: 'frontend-ota', bundleVersion, minShellVersion, builtForShellVersion }));
  let size = files[manifest].length;
  let count = 1;
  function visit(rel) {
    const folder = path.join(dir, rel);
    for (const name of readdirSync(folder).sort()) {
      const key = rel ? rel + '/' + name : name;
      if (!rel && name.toLowerCase() === manifest) throw new Error('构建产物包含保留文件 ' + manifest);
      const abs = path.join(dir, key);
      const stat = lstatSync(abs);
      if (stat.isDirectory()) { visit(key); continue; }
      if (!stat.isFile() || name.includes('\\')) throw new Error('无效的构建产物 ' + key);
      size += stat.size;
      if (++count > 2000 || size > 128 * 1024 * 1024 || stat.size > 32 * 1024 * 1024) throw new Error('前端包资源超限');
      files[key] = readFileSync(abs);
    }
  }
  visit('');
  if (!files['index.html']?.length) throw new Error('缺少有效的 index.html');
  const html = files['index.html'].toString('utf8').replace(/<!--[\s\S]*?-->/g, '');
  for (const [tag] of html.matchAll(/<[a-z][\w:-]*(?:\s+(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/gi)) {
    for (const attr of tag.matchAll(/\s+([^\s"'=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/g)) {
      if (!/^(src|href)$/i.test(attr[1])) continue;
      const url = (attr[2] ?? attr[3] ?? attr[4]).split(/[?#]/, 1)[0];
      if (!/^(?:\/|\.\/)?assets\//.test(url)) continue;
      const name = decodeURIComponent(url.replace(/^\.?\//, ''));
      if (!Object.hasOwn(files, name)) throw new Error('index.html 引用的资源缺失 ' + name);
    }
  }
  // ZIP timestamps use local calendar fields. Fix them independently of filesystem mtimes.
  const bytes = zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
  if (bytes.length > maxZipSize) throw new Error('压缩包超过 64 MiB');
  return Buffer.from(bytes);
}

export function buildFrontendOtaManifest({ bundleVersion, minShellVersion = nativeConfig().version,
  builtForShellVersion = nativeConfig().version, notes = '', adminNotes = '',
  zip, signature, pubDate = new Date().toISOString() }) {
  validateVersions(bundleVersion, minShellVersion, builtForShellVersion);
  if (!signature?.trim() || !zip?.length || zip.length > maxZipSize) throw new Error('缺少有效的前端包或签名');
  const filename = 'HitsoundBox-frontend_' + bundleVersion.replaceAll('+', '_').replace(/\.$/, '_') + '.zip';
  return { bundleVersion, minShellVersion, builtForShellVersion, notes, ...(adminNotes ? { adminNotes } : {}), pubDate, filename,
    size: zip.length, sha256: createHash('sha256').update(zip).digest('hex'), signature,
    r2Key: prefix + '/v' + bundleVersion + '/' + filename };
}

export function signFrontendZipWithTauriCli(zipPath, bundleVersion) {
  const cli = path.join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  const args = [cli, 'signer', 'sign', '--app-version', bundleVersion];
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY) {
    const keyPath = [
      path.join(os.homedir(), '.tauri', 'hitsoundbox-updater.key'),
      path.resolve(root, '..', '.desktop-build', 'keys', 'hitsoundbox-updater.key'),
    ].find((p) => existsSync(p)) ?? path.join(os.homedir(), '.tauri', 'hitsoundbox-updater.key');
    args.push('-f', keyPath);
  }
  execFileSync(process.execPath, [...args, zipPath], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '' } });
  return readFileSync(zipPath + '.sig', 'utf8').trim();
}

function objectArgs(operation, key, file) {
  return [path.join(cloudDir, 'wrangler-run.cjs'), 'r2', 'object', operation, 'osl-sounds/' + key,
    '--file', file, '--remote', '--config', path.join(cloudDir, 'wrangler.toml')];
}

function upload(key, file, contentType) {
  execFileSync(process.execPath, [...objectArgs('put', key, file), '--content-type', contentType],
    { cwd: cloudDir, stdio: 'inherit' });
}

function existingBundleMatches(manifest, previousFile) {
  const read = spawnSync(process.execPath, objectArgs('get', manifest.r2Key, previousFile),
    { cwd: cloudDir, encoding: 'utf8' });
  if (read.error) throw read.error;
  if (read.status !== 0) {
    // Wrangler distinguishes an absent key from authentication and transport failures.
    if (read.status === 1 && read.stderr.includes('The specified key does not exist.')) return false;
    throw new Error('无法核对已发布的前端包：' + read.stderr.trim());
  }
  if (lstatSync(previousFile).size !== manifest.size ||
      createHash('sha256').update(readFileSync(previousFile)).digest('hex') !== manifest.sha256) {
    throw new Error('相同 bundleVersion 已发布不同 SHA-256 的前端包：' + manifest.bundleVersion);
  }
  return true;
}

function main() {
  const config = nativeConfig();
  const options = parseArgs(process.argv.slice(2), config.version);
  if (!options.skipBuild) {
    if (process.platform === 'win32') execFileSync('cmd.exe', ['/d', '/c', 'npm.cmd run build'], { cwd: root, stdio: 'inherit' });
    else execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
  }
  const zip = packDistToZip(path.join(root, 'dist'), options);
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hsb-frontend-release-'));
  try {
    const zipPath = path.join(tmp, 'frontend.zip');
    writeFileSync(zipPath, zip);
    const signature = signFrontendZipWithTauriCli(zipPath, options.bundleVersion);
    verifyUpdaterSignature(zip, signature, config.plugins.updater.pubkey);
    const manifest = buildFrontendOtaManifest({ ...options, zip, signature });
    console.log(manifest.r2Key, manifest.size, manifest.sha256);
    if (options.dryRun) { console.log('dry-run 验签通过'); return; }
    const manifestPath = path.join(tmp, 'latest.json');
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    if (!existingBundleMatches(manifest, path.join(tmp, 'previous.zip'))) {
      upload(manifest.r2Key, zipPath, 'application/zip');
    }
    upload(prefix + '/latest.json', manifestPath, 'application/json');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
