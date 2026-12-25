import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  closeSync, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { zipSync } from 'fflate';
import { verifyUpdaterSignature } from './publish-release.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const cloudDir = path.resolve(root, '../web/cloud');
const prefix = 'releases/desktop/frontend';
const maxZipSize = 64 * 1024 * 1024;
const shellVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function nativeConfig() {
  return JSON.parse(readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
}

export function compareSemver(a, b) {
  const ma = shellVersionPattern.exec(a);
  const mb = shellVersionPattern.exec(b);
  if (!ma || !mb) throw new Error('无效的 SemVer 版本号');
  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i]);
    if (diff !== 0) return diff;
  }
  const pa = ma[4];
  const pb = mb[4];
  if (pa === undefined && pb === undefined) return 0;
  if (pa === undefined) return 1;
  if (pb === undefined) return -1;
  const sa = pa.split('.');
  const sb = pb.split('.');
  const len = Math.min(sa.length, sb.length);
  for (let i = 0; i < len; i++) {
    const na = /^\d+$/.test(sa[i]);
    const nb = /^\d+$/.test(sb[i]);
    if (na && nb) {
      const diff = BigInt(sa[i]) - BigInt(sb[i]);
      if (diff !== 0n) return diff > 0n ? 1 : -1;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (sa[i] !== sb[i]) {
      return sa[i] < sb[i] ? -1 : 1;
    }
  }
  return sa.length - sb.length;
}

export function compareBundleVersions(a, b) {
  let ia = 0;
  let ib = 0;
  const isDigit = (code) => code >= 48 && code <= 57;
  while (ia < a.length && ib < b.length) {
    const ca = a.charCodeAt(ia);
    const cb = b.charCodeAt(ib);
    if (isDigit(ca) && isDigit(cb)) {
      let ja = ia;
      while (ja < a.length && isDigit(a.charCodeAt(ja))) ja++;
      let jb = ib;
      while (jb < b.length && isDigit(b.charCodeAt(jb))) jb++;
      const xa = a.slice(ia, ja).replace(/^0+/, '');
      const xb = b.slice(ib, jb).replace(/^0+/, '');
      ia = ja;
      ib = jb;
      if (xa.length !== xb.length) return xa.length - xb.length;
      if (xa !== xb) return xa < xb ? -1 : 1;
    } else {
      ia++;
      ib++;
      if (ca !== cb) return ca - cb;
    }
  }
  return (a.length - ia) - (b.length - ib);
}

function validateVersions(bundleVersion, minShellVersion, builtForShellVersion) {
  if (typeof bundleVersion !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z._+-]{0,47}$/.test(bundleVersion) ||
      bundleVersion.includes('..')) throw new Error('无效的 --bundle-version');
  for (const [flag, value] of [['--min-shell', minShellVersion], ['--built-for-shell', builtForShellVersion]]) {
    if (typeof value !== 'string' || !shellVersionPattern.test(value)) throw new Error('无效的 ' + flag);
  }
  if (compareSemver(builtForShellVersion, minShellVersion) < 0) {
    throw new Error('--built-for-shell (' + builtForShellVersion + ') 不能低于 --min-shell (' + minShellVersion + ')');
  }
}

export function parseArgs(argv, defaultShell = nativeConfig().version) {
  const result = { bundleVersion: '', minShellVersion: defaultShell, builtForShellVersion: defaultShell,
    notes: '', adminNotes: '', skipBuild: false, dryRun: false, allowUnsafeWranglerFallback: false };
  const values = new Map([['--bundle-version', 'bundleVersion'], ['--min-shell', 'minShellVersion'],
    ['--built-for-shell', 'builtForShellVersion'],
    ['--notes', 'notes'], ['--notes-file', 'notesFile'], ['--admin-notes', 'adminNotes'], ['--admin-notes-file', 'adminNotesFile']]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') { result.dryRun = true; continue; }
    if (arg === '--skip-build') { result.skipBuild = true; continue; }
    if (arg === '--allow-unsafe-wrangler-fallback') { result.allowUnsafeWranglerFallback = true; continue; }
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

function detectDeclaredBootTokenProtocol(html) {
  let protocol = null;
  for (const [tag] of html.matchAll(/<meta\b(?:\s+(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/gi)) {
    let name = null;
    let content = null;
    for (const attr of tag.matchAll(/\s+([^\s"'=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/g)) {
      const key = attr[1].toLowerCase();
      const val = (attr[2] ?? attr[3] ?? attr[4] ?? '').trim();
      if (key === 'name') name = val.toLowerCase();
      else if (key === 'content') content = val;
    }
    if (name !== 'hsb-ota-boot-token-protocol') continue;
    if (content === '1') {
      protocol = 1;
    } else {
      throw new Error('无效的 hsb-ota-boot-token-protocol 声明：' + (content ?? ''));
    }
  }
  return protocol;
}

export function packDistToZip(dir, { bundleVersion, minShellVersion, builtForShellVersion }) {
  validateVersions(bundleVersion, minShellVersion, builtForShellVersion);
  const files = Object.create(null);
  const manifest = '.hsb-ota-manifest.json';
  let size = 0;
  let count = 0;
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
  const bootTokenProtocol = detectDeclaredBootTokenProtocol(html);
  files[manifest] = Buffer.from(JSON.stringify({
    kind: 'frontend-ota',
    bundleVersion,
    minShellVersion,
    builtForShellVersion,
    ...(bootTokenProtocol !== null ? { bootTokenProtocol } : {}),
  }));
  size += files[manifest].length;
  if (++count > 2000 || size > 128 * 1024 * 1024) throw new Error('前端包资源超限');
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

function readRemoteObject(key, destFile) {
  const read = spawnSync(process.execPath, objectArgs('get', key, destFile),
    { cwd: cloudDir, encoding: 'utf8' });
  if (read.error) throw read.error;
  if (read.status !== 0) {
    // Wrangler distinguishes an absent key from authentication and transport failures.
    if (read.status === 1 && read.stderr.includes('The specified key does not exist.')) return false;
    throw new Error('无法读取远端对象 ' + key + '：' + read.stderr.trim());
  }
  return true;
}

function existingBundleMatches(manifest, previousFile) {
  if (!readRemoteObject(manifest.r2Key, previousFile)) return false;
  if (lstatSync(previousFile).size !== manifest.size ||
      createHash('sha256').update(readFileSync(previousFile)).digest('hex') !== manifest.sha256) {
    throw new Error('相同 bundleVersion 已发布不同 SHA-256 的前端包：' + manifest.bundleVersion);
  }
  return true;
}

export function assertNotDowngrade(publishedManifest, candidateManifest) {
  if (!publishedManifest?.bundleVersion) return;
  const cmp = compareBundleVersions(candidateManifest.bundleVersion, publishedManifest.bundleVersion);
  if (cmp < 0) {
    throw new Error(
      '拒绝前端包降级发布：' + candidateManifest.bundleVersion + ' 低于线上版本 ' + publishedManifest.bundleVersion,
    );
  }
  if (cmp === 0 && candidateManifest.bundleVersion !== publishedManifest.bundleVersion) {
    throw new Error(
      '拒绝前端包等价重复版本发布：' + candidateManifest.bundleVersion + ' 与线上版本 ' + publishedManifest.bundleVersion + ' 顺序等价',
    );
  }
  if (cmp === 0 && publishedManifest.sha256 && publishedManifest.sha256 !== candidateManifest.sha256) {
    throw new Error('相同 bundleVersion 已发布不同 SHA-256 的前端包：' + candidateManifest.bundleVersion);
  }
}

const r2Bucket = 'osl-sounds';
const latestKey = prefix + '/latest.json';

function encodeR2ObjectKey(key) {
  return key.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

export function createR2RestStore({
  apiBase = process.env.HSB_R2_API_BASE || 'https://api.cloudflare.com/client/v4',
  accountId,
  apiToken,
  bucket = r2Bucket,
  fetchImpl = fetch,
}) {
  const base = apiBase.replace(/\/+$/, '');
  const objectUrl = (key) =>
    `${base}/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/objects/${encodeR2ObjectKey(key)}`;
  const authHeaders = { Authorization: `Bearer ${apiToken}` };
  return {
    async readObject(key) {
      const resp = await fetchImpl(objectUrl(key), { method: 'GET', headers: authHeaders });
      if (resp.status === 404) return { exists: false, body: null, etag: null, requireEtag: true };
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new Error(`无法读取远端对象 ${key}（HTTP ${resp.status}）：${text.trim()}`);
      }
      return {
        exists: true,
        body: Buffer.from(await resp.arrayBuffer()),
        etag: resp.headers.get('etag'),
        requireEtag: true,
      };
    },
    async putObject(key, body, contentType, { expectedEtag } = {}) {
      const headers = { ...authHeaders, 'Content-Type': contentType };
      if (expectedEtag === null) {
        headers['If-None-Match'] = '*';
      } else if (expectedEtag !== undefined) {
        headers['If-Match'] = expectedEtag;
      }
      const resp = await fetchImpl(objectUrl(key), { method: 'PUT', headers, body });
      if (resp.status === 412) {
        return { ok: false, preconditionFailed: true, etag: null };
      }
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new Error(`上传远端对象失败 ${key}（HTTP ${resp.status}）：${text.trim()}`);
      }
      return { ok: true, preconditionFailed: false, etag: resp.headers.get('etag') };
    },
  };
}

function readLock(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError || ['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) return null;
    throw error;
  }
}

function sameFile(file, held) {
  const current = statSync(file, { bigint: true, throwIfNoEntry: false });
  return current?.ino === held.ino && current.dev === held.dev;
}

function tryClaimLock(file, owner) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(owner), { flag: 'wx' });
    try {
      linkSync(tmp, file);
    } catch (error) {
      if (error.code === 'EEXIST') return null;
      throw error;
    }
  } finally {
    rmSync(tmp, { force: true });
  }
  const fd = openSync(file, 'r');
  const held = fstatSync(fd, { bigint: true });
  return () => {
    try {
      const current = readLock(file);
      if (Object.entries(owner).every(([k, v]) => current?.[k] === v) && sameFile(file, held)) {
        unlinkSync(file);
      }
    } finally {
      closeSync(fd);
    }
  };
}

function staleLockRecord(file) {
  const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  const owner = readLock(file);
  if (!Number.isSafeInteger(owner?.pid) || owner.pid <= 0 || owner.pid > 0x7fffffff) {
    return Date.now() - Number(stat.mtimeMs) >= 1500 ? stat : null;
  }
  try {
    process.kill(owner.pid, 0);
    return null;
  } catch (error) {
    if (error.code === 'ESRCH') return stat;
    if (error.code === 'EPERM') return null;
    throw error;
  }
}

function removeStaleLock(file) {
  const stale = staleLockRecord(file);
  if (!stale || !sameFile(file, stale)) return;
  try {
    unlinkSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function acquireFrontendReleaseLock(manifest) {
  const dir = process.env.HSB_RELEASE_LOCK_DIR || path.join(os.tmpdir(), 'hsb-release-locks');
  mkdirSync(dir, { recursive: true });
  const hash = createHash('sha256').update(`${r2Bucket}:${latestKey}`).digest('hex');
  const lockFile = path.join(dir, hash + '.lock');
  const delay = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 15000;
  for (;;) {
    const release = tryClaimLock(lockFile, {
      pid: process.pid, startedAt: Date.now(), bundleVersion: manifest.bundleVersion, r2Key: manifest.r2Key,
    });
    if (release) return release;
    if (Date.now() >= deadline) throw new Error(`等待前端 OTA 发布锁超时：${lockFile}`);
    removeStaleLock(lockFile);
    Atomics.wait(delay, 0, 0, 100);
  }
}

export async function publishLatestManifest({
  manifest,
  manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'),
  readLatest,
  putLatest,
  maxAttempts = 5,
}) {
  const expectedSha = createHash('sha256').update(manifestBytes).digest('hex');
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const current = await readLatest();
    if (current.exists) {
      const publishedLatest = JSON.parse(current.body.toString('utf8'));
      assertNotDowngrade(publishedLatest, manifest);
      if (current.requireEtag && !current.etag) {
        throw new Error('远端 latest.json 缺少 ETag，无法执行条件写入');
      }
    }
    const write = await putLatest({
      body: manifestBytes,
      expectedEtag: current.exists ? current.etag : null,
    });
    if (write?.preconditionFailed) {
      if (attempt < maxAttempts) continue;
      throw new Error('并发发布冲突：远端 latest.json 持续变化，已中止发布');
    }
    const readback = await readLatest();
    if (!readback.exists) {
      throw new Error('上传后回读校验失败，远端对象不存在：' + latestKey);
    }
    if (
      readback.body.length === manifestBytes.length &&
      createHash('sha256').update(readback.body).digest('hex') === expectedSha
    ) {
      return { manifest };
    }
    let actual = null;
    try {
      actual = JSON.parse(readback.body.toString('utf8'));
    } catch { /* fall through to checksum mismatch */ }
    if (actual?.bundleVersion && compareBundleVersions(actual.bundleVersion, manifest.bundleVersion) > 0) {
      throw new Error(
        '并发发布冲突：更高版本 ' + actual.bundleVersion + ' 已在写入后覆盖 latest.json（本次 ' + manifest.bundleVersion + '）',
      );
    }
    throw new Error('上传后回读校验失败，字节或摘要不匹配：' + latestKey);
  }
  throw new Error('并发发布冲突：远端 latest.json 持续变化，已中止发布');
}

function verifyUploadedObject(key, expectedBytes, readbackFile) {
  if (!readRemoteObject(key, readbackFile)) {
    throw new Error('上传后回读校验失败，远端对象不存在：' + key);
  }
  const actual = readFileSync(readbackFile);
  if (actual.length !== expectedBytes.length ||
      createHash('sha256').update(actual).digest('hex') !== createHash('sha256').update(expectedBytes).digest('hex')) {
    throw new Error('上传后回读校验失败，字节或摘要不匹配：' + key);
  }
}

async function publishWithRestStore(store, manifest, zip, manifestBytes) {
  // Fast-fail before uploading zip if remote already has a newer or conflicting bundleVersion.
  const initialLatest = await store.readObject(latestKey);
  if (initialLatest.exists) {
    assertNotDowngrade(JSON.parse(initialLatest.body.toString('utf8')), manifest);
  }
  const existingZip = await store.readObject(manifest.r2Key);
  if (existingZip.exists) {
    if (existingZip.body.length !== manifest.size ||
        createHash('sha256').update(existingZip.body).digest('hex') !== manifest.sha256) {
      throw new Error('相同 bundleVersion 已发布不同 SHA-256 的前端包：' + manifest.bundleVersion);
    }
  } else {
    const zipWrite = await store.putObject(manifest.r2Key, zip, 'application/zip', { expectedEtag: null });
    const verifyZip = await store.readObject(manifest.r2Key);
    if (!verifyZip.exists) {
      throw new Error('上传后回读校验失败，远端对象不存在：' + manifest.r2Key);
    }
    if (verifyZip.body.length !== zip.length ||
        createHash('sha256').update(verifyZip.body).digest('hex') !== manifest.sha256) {
      throw new Error(
        zipWrite.preconditionFailed
          ? '相同 bundleVersion 已发布不同 SHA-256 的前端包：' + manifest.bundleVersion
          : '上传后回读校验失败，字节或摘要不匹配：' + manifest.r2Key,
      );
    }
  }
  await publishLatestManifest({
    manifest,
    manifestBytes,
    readLatest: () => store.readObject(latestKey),
    putLatest: ({ body, expectedEtag }) =>
      store.putObject(latestKey, body, 'application/json', { expectedEtag }),
  });
}

async function publishWithWrangler(manifest, zip, zipPath, manifestBytes, manifestPath, tmp) {
  const release = acquireFrontendReleaseLock(manifest);
  try {
    const bundleAlreadyMatched = existingBundleMatches(manifest, path.join(tmp, 'previous.zip'));
    const latestBackupPath = path.join(tmp, 'current-latest.json');
    if (readRemoteObject(latestKey, latestBackupPath)) {
      const publishedLatest = JSON.parse(readFileSync(latestBackupPath, 'utf8'));
      assertNotDowngrade(publishedLatest, manifest);
    }
    if (!bundleAlreadyMatched) {
      upload(manifest.r2Key, zipPath, 'application/zip');
      verifyUploadedObject(manifest.r2Key, zip, path.join(tmp, 'verify.zip'));
    }
    await publishLatestManifest({
      manifest,
      manifestBytes,
      readLatest: async () => {
        const readFile = path.join(tmp, 'latest-read.json');
        rmSync(readFile, { force: true });
        if (!readRemoteObject(latestKey, readFile)) {
          return { exists: false, body: null, etag: null, requireEtag: false };
        }
        return { exists: true, body: readFileSync(readFile), etag: null, requireEtag: false };
      },
      putLatest: async () => {
        upload(latestKey, manifestPath, 'application/json');
        return { ok: true, preconditionFailed: false, etag: null };
      },
    });
  } finally {
    release();
  }
}

async function main() {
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
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    const manifestPath = path.join(tmp, 'latest.json');
    writeFileSync(manifestPath, manifestBytes);
    const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim() || '';
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || '';
    if (apiToken && accountId) {
      const store = createR2RestStore({ accountId, apiToken });
      await publishWithRestStore(store, manifest, zip, manifestBytes);
    } else if (options.allowUnsafeWranglerFallback) {
      await publishWithWrangler(manifest, zip, zipPath, manifestBytes, manifestPath, tmp);
    } else {
      throw new Error(
        '为防止多端并发发布覆盖 latest.json，发布前端 OTA 需要配置 CLOUDFLARE_API_TOKEN 与 CLOUDFLARE_ACCOUNT_ID 以启用远端 R2 条件写入（ETag If-Match）；仅单机人工发布可显式传入 --allow-unsafe-wrangler-fallback',
      );
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
