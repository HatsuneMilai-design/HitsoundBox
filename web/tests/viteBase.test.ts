// 构建 base 必须是绝对路径 '/'（2026-10-08 回归）：页面有了两段式地址（/admin/users、/user/123）后，
// 脚手架遗留的 base './' 让 index.html 用相对路径加载 ./assets/…，浏览器会去请求 /admin/assets/…，
// Worker 的 SPA 兜底回 index.html（text/html），模块脚本加载失败、整页空白。

import { describe, expect, it } from 'vitest';
import config from '../vite.config';

describe('vite 构建 base', () => {
  it("是 '/'（多段页面地址下资源也从站点根加载）", () => {
    expect((config as { base?: string }).base).toBe('/');
  });
});
