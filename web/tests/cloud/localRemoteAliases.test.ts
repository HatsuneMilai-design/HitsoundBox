import { readFileSync } from 'node:fs';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const wrapper = path.resolve(__dirname, '../../cloud/wrangler-run.cjs');
const cloud = path.dirname(wrapper);

/** 不加载 Wrangler：确认入口在 CLI、凭据和网络之前拒绝这些真实别名。 */
function runWrapper(args: string[]) {
  const loadCli = vi.fn();
  const mod = { exports: {} };
  const req = Object.assign((name: string) => {
    if (name === 'node:path') return path;
    if (name === 'node:fs') return fs;
    if (name === 'module' || name === 'node:module') return { _load: loadCli };
    throw new Error(`Unexpected require: ${name}`);
  }, { resolve: () => 'fake-wrangler-cli', main: mod });
  return {
    loadCli,
    run: () => vm.runInNewContext(readFileSync(wrapper, 'utf8'), {
      module: mod, exports: mod.exports, require: req,
      process: { argv: ['node', wrapper, ...args], cwd: () => cloud },
      __dirname: cloud,
    }),
  };
}

describe('本地 Wrangler 的真实远程别名与公网隧道隔离', () => {
  // 安装的 Wrangler dev 使用 remote 的 alias:r；--local 与 -r 同时给出时 remote 优先。
  it.each(['-r', '--r', '-r=true', '--r=true', '-r=false', '--r=false'])('加载 CLI 前拒绝 remote 别名 %s', (remote) => {
    const { run, loadCli } = runWrapper(['dev', '--local', remote, '--config', 'wrangler.dev.toml']);
    expect(run).toThrow(/remote|远程|本地/i);
    expect(loadCli).not.toHaveBeenCalled();
  });

  // yargs 支持 boolean 短旗标组合，并在 c 后读取配置路径。
  it.each([
    ['dev', '-rlc', 'wrangler.dev.toml'],
    ['dev', '--local', '-rc', 'wrangler.dev.toml'],
  ])('短旗标组合不能隐去开发配置及远程模式：%j', (...args) => {
    const { run, loadCli } = runWrapper(args);
    expect(run).toThrow(/remote|远程|本地|参数/i);
    expect(loadCli).not.toHaveBeenCalled();
  });

  it.each(['-l=false', '--l=false', '--no-l'])('local 别名 %s 不能覆盖明确的本地要求', (override) => {
    const { run, loadCli } = runWrapper(['dev', '--local', override, '-c', 'wrangler.dev.toml']);
    expect(run).toThrow(/local|本地/i);
    expect(loadCli).not.toHaveBeenCalled();
  });

  // yargs 点号语法会把合法顶层的 boolean 变成对象，remote/tunnel 对象仍是 truthy。
  it.each(['--remote.mode=true', '--r.mode=true', '--no-remote.mode', '--local.mode=true', '--tunnel.name=test'])('点号语法 %s 不能把隔离开关变成对象', (nested) => {
    const { run, loadCli } = runWrapper(['dev', '--local', nested, '-c', 'wrangler.dev.toml']);
    expect(run).toThrow(/remote|local|tunnel|本地|隧道|参数/i);
    expect(loadCli).not.toHaveBeenCalled();
  });

  it.each([
    ['--tunnel'], ['--tunnel=true'], ['--tunnel', '--tunnel-name', 'test'],
    ['--tunnel-name', 'test'], ['--tunnelName', 'test'],
  ])('本地配置不能通过公网隧道对外暴露：%j', (...tunnel) => {
    const { run, loadCli } = runWrapper(['dev', '--local', ...tunnel, '-c', 'wrangler.dev.toml']);
    expect(run).toThrow(/tunnel|隧道|公网|本地/i);
    expect(loadCli).not.toHaveBeenCalled();
  });

  it('保留标准本机启动命令', () => {
    const { run, loadCli } = runWrapper(['dev', '--local', '--port', '8795', '-c', 'wrangler.dev.toml']);
    expect(run).not.toThrow();
    expect(loadCli).toHaveBeenCalledWith('fake-wrangler-cli', null, true);
  });
});
