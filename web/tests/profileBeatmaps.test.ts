import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { appendProfileBeatmaps, profileBeatmapCard, profileBeatmapPreviewKey } from '@/lib/profileBeatmaps';
import type { ProfileBeatmap, ProfileBeatmapType } from '@/types';

const h = vi.hoisted(() => ({
  states: {} as Record<string, unknown>,
  counts: null as Record<ProfileBeatmapType, number | null> | null,
  hook: vi.fn(),
  countsHook: vi.fn(),
  card: vi.fn(),
}));
vi.mock('@/lib/useProfileBeatmaps', () => ({
  useProfileBeatmaps: (id: number, type: ProfileBeatmapType) => { h.hook(id, type); return h.states[type]; },
  useProfileBeatmapCounts: (id: number, enabled = true) => { h.countsHook(id, enabled); return enabled ? h.counts : null; },
}));
vi.mock('@/components/BeatmapCard', () => ({ BeatmapCard: (props: unknown) => { h.card(props); return '谱面卡片'; } }));
import { ProfileBeatmaps } from '@/components/ProfileBeatmaps';

const beatmap: ProfileBeatmap = {
  beatmapset_id: 39804, beatmap_id: 131052, title: 'Move That Body', artist: 'Sota Fujimori',
  mapper: 'Mapper', difficulty: 'Extreme', background: 'cover', preview_url: 'preview',
  bpm: 196, stars: 6.17, osu_url: 'https://osu.ppy.sh/beatmapsets/39804', status: 'ranked',
  map_status: 'ranked',
  difficulties: [{ id: 131052, version: 'Extreme', stars: 6.17, mode: 'osu', bpm: 196, length_seconds: 120 }],
};
const empty = { beatmaps: [], loaded: true, loading: false, nextOffset: null, error: null, loadMore: vi.fn() };
const render = (props = { osuId: 7 }) => renderToStaticMarkup(createElement(ProfileBeatmaps, props));
beforeEach(() => { vi.clearAllMocks(); h.counts = null; h.states = { ranked: { ...empty }, pending: { ...empty }, guest: { ...empty }, graveyard: { ...empty } }; });

describe('官网作品分类呈现与卡片映射', () => {
  it('四种作品都没有时不渲染栏目；没有的单个栏目独立隐藏', () => {
    expect(render()).toBe(''); h.states.ranked = { ...empty, beatmaps: [beatmap] };
    expect(render()).toContain('profile-beatmaps-ranked'); expect(render()).not.toContain('profile-beatmaps-pending'); expect(render()).not.toContain('profile-beatmaps-guest'); expect(render()).not.toContain('profile-beatmaps-graveyard');
  });
  it('Pending 与客串谱面独立显示，按 Ranked → Pending → 客串谱面 → 坟图顺序排列', () => {
    h.states.pending = { ...empty, beatmaps: [{ ...beatmap, status: 'pending' }] };
    const onlyPending = render();
    expect(onlyPending).toContain('profile-beatmaps-pending'); expect(onlyPending).toContain('Pending 谱面');
    expect(onlyPending).not.toContain('profile-beatmaps-ranked'); expect(onlyPending).not.toContain('profile-beatmaps-guest'); expect(onlyPending).not.toContain('profile-beatmaps-graveyard');
    h.states.ranked = { ...empty, beatmaps: [beatmap] };
    h.states.guest = { ...empty, beatmaps: [{ ...beatmap, status: 'guest', map_status: 'loved' }] };
    h.states.graveyard = { ...empty, beatmaps: [{ ...beatmap, status: 'graveyard' }] };
    const all = render();
    expect(all).toContain('客串谱面');
    expect(all.indexOf('profile-beatmaps-ranked')).toBeLessThan(all.indexOf('profile-beatmaps-pending'));
    expect(all.indexOf('profile-beatmaps-pending')).toBeLessThan(all.indexOf('profile-beatmaps-guest'));
    expect(all.indexOf('profile-beatmaps-guest')).toBeLessThan(all.indexOf('profile-beatmaps-graveyard'));
  });
  it('坟图独立显示，不要求同时存在 Ranked 图', () => {
    h.states.graveyard = { ...empty, beatmaps: [{ ...beatmap, status: 'graveyard' }] };
    const html = render(); expect(html).toContain('profile-beatmaps-graveyard'); expect(html).not.toContain('profile-beatmaps-ranked');
  });
  it('加载/失败只保留紧凑状态行和重试入口，不展示没有作品的栏目', () => {
    h.states.ranked = { ...empty, loaded: false, loading: true };
    h.states.graveyard = { ...empty, loaded: false, error: '官网暂不可用' };
    const html = render(); expect(html).toContain('正在读取官网作品'); expect(html).toContain('坟图读取失败'); expect(html).toContain('profile-beatmaps-graveyard-retry');
    expect(html).not.toContain('<section'); expect(html).not.toContain('<h2');
  });
  it('四页空过滤后仍有后页时不展示空栏目，但保留继续查找入口', () => {
    h.states.ranked = { ...empty, nextOffset: 48 };
    const html = render();
    expect(html).toContain('profile-beatmaps-ranked-more'); expect(html).toContain('继续查找Ranked 谱面');
    expect(html).not.toContain('<section'); expect(html).not.toContain('<h2'); expect(html).not.toContain('profile-beatmaps-ranked-title');
  });
  it('有图后显示正常栏目与加载更多，拿到总数后显示完整数量且无 +，拿不到才降级为已加载+', () => {
    h.states.ranked = { ...empty, beatmaps: [beatmap], nextOffset: 12 };
    const fallbackHtml = render();
    expect(fallbackHtml).toContain('01+'); expect(fallbackHtml).toContain('<section'); expect(fallbackHtml).toContain('<h2'); expect(fallbackHtml).toContain('加载更多Ranked 谱面');

    h.counts = { ranked: 37, pending: null, guest: null, graveyard: null };
    const totalHtml = render();
    expect(totalHtml).toContain('>37<');
    expect(totalHtml).not.toContain('37+');
    expect(totalHtml).not.toContain('01+');

    h.states.ranked = { ...empty, beatmaps: [beatmap], nextOffset: null };
    const endHtml = render();
    expect(endHtml).toContain('>01<');
    expect(endHtml).not.toContain('>37<');
  });
  it('系统账号和无效 osu ID 不请求官网谱面', () => {
    expect(renderToStaticMarkup(createElement(ProfileBeatmaps, { osuId: 1, isSystemUser: true }))).toBe('');
    expect(render({ osuId: 0 })).toBe(''); expect(h.hook).not.toHaveBeenCalled();
  });
  it('使用个人页卡片和独立试听 key，不附加推荐编辑/删除权限；收藏通知原谱面集', () => {
    const changed = vi.fn(); h.states.ranked = { ...empty, beatmaps: [beatmap] };
    renderToStaticMarkup(createElement(ProfileBeatmaps, { osuId: 7, onFavoriteChange: changed }));
    const props = h.card.mock.calls[0][0];
    expect(props).toMatchObject({ variant: 'profile', previewKey: 'profile-beatmaps:7:ranked:39804', rec: { id: 0, comment: null, beatmap_id: 131052 } });
    expect(props.canDelete).toBeUndefined(); expect(props.onEditComment).toBeUndefined(); props.onFavoriteChange(true); expect(changed).toHaveBeenCalledWith(39804, true);
  });
  it('作品来源不会伪装为推荐，试听按用户、栏目和谱面集分离，客串谱面保留状态与难度列表', () => {
    expect(profileBeatmapCard(beatmap)).toMatchObject({ id: 0, user_id: 0, comment: null, beatmap_id: 131052, difficulties: beatmap.difficulties });
    expect(profileBeatmapCard({ ...beatmap, status: 'guest', map_status: 'loved' })).toMatchObject({ is_guest_map: true, map_status: 'loved' });
    expect(new Set([profileBeatmapPreviewKey(7, 'ranked', 1), profileBeatmapPreviewKey(8, 'ranked', 1), profileBeatmapPreviewKey(7, 'pending', 1), profileBeatmapPreviewKey(7, 'guest', 1), profileBeatmapPreviewKey(7, 'graveyard', 1), profileBeatmapPreviewKey(7, 'ranked', 2)]).size).toBe(6);
  });
  it('相邻页面排序重叠不产生重复卡片，保留首批顺序', () => {
    expect(appendProfileBeatmaps([beatmap], [beatmap, { ...beatmap, beatmapset_id: 2 }, { ...beatmap, beatmapset_id: 2 }]).map((map) => map.beatmapset_id)).toEqual([39804, 2]);
  });
});
