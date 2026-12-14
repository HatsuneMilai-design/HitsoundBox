import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { beforeAll, describe, expect, it } from 'vitest';
import { apiAuthMock, apiAuthOsu } from '../../cloud/src/auth';
import type { Env } from '../../cloud/src/env';

const root = path.resolve(__dirname, '../..');
const requireCloud = createRequire(path.join(root, 'cloud/package.json'));
const { build } = requireCloud('esbuild');
let production = '';
let local = '';

beforeAll(async () => {
  const { sharedBuildOpts } = await import('../../cloud/scripts/build.mjs');
  for (const dev of [false, true]) {
    const result = await build({
      ...sharedBuildOpts,
      entryPoints: [path.join(root, 'cloud/src/worker.ts')],
      write: false,
      define: { ...sharedBuildOpts.define, __OSL_DEV_AUTH__: String(dev) },
    });
    if (dev) local = result.outputFiles[0].text;
    else production = result.outputFiles[0].text;
  }
});

describe('Worker 开发登录与正式构建隔离', () => {
  it('源码未经构建注入常量时也默认关闭假登录，OAuth 配置错误正常返回', async () => {
    const request = new Request('http://127.0.0.1:8787/api/auth/mock');
    const env = { OSU_MOCK_AUTH: '1' } as Env;
    expect((await apiAuthMock(request, env, new URL(request.url))).status).toBe(404);
    const oauth = await apiAuthOsu(request, env);
    expect(oauth.status).toBe(503);
    expect(JSON.stringify(await oauth.json())).not.toContain('/api/auth/mock');
  });

  it('正式实际 bundle 不包含假登录路径、实现、开关或本地调试提示', () => {
    for (const marker of ['/api/auth/mock', 'apiAuthMock', 'OSU_MOCK_AUTH', 'dev-user']) {
      expect(production.includes(marker), `正式包不得包含 ${marker}`).toBe(false);
    }
    expect(production).toContain('/api/auth/osu/callback');
    expect(production).toContain('/api/editor');
  });

  it('只有显式本地构建保留假登录，运行时开关仍保留', () => {
    expect(local).toContain('/api/auth/mock');
    expect(local).toContain('apiAuthMock');
    expect(local).toContain('OSU_MOCK_AUTH');
  });

  it('共用构建选项默认关闭开发登录，不从进程环境打开', async () => {
    const { sharedBuildOpts } = await import('../../cloud/scripts/build.mjs');
    expect(sharedBuildOpts.define.__OSL_DEV_AUTH__).toBe('false');
  });

  it('本地配置单独产出开发 Worker，原本地 D1/R2 数据标识保留且远程绑定关闭', () => {
    const dev = readFileSync(path.join(root, 'cloud/wrangler.dev.toml'), 'utf8');
    const prod = readFileSync(path.join(root, 'cloud/wrangler.toml'), 'utf8');
    expect(dev).toContain('main = "dist-dev/worker.mjs"');
    expect(dev).toContain('--local-dev-auth');
    expect(dev).toContain('workers_dev = false');
    expect(dev.match(/remote\s*=\s*false/g)).toHaveLength(2);
    for (const name of ['database_id', 'database_name', 'bucket_name']) {
      expect(new RegExp(`${name}\\s*=\\s*"([^"]+)"`).exec(dev)?.[1])
        .toBe(new RegExp(`${name}\\s*=\\s*"([^"]+)"`).exec(prod)?.[1]);
    }
    expect(dev).toContain('ip = "127.0.0.1"');
  });

  it('开发和预览使用独立本地配置，正式配置不启用测试登录', () => {
    const devScript = readFileSync(path.join(root, 'scripts/dev.mjs'), 'utf8');
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    const cloudPkg = JSON.parse(readFileSync(path.join(root, 'cloud/package.json'), 'utf8'));
    const prod = readFileSync(path.join(root, 'cloud/wrangler.toml'), 'utf8');
    expect(devScript).toContain("'wrangler.dev.toml'");
    expect(pkg.scripts.preview).toContain('--config wrangler.dev.toml');
    expect(cloudPkg.scripts.dev).toContain('--local --config wrangler.dev.toml');
    expect(cloudPkg.scripts['db:migrate:local']).toContain('--local --config wrangler.dev.toml');
    expect(prod).not.toMatch(/^\s*OSU_MOCK_AUTH\s*=/m);
    expect(prod).not.toContain('--local-dev-auth');
  });
});
