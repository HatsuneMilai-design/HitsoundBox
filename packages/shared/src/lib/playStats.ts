// 播放计数攒批（2026-10-09 省额度）：原来每播一个音效就 POST /api/stats/play 一次（1 次请求 + D1 读写各一行）。
// 改为攒 30 秒一次发走，同一文件多次播放合并成 n（单条封顶 10，满 30 条提前发）；
// 页面隐藏 / 离开时用 sendBeacon 把剩下的发走。后端对应 {plays:[{libraryId,path,n}]}（worker.ts apiStatsPlay）。

export const PLAY_FLUSH_MS = 30_000;
export const PLAY_MAX_ENTRIES = 30;
export const PLAY_MAX_N = 10;

export interface PlayEntry {
  libraryId: number;
  path: string;
  n: number;
}

export interface PlayBatch {
  plays: PlayEntry[];
}

export function createPlayQueue(opts: { send: (body: PlayBatch) => void; flushMs?: number }) {
  const map = new Map<string, PlayEntry>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (map.size === 0) return;
    const plays = [...map.values()];
    map.clear();
    opts.send({ plays });
  };
  const record = (libraryId: number, path: string): void => {
    const key = `${libraryId}|${path}`;
    const cur = map.get(key);
    if (cur) cur.n = Math.min(PLAY_MAX_N, cur.n + 1);
    else map.set(key, { libraryId, path, n: 1 });
    if (map.size >= PLAY_MAX_ENTRIES) {
      flush();
      return;
    }
    if (timer === null) timer = setTimeout(flush, opts.flushMs ?? PLAY_FLUSH_MS);
  };
  return { record, flush, pending: () => map.size };
}

// ---- 页面单例 ----

function sendBatch(body: PlayBatch): void {
  const json = JSON.stringify(body);
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && typeof navigator.sendBeacon === 'function') {
    navigator.sendBeacon('/api/stats/play', new Blob([json], { type: 'application/json' }));
    return;
  }
  void fetch('/api/stats/play', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: json, keepalive: true }).catch(
    () => {},
  );
}

let queue: ReturnType<typeof createPlayQueue> | null = null;

/** 记一次播放（fire-and-forget；真正发送最多延迟 30 秒）。 */
export function recordPlay(libraryId: number, path: string): void {
  if (!queue) {
    queue = createPlayQueue({ send: sendBatch });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') queue?.flush();
      });
      window.addEventListener('pagehide', () => queue?.flush());
    }
  }
  queue.record(libraryId, path);
}
