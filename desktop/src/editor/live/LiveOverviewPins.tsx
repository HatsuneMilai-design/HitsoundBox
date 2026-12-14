// 底部整曲全览条「圆润地图标记头像」覆盖层：
// - 仅在协同直播中显示（包含自己与全部在线成员）；
// - 悬浮在 36px 底部全览条正上方，圆润水滴底端轻贴全览条顶边并与条内彩线对齐；
// - 相近位置自动聚合为「主头像 + "+N"」角标，悬停展开成员列表，点击他人可跳转并跟随。

import { useEffect, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import guestAvatarUrl from '@/assets/guest-avatar.webp';
import type { EditorClockLike } from '../core/editorClock';
import type { EditorDerivedState } from '../playfield/derivedState';
import { overviewTimeToX, resolveOverviewLength } from '../timeline/overviewMapping';
import { estimateRemoteTime } from './liveCanvasOverlay';
import {
  clusterOverviewPinItems,
  resolveParticipantAvatarUrl,
  type OverviewPinCluster,
  type OverviewPinItem,
} from './liveOverviewPinsLayout';
import type { LiveSession, LiveUiSnapshot } from './liveSession';

function formatClock(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const min = Math.floor(safe / 60_000);
  const sec = Math.floor((safe % 60_000) / 1000);
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

/** 圆润水滴地图标记路径：顶部饱满圆形 + 平滑 S 曲线收束为圆角底端（无尖锐刺角）。 */
const ROUNDED_PIN_PATH =
  'M 16 1 C 8.268 1 2 7.268 2 15 C 2 22.1 6.8 27.6 12.6 33.8 C 14.4 35.7 15.1 37.2 16 37.2 C 16.9 37.2 17.6 35.7 19.4 33.8 C 25.2 27.6 30 22.1 30 15 C 30 7.268 23.732 1 16 1 Z';

function PinAvatarContent({
  avatarUrl,
  username,
  failed,
  onError,
  size = 'pin',
}: {
  avatarUrl: string | null;
  username: string;
  failed: boolean;
  onError: () => void;
  size?: 'pin' | 'row';
}) {
  if (avatarUrl && !failed) {
    return (
      <img
        src={avatarUrl}
        alt={username}
        className={size === 'pin' ? 'live-overview-pin-img' : 'live-overview-cluster-img'}
        draggable={false}
        referrerPolicy="no-referrer"
        onError={onError}
      />
    );
  }
  return (
    <img
      src={guestAvatarUrl}
      alt={username}
      className={size === 'pin' ? 'live-overview-pin-img' : 'live-overview-cluster-img'}
      draggable={false}
    />
  );
}

export interface LiveOverviewPinsProps {
  session: LiveSession;
  snapshot: LiveUiSnapshot;
  derived: EditorDerivedState;
  clock: EditorClockLike;
  getTrackLength: () => number;
  onSeekToTime?: (timeMs: number) => void;
}

export function LiveOverviewPins({
  session,
  snapshot,
  derived,
  clock,
  getTrackLength,
  onSeekToTime,
}: LiveOverviewPinsProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [clusters, setClusters] = useState<OverviewPinCluster[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [failedAvatars, setFailedAvatars] = useState<ReadonlySet<string>>(() => new Set());
  const widthRef = useRef(0);
  const lastSigRef = useRef('');
  const getTrackLengthRef = useRef(getTrackLength);

  useEffect(() => {
    getTrackLengthRef.current = getTrackLength;
  }, [getTrackLength]);

  const active = snapshot.phase === 'connected' || snapshot.phase === 'reconnecting';

  useEffect(() => {
    if (!active) {
      lastSigRef.current = '';
      return;
    }

    const el = layerRef.current;
    if (!el) return;

    const updateWidth = () => {
      widthRef.current = el.clientWidth;
    };
    updateWidth();

    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);

    let rafId = 0;
    let lastComputeAt = 0;

    const compute = (now: number) => {
      rafId = requestAnimationFrame(compute);
      if (now - lastComputeAt < 45) return;
      lastComputeAt = now;

      const width = widthRef.current;
      const length = resolveOverviewLength(
        getTrackLengthRef.current(),
        derived.maxEndTime,
        derived.beatmap.data.editor.bookmarks,
      );
      if (width <= 0 || length <= 0 || snapshot.participants.length === 0) {
        if (lastSigRef.current !== '') {
          lastSigRef.current = '';
          setClusters([]);
        }
        return;
      }

      const selfId = snapshot.self?.clientId ?? null;
      const hostDiffId = snapshot.hostDifficultyId;
      const items: OverviewPinItem[] = [];

      for (const p of snapshot.participants) {
        const isSelf = p.clientId === selfId;
        let timeMs = p.timeMs;
        let diffId = p.difficultyId ?? null;
        if (isSelf) {
          timeMs = clock.currentTime;
          diffId = snapshot.viewingDifficultyId ?? hostDiffId;
        } else {
          const cursor = session.overlay.cursors.get(p.clientId);
          if (cursor) {
            timeMs = estimateRemoteTime(cursor, now);
            diffId = cursor.difficultyId ?? diffId;
          }
        }
        const rawX = overviewTimeToX(timeMs, length, width);
        if (!Number.isFinite(rawX)) continue;
        const clampedX = Math.max(14, Math.min(Math.max(14, width - 14), rawX));
        const otherDifficulty = Boolean(hostDiffId && diffId && diffId !== hostDiffId);
        items.push({
          clientId: p.clientId,
          username: p.username,
          color: p.color,
          avatarUrl: resolveParticipantAvatarUrl(p),
          isHost: p.isHost,
          isSelf,
          isGuest: p.isGuest,
          timeMs,
          x: Math.round(clampedX * 2) / 2,
          rawX,
          otherDifficulty,
        });
      }

      const nextClusters = clusterOverviewPinItems(items);
      const sig = nextClusters
        .map(
          (c) =>
            `${c.id}@${Math.round(c.x)}:${c.members
              .map((m) => `${m.clientId},${m.color},${m.username},${m.avatarUrl ?? ''},${Math.floor(m.timeMs / 1000)},${m.otherDifficulty ? 1 : 0}`)
              .join(';')}`,
        )
        .join('|');

      if (sig !== lastSigRef.current) {
        lastSigRef.current = sig;
        setClusters(nextClusters);
      }
    };

    rafId = requestAnimationFrame(compute);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [active, snapshot.participants, snapshot.self?.clientId, snapshot.hostDifficultyId, snapshot.viewingDifficultyId, derived, clock, session]);

  if (!active || clusters.length === 0) {
    return <div ref={layerRef} className="live-overview-pins-layer" aria-hidden="true" />;
  }

  const markAvatarFailed = (url: string | null) => {
    if (!url) return;
    setFailedAvatars((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  };

  const handleSelectMember = (member: OverviewPinItem) => {
    if (member.isSelf) return;
    const isFollowing = snapshot.followClientId === member.clientId;
    if (isFollowing) {
      session.setFollow(null);
      return;
    }
    session.setFollow(member.clientId);
    // 若本地尚未缓存对方实时光标，主动 seek 到该成员当前上报的时间点。
    if (!session.overlay.cursors.has(member.clientId)) {
      clock.seek(member.timeMs);
      onSeekToTime?.(member.timeMs);
    }
  };

  return (
    <div ref={layerRef} className="live-overview-pins-layer" data-testid="live-overview-pins">
      {clusters.map((cluster) => {
        const { primary, members } = cluster;
        const isCluster = members.length > 1;
        const isHovered = hoveredId === cluster.id;
        const isFollowingPrimary = !isCluster && snapshot.followClientId === primary.clientId;
        const avatarFailed = Boolean(primary.avatarUrl && failedAvatars.has(primary.avatarUrl));

        return (
          <div
            key={cluster.id}
            className={`live-overview-pin-anchor ${isHovered ? 'is-hovered' : ''} ${primary.isSelf ? 'is-self' : ''} ${primary.otherDifficulty && !isCluster ? 'is-other-diff' : ''}`}
            style={{ left: `${cluster.x}px` }}
            onPointerEnter={() => setHoveredId(cluster.id)}
            onPointerLeave={() => setHoveredId((cur) => (cur === cluster.id ? null : cur))}
            onPointerDown={(e) => e.stopPropagation()}
            data-testid={`live-overview-pin-${primary.clientId}`}
          >
            {isHovered && (
              <div
                className={`live-overview-pin-popover ${isCluster ? 'is-cluster' : ''}`}
                role="tooltip"
                data-testid="live-overview-pin-popover"
              >
                {isCluster ? (
                  <div className="live-overview-cluster-list">
                    {members.map((m) => {
                      const mFollowing = snapshot.followClientId === m.clientId;
                      const mFailed = Boolean(m.avatarUrl && failedAvatars.has(m.avatarUrl));
                      return (
                        <button
                          key={m.clientId}
                          type="button"
                          disabled={m.isSelf}
                          className={`live-overview-cluster-row ${mFollowing ? 'is-following' : ''}`}
                          onClick={() => handleSelectMember(m)}
                          title={m.isSelf ? '你自己' : mFollowing ? '点击取消跟随' : `点击跟随 ${m.username}`}
                        >
                          <span className="live-overview-cluster-avatar-ring" style={{ borderColor: m.color }}>
                            <PinAvatarContent
                              avatarUrl={m.avatarUrl}
                              username={m.username}
                              failed={mFailed}
                              onError={() => markAvatarFailed(m.avatarUrl)}
                              size="row"
                            />
                          </span>
                          <span className="live-overview-cluster-name">{m.username}</span>
                          {m.isHost && <span className="live-member-badge is-host">主播</span>}
                          {m.isSelf && <span className="live-member-badge">你</span>}
                          {mFollowing && (
                            <span className="live-member-badge is-host">
                              <Eye size={9} className="inline" />
                            </span>
                          )}
                          <span className="live-overview-cluster-time">{formatClock(m.timeMs)}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="live-overview-single-tip">
                    <span className="live-overview-tip-dot" style={{ backgroundColor: primary.color }} />
                    <span className="live-overview-tip-name">{primary.username}</span>
                    {primary.isHost && <span className="live-member-badge is-host">主播</span>}
                    {primary.isSelf && <span className="live-member-badge">你</span>}
                    {primary.otherDifficulty && <span className="live-member-badge">其他难度</span>}
                    <span className="live-overview-tip-time">{formatClock(primary.timeMs)}</span>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              className={`live-overview-pin-btn ${isFollowingPrimary ? 'is-following' : ''}`}
              onClick={() => {
                if (isCluster) {
                  setHoveredId((cur) => (cur === cluster.id ? null : cluster.id));
                } else {
                  handleSelectMember(primary);
                }
              }}
              aria-label={
                isCluster
                  ? `${primary.username} 等 ${members.length} 人`
                  : `${primary.username} (${formatClock(primary.timeMs)})`
              }
              title={
                isCluster
                  ? `${primary.username} 等 ${members.length} 人`
                  : primary.isSelf
                    ? `你 (${formatClock(primary.timeMs)})`
                    : isFollowingPrimary
                      ? `正在跟随 ${primary.username}（点击取消跟随）`
                      : `点击跳转并跟随 ${primary.username}`
              }
            >
              <svg
                className="live-overview-pin-svg"
                viewBox="0 0 32 39"
                width="28"
                height="34"
                aria-hidden="true"
              >
                <path
                  d={ROUNDED_PIN_PATH}
                  fill={primary.color}
                  stroke="rgba(11, 11, 17, 0.85)"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                />
                <circle cx="16" cy="15" r="10.8" fill="#13131d" />
              </svg>
              <span className="live-overview-pin-avatar-slot">
                <PinAvatarContent
                  avatarUrl={primary.avatarUrl}
                  username={primary.username}
                  failed={avatarFailed}
                  onError={() => markAvatarFailed(primary.avatarUrl)}
                  size="pin"
                />
              </span>
              {isCluster && (
                <span
                  className="live-overview-pin-count"
                  style={{ borderColor: primary.color }}
                  data-testid="live-overview-pin-count"
                >
                  +{members.length - 1}
                </span>
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}
