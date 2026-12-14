// 播放计数攒批（2026-10-09 省额度）：原来每播一个音效就 POST 一次（1 次请求 + D1 读写各一行），
// 改为前端攒 30 秒或离开页面时一次发走：同一文件多次播放合并成 n。满 30 条提前发，避免请求体无限长。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlayQueue, PLAY_FLUSH_MS, PLAY_MAX_ENTRIES } from '@/lib/playStats';

describe('createPlayQueue', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('同一文件多次播放合并为 n；30 秒后一次发走；发完清空', () => {
    const sent: unknown[] = [];
    const q = createPlayQueue({ send: (body) => sent.push(body) });
    q.record(1, 'a.wav');
    q.record(1, 'a.wav');
    q.record(2, 'b/c.wav');
    expect(q.pending()).toBe(2);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(PLAY_FLUSH_MS - 1);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([
      {
        plays: [
          { libraryId: 1, path: 'a.wav', n: 2 },
          { libraryId: 2, path: 'b/c.wav', n: 1 },
        ],
      },
    ]);
    expect(q.pending()).toBe(0);
  });

  it('flush：有内容立刻发，没内容不发；定时器取消后不重复发', () => {
    const sent: unknown[] = [];
    const q = createPlayQueue({ send: (body) => sent.push(body) });
    q.flush();
    expect(sent).toEqual([]);
    q.record(1, 'a.wav');
    q.flush();
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(PLAY_FLUSH_MS * 2);
    expect(sent).toHaveLength(1);
  });

  it('满 30 个不同文件 → 提前发走', () => {
    const sent: { plays: unknown[] }[] = [];
    const q = createPlayQueue({ send: (body) => sent.push(body as { plays: unknown[] }) });
    for (let i = 0; i < PLAY_MAX_ENTRIES; i++) q.record(1, `f${i}.wav`);
    expect(sent).toHaveLength(1);
    expect(sent[0].plays).toHaveLength(PLAY_MAX_ENTRIES);
    expect(q.pending()).toBe(0);
  });

  it('单条 n 封顶 10（刷同一文件也只算 10 次）', () => {
    const sent: { plays: { n: number }[] }[] = [];
    const q = createPlayQueue({ send: (body) => sent.push(body as { plays: { n: number }[] }) });
    for (let i = 0; i < 25; i++) q.record(1, 'a.wav');
    q.flush();
    expect(sent[0].plays[0].n).toBe(10);
  });
});
