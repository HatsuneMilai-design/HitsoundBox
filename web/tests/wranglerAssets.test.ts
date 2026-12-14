// wrangler.toml 静态资源配置守卫（2026-10-09 省额度）：
// run_worker_first 原来是 true——每个 JS / CSS / 字体 / 图片请求都先进 Worker，全部计入每日 10 万次请求；
// 改成只让 API 与音频流前缀先进 Worker，其余由平台直接托管（不计数）。
// 这四个前缀一个都不能少：/api/* 少了登录跳转会被 SPA 回退抢走（登录链路断），音频前缀少了会回 index.html。
// 同时安全头改由 dist/_headers 给静态资源加（tests/securityHeaders.test.ts）。

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const toml = readFileSync(path.resolve(__dirname, '../cloud/wrangler.toml'), 'utf8');

describe('cloud/wrangler.toml [assets]', () => {
  it('run_worker_first 是路径列表，含 /api/*、/sounds/*、/sounds-extra/*、/community/*', () => {
    const m = /run_worker_first\s*=\s*\[([^\]]*)\]/.exec(toml);
    expect(m, 'run_worker_first 必须是数组').not.toBeNull();
    const items = [...m![1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    for (const p of ['/api/*', '/sounds/*', '/sounds-extra/*', '/community/*']) expect(items).toContain(p);
    expect(toml).not.toMatch(/run_worker_first\s*=\s*true/);
  });

  it('SPA 回退仍由平台处理（两段式地址 /admin/users、/user/123 直接打开）', () => {
    expect(toml).toMatch(/not_found_handling\s*=\s*"single-page-application"/);
  });
});
