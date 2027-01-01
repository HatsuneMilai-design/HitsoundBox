// 安全响应头（2026-10-09 省额度：静态资源不再经过 Worker，改由平台直接托管）：
// Worker 给 API 响应加的头 与 构建时写进 dist/_headers 给静态资源加的头 必须同一来源（cloud/src/securityHeaders.ts），
// 任何一边漏项都是安全退化。_headers 还给带哈希的 /assets/* 长缓存（浏览器一年内不再回源）。

import { describe, expect, it } from 'vitest';
import { renderHeadersFile, SECURITY_HEADERS } from '../cloud/src/securityHeaders';

describe('SECURITY_HEADERS', () => {
  it('六项安全头齐全；CSP 与 2026-10-08 安全自检定稿一致（wasm-unsafe-eval + blob:，无 unsafe-eval / unsafe-inline 脚本）', () => {
    expect(Object.keys(SECURITY_HEADERS).sort()).toEqual(
      ['Content-Security-Policy', 'Permissions-Policy', 'Referrer-Policy', 'Strict-Transport-Security', 'X-Content-Type-Options', 'X-Frame-Options'].sort(),
    );
    const csp = SECURITY_HEADERS['Content-Security-Policy'];
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval' blob:");
    expect(csp).toContain("connect-src 'self' blob:");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("'unsafe-eval'"); // 只放行 'wasm-unsafe-eval'（WASM 编译），不放 JS eval
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(SECURITY_HEADERS['X-Frame-Options']).toBe('DENY');
    expect(SECURITY_HEADERS['X-Content-Type-Options']).toBe('nosniff');
    // 先让当前主机记住 HTTPS 30 天，不预加载，也不替尚未启用 HTTPS 的子域作承诺。
    expect(SECURITY_HEADERS['Strict-Transport-Security']).toBe('max-age=2592000');
  });

  it('谱面下载只允许选定镜像及其CDN，保留blob且不扩大其他来源', () => {
    const csp = SECURITY_HEADERS['Content-Security-Policy'];
    const sources = /(?:^|;\s*)connect-src ([^;]*)/.exec(csp)?.[1].split(/\s+/);
    expect(sources).toEqual(["'self'", 'blob:', 'https://api.sayobot.cn', 'https://txy1.sayobot.cn', 'https://*.sayobot.cn:25225', 'https://osu.direct', 'https://storage.osu.direct', 'https://live.hitsoundbox.com', 'wss://live.hitsoundbox.com']);
  });

  // 谱面推荐卡片（BeatmapCard）直连 ppy 官方外站：封面 = assets.ppy.sh（osu! API covers.card / og:image，
  // recs.ts 兜底同域）、试听 = b.ppy.sh/preview/<id>.mp3（<audio> 直链）。缺任一项线上卡片无背景 / 试听无声
  // （2026-10-09 线上控制台：两者均报 CSP 拦截）。只放行确切域名，不放通配。
  it('谱面推荐的外站资源被放行：封面 img-src 含 assets.ppy.sh、试听 media-src 含 b.ppy.sh；不放通配', () => {
    const csp = SECURITY_HEADERS['Content-Security-Policy'];
    const directive = (name: string) =>
      (new RegExp(`(?:^|;\\s*)${name} ([^;]*)`).exec(csp)?.[1] ?? '').trim().split(/\s+/);
    const img = directive('img-src');
    const media = directive('media-src');
    expect(img).toContain('https://a.ppy.sh'); // 头像
    expect(img).toContain('https://assets.ppy.sh'); // 谱面封面
    expect(media).toContain('https://b.ppy.sh'); // 谱面试听
    for (const src of [...img, ...media]) {
      expect(src).not.toBe('*');
      expect(src).not.toBe('https:');
      expect(src).not.toContain('*.');
    }
  });
});

describe('renderHeadersFile（dist/_headers）', () => {
  const text = renderHeadersFile();
  const block = (rule: string) => {
    const lines = text.split('\n');
    const i = lines.indexOf(rule);
    expect(i, `规则 ${rule}`).toBeGreaterThanOrEqual(0);
    const out: string[] = [];
    for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]); j++) out.push(lines[j].trim());
    return out;
  };

  it('/* 带全部安全头，值与 Worker 一致', () => {
    const lines = block('/*');
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(lines).toContain(`${k}: ${v}`);
  });

  it('带哈希的 /assets/* 一年不可变；fonts / samples 一天；/sw.js 显式 no-cache；不含 Set-Cookie 之类的动态头', () => {
    expect(block('/assets/*')).toContain('Cache-Control: public, max-age=31536000, immutable');
    expect(block('/fonts/*')).toContain('Cache-Control: public, max-age=86400');
    expect(block('/samples/*')).toContain('Cache-Control: public, max-age=86400');
    expect(block('/skins/*')).toContain('Cache-Control: public, max-age=86400');
    expect(block('/sw.js')).toContain('Cache-Control: no-cache');
    expect(text).not.toMatch(/Set-Cookie/i);
    expect(text.endsWith('\n')).toBe(true);
  });
});

it('restricts the event player frame origins', () => {
  expect(SECURITY_HEADERS['Content-Security-Policy'].split(';').map(s => s.trim()).find(s => s.startsWith('frame-src'))).toBe(
    "frame-src 'self' https://player.bilibili.com https://www.youtube-nocookie.com",
  );
});
