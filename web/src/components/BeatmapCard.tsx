import { PlayPauseMorphIcon, StatusBadge } from '@/components/ui';
import { useDeviceAdaptation } from '@/lib/useDeviceAdaptation';
import { useEffect, useRef, useState } from 'react';
import { Play, Pause, ExternalLink, Trash2, Loader2, Download, FilePenLine, Pencil, ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import { useStore } from '@/store';
import { downloadBeatmapArchive, parseBeatmapDownloadLink } from '@/lib/beatmapDownload';
import { recordBeatmapDownloadHistory } from '@/lib/beatmapDownloadHistory';
import { queueBeatmapEditorIntent } from '@/lib/beatmapLinkIntent';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { FavoriteButton } from '@/components/social/widgets';
import {
  beatmapPreviewId,
  subscribeBeatmapPreview,
  toggleBeatmapPreview,
  stopBeatmapPreview,
  type BeatmapPreviewKey,
} from '@/lib/beatmapPreview';
import type { BeatmapDifficultyOption, BeatmapRecommendation } from '@/types';
import { lookupBeatmapsetApi, type AddRecommendationInput } from '@/lib/api';
import { REC_COMMENT_MAX, commentLength, difficultyOptionLabel } from '@/lib/recommendationComment';
import './BeatmapCard.css';
import { AppSelect } from '@/components/ui/app-select';
import { safeHttpUrl } from '@/lib/safeUrl';
import {
  difficultyBorder,
  difficultyColor,
  difficultyTextColor,
  formatBeatmapStatusBadge,
  formatDifficultyDuration,
  formatDifficultyMode,
  formatDifficultyStars,
} from '@/lib/beatmapColors';

export function BeatmapCard({
  rec,
  canDelete,
  onDelete,
  onEditComment,
  initialFavorited,
  onFavoriteChange,
  variant = 'legacy',
  previewKey = rec.id,
}: {
  rec: BeatmapRecommendation;
  canDelete?: boolean;
  onDelete?: (id: number) => void;
  /** 推荐人本人：改推荐语（null = 删掉推荐语）。不给 = 只读。 */
  onEditComment?: (id: number, comment: string | null) => Promise<void>;
  initialFavorited?: boolean;
  onFavoriteChange?: (favorited: boolean) => void;
  /** 首页常显操作；个人页保留原有右侧抽屉。仅控制呈现。 */
  variant?: 'legacy' | 'home' | 'profile';
  /** 官网作品没有推荐 id，使用独立播放标识以免与推荐/收藏卡碰撞。 */
  previewKey?: BeatmapPreviewKey;
}) {
  const [, force] = useState(0);
  const [editing, setEditing] = useState(false);
  const [imgOk, setImgOk] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [floatingHeight, setFloatingHeight] = useState<number | null>(null);
  const [selectedDiffId, setSelectedDiffId] = useState<number | null>(null);
  const downloadController = useRef<AbortController | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const f = () => mounted.current && force((n) => n + 1);
    const unsub = subscribeBeatmapPreview(f);
    return () => {
      unsub();
      mounted.current = false;
      downloadController.current?.abort();
      // 预览是模块级单例，卡片卸载（离开首页 / 个人页）不会自动停——正在播自己就停掉（2026-10-11 交互审查）。
      if (beatmapPreviewId() === previewKey) stopBeatmapPreview();
    };
  }, [previewKey]);

  const measureCollapsedHeight = (): number | null => {
    if (mainRef.current) {
      const h = mainRef.current.getBoundingClientRect().height;
      if (h > 0) return h + 2;
    }
    const cardH = cardRef.current?.getBoundingClientRect().height ?? 0;
    return cardH > 0 ? cardH : null;
  };

  const toggleExpanded = () => {
    if (!expanded) {
      if (floatingHeight === null) {
        const cardH = cardRef.current?.getBoundingClientRect().height ?? 0;
        const measured = cardH > 0 ? cardH : measureCollapsedHeight();
        if (measured !== null) setFloatingHeight(measured);
      }
      setExpanded(true);
    } else {
      setExpanded(false);
    }
  };

  const isFloating = variant === 'profile' && floatingHeight !== null;

  useEffect(() => {
    if (variant !== 'profile' || expanded || !isFloating) return;
    const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const perfMode = typeof document !== 'undefined' && document.documentElement.dataset.performanceMode === 'true';
    const timer = window.setTimeout(() => {
      if (mounted.current) setFloatingHeight(null);
    }, reducedMotion || perfMode ? 0 : 320);
    return () => window.clearTimeout(timer);
  }, [variant, expanded, isFloating]);

  useEffect(() => {
    if (!isFloating) return;
    const mainEl = mainRef.current;
    if (!mainEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!mounted.current) return;
      const bodyEl = mainEl.parentElement;
      const borderExtra = bodyEl
        ? (parseFloat(getComputedStyle(bodyEl).borderTopWidth) || 0) + (parseFloat(getComputedStyle(bodyEl).borderBottomWidth) || 0)
        : 2;
      const nextHeight = mainEl.getBoundingClientRect().height + borderExtra;
      if (nextHeight > 0) {
        setFloatingHeight((prev) => (prev === null || Math.abs(prev - nextHeight) < 0.5 ? prev : nextHeight));
      }
    });
    observer.observe(mainEl);
    return () => observer.disconnect();
  }, [isFloating]);

  useEffect(() => {
    if (variant !== 'profile' || !expanded) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && cardRef.current?.contains(target)) return;
      setExpanded(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [variant, expanded]);

  const difficulties = rec.difficulties ?? [];
  const activeDiff = variant === 'profile' ? (difficulties.find((d) => d.id === selectedDiffId) ?? null) : null;
  const activeBeatmapId = activeDiff?.id ?? rec.beatmap_id;
  const activeDifficultyName = activeDiff ? (activeDiff.version || null) : rec.difficulty;
  const activeStars = activeDiff ? activeDiff.stars : rec.stars;
  const activeBpm = activeDiff ? activeDiff.bpm : rec.bpm;

  const baseOsuUrl = rec.osu_url.split('#')[0];
  const resolvedOsuUrl = activeDiff ? `${baseOsuUrl}#${activeDiff.mode}/${activeDiff.id}` : rec.osu_url;
  const safeOsuUrl = safeHttpUrl(resolvedOsuUrl);
  const safeBackgroundUrl = safeHttpUrl(rec.background);
  const safeOwnerAvatarUrl = safeHttpUrl(rec.owner_avatar);
  const playing = beatmapPreviewId() === previewKey;
  const title = rec.title ?? `Beatmapset #${rec.beatmapset_id}`;
  const ownerName = rec.owner_username ?? '未知用户';
  const ownerOsuId = typeof rec.owner_osu_id === 'number' && Number.isSafeInteger(rec.owner_osu_id) && rec.owner_osu_id > 0
    ? rec.owner_osu_id : null;
  const ownerContent = <>
    <Avatar className={variant === 'home' ? 'h-[22px] w-[22px]' : 'h-[18px] w-[18px]'}>
      <AvatarImage src={safeOwnerAvatarUrl} alt="" />
      <AvatarFallback className={`bg-[#28243c] text-white ${variant === 'home' ? 'text-[9px]' : 'text-[8px]'}`}>
        {(rec.owner_username ?? '?').slice(0, 1).toUpperCase()}
      </AvatarFallback>
    </Avatar>
    <span className="beatmap-owner-name">{ownerName}</span>
  </>;
  const owner = ownerOsuId !== null ? (
    <a href={`/user/${ownerOsuId}`} className="beatmap-owner" title={`查看 ${ownerName} 的主页`}
      aria-label={`查看 ${ownerName} 的主页`}
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        useStore.getState().setRoute({ view: 'user', viewUserId: ownerOsuId });
      }}>
      {ownerContent}
    </a>
  ) : <span className="beatmap-owner" title={ownerName}>{ownerContent}</span>;

  const directDownload = async () => {
    if (downloadController.current) return;
    const controller = new AbortController();
    downloadController.current = controller;
    setDownloading(true);
    try {
      const archive = await downloadBeatmapArchive(parseBeatmapDownloadLink(rec.osu_url), { signal: controller.signal });
      if (!mounted.current || controller.signal.aborted) return;
      if (archive.fallbackNotice) toast.info(archive.fallbackNotice);
      const url = URL.createObjectURL(archive.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = archive.filename;
      link.rel = 'noopener';
      link.click();
      // 下载链接交给浏览器后延迟释放临时包（大包或询问保存路径时 1 秒易过早撤销）。
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      recordBeatmapDownloadHistory(archive.url);
    } catch (err) {
      if (mounted.current && !controller.signal.aborted) toast.error(err instanceof Error ? err.message : '谱面下载失败');
    } finally {
      if (downloadController.current === controller) downloadController.current = null;
      if (mounted.current) setDownloading(false);
    }
  };

  const navigateToEditor = (targetUrl: string) => {
    if (!useStore.getState().setRoute({ view: 'editor', viewUserId: null })) return;
    stopBeatmapPreview();
    queueBeatmapEditorIntent(targetUrl);
  };

  const openInEditor = () => {
    const isStandard = !activeDiff?.mode || activeDiff.mode === 'osu';
    navigateToEditor(isStandard && activeBeatmapId ? `${baseOsuUrl}#osu/${activeBeatmapId}` : rec.osu_url);
  };

  const openDifficultyInEditor = (diff: BeatmapDifficultyOption) => {
    if (diff.mode && diff.mode !== 'osu') {
      toast.info('当前编辑器仅支持 osu!standard 难度');
      return;
    }
    navigateToEditor(`${baseOsuUrl}#osu/${diff.id}`);
  };

  if (variant !== 'legacy') {
    const playButton = (
      <button
        type="button"
        onClick={() => toggleBeatmapPreview(rec, previewKey)}
        disabled={!rec.preview_url}
        title={playing ? '暂停试听' : '试听预览'}
        aria-label={playing ? '暂停试听' : '试听预览'}
        className={`redesigned-beatmap-play${playing ? ' is-playing' : ''}`}
        aria-pressed={playing}
      >
        <PlayPauseMorphIcon
          playing={playing}
          className={variant === 'home' ? 'redesigned-beatmap-play-icon h-6 w-6' : 'redesigned-beatmap-play-icon h-5 w-5'}
        />
      </button>
    );
    const website = safeOsuUrl ? (
      <a href={safeOsuUrl} target="_blank" rel="noreferrer" title="在 osu! 官网打开"
        aria-label="在 osu! 官网打开" className="redesigned-beatmap-action"><ExternalLink size={17} /></a>
    ) : null;
    const downloadActions = <>
      <button type="button" onClick={directDownload} disabled={downloading} aria-label="下载无视频谱面" title="下载无视频谱面" className="beatmap-action-icon redesigned-beatmap-action">
        {downloading ? <Loader2 size={17} className="animate-spin" /> : <Download size={17} />}
      </button>
      <button type="button" onClick={openInEditor} aria-label="在编辑器里打开" title="在编辑器里打开" className="beatmap-action-icon redesigned-beatmap-action"><FilePenLine size={17} /></button>
    </>;
    const favorite = <FavoriteButton targetType="beatmap" targetId={String(rec.beatmapset_id)} recommendationId={rec.id > 0 ? rec.id : undefined} showCount={false} initialFavorited={initialFavorited} onToggleConfirmed={onFavoriteChange} />;
    const statusBadge = variant === 'profile' && rec.is_guest_map ? formatBeatmapStatusBadge(rec.map_status) : null;
    const coverNode = (
      <div className="redesigned-beatmap-cover">
        {safeBackgroundUrl && imgOk ? <img src={safeBackgroundUrl} alt="" loading="lazy" onError={() => setImgOk(false)} /> : <div className="redesigned-beatmap-placeholder" />}
        {playButton}
      </div>
    );
    const contentNode = (
      <div className="redesigned-beatmap-content">
        <div className="redesigned-beatmap-heading">
          <div className="redesigned-beatmap-heading-text">
            <h3 title={title}>{title}</h3>
            {rec.artist && <p title={rec.artist}>{rec.artist}</p>}
          </div>
          {variant === 'profile' && statusBadge && <div className="redesigned-beatmap-management">
            <StatusBadge tone={statusBadge.tone} size="sm">{statusBadge.label}</StatusBadge>
          </div>}
        </div>
        {variant === 'home' && (activeDifficultyName || activeStars != null || activeBpm != null) && <div className="redesigned-beatmap-metrics">
          {activeDifficultyName && <span className="redesigned-beatmap-difficulty" title={activeDifficultyName}>{activeDifficultyName}</span>}
          {activeStars != null && (
            <span className="redesigned-beatmap-stars">
              {`★ ${activeStars.toFixed(2)}`}
            </span>
          )}
          {activeBpm != null && <span>{Math.round(activeBpm)} BPM</span>}
        </div>}
        {variant === 'home' && rec.mapper && <p className="redesigned-beatmap-mapper" title={rec.mapper}>mapped by {rec.mapper}</p>}
        {editing && onEditComment ? <CommentEditor initial={rec.comment ?? ''} onCancel={() => setEditing(false)} onSave={async (v) => { await onEditComment(rec.id, v); if (mounted.current) setEditing(false); }} /> : (variant === 'home' || rec.comment) ? <div className="redesigned-beatmap-comment-space">
          {rec.comment && <p className="redesigned-beatmap-comment" title={rec.comment} data-testid="beatmap-rec-comment">{rec.comment}</p>}
        </div> : null}
        {variant === 'home' ? <>
          <div className="redesigned-beatmap-owner">
            {owner}
            <div className="redesigned-beatmap-favorite">{favorite}</div>
          </div>
          <div className="redesigned-beatmap-toolbar" aria-label="谱面操作" data-testid="beatmap-card-actions">
            <div className="redesigned-beatmap-tools">{website}{downloadActions}</div>
          </div>
        </> : <div className="redesigned-beatmap-profile-footer">
          {(difficulties.length > 0 || Boolean(rec.mapper)) && (
            <div className="profile-diff-bar">
              {difficulties.length > 0 && (
                <button
                  type="button"
                  className="profile-diff-toggle"
                  aria-expanded={expanded}
                  data-testid="beatmap-difficulties-toggle"
                  onClick={toggleExpanded}
                  title={expanded ? '收起难度列表' : `展开全部 ${difficulties.length} 个难度`}
                >
                  <span className="profile-diff-dots" aria-hidden="true">
                    {difficulties.slice(0, 16).map((d) => (
                      <span
                        key={d.id}
                        className={`profile-diff-dot${d.is_guest ? ' is-guest' : ''}`}
                        style={{ background: difficultyColor(d.stars) }}
                        title={`${d.version || '未命名难度'} (${formatDifficultyStars(d.stars)})`}
                      />
                    ))}
                    {difficulties.length > 16 && (
                      <span className="profile-diff-more">+{difficulties.length - 16}</span>
                    )}
                  </span>
                  <span className="profile-diff-count">{difficulties.length} 难度</span>
                  <ChevronDown size={13} className={`profile-diff-chevron${expanded ? ' is-open' : ''}`} />
                </button>
              )}
              {rec.mapper && <p className="redesigned-beatmap-mapper" title={rec.mapper}>mapped by {rec.mapper}</p>}
            </div>
          )}
          <div className="redesigned-beatmap-profile-actions" data-testid="beatmap-card-actions" aria-label="谱面操作">
            {website}
            {downloadActions}
            {onEditComment && !editing && <button type="button" title={rec.comment ? '修改推荐语' : '写推荐语'} aria-label={rec.comment ? '修改推荐语' : '写推荐语'} className="redesigned-beatmap-action" onClick={() => setEditing(true)}><Pencil size={15} /></button>}
            {canDelete && onDelete && <button type="button" title="删除推荐" aria-label="删除推荐" className="redesigned-beatmap-action redesigned-beatmap-delete" onClick={() => onDelete(rec.id)}><Trash2 size={15} /></button>}
            <div className="redesigned-beatmap-favorite">{favorite}</div>
          </div>
        </div>}
      </div>
    );
    return (
      <article
        ref={cardRef}
        className={`beatmap-card redesigned-beatmap redesigned-beatmap--${variant}${editing ? ' is-editing' : ''}${variant === 'profile' && expanded ? ' is-expanded' : ''}${variant === 'profile' && floatingHeight !== null ? ' is-floating' : ''}`}
        style={variant === 'profile' && floatingHeight !== null ? { height: `${floatingHeight}px` } : undefined}
      >
        <div className="beatmap-card-body redesigned-beatmap-body">
          {variant === 'profile' ? (
            <>
              <div ref={mainRef} className="redesigned-beatmap-main">
                {coverNode}
                {contentNode}
              </div>
              {difficulties.length > 0 && (
                <div
                  className={`profile-diff-drawer-wrap${expanded ? ' is-open' : ''}`}
                  aria-hidden={!expanded}
                  onTransitionEnd={(e) => {
                    if (!expanded && e.target === e.currentTarget && e.propertyName === 'grid-template-rows') {
                      setFloatingHeight(null);
                    }
                  }}
                >
                  <div className="profile-diff-drawer-inner">
                    <div className="profile-diff-panel osu-scroll" data-testid="beatmap-difficulties-list">
                      {difficulties.map((d) => {
                        const isSelected = activeBeatmapId === d.id;
                        const isStandard = !d.mode || d.mode === 'osu';
                        return (
                          <button
                            key={d.id}
                            type="button"
                            tabIndex={expanded ? 0 : -1}
                            title={isStandard ? '双击在编辑器里打开此难度' : '编辑器暂仅支持 osu!standard 模式'}
                            className={`profile-diff-row${isSelected ? ' is-selected' : ''}${d.is_guest ? ' is-guest' : ''}`}
                            onClick={() => setSelectedDiffId((prev) => (prev === d.id ? null : d.id))}
                            onDoubleClick={() => openDifficultyInEditor(d)}
                          >
                            <span
                              className="profile-diff-star-pill"
                              style={{
                                background: difficultyColor(d.stars),
                                color: difficultyTextColor(d.stars),
                                border: difficultyBorder(d.stars),
                              }}
                            >
                              {formatDifficultyStars(d.stars)}
                            </span>
                            <span className="profile-diff-name" title={d.version || '未命名难度'}>
                              {d.version || '未命名难度'}
                            </span>
                            {d.is_guest && <span className="profile-diff-guest-tag">客串</span>}
                            <span className="profile-diff-stats">
                              {formatDifficultyMode(d.mode)} · {d.bpm != null ? `${Math.round(d.bpm)} BPM` : '— BPM'} · {formatDifficultyDuration(d.length_seconds)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : <>
            {coverNode}
            {contentNode}
          </>}
        </div>
      </article>
    );
  }

  return (
    <div className="beatmap-card group">
      <div className="beatmap-card-body">
      {/* blurred cover + dark overlay (lighter than playfield; text readable) */}
      {safeBackgroundUrl && imgOk ? (
        <img
          src={safeBackgroundUrl}
          alt=""
          className="absolute inset-0 h-full w-full scale-110 object-cover"
          style={{ filter: 'blur(4px) brightness(0.75)' }}
          onError={() => setImgOk(false)}
        />
      ) : (
        <div className="absolute inset-0 bg-linear-to-br/srgb from-[#FF66AB]/25 via-[#181628] to-[#0e0d18]" />
      )}
      <div className="absolute inset-0 bg-black/40" />
      <div className="beatmap-cover-blend" aria-hidden="true" />

      <div className="relative flex h-full flex-col px-4 pb-3.5 pt-4">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-bold leading-5 text-white" title={title}>
              {title}
            </div>
            {rec.artist && <div className="mt-0.5 truncate text-xs text-zinc-300">{rec.artist}</div>}
          </div>
          {safeOsuUrl && (
            <a
              href={safeOsuUrl}
              target="_blank"
              rel="noreferrer"
              title="在 osu! 官网打开"
              className="shrink-0 rounded-md bg-black/40 p-1.5 text-zinc-300 hover:text-[#FF66AB]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
          {onEditComment && !editing && (
            <button
              title={rec.comment ? '修改推荐语' : '写推荐语'}
              aria-label={rec.comment ? '修改推荐语' : '写推荐语'}
              className="shrink-0 rounded-md bg-black/40 p-1.5 text-zinc-300 hover:text-[#FF66AB]"
              onClick={() => setEditing(true)}
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
          {canDelete && onDelete && (
            <button
              title="删除推荐"
              className="shrink-0 rounded-md bg-black/40 p-1.5 text-red-400 hover:text-red-300"
              onClick={() => onDelete(rec.id)}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {(rec.difficulty || rec.stars != null || rec.bpm != null) && (
          <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px] leading-4">
            {rec.difficulty && (
              <span className="rounded-full bg-black/45 px-2 py-0.5 font-medium text-zinc-200">
                {rec.difficulty}
              </span>
            )}
            {rec.stars != null && (
              <span className="rounded-full bg-[#FF66AB]/25 px-2 py-0.5 font-medium text-[#FF9CC7]">
                ★{rec.stars.toFixed(2)}
              </span>
            )}
            {rec.bpm != null && (
              <span className="rounded-full bg-black/45 px-2 py-0.5 font-medium text-zinc-200">
                {Math.round(rec.bpm)} BPM
              </span>
            )}
          </div>
        )}

        {rec.mapper && <div className="mt-2 truncate text-[11px] text-zinc-400">mapped by <span className="text-zinc-300">{rec.mapper}</span></div>}

        {editing && onEditComment ? (
          <CommentEditor
            initial={rec.comment ?? ''}
            onCancel={() => setEditing(false)}
            onSave={async (v) => {
              await onEditComment(rec.id, v);
              if (mounted.current) setEditing(false);
            }}
          />
        ) : rec.comment ? (
          <p
            className="mt-2 line-clamp-2 border-l-2 border-[#FF66AB]/60 pl-2 text-xs leading-[18px] whitespace-pre-line wrap-break-word text-zinc-200"
            title={rec.comment}
            data-testid="beatmap-rec-comment"
          >
            {rec.comment}
          </p>
        ) : null}

        <div className="mt-auto flex items-center gap-2.5 pt-3">
          <button
            onClick={() => toggleBeatmapPreview(rec, previewKey)}
            disabled={!rec.preview_url}
            title={playing ? '暂停试听' : '试听预览'}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] shadow-[0_0_12px_#FF66AB55] transition-colors hover:bg-[#ff7fb6] disabled:opacity-40"
          >
            {playing ? (
              <Pause className="h-4 w-4" />
            ) : (
              <Play className="ml-0.5 h-4 w-4" />
            )}
          </button>
          <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-zinc-300">
            {owner}
          </div>
          {/* H2-2: beatmap favorite (id = beatmapset) */}
          <span className="ml-auto shrink-0 rounded-md bg-black/40 px-1.5 py-1">
            <FavoriteButton
              targetType="beatmap"
              targetId={String(rec.beatmapset_id)}
              recommendationId={rec.id > 0 ? rec.id : undefined}
              initialFavorited={initialFavorited}
              onToggleConfirmed={onFavoriteChange}
              showCount={false}
            />
          </span>
        </div>
      </div>
      </div>
      <div className="beatmap-action-tray" data-testid="beatmap-action-drawer" aria-label="谱面操作">
        <button type="button" onClick={directDownload} disabled={downloading} aria-label="下载无视频谱面" title="下载无视频谱面" className="beatmap-action-icon">
          {downloading ? <Loader2 size={17} className="animate-spin" /> : <Download size={17} />}
        </button>
        <button type="button" onClick={openInEditor} aria-label="在编辑器里打开" title="在编辑器里打开" className="beatmap-action-icon">
          <FilePenLine size={17} />
        </button>
      </div>
    </div>
  );
}

/** 推荐语输入框（卡片内编辑 / 添加推荐时共用，2026-10-12）。 */
function CommentEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (comment: string | null) => Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const length = commentLength(value);
  const tooLong = length > REC_COMMENT_MAX;
  const save = async () => {
    if (busy || tooLong) return;
    setBusy(true);
    try {
      await onSave(value.trim() || null);
    } catch {
      // 调用方已提示原因；保留输入。
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-2 space-y-1.5" data-testid="beatmap-rec-comment-editor">
      <textarea
        value={value}
        autoFocus
        rows={2}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); }
        }}
        placeholder="写点推荐理由（可留空）"
        aria-label="推荐语"
        className="block w-full resize-none rounded-md border border-[#3c375b] bg-black/55 px-2 py-1.5 text-xs leading-[18px] text-zinc-100 placeholder:text-zinc-500 focus:outline-hidden focus:ring-1 focus:ring-[#FF66AB]/60"
      />
      <div className="flex items-center gap-2">
        <span className={`text-[10px] ${tooLong ? 'text-red-400' : 'text-zinc-500'}`}>{length} / {REC_COMMENT_MAX}</span>
        <span className="flex-1" />
        <button type="button" onClick={onCancel} disabled={busy}
          className="h-6 shrink-0 whitespace-nowrap rounded px-2 text-[11px] text-zinc-300 hover:bg-white/10 disabled:opacity-50">
          取消
        </button>
        <button type="button" onClick={() => void save()} disabled={busy || tooLong}
          className="flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded bg-[#FF66AB] px-2.5 text-[11px] font-semibold text-[var(--hsb-on-accent,#2a0f1f)] hover:bg-[#ff7fb6] disabled:opacity-50">
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
          保存
        </button>
      </div>
    </div>
  );
}

type PendingRec = {
  url: string;
  setId: number | null;
  title: string | null;
  artist: string | null;
  difficulties: BeatmapDifficultyOption[] | null;
  /** 选中的难度 ID（字符串以便直接绑定 select value）；'' = 不指定 */
  beatmapId: string;
};

/**
 * 仅在自己的个人主页提供谱面推荐输入（2026-10-12 改为两步流程）：
 * 粘贴链接 → 「下一步」查谱面集难度 → 可选难度 + 可写推荐语 → 「推荐」。
 * 查不到难度列表时（无 osu! API 凭据 / 只给了难度链接 / 暂时不可用）不显示难度选择，按原样式推荐。
 */
export function AddRecommendationRow({
  disabled,
  onAdd,
}: {
  disabled: boolean;
  onAdd: (input: AddRecommendationInput) => Promise<void>;
}) {
  const adaptDevice = useDeviceAdaptation();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingRec | null>(null);
  const [comment, setComment] = useState('');
  const lookupController = useRef<AbortController | null>(null);
  useEffect(() => () => lookupController.current?.abort(), []);

  const reset = () => {
    lookupController.current?.abort();
    setPending(null);
    setComment('');
  };

  const next = async () => {
    const v = url.trim();
    if (!v || busy) return;
    let target: { setId: number | null; beatmapId: number | null };
    try {
      target = parseBeatmapDownloadLink(v);
    } catch {
      target = { setId: null, beatmapId: null };
    }
    const base: PendingRec = {
      url: v,
      setId: target.setId,
      title: null,
      artist: null,
      difficulties: null,
      beatmapId: target.beatmapId != null ? String(target.beatmapId) : '',
    };
    if (target.setId == null) { setPending(base); return; }
    lookupController.current?.abort();
    const controller = new AbortController();
    lookupController.current = controller;
    setBusy(true);
    try {
      const info = await lookupBeatmapsetApi(target.setId, controller.signal);
      if (controller.signal.aborted) return;
      const listed = base.beatmapId && info.difficulties?.some((d) => String(d.id) === base.beatmapId);
      setPending({
        ...base,
        title: info.title,
        artist: info.artist,
        difficulties: info.difficulties?.length ? info.difficulties : null,
        beatmapId: base.beatmapId && info.difficulties && !listed ? '' : base.beatmapId,
      });
    } catch {
      if (controller.signal.aborted) return;
      setPending(base);
    } finally {
      if (lookupController.current === controller) lookupController.current = null;
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!pending || busy || commentLength(comment) > REC_COMMENT_MAX) return;
    setBusy(true);
    try {
      await onAdd({
        url: pending.url,
        beatmapId: pending.beatmapId ? Number(pending.beatmapId) : null,
        comment: comment.trim() || null,
      });
      setUrl('');
      reset();
    } catch {
      // 调用方已经反馈原因；保留链接与选择。
    } finally {
      setBusy(false);
    }
  };

  const inputCls = adaptDevice
    ? 'h-11 min-w-0 rounded-md border border-[#28243c] bg-[#0e0d18] px-3 text-base text-zinc-200 placeholder:text-zinc-600 focus:outline-hidden focus:ring-1 focus:ring-[#FF66AB]/50 disabled:opacity-50 sm:h-9 sm:flex-1 sm:text-xs'
    : 'h-9 flex-1 rounded-md border border-[#28243c] bg-[#0e0d18] px-3 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-hidden focus:ring-1 focus:ring-[#FF66AB]/50 disabled:opacity-50';
  const primaryCls = adaptDevice
    ? 'flex h-11 shrink-0 self-start items-center gap-1.5 whitespace-nowrap rounded-md bg-[#FF66AB] px-4 text-xs font-semibold text-[var(--hsb-on-accent,#2a0f1f)] transition-colors hover:bg-[#ff7fb6] disabled:opacity-50 sm:h-9 sm:self-auto'
    : 'flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-[#FF66AB] px-4 text-xs font-semibold text-[var(--hsb-on-accent,#2a0f1f)] transition-colors hover:bg-[#ff7fb6] disabled:opacity-50';
  const ghostCls = 'flex h-9 shrink-0 items-center whitespace-nowrap rounded-md px-3 text-xs text-zinc-300 transition-colors hover:bg-[#28243c] disabled:opacity-50';
  const tooLong = commentLength(comment) > REC_COMMENT_MAX;

  return (
    <div className="space-y-2" data-testid="recommendation-form">
      <div className={adaptDevice ? 'flex flex-col gap-2 sm:flex-row' : 'flex gap-2'}>
        <input
          value={url}
          onChange={(e) => { setUrl(e.target.value); if (pending) reset(); }}
          onKeyDown={(e) => e.key === 'Enter' && void (pending ? submit() : next())}
          placeholder="粘贴 osu! 谱面链接，如 https://osu.ppy.sh/beatmapsets/39804"
          aria-label="osu! 谱面链接"
          disabled={disabled || (busy && !pending)}
          className={inputCls}
        />
        {!pending && (
          <button onClick={() => void next()} disabled={disabled || busy || !url.trim()} className={primaryCls}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            下一步
          </button>
        )}
      </div>

      {pending && (
        <div className="anim-menu space-y-2.5 rounded-lg border border-[#2e2b47] bg-[#151322] p-3"
          data-testid="recommendation-confirm">
          {(pending.title || pending.artist) && (
            <div className="truncate text-xs text-zinc-300">
              <span className="font-semibold text-white">{pending.title ?? `Beatmapset #${pending.setId}`}</span>
              {pending.artist && <span className="text-zinc-400"> · {pending.artist}</span>}
            </div>
          )}
          {pending.difficulties && (
            <label className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
              <span className="shrink-0">难度</span>
              <AppSelect
                value={pending.beatmapId}
                onChange={(e) => setPending({ ...pending, beatmapId: e.target.value })}
                disabled={busy}
                aria-label="推荐的难度"
                data-testid="recommendation-difficulty"
                className="h-8 min-w-0 flex-1 rounded-md border border-[#28243c] bg-[#0e0d18] px-2 text-xs text-zinc-200 focus:outline-hidden focus:ring-1 focus:ring-[#FF66AB]/50"
              >
                <option value="">不指定（自动选最高星 osu! 难度）</option>
                {pending.difficulties.map((d) => (
                  <option key={d.id} value={String(d.id)}>{difficultyOptionLabel(d)}</option>
                ))}
              </AppSelect>
            </label>
          )}
          <div className="space-y-1">
            <textarea
              value={comment}
              rows={2}
              onChange={(e) => setComment(e.target.value)}
              placeholder="推荐语（可选），如：滑条身子音效很有特色"
              aria-label="推荐语"
              disabled={busy}
              className="block w-full resize-none rounded-md border border-[#28243c] bg-[#0e0d18] px-3 py-2 text-xs leading-[18px] text-zinc-200 placeholder:text-zinc-600 focus:outline-hidden focus:ring-1 focus:ring-[#FF66AB]/50"
            />
            <div className={`text-right text-[10px] ${tooLong ? 'text-red-400' : 'text-zinc-600'}`}>
              {commentLength(comment)} / {REC_COMMENT_MAX}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button onClick={reset} disabled={busy} className={ghostCls}>取消</button>
            <button onClick={() => void submit()} disabled={disabled || busy || tooLong}
              className={primaryCls} data-testid="recommendation-submit">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              推荐
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
