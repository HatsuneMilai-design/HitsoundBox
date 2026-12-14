import { describe, expect, it } from 'vitest';
import {
  BEATMAP_DOWNLOAD_HISTORY_KEY,
  clearBeatmapDownloadHistory,
  readBeatmapDownloadHistory,
  recordBeatmapDownloadHistory,
  removeBeatmapDownloadHistory,
} from '@/lib/beatmapDownloadHistory';

function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key), values };
}

describe('调取成功链接历史', () => {
  it('仅保存链接和成功调取时间，按最近成功置顶，重复归一合并', () => {
    const db = storage();
    recordBeatmapDownloadHistory('https://osu.ppy.sh/s/1', 10, db);
    recordBeatmapDownloadHistory('https://osu.ppy.sh/beatmapsets/2', 20, db);
    expect(recordBeatmapDownloadHistory('https://osu.ppy.sh/beatmapsets/1/?x=y', 30, db)).toEqual([
      { url: 'https://osu.ppy.sh/beatmapsets/1', downloadedAt: 30 },
      { url: 'https://osu.ppy.sh/beatmapsets/2', downloadedAt: 20 },
    ]);
    expect(JSON.parse(db.values.get(BEATMAP_DOWNLOAD_HISTORY_KEY)!)[0]).toEqual({ url: 'https://osu.ppy.sh/beatmapsets/1', downloadedAt: 30 });
  });
  it('最多留20条，单删和清空不影响别的本地数据', () => {
    const db = storage();
    db.setItem('other', 'keep');
    for (let i = 1; i <= 25; i++) recordBeatmapDownloadHistory(`https://osu.ppy.sh/s/${i}`, i, db);
    expect(readBeatmapDownloadHistory(db)).toHaveLength(20);
    expect(readBeatmapDownloadHistory(db).at(-1)?.url).toBe('https://osu.ppy.sh/beatmapsets/6');
    expect(removeBeatmapDownloadHistory('https://osu.ppy.sh/s/25', db)).toHaveLength(19);
    expect(readBeatmapDownloadHistory(db)[0].url).toBe('https://osu.ppy.sh/beatmapsets/24');
    clearBeatmapDownloadHistory(db);
    expect(readBeatmapDownloadHistory(db)).toEqual([]);
    expect(db.getItem('other')).toBe('keep');
  });
  it('坏JSON、非数组、超大记录均视为空；坏行、未知字段和重复行被清理', () => {
    const db = storage();
    for (const value of ['{bad', '{}', 'x'.repeat(100_000)]) {
      db.setItem(BEATMAP_DOWNLOAD_HISTORY_KEY, value);
      expect(readBeatmapDownloadHistory(db)).toEqual([]);
    }
    db.setItem(BEATMAP_DOWNLOAD_HISTORY_KEY, JSON.stringify([
      { url: 'https://evil.test/s/1', downloadedAt: 10 },
      { url: 'https://osu.ppy.sh/s/1', downloadedAt: 5, blob: 'must not retain' },
      { url: 'https://osu.ppy.sh/beatmapsets/1', downloadedAt: 15 },
      { url: 'https://osu.ppy.sh/s/2', downloadedAt: -1 }, null,
      { url: 'https://osu.ppy.sh/s/3', downloadedAt: Number.MAX_SAFE_INTEGER },
    ]));
    expect(readBeatmapDownloadHistory(db)).toEqual([{ url: 'https://osu.ppy.sh/beatmapsets/1', downloadedAt: 15 }]);
  });
  it('存储被拒绝不影响调取；非法URL不入历史', () => {
    const db = { getItem: () => { throw Error('denied'); }, setItem: () => { throw Error('denied'); }, removeItem: () => { throw Error('denied'); } };
    expect(readBeatmapDownloadHistory(db)).toEqual([]);
    expect(recordBeatmapDownloadHistory('https://osu.ppy.sh/s/1', 10, db)).toEqual([{ url: 'https://osu.ppy.sh/beatmapsets/1', downloadedAt: 10 }]);
    expect(recordBeatmapDownloadHistory('https://evil.test/s/1', 10, db)).toEqual([]);
    expect(() => clearBeatmapDownloadHistory(db)).not.toThrow();
    expect(removeBeatmapDownloadHistory('https://osu.ppy.sh/s/1', db)).toEqual([]);
  });
});
