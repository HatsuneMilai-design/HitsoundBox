import { createHash, createPublicKey, verify } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

function parseArgs(argv) {
  let skipBuild = false;
  let dryRun = false;
  let notes = '';
  let notesFile = '';
  let adminNotes = '';
  let adminNotesFile = '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--skip-build') skipBuild = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--notes' && i + 1 < argv.length) notes = argv[++i];
    else if (arg.startsWith('--notes=')) notes = arg.slice('--notes='.length);
    else if (arg === '--notes-file' && i + 1 < argv.length) notesFile = argv[++i];
    else if (arg.startsWith('--notes-file=')) notesFile = arg.slice('--notes-file='.length);
    else if (arg === '--admin-notes' && i + 1 < argv.length) adminNotes = argv[++i];
    else if (arg.startsWith('--admin-notes=')) adminNotes = arg.slice('--admin-notes='.length);
    else if (arg === '--admin-notes-file' && i + 1 < argv.length) adminNotesFile = argv[++i];
    else if (arg.startsWith('--admin-notes-file=')) adminNotesFile = arg.slice('--admin-notes-file='.length);
    else throw new Error(`未知参数: ${arg}`);
  }
  if (notesFile) {
    notes = readFileSync(path.resolve(repoRoot, notesFile), 'utf8').trim();
  }
  if (adminNotesFile) {
    adminNotes = readFileSync(path.resolve(repoRoot, adminNotesFile), 'utf8').trim();
  }
  return { skipBuild, dryRun, notes, adminNotes };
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

function warnIfExeAuthenticodeInvalid(exePath) {
  if (process.platform !== 'win32') return;
  const escapedPath = exePath.replace(/'/g, "''");
  const psRes = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', `(Get-AuthenticodeSignature -LiteralPath '${escapedPath}').Status`],
    { encoding: 'utf8' },
  );
  const status = (psRes.stdout || '').trim();
  if (psRes.status !== 0 || status !== 'Valid') {
    console.warn(`[publish-release] 警告：安装包 Authenticode 状态为 "${status || 'Unknown'}"（非 Valid 签名）`);
  } else {
    console.log('  authenticode: Valid');
  }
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

function main() {
  const { skipBuild, dryRun, notes, adminNotes } = parseArgs(process.argv.slice(2));
  const { version, productName, updaterPubkey } = readSyncedVersion();

  if (!skipBuild) {
    const buildRes = spawnSync(
      process.execPath,
      [path.join(repoRoot, 'scripts', 'run-tauri.mjs'), 'build', '--', '--locked'],
      { cwd: repoRoot, stdio: 'inherit' },
    );
    if (buildRes.status !== 0) {
      process.exit(buildRes.status ?? 1);
    }
  }

  const targetDir = resolveTargetDir();
  const filename = `${productName}_${version}_x64-setup.exe`;
  const candidateExes = [
    path.join(targetDir, 'x86_64-pc-windows-msvc', 'release', 'bundle', 'nsis', filename),
    path.join(targetDir, 'release', 'bundle', 'nsis', filename),
  ].filter((p) => existsSync(p));
  candidateExes.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  const exePath = candidateExes[0] ?? path.join(targetDir, 'release', 'bundle', 'nsis', filename);
  const sigPath = `${exePath}.sig`;

  if (!existsSync(exePath)) throw new Error(`找不到安装包: ${exePath}`);
  if (!existsSync(sigPath)) throw new Error(`找不到更新签名文件: ${sigPath}`);

  const exeBytes = readFileSync(exePath);
  const sha256 = createHash('sha256').update(exeBytes).digest('hex');
  const size = statSync(exePath).size;
  const signature = readFileSync(sigPath, 'utf8').trim();
  if (!signature) throw new Error(`签名文件为空: ${sigPath}`);
  verifyUpdaterSignature(exeBytes, signature, updaterPubkey);
  warnIfExeAuthenticodeInvalid(exePath);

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

  if (dryRun) {
    console.log('[publish-release] dry-run 模式，跳过上传。');
    return;
  }

  if (!existsSync(wranglerRunner)) {
    throw new Error(`找不到 wrangler-run.cjs: ${wranglerRunner}`);
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'hsb-release-'));
  const manifestPath = path.join(tmpDir, 'latest.json');
  try {
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    // Upload installer binary first so latest.json never points to a missing object.
    runR2Put(r2Key, exePath, 'application/octet-stream');
    runR2Put('releases/desktop/latest.json', manifestPath, 'application/json');
    console.log('[publish-release] 发布完成！');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

import { pathToFileURL } from 'node:url';

export { verifyUpdaterSignature };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
