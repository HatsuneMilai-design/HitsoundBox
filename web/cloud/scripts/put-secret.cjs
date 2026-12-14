// put-secret.cjs — 设置线上 Worker secret（2026-10-08 安全自检 C1 轮换用）。
//
//   node cloud/scripts/put-secret.cjs OSU_CLIENT_SECRET
//       交互式：在终端提示符里粘贴值（不经过聊天 / 命令行参数 / shell 历史）。
//   node cloud/scripts/put-secret.cjs OSU_RELAY_KEY --generate
//       生成 48 位随机中继密钥写入 Worker，同步改账号外置配置的 RELAY_KEY，
//       并在终端打印一次，供你粘进 Vercel 中继的 RELAY_KEY 环境变量。
//
// 走 wrangler-run.cjs 包装 + 本机代理（同部署命令）。
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { resolveRelayEnvPath } = require('../relay/config-path.cjs');

const name = process.argv[2] ?? '';
const generate = process.argv.includes('--generate');
if (!/^[A-Z][A-Z0-9_]*$/.test(name)) {
  console.error('用法：node cloud/scripts/put-secret.cjs <SECRET_NAME> [--generate]');
  process.exit(1);
}

const cloudDir = path.resolve(__dirname, '..');
const env = {
  ...process.env,
  HTTPS_PROXY: process.env.HTTPS_PROXY || 'http://127.0.0.1:7892',
  HTTP_PROXY: process.env.HTTP_PROXY || 'http://127.0.0.1:7892',
};
const args = [
  path.join(cloudDir, 'wrangler-run.cjs'),
  'secret',
  'put',
  name,
  '--config',
  path.join(cloudDir, 'wrangler.toml'),
];

if (!generate) {
  console.log(`即将设置线上 Worker secret：${name}。看到提示后粘贴新值并回车。`);
  const r = spawnSync(process.execPath, args, { stdio: 'inherit', env });
  process.exit(r.status ?? 1);
}

const value = randomBytes(24).toString('hex');
const r = spawnSync(process.execPath, args, { input: value, stdio: ['pipe', 'inherit', 'inherit'], env });
if (r.status !== 0) {
  console.error('设置失败，未改动本机 relay.env。');
  process.exit(r.status ?? 1);
}
const relayEnv = resolveRelayEnvPath();
if (name === 'OSU_RELAY_KEY' && fs.existsSync(relayEnv)) {
  const text = fs.readFileSync(relayEnv, 'utf8');
  const next = /^RELAY_KEY=.*$/m.test(text)
    ? text.replace(/^RELAY_KEY=.*$/m, `RELAY_KEY=${value}`)
    : `${text.trimEnd()}\nRELAY_KEY=${value}\n`;
  fs.writeFileSync(relayEnv, next);
  console.log('已同步账号外置运行配置的 RELAY_KEY。');
}
console.log('\n新密钥（只显示这一次，请复制到 Vercel 中继的 RELAY_KEY 环境变量后重新部署）：');
console.log(value);
