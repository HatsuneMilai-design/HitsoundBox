/**
 * edgeCache.ts — 公开、与访问者无关的响应进 Cloudflare 边缘缓存（Cache API；2026-10-09 省额度）。
 *
 * 只缓存公开设置及桌面发布清单。可下架的官方动态音效也要回源鉴权。
 * 旧 /sounds 与 /api/sounds、/api/tree 已归 Lasse 普通库，先查可见性，不进共享缓存。
 * **社区库音频与封面不进边缘缓存**：它们的可见性随库主 / 管理员操作变化（转私有、下架），共享缓存会多出一段
 * 仍能取到的窗口；浏览器私有缓存 + ETag/304 已经够用。
 * 只缓存 200 且 Cache-Control 明确 public 的响应；带 Range 的请求不走（R2 分段读本来就便宜）。
 * 管理员改设置 / 重建索引后清掉对应地址（只影响当前节点，其他节点按 s-maxage 过期）。
 * EDGE_CACHE=off 关闭（smoke 主实例：各断言之间会直接改 D1 / R2，不能有缓存）。
 */
import type { Env } from './env';

// /sounds 与旧索引属于可转私有、下架的 Lasse 普通库，必须先经过可见性门禁。
export const EDGE_CACHE_PATHS: readonly RegExp[] = [
  /^\/api\/desktop\/frontend\/latest\.json$/,
  /^\/api\/settings$/,
  /^\/api\/desktop\/(?:latest|updater\/latest\.json)$/,
];

export function edgeCacheable(env: Env, request: Request, path: string): boolean {
  if (env.EDGE_CACHE === 'off' || request.method !== 'GET' || request.headers.has('Range')) return false;
  return EDGE_CACHE_PATHS.some((re) => re.test(path));
}

/** Optional storage may stop answering. Release the caller and close any late response. */
export function optionalCacheOperation<T>(operation: () => Promise<T>, discardLate?: (value:T) => void): Promise<T | null> {
  return new Promise(resolve => {
    let expired = false;
    const timer = setTimeout(() => { expired = true; resolve(null); }, 1_500);
    const miss = () => { clearTimeout(timer); resolve(null); };
    try {
      operation().then(value => {
        clearTimeout(timer);
        if (expired) discardLate?.(value);
        else resolve(value);
      }, miss);
    } catch { miss(); }
  });
}

export async function edgeMatch(request: Request): Promise<Response | null> {
  return await optionalCacheOperation(() => caches.default.match(request), late => {
    void late?.body?.cancel().catch(() => {});
  }) ?? null;
}

/** 200 且 public 才存；private / no-store 一律不存。 */
export function edgePut(ctx: ExecutionContext, request: Request, res: Response): void {
  if (res.status !== 200) return;
  const cc = res.headers.get('Cache-Control') ?? '';
  if (!/\bpublic\b/.test(cc) || /\bprivate\b|no-store/.test(cc)) return;
  // Clone before the response is handed back to its reader. Only small settings/manifest
  // JSON responses reach this cache. The separately bounded ZIP path handles large bodies.
  const copy = res.clone();
  ctx.waitUntil(optionalCacheOperation(() => caches.default.put(request, copy)).then(() => {
    if (!copy.bodyUsed && copy.body && !copy.body.locked) void copy.body.cancel().catch(() => {});
  }));
}

export async function purgeEdge(origin: string, paths: readonly string[]): Promise<void> {
  await Promise.all(paths.map(p => optionalCacheOperation(() => caches.default.delete(new Request(origin + p)))));
}
