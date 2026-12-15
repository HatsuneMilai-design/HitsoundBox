import { fetchJson } from '@/lib/api';
import type { BeatmapRecommendation, ProfileBeatmap, ProfileBeatmapCounts, ProfileBeatmapsPage, ProfileBeatmapType } from '@/types';

export function fetchProfileBeatmapCountsApi(osuId: number, signal?: AbortSignal): Promise<ProfileBeatmapCounts> {
  return fetchJson<ProfileBeatmapCounts>(`/api/users/${osuId}/beatmap-counts`, { signal });
}

export async function fetchProfileBeatmapsApi(osuId: number, type: ProfileBeatmapType, offset: number, signal: AbortSignal): Promise<ProfileBeatmapsPage> {
  return fetchJson<ProfileBeatmapsPage>(`/api/users/${osuId}/beatmaps?type=${type}&offset=${offset}`, { signal });
}

/** 卡片沿用浏览动作，id=0 表示没有推荐记录，收藏时不会发送伪造的推荐来源。 */
export function profileBeatmapCard(beatmap: ProfileBeatmap): BeatmapRecommendation {
  return {
    ...beatmap,
    id: 0,
    user_id: 0,
    created_at: '',
    comment: null,
    is_guest_map: beatmap.status === 'guest' ? true : undefined,
  };
}

export function profileBeatmapPreviewKey(osuId: number, type: ProfileBeatmapType, beatmapsetId: number): string {
  return `profile-beatmaps:${osuId}:${type}:${beatmapsetId}`;
}

/** 翻页期间官网排序可能变化，同一谱面集只展示一次。 */
export function appendProfileBeatmaps(previous: ProfileBeatmap[], incoming: ProfileBeatmap[]): ProfileBeatmap[] {
  const seen = new Set(previous.map((beatmap) => beatmap.beatmapset_id));
  return [...previous, ...incoming.filter((beatmap) => {
    if (seen.has(beatmap.beatmapset_id)) return false;
    seen.add(beatmap.beatmapset_id);
    return true;
  })];
}
