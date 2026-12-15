import { Loader2 } from 'lucide-react';
import { BeatmapCard } from '@/components/BeatmapCard';
import { profileBeatmapCard, profileBeatmapPreviewKey } from '@/lib/profileBeatmaps';
import { useProfileBeatmapCounts, useProfileBeatmaps } from '@/lib/useProfileBeatmaps';
import type { ProfileBeatmapType } from '@/types';

interface ProfileBeatmapsProps {
  osuId: number;
  isSystemUser?: boolean;
  onFavoriteChange?: (beatmapsetId: number, favorited: boolean) => void;
}

const SECTION_TITLES: Record<ProfileBeatmapType, string> = {
  ranked: 'Ranked 谱面',
  pending: 'Pending 谱面',
  guest: '客串谱面',
  graveyard: '坟图',
};

function ProfileBeatmapSection({ osuId, type, totalCount, onFavoriteChange }: ProfileBeatmapsProps & { type: ProfileBeatmapType; totalCount: number | null }) {
  const state = useProfileBeatmaps(osuId, type);
  const title = SECTION_TITLES[type];
  if (state.loaded && !state.loading && !state.error && state.beatmaps.length === 0 && state.nextOffset === null) return null;
  const hasBeatmaps = state.beatmaps.length > 0;
  const resolvedCount = state.nextOffset === null
    ? state.beatmaps.length
    : totalCount !== null
      ? Math.max(totalCount, state.beatmaps.length)
      : state.beatmaps.length;
  const showPlus = state.nextOffset !== null && totalCount === null;
  const status = state.error ? <>
    <p>{hasBeatmaps ? '更多谱面加载失败' : `${title}读取失败`}：{state.error}</p>
    <button type="button" data-testid={`profile-beatmaps-${type}-retry`} onClick={() => void state.loadMore()}>重试</button>
  </> : state.loading ? <><Loader2 size={14} className="animate-spin" />{hasBeatmaps ? `正在加载${title}…` : '正在读取官网作品…'}</>
    : state.nextOffset !== null && <button type="button" data-testid={`profile-beatmaps-${type}-more`} onClick={() => void state.loadMore()}>{hasBeatmaps ? '加载更多' : '继续查找'}{title}</button>;
  // 尚未找到作品时仅保留紧凑查询状态，不把未完成读取或失败渲染成空栏目。
  if (!hasBeatmaps) return <div className="profile-beatmaps-status" data-testid={`profile-beatmaps-${type}-status`} aria-label={`读取${title}`} aria-busy={state.loading} role="status">{status}</div>;
  return <section className="profile-beatmaps" data-testid={`profile-beatmaps-${type}`} aria-labelledby={`profile-beatmaps-${type}-title`} aria-busy={state.loading}>
    <div className="profile-section-heading">
      <h2 id={`profile-beatmaps-${type}-title`}>{title}</h2>
      <span className="profile-section-count" title={showPlus ? '已加载的谱面集数量' : '谱面集数量'}>{String(resolvedCount).padStart(2, '0')}{showPlus ? '+' : ''}</span>
    </div>
    <div className="profile-recommendation-list">
      {state.beatmaps.map((beatmap) => <BeatmapCard
        key={beatmap.beatmapset_id}
        variant="profile"
        rec={profileBeatmapCard(beatmap)}
        previewKey={profileBeatmapPreviewKey(osuId, type, beatmap.beatmapset_id)}
        onFavoriteChange={(value) => onFavoriteChange?.(beatmap.beatmapset_id, value)}
      />)}
    </div>
    {status && <div className="profile-beatmaps-status" role="status">{status}</div>}
  </section>;
}

/** 同时用于本人主页与公开主页；四种状态分别加载和隐藏。 */
export function ProfileBeatmaps({ osuId, isSystemUser, onFavoriteChange }: ProfileBeatmapsProps) {
  const enabled = !isSystemUser && Number.isSafeInteger(osuId) && osuId > 0;
  const counts = useProfileBeatmapCounts(osuId, enabled);
  if (!enabled) return null;
  return <>
    <ProfileBeatmapSection key={`${osuId}:ranked`} osuId={osuId} type="ranked" totalCount={counts?.ranked ?? null} onFavoriteChange={onFavoriteChange} />
    <ProfileBeatmapSection key={`${osuId}:pending`} osuId={osuId} type="pending" totalCount={counts?.pending ?? null} onFavoriteChange={onFavoriteChange} />
    <ProfileBeatmapSection key={`${osuId}:guest`} osuId={osuId} type="guest" totalCount={counts?.guest ?? null} onFavoriteChange={onFavoriteChange} />
    <ProfileBeatmapSection key={`${osuId}:graveyard`} osuId={osuId} type="graveyard" totalCount={counts?.graveyard ?? null} onFavoriteChange={onFavoriteChange} />
  </>;
}
