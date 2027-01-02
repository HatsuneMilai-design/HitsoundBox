// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BeatmapLinkHistoryPanel } from '@/editor/BeatmapLinkHistoryPanel';
import { describeBeatmapLinkEntry, formatBeatmapLinkTime } from '@/editor/beatmapLinkHistoryFormat';

describe('describeBeatmapLinkEntry', () => {
  it('summarises set, set-with-difficulty and difficulty links', () => {
    expect(describeBeatmapLinkEntry('https://osu.ppy.sh/beatmapsets/2674907')).toEqual({ kind: 'set', title: '谱面集 2674907', detail: '全部难度' });
    expect(describeBeatmapLinkEntry('https://osu.ppy.sh/beatmapsets/2674907#osu/5812345')).toEqual({ kind: 'set', title: '谱面集 2674907', detail: '预选难度 5812345' });
    expect(describeBeatmapLinkEntry('https://osu.ppy.sh/beatmaps/5079781')).toEqual({ kind: 'difficulty', title: '难度 5079781', detail: '按难度 ID 调取' });
  });
  it('falls back to the raw url when it cannot be parsed', () => {
    expect(describeBeatmapLinkEntry('not a url')).toEqual({ kind: 'set', title: 'not a url', detail: '' });
  });
});

describe('formatBeatmapLinkTime', () => {
  const now = new Date(2027, 0, 2, 15, 30).getTime();
  it.each([
    [new Date(2027, 0, 2, 15, 29, 40).getTime(), '刚刚'],
    [now + 5_000, '刚刚'],
    [new Date(2027, 0, 2, 15, 3).getTime(), '27 分钟前'],
    [new Date(2027, 0, 2, 9, 0).getTime(), '6 小时前'],
    [new Date(2027, 0, 1, 23, 12).getTime(), '昨天 23:12'],
    [new Date(2027, 0, 1, 0, 0).getTime(), '昨天 00:00'],
    [new Date(2026, 11, 31, 23, 59).getTime(), '2026/12/31'],
  ])('%s -> %s', (timestamp, expected) => {
    expect(formatBeatmapLinkTime(timestamp, now)).toBe(expected);
  });
  it('uses month/day within the same year', () => {
    const mid = new Date(2027, 5, 20, 12).getTime();
    expect(formatBeatmapLinkTime(new Date(2027, 2, 8, 10).getTime(), mid)).toBe('3月8日');
  });
});

describe('BeatmapLinkHistoryPanel', () => {
  let cleanup: (() => Promise<void>) | null = null;
  afterEach(async () => { await cleanup?.(); cleanup = null; vi.unstubAllGlobals(); });

  async function mount(props: Partial<Parameters<typeof BeatmapLinkHistoryPanel>[0]> = {}) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const handlers = { onPick: vi.fn(), onRemove: vi.fn(), onClear: vi.fn(), onSource: vi.fn() };
    await act(async () => root.render(createElement(BeatmapLinkHistoryPanel, {
      entries: [
        { url: 'https://osu.ppy.sh/beatmapsets/2674907#osu/5812345', downloadedAt: Date.now() - 120_000 },
        { url: 'https://osu.ppy.sh/beatmaps/5079781', downloadedAt: Date.now() - 86_400_000 * 3 },
      ],
      activeIndex: 1,
      busy: false,
      canClear: true,
      compact: false,
      source: { value: 'cloud_relay_first', ariaLabel: '下载源偏好', onChange: handlers.onSource },
      onPick: handlers.onPick,
      onRemove: handlers.onRemove,
      onClear: handlers.onClear,
      ...props,
    })));
    cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
    return { host, handlers };
  }

  it('renders structured rows and routes pick, remove, clear and source actions', async () => {
    const { host, handlers } = await mount();
    const options = host.querySelectorAll<HTMLButtonElement>('[role="option"]');
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toContain('谱面集 2674907');
    expect(options[0].textContent).toContain('预选难度 5812345');
    expect(options[0].textContent).toContain('2 分钟前');
    expect(options[0].title).toBe('https://osu.ppy.sh/beatmapsets/2674907#osu/5812345');
    expect(options[1].getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('[data-testid="beatmap-link-history-count"]')?.textContent).toBe('2');

    await act(async () => options[1].click());
    expect(handlers.onPick).toHaveBeenCalledWith('https://osu.ppy.sh/beatmaps/5079781');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="删除历史记录 https://osu.ppy.sh/beatmaps/5079781"]')!.click());
    expect(handlers.onRemove).toHaveBeenCalledWith('https://osu.ppy.sh/beatmaps/5079781');
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="beatmap-link-history-clear"]')!.click());
    expect(handlers.onClear).toHaveBeenCalledOnce();

    const sources = host.querySelectorAll<HTMLButtonElement>('[data-testid="beatmap-link-source-bar"] button');
    expect(Array.from(sources, (b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['Sayo', 'false'], ['东京镜像', 'true'], ['直连', 'false']]);
    await act(async () => sources[2].click());
    expect(handlers.onSource).toHaveBeenCalledWith('osu_direct_first');
  });

  it('shows the empty state, disables clear and hides the source bar when asked', async () => {
    const { host } = await mount({ entries: [], canClear: false, source: null });
    expect(host.textContent).toContain('还没有调取记录');
    expect(host.querySelector<HTMLButtonElement>('[data-testid="beatmap-link-history-clear"]')!.disabled).toBe(true);
    expect(host.querySelector('[data-testid="beatmap-link-source-bar"]')).toBeNull();
    expect(host.querySelector('[data-testid="beatmap-link-history-count"]')).toBeNull();
  });

  it('disables picking while a download is busy', async () => {
    const { host } = await mount({ busy: true });
    expect(Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]'), (b) => b.disabled)).toEqual([true, true]);
  });
});
