// 同一 resolver 供手动启动、守护进程与密钥轮换使用；凭据永不回写项目目录。
const path = require('node:path');
const os = require('node:os');
const projectRoot = path.resolve(__dirname, '../..');
function resolveRelayEnvPath(env = process.env) {
  const value = env.OSL_RELAY_ENV_FILE || path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'osu-sound-library', 'relay', 'relay.env');
  if (!path.isAbsolute(value)) throw new Error('OSL_RELAY_ENV_FILE 必须是绝对路径');
  const resolved = path.resolve(value);
  const relative = path.relative(projectRoot, resolved);
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new Error('中继运行凭据必须放在项目目录外');
  }
  return resolved;
}
module.exports = { resolveRelayEnvPath };
if (require.main === module) {
  try { process.stdout.write(resolveRelayEnvPath()); }
  catch (err) { console.error(err.message); process.exitCode = 1; }
}
