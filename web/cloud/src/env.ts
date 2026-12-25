/**
 * env.ts — Worker 环境绑定与配置的共享类型（避免 worker.ts ↔ 路由模块循环引用）。
 *
 * 绑定在 wrangler.toml 里声明；密钥一律 `wrangler secret put`（不入仓）：
 *   wrangler secret put OSU_CLIENT_SECRET
 */
/** esbuild 在正式构建固定为 false；仅独立本地配置显式编译为 true。 */
declare global {
  const __OSL_DEV_AUTH__: boolean;
}

export interface Env {
  DB: D1Database;
  SOUNDS: R2Bucket;
  OPS_WEBHOOK?: string;
  OPS_VAULT?: R2Bucket;
  ASSETS: Fetcher;
  /** 协同直播房间 SQLite Durable Object 绑定（见 wrangler.toml）。 */
  LIVE_ROOMS?: DurableObjectNamespace;
  /** 全站实时失效广播 SQLite Durable Object 绑定（见 wrangler.toml）。 */
  SITE_EVENTS?: DurableObjectNamespace;
  /** Private bounded readers for library ZIPs and sparse sound-source checks. */
  LIBRARY_ZIP_PARTS?: DurableObjectNamespace;
  /** 逗号分隔的管理员 osu_id 列表（对应原 osu-oauth.config.json 的 adminOsuIds 别名） */
  ADMIN_OSU_IDS?: string;
  /** 逗号分隔的超级管理员 osu_id 列表（对应原 OSU_SUPER_ADMINS 环境变量） */
  OSU_SUPER_ADMINS?: string;
  /** osu! OAuth —— ID/redirect 可放 [vars]，SECRET 必须 wrangler secret */
  OSU_CLIENT_ID?: string;
  OSU_CLIENT_SECRET?: string;
  OSU_REDIRECT_URI?: string;
  /** 本地调试假登录开关：只在 wrangler dev 时临时 `OSU_MOCK_AUTH=1`，绝不写进 wrangler.toml */
  OSU_MOCK_AUTH?: string;
  /** OAuth code 交换中继地址（Workers 出口 IP 被 osu! 边缘限流时启用；secret 配置） */
  OSU_EXCHANGE_RELAY?: string;
  /** 中继共享密钥，随 X-Relay-Key 头校验（secret 配置） */
  OSU_RELAY_KEY?: string;
  /**
   * 限流（2026-10-08 安全自检 M1；D1 固定窗口计数，见 rateLimit.ts）。默认开启：
   * 写操作 60 / 内容创建 10 / 播放计数 10（2026-10-09 前端攒批后）（每分钟）；可用下列变量覆盖，RATE_LIMITS=off 关闭。
   */
  RATE_LIMITS?: string;
  RATE_LIMIT_WRITE?: string;
  RATE_LIMIT_CONTENT?: string;
  RATE_LIMIT_PLAY?: string;
  /** 编辑器云端保存的文件上传（默认每分钟 600）。 */
  RATE_LIMIT_EDITOR?: string;
  /** 音效库逐片上传（默认每分钟 300，独立于普通写操作）。 */
  RATE_LIMIT_MULTIPART?: string;
  /** 全局搜索（默认每分钟60）和整库打包下载（默认每分钟10）的独立读取配额。 */
  RATE_LIMIT_SEARCH?: string;
  RATE_LIMIT_DOWNLOAD?: string;
  /** Public discussion metadata, asset requests, and first-time difficulty initialization. */
  RATE_LIMIT_DISCUSSION_READ?: string;
  RATE_LIMIT_DISCUSSION_BLOB?: string;
  RATE_LIMIT_DISCUSSION_INIT?: string;
  /** 边缘缓存（2026-10-09，edgeCache.ts）：'off' 关闭（smoke 主实例）。 */
  EDGE_CACHE?: string;
  /** 看板娘「十云」DeepSeek 对话配置（密钥一律 wrangler secret put / .dev.vars，不入仓）。 */
  DEEPSEEK_API_KEY?: string;
  DEEPSEEK_BASE_URL?: string;
  DEEPSEEK_MODEL?: string;
  /** 看板娘「十云」对话每分钟限流（默认访客 5 / 登录用户 15）。 */
  RATE_LIMIT_MASCOT_GUEST?: string;
  RATE_LIMIT_MASCOT_USER?: string;
  /** OAuth 登录与回调按 IP 每分钟限流（默认 20）。 */
  RATE_LIMIT_AUTH?: string;
}

/** osu! OAuth 配置（对应 config.mjs getOsuOAuthConfig；文件配置 → env/secret）。 */
export function getOsuOAuthConfig(env: Env) {
  const clientId = env.OSU_CLIENT_ID ?? '';
  const clientSecret = env.OSU_CLIENT_SECRET ?? '';
  const redirectUri = env.OSU_REDIRECT_URI ?? 'http://localhost:8787/api/auth/osu/callback';
  return {
    clientId,
    clientSecret,
    redirectUri,
    configured: Boolean(clientId && clientSecret),
    /** 配置了中继则 code 交换改走中继（绕开 Workers 出口 IP 的 osu! 边缘限流） */
    exchangeRelay: (env.OSU_EXCHANGE_RELAY ?? '').replace(/\/+$/, ''),
    relayKey: env.OSU_RELAY_KEY ?? '',
  };
}

/** 逗号分隔的正整数列表解析（ADMIN_OSU_IDS / OSU_SUPER_ADMINS 共用；空串或非正整数不产生 0）。 */
export function parseIdList(value: string | undefined): number[] {
  return String(value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => Number(s))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
}
