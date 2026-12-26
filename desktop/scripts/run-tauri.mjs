import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, rmdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hasNonAscii = Array.from(repoRoot).some((ch) => ch.charCodeAt(0) > 127);

const env = { ...process.env };
if (hasNonAscii && !env.CARGO_TARGET_DIR) {
  const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  env.CARGO_TARGET_DIR = path.join(localAppData, 'HitsoundBox-build', 'target');
}
const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('Usage: node scripts/run-tauri.mjs <cargo-test | cargo-clippy | tauri-args...>');
  process.exit(1);
}
const isSignedBuildCmd = args[0] === 'build' || args[0] === 'release-windows';
const defaultUpdaterKeyPath = [
  path.join(os.homedir(), '.tauri', 'hitsoundbox-updater.key'),
  path.resolve(repoRoot, '..', '.desktop-build', 'keys', 'hitsoundbox-updater.key'),
].find((p) => existsSync(p));
if (isSignedBuildCmd && !env.TAURI_SIGNING_PRIVATE_KEY && defaultUpdaterKeyPath) {
  env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(defaultUpdaterKeyPath, 'utf8');
  if (env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD === undefined) {
    env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '';
  }
}
if (args[0] === 'dev' && env.HSB_LOCAL_PORT !== undefined) {
  const port = Number(env.HSB_LOCAL_PORT);
  if (!/^[1-9]\d*$/.test(env.HSB_LOCAL_PORT) || port > 65535 || port === 1420) {
    console.error('HSB_LOCAL_PORT 必须是 1–65535 中除 1420 之外的端口');
    process.exit(1);
  }
}

if (args[0] === 'dev') {
  const readConfig = (file) => JSON.parse(readFileSync(path.join(repoRoot, 'src-tauri', file), 'utf8'));
  const { windows, permissions } = readConfig('capabilities/default.json');
  const { build, app } = readConfig('tauri.conf.json');
  const dev = {
    identifier: 'dev-server', windows, permissions, local: false,
    remote: { urls: [build.devUrl + '/*'] },
  };
  const capabilities = [...app.security.capabilities, dev];
  args.splice(1, 0, '--config', JSON.stringify({ app: { security: { capabilities } } }));
}

let res;
if (args[0] === 'cargo-test') {
  res = spawnSync('cargo', ['test', '--lib', ...args.slice(1)], {
    cwd: path.join(repoRoot, 'src-tauri'),
    env,
    stdio: 'inherit',
  });
} else if (args[0] === 'cargo-clippy') {
  res = spawnSync('cargo', ['clippy', ...args.slice(1)], {
    cwd: path.join(repoRoot, 'src-tauri'),
    env,
    stdio: 'inherit',
  });
} else {
  const cli = path.join(repoRoot, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  const signedRelease = args[0] === 'release-windows';
  if (!signedRelease) {
    res = spawnSync(process.execPath, [cli, ...args], { cwd: repoRoot, env, stdio: 'inherit' });
  } else {
    if (process.platform !== 'win32') throw new Error('Windows 发布需要在 Windows 上构建');
    const thumbprint = env.HSB_SIGNING_THUMBPRINT?.trim().toUpperCase();
    if (!thumbprint || !/^[0-9A-F]{40}$/.test(thumbprint)) {
      throw new Error('请为 HSB_SIGNING_THUMBPRINT 提供 Windows 代码签名证书指纹');
    }
    const timestamp = new URL(env.HSB_SIGNING_TIMESTAMP_URL ?? 'https://timestamp.digicert.com');
    if (!['https:', 'http:'].includes(timestamp.protocol)) throw new Error('签名时间戳服务须为 HTTP(S) 地址');
    env.CARGO_TARGET_DIR = path.resolve(env.CARGO_TARGET_DIR || path.join(repoRoot, 'src-tauri', 'target'));
    const signingDir = mkdtempSync(path.join(os.tmpdir(), 'hsb-sign-'));
    const config = path.join(signingDir, 'signing.json');
    try {
      writeFileSync(config, JSON.stringify({ bundle: { windows: {
        certificateThumbprint: thumbprint,
        digestAlgorithm: 'sha256',
        timestampUrl: timestamp.href,
        tsp: true,
      } } }));
      res = spawnSync(process.execPath, [cli, 'build', '--config', config, '--target', 'x86_64-pc-windows-msvc', '--', '--locked'], {
        cwd: repoRoot, env, stdio: 'inherit',
      });
      if (res.status === 0) {
        const app = JSON.parse(readFileSync(path.join(repoRoot, 'src-tauri', 'tauri.conf.json'), 'utf8'));
        const release = path.join(env.CARGO_TARGET_DIR, 'x86_64-pc-windows-msvc', 'release');
        env.HSB_VERIFY_EXE = path.join(release, 'hitsoundbox-desktop.exe');
        env.HSB_VERIFY_SETUP = path.join(release, 'bundle', 'nsis', `${app.productName}_${app.version}_x64-setup.exe`);
        const verify = [
          '$ErrorActionPreference = "Stop"',
          'foreach ($artifact in $env:HSB_VERIFY_EXE,$env:HSB_VERIFY_SETUP) {',
          ' $signature = Get-AuthenticodeSignature -LiteralPath $artifact',
          ' if ($signature.Status -ne "Valid" -or $signature.SignerCertificate.Thumbprint -ne $env:HSB_SIGNING_THUMBPRINT.Trim() -or -not $signature.TimeStamperCertificate) {',
          '  throw "Windows signature verification failed for $artifact"',
          ' }',
          '}',
        ].join("\n");
        res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', verify], {
          env, stdio: 'inherit',
        });
      }
    } finally {
      unlinkSync(config);
      rmdirSync(signingDir);
    }
  }
}

if (isSignedBuildCmd && res.status === 0) {
  const targetBase = path.resolve(env.CARGO_TARGET_DIR || path.join(repoRoot, 'src-tauri', 'target'));
  const releaseDir = args[0] === 'release-windows'
    ? path.join(targetBase, 'x86_64-pc-windows-msvc', 'release')
    : path.join(targetBase, 'release');
  const appConf = JSON.parse(readFileSync(path.join(repoRoot, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const setupName = `${appConf.productName}_${appConf.version}_x64-setup.exe`;
  const appOutDir = path.join(repoRoot, 'build', '当前版本', '主程序');
  const setupOutDir = path.join(repoRoot, 'build', '当前版本', '安装包');
  mkdirSync(appOutDir, { recursive: true });
  mkdirSync(setupOutDir, { recursive: true });
  const exeSrc = path.join(releaseDir, 'hitsoundbox-desktop.exe');
  if (existsSync(exeSrc)) copyFileSync(exeSrc, path.join(appOutDir, 'hitsoundbox-desktop.exe'));
  const resSrc = path.join(releaseDir, 'resources');
  if (existsSync(resSrc)) cpSync(resSrc, path.join(appOutDir, 'resources'), { recursive: true, force: true });
  for (const file of [setupName, `${setupName}.sig`]) {
    const srcFile = path.join(releaseDir, 'bundle', 'nsis', file);
    if (existsSync(srcFile)) copyFileSync(srcFile, path.join(setupOutDir, file));
  }
  console.log(`\n[build] 已同步当前版本到项目目录:\n  主程序: ${appOutDir}\n  安装包: ${setupOutDir}`);
}

process.exit(res.status ?? 1);
