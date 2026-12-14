/** 下载完成后调用 record；本地历史只有链接和时间，不含 .osz 数据。 */
import { parseBeatmapDownloadLink } from './beatmapDownload';

export const BEATMAP_DOWNLOAD_HISTORY_KEY = 'osl-beatmap-download-history:v1';
export const BEATMAP_DOWNLOAD_HISTORY_LIMIT = 20;
export type BeatmapDownloadHistoryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export interface BeatmapDownloadHistoryEntry { url: string; downloadedAt: number }

function browserStorage(): BeatmapDownloadHistoryStorage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

function normalize(entries: unknown[]): BeatmapDownloadHistoryEntry[] {
  const byUrl = new Map<string, BeatmapDownloadHistoryEntry>();
  for (const row of entries) {
    if (!row || typeof row !== 'object') continue;
    const candidate = row as Partial<BeatmapDownloadHistoryEntry>;
    if (typeof candidate.url !== 'string' || typeof candidate.downloadedAt !== 'number' ||
      !Number.isSafeInteger(candidate.downloadedAt) || candidate.downloadedAt < 0 || candidate.downloadedAt > 8.64e15) continue;
    try {
      const url = parseBeatmapDownloadLink(candidate.url).url;
      const previous = byUrl.get(url);
      if (!previous || candidate.downloadedAt > previous.downloadedAt) byUrl.set(url, { url, downloadedAt: candidate.downloadedAt });
    } catch { /* 旧的非法行直接丢掉，不重新请求网络。 */ }
  }
  return [...byUrl.values()].sort((a, b) => b.downloadedAt - a.downloadedAt).slice(0, BEATMAP_DOWNLOAD_HISTORY_LIMIT);
}

export function readBeatmapDownloadHistory(storage = browserStorage()): BeatmapDownloadHistoryEntry[] {
  try {
    const raw = storage?.getItem(BEATMAP_DOWNLOAD_HISTORY_KEY);
    if (!raw || raw.length > 64 * 1024) return [];
    const rows: unknown = JSON.parse(raw);
    return Array.isArray(rows) ? normalize(rows) : [];
  } catch { return []; }
}

function write(rows: BeatmapDownloadHistoryEntry[], storage: BeatmapDownloadHistoryStorage | undefined): void {
  try { storage?.setItem(BEATMAP_DOWNLOAD_HISTORY_KEY, JSON.stringify(rows)); } catch { /* 隐私模式或容量已满不阻止下载。 */ }
}

export function recordBeatmapDownloadHistory(
  url: string,
  downloadedAt = Date.now(),
  storage = browserStorage(),
): BeatmapDownloadHistoryEntry[] {
  const rows = normalize([{ url, downloadedAt }, ...readBeatmapDownloadHistory(storage)]);
  write(rows, storage);
  return rows;
}

export function removeBeatmapDownloadHistory(url: string, storage = browserStorage()): BeatmapDownloadHistoryEntry[] {
  let canonical: string;
  try { canonical = parseBeatmapDownloadLink(url).url; } catch { return readBeatmapDownloadHistory(storage); }
  const rows = readBeatmapDownloadHistory(storage).filter((row) => row.url !== canonical);
  write(rows, storage);
  return rows;
}

export function clearBeatmapDownloadHistory(storage = browserStorage()): void {
  try { storage?.removeItem(BEATMAP_DOWNLOAD_HISTORY_KEY); } catch { /* 本地存储不可用时保持可操作。 */ }
}
