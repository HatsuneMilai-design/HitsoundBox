import { useDeviceAdaptation } from '@/lib/useDeviceAdaptation';
import { formatAccuracy } from '@/lib/formatAccuracy';
import { useEffect, useState } from 'react';
import { useStore } from '@/store';
import TopBar from '@/components/TopBar';
import { LibraryCard } from '@/components/LibraryCard';
import { BeatmapCard } from '@/components/BeatmapCard';
import { ProfileBeatmaps } from '@/components/ProfileBeatmaps';
import { ModQueueProfileCard } from '@/components/ModQueueProfileCard';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { safeHttpUrl } from '@/lib/safeUrl';
import { fetchPublicUserApi } from '@/lib/api';
import { FollowButton } from '@/components/social/widgets';
import type { PublicUserProfile } from '@/types';
import { Download, ExternalLink, FolderOpen, Loader2, Music2 } from 'lucide-react';
import { usePageReady } from '@/lib/pageTransition';
import {
  matchesSiteEventScopes,
  subscribeSiteEvents,
  subscribeSiteEventsReconnect,
  useActivePageRefresh,
} from '@/lib/siteEvents';
import { isNativeUserSoundDownloadAvailable, startUserSoundDownload, useUserSoundDownload } from '@/lib/userSoundDownload';
import './ProfilePage.css';

const MAX_CACHED_PROFILES = 24;
const USER_PROFILE_SCOPES = ['libraries', 'recommendations', 'follows'] as const;
const profileCache = new Map<number, { data: PublicUserProfile; rev: number }>();
let profileCacheRev = 0;
let profileInvalidationBound = false;

function ensureProfileInvalidationBound() {
  if (profileInvalidationBound) return;
  profileInvalidationBound = true;
  subscribeSiteEvents((events) => {
    if (matchesSiteEventScopes(events, USER_PROFILE_SCOPES)) {
      profileCacheRev += 1;
    }
  });
  subscribeSiteEventsReconnect(() => {
    profileCacheRev += 1;
  });
}

function getCachedProfile(id: number | null | undefined) {
  if (id == null) return null;
  const hit = profileCache.get(id);
  if (!hit) return null;
  profileCache.delete(id);
  profileCache.set(id, hit);
  return hit;
}

function setCachedProfile(id: number, data: PublicUserProfile) {
  profileCache.delete(id);
  profileCache.set(id, { data, rev: profileCacheRev });
  if (profileCache.size > MAX_CACHED_PROFILES) {
    const oldestKey = profileCache.keys().next().value;
    if (oldestKey !== undefined) profileCache.delete(oldestKey);
  }
}

// Keep module-level cache private for react-refresh compatibility.

/** Read-only public profile for any user (opened from search / hover cards). */
export default function UserProfilePage({ userId }: { userId?: number | null } = {}) {
  const adaptDevice = useDeviceAdaptation();
  const storeUserId = useStore((s) => s.viewUserId);
  const view = useStore((s) => s.view);
  const viewUserId = userId !== undefined ? userId : storeUserId;
  const isUserPageActive = view === 'user' && viewUserId != null;
  const navigateLibrary = useStore((s) => s.navigateLibrary);
  const downloadState = useUserSoundDownload();
  const isDownloadingUser =
    downloadState.phase === 'preparing' ||
    downloadState.phase === 'downloading' ||
    downloadState.phase === 'packaging';
  // 结果按用户 id 记（2026-10-09）：换人时不用在 effect 里先清空（lint），也不会把上一个人的资料当成「好了」
  ensureProfileInvalidationBound();
  const cachedEntry = getCachedProfile(viewUserId);
  const [loaded, setLoaded] = useState<{ id: number; data: PublicUserProfile | null; error: string | null } | null>(
    () => (viewUserId != null && cachedEntry ? { id: viewUserId, data: cachedEntry.data, error: null } : null),
  );
  const current =
    loaded && loaded.id === viewUserId
      ? loaded
      : viewUserId != null && cachedEntry
        ? { id: viewUserId, data: cachedEntry.data, error: null }
        : null;
  const data = current?.data ?? null;
  const error = current?.error ?? null;
  // 跳转加载动画：这个人的资料到了（或出错）才算好
  usePageReady(current !== null);

  useEffect(() => {
    if (viewUserId == null) return;
    const cached = getCachedProfile(viewUserId);
    if (cached && cached.rev === profileCacheRev) return;
    let cancelled = false;
    fetchPublicUserApi(viewUserId)
      .then((d) => {
        setCachedProfile(viewUserId, d);
        if (!cancelled) setLoaded({ id: viewUserId, data: d, error: null });
      })
      .catch((e) => {
        if (!cancelled && !cached) {
          setLoaded({ id: viewUserId, data: null, error: e instanceof Error ? e.message : String(e) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [viewUserId]);

  useActivePageRefresh({
    enabled: viewUserId != null,
    active: isUserPageActive,
    backgroundRefresh: false,
    scopes: USER_PROFILE_SCOPES,
    onRefresh: async () => {
      if (viewUserId == null) return;
      try {
        const d = await fetchPublicUserApi(viewUserId);
        setCachedProfile(viewUserId, d);
        setLoaded({ id: viewUserId, data: d, error: null });
      } catch {
        /* keep existing profile data */
      }
    },
  });

  const stat = (label: string, value: string | number | null | undefined) =>
    value === null || value === undefined || value === '' ? null : (
      <div className="profile-stat">
        <div className="profile-stat-value">{value}</div>
        <div className="profile-stat-label">{label}</div>
      </div>
    );

  return (
    <div className="profile-page" data-touch={adaptDevice || undefined}>
      <TopBar />
      <div className="profile-scroll osu-scroll">
        <main className="profile-container">
          {error ? (
            <p className="profile-page-message">{error}</p>
          ) : !data ? (
            <div className="profile-page-message" role="status" aria-label="加载个人资料">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : (
            <>
              <section className="profile-hero" aria-label="玩家资料">
                <div className="profile-identity">
                  <Avatar className="profile-avatar">
                    <AvatarImage src={data.user.avatar || undefined} alt={data.user.username} />
                    <AvatarFallback className="bg-[#28243c] text-2xl text-white">
                      {data.user.username.slice(0, 1).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className="profile-name-block">
                    <h1 title={data.user.username}>
                      {data.user.username}
                      {data.user.is_system_user && <span className="profile-official-badge">官方</span>}
                    </h1>
                    <p>osu! id · {data.user.osu_id}</p>
                  </div>
                  <div className="profile-identity-actions">
                    {safeHttpUrl(data.user.profile_url) && (
                      <a href={safeHttpUrl(data.user.profile_url)} target="_blank" rel="noreferrer" className="profile-osu-link">
                        osu! 主页 <ExternalLink size={16} />
                      </a>
                    )}
                    <FollowButton
                      osuId={data.user.osu_id}
                      initialFollowing={data.user.is_following}
                      className="profile-follow-action"
                      onChange={(following, followerCount) =>
                        setLoaded((s) =>
                          s?.data && s.data.user.osu_id === data.user.osu_id
                            ? {
                                ...s,
                                data: { ...s.data, user: { ...s.data.user, is_following: following, follower_count: followerCount } },
                              }
                            : s,
                        )
                      }
                    />
                  </div>
                </div>
                <div className="profile-stats profile-stats-public">
                  {stat('PP', data.user.pp !== null ? Math.round(data.user.pp).toLocaleString() : null)}
                  {stat('准确率', formatAccuracy(data.user.accuracy))}
                  {stat('全球排名', data.user.rank !== null ? `#${data.user.rank.toLocaleString()}` : null)}
                  {stat('地区', data.user.country)}
                  {stat('粉丝', data.user.follower_count)}
                  {stat('关注', data.user.following_count)}
                </div>
              </section>

              <div className="profile-body">
                <aside className="profile-sidebar">
                  <section className="profile-panel profile-bio" aria-labelledby="public-profile-bio-title">
                    <h2 id="public-profile-bio-title" className="profile-panel-title">关于我</h2>
                    <p className={`profile-bio-copy${data.user.bio ? '' : ' profile-muted'}`}>
                      {data.user.bio || '还没有填写简介。'}
                    </p>
                  </section>
                  <ModQueueProfileCard osuId={data.user.osu_id} />
                </aside>

                <div className="profile-main">
                  <section className="profile-libraries" aria-labelledby="public-profile-libraries-title">
                    <div className="profile-section-heading">
                      <h2 id="public-profile-libraries-title">音效库</h2>
                      <span className="profile-section-count">{String(data.libraries_total ?? data.libraries.length).padStart(2, '0')}</span>
                      {data.libraries.length > 0 && (
                        <button
                          type="button"
                          className="profile-download-all-btn"
                          disabled={isDownloadingUser}
                          title={
                            isNativeUserSoundDownloadAvailable()
                              ? `下载 ${data.user.username} 的全部音效到 Hitsound 文件夹`
                              : `打包下载 ${data.user.username} 的全部音效 (ZIP)`
                          }
                          onClick={() =>
                            void startUserSoundDownload({
                              kind: 'user',
                              username: data.user.username,
                              libraries: data.libraries,
                            })
                          }
                        >
                          {isDownloadingUser && downloadState.activeKey === `user:${data.user.id}` ? (
                            <Loader2 size={14} className="animate-spin" />
                          ) : (
                            <Download size={14} />
                          )}
                          下载全部音效
                        </button>
                      )}
                    </div>
                    {data.libraries.length === 0 ? (
                      <div className="profile-empty">
                        <span className="profile-empty-icon"><FolderOpen size={24} /></span>
                        <p>还没有公开的音效库。</p>
                      </div>
                    ) : (
                      <div className="profile-library-grid">
                        {data.libraries.map((lib) => (
                          <LibraryCard
                            key={lib.id}
                            lib={{ ...lib, owner_username: data.user.username, owner_avatar: data.user.avatar, owner_osu_id: data.user.osu_id }}
                            onOpen={() => {
                              navigateLibrary(lib.is_system ? 'official' : { kind: 'community', id: lib.id });
                            }}
                          />
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="profile-recommendations" aria-labelledby="public-profile-recs-title">
                    <div className="profile-section-heading">
                      <h2 id="public-profile-recs-title">推荐谱面</h2>
                      <span className="profile-section-count">{String(data.recommendations_total ?? data.recommendations.length).padStart(2, '0')}</span>
                    </div>
                    {data.recommendations.length > 0 ? (
                      <div className="profile-recommendation-list">
                        {data.recommendations.map((r) => (
                          <BeatmapCard key={r.id} variant="profile" rec={{ ...r, owner_username: data.user.username, owner_avatar: data.user.avatar }} />
                        ))}
                      </div>
                    ) : (
                      <div className="profile-empty">
                        <span className="profile-empty-icon"><Music2 size={24} /></span>
                        <p>还没有推荐的谱面。</p>
                      </div>
                    )}
                  </section>

                  <ProfileBeatmaps osuId={data.user.osu_id} isSystemUser={data.user.is_system_user} />
                </div>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
