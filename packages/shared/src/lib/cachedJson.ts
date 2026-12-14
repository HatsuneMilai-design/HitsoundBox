// 前端 JSON 缓存（2026-10-09 省额度）：官方音效索引（/api/sounds、/api/tree）和公开设置（/api/settings）
// 很少变，存进 localStorage 带时间戳：有效期内不发请求；过期才取；取失败退回旧数据（断网也能看列表）。
// 管理员重建索引 / 改设置后调 invalidateCachedJson 立刻失效（其他访客最多晚一个有效期看到）。

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = 'osl-json:';

function defaultStorage(): StorageLike | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

export interface CachedJsonOptions<T> {
  ttlMs: number;
  fetcher: () => Promise<T>;
  storage?: StorageLike;
  now?: () => number;
}

export async function cachedFetchJson<T>(url: string, opts: CachedJsonOptions<T>): Promise<T> {
  const storage = opts.storage ?? defaultStorage();
  const now = opts.now ?? Date.now;
  const key = PREFIX + url;
  let cached: { t: number; data: T } | null = null;
  try {
    const raw = storage?.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as { t?: unknown; data?: T };
      if (parsed && typeof parsed.t === 'number' && 'data' in parsed) cached = { t: parsed.t, data: parsed.data as T };
    }
  } catch {
    cached = null;
  }
  if (cached && now() - cached.t < opts.ttlMs) return cached.data;
  try {
    const data = await opts.fetcher();
    try {
      storage?.setItem(key, JSON.stringify({ t: now(), data }));
    } catch {
      // 存储满 / 不可用：本次照常返回，只是不缓存
    }
    return data;
  } catch (err) {
    if (cached) return cached.data;
    throw err;
  }
}

export function invalidateCachedJson(url: string, storage: StorageLike | undefined = defaultStorage()): void {
  try {
    storage?.removeItem(PREFIX + url);
  } catch {
    // 忽略
  }
}
