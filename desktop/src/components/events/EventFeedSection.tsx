import { Pagination } from '@/components/ui';
import { appendUniqueItems } from '@/lib/modQueueApi';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Copy,
  ListMusic,
  Loader2,
  MessageSquare,
  Music2,
  Newspaper,
  PenLine,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useStore } from '@/store';
import { fetchJson } from '@/lib/api';
import { createLatestRequest } from '@/lib/latestRequest';
import { safeHttpUrl } from '@/lib/safeUrl';
import { useActivePageRefresh } from '@/lib/siteEvents';
import {
  EVENT_POST_CATEGORIES,
  EVENT_POST_CATEGORY_LABELS,
  deleteEventPostApi,
  fetchEventCommentsPage, fetchEventReviewsPage,
  fetchEventPostsApi,
  fetchEventTimeline,
  safeIsoDate,
  updateEventPostApi,
  type EventPostCategory,
  type EventPostDetailResponse,
  type EventPostSummary,
} from '@/lib/eventPostsApi';
import EventMarkdownBody from './EventMarkdownBody';
import EventBeatmapReviewModule from './EventBeatmapReviewModule';
import EventCommentsSection from './EventCommentsSection';
import EventPostEditorModal from './EventPostEditorModal';
import './EventFeedSection.css';

interface EventFeedSectionProps {
  postId: string | null;
  onSelectPost: (postId: string | null) => void;
  onReadyChange?: (ready: boolean) => void;
  onBrowseQueues?: () => void;
  shareOrigin?: string;
}

type Review = NonNullable<EventPostDetailResponse['review']>;
function sameReviewAccess(a: Review['viewer'], b: Review['viewer']) {
  return (['isAdmin', 'isLead', 'isReviewer', 'canReview', 'canFinalize', 'canManageReviewers'] as const)
    .every(key => a[key] === b[key]);
}

interface LoadedPages {
  postId: string;
  viewerId?: number;
  comments: number;
  reviews: number;
  access?: Review['viewer'];
}

// Replay only the loaded cursor range. An unchanged first page says nothing about later deletions.
async function reloadPages(first: EventPostDetailResponse, loaded: LoadedPages, signal: AbortSignal) {
  let { comments, commentsNextCursor, review } = first;
  let commentPages = 0, reviewPages = 0;
  // A transient failure leaves the last verified cursor available for a manual retry.
  const pageFailed = (error: unknown) => {
    const status = (error as { status?: number })?.status;
    if (signal.aborted || status === 401 || status === 403 || status === 404) throw error;
    return null;
  };
  while (commentsNextCursor && commentPages < loaded.comments) {
    const page = await fetchEventCommentsPage(first.post.id, commentsNextCursor, signal).catch(pageFailed);
    if (!page) break;
    comments = appendUniqueItems(comments, page.comments);
    commentsNextCursor = page.commentsNextCursor;
    commentPages++;
  }
  while (review?.nextCursor && reviewPages < loaded.reviews && loaded.access && sameReviewAccess(loaded.access, review.viewer)) {
    const page = await fetchEventReviewsPage(first.post.id, review.nextCursor, signal).catch(pageFailed);
    if (!page) break;
    if (!sameReviewAccess(review.viewer, page.viewer)) {
      review = page;
      reviewPages = 0;
      break;
    }
    review = { ...page, submissions: appendUniqueItems(review.submissions, page.submissions) };
    reviewPages++;
  }
  return { data: { ...first, comments, commentsNextCursor, review }, commentPages, reviewPages };
}

function formatDateYmd(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function EventFeedSection({
  postId,
  onSelectPost,
  onReadyChange,
  onBrowseQueues,
  shareOrigin,
}: EventFeedSectionProps) {
  const user = useStore((s) => s.user);
  const setViewUser = useStore((s) => s.setViewUser);

  const userId = user?.id;
  const [adminViewer, setAdminViewer] = useState<{ id?: number; allowed: boolean } | null>(null);
  if (adminViewer && adminViewer.id !== userId) setAdminViewer(null);
  const viewerIsAdmin = adminViewer?.id === userId && adminViewer?.allowed;
  const isAdmin = Boolean(user && (user.role === 'admin' || user.role === 'superadmin' || viewerIsAdmin));

  // Feed state
  const [category, setCategory] = useState<EventPostCategory | 'all'>('all');
  const [query, setQuery] = useState('');
  const [feedTotal, setFeedTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState(0);
  const [posts, setPosts] = useState<EventPostSummary[]>([]);
  const [timelinePosts, setTimelinePosts] = useState<EventPostSummary[]>([]);
  const [timelineLoaded, setTimelineLoaded] = useState(false);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [expandedMonths, setExpandedMonths] = useState<Record<string, boolean>>({});
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [mobileTimelineOpen, setMobileTimelineOpen] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [feedLoading, setFeedLoading] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [feedReady, setFeedReady] = useState(false);

  // Detail state
  const [detailState, setDetailState] = useState<{
    postId: string;
    data: EventPostDetailResponse | null;
    viewerId?: number;
    error: string | null;
    notFound: boolean;
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailReady, setDetailReady] = useState(false);

  // Editor & confirm state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingDetail, setEditingDetail] = useState<EventPostDetailResponse | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  const feedReqRef = useRef(createLatestRequest());
  const detailReqRef = useRef(createLatestRequest());
  const loadedPages = useRef<LoadedPages | null>(null);
  const loadedFeedKeyRef = useRef<string | null>(null);
  const postsCountRef = useRef(0);
  const detailCacheRef = useRef<Map<string, { data: EventPostDetailResponse; expires: number }>>(new Map());
  const detailCacheUserRef = useRef<number | undefined>(userId);

  useEffect(() => {
    postsCountRef.current = posts.length;
  }, [posts.length]);

  useEffect(() => {
    if (detailCacheUserRef.current !== userId) {
      detailCacheUserRef.current = userId;
      detailCacheRef.current.clear();
    }
  }, [userId]);

  useEffect(() => {
    const feedReq = feedReqRef.current;
    const detailReq = detailReqRef.current;
    return () => {
      feedReq.cancel();
      detailReq.cancel();
    };
  }, []);

  const loadFeed = useCallback(
    async (opts?: { silent?: boolean; offset?: number }) => {
      if (!opts?.silent) setFeedLoading(true);
      setFeedError(null);
      try {
        const res = await feedReqRef.current.run((signal) =>
          fetchEventPostsApi({ category, q: query, limit: 50, offset: opts?.offset ?? 0, signal }),
        );
        if (!res.current) return;
        if (!opts?.offset) loadedFeedKeyRef.current = `${category}\0${query}\0${userId ?? ''}`;
        setAdminViewer({ id: userId, allowed: res.value.viewer.isAdmin });
        const scanned = (opts?.offset ?? 0) + res.value.posts.length;
        setNextOffset(scanned);
        setFeedTotal(res.value.posts.length ? res.value.total : scanned);
        setPosts(prev => opts?.offset
          ? [...new Map([...prev, ...res.value.posts].map(p => [p.id, p])).values()]
          : res.value.posts);
        setNowTs(Date.now());
        setFeedLoading(false);
        setFeedReady(true);
      } catch (e) {
        if (!opts?.offset && loadedFeedKeyRef.current !== `${category}\0${query}\0${userId ?? ''}`) {
          loadedFeedKeyRef.current = null;
          setPosts([]);
          setFeedTotal(0);
        }
        setFeedError(e instanceof Error ? e.message : '加载动态列表失败');
        setFeedLoading(false);
        setFeedReady(true);
      }
    },
    [category, query, userId],
  );

  const timelineRequest = useRef(createLatestRequest());
  const loadTimeline = useCallback(async () => {
    try {
      const res = await timelineRequest.current.run(signal => fetchEventTimeline({ category, q: query, signal }));
      if (res.current) {
        setTimelinePosts(res.value);
        setTimelineLoaded(true);
      }
    } catch {
      setTimelineLoaded(true);
      /* Keep the previous archive on a background refresh failure. */
    }
  }, [category, query]);

  useEffect(() => {
    const request = timelineRequest.current;
    void loadTimeline();
    return () => request.cancel();
  }, [loadTimeline]);

  const timelineByYear = useMemo(() => {
    const yearsMap = new Map<number, Map<number, EventPostSummary[]>>();
    const sorted = [...timelinePosts].sort(
      (a, b) => (b.publishedAt || b.createdAt) - (a.publishedAt || a.createdAt),
    );
    for (const item of sorted) {
      const d = new Date(item.publishedAt || item.createdAt);
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      let mMap = yearsMap.get(y);
      if (!mMap) {
        mMap = new Map();
        yearsMap.set(y, mMap);
      }
      const arr = mMap.get(m) ?? [];
      arr.push(item);
      mMap.set(m, arr);
    }
    return Array.from(yearsMap.entries())
      .sort((a, b) => b[0] - a[0])
      .map(([year, mMap]) => ({
        year,
        months: Array.from(mMap.entries())
          .sort((a, b) => b[0] - a[0])
          .map(([month, items]) => ({
            month,
            key: `${year}-${String(month).padStart(2, '0')}`,
            items,
          })),
      }));
  }, [timelinePosts]);

  const activePostMeta = useMemo(() => {
    if (!postId) return null;
    const active = timelinePosts.find((p) => p.id === postId);
    if (!active) return null;
    const d = new Date(active.publishedAt || active.createdAt);
    const y = d.getFullYear();
    return { year: y, monthKey: `${y}-${String(d.getMonth() + 1).padStart(2, '0')}` };
  }, [postId, timelinePosts]);

  const monthKeyOf = (ts: number) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };

  const showTimelineSkeleton = !timelineLoaded && timelineByYear.length === 0;
  const hasTimelineRail = timelineByYear.length > 0 || showTimelineSkeleton;

  const renderTimelineRail = () => {
    if (showTimelineSkeleton) {
      return (
        <aside className="ef-timeline-rail is-skeleton" aria-hidden="true">
          <div className="ef-tl-skel-years">
            <span className="ef-tl-skel-pill" />
            <span className="ef-tl-skel-pill is-short" />
          </div>
          <div className="ef-tl-track">
            <div className="ef-tl-skel-row">
              <span className="ef-tl-node" />
              <span className="ef-tl-skel-bar" />
            </div>
            <div className="ef-tl-skel-row">
              <span className="ef-tl-node" />
              <span className="ef-tl-skel-bar is-med" />
            </div>
            <div className="ef-tl-skel-row">
              <span className="ef-tl-node" />
              <span className="ef-tl-skel-bar is-short" />
            </div>
          </div>
        </aside>
      );
    }
    if (timelineByYear.length === 0) return null;
    const activeYear = selectedYear ?? activePostMeta?.year ?? timelineByYear[0].year;
    const yearGroup = timelineByYear.find((g) => g.year === activeYear) ?? timelineByYear[0];
    const defaultOpenMonthKey = activePostMeta?.monthKey ?? yearGroup.months[0]?.key;
    return (
      <aside className="ef-timeline-rail" aria-label="活动时间轴">
        <button
          type="button"
          className="ef-tl-mobile-toggle"
          aria-expanded={mobileTimelineOpen}
          onClick={() => setMobileTimelineOpen((v) => !v)}
        >
          <Calendar size={14} />
          <span>时间轴归档</span>
          <ChevronRight className={`ef-tl-chevron ${mobileTimelineOpen ? 'is-open' : ''}`} size={14} />
        </button>

        <div className={`ef-tl-content ${mobileTimelineOpen ? 'is-open' : ''}`}>
          <div className="ef-tl-years" role="tablist" aria-label="选择年份">
            {timelineByYear.map((g) => (
              <button
                key={g.year}
                type="button"
                role="tab"
                aria-selected={g.year === yearGroup.year}
                className={`ef-tl-year-btn ${g.year === yearGroup.year ? 'is-active' : ''}`}
                onClick={() => {
                  setSelectedYear(g.year);
                  const first = g.months[0]?.key;
                  if (first) setExpandedMonths((prev) => ({ ...prev, [first]: true }));
                }}
              >
                {g.year}
              </button>
            ))}
            {selectedMonth && (
              <button
                type="button"
                className="ef-tl-clear-btn"
                onClick={() => setSelectedMonth(null)}
                title="显示全部月份"
              >
                全部
              </button>
            )}
          </div>

          <div className="ef-tl-track">
            {yearGroup.months.map((m) => {
              const isOpen = expandedMonths[m.key] ?? m.key === defaultOpenMonthKey;
              const isFiltered = selectedMonth === m.key;
              return (
                <div
                  key={m.key}
                  className={`ef-tl-month ${isOpen ? 'is-open' : ''} ${isFiltered ? 'is-filtered' : ''}`}
                >
                  <span className="ef-tl-node" aria-hidden="true" />
                  <div className="ef-tl-month-head">
                    <button
                      type="button"
                      className="ef-tl-month-toggle"
                      aria-expanded={isOpen}
                      onClick={() =>
                        setExpandedMonths((prev) => ({ ...prev, [m.key]: !prev[m.key] }))
                      }
                    >
                      <span className="ef-tl-month-name">{m.month}月</span>
                      <span className="ef-tl-month-count">{m.items.length}</span>
                      <ChevronRight
                        size={13}
                        className={`ef-tl-chevron ${isOpen ? 'is-open' : ''}`}
                      />
                    </button>
                    {!postId && (
                      <button
                        type="button"
                        className={`ef-tl-filter-btn ${isFiltered ? 'is-active' : ''}`}
                        onClick={() =>
                          setSelectedMonth((prev) => (prev === m.key ? null : m.key))
                        }
                        title={isFiltered ? '取消本月筛选' : `只看 ${yearGroup.year}年${m.month}月`}
                      >
                        {isFiltered ? '已筛选' : '筛选'}
                      </button>
                    )}
                  </div>
                  <div className={`ef-tl-month-body ${isOpen ? 'is-open' : ''}`}>
                    <div className="ef-tl-month-inner">
                      <div className="ef-tl-items">
                        {m.items.map((item) => {
                          const d = new Date(item.publishedAt || item.createdAt);
                          const mmdd = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                          const active = postId === item.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              className={`ef-tl-item ${active ? 'is-active' : ''}`}
                              onClick={() => {
                                setMobileTimelineOpen(false);
                                onSelectPost(item.id);
                              }}
                            >
                              <span className={`ef-tl-dot is-${item.category}`} aria-hidden="true" />
                              <span className="ef-tl-date">{mmdd}</span>
                              <span className="ef-tl-title">{item.title}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </aside>
    );
  };

  const loadDetail = useCallback(
    async (targetId: string, opts?: { silent?: boolean }) => {
      if (!opts?.silent) setDetailLoading(true);
      try {
        // 详情刷新需要保留 HTTP 状态码，才能区分权限撤销与临时网络故障。
        const res = await detailReqRef.current.run(async signal => {
          const first = await fetchJson<EventPostDetailResponse>(`/api/events/posts/${encodeURIComponent(targetId)}`, {
            credentials: 'include',
            signal,
          });
          const loaded = loadedPages.current;
          const range = first && opts?.silent && loaded?.postId === targetId && loaded.viewerId === userId
            ? await reloadPages(first, loaded, signal)
            : { data: first, commentPages: 0, reviewPages: 0 };
          return { first, ...range };
        });
        if (!res.current) return;
        const { first, data, commentPages, reviewPages } = res.value;
        detailCacheRef.current.delete(targetId);
        if (first) {
          setAdminViewer({ id: userId, allowed: first.post.canEdit });
          if (detailCacheRef.current.size >= 32) detailCacheRef.current.delete(detailCacheRef.current.keys().next().value ?? '');
          detailCacheRef.current.set(targetId, { data: first, expires: Date.now() + 30_000 });
        }
        loadedPages.current = { postId: targetId, viewerId: userId, comments: commentPages,
          reviews: reviewPages, access: data?.review?.viewer };
        setDetailState({ postId: targetId, viewerId: userId, data, error: null, notFound: data === null });
        setDetailLoading(false);
        setDetailReady(true);
      } catch (e) {
        const status = (e as { status?: number })?.status;
        const denied = status === 401 || status === 403;
        const notFound = status === 404;
        if (denied || notFound) {
          loadedPages.current = null;
          detailCacheRef.current.delete(targetId);
        }
        setDetailState((prev) =>
          opts?.silent && !denied && !notFound && prev?.postId === targetId && prev.viewerId === userId && prev.data !== null
            ? prev
            : {
                postId: targetId,
                viewerId: userId,
                data: null,
                error: notFound ? null : e instanceof Error ? e.message : '加载文章详情失败',
                notFound,
              },
        );
        setDetailLoading(false);
        setDetailReady(true);
      }
    },
    [userId],
  );

  // Trigger list fetch when on feed view
  useEffect(() => {
    if (postId !== null) return;
    const feedKey = `${category}\0${query}\0${userId ?? ''}`;
    if (loadedFeedKeyRef.current === feedKey) {
      const req = feedReqRef.current;
      return () => req.cancel();
    }
    const silent = postsCountRef.current > 0 && loadedFeedKeyRef.current !== null && !query.trim();
    const timer = window.setTimeout(() => {
      void loadFeed(silent ? { silent: true } : undefined);
    }, query.trim() ? 220 : 0);
    const request = feedReqRef.current;
    return () => { window.clearTimeout(timer); request.cancel(); };
  }, [postId, loadFeed, category, query, userId]);

  // Trigger detail fetch when postId changes
  useEffect(() => {
    if (postId === null) return;
    const cached = detailCacheRef.current.get(postId);
    if (cached && cached.expires > Date.now()) {
      loadedPages.current = { postId, viewerId: userId, comments: 0, reviews: 0, access: cached.data.review?.viewer };
      setDetailState({ postId, viewerId: userId, data: cached.data, error: null, notFound: false });
      setDetailLoading(false);
      setDetailReady(true);
      const req = detailReqRef.current;
      return () => req.cancel();
    }
    const timer = window.setTimeout(() => {
      void loadDetail(postId);
    }, 0);
    const request = detailReqRef.current;
    return () => { window.clearTimeout(timer); request.cancel(); };
  }, [postId, loadDetail, userId]);

  useEffect(() => {
    onReadyChange?.(postId ? detailReady : feedReady);
  }, [postId, detailReady, feedReady, onReadyChange]);

  useActivePageRefresh({
    active: true,
    backgroundRefresh: true,
    scopes: ['event_posts', 'mod_queues'],
    onRefresh: () => {
      detailCacheRef.current.clear();
      if (postId) loadedFeedKeyRef.current = null;
      void loadTimeline();
      if (postId) return loadDetail(postId, { silent: true });
      return loadFeed({ silent: true });
    },
  });

  const activeDetail = postId && detailState?.postId === postId && detailState.viewerId === userId ? detailState : null;

  const [pagingPost, setPagingPost] = useState<string | null>(null);
  if (pagingPost !== null && pagingPost !== postId) setPagingPost(null);
  const paging = pagingPost !== null && pagingPost === postId;
  const pageRequest = useRef(createLatestRequest());
  useEffect(() => {
    const req = pageRequest.current;
    return () => req.cancel();
  }, [postId]);
  async function loadMore(kind: 'comments' | 'review') {
    const previous = activeDetail?.data;
    const loaded = loadedPages.current;
    if (!previous || !loaded || paging) return;
    setPagingPost(postId);
    try {
      if (kind === 'comments' && previous.commentsNextCursor) {
        const cursor = previous.commentsNextCursor;
        const result = await pageRequest.current.run(signal => fetchEventCommentsPage(previous.post.id, cursor, signal));
        if (!result.current) return;
        const page = result.value;
        loaded.comments++;
        setDetailState(old => old?.data === previous ? { ...old, data: { ...previous, ...page,
          comments: appendUniqueItems(previous.comments, page.comments) } } : old);
      } else if (kind === 'review' && previous.review?.nextCursor) {
        const cursor = previous.review.nextCursor;
        const result = await pageRequest.current.run(signal => fetchEventReviewsPage(previous.post.id, cursor, signal));
        if (!result.current) return;
        const page = result.value;
        const review = previous.review;
        const sameAccess = sameReviewAccess(review.viewer, page.viewer);
        loaded.reviews = sameAccess ? loaded.reviews + 1 : 0;
        loaded.access = page.viewer;
        const submissions = sameAccess ? appendUniqueItems(review.submissions, page.submissions) : page.submissions;
        setDetailState(old => old?.data === previous ? { ...old,
          data: { ...previous, review: { ...page, submissions } } } : old);
      }
    } catch (e) { toast.error(e instanceof Error ? e.message : '加载下一页失败'); }
    setPagingPost(null);
  }

  const copyShareUrl = (targetId: string) => {
    const base = shareOrigin || window.location.origin;
    const url = `${base}/events/${encodeURIComponent(targetId)}`;
    void navigator.clipboard.writeText(url).then(
      () => toast.success('已复制文章链接'),
      () => toast.error('复制失败，请手动复制'),
    );
  };

  const handleTogglePin = async (target: EventPostSummary) => {
    setActionBusy(true);
    try {
      await updateEventPostApi(target.id, { pinned: !target.pinned });
      loadedFeedKeyRef.current = null;
      detailCacheRef.current.delete(target.id);
      void loadTimeline();
      toast.success(target.pinned ? '已取消置顶' : '已置顶文章');
      if (postId) await loadDetail(postId, { silent: true });
      else await loadFeed({ silent: true });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '更新置顶状态失败');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeletePost = async (targetId: string) => {
    setActionBusy(true);
    try {
      await deleteEventPostApi(targetId);
      detailReqRef.current.cancel();
      feedReqRef.current.cancel();
      detailCacheRef.current.delete(targetId);
      loadedFeedKeyRef.current = null;
      setDetailState(prev => prev?.postId === targetId ? null : prev);
      setPosts(prev => prev.filter(post => post.id !== targetId));
      setTimelinePosts(prev => prev.filter(post => post.id !== targetId));
      void loadTimeline();
      setDeleteConfirmId(null);
      toast.success('文章已删除');
      if (postId === targetId) {
        onSelectPost(null);
      } else {
        await loadFeed({ silent: true });
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除文章失败');
    } finally {
      setActionBusy(false);
    }
  };

  const openCreateModal = () => {
    setEditingDetail(null);
    setEditorOpen(true);
  };

  const openEditModal = (detailResp: EventPostDetailResponse) => {
    setEditingDetail(detailResp);
    setEditorOpen(true);
  };

  // ── 文章详情视图 ──
  if (postId !== null) {
    const detail = activeDetail?.data ?? null;
    const post = detail?.post ?? null;
    const authorAvatar = post ? safeHttpUrl(post.author.avatar, { httpsOnly: true }) : null;

    return (
      <div className={`ef-shell${hasTimelineRail ? '' : ' is-no-rail'}`}>
        {renderTimelineRail()}
        <div className="ef-main">
          <div className="ef-wrap">
            <div className="ef-detail-topbar">
          <button
            type="button"
            className="mq-btn"
            onClick={() => {
              setDeleteConfirmId(null);
              onSelectPost(null);
            }}
          >
            <ArrowLeft size={14} />
            返回动态列表
          </button>

          {post && (
            <div className="ef-detail-actions">
              <button type="button" className="mq-btn" onClick={() => copyShareUrl(post.id)}>
                <Copy size={14} />
                复制链接
              </button>
              {post.canEdit && (
                <>
                  <button
                    type="button"
                    className="mq-btn"
                    disabled={actionBusy}
                    onClick={() => void handleTogglePin(post)}
                  >
                    {post.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                    {post.pinned ? '取消置顶' : '置顶'}
                  </button>
                  <button
                    type="button"
                    className="mq-btn"
                    disabled={actionBusy}
                    onClick={() => detail && openEditModal(detail)}
                  >
                    <PenLine size={14} />
                    编辑
                  </button>
                </>
              )}
              {post.canDelete && (
                deleteConfirmId === post.id ? (
                  <div className="ef-inline-confirm">
                    <span>确认删除？</span>
                    <button
                      type="button"
                      className="mq-btn text-red-300"
                      disabled={actionBusy}
                      onClick={() => void handleDeletePost(post.id)}
                    >
                      确认
                    </button>
                    <button
                      type="button"
                      className="mq-btn"
                      disabled={actionBusy}
                      onClick={() => setDeleteConfirmId(null)}
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="mq-btn text-red-300"
                    disabled={actionBusy}
                    onClick={() => setDeleteConfirmId(post.id)}
                  >
                    <Trash2 size={14} />
                    删除
                  </button>
                )
              )}
            </div>
          )}
        </div>

        {detailLoading && !detail ? (
          <div className="ne-empty-state">
            <div className="ne-empty-icon">
              <Loader2 className="h-7 w-7 animate-spin text-[#FF66AB]" />
            </div>
            <h3 className="ne-empty-title">正在加载文章…</h3>
          </div>
        ) : activeDetail?.notFound ? (
          <div className="ne-empty-state">
            <div className="ne-empty-icon">
              <Newspaper className="h-7 w-7" />
            </div>
            <h3 className="ne-empty-title">文章不存在或已被删除</h3>
            <p className="ne-empty-desc">返回活动动态列表查看最新公告、新闻与进行中的活动。</p>
            <button type="button" className="mq-btn mq-btn-primary" onClick={() => onSelectPost(null)}>
              <ArrowLeft size={14} />
              返回动态列表
            </button>
          </div>
        ) : activeDetail?.error ? (
          <div className="ne-empty-state is-error">
            <div className="ne-empty-icon is-error">
              <AlertCircle className="h-7 w-7" />
            </div>
            <h3 className="ne-empty-title">文章加载失败</h3>
            <p className="ne-empty-desc">{activeDetail.error}</p>
            <button
              type="button"
              className="mq-btn mq-btn-primary"
              onClick={() => void loadDetail(postId)}
            >
              <RefreshCw size={14} />
              重试
            </button>
          </div>
        ) : post && detail ? (
          <>
            <article className="ef-article">
              {post.coverImage && (
                <div className="ef-article-cover">
                  <img src={post.coverImage} alt="" aria-hidden="true" className="ef-cover-bg" />
                  <img src={post.coverImage} alt={post.title} className="ef-cover-fg" />
                </div>
              )}

              <header className="ef-article-head">
                <div className="ef-badge-row">
                  {post.pinned && (
                    <span className="ef-pin-badge">
                      <Pin size={12} />
                      置顶
                    </span>
                  )}
                  <span className={`ef-cat-badge is-${post.category}`}>
                    {EVENT_POST_CATEGORY_LABELS[post.category]}
                  </span>
                  {post.featureType === 'beatmap_review' && (
                    <span className="ef-feature-badge">
                      <Music2 size={12} />
                      {post.reviewSummary?.hasBeatmap === false ? '活动表单' : '谱面审核活动'}
                    </span>
                  )}
                </div>

                <h1 className="ef-article-title">{post.title}</h1>

                <div className="ef-article-meta">
                  <button
                    type="button"
                    className="ef-author-chip"
                    onClick={() => setViewUser(post.author.osuId)}
                  >
                    {authorAvatar ? (
                      <img src={authorAvatar} alt={post.author.username} className="ef-author-avatar" />
                    ) : (
                      <span className="ef-author-avatar ef-avatar-fallback">
                        {post.author.username.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    <span>{post.author.username}</span>
                  </button>
                  <time className="ef-meta-item" dateTime={safeIsoDate(post.publishedAt)}>
                    <Calendar size={13} />
                    {formatDateTime(post.publishedAt)}
                  </time>
                </div>
              </header>

              {post.body.trim() && (
                <div className="ef-article-content">
                  <EventMarkdownBody content={post.body} />
                </div>
              )}
            </article>

            {post.featureType === 'beatmap_review' && detail.review && (
              <EventBeatmapReviewModule
                postId={post.id}
                data={detail.review}
                loading={detailLoading}
                onRefresh={() => loadDetail(post.id, { silent: true })}
              />
            )}

            {detail.review?.nextCursor && <Pagination disabled={paging} onLoadMore={() => void loadMore('review')} nextLabel="加载更多投稿" />}

            <EventCommentsSection
              postId={post.id}
              comments={detail.comments}
              onChanged={() => loadDetail(post.id, { silent: true })}
            />
            {detail.commentsNextCursor && <Pagination disabled={paging} onLoadMore={() => void loadMore('comments')} nextLabel="加载更多评论" />}
          </>
        ) : null}

        <EventPostEditorModal
          open={editorOpen}
          editingPost={editingDetail?.post ?? null}
          editingReviewConfig={editingDetail?.review?.config ?? null}
          onClose={() => setEditorOpen(false)}
          onSaved={async (saved) => {
            loadedFeedKeyRef.current = null;
            await loadDetail(saved.id, { silent: true });
            void loadTimeline();
          }}
        />
          </div>
        </div>
      </div>
    );
  }

  // ── 动态列表视图（置顶优先 + 日期倒序） ──
  const visiblePosts = selectedMonth
    ? timelinePosts.filter((p) => monthKeyOf(p.publishedAt || p.createdAt) === selectedMonth)
    : posts;
  const pinnedPosts = visiblePosts.filter((p) => p.pinned);
  const regularPosts = visiblePosts.filter((p) => !p.pinned);

  const renderPostCard = (post: EventPostSummary) => {
    const authorAvatar = safeHttpUrl(post.author.avatar, { httpsOnly: true });
    const reviewOpen = Boolean(
      post.reviewSummary?.isOpen &&
        (!post.reviewSummary.deadlineAt || nowTs <= post.reviewSummary.deadlineAt),
    );
    return (
      <article
        key={post.id}
        className={`ef-card${post.pinned ? ' is-pinned' : ''}${post.coverImage ? ' has-cover' : ''}`}
        role="button"
        tabIndex={0}
        onClick={() => onSelectPost(post.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectPost(post.id);
          }
        }}
      >
        <div className="ef-card-main">
          <div className="ef-card-top">
            <div className="ef-badge-row">
              {post.pinned && (
                <span className="ef-pin-badge">
                  <Pin size={11} />
                  置顶
                </span>
              )}
              <span className={`ef-cat-badge is-${post.category}`}>
                {EVENT_POST_CATEGORY_LABELS[post.category]}
              </span>
              {post.featureType === 'beatmap_review' && (
                <span className={`ef-feature-badge${reviewOpen ? ' is-open' : ''}`}>
                  {reviewOpen ? <CheckCircle2 size={11} /> : <Music2 size={11} />}
                  {post.reviewSummary?.hasBeatmap === false
                    ? (reviewOpen ? '活动表单 · 收集进行中' : '活动表单')
                    : (reviewOpen ? '谱面审核 · 征稿中' : '谱面审核活动')}
                </span>
              )}
            </div>
            <time className="ef-card-date" dateTime={safeIsoDate(post.publishedAt)}>
              {formatDateYmd(post.publishedAt)}
            </time>
          </div>

          <h3 className="ef-card-title">{post.title}</h3>
          {post.excerpt && <p className="ef-card-excerpt">{post.excerpt}</p>}

          <div className="ef-card-foot">
            <div className="ef-card-author">
              {authorAvatar ? (
                <img src={authorAvatar} alt={post.author.username} className="ef-author-avatar" />
              ) : (
                <span className="ef-author-avatar ef-avatar-fallback">
                  {post.author.username.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span>{post.author.username}</span>
            </div>

            <div className="ef-card-stats">
              {post.reviewSummary && (
                <span className="ef-stat-item">
                  <Music2 size={13} />
                  {post.reviewSummary.submissionCount} 投稿
                </span>
              )}
              <span className="ef-stat-item">
                <MessageSquare size={13} />
                {post.commentCount}
              </span>
            </div>
          </div>
        </div>

        {post.coverImage && (
          <div className="ef-card-thumb">
            <img src={post.coverImage} alt="" aria-hidden="true" className="ef-cover-bg" loading="lazy" />
            <img src={post.coverImage} alt={post.title} className="ef-cover-fg" loading="lazy" />
          </div>
        )}
      </article>
    );
  };

  return (
    <div className={`ef-shell${hasTimelineRail ? '' : ' is-no-rail'}`}>
      {renderTimelineRail()}
      <div className="ef-main">
        <div className="ef-wrap">
          <header className="ef-feed-header">
            <div className="ef-feed-heading">
              <div className="ef-feed-title-row">
                <h2>活动动态</h2>
              </div>
            </div>
            {isAdmin && (
              <div className="ef-feed-header-actions">
                <button type="button" className="mq-btn mq-btn-primary" onClick={openCreateModal}>
                  <Plus size={15} />
                  发布文章
                </button>
              </div>
            )}
          </header>
          <div className="ef-feed-toolbar">
            <div className="ef-category-tabs" role="tablist" aria-label="按分类筛选动态">
          <button
            type="button"
            role="tab"
            aria-selected={category === 'all'}
            className={`mq-pill${category === 'all' ? ' is-active' : ''}`}
            onClick={() => setCategory('all')}
          >
            全部
          </button>
          {EVENT_POST_CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={category === c.id}
              className={`mq-pill${category === c.id ? ' is-active' : ''}`}
              onClick={() => setCategory(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="ef-toolbar-right">
          <div className="ef-search-box">
            <Search size={14} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索文章标题或正文..."
              aria-label="搜索活动动态"
            />
            {query && (
              <button
                type="button"
                className="ef-search-clear"
                onClick={() => setQuery('')}
                aria-label="清空搜索"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>
      </div>

      {selectedMonth && (
        <div className="ef-month-filter-bar">
          <span>已筛选：{selectedMonth.replace('-', '年')}月（{visiblePosts.length} 篇）</span>
          <button type="button" className="ef-tl-clear-btn" onClick={() => setSelectedMonth(null)}>
            清除筛选
          </button>
        </div>
      )}

      {feedLoading && posts.length === 0 ? (
        <div className="ne-empty-state">
          <div className="ne-empty-icon">
            <Loader2 className="h-7 w-7 animate-spin text-[#FF66AB]" />
          </div>
          <h3 className="ne-empty-title">正在加载动态列表…</h3>
        </div>
      ) : feedError && posts.length === 0 ? (
        <div className="ne-empty-state is-error">
          <div className="ne-empty-icon is-error">
            <AlertCircle className="h-7 w-7" />
          </div>
          <h3 className="ne-empty-title">动态列表加载失败</h3>
          <p className="ne-empty-desc">{feedError}</p>
          <button type="button" className="mq-btn mq-btn-primary" onClick={() => void loadFeed()}>
            <RefreshCw size={14} />
            重试
          </button>
        </div>
      ) : visiblePosts.length === 0 ? (
        <div className="ne-empty-state">
          <div className="ne-empty-icon">
            <Newspaper className="h-7 w-7" />
          </div>
          <h3 className="ne-empty-title">
            {query.trim() || category !== 'all' ? '没有找到匹配的动态' : '暂无已发布的动态'}
          </h3>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {isAdmin && (
              <button type="button" className="mq-btn mq-btn-primary" onClick={openCreateModal}>
                <Plus size={14} />
                发布第一篇文章
              </button>
            )}
            {onBrowseQueues && (
              <button type="button" className="mq-btn" onClick={onBrowseQueues}>
                <ListMusic size={14} />
                去看看投稿队列
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="ef-feed-list">
          {pinnedPosts.length > 0 && (
            <div className="ef-group" aria-label="置顶动态">
              {pinnedPosts.map(renderPostCard)}
            </div>
          )}
          {regularPosts.length > 0 && (
            <div className="ef-group" aria-label="最新动态">
              {regularPosts.map(renderPostCard)}
            </div>
          )}
        </div>
      )}

      {!selectedMonth && posts.length < feedTotal && nextOffset < feedTotal && (
        <div className="ef-load-more-row">
          <Pagination disabled={feedLoading} onLoadMore={() => void loadFeed({ offset: Math.max(posts.length, nextOffset) })} nextLabel="加载更多" />
        </div>
      )}

      <EventPostEditorModal
        open={editorOpen}
        editingPost={null}
        editingReviewConfig={null}
        onClose={() => setEditorOpen(false)}
        onSaved={async (saved) => {
          loadedFeedKeyRef.current = null;
          void loadTimeline();
          onSelectPost(saved.id);
        }}
      />
        </div>
      </div>
    </div>
  );
}
