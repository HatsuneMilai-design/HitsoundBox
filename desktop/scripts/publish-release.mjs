import { createHash, createPublicKey, verify } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  closeSync, existsSync, fstatSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cloudDir = path.resolve(repoRoot, '..', 'web', 'cloud');
const wranglerRunner = path.join(cloudDir, 'wrangler-run.cjs');
const wranglerConfig = path.join(cloudDir, 'wrangler.toml');
const r2Bucket = 'osl-sounds';
const DEFAULT_PUBLIC_RELEASE_NOTES = '优化并修复了部分使用体验。';
const ADMIN_RELEASE_NOTE_RE =
  /管理后台|管理员|后台管理|管理页|后台修改|后台审核|后台维护|后台分区|后台页面|后台筛选|管理页面|管理入口|超级管理员|超管|审核队列|维护备份/;

function splitNoteLines(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function separateNotes(rawNotes, rawAdminNotes) {
  const publicLines = [];
  const adminLines = [];
  const adminSeen = new Set();
  for (const line of splitNoteLines(rawNotes)) {
    if (ADMIN_RELEASE_NOTE_RE.test(line)) {
      if (!adminSeen.has(line)) {
        adminSeen.add(line);
        adminLines.push(line);
      }
    } else {
      publicLines.push(line);
    }
  }
  for (const line of splitNoteLines(rawAdminNotes)) {
    if (!adminSeen.has(line)) {
      adminSeen.add(line);
      adminLines.push(line);
    }
  }
  const meaningfulPublic =
    adminLines.length > 0 &&
    publicLines.length === 1 &&
    publicLines[0].replace(/^[-•]\s*/, '') === DEFAULT_PUBLIC_RELEASE_NOTES
      ? []
      : publicLines;
  return {
    publicNotes: meaningfulPublic.length > 0 ? meaningfulPublic.join('\n') : DEFAULT_PUBLIC_RELEASE_NOTES,
    adminNotes: adminLines.join('\n'),
  };
}

export function parseArgs(argv) {
  const options = { skipBuild: false, dryRun: false, requireAuthenticode: false, exe: '', notes: '', adminNotes: '' };
  const values = new Map([
    ['--notes', 'notes'], ['--notes-file', 'notesFile'],
    ['--admin-notes', 'adminNotes'], ['--admin-notes-file', 'adminNotesFile'], ['--exe', 'exe'],
  ]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--skip-build') options.skipBuild = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--require-authenticode') options.requireAuthenticode = true;
    else {
      const eq = arg.indexOf('=');
      const flag = eq < 0 ? arg : arg.slice(0, eq);
      const key = values.get(flag);
      if (!key) throw new Error(`未知参数: ${arg}`);
      const value = eq < 0 ? argv[++i] : arg.slice(eq + 1);
      if (!value?.trim() || value.trimStart().startsWith('--')) {
        throw new Error(`${flag} 需要非空参数，不能以 -- 开头`);
      }
      options[key] = value;
    }
  }
  const { notesFile, adminNotesFile, ...result } = options;
  if (notesFile) result.notes = readFileSync(path.resolve(repoRoot, notesFile), 'utf8').trim();
  if (adminNotesFile) result.adminNotes = readFileSync(path.resolve(repoRoot, adminNotesFile), 'utf8').trim();
  return result;
}

export function releasePlan(options, thumbprint = process.env.HSB_SIGNING_THUMBPRINT) {
  const signingThumbprint = thumbprint?.trim().toUpperCase() || '';
  const requireAuthenticode = Boolean(options.requireAuthenticode || signingThumbprint);
  const buildArgs = requireAuthenticode ? ['release-windows'] : ['build', '--', '--locked'];
  return { ...options, signingThumbprint, requireAuthenticode, buildArgs };
}

export function selectInstaller(target, filename, plan) {
  const bundle = path.join('release', 'bundle', 'nsis', filename);
  const standard = path.join(target, bundle);
  const signed = path.join(target, 'x86_64-pc-windows-msvc', bundle);
  if (plan.skipBuild && plan.exe) return path.resolve(plan.exe);
  if (plan.requireAuthenticode) return signed;
  if (!plan.skipBuild || !existsSync(signed)) return standard;
  if (existsSync(standard)) throw new Error('发现多个安装包，请使用 --exe 指定要发布的文件');
  return signed;
}

function readSyncedVersion() {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const tauriConf = JSON.parse(readFileSync(path.join(repoRoot, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const cargoToml = readFileSync(path.join(repoRoot, 'src-tauri', 'Cargo.toml'), 'utf8');
  const cargoMatch = /^version\s*=\s*"([^"]+)"/m.exec(cargoToml);
  const cargoVer = cargoMatch?.[1] ?? '';
  if (!pkg.version || pkg.version !== tauriConf.version || pkg.version !== cargoVer) {
    throw new Error(
      `版本号不一致: package.json=${pkg.version}, tauri.conf.json=${tauriConf.version}, Cargo.toml=${cargoVer}`,
    );
  }
  return {
    version: pkg.version,
    productName: tauriConf.productName || 'HitsoundBox',
    updaterPubkey: tauriConf?.plugins?.updater?.pubkey ?? '',
  };
}

function decodeMinisignLines(raw) {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Minisign 内容为空');
  const text = trimmed.includes('\n') ? trimmed : Buffer.from(trimmed, 'base64').toString('utf8');
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new Error('Minisign 格式无效：缺少签名数据行');
  }
  return lines;
}

function verifyUpdaterSignature(exeBytes, signatureText, pubkeyBase64) {
  if (!pubkeyBase64 || typeof pubkeyBase64 !== 'string') {
    throw new Error('tauri.conf.json 缺少 plugins.updater.pubkey，无法校验更新签名');
  }
  const pubLines = decodeMinisignLines(pubkeyBase64);
  const pubRaw = Buffer.from(pubLines[1], 'base64');
  if (pubRaw.length !== 42 || pubRaw.subarray(0, 2).toString('ascii') !== 'Ed') {
    throw new Error('updater pubkey 不是有效的 Ed25519 Minisign 公钥');
  }
  const pubKeyId = pubRaw.subarray(2, 10);
  const ed25519RawPub = pubRaw.subarray(10, 42);
  const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');
  const publicKey = createPublicKey({
    key: Buffer.concat([spkiPrefix, ed25519RawPub]),
    format: 'der',
    type: 'spki',
  });

  const sigLines = decodeMinisignLines(signatureText);
  if (sigLines.length < 4) {
    throw new Error('updater .sig 格式无效：缺少 trusted comment 或全局签名行');
  }
  const sigRaw = Buffer.from(sigLines[1], 'base64');
  if (sigRaw.length !== 74) {
    throw new Error(`updater .sig 长度无效 (${sigRaw.length} bytes)`);
  }
  const alg = sigRaw.subarray(0, 2).toString('ascii');
  if (alg !== 'ED' && alg !== 'Ed') {
    throw new Error(`不支持的 Minisign 算法标识: ${alg}`);
  }
  const sigKeyId = sigRaw.subarray(2, 10);
  if (!sigKeyId.equals(pubKeyId)) {
    throw new Error('updater .sig 与 tauri.conf.json 公钥 keyId 不匹配');
  }
  const sigBytes = sigRaw.subarray(10, 74);
  const payload = alg === 'ED' ? createHash('blake2b512').update(exeBytes).digest() : exeBytes;
  if (!verify(null, payload, publicKey, sigBytes)) {
    throw new Error('updater .sig 密码学验签失败，已中止发布');
  }
  const trustedPrefix = 'trusted comment: ';
  if (!sigLines[2].startsWith(trustedPrefix)) {
    throw new Error('updater .sig 缺少有效的 trusted comment 行');
  }
  const trustedComment = sigLines[2].slice(trustedPrefix.length);
  const globalSig = Buffer.from(sigLines[3], 'base64');
  if (globalSig.length !== 64) {
    throw new Error(`updater .sig 全局签名长度无效 (${globalSig.length} bytes)`);
  }
  const globalPayload = Buffer.concat([sigBytes, Buffer.from(trustedComment, 'utf8')]);
  if (!verify(null, globalPayload, publicKey, globalSig)) {
    throw new Error('updater .sig 全局签名验签失败，已中止发布');
  }
}

function readAuthenticode(exePath) {
  if (process.platform !== 'win32') return { status: 'Unavailable' };
  const command = [
    '$ErrorActionPreference = "Stop"',
    '$sig = Get-AuthenticodeSignature -LiteralPath $env:HSB_VERIFY_SETUP',
    '@{status=$sig.Status.ToString(); timestamped=[bool]$sig.TimeStamperCertificate; thumbprint=$sig.SignerCertificate.Thumbprint} | ConvertTo-Json -Compress',
  ].join('\n');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8', env: { ...process.env, HSB_VERIFY_SETUP: exePath },
  });
  if (result.status === 0) {
    try { return JSON.parse(result.stdout); } catch { /* Treat unreadable output as unverified. */ }
  }
  return { status: 'Unknown' };
}

export function enforceAuthenticode(signature, { requireAuthenticode, signingThumbprint }) {
  const { status, timestamped, thumbprint } = signature;
  let reason;
  if (status !== 'Valid') reason = `签名状态为 ${status}`;
  else if (timestamped !== true) reason = '缺少时间戳证书';
  else if (signingThumbprint && thumbprint?.toUpperCase() !== signingThumbprint) reason = '签名证书指纹不匹配';
  if (!reason) return;
  const message = `安装包 Authenticode 校验失败：${reason}`;
  if (requireAuthenticode) throw new Error(message);
  console.warn('[publish-release] ' + message);
}

function resolveTargetDir() {
  if (process.env.CARGO_TARGET_DIR) return path.resolve(process.env.CARGO_TARGET_DIR);
  const hasNonAscii = Array.from(repoRoot).some((ch) => ch.charCodeAt(0) > 127);
  if (hasNonAscii) {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'HitsoundBox-build', 'target');
  }
  return path.join(repoRoot, 'src-tauri', 'target');
}

function runR2Put(r2Key, filePath, contentType) {
  const args = [
    wranglerRunner,
    'r2',
    'object',
    'put',
    `${r2Bucket}/${r2Key}`,
    '--file',
    filePath,
    '--content-type',
    contentType,
    '--remote',
    '--config',
    wranglerConfig,
  ];
  const res = spawnSync(process.execPath, args, {
    cwd: cloudDir,
    stdio: 'inherit',
  });
  if (res.status !== 0) {
    throw new Error(`上传 R2 失败 (${r2Key}), exit=${res.status}`);
  }
}

function downloadIfPresent(key, existing) {
  rmSync(existing, { force: true });
  const result = spawnSync(process.execPath, [
    wranglerRunner, 'r2', 'object', 'get', `${r2Bucket}/${key}`,
    '--file', existing, '--remote', '--config', wranglerConfig,
  ], { cwd: cloudDir, encoding: 'utf8' });
  if (result.status === 1 && result.stderr?.includes('The specified key does not exist.')) return false;
  if (result.status !== 0) {
    throw new Error(`读取 R2 对象失败 (${key})：${result.error || result.stderr || result.status}`);
  }
  return true;
}

function assertVersionNotPublishedWithDifferentSha(manifest, tmpDir) {
  const file = path.join(tmpDir, 'existing-latest.json');
  if (!downloadIfPresent('releases/desktop/latest.json', file)) return;
  const existing = JSON.parse(readFileSync(file, 'utf8'));
  if (existing?.version === manifest.version && existing?.sha256 && existing.sha256 !== manifest.sha256) {
    throw new Error(`${manifest.version} 已发布且 SHA-256 不同，拒绝覆盖同版本号发布`);
  }
}

function installerMissing(manifest, tmpDir) {
  const existing = path.join(tmpDir, 'existing-setup.exe');
  if (!downloadIfPresent(manifest.r2Key, existing)) return true;
  const bytes = readFileSync(existing);
  if (bytes.length !== manifest.size || createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) {
    throw new Error(`${manifest.r2Key} 已存在且大小或 SHA-256 不同，拒绝覆盖`);
  }
  return false;
}

function assertRemoteInstallerMatches(manifest, tmpDir) {
  if (installerMissing(manifest, tmpDir)) {
    throw new Error(`R2 安装包回读失败：${manifest.r2Key} 不存在`);
  }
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

// Link only complete owner records into the shared namespace, including reaper claims.
function tryClaim(file, owner) {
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
      if (Object.entries(owner).every(([key, value]) => current?.[key] === value) && sameFile(file, held)) {
        unlinkSync(file);
      }
    } finally {
      closeSync(fd);
    }
  };
}

function staleRecord(file, version) {
  const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  const owner = readLock(file);
  if (!Number.isSafeInteger(owner?.pid) || owner.pid <= 0 || owner.pid > 0x7fffffff ||
      (version !== undefined && owner.version !== version)) {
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

function removeIfStale(file, version) {
  const stale = staleRecord(file, version);
  if (!stale || !sameFile(file, stale)) return;
  try {
    unlinkSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function recoverStaleLock(lockFile, version) {
  if (!staleRecord(lockFile, version)) return;
  const claim = `${lockFile}.reap`;
  const release = tryClaim(claim, { pid: process.pid, startedAt: Date.now() });
  if (!release) {
    removeIfStale(claim);
    return;
  }
  try {
    // Another reaper may have finished and a new publisher acquired the lock.
    removeIfStale(lockFile, version);
  } finally {
    release();
  }
}

function acquireReleaseLock(manifest) {
  const dir = process.env.HSB_RELEASE_LOCK_DIR || path.join(os.tmpdir(), 'hsb-release-locks');
  mkdirSync(dir, { recursive: true });
  const hash = createHash('sha256').update(`${r2Bucket}:releases/desktop/v${manifest.version}`).digest('hex');
  const lockFile = path.join(dir, hash + '.lock');
  const delay = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 5000;
  for (;;) {
    const release = tryClaim(lockFile, {
      pid: process.pid, startedAt: Date.now(), version: manifest.version, r2Key: manifest.r2Key,
    });
    if (release) return release;
    if (Date.now() >= deadline) throw new Error(`等待发布锁超时：${lockFile} (${manifest.r2Key})`);
    recoverStaleLock(lockFile, manifest.version);
    Atomics.wait(delay, 0, 0, 100);
  }
}

function publishVerifiedRelease(manifest, tmpDir, snapshot, manifestPath) {
  const release = acquireReleaseLock(manifest);
  try {
    if (installerMissing(manifest, tmpDir)) {
      assertVersionNotPublishedWithDifferentSha(manifest, tmpDir);
      runR2Put(manifest.r2Key, snapshot, 'application/octet-stream');
      assertRemoteInstallerMatches(manifest, tmpDir);
    }
    assertVersionNotPublishedWithDifferentSha(manifest, tmpDir);
    runR2Put('releases/desktop/latest.json', manifestPath, 'application/json');
    assertRemoteInstallerMatches(manifest, tmpDir);
  } finally {
    release();
  }
}

function main() {
  const plan = releasePlan(parseArgs(process.argv.slice(2)));
  const { skipBuild, dryRun, notes, adminNotes } = plan;
  const { version, productName, updaterPubkey } = readSyncedVersion();
  const targetDir = resolveTargetDir();

  if (!skipBuild) {
    const buildRes = spawnSync(
      process.execPath,
      [path.join(repoRoot, 'scripts', 'run-tauri.mjs'), ...plan.buildArgs],
      { cwd: repoRoot, stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: targetDir } },
    );
    if (buildRes.status !== 0) process.exit(buildRes.status ?? 1);
  }

  const localFilename = `${productName}_${version}_x64-setup.exe`;
  const exePath = selectInstaller(targetDir, localFilename, plan);
  const sigPath = `${exePath}.sig`;

  if (!existsSync(exePath)) throw new Error(`找不到安装包: ${exePath}`);
  if (!existsSync(sigPath)) throw new Error(`找不到更新签名文件: ${sigPath}`);

  const exeBytes = readFileSync(exePath);
  const sha256 = createHash('sha256').update(exeBytes).digest('hex');
  const size = exeBytes.length;
  const signature = readFileSync(sigPath, 'utf8').trim();
  if (!signature) throw new Error(`签名文件为空: ${sigPath}`);
  verifyUpdaterSignature(exeBytes, signature, updaterPubkey);

  const filename = `${productName}_${version}_${sha256.slice(0, 12)}_x64-setup.exe`;
  const r2Key = `releases/desktop/v${version}/${filename}`;
  const separated = separateNotes(notes, adminNotes);
  const manifest = {
    version,
    notes: separated.publicNotes,
    ...(separated.adminNotes ? { adminNotes: separated.adminNotes } : {}),
    pubDate: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    minOs: 'Windows 10 / 11 (64-bit)',
    arch: 'x86_64',
    filename,
    size,
    sha256,
    signature,
    r2Key,
  };

  console.log('[publish-release] 准备发布桌面客户端:');
  console.log(`  version:  ${manifest.version}`);
  console.log(`  filename: ${manifest.filename} (${size} bytes)`);
  console.log(`  sha256:   ${manifest.sha256}`);
  console.log(`  r2Key:    ${manifest.r2Key}`);
  console.log(`  notes:    ${manifest.notes}`);
  if (manifest.adminNotes) {
    console.log(`  adminNotes: ${manifest.adminNotes}`);
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'hsb-release-'));
  try {
    const snapshot = path.join(tmpDir, localFilename);
    writeFileSync(snapshot, exeBytes, { flag: 'wx' });
    enforceAuthenticode(readAuthenticode(snapshot), plan);
    if (dryRun) {
      console.log('[publish-release] dry-run 模式，跳过上传。');
      return;
    }
    if (!existsSync(wranglerRunner)) throw new Error(`找不到 wrangler-run.cjs: ${wranglerRunner}`);

    const manifestPath = path.join(tmpDir, 'latest.json');
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    publishVerifiedRelease(manifest, tmpDir, snapshot, manifestPath);
    console.log('[publish-release] 发布完成！');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export { verifyUpdaterSignature };

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
