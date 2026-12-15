import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const base = JSON.parse(readFileSync('src-tauri/capabilities/default.json', 'utf8'));
const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));

it('发布版仅授权本地服务端口', () => {
  expect(config.app.security.capabilities).toEqual(['default']);
  expect(base.remote.urls).toEqual(['http://127.0.0.1:18473/*']);
});

it('tauri:dev 在 CLI 参数分隔符之前叠加同权限的开发源', () => {
  const root = mkdtempSync(join(tmpdir(), 'hsb-tauri-'));
  try {
    for (const dir of ['scripts', 'src-tauri/capabilities', 'node_modules/@tauri-apps/cli']) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    for (const file of ['scripts/run-tauri.mjs', 'src-tauri/capabilities/default.json', 'src-tauri/tauri.conf.json']) {
      copyFileSync(file, join(root, file));
    }
    writeFileSync(join(root, 'node_modules/@tauri-apps/cli/tauri.js'), 'console.log(JSON.stringify(process.argv.slice(2)))');
    const args = JSON.parse(execFileSync(process.execPath, [join(root, 'scripts/run-tauri.mjs'), 'dev', '--', '--locked'],
      { encoding: 'utf8' }));
    expect(args).toEqual(['dev', '--config', expect.any(String), '--', '--locked']);
    const [prod, dev] = JSON.parse(args[2]).app.security.capabilities;
    expect(prod).toBe('default');
    expect(dev).toMatchObject({ windows: ['main'], remote: { urls: [config.build.devUrl + '/*'] }, permissions: base.permissions });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(['files.rs', 'user_sound_download.rs'])('%s 没有问号乱码', file => {
  expect(readFileSync(join('src-tauri/src', file), 'utf8').match(/\?{3,}/g)).toBeNull();
});
