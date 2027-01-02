import { parseBeatmapDownloadLink, type WebBeatmapDownloadSourcePref } from '../lib/beatmapDownload';

export type BeatmapLinkSourcePref = WebBeatmapDownloadSourcePref;

export const BEATMAP_LINK_SOURCE_OPTIONS: ReadonlyArray<{ value: BeatmapLinkSourcePref; label: string }> = [
  { value: 'auto', label: 'Sayo' },
  { value: 'cloud_relay_first', label: '东京镜像' },
  { value: 'osu_direct_first', label: '直连' },
];

export interface BeatmapLinkEntrySummary {
  kind: 'set' | 'difficulty';
  title: string;
  detail: string;
}

export function describeBeatmapLinkEntry(url: string): BeatmapLinkEntrySummary {
  try {
    const target = parseBeatmapDownloadLink(url);
    if (target.setId !== null) {
      return { kind: 'set', title: `谱面集 ${target.setId}`, detail: target.beatmapId ? `预选难度 ${target.beatmapId}` : '全部难度' };
    }
    if (target.beatmapId !== null) return { kind: 'difficulty', title: `难度 ${target.beatmapId}`, detail: '按难度 ID 调取' };
    return { kind: 'set', title: url, detail: '' };
  } catch {
    return { kind: 'set', title: url, detail: '' };
  }
}

const pad2 = (value: number) => String(value).padStart(2, '0');

export function formatBeatmapLinkTime(timestamp: number, now: number): string {
  const minute = 60_000;
  const elapsed = now - timestamp;
  if (elapsed < minute) return '刚刚';
  if (elapsed < 60 * minute) return `${Math.floor(elapsed / minute)} 分钟前`;
  const date = new Date(timestamp);
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  if (timestamp >= startOfToday.getTime()) return `${Math.floor(elapsed / (60 * minute))} 小时前`;
  const startOfYesterday = new Date(startOfToday);
  startOfYesterday.setDate(startOfYesterday.getDate() - 1);
  if (timestamp >= startOfYesterday.getTime()) return `昨天 ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (date.getFullYear() === startOfToday.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日`;
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}
