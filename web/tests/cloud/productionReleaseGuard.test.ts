import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const wrapper = path.resolve(__dirname, '../../cloud/wrangler-run.cjs');
const cloud = path.dirname(wrapper);
const root = path.dirname(cloud);
const config = path.join(cloud, 'wrangler.toml');
const worker = path.join(cloud, 'dist-out/worker.mjs');
const source = fs.readFileSync(wrapper, 'utf8');

/** Run the actual entry point while replacing CLI loading with a spy. */
function runWrapper(args: string[], options: { cwd?: string; env?: Record<string, string>; configText?: string } = {}) {
  const loadCli = vi.fn();
  const mod = { exports: {} };
  const process = { argv: ['node', wrapper, ...args], cwd: () => options.cwd ?? cloud, env: options.env ?? {} };
  const guardedFs = {
    ...fs,
    readFileSync: (file: fs.PathOrFileDescriptor, encoding?: unknown) =>
      options.configText !== undefined && String(file) === config
        ? options.configText
        : fs.readFileSync(file, encoding as BufferEncoding),
  };
  const req = Object.assign((name: string) => {
    if (name === 'node:path') return path;
    if (name === 'node:fs') return guardedFs;
    if (name === 'module' || name === 'node:module') return { _load: loadCli };
    throw new Error(`Unexpected require: ${name}`);
  }, { resolve: () => 'fake-wrangler-cli', main: mod });
  const run = () => vm.runInNewContext(source, { module: mod, exports: mod.exports, require: req, process, __dirname: cloud });
  return { run, loadCli, process };
}

describe('production upload checks the actual deployment inputs before loading Wrangler', () => {
  it.each([
    ['deploy', '--assets', '../public'],
    ['deploy', '--assets=../public'],
    ['versions', 'upload', '--assets', '../public'],
    ['deploy', '--site', '../public'],
    ['deploy', '--site-include', '**/*'],
    ['deploy', '--script', 'dist-dev/worker.mjs'],
    ['deploy', '--script=dist-dev/worker.mjs'],
    ['deploy', 'dist-dev/worker.mjs'],
    ['versions', 'upload', 'dist-dev/worker.mjs'],
    ['versions', 'upload', '--path', '../public'],
    ['deploy', '--config', 'wrangler.dev.toml'],
    ['deploy', '--config', '../wrangler.toml'],
    ['deploy', '-c', 'wrangler.toml', '-c', 'wrangler.toml'],
    ['deploy', '--config', 'wrangler.toml', '--config', 'wrangler.dev.toml'],
    ['deploy', '--cwd', '../'],
    ['deploy', '--cwd=../'],
    ['--cwd', '../', 'versions', 'upload'],
    ['deploy', '--env', 'development'],
    ['deploy', '-e', 'development'],
    ['deploy', '-edevelopment'],
    ['versions', 'upload', '--env=development'],
    ['deploy', '--no-bundle'],
    ['deploy', '--bundle=false'],
    ['deploy', '--define', '__OSL_DEV_AUTH__:true'],
    ['deploy', '--alias', './wasm/unrar.wasm:../fixture.wasm'],
    ['deploy', '--experimental-config', 'wrangler.dev.toml'],
    ['deploy', '--outdir', '../dist'],
    ['deploy', '--outfile', '../dist/assets/local-worker.js'],
  ].map(args => [args]))('rejects changed production source or asset inputs %j', (args) => {
    const { run, loadCli } = runWrapper(args);
    expect(run).toThrow(/正式|本地|production|local/i);
    expect(loadCli).not.toHaveBeenCalled();
  });

  it.each([
    ['deploy', '--config', 'wrangler.toml'],
    ['deploy', '--config=wrangler.toml', '--dry-run'],
    ['deploy', '-cwrangler.toml', '--message', 'isolation correction'],
    ['deploy', '-c=wrangler.toml', '--dry-run', '--outdir', 'dry-run-check'],
    ['deploy', worker, '--config', config],
    ['deploy', '--script', worker, '--config', config],
    ['versions', 'upload', '--config', config, '--tag', 'isolation-check'],
    ['versions', 'upload', worker, '--config', config, '--dry-run'],
  ].map(args => [args]))('preserves the formal upload and dry-run inputs %j', (args) => {
    const { run, loadCli } = runWrapper(args);
    expect(run).not.toThrow();
    expect(loadCli).toHaveBeenCalledOnce();
  });

  it.each([['deploy'], ['versions', 'upload']].map(args => [args]))('pins omitted config to this project instead of discovering redirects %j', (args) => {
    const { run, loadCli, process } = runWrapper(args);
    expect(run).not.toThrow();
    expect(loadCli).toHaveBeenCalledOnce();
    expect(process.argv).toContain('--config');
    expect(process.argv).toContain(config);
  });

  it('accepts canonical absolute config when launched from the project root', () => {
    const { run, loadCli } = runWrapper(['deploy', '--config', config], { cwd: root });
    expect(run).not.toThrow();
    expect(loadCli).toHaveBeenCalledOnce();
  });

  it('pins implicit config before a positional separator so Wrangler reads it as an option', () => {
    const { run, process } = runWrapper(['deploy', '--']);
    expect(run).not.toThrow();
    expect(process.argv.indexOf('--config')).toBeLessThan(process.argv.indexOf('--'));
  });

  it('rejects an environment selected outside command-line arguments', () => {
    const { run, loadCli } = runWrapper(['deploy', '--config', config], { env: { CLOUDFLARE_ENV: 'development' } });
    expect(run).toThrow(/正式|环境/);
    expect(loadCli).not.toHaveBeenCalled();
  });

  it.each([
    ['main = "dist-out/worker.mjs"', 'main = "dist-dev/worker.mjs"'],
    ['directory = "../dist"', 'directory = "../public"'],
    ['command = "node scripts/build.mjs"', 'command = "node scripts/build.mjs --local-dev-auth"'],
  ])('rejects canonical config if its guarded source path changes: %s', (before, after) => {
    const configText = fs.readFileSync(config, 'utf8').replace(before, after);
    expect(configText).not.toBe(fs.readFileSync(config, 'utf8'));
    const { run, loadCli } = runWrapper(['deploy', '--config', config], { configText });
    expect(run).toThrow(/正式|production/i);
    expect(loadCli).not.toHaveBeenCalled();
  });

  it.each([
    ['d1', 'migrations', 'apply', 'osl-db', '--remote', '--config', 'wrangler.toml'],
    ['dev', '--local', '--config', 'wrangler.dev.toml'],
  ].map(args => [args]))('keeps existing remote administration and explicit local development %j', (args) => {
    const { run, loadCli } = runWrapper(args);
    expect(run).not.toThrow();
    expect(loadCli).toHaveBeenCalledOnce();
  });
});
