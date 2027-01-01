/**
 * securityHeaders.ts — 安全响应头的单一来源（2026-10-09 省额度改造）。
 *
 * 静态资源不再经过 Worker（wrangler.toml 的 run_worker_first 改为只含 /api、音频流前缀——
 * 每个 JS / CSS / 字体 / 图片请求都进 Worker 会全部计入每日 10 万次请求），改由平台直接托管；
 * 平台托管的响应由构建时写进 dist/_headers 的规则加头（scripts/headersFile.ts 调 renderHeadersFile），
 * Worker 自己的响应（API / 音频流）由 worker.ts withSecurityHeaders 加同一组头。两边共用本文件，
 * 不会一边改了另一边漏掉（tests/securityHeaders.test.ts 守护）。
 *
 * 纯 TS，不依赖 Cloudflare 类型（根目录 vite 配置也会 import）。
 */

/**
 * script-src 的 'wasm-unsafe-eval' + blob:：编辑器变速不变调（signalsmith-stretch）用 blob: URL 加载 AudioWorklet
 * 模块并编译内嵌 WASM；缺任一项即静默回退变调。'wasm-unsafe-eval' 只放行 WASM 编译（不含 JS eval），
 * blob: 只能由同源脚本创建。connect-src 的 blob:：编辑器内嵌音效（.osz 自带自定义音效等）以 blob: ObjectURL
 * 经 fetch 取字节解码；缺此项线上这些音效全部取不到、静默回退默认（2026-10-08）。
 * img-src 的 a.ppy.sh = osu! 头像、assets.ppy.sh = 谱面推荐封面；media-src 的 b.ppy.sh = 谱面推荐试听
 * （<audio> 直链）。缺后两项线上推荐卡片无背景、试听无声（2026-10-09）。只放确切域名，不放通配。
 */
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob: https://a.ppy.sh https://assets.ppy.sh; media-src 'self' blob: https://b.ppy.sh; " +
  "connect-src 'self' blob: https://api.sayobot.cn https://txy1.sayobot.cn https://*.sayobot.cn:25225 https://osu.direct https://storage.osu.direct https://live.hitsoundbox.com wss://live.hitsoundbox.com; font-src 'self' data:; object-src 'none'; " +
  "frame-src 'self' https://player.bilibili.com https://www.youtube-nocookie.com; base-uri 'self'; frame-ancestors 'none'";

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  // 与边缘 Always Use HTTPS 配合；仅约束当前主机，浏览器会忽略本地 HTTP 响应上的 HSTS。
  'Strict-Transport-Security': 'max-age=2592000',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  // 2026-10-08 安全自检 L8：站点不用的强能力一律关掉（编辑器只用 Web Audio 输出，不要麦克风）
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
};

/** 静态资源的长缓存：带内容哈希的 /assets/* 一年不可变；不带哈希的字体 / 样例一天。 */
export const STATIC_CACHE_RULES: readonly { rule: string; cacheControl: string }[] = [
  { rule: '/assets/*', cacheControl: 'public, max-age=31536000, immutable' },
  { rule: '/fonts/*', cacheControl: 'public, max-age=86400' },
  { rule: '/samples/*', cacheControl: 'public, max-age=86400' },
  { rule: '/skins/*', cacheControl: 'public, max-age=86400' },
  { rule: '/sw.js', cacheControl: 'no-cache' },
];

/** Workers 静态资源的 `_headers` 文件内容（规则行 + 两空格缩进的头）。 */
export function renderHeadersFile(): string {
  const lines: string[] = ['# 由 cloud/src/securityHeaders.ts 生成（npm run build 写入 dist/_headers），不要手改', '/*'];
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) lines.push(`  ${k}: ${v}`);
  for (const r of STATIC_CACHE_RULES) lines.push(r.rule, `  Cache-Control: ${r.cacheControl}`);
  return lines.join('\n') + '\n';
}
