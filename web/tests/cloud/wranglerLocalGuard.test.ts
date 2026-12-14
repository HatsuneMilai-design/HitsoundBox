import { readFileSync } from 'node:fs';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const wrapper = path.resolve(__dirname, '../../cloud/wrangler-run.cjs');
const cloud = path.dirname(wrapper);
const commands = (values: string[][]) => values.map(value => [value]);

/** Execute the actual wrapper without loading Wrangler or contacting any server. */
function loadGuard() {
  const loadCli = vi.fn();
  const mod = { exports: {} as { assertLocalWranglerArgs?: (args: string[], cwd?: string) => void } };
  const req = Object.assign((name: string) => {
    if (name === 'node:path') return path;
    if (name === 'node:fs') return fs;
    if (name === 'module') return { _load: loadCli };
    throw new Error(`Unexpected require: ${name}`);
  }, { resolve: () => 'fake-wrangler-cli', main: {} });
  vm.runInNewContext(readFileSync(wrapper, 'utf8'), {
    module: mod,
    exports: mod.exports,
    require: req,
    process: { argv: ['node', wrapper], cwd: () => cloud },
    __dirname: cloud,
  });
  expect(loadCli).not.toHaveBeenCalled();
  expect(mod.exports.assertLocalWranglerArgs).toBeTypeOf('function');
  return mod.exports.assertLocalWranglerArgs!;
}

function runWrapper(args: string[]) {
  const loadCli = vi.fn();
  const mod = { exports: {} };
  const req = Object.assign((name: string) => {
    if (name === 'node:path') return path;
    if (name === 'node:fs') return fs;
    if (name === 'module') return { _load: loadCli };
    throw new Error(`Unexpected require: ${name}`);
  }, { resolve: () => 'fake-wrangler-cli', main: mod });
  const run = () => vm.runInNewContext(readFileSync(wrapper, 'utf8'), {
    module: mod,
    exports: mod.exports,
    require: req,
    process: { argv: ['node', wrapper, ...args], cwd: () => cloud },
    __dirname: cloud,
  });
  return { run, loadCli };
}

describe('Wrangler 本地配置不能进入远程命令', () => {
  it('实际入口在开发配置上传命令加载 CLI 前就拒绝', () => {
    const { run, loadCli } = runWrapper(['versions', 'upload', '--local', '-c', 'wrangler.dev.toml']);
    expect(run).toThrow(/本地/);
    expect(loadCli).not.toHaveBeenCalled();
  });

  it('实际入口仍启动明确本地的开发 Worker', () => {
    const { run, loadCli } = runWrapper(['dev', '--local', '-c', 'wrangler.dev.toml']);
    expect(run).not.toThrow();
    expect(loadCli).toHaveBeenCalledWith('fake-wrangler-cli', null, true);
  });

  it('实际入口保留正式配置发布行为', () => {
    const { run, loadCli } = runWrapper(['deploy', '--config', 'wrangler.toml']);
    expect(run).not.toThrow();
    expect(loadCli).toHaveBeenCalledWith('fake-wrangler-cli', null, true);
  });

  it.each(commands([
    ['deploy'], ['deploy', '--dry-run'], ['versions', 'upload'], ['versions', 'deploy'],
    ['secret', 'put', 'OSU_CLIENT_SECRET'], ['d1', 'delete', 'osl-db'], ['r2', 'bucket', 'create', 'test'],
  ]))('拒绝开发配置远程命令 %j', (command) => {
    const guard = loadGuard();
    expect(() => guard([...command, '--local', '--config', 'wrangler.dev.toml'], cloud)).toThrow(/本地|local/i);
  });

  it.each(['--remote', '--remote=true', '--remote=false'])('拒绝开发配置中的 %s', (remote) => {
    const guard = loadGuard();
    expect(() => guard(['dev', '--local', remote, '--config', 'wrangler.dev.toml'], cloud)).toThrow(/remote/i);
  });

  it.each(commands([
    ['dev'], ['d1', 'execute', 'osl-db'], ['d1', 'migrations', 'apply', 'osl-db'],
    ['r2', 'bulk', 'put', 'osl-sounds'], ['kv', 'key', 'put', 'example', 'value'],
  ]))('开发配置必须显式要求本地执行 %j', (command) => {
    const guard = loadGuard();
    expect(() => guard([...command, '--config', 'wrangler.dev.toml'], cloud)).toThrow(/--local/);
  });

  it.each(['--local=false', '--no-local'])('不能用 %s 绕过显式本地门槛', (override) => {
    const guard = loadGuard();
    expect(() => guard(['dev', '--local', override, '-c', 'wrangler.dev.toml'], cloud)).toThrow(/--local/);
  });

  it.each(commands([
    ['dev', '--local'], ['dev', '--local=true'], ['d1', 'execute', 'osl-db', '--local'],
    ['d1', 'migrations', 'apply', 'osl-db', '--local'], ['d1', 'migrations', 'list', 'osl-db', '--local'],
    ['d1', 'export', 'osl-db', '--local'], ['r2', 'bulk', 'put', 'osl-sounds', '--local'],
    ['r2', 'object', 'get', 'osl-sounds/example.wav', '--local'],
    ['r2', 'object', 'put', 'osl-sounds/example.wav', '--local'],
    ['r2', 'object', 'delete', 'osl-sounds/example.wav', '--local'],
    ['kv', 'key', 'put', 'example', 'value', '--local'],
  ]))('开发配置允许明确本地的命令 %j', (command) => {
    const guard = loadGuard();
    expect(() => guard([...command, '--config', 'wrangler.dev.toml'], cloud)).not.toThrow();
  });

  it.each(commands([
    ['--config', 'wrangler.dev.toml'], ['--config=wrangler.dev.toml'],
    ['-c', path.join(cloud, 'wrangler.dev.toml')], ['-c=wrangler.dev.toml'], ['-cwrangler.dev.toml'],
  ]))('所有配置参数拼法同样保护 %j', (config) => {
    const guard = loadGuard();
    expect(() => guard([...config, 'deploy'], cloud)).toThrow(/本地|local/i);
    expect(() => guard([...config, 'dev', '--local'], cloud)).not.toThrow();
  });

  it('多个配置参数不能绕过开发配置保护', () => {
    const guard = loadGuard();
    expect(() => guard(['deploy', '-c', 'wrangler.dev.toml', '-c', 'wrangler.toml'], cloud)).toThrow();
  });

  it.each(commands([
    ['deploy', '--config', 'wrangler.toml'], ['versions', 'upload', '-c', 'wrangler.toml'],
    ['d1', 'migrations', 'apply', 'osl-db', '--remote', '--config', 'wrangler.toml'], ['deploy'],
  ]))('正式配置保留既有命令 %j', (args) => {
    const guard = loadGuard();
    expect(() => guard(args, cloud)).not.toThrow();
  });
});
