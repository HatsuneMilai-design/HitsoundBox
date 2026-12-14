const path = require('node:path');
const fs = require('node:fs');

// Parse only command-line inputs, before loading Wrangler or its credentials.
// Retain every occurrence: repeated options must not hide an earlier unsafe value.
const VALUE_OPTIONS = new Set([
  'config', 'cwd', 'env', 'script', 'path', 'assets', 'site', 'site-include', 'site-exclude',
  'name', 'tag', 'message', 'outdir', 'outfile', 'log-level', 'preview-alias',
  'compatibility-date', 'compatibility-flags', 'compatibility-flag', 'var', 'define', 'alias',
  'jsx-factory', 'jsx-fragment', 'tsconfig', 'secrets-file', 'dispatch-namespace',
  'port', 'ip', 'inspector-port', 'inspector-ip', 'persist-to', 'host', 'local-upstream',
  'local-protocol', 'upstream-protocol', 'https-key-path', 'https-cert-path',
  'command', 'file', 'output', 'binding', 'tunnel-name',
]);
const BOOLEAN_OPTIONS = new Set([
  'local', 'remote', 'tunnel', 'dry-run', 'bundle', 'minify', 'keep-vars', 'strict',
  'help', 'version', 'upload-source-maps', 'latest', 'json', 'yes',
]);
const OPTION_ALIASES = { c: 'config', e: 'env', l: 'local', r: 'remote', h: 'help', v: 'version' };

function parseWranglerArgs(args) {
  const options = [];
  const positionals = [];
  let i = 0;
  const add = (rawName, inline) => {
    const kebab = rawName.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
    const negated = kebab.startsWith('no-');
    const name = OPTION_ALIASES[negated ? kebab.slice(3) : kebab] || (negated ? kebab.slice(3) : kebab);
    let value = inline;
    if (negated) value = 'false';
    else if (value === undefined && VALUE_OPTIONS.has(name)) {
      value = args[i + 1] && !args[i + 1].startsWith('-') ? args[++i] : '';
    } else if (value === undefined && BOOLEAN_OPTIONS.has(name) && ['true', 'false', '0', '1'].includes(args[i + 1])) {
      value = args[++i];
    }
    options.push({ name, value: value === undefined ? 'true' : value });
  };
  for (; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const equals = arg.indexOf('=');
      add(arg.slice(2, equals < 0 ? undefined : equals), equals < 0 ? undefined : arg.slice(equals + 1));
    } else if (arg.startsWith('-') && arg.length > 1) {
      // yargs supports boolean clusters such as -rlc <config>, plus -c<config>.
      const short = arg.slice(1);
      for (let j = 0; j < short.length; j++) {
        const name = OPTION_ALIASES[short[j]] || short[j];
        if (VALUE_OPTIONS.has(name)) {
          const tail = short.slice(j + 1).replace(/^=/, '');
          add(name, tail || undefined);
          break;
        }
        if (short[j + 1] === '=') {
          add(name, short.slice(j + 2));
          break;
        }
        add(name);
      }
    } else positionals.push(arg);
  }
  return { options, positionals };
}

/** 开发配置只能用于明确的本机命令，在加载 Wrangler／凭据／网络之前检查。 */
function assertLocalWranglerArgs(args, cwd = process.cwd()) {
  const { options, positionals } = parseWranglerArgs(args);
  const configs = options.filter(option => option.name === 'config').map(option => option.value);
  if (!configs.some(config => path.basename(path.resolve(cwd, config)).toLowerCase() === 'wrangler.dev.toml')) return;
  // yargs dot notation turns --remote.mode into a truthy remote object.
  if (options.some(option => option.name.includes('.') &&
      ['remote', 'r', 'local', 'l', 'tunnel', 'tunnel-name'].includes(option.name.split('.')[0]))) {
    throw new Error('本地模式参数禁止点号嵌套，不得改变 local／remote 或公网隧道开关。');
  }
  if (options.some(option => option.name === 'remote')) {
    throw new Error('本地开发配置禁止 --remote，不得访问线上资源。');
  }
  if (options.some(option => option.name === 'tunnel' || option.name === 'tunnel-name')) {
    throw new Error('本地开发配置禁止公网 tunnel 隧道，不得对外暴露测试服务。');
  }
  const local = options.filter(option => option.name === 'local');
  if (!local.length || local.some(option => option.value !== 'true')) {
    throw new Error('本地开发配置必须显式使用 --local。');
  }
  const localCommands = [
    ['dev'],
    ['d1', 'execute'], ['d1', 'export'], ['d1', 'migrations', 'apply'], ['d1', 'migrations', 'list'],
    ['r2', 'object', 'get'], ['r2', 'object', 'put'], ['r2', 'object', 'delete'], ['r2', 'bulk', 'put'],
    ['kv', 'key', 'get'], ['kv', 'key', 'list'], ['kv', 'key', 'put'], ['kv', 'key', 'delete'],
    ['kv', 'bulk', 'put'], ['kv', 'bulk', 'delete'],
  ];
  if (!localCommands.some(prefix => prefix.every((word, i) => positionals[i] === word))) {
    throw new Error('本地开发配置仅允许本机开发及本地数据命令，禁止部署、版本上传和远程资源管理。');
  }
}

function inside(directory, target) {
  const rel = path.relative(directory, target);
  return !rel || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function samePath(left, right) {
  const resolvedLeft = path.resolve(left);
  const resolvedRight = path.resolve(right);
  return path.sep === '\\' ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase() : resolvedLeft === resolvedRight;
}

/** Check this project's actual source paths, not just its configuration filename. */
function assertProductionConfig(config) {
  const text = fs.readFileSync(config, 'utf8');
  const fields = new Map();
  let section = '';
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*(\[\[?[^\]]+\]\]?)\s*(?:#.*)?$/.exec(line);
    if (header) section = header[1];
    const field = /^\s*(main|directory|command|cwd)\s*=\s*["']([^"']+)["']\s*(?:#.*)?$/.exec(line);
    if (field) {
      const key = `${section}:${field[1]}`;
      if (fields.has(key)) throw new Error('正式发布配置中的构建路径不能重复。');
      fields.set(key, field[2]);
    }
  }
  const cloud = path.dirname(config);
  if (!samePath(path.resolve(cloud, fields.get(':main') || ''), path.join(cloud, 'dist-out/worker.mjs')) ||
      !samePath(path.resolve(cloud, fields.get('[assets]:directory') || ''), path.resolve(cloud, '../dist')) ||
      fields.get('[build]:command') !== 'node scripts/build.mjs' ||
      (fields.has('[build]:cwd') && !samePath(path.resolve(cloud, fields.get('[build]:cwd')), cloud))) {
    throw new Error('正式发布必须使用固定生产 Worker、静态资源目录及生产构建命令。');
  }
}

/** Upload commands cannot override the production build that was checked. */
function prepareWranglerArgs(args, cwd = process.cwd(), env = process.env || {}) {
  assertLocalWranglerArgs(args, cwd);
  const { options, positionals } = parseWranglerArgs(args);
  const commandLength = ['deploy', 'publish'].includes(positionals[0]) ? 1 :
    positionals[0] === 'versions' && positionals[1] === 'upload' ? 2 : 0;
  if (!commandLength) return args;
  const config = path.join(__dirname, 'wrangler.toml');
  const configs = options.filter(option => option.name === 'config');
  if (configs.length > 1 || (configs.length && !samePath(path.resolve(cwd, configs[0].value), config))) {
    throw new Error('正式上传只能使用本项目唯一的 cloud/wrangler.toml，禁止重复或替换配置。');
  }
  if (env.CLOUDFLARE_ENV) throw new Error('正式发布禁止用 CLOUDFLARE_ENV 改变目标环境。');
  const allowed = new Set([
    'config', 'script', 'path', 'dry-run', 'bundle', 'minify', 'keep-vars', 'strict',
    'message', 'tag', 'preview-alias', 'outdir', 'outfile', 'log-level', 'help', 'version',
    'upload-source-maps',
  ]);
  for (const option of options) {
    if (!allowed.has(option.name) || (option.name === 'bundle' && option.value !== 'true')) {
      throw new Error(`正式发布禁止覆盖构建或上传输入：--${option.name}。`);
    }
    if (['outdir', 'outfile'].includes(option.name) &&
        [path.resolve(__dirname, '../dist'), path.join(__dirname, 'dist-out'), path.join(__dirname, 'dist-dev')]
          .some(dir => inside(dir, path.resolve(cwd, option.value)))) {
      throw new Error('正式发布临时输出不能写入生产资产或本地／生产 Worker 构建目录。');
    }
  }
  const entries = [
    ...positionals.slice(commandLength),
    ...options.filter(option => option.name === 'script' || option.name === 'path').map(option => option.value),
  ];
  const worker = path.join(__dirname, 'dist-out/worker.mjs');
  if (entries.length > 1 || entries.some(entry => !samePath(path.resolve(cwd, entry), worker))) {
    throw new Error('正式上传入口只能是固定的 dist-out/worker.mjs，不得上传开发 Worker 或测试目录。');
  }
  assertProductionConfig(config);
  // An explicit path prevents Wrangler from discovering JSONC files or build redirects.
  return configs.length ? args : ['--config', config, ...args];
}

module.exports = { assertLocalWranglerArgs, prepareWranglerArgs };

if (require.main === module) {
  const args = prepareWranglerArgs(process.argv.slice(2));
  process.argv = [process.argv[0], process.argv[1], ...args];
  // 本机 node 是 Electron-node shim，避免 yargs 少切参数；按主模块加载 Wrangler。
  process.defaultApp = true;
  const Module = require('module');
  const cli = require.resolve('./node_modules/wrangler/wrangler-dist/cli.js');
  process.argv[1] = cli;
  Module._load(cli, null, true);
}
