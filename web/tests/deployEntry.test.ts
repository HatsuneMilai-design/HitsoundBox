// 部署入口守卫：cloud 的 deploy 曾只跑 wrangler，wrangler.toml 的 [build] 只重建 Worker，
// 不会重建根目录 dist/ 前端，于是从 cloud 发布会把旧前端上线。
// 这里用纯文本断言锁定：根入口先构建、cloud 入口先构建根目录、wrangler 构建命令仍指向 scripts/build.mjs。

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');

function scriptsOf(rel: string): Record<string, string> {
  const pkg = JSON.parse(readFileSync(path.join(root, rel), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  return pkg.scripts ?? {};
}

const rootScripts = scriptsOf('package.json');
const cloudScripts = scriptsOf('cloud/package.json');
const toml = readFileSync(path.join(root, 'cloud/wrangler.toml'), 'utf8');

describe('deploy entry', () => {
  it('根 package.json 的 deploy 先构建前端，再从 cloud 部署', () => {
    const deploy = rootScripts.deploy ?? '';
    expect(deploy).toContain('npm run build');
    expect(deploy).toContain('cloud');
    expect(deploy).toContain('wrangler-run.cjs deploy');
    expect(deploy.indexOf('npm run build')).toBeLessThan(deploy.indexOf('wrangler-run.cjs deploy'));
  });

  it('cloud package.json 的 deploy 在 wrangler 之前构建根目录前端', () => {
    const deploy = cloudScripts.deploy ?? '';
    const buildAt = deploy.indexOf('npm --prefix .. run build');
    const wranglerAt = deploy.indexOf('wrangler-run.cjs deploy');
    expect(buildAt).toBeGreaterThanOrEqual(0);
    expect(wranglerAt).toBeGreaterThanOrEqual(0);
    expect(buildAt).toBeLessThan(wranglerAt);
  });

  it('cloud/wrangler.toml 仍有 [build] 且命令指向 scripts/build.mjs', () => {
    expect(toml).toMatch(/^\[build\]\s*$/m);
    expect(toml).toMatch(/^\s*command\s*=\s*"node scripts\/build\.mjs"\s*$/m);
  });
});
