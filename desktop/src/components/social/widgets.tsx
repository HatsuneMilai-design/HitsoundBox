/**
 * Phase H2 shared social widgets: FavoriteButton (optimistic heart),
 * StarRating (hover-preview 5-star), FollowButton. All consume the H1
 * backend; guests get a login toast instead of a dead click.
 */
import { useEffect, useRef, useState } from 'react';
import { Heart, Star } from 'lucide-react';
import { toast } from 'sonner';
import { useStore } from '@/store';
import { apiSessionVersion, favoriteTogglePending, toggleFavoriteApi, rateLibraryApi, toggleFollowApi } from '@/lib/api';
import { usePublicSettings } from '@/lib/usePublicSettings';

// ── FavoriteButton ───────────────────────────────────────────────────────────

export function FavoriteButton({
  targetType,
  targetId,
  initialCount,
  className = '',
  showCount = true,
  initialFavorited = false,
  onToggleConfirmed,
  recommendationId,
  iconSize = 14,
  testId,
}: {
  targetType: 'library' | 'file' | 'beatmap';
  targetId: string;
  initialCount?: number;
  className?: string;
  showCount?: boolean;
  initialFavorited?: boolean;
  /** Only notify after the server accepts the change, so failed removals stay visible. */
  onToggleConfirmed?: (favorited: boolean) => void;
  recommendationId?: number;
  iconSize?: number;
  testId?: string;
}) {
  const user = useStore((s) => s.user);
  const keys = useStore((s) => s.myFavoriteKeys);
  const fetchKeys = useStore((s) => s.fetchMyFavoriteKeys);
  const applyToggle = useStore((s) => s.applyFavoriteToggle);
  const key = `${targetType}:${targetId}`;
  const [count, setCount] = useState(initialCount ?? 0);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [synced, setSynced] = useState({ key, initialCount });
  if (synced.key !== key || synced.initialCount !== initialCount) {
    const targetChanged = synced.key !== key;
    setSynced({ key, initialCount });
    if (targetChanged || !busy) setCount(initialCount ?? 0);
  }

  useEffect(() => {
    if (user && keys === null) void fetchKeys();
  }, [user, keys, fetchKeys]);

  const favorited = keys?.has(key) ?? initialFavorited;

  const onClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (pending.current || favoriteTogglePending(targetType, targetId)) return;
    if (!user) {
      toast.info('登录后即可收藏');
      return;
    }
    const next = !favorited;
    const session = apiSessionVersion();
    const userId = user.id;
    const current = () => session === apiSessionVersion() && useStore.getState().user?.id === userId;
    pending.current = true;
    // optimistic
    applyToggle(targetType, targetId, next);
    setCount((c) => Math.max(0, c + (next ? 1 : -1)));
    setBusy(true);
    try {
      const r = await toggleFavoriteApi(targetType, targetId, recommendationId);
      if (!current()) return;
      applyToggle(targetType, targetId, r.favorited);
      setCount(r.count);
      onToggleConfirmed?.(r.favorited);
    } catch (err) {
      // rollback
      if (!current()) return;
      applyToggle(targetType, targetId, favorited);
      setCount((c) => Math.max(0, c + (next ? -1 : 1)));
      toast.error(err instanceof Error ? err.message : '操作失败');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={(e) => void onClick(e)}
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      draggable={false}
      disabled={busy}
      data-testid={testId}
      data-favorited={favorited ? 'true' : undefined}
      aria-label={favorited ? '取消收藏' : '收藏'}
      title={favorited ? '取消收藏' : '收藏'}
      className={`flex items-center gap-1 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer active:scale-90 disabled:cursor-not-allowed disabled:opacity-60 ${
        favorited ? 'text-[#FF66AB] hover:text-[#ff85bc]' : 'text-zinc-500 hover:text-[#FF66AB]'
      } ${className}`}
    >
      <Heart size={iconSize} className={favorited ? 'fill-[#FF66AB]' : ''} />
      {showCount && <span className="text-[10px] tabular-nums">{count}</span>}
    </button>
  );
}

// ── StarRating ───────────────────────────────────────────────────────────────

export function StarRating({
  libraryId,
  avg,
  count,
  isOwn,
  onRated,
  size = 14,
}: {
  libraryId: number;
  avg: number | null | undefined;
  count: number | undefined;
  /** own library → disabled with tooltip (backend 403s too) */
  isOwn: boolean;
  onRated?: (avg: number | null, count: number) => void;
  size?: number;
}) {
  const user = useStore((s) => s.user);
  const [hover, setHover] = useState(0);
  const [busy, setBusy] = useState(false);
  // Phase I2: ratings kill switch (null = settings not loaded yet = show)
  const settings = usePublicSettings();
  const shown = hover || Math.round(avg ?? 0);

  if (settings && !settings.ratingsEnabled) return null;

  const rate = async (score: number) => {
    if (busy) return;
    if (!user) {
      toast.info('登录后即可评分');
      return;
    }
    if (isOwn) return;
    setBusy(true);
    try {
      const r = await rateLibraryApi(libraryId, score);
      onRated?.(r.avg, r.count);
      toast.success(`已评 ${score} 星`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '评分失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="flex items-center gap-0.5"
      title={
        isOwn
          ? '不能给自己的音效库评分'
          : `平均 ${avg != null ? avg.toFixed(1) : '—'} ★（${count ?? 0} 人）`
      }
      onMouseLeave={() => setHover(0)}
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          disabled={busy || isOwn}
          aria-label={`${n} 星`}
          onClick={(e) => {
            e.stopPropagation();
            void rate(n);
          }}
          onMouseEnter={() => !isOwn && setHover(n)}
          onFocus={() => !isOwn && setHover(n)}
          onBlur={() => setHover(0)}
          className={`transition-[background-color,border-color,color,box-shadow,opacity,transform] ${
            isOwn ? 'cursor-not-allowed opacity-60' : 'cursor-pointer active:scale-90'
          } ${n <= shown ? 'text-amber-300' : 'text-zinc-600 hover:text-amber-200'}`}
        >
          <Star size={size} className={n <= shown ? 'fill-amber-300' : ''} />
        </button>
      ))}
      <span className="ml-1 text-[10px] tabular-nums text-zinc-500">
        {avg != null ? avg.toFixed(1) : '—'}（{count ?? 0}）
      </span>
    </div>
  );
}

// ── FollowButton ─────────────────────────────────────────────────────────────

export function FollowButton({
  osuId,
  initialFollowing,
  onChange,
  className = '',
}: {
  osuId: number;
  initialFollowing: boolean;
  onChange?: (following: boolean, followerCount: number) => void;
  className?: string;
}) {
  const user = useStore((s) => s.user);
  const [following, setFollowing] = useState(initialFollowing);
  const [busy, setBusy] = useState(false);
  const [synced, setSynced] = useState({ osuId, initialFollowing });
  if (synced.osuId !== osuId || synced.initialFollowing !== initialFollowing) {
    const targetChanged = synced.osuId !== osuId;
    setSynced({ osuId, initialFollowing });
    if (targetChanged || !busy) setFollowing(initialFollowing);
  }
  const activeOsuIdRef = useRef(osuId);
  const mountedRef = useRef(true);
  useEffect(() => {
    activeOsuIdRef.current = osuId;
  }, [osuId]);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // hide on self / guests get a toast
  if (user && user.osu_id === osuId) return null;

  const onClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    if (!user) {
      toast.info('登录后即可关注');
      return;
    }
    const targetOsuId = osuId;
    const session = apiSessionVersion();
    const userId = user.id;
    const current = () =>
      mountedRef.current &&
      activeOsuIdRef.current === targetOsuId &&
      session === apiSessionVersion() &&
      useStore.getState().user?.id === userId;
    const next = !following;
    setFollowing(next); // optimistic
    setBusy(true);
    try {
      const r = await toggleFollowApi(targetOsuId);
      if (!current()) return;
      setFollowing(r.following);
      onChange?.(r.following, r.followerCount);
    } catch (err) {
      if (!current()) return;
      setFollowing(!next);
      toast.error(err instanceof Error ? err.message : '操作失败');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <button
      type="button"
      disabled={busy}
      onClick={(e) => void onClick(e)}
      className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer active:scale-95 disabled:opacity-50 ${
        following
          ? 'border border-[#FF66AB]/50 text-[#FF66AB] hover:bg-[#FF66AB]/10'
          : 'bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] hover:bg-[#ff7fb6]'
      } ${className}`}
    >
      {following ? '已关注' : '关注'}
    </button>
  );
}
