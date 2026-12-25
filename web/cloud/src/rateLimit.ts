/**
 * rateLimit.ts — 写操作限流（2026-10-08 安全自检 M1，D1 固定窗口计数）。
 *
 * 最初用 Workers Rate Limiting 绑定（[[ratelimits]]），部署后线上实测 3.4 倍超额（每分钟 205 次对 60 次上限）
 * 仍全部放行——该绑定按机器缓存、异步汇总，官方文档也写明「宽松、最终一致、不作精确计数」，
 * 在本站流量形态下等于没有。改为 D1 计数：每个 (桶:主体, 窗口) 一行，INSERT … ON CONFLICT 自增并取回计数。
 *
 * - 表在首次使用时由 Worker 自建（CREATE TABLE IF NOT EXISTS；远端迁移不依赖 CLI 权限），
 *   migrations/0003_rate_limits.sql 同步记录结构。
 * - 配额可由环境变量覆盖（RATE_LIMIT_WRITE / _CONTENT / _PLAY / _EDITOR / _MULTIPART / _SEARCH / _DOWNLOAD，每分钟次数）；RATE_LIMITS=off 关闭（smoke 主实例）。
 * - 逐片上传和昂贵读取计数失败拒绝请求，其他桶计数失败保持放行并记日志。
 * - 约 1% 的请求顺手清掉两个窗口以前的旧行。
 */
import type { Env } from './env';

/** editor = 编辑器云端保存的文件上传（2026-10-08：一次保存可能有上百个音效文件，不占普通写操作配额）。 */
export type LimitBucket = 'write' | 'content' | 'play' | 'editor' | 'multipart' | 'search' | 'download' | 'discussionRead' | 'discussionBlob' | 'discussionInit' | 'mascotGuest' | 'mascotUser' | 'auth';

// play：2026-10-09 前端改为攒批（30 秒一发、一次最多 30 条），正常使用 1 分钟 2 次；120 → 10 封住刷播放数的放大空间。
// 最大可配置单包 2000MB 共 200 片；留出重试余量，避免快网络合法上传撞限流。
const DEFAULT_PER_MINUTE: Record<LimitBucket, number> = { write: 60, content: 10, play: 10, editor: 600, multipart: 300, search: 60, download: 10,
  discussionRead: 120, discussionBlob: 1200, discussionInit: 10, mascotGuest: 5, mascotUser: 15, auth: 20 };
const ENV_KEY: Record<LimitBucket, keyof Env> = {
  write: 'RATE_LIMIT_WRITE',
  content: 'RATE_LIMIT_CONTENT',
  play: 'RATE_LIMIT_PLAY',
  editor: 'RATE_LIMIT_EDITOR',
  multipart: 'RATE_LIMIT_MULTIPART',
  search: 'RATE_LIMIT_SEARCH',
  download: 'RATE_LIMIT_DOWNLOAD',
  discussionRead: 'RATE_LIMIT_DISCUSSION_READ',
  discussionBlob: 'RATE_LIMIT_DISCUSSION_BLOB',
  discussionInit: 'RATE_LIMIT_DISCUSSION_INIT',
  mascotGuest: 'RATE_LIMIT_MASCOT_GUEST',
  mascotUser: 'RATE_LIMIT_MASCOT_USER',
  auth: 'RATE_LIMIT_AUTH',
};
const WINDOW_SEC = 60;
const deniedWindows = new WeakMap<D1Database, { window: number; keys: Set<string> }>();
const MAX_DENIED_KEYS = 512;

export function rateLimitsEnabled(env: Env): boolean {
  return env.RATE_LIMITS !== 'off';
}

export function limitFor(env: Env, bucket: LimitBucket): number {
  const n = Number(env[ENV_KEY[bucket]]);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_PER_MINUTE[bucket];
}

const tablesReady = new WeakSet<D1Database>();

async function ensureTable(db: D1Database): Promise<void> {
  if (tablesReady.has(db)) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS rate_limits (
         k TEXT NOT NULL,
         w INTEGER NOT NULL,
         n INTEGER NOT NULL DEFAULT 0,
         PRIMARY KEY (k, w)
       )`,
    )
    .run();
  tablesReady.add(db);
}

/**
 * 记一次并判断是否放行。who = 'u:<userId>' 或 'ip:<ip>'。
 * 返回 true = 放行；false = 本窗口已超额。
 */
export async function hit(env: Env, bucket: LimitBucket, who: string, now = Date.now()): Promise<boolean> {
  if (!rateLimitsEnabled(env)) return true;
  const failClosed =
    bucket === 'multipart' ||
    bucket === 'search' ||
    bucket === 'download' ||
    bucket === 'mascotGuest' ||
    bucket === 'mascotUser' ||
    bucket === 'auth' ||
    bucket.startsWith('discussion');
  const w = Math.floor(now / 1000 / WINDOW_SEC);
  const cap = limitFor(env, bucket);
  const key = `${bucket}:${who}`;
  const deniedKey = `${key}:${cap}`;
  let denied = deniedWindows.get(env.DB);
  if (!denied || denied.window !== w) {
    denied = { window: w, keys: new Set() };
    deniedWindows.set(env.DB, denied);
  }
  if (denied.keys.has(deniedKey)) return false;
  try {
    await ensureTable(env.DB);
    const row = await env.DB.prepare(
      `INSERT INTO rate_limits (k, w, n) VALUES (?, ?, 1)
       ON CONFLICT (k, w) DO UPDATE SET n = n + 1
       WHERE rate_limits.n < ?
       RETURNING n`,
    )
      .bind(key, w, cap)
      .first<{ n: number }>();
    // 达上限后WHERE不再写入，RETURNING为空；本isolate随后直接拒绝，避免拒绝请求耗写额度。
    if (!row) {
      if (denied.keys.size >= MAX_DENIED_KEYS) denied.keys.delete(denied.keys.values().next().value!);
      denied.keys.add(deniedKey);
      return false;
    }
    if (Math.random() < 0.01) {
      try {
        await env.DB.prepare('DELETE FROM rate_limits WHERE w < ?').bind(w - 2).run();
      } catch (err) {
        console.error('[rateLimit] expired counter cleanup failed', err);
      }
    }
    if (failClosed && (!Number.isSafeInteger(row.n) || row.n < 1)) {
      throw new Error(`${bucket} rate counter returned no valid count`);
    }
    return row.n <= cap;
  } catch (err) {
    console.error(`[rateLimit] counter failed, ${failClosed ? 'denying' : 'allowing'} request`, err);
    return !failClosed;
  }
}
