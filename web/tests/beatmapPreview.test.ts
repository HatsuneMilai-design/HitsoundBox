import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BeatmapRecommendation } from '@/types';

const h = vi.hoisted(() => ({
  volume: 0.8,
  claim: vi.fn(), release: vi.fn(),
  subscriptions: [] as ((state: { volume: number }) => void)[],
}));
vi.mock('@/store', () => ({ useStore: {
  getState: () => ({ volume: h.volume }),
  subscribe: (listener: (state: { volume: number }) => void) => { h.subscriptions.push(listener); return () => {}; },
} }));
vi.mock('@/lib/audio/auditionGate', () => ({ claimAudition: h.claim, releaseAudition: h.release }));

class PreviewAudio {
  src = '';
  preload = '';
  volume = 1;
  listeners = new Map<string, () => void>();
  pause = vi.fn();
  requests: { resolve: () => void; reject: (error: Error) => void }[] = [];
  play = vi.fn(() => new Promise<void>((resolve, reject) => this.requests.push({ resolve, reject })));
  addEventListener(event: string, listener: () => void) { this.listeners.set(event, listener); }
}

const recommendation = (id: number): BeatmapRecommendation => ({
  id, user_id: 2, beatmapset_id: 39804, beatmap_id: null,
  title: 'Test song', artist: 'Artist', mapper: null, difficulty: null,
  background: null, preview_url: `/preview/${Math.abs(id)}.mp3`,
  bpm: null, stars: null, osu_url: 'https://osu.ppy.sh/beatmapsets/39804', created_at: '',
});
let api: typeof import('@/lib/beatmapPreview');
let audio: PreviewAudio;
async function settle() { await Promise.resolve(); await Promise.resolve(); }

beforeEach(async () => {
  vi.resetModules(); vi.clearAllMocks();
  h.volume = 0.8; h.subscriptions = [];
  vi.stubGlobal('Audio', vi.fn(function Audio() { audio = new PreviewAudio(); return audio; }));
  api = await import('@/lib/beatmapPreview');
});
afterEach(() => { api.stopBeatmapPreview(); vi.unstubAllGlobals(); });

describe('谱面预览在推荐与收藏列表之间切换', () => {
  it('官网作品的字符串播放标识与推荐/收藏数字 id 隔离，并可单独暂停', () => {
    api.toggleBeatmapPreview(recommendation(1));
    api.toggleBeatmapPreview(recommendation(-1));
    api.toggleBeatmapPreview(recommendation(0), 'profile-beatmaps:7:ranked:1');
    api.toggleBeatmapPreview(recommendation(0), 'profile-beatmaps:7:graveyard:2');
    expect(api.beatmapPreviewId()).toBe('profile-beatmaps:7:graveyard:2');
    expect(audio.play).toHaveBeenCalledTimes(4);
    api.toggleBeatmapPreview(recommendation(0), 'profile-beatmaps:7:graveyard:2');
    expect(api.beatmapPreviewId()).toBeNull(); expect(audio.pause).toHaveBeenCalledOnce();
    audio.requests.forEach((request) => request.resolve());
  });

  it('旧预览的 play 拒绝不清掉新预览及其互斥所有权', async () => {
    const changed = vi.fn(); api.subscribeBeatmapPreview(changed);
    api.toggleBeatmapPreview(recommendation(1));
    api.toggleBeatmapPreview(recommendation(-1));
    const notifications = changed.mock.calls.length;
    audio.requests[0].reject(new Error('换音源中断旧播放'));
    await settle();
    expect(api.beatmapPreviewId()).toBe(-1);
    expect(audio.src).toBe('/preview/1.mp3');
    expect(changed).toHaveBeenCalledTimes(notifications);
    expect(h.release).not.toHaveBeenCalled();
    audio.requests[1].resolve();
  });

  it('同一张卡暂停后重新试听，第一轮迟到失败不影响第二轮', async () => {
    api.toggleBeatmapPreview(recommendation(3));
    api.toggleBeatmapPreview(recommendation(3));
    expect(api.beatmapPreviewId()).toBeNull();
    api.toggleBeatmapPreview(recommendation(3));
    h.release.mockClear();
    audio.requests[0].reject(new Error('暂停中断旧播放'));
    await settle();
    expect(api.beatmapPreviewId()).toBe(3);
    expect(h.release).not.toHaveBeenCalled();
    audio.requests[1].resolve();
  });

  it('离开或取消收藏停掉预览后，旧 play 失败不再通知或释放新来源', async () => {
    const changed = vi.fn(); api.subscribeBeatmapPreview(changed);
    api.toggleBeatmapPreview(recommendation(-4));
    api.stopBeatmapPreview();
    h.release.mockClear(); changed.mockClear();
    audio.requests[0].reject(new Error('卸载中断播放'));
    await settle();
    expect(api.beatmapPreviewId()).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    expect(h.release).not.toHaveBeenCalled();
  });

  it('当前播放失败仍清除状态并允许再次显式试听', async () => {
    api.toggleBeatmapPreview(recommendation(-5));
    audio.requests[0].reject(new Error('浏览器拒绝播放'));
    await settle();
    expect(api.beatmapPreviewId()).toBeNull();
    expect(h.release).toHaveBeenCalledWith('beatmap-preview');
    api.toggleBeatmapPreview(recommendation(-5));
    expect(api.beatmapPreviewId()).toBe(-5);
    expect(audio.play).toHaveBeenCalledTimes(2);
    audio.requests[1].resolve();
  });

  it('推荐正 ID 与收藏负 ID 分别标记状态，试听沿用全站音量与互斥入口', () => {
    api.toggleBeatmapPreview(recommendation(6));
    expect(audio.preload).toBe('none'); expect(audio.volume).toBe(0.8);
    expect(h.claim).toHaveBeenCalledWith('beatmap-preview', api.stopBeatmapPreview);
    api.toggleBeatmapPreview(recommendation(-6));
    expect(api.beatmapPreviewId()).toBe(-6);
    expect(audio.play).toHaveBeenCalledTimes(2);
    h.subscriptions[0]({ volume: 0 });
    expect(audio.volume).toBe(0);
    audio.requests.forEach(request => request.resolve());
  });

  it.each(['ended', 'error'])('%s 清除当前状态，旧播放拒绝不会重复清理', async (event) => {
    const changed = vi.fn(); api.subscribeBeatmapPreview(changed);
    api.toggleBeatmapPreview(recommendation(7));
    audio.listeners.get(event)?.();
    expect(api.beatmapPreviewId()).toBeNull();
    h.release.mockClear(); changed.mockClear();
    audio.requests[0].reject(new Error('旧播放迟到失败'));
    await settle();
    expect(h.release).not.toHaveBeenCalled(); expect(changed).not.toHaveBeenCalled();
  });
});
