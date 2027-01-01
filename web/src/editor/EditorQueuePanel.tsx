import type { BeatmapLinkImportResult } from './beatmapLinkCache';
import { clearEditorQueueContext, findMatchingSubmission, matchesBeatmapIdentity, matchesQueueSubmissionSearch, resolveQueueSubmissionOfficialUrl, sameQueueDifficulty, readEditorQueueContext,
  writeEditorQueueContext, type EditorBeatmapIdentity, type PersistedQueueTarget } from '../lib/editorQueueContext';
import { startNoteDrag } from './noteDrag';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  FilePenLine,
  GripHorizontal,
  GripVertical,
  Loader2,
  MessageSquare,
  Minimize2,
  Music2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useStore } from '@/store';
import { useActivePageRefresh } from '@/lib/siteEvents';
import type { BeatmapEditorQueueSource } from '@/lib/beatmapLinkIntent';
import {
  fetchModQueueByUserApi, appendUniqueItems,
  fetchMyModQueueApi,
  modQueueSubmissionOszUrl,
  patchModQueueSubmissionApi,
  saveMyModQueueApi,
  type ModQueueDetailResponse,
  type ModQueueSubmission,
  type ModQueueSummary,
} from '@/lib/modQueueApi';
import {
  eventSubmissionOszUrl,
  fetchEventPostDetailApi, fetchEventReviewsPage,
  fetchManageableEventReviewsApi,
  reviewEventSubmissionApi,
  type EventReviewDetailResponse,
  type EventReviewSubmission,
  type EventReviewSubmissionStatus,
  type EventReviewVote,
  type ManageableEventReviewSummary,
} from '@/lib/eventPostsApi';
import EventMarkdownBody from '@/components/events/EventMarkdownBody';
import EventMarkdownEditor from '@/components/events/EventMarkdownEditor';
import { AppSelect } from '../components/ui/app-select';
import './EditorQueuePanel.css';

export type MountedQueueTarget = PersistedQueueTarget;

export interface EditorQueuePanelProps {
  visible: boolean;
  mountRequest: { source: BeatmapEditorQueueSource; serial: number; beatmap: EditorBeatmapIdentity | null } | null;
  onLoadLink: (osuUrl: string) => Promise<BeatmapLinkImportResult>;
  onLoadOsz: (
    downloadUrl: string,
    filename: string,
    meta?: { beatmapId?: number | null; setId?: number | null },
  ) => Promise<BeatmapLinkImportResult>;
  onSeekToTime?: (ms: number) => void;
  getCurrentTimeMs?: () => number;
  getCurrentTimestampText?: () => string | null;
  reviewPanelOpen?: boolean;
  reviewPanelHost?: HTMLDivElement | null;
  currentBeatmap?: EditorBeatmapIdentity | null;
  getLoadedBeatmap?: () => EditorBeatmapIdentity | null;
  onOpenReviewPanel?: (clientX?: number, clientY?: number) => void;
}

type ModQueueFilter = 'all' | 'unread' | 'read';
type EventReviewFilter = 'all' | 'pending' | 'approved' | 'rejected' | 'mine';

const EVENT_STATUS_LABELS: Record<EventReviewSubmissionStatus, string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '未通过',
};

const EVENT_VOTE_LABELS: Record<EventReviewVote, string> = {
  comment: '仅评语',
  approve: '通过',
  reject: '未通过',
};

const MAX_SEARCH_AUTO_LOAD_PAGES = 10;

export function AccountQueuePanel({ accountId, ...props }: EditorQueuePanelProps & { accountId: number | null }) {
  const request = props.mountRequest;
  return <EditorQueuePanel {...props} key={accountId ?? 'guest'}
    mountRequest={request?.source.accountId === accountId ? request : null} />;
}

export function EditorQueuePanel({
  visible,
  mountRequest,
  onLoadLink,
  onLoadOsz,
  onSeekToTime,
  getCurrentTimeMs,
  getCurrentTimestampText,
  reviewPanelOpen = false,
  reviewPanelHost = null,
  currentBeatmap = null,
  getLoadedBeatmap,
  onOpenReviewPanel,
}: EditorQueuePanelProps) {
  const user = useStore((s) => s.user);

  const accountId = user?.osu_id ?? null;
  const [myQueue, setMyQueue] = useState<ModQueueSummary | null>(null);
  const [manageableEvents, setManageableEvents] = useState<ManageableEventReviewSummary[]>([]);
  const [listLoading, setListLoading] = useState(false);

  const [mounted, setMounted] = useState<MountedQueueTarget | null>(null);
  const [activeSubmissionId, setActiveSubmissionId] = useState<string | null>(null);
  const [reviewTargetSubId, setReviewTargetSubId] = useState<string | null>(null);
  const [initialContext] = useState(() => readEditorQueueContext(accountId));
  const restoredCtxRef = useRef(initialContext);
  const pendingBindRef = useRef<{ target: MountedQueueTarget; submissionId: string; expected: EditorBeatmapIdentity | null } | null>(null);
  const boundSubmissionRef = useRef<{ key: string; id: string } | null>(null);
  const lastBeatmapKeyRef = useRef<string | null>(null);

  const [modDetail, setModDetail] = useState<ModQueueDetailResponse | null>(null);
  const [eventDetail, setEventDetail] = useState<{
    postId: string;
    postTitle: string;
    review: EventReviewDetailResponse;
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [modFilter, setModFilter] = useState<ModQueueFilter>('all');
  const [eventFilter, setEventFilter] = useState<EventReviewFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const searchAutoLoadCountRef = useRef(0);

  const [loadingSubId, setLoadingSubId] = useState<string | null>(null);
  const [busySubId, setBusySubId] = useState<string | null>(null);
  const [togglingOpen, setTogglingOpen] = useState(false);

  const [expandedNoteId, setExpandedNoteId] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [expandedEditorReviewerNotes, setExpandedEditorReviewerNotes] = useState<Record<string, boolean>>({});
  const [detachedNote, setDetachedNote] = useState<{
    kind: 'mod_queue' | 'event_review';
    postId?: string;
    subId: string;
    x: number;
    y: number;
  } | null>(null);
  const floatingDragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const floatingNoteRef = useRef<HTMLDivElement | null>(null);

  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { dragCleanupRef.current?.(); }, []);

  const clampFloatingPos = useCallback((x: number, y: number) => {
    if (typeof window === 'undefined') return { x, y };
    const width = floatingNoteRef.current?.offsetWidth || Math.min(430, Math.max(0, window.innerWidth - 24));
    const height = floatingNoteRef.current?.offsetHeight || Math.min(220, Math.max(0, window.innerHeight - 24));
    const maxX = Math.max(12, window.innerWidth - width - 12);
    const maxY = Math.max(12, window.innerHeight - height - 12);
    return {
      x: Math.min(Math.max(12, x), maxX),
      y: Math.min(Math.max(12, y), maxY),
    };
  }, []);

  const openDetachedNote = useCallback(
    (kind: 'mod_queue' | 'event_review', subId: string, postId?: string, clientX?: number, clientY?: number) => {
      const defaultX = typeof window !== 'undefined' ? Math.max(12, Math.min(window.innerWidth - 442, 320)) : 320;
      const defaultY = 110;
      const pos = clampFloatingPos(clientX !== undefined ? clientX - 140 : defaultX, clientY !== undefined ? clientY - 18 : defaultY);
      setExpandedNoteId(null);
      setDetachedNote({ kind, postId, subId, x: pos.x, y: pos.y });
      return pos;
    },
    [clampFloatingPos],
  );

  const moveDetachedNote = (x: number, y: number) => {
    const next = clampFloatingPos(x, y);
    setDetachedNote((prev) => (prev ? { ...prev, x: next.x, y: next.y } : null));
  };

  const startInlineDragToDetach = (
    e: ReactPointerEvent<HTMLDivElement>,
    kind: 'mod_queue' | 'event_review',
    subId: string,
    postId?: string,
  ) => {
    if (onOpenReviewPanel) {
      e.preventDefault();
      e.stopPropagation();
      setExpandedNoteId(null);
      setReviewTargetSubId(subId);
      onOpenReviewPanel(e.clientX, e.clientY);
      return;
    }
    startNoteDrag(e, floatingDragRef, dragCleanupRef,
      (x, y) => openDetachedNote(kind, subId, postId, x, y), moveDetachedNote);
  };

  const startFloatingHeaderDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!detachedNote) return;
    startNoteDrag(e, floatingDragRef, dragCleanupRef, detachedNote, moveDetachedNote);
  };

  const detachedKey = detachedNote ? `${detachedNote.kind}:${detachedNote.subId}` : null;

  useEffect(() => {
    if (!detachedKey || !floatingNoteRef.current) return;
    setDetachedNote((prev) => {
      if (!prev) return null;
      const clamped = clampFloatingPos(prev.x, prev.y);
      return clamped.x === prev.x && clamped.y === prev.y ? prev : { ...prev, ...clamped };
    });
  }, [detachedKey, clampFloatingPos]);

  useEffect(() => {
    if (!detachedNote) return;
    const onResize = () => {
      setDetachedNote((prev) => {
        if (!prev) return null;
        const clamped = clampFloatingPos(prev.x, prev.y);
        return clamped.x === prev.x && clamped.y === prev.y ? prev : { ...prev, ...clamped };
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [detachedNote, clampFloatingPos]);

  const mountedRef = useRef(mounted);
  useEffect(() => {
    mountedRef.current = mounted;
  }, [mounted]);

  const loadList = useCallback(
    async (silent = false) => {
      if (!user) {
        setMyQueue(null);
        setManageableEvents([]);
        return;
      }
      if (!silent) setListLoading(true);
      try {
        const [q, evs] = await Promise.all([
          fetchMyModQueueApi().catch(() => null),
          fetchManageableEventReviewsApi().catch(() => []),
        ]);
        setMyQueue(q);
        setManageableEvents(evs);
      } finally {
        if (!silent) setListLoading(false);
      }
    },
    [user],
  );

  const detailRequest = useRef(0);
  const [paging, setPaging] = useState(false);
  const loadMoreRef = useRef<() => Promise<'loaded' | 'failed' | 'stale'>>(async () => 'stale');
  async function loadMore(): Promise<'loaded' | 'failed' | 'stale'> {
    if (paging || !mounted) return 'stale';
    setPaging(true);
    const generation = detailRequest.current;
    try {
      if (mounted.kind === 'mod_queue' && modDetail?.nextCursor) {
        const page = await fetchModQueueByUserApi(mounted.ownerOsuId,modDetail.nextCursor);
        if (generation !== detailRequest.current) return 'stale';
        setModDetail(old => old === modDetail ? { ...page, submissions:
          page.listHidden !== old.listHidden || page.viewerRole !== old.viewerRole ? page.submissions : appendUniqueItems(old.submissions,page.submissions) } : old);
        return 'loaded';
      } else if (mounted.kind === 'event_review' && eventDetail?.review.nextCursor) {
        const page = await fetchEventReviewsPage(mounted.postId,eventDetail.review.nextCursor);
        if (generation !== detailRequest.current) return 'stale';
        setEventDetail(old => old === eventDetail && old.postId === mounted.postId ? { ...old, review: { ...page,
          submissions: old.review.viewer.canReview === page.viewer.canReview ? appendUniqueItems(old.review.submissions,page.submissions) : page.submissions } } : old);
        return 'loaded';
      }
      return 'stale';
    } catch (e) {
      if (generation !== detailRequest.current) return 'stale';
      toast.error(e instanceof Error ? e.message : '加载下一页失败');
      return 'failed';
    } finally {
      setPaging(false);
    }
  }
  useEffect(() => {
    loadMoreRef.current = loadMore;
  });

  useEffect(() => () => { ++detailRequest.current; mountedRef.current = null; }, []);
  const loadDetail = useCallback(
    async (target: MountedQueueTarget, silent = false) => {
      const request = ++detailRequest.current;
      if (!silent) {
        setModDetail(null);
        setEventDetail(null);
        setDetailLoading(true);
      }
      try {
        if (target.kind === 'mod_queue') {
          const detail = await fetchModQueueByUserApi(target.ownerOsuId);
          if (request !== detailRequest.current) return;
          setModDetail(detail);
          setEventDetail(null);
        } else {
          const res = await fetchEventPostDetailApi(target.postId);
          if (request !== detailRequest.current) return;
          if (res?.review) {
            setEventDetail({
              postId: target.postId,
              postTitle: res.review.config.title || res.post.title,
              review: res.review,
            });
            setModDetail(null);
          } else {
            pendingBindRef.current = null;
            boundSubmissionRef.current = null;
            setEventDetail(null);
            setActiveSubmissionId(null);
            setReviewTargetSubId(null);
            clearEditorQueueContext(accountId);
          }
        }
      } catch (err) {
        if (request === detailRequest.current && !silent) {
          toast.error(err instanceof Error ? err.message : '加载队列失败');
        }
      } finally {
        if (request === detailRequest.current) setDetailLoading(false);
      }
    },
    [accountId],
  );

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) void loadList(false);
    });
    return () => {
      cancelled = true;
    };
  }, [visible, user?.id, loadList]);

  useEffect(() => {
    if (!mountRequest) return;
    let cancelled = false;
    const { source } = mountRequest;
    const target: MountedQueueTarget =
      source.kind === 'mod_queue'
        ? { kind: 'mod_queue', ownerOsuId: source.ownerOsuId }
        : { kind: 'event_review', postId: source.postId };
    restoredCtxRef.current = null;
    lastBeatmapKeyRef.current = null;
    const beatmap = mountRequest.beatmap;
    pendingBindRef.current = { target, submissionId: source.submissionId, expected: beatmap };
    boundSubmissionRef.current = null;
    writeEditorQueueContext({ target, submissionId: source.submissionId, beatmap }, accountId);
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setMounted(target);
      setActiveSubmissionId(source.submissionId);
      setReviewTargetSubId(target.kind === 'event_review' ? source.submissionId : null);
      setDetachedNote(null);
      setModFilter('all');
      setEventFilter('all');
      setSearchQuery('');
      searchAutoLoadCountRef.current = 0;
      void loadDetail(target, false);
    });
    return () => {
      cancelled = true;
    };
  }, [mountRequest, loadDetail, accountId]);

  useEffect(() => {
    const saved = restoredCtxRef.current;
    if (mountRequest || !currentBeatmap || !saved) return;
    let cancelled = false;
    restoredCtxRef.current = null;
    if (saved.beatmap && !matchesBeatmapIdentity(saved.beatmap, currentBeatmap)) {
      clearEditorQueueContext(accountId);
      return;
    }
    const exact = sameQueueDifficulty(saved.beatmap, currentBeatmap);
    if (exact) boundSubmissionRef.current = { key: JSON.stringify(currentBeatmap), id: saved.submissionId };
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setMounted(saved.target);
      setActiveSubmissionId(exact ? saved.submissionId : null);
      setReviewTargetSubId(exact && saved.target.kind === 'event_review' ? saved.submissionId : null);
      setSearchQuery('');
      searchAutoLoadCountRef.current = 0;
      void loadDetail(saved.target, false);
    });
    return () => {
      cancelled = true;
    };
  }, [mountRequest, currentBeatmap, loadDetail, accountId]);

  const refreshAllSilently = useCallback(async () => {
    const tasks: Promise<unknown>[] = [loadList(true)];
    if (mountedRef.current) {
      tasks.push(loadDetail(mountedRef.current, true));
    }
    await Promise.all(tasks);
  }, [loadList, loadDetail]);

  useActivePageRefresh({
    active: visible || Boolean(reviewPanelOpen),
    scopes: ['mod_queues', 'event_posts'],
    onRefresh: () => {
      void refreshAllSilently();
    },
  });

  const handleSelectTarget = (target: MountedQueueTarget) => {
    pendingBindRef.current = null;
    restoredCtxRef.current = null;
    lastBeatmapKeyRef.current = null;
    clearEditorQueueContext(accountId);
    setMounted(target);
    setReviewTargetSubId(null);
    setActiveSubmissionId(null);
    setExpandedNoteId(null);
    setDetachedNote(null);
    setModFilter('all');
    setEventFilter('all');
    setSearchQuery('');
    searchAutoLoadCountRef.current = 0;
    void loadDetail(target, false);
  };

  const handleToggleMyQueueOpen = async () => {
    if (!myQueue || togglingOpen) return;
    setTogglingOpen(true);
    try {
      const updated = await saveMyModQueueApi({
        name: myQueue.name,
        description: myQueue.description,
        isOpen: !myQueue.isOpen,
        isListed: myQueue.isListed,
        submissionsPublic: myQueue.submissionsPublic,
        maxPending: myQueue.maxPending,
      });
      setMyQueue(updated);
      if (mounted?.kind === 'mod_queue' && mounted.ownerOsuId === updated.owner.osuId) {
        setModDetail((prev) => (prev ? { ...prev, queue: updated } : prev));
      }
      toast.success(updated.isOpen ? '已开放投稿队列' : '已关闭投稿队列');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '切换队列状态失败');
    } finally {
      setTogglingOpen(false);
    }
  };

  useEffect(() => {
    if (!mounted || !currentBeatmap || loadingSubId) return;
    const list: Array<ModQueueSubmission | EventReviewSubmission> = mounted.kind === 'mod_queue'
      ? modDetail?.submissions ?? [] : eventDetail?.review.submissions ?? [];
    const key = JSON.stringify(currentBeatmap);
    const pending = pendingBindRef.current;
    if (pending) {
      if (pending.target !== mounted) return;
      if (!pending.expected || (pending.expected.sourceKey
        ? pending.expected.sourceKey !== currentBeatmap.sourceKey
        : !sameQueueDifficulty(pending.expected, currentBeatmap))) {
        setActiveSubmissionId(null);
        setReviewTargetSubId(null);
        return;
      }
      setActiveSubmissionId(pending.submissionId);
      setReviewTargetSubId(mounted.kind === 'event_review' ? pending.submissionId : null);
      writeEditorQueueContext({ target: mounted, submissionId: pending.submissionId, beatmap: currentBeatmap }, accountId);
      pendingBindRef.current = null;
      boundSubmissionRef.current = { key, id: pending.submissionId };
      if (list.length) lastBeatmapKeyRef.current = key;
      return;
    }
    if (!list.length || lastBeatmapKeyRef.current === key) return;
    lastBeatmapKeyRef.current = key;
    const bound = boundSubmissionRef.current;
    boundSubmissionRef.current = null;
    const matched = (bound?.key === key ? list.find(item => item.id === bound.id) : undefined) ??
      findMatchingSubmission(list, currentBeatmap);
    setActiveSubmissionId(matched?.id ?? null);
    setReviewTargetSubId(mounted.kind === 'event_review' ? matched?.id ?? null : null);
    if (matched) writeEditorQueueContext({ target: mounted, submissionId: matched.id, beatmap: currentBeatmap }, accountId);
    else clearEditorQueueContext(accountId);
  }, [currentBeatmap, mounted, modDetail, eventDetail, loadingSubId, accountId]);

  const commitSubmissionLoad = (sub: ModQueueSubmission | EventReviewSubmission) => {
    if (!mounted || mountedRef.current !== mounted) return;
    setActiveSubmissionId(sub.id);
    setReviewTargetSubId(mounted.kind === 'event_review' ? sub.id : null);
    const expected = getLoadedBeatmap ? getLoadedBeatmap() : {
      beatmapId: sub.beatmapId, beatmapSetId: sub.beatmapsetId, title: sub.title, sourceKey: null,
    };
    pendingBindRef.current = { target: mounted, submissionId: sub.id, expected };
    writeEditorQueueContext({ target: mounted, submissionId: sub.id, beatmap: expected }, accountId);
  };

  const handleLoadModSubmission = async (sub: ModQueueSubmission) => {
    if (loadingSubId) return;
    setLoadingSubId(sub.id);
    try {
      let result: BeatmapLinkImportResult;
      if (sub.sourceType === 'osz') {
        if (!sub.canAccessOsz) {
          toast.error(sub.oszExpired ? '.osz 文件已过期' : '.osz 文件不可用');
          return;
        }
        result = await onLoadOsz(
          modQueueSubmissionOszUrl(sub.id),
          sub.oszFilename || `${sub.title || 'beatmap'}.osz`,
          { beatmapId: sub.beatmapId, setId: sub.beatmapsetId },
        );
      } else if (sub.osuUrl) {
        const base = sub.osuUrl.split('#')[0];
        result = await onLoadLink(sub.beatmapId ? `${base}#osu/${sub.beatmapId}` : sub.osuUrl);
      } else {
        toast.error('该投稿缺少可用谱面链接');
        return;
      }
      if (result === 'loaded') commitSubmissionLoad(sub);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '加载谱面失败');
    } finally {
      setLoadingSubId(null);
    }
  };

  const handleLoadEventSubmission = async (postId: string, sub: EventReviewSubmission) => {
    if (loadingSubId) return;
    setLoadingSubId(sub.id);
    try {
      let result: BeatmapLinkImportResult;
      if (sub.sourceType === 'osz') {
        if (!sub.canAccessOsz) {
          toast.error(sub.oszExpired ? '.osz 文件已过期' : '.osz 文件不可用');
          return;
        }
        result = await onLoadOsz(
          eventSubmissionOszUrl(postId, sub.id),
          sub.oszFilename || `${sub.title || 'beatmap'}.osz`,
          { beatmapId: sub.beatmapId, setId: sub.beatmapsetId },
        );
      } else if (sub.osuUrl) {
        result = await onLoadLink(sub.beatmapId && Number.isInteger(sub.beatmapId) && sub.beatmapId > 0
          ? sub.osuUrl.split('#')[0] + '#osu/' + sub.beatmapId : sub.osuUrl);
      } else {
        toast.error('该投稿缺少可用谱面链接');
        return;
      }
      if (result === 'loaded') commitSubmissionLoad(sub);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '加载谱面失败');
    } finally {
      setLoadingSubId(null);
    }
  };

  const handleModStatusChange = async (sub: ModQueueSubmission, status: 'unread' | 'read') => {
    if (busySubId) return;
    setBusySubId(sub.id);
    try {
      const updated = await patchModQueueSubmissionApi(sub.id, { status });
      setModDetail((prev) =>
        prev
          ? {
              ...prev,
              submissions: prev.submissions.map((item) => (item.id === sub.id ? updated : item)),
            }
          : prev,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新状态失败');
    } finally {
      setBusySubId(null);
    }
  };

  const handleSaveModNote = async (sub: ModQueueSubmission) => {
    if (busySubId) return;
    const draft = noteDrafts[sub.id] ?? sub.ownerNote ?? '';
    setBusySubId(sub.id);
    try {
      const updated = await patchModQueueSubmissionApi(sub.id, { ownerNote: draft });
      setModDetail((prev) =>
        prev
          ? {
              ...prev,
              submissions: prev.submissions.map((item) => (item.id === sub.id ? updated : item)),
            }
          : prev,
      );
      toast.success('已保存队列主备注');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存备注失败');
    } finally {
      setBusySubId(null);
    }
  };

  const handleEventStatusChange = async (
    postId: string,
    sub: EventReviewSubmission,
    status: EventReviewSubmissionStatus,
  ) => {
    if (busySubId) return;
    setBusySubId(sub.id);
    try {
      const updated = await reviewEventSubmissionApi(postId, sub.id, { status });
      setEventDetail((prev) => {
        if (!prev || prev.postId !== postId) return prev;
        const oldItem = prev.review.submissions.find((item) => item.id === sub.id);
        if (!oldItem) return prev;
        const submissions = prev.review.submissions.map((item) =>
          item.id === sub.id ? updated : item,
        );
        const counts = { ...prev.review.counts };
        if (oldItem.status !== updated.status) {
          counts[oldItem.status] = Math.max(0, (counts[oldItem.status] ?? 0) - 1);
          counts[updated.status] = (counts[updated.status] ?? 0) + 1;
        }
        return {
          ...prev,
          review: { ...prev.review, submissions, counts },
        };
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新审核状态失败');
    } finally {
      setBusySubId(null);
    }
  };

  const handleEventVoteChange = async (
    postId: string,
    sub: EventReviewSubmission,
    vote: EventReviewVote,
  ) => {
    if (busySubId) return;
    setBusySubId(sub.id);
    try {
      const updated = await reviewEventSubmissionApi(postId, sub.id, { vote });
      setEventDetail((prev) =>
        prev && prev.postId === postId
          ? {
              ...prev,
              review: {
                ...prev.review,
                submissions: prev.review.submissions.map((item) =>
                  item.id === sub.id ? updated : item,
                ),
              },
            }
          : prev,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新个人表决失败');
    } finally {
      setBusySubId(null);
    }
  };

  const handleSaveEventNote = async (postId: string, sub: EventReviewSubmission) => {
    if (busySubId) return;
    const draft = noteDrafts[sub.id] ?? sub.reviewNotes?.find(n => n.reviewer.osuId === user?.osu_id)?.note ??
      (user && sub.reviewer?.osuId === user.osu_id ? sub.reviewNote : '');
    setBusySubId(sub.id);
    try {
      const updated = await reviewEventSubmissionApi(postId, sub.id, { reviewNote: draft });
      setEventDetail((prev) =>
        prev && prev.postId === postId
          ? {
              ...prev,
              review: {
                ...prev.review,
                submissions: prev.review.submissions.map((item) =>
                  item.id === sub.id ? updated : item,
                ),
              },
            }
          : prev,
      );
      toast.success('已保存审核意见');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存审核意见失败');
    } finally {
      setBusySubId(null);
    }
  };

  const nextCursor = mounted?.kind === 'mod_queue'
    ? modDetail?.nextCursor ?? null
    : mounted?.kind === 'event_review'
      ? eventDetail?.review.nextCursor ?? null
      : null;

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      searchAutoLoadCountRef.current = 0;
      return;
    }
    if (!mounted || detailLoading || paging || !nextCursor) return;
    if (searchAutoLoadCountRef.current >= MAX_SEARCH_AUTO_LOAD_PAGES) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      searchAutoLoadCountRef.current += 1;
      void loadMoreRef.current().then((result) => {
        if (cancelled) return;
        if (result === 'failed') {
          searchAutoLoadCountRef.current = MAX_SEARCH_AUTO_LOAD_PAGES;
        }
      });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mounted, searchQuery, detailLoading, paging, nextCursor]);

  const filteredModSubs = useMemo(() => {
    const subs = modDetail?.submissions ?? [];
    const byStatus = modFilter === 'all' ? subs : subs.filter((s) => s.status === modFilter);
    return byStatus.filter((s) => matchesQueueSubmissionSearch(s, searchQuery));
  }, [modDetail, modFilter, searchQuery]);

  const filteredEventSubs = useMemo(() => {
    const subs = eventDetail?.review.submissions ?? [];
    const byStatus =
      eventFilter === 'all'
        ? subs
        : eventFilter === 'mine'
          ? subs.filter((s) => s.isMine)
          : subs.filter((s) => s.status === eventFilter);
    return byStatus.filter((s) => matchesQueueSubmissionSearch(s, searchQuery));
  }, [eventDetail, eventFilter, searchQuery]);

  const isOwnModQueue = mounted?.kind === 'mod_queue' &&
    Boolean(user && modDetail && modDetail.queue.owner.osuId === user.osu_id);
  const mainContent = !mounted ? (
      <div className="hsb-eqp" data-testid="editor-queue-panel">
        <div className="hsb-eqp-header">
          <div className="hsb-eqp-title-wrap">
            <div className="hsb-eqp-title">我的可管理队列</div>
          </div>
          <span className="hsb-eqp-live-dot" title="实时热更新已启用" />
          <button
            type="button"
            className="hsb-eqp-icon-btn"
            title="刷新"
            onClick={() => void loadList(false)}
          >
            <RefreshCw size={13} className={listLoading ? 'animate-spin' : ''} />
          </button>
        </div>

        <div className="hsb-eqp-body osu-scroll">
          {!user ? (
            <div className="hsb-eqp-empty">
              登录后可自动识别你的投稿队列与负责审核的活动。
            </div>
          ) : listLoading && !myQueue && manageableEvents.length === 0 ? (
            <div className="hsb-eqp-empty">
              <Loader2 size={16} className="mx-auto mb-2 animate-spin" />
              正在加载队列…
            </div>
          ) : !myQueue && manageableEvents.length === 0 ? (
            <div className="hsb-eqp-empty">
              当前账号暂无可管理的投稿队列或审核活动。
              <br />
              可前往「活动」页创建自己的投稿队列，或从任意公开队列打开谱面。
            </div>
          ) : (
            <>
              {myQueue && (
                <>
                  <div className="hsb-eqp-section-label">我的投稿队列</div>
                  <div
                    className="hsb-eqp-queue-item"
                    onClick={() =>
                      handleSelectTarget({ kind: 'mod_queue', ownerOsuId: myQueue.owner.osuId })
                    }
                  >
                    <div className="hsb-eqp-title-wrap">
                      <div className="hsb-eqp-title">{myQueue.name || `${myQueue.owner.username} 的队列`}</div>
                      <div className="hsb-eqp-subtitle">
                        未读 {myQueue.pendingCount} · 已读 {myQueue.readCount}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`hsb-eqp-toggle-btn ${myQueue.isOpen ? 'is-open' : 'is-closed'}`}
                      disabled={togglingOpen}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleToggleMyQueueOpen();
                      }}
                    >
                      {myQueue.isOpen ? '开放中' : '已关闭'}
                    </button>
                    <ChevronRight size={14} className="text-zinc-500 shrink-0" />
                  </div>
                </>
              )}

              {manageableEvents.length > 0 && (
                <>
                  <div className="hsb-eqp-section-label">我负责审核的活动</div>
                  {manageableEvents.map((ev) => (
                    <div
                      key={ev.postId}
                      className="hsb-eqp-queue-item"
                      onClick={() =>
                        handleSelectTarget({ kind: 'event_review', postId: ev.postId })
                      }
                    >
                      <div className="hsb-eqp-title-wrap">
                        <div className="hsb-eqp-title">{ev.title}</div>
                        <div className="hsb-eqp-subtitle">
                          待审核 {ev.pendingCount} · 总计 {ev.totalCount}
                        </div>
                      </div>
                      <span
                        className={`hsb-eqp-toggle-btn ${ev.isOpen ? 'is-open' : 'is-closed'}`}
                      >
                        {ev.isOpen ? '征集中' : '已截止'}
                      </span>
                      <ChevronRight size={14} className="text-zinc-500 shrink-0" />
                    </div>
                  ))}
                </>
              )}
            </>
          )}
        </div>
      </div>
  ) : (
    <div className="hsb-eqp" data-testid="editor-queue-panel">
      <div className="hsb-eqp-header">
        <button
          type="button"
          className="hsb-eqp-back"
          title="返回队列列表"
          onClick={() => {
            pendingBindRef.current = null;
            restoredCtxRef.current = null;
            lastBeatmapKeyRef.current = null;
            clearEditorQueueContext(accountId);
            setDetachedNote(null);
            setMounted(null);
            setExpandedNoteId(null);
            setSearchQuery('');
            searchAutoLoadCountRef.current = 0;
          }}
        >
          <ArrowLeft size={13} />
        </button>
        <div className="hsb-eqp-title-wrap">
          <div className="hsb-eqp-title">
            {mounted.kind === 'mod_queue'
              ? modDetail?.queue.name || `${modDetail?.queue.owner.username ?? ''} 的队列`
              : eventDetail?.postTitle || '活动投稿'}
          </div>
          <div className="hsb-eqp-subtitle">
            {mounted.kind === 'mod_queue'
              ? `已加载 ${modDetail?.submissions.length ?? 0} 张投稿`
              : `已加载 ${eventDetail?.review.submissions.length ?? 0} 张投稿`}
          </div>
        </div>
        {isOwnModQueue && modDetail && (
          <button
            type="button"
            className={`hsb-eqp-toggle-btn ${modDetail.queue.isOpen ? 'is-open' : 'is-closed'}`}
            disabled={togglingOpen}
            onClick={() => void handleToggleMyQueueOpen()}
          >
            {modDetail.queue.isOpen ? '开放中' : '已关闭'}
          </button>
        )}
        <span className="hsb-eqp-live-dot" title="实时热更新已启用" />
        <button
          type="button"
          className="hsb-eqp-icon-btn"
          title="刷新"
          onClick={() => void loadDetail(mounted, false)}
        >
          <RefreshCw size={13} className={detailLoading ? 'animate-spin' : ''} />
        </button>
      </div>

      <div className="hsb-eqp-toolbar">
        {mounted.kind === 'mod_queue' ? (
          <AppSelect
            className="hsb-eqp-select"
            aria-label="筛选投稿状态"
            value={modFilter}
            onChange={(e) => setModFilter(e.target.value as ModQueueFilter)}
          >
            <option value="all">全部 ({modDetail?.submissions.length ?? 0})</option>
            <option value="unread">
              未读 ({modDetail?.submissions.filter((s) => s.status === 'unread').length ?? 0})
            </option>
            <option value="read">
              已读 ({modDetail?.submissions.filter((s) => s.status === 'read').length ?? 0})
            </option>
          </AppSelect>
        ) : (
          <AppSelect
            className="hsb-eqp-select"
            aria-label="筛选审核状态"
            value={eventFilter}
            onChange={(e) => setEventFilter(e.target.value as EventReviewFilter)}
          >
            <option value="all">全部 ({eventDetail?.review.counts.all ?? 0})</option>
            <option value="pending">待审核 ({eventDetail?.review.counts.pending ?? 0})</option>
            <option value="approved">已通过 ({eventDetail?.review.counts.approved ?? 0})</option>
            <option value="rejected">未通过 ({eventDetail?.review.counts.rejected ?? 0})</option>
            {user && <option value="mine">我的投稿</option>}
          </AppSelect>
        )}
        <div className="hsb-eqp-search-wrap">
          <Search size={13} className="hsb-eqp-search-icon" aria-hidden="true" />
          <input
            type="text"
            className="hsb-eqp-search-input"
            value={searchQuery}
            onChange={(e) => {
              searchAutoLoadCountRef.current = 0;
              setSearchQuery(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchQuery) {
                e.stopPropagation();
                searchAutoLoadCountRef.current = 0;
                setSearchQuery('');
              }
            }}
            placeholder="搜索歌名、用户名或 ID…"
            aria-label="搜索投稿队列"
          />
          {searchQuery && (
            <button
              type="button"
              className="hsb-eqp-search-clear"
              title="清空搜索"
              aria-label="清空搜索"
              onClick={() => setSearchQuery('')}
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      <div className="hsb-eqp-body osu-scroll">
        {detailLoading && !modDetail && !eventDetail ? (
          <div className="hsb-eqp-empty">
            <Loader2 size={16} className="mx-auto mb-2 animate-spin" />
            正在加载投稿列表…
          </div>
        ) : mounted.kind === 'mod_queue' ? (
          filteredModSubs.length === 0 ? (
            <div className="hsb-eqp-empty">
              {searchQuery.trim()
                ? paging
                  ? '正在加载更多投稿以完成搜索…'
                  : '未找到匹配的投稿'
                : '当前筛选下暂无谱面'}
            </div>
          ) : (
            filteredModSubs.map((sub) => {
              const isActive = sub.id === activeSubmissionId;
              const isExpanded = expandedNoteId === sub.id;
              const draft = noteDrafts[sub.id] ?? sub.ownerNote ?? '';
              const titleText = sub.title || sub.oszFilename || '未命名谱面';
              const officialUrl = resolveQueueSubmissionOfficialUrl(sub);
              return (
                <div key={sub.id} className={`hsb-eqp-card ${isActive ? 'is-active' : ''}`}>
                  <div className="hsb-eqp-card-main">
                    {sub.background ? (
                      <img src={sub.background} alt="" className="hsb-eqp-cover" />
                    ) : (
                      <div className="hsb-eqp-cover">
                        <Music2 size={16} />
                      </div>
                    )}
                    <div className="hsb-eqp-card-info">
                      <div className="hsb-eqp-card-title-row">
                        {officialUrl ? (
                          <a
                            href={officialUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hsb-eqp-card-title is-link"
                            title={`${titleText} — 点击打开 osu! 官网谱面`}
                          >
                            {titleText}
                          </a>
                        ) : (
                          <div className="hsb-eqp-card-title" title={titleText}>
                            {titleText}
                          </div>
                        )}
                        <button
                          type="button"
                          className="hsb-eqp-open-btn"
                          title="在编辑器打开"
                          aria-label="在编辑器打开"
                          disabled={loadingSubId === sub.id}
                          onClick={() => void handleLoadModSubmission(sub)}
                        >
                          {loadingSubId === sub.id ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <FilePenLine size={12} />
                          )}
                        </button>
                      </div>
                      <div className="hsb-eqp-card-meta">
                        {[sub.artist, sub.difficulty ? `[${sub.difficulty}]` : null]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </div>
                      <div className="hsb-eqp-card-sub">
                        {!sub.canManage && (
                          <span className={`hsb-eqp-badge is-${sub.status}`}>
                            {sub.status === 'unread' ? '未读' : '已读'}
                          </span>
                        )}
                        <span className="hsb-eqp-card-by">
                          by {sub.submitter.username} · {sub.sourceType === 'osz' ? '.osz' : '链接'}
                        </span>
                        {isActive && <span className="hsb-eqp-badge is-current">当前</span>}
                        {loadingSubId === sub.id && <Loader2 size={12} className="animate-spin shrink-0" />}
                      </div>
                    </div>
                  </div>

                  {sub.canManage && (
                    <div className="hsb-eqp-card-actions">
                      <div className="hsb-eqp-status-compact">
                        <button
                          type="button"
                          className={`hsb-eqp-status-dot is-${sub.status}`}
                          aria-label={`队列状态：${sub.status === 'unread' ? '未读' : '已读'}`}
                          title={`队列状态：${sub.status === 'unread' ? '未读' : '已读'}`}
                        >
                          <span className="hsb-eqp-status-dot-core" aria-hidden="true" />
                        </button>
                        <div className="hsb-eqp-seg" role="group" aria-label="队列状态">
                          <button
                            type="button"
                            className={`hsb-eqp-seg-btn is-unread ${sub.status === 'unread' ? 'is-on' : ''}`}
                            aria-pressed={sub.status === 'unread'}
                            disabled={busySubId === sub.id || sub.status === 'unread'}
                            onClick={() => void handleModStatusChange(sub, 'unread')}
                          >
                            未读
                          </button>
                          <button
                            type="button"
                            className={`hsb-eqp-seg-btn is-read ${sub.status === 'read' ? 'is-on' : ''}`}
                            aria-pressed={sub.status === 'read'}
                            disabled={busySubId === sub.id || sub.status === 'read'}
                            onClick={() => void handleModStatusChange(sub, 'read')}
                          >
                            已读
                          </button>
                        </div>
                      </div>
                      <button
                        type="button"
                        className={`hsb-eqp-icon-btn ${isExpanded ? 'is-on' : ''}`}
                        title="队列备注"
                        aria-label="队列备注"
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedNoteId(isExpanded ? null : sub.id)}
                      >
                        <MessageSquare size={13} />
                      </button>
                    </div>
                  )}

                  {isExpanded && (
                    <div className="hsb-eqp-note-box">
                      {sub.note && (
                        <div className="hsb-eqp-submitter-note">
                          <div className="hsb-eqp-submitter-note-label">投稿附言</div>
                          <div className="hsb-eqp-submitter-note-text">{sub.note}</div>
                        </div>
                      )}
                      {sub.canManage && (
                        <>
                          <EventMarkdownEditor
                            compact
                            rows={3}
                            maxLength={5000}
                            value={draft}
                            placeholder="填写队列主备注（支持 Markdown 与时间轴）…"
                            getCurrentTimeMs={getCurrentTimeMs}
                            getCurrentTimestampText={getCurrentTimestampText}
                            onTimestampClick={onSeekToTime}
                            onChange={(next) =>
                              setNoteDrafts((prev) => ({ ...prev, [sub.id]: next }))
                            }
                          />
                          <div className="flex justify-end">
                            <button
                              type="button"
                              className="hsb-eqp-save-btn"
                              disabled={busySubId === sub.id}
                              onClick={() => void handleSaveModNote(sub)}
                            >
                              保存备注
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )
        ) : filteredEventSubs.length === 0 ? (
          <div className="hsb-eqp-empty">
            {searchQuery.trim()
              ? paging
                ? '正在加载更多投稿以完成搜索…'
                : '未找到匹配的投稿'
              : '当前筛选下暂无谱面'}
          </div>
        ) : (
          filteredEventSubs.map((sub) => {
            const isActive = sub.id === activeSubmissionId;
            const isExpanded = expandedNoteId === sub.id;
            const reviewNotesList =
              sub.reviewNotes && sub.reviewNotes.length > 0
                ? sub.reviewNotes
                : sub.reviewNote && sub.reviewer
                  ? [{ reviewer: sub.reviewer, note: sub.reviewNote, updatedAt: sub.reviewedAt ?? sub.updatedAt }]
                  : [];
            const myNoteRecord =
              user && sub.reviewNotes
                ? sub.reviewNotes.find((n) => n.reviewer.osuId === user.osu_id)
                : undefined;
            const myOwnNote =
              myNoteRecord?.note ??
              (user && sub.reviewer?.osuId === user.osu_id ? sub.reviewNote : '');
            const myVote: EventReviewVote = myNoteRecord?.vote ?? 'comment';
            const canFinalize = sub.canFinalize ?? Boolean(eventDetail?.review.viewer.canFinalize ?? eventDetail?.review.viewer.isAdmin);
            const approveVotes = sub.voteCounts?.approve ?? 0;
            const rejectVotes = sub.voteCounts?.reject ?? 0;
            const draft = noteDrafts[sub.id] ?? myOwnNote;
            const titleText = sub.title || sub.oszFilename || '未命名谱面';
            const officialUrl = resolveQueueSubmissionOfficialUrl(sub);
            return (
              <div key={sub.id} className={`hsb-eqp-card ${isActive ? 'is-active' : ''}`}>
                <div className="hsb-eqp-card-main">
                  {sub.background ? (
                    <img src={sub.background} alt="" className="hsb-eqp-cover" />
                  ) : (
                    <div className="hsb-eqp-cover">
                      <Music2 size={16} />
                    </div>
                  )}
                  <div className="hsb-eqp-card-info">
                    <div className="hsb-eqp-card-title-row">
                      {officialUrl ? (
                        <a
                          href={officialUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hsb-eqp-card-title is-link"
                          title={`${titleText} — 点击打开 osu! 官网谱面`}
                        >
                          {titleText}
                        </a>
                      ) : (
                        <div className="hsb-eqp-card-title" title={titleText}>
                          {titleText}
                        </div>
                      )}
                      <button
                        type="button"
                        className="hsb-eqp-open-btn"
                        title="在编辑器打开"
                        aria-label="在编辑器打开"
                        disabled={loadingSubId === sub.id}
                        onClick={() => void handleLoadEventSubmission(mounted.postId, sub)}
                      >
                        {loadingSubId === sub.id ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <FilePenLine size={12} />
                        )}
                      </button>
                    </div>
                    <div className="hsb-eqp-card-meta">
                      {[sub.artist, sub.difficulty ? `[${sub.difficulty}]` : null]
                        .filter(Boolean)
                        .join(' · ') || '—'}
                    </div>
                    <div className="hsb-eqp-card-sub">
                      {canFinalize ? (
                        <span
                          className="hsb-eqp-vote-pills-inline"
                          title={`审核员表决：通过 ${approveVotes} / 未通过 ${rejectVotes}`}
                        >
                          <span className={`hsb-eqp-vote-chip is-approve ${approveVotes === 0 ? 'is-zero' : ''}`}>
                            ✓ {approveVotes}
                          </span>
                          <span className={`hsb-eqp-vote-chip is-reject ${rejectVotes === 0 ? 'is-zero' : ''}`}>
                            ✕ {rejectVotes}
                          </span>
                        </span>
                      ) : (
                        <>
                          <span className={`hsb-eqp-badge is-${sub.status}`}>
                            {EVENT_STATUS_LABELS[sub.status]}
                          </span>
                          {(approveVotes > 0 || rejectVotes > 0) && (
                            <span className="hsb-eqp-vote-sum">
                              {approveVotes > 0 && <span className="is-approve">✓{approveVotes}</span>}
                              {rejectVotes > 0 && <span className="is-reject">✕{rejectVotes}</span>}
                            </span>
                          )}
                        </>
                      )}
                      <span className="hsb-eqp-card-by">
                        by {sub.submitter.username} · {sub.sourceType === 'osz' ? '.osz' : '链接'}
                      </span>
                      {isActive && <span className="hsb-eqp-badge is-current">当前</span>}
                    </div>
                  </div>
                </div>

                {(canFinalize || sub.canReview) && (
                  <div className="hsb-eqp-card-footer">
                    {canFinalize ? (
                      <>
                        <span className="hsb-eqp-footer-label">终审</span>
                        <div className="hsb-eqp-status-compact">
                          <button
                            type="button"
                            className={`hsb-eqp-status-dot is-${sub.status}`}
                            aria-label={`最终审核状态：${EVENT_STATUS_LABELS[sub.status]}`}
                            title={`终审：${EVENT_STATUS_LABELS[sub.status]}`}
                          >
                            <span className="hsb-eqp-status-dot-core" aria-hidden="true" />
                          </button>
                          <div className="hsb-eqp-vote-pills" role="group" aria-label="最终审核状态">
                            {(['pending', 'approved', 'rejected'] as const).map((st) => (
                              <button
                                key={st}
                                type="button"
                                className={`hsb-eqp-vote-pill-btn is-${st} ${sub.status === st ? 'is-on' : ''}`}
                                aria-pressed={sub.status === st}
                                disabled={busySubId === sub.id || sub.status === st}
                                onClick={() => void handleEventStatusChange(mounted.postId, sub, st)}
                              >
                                {EVENT_STATUS_LABELS[st]}
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    ) : (
                      <>
                        <span className="hsb-eqp-footer-label">表决</span>
                        <div className="hsb-eqp-status-compact">
                          <button
                            type="button"
                            className={`hsb-eqp-status-dot is-vote-${myVote}`}
                            aria-label={`个人表决：${EVENT_VOTE_LABELS[myVote]}`}
                            title={`表决：${EVENT_VOTE_LABELS[myVote]}`}
                          >
                            <span className="hsb-eqp-status-dot-core" aria-hidden="true" />
                          </button>
                          <div className="hsb-eqp-vote-pills" role="group" aria-label="个人表决">
                            {(['comment', 'approve', 'reject'] as const).map((vt) => (
                              <button
                                key={vt}
                                type="button"
                                className={`hsb-eqp-vote-pill-btn is-vote-${vt} ${myVote === vt ? 'is-on' : ''}`}
                                aria-pressed={myVote === vt}
                                disabled={busySubId === sub.id || myVote === vt}
                                onClick={() => void handleEventVoteChange(mounted.postId, sub, vt)}
                              >
                                {EVENT_VOTE_LABELS[vt]}
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    )}
                    {sub.canReview && (
                      <button
                        type="button"
                        className={`hsb-eqp-icon-btn hsb-eqp-footer-note-btn ${isExpanded ? 'is-on' : ''}`}
                        title="审核意见"
                        aria-label="审核意见"
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedNoteId(isExpanded ? null : sub.id)}
                      >
                        <MessageSquare size={13} />
                      </button>
                    )}
                  </div>
                )}

                {isExpanded && (
                  <div className="hsb-eqp-note-box">
                    {sub.note && (
                      <div className="hsb-eqp-submitter-note">
                        <div className="hsb-eqp-submitter-note-label">投稿附言</div>
                        <div className="hsb-eqp-submitter-note-text">{sub.note}</div>
                      </div>
                    )}
                    {reviewNotesList.length > 0 && (
                      <>
                        <div className="hsb-eqp-block-label">评审记录 ({reviewNotesList.length})</div>
                        <div className="hsb-eqp-reviewer-notes">
                        {reviewNotesList.map((item) => {
                          const k = `${sub.id}:${item.reviewer.osuId}`;
                          const hasBody = item.note.trim().length > 0;
                          const open = hasBody && Boolean(expandedEditorReviewerNotes[k]);
                          const vt: EventReviewVote = item.vote ?? 'comment';
                          return (
                            <div key={k} className="hsb-eqp-reviewer-note-item">
                              <button
                                type="button"
                                className="hsb-eqp-reviewer-note-head"
                                disabled={!hasBody}
                                onClick={() =>
                                  hasBody &&
                                  setExpandedEditorReviewerNotes((prev) => ({ ...prev, [k]: !prev[k] }))
                                }
                              >
                                {hasBody ? (
                                  open ? <ChevronDown size={12} /> : <ChevronRight size={12} />
                                ) : (
                                  <span className="w-3 shrink-0" />
                                )}
                                {item.reviewer.avatar && (
                                  <img src={item.reviewer.avatar} alt="" className="hsb-eqp-reviewer-avatar" />
                                )}
                                <span className="truncate">{item.reviewer.username}</span>
                                {Boolean(user && item.reviewer.osuId === user.osu_id) && (
                                  <span className="hsb-eqp-me-pill">我</span>
                                )}
                                <span className={`hsb-eqp-vote-pill is-${vt}`}>
                                  {EVENT_VOTE_LABELS[vt]}
                                </span>
                              </button>
                              {open && (
                                <div className="hsb-eqp-reviewer-note-body">
                                  <EventMarkdownBody content={item.note} onTimestampClick={onSeekToTime} />
                                </div>
                              )}
                            </div>
                          );
                        })}
                        </div>
                      </>
                    )}
                    {sub.canReview && (
                      <>
                        <div className="hsb-eqp-editor-shell">
                          <div
                            className="hsb-eqp-editor-grip"
                            onPointerDown={(e) => startInlineDragToDetach(e, 'event_review', sub.id, mounted.postId)}
                            title="按住拖出为独立悬浮窗"
                            aria-label="按住拖出为独立悬浮窗"
                          >
                            <GripVertical size={13} />
                          </div>
                          <EventMarkdownEditor
                            compact
                            rows={3}
                            maxLength={5000}
                            value={draft}
                            placeholder="填写我的审核意见（支持 Markdown 与时间轴）…"
                            getCurrentTimeMs={getCurrentTimeMs}
                            getCurrentTimestampText={getCurrentTimestampText}
                            onTimestampClick={onSeekToTime}
                            onChange={(next) =>
                              setNoteDrafts((prev) => ({ ...prev, [sub.id]: next }))
                            }
                          />
                        </div>
                        <div className="flex justify-end">
                          <button
                            type="button"
                            className="hsb-eqp-save-btn"
                            disabled={busySubId === sub.id}
                            onClick={() => void handleSaveEventNote(mounted.postId, sub)}
                          >
                            保存意见
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
        {(modDetail?.nextCursor || eventDetail?.review.nextCursor) && (
          <button
            type="button"
            className="hsb-eqp-load-more-btn"
            disabled={paging}
            onClick={() => void loadMore()}
          >
            加载更多投稿
          </button>
        )}
      </div>
    </div>
  );
  return (
    <>
      {mainContent}
      {reviewPanelOpen &&
        reviewPanelHost &&
        createPortal(
          (() => {
            if (detailLoading) return <div className="hsb-eqp-docked-review-empty">正在加载审图意见…</div>;
            const targetId = reviewTargetSubId ?? activeSubmissionId;
            const eventSub =
              mounted?.kind === 'event_review' && targetId
                ? (eventDetail?.review.submissions.find((s) => s.id === targetId) ?? null)
                : null;
            if (!mounted || mounted.kind !== 'event_review' || !eventSub) {
              return (
                <div className="hsb-eqp-docked-review osu-scroll">
                  <div className="hsb-eqp-docked-review-empty">
                    <MessageSquare size={22} className="mx-auto mb-2 opacity-50" />
                    <div>当前谱面不在活动审图队列中</div>
                    <div className="mt-1 text-[11px] text-zinc-500">
                      仅活动审图谱面支持审图意见面板
                    </div>
                  </div>
                </div>
              );
            }
            const targetSub = eventSub;
            const isMod = false;
            const modSub = null as ModQueueSubmission | null;
            const titleText = targetSub.title || targetSub.oszFilename || '未命名谱面';
            const eventReviewNotes =
              eventSub && eventSub.reviewNotes && eventSub.reviewNotes.length > 0
                ? eventSub.reviewNotes
                : eventSub && eventSub.reviewNote && eventSub.reviewer
                  ? [{ reviewer: eventSub.reviewer, note: eventSub.reviewNote, updatedAt: eventSub.reviewedAt ?? eventSub.updatedAt }]
                  : [];
            const myEventNote =
              eventSub && user && eventSub.reviewNotes
                ? (eventSub.reviewNotes.find((n) => n.reviewer.osuId === user.osu_id)?.note ?? '')
                : eventSub && user && eventSub.reviewer?.osuId === user.osu_id
                  ? eventSub.reviewNote
                  : '';
            const myEventVote: EventReviewVote =
              (eventSub && user && eventSub.reviewNotes
                ? eventSub.reviewNotes.find((n) => n.reviewer.osuId === user.osu_id)?.vote
                : undefined) ?? 'comment';
            const canFinalizeEvent = Boolean(
              eventSub && (eventSub.canFinalize ?? eventDetail?.review.viewer.canFinalize ?? eventDetail?.review.viewer.isAdmin),
            );
            const draft = isMod
              ? (noteDrafts[targetSub.id] ?? modSub?.ownerNote ?? '')
              : (noteDrafts[targetSub.id] ?? myEventNote);
            const canEdit = isMod ? Boolean(modSub?.canManage) : Boolean(eventSub?.canReview);
            const postId = mounted.kind === 'event_review' ? mounted.postId : undefined;
            const approveVotes = eventSub?.voteCounts?.approve ?? 0;
            const rejectVotes = eventSub?.voteCounts?.reject ?? 0;
            return (
              <div className="hsb-eqp-docked-review osu-scroll" onKeyDown={(e) => e.stopPropagation()}>
                <div className="hsb-eqp-review-inner">
                <div className="hsb-eqp-docked-review-head">
                  <span className="hsb-eqp-docked-review-title">{titleText}</span>
                  {eventSub && (
                    canFinalizeEvent ? (
                      <span
                        className="hsb-eqp-vote-pills-inline"
                        title={`审核员表决：通过 ${approveVotes} / 未通过 ${rejectVotes}`}
                      >
                        <span className={`hsb-eqp-vote-chip is-approve ${approveVotes === 0 ? 'is-zero' : ''}`}>
                          ✓ {approveVotes}
                        </span>
                        <span className={`hsb-eqp-vote-chip is-reject ${rejectVotes === 0 ? 'is-zero' : ''}`}>
                          ✕ {rejectVotes}
                        </span>
                      </span>
                    ) : (
                      <>
                        <span className={`hsb-eqp-badge is-${eventSub.status}`}>
                          {EVENT_STATUS_LABELS[eventSub.status]}
                        </span>
                        {(approveVotes > 0 || rejectVotes > 0) && (
                          <span className="hsb-eqp-vote-sum">
                            {approveVotes > 0 && <span className="is-approve">✓{approveVotes}</span>}
                            {rejectVotes > 0 && <span className="is-reject">✕{rejectVotes}</span>}
                          </span>
                        )}
                      </>
                    )
                  )}
                </div>
                {targetSub.note && (
                  <div className="hsb-eqp-submitter-note">
                    <div className="hsb-eqp-submitter-note-label">投稿附言</div>
                    <div className="hsb-eqp-submitter-note-text">{targetSub.note}</div>
                  </div>
                )}
                {!isMod && eventReviewNotes.length > 0 && (
                  <>
                    <div className="hsb-eqp-block-label">评审记录 ({eventReviewNotes.length})</div>
                    <div className="hsb-eqp-reviewer-notes">
                      {eventReviewNotes.map((item) => {
                        const k = `dock:${targetSub.id}:${item.reviewer.osuId}`;
                        const hasBody = item.note.trim().length > 0;
                        const open = hasBody && Boolean(expandedEditorReviewerNotes[k]);
                        const vt: EventReviewVote = item.vote ?? 'comment';
                        return (
                          <div key={k} className="hsb-eqp-reviewer-note-item">
                            <button
                              type="button"
                              className="hsb-eqp-reviewer-note-head"
                              disabled={!hasBody}
                              onClick={() =>
                                hasBody &&
                                setExpandedEditorReviewerNotes((prev) => ({ ...prev, [k]: !prev[k] }))
                              }
                            >
                              {hasBody ? (
                                open ? <ChevronDown size={12} /> : <ChevronRight size={12} />
                              ) : (
                                <span className="w-3 shrink-0" />
                              )}
                              {item.reviewer.avatar && (
                                <img src={item.reviewer.avatar} alt="" className="hsb-eqp-reviewer-avatar" />
                              )}
                              <span className="truncate">{item.reviewer.username}</span>
                              {Boolean(user && item.reviewer.osuId === user.osu_id) && (
                                <span className="hsb-eqp-me-pill">我</span>
                              )}
                              <span className={`hsb-eqp-vote-pill is-${vt}`}>
                                {EVENT_VOTE_LABELS[vt]}
                              </span>
                            </button>
                            {open && (
                              <div className="hsb-eqp-reviewer-note-body">
                                <EventMarkdownBody content={item.note} onTimestampClick={onSeekToTime} />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
                {(canEdit || (!isMod && eventSub && postId && (eventSub.canReview || canFinalizeEvent))) && (
                  <div className="hsb-eqp-my-review-box">
                    {!isMod && eventSub && postId && !canFinalizeEvent && eventSub.canReview && (
                      <div className="hsb-eqp-float-ctrl-row">
                        <span className="hsb-eqp-float-ctrl-label">我的表决</span>
                        <div className="hsb-eqp-seg" role="group" aria-label="个人表决">
                          {(['comment', 'approve', 'reject'] as const).map((vt) => (
                            <button
                              key={vt}
                              type="button"
                              className={`hsb-eqp-seg-btn is-vote-${vt} ${myEventVote === vt ? 'is-on' : ''}`}
                              aria-pressed={myEventVote === vt}
                              disabled={busySubId === eventSub.id || myEventVote === vt}
                              onClick={() => void handleEventVoteChange(postId, eventSub, vt)}
                            >
                              {EVENT_VOTE_LABELS[vt]}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {!isMod && eventSub && postId && canFinalizeEvent && (
                      <div className="hsb-eqp-float-ctrl-row">
                        <span className="hsb-eqp-float-ctrl-label">最终状态</span>
                        <div className="hsb-eqp-seg is-compact" role="group" aria-label="最终审核状态">
                          {(['pending', 'approved', 'rejected'] as const).map((st) => (
                            <button
                              key={st}
                              type="button"
                              className={`hsb-eqp-seg-btn is-${st} ${eventSub.status === st ? 'is-on' : ''}`}
                              aria-pressed={eventSub.status === st}
                              disabled={busySubId === eventSub.id || eventSub.status === st}
                              onClick={() => void handleEventStatusChange(postId, eventSub, st)}
                            >
                              {EVENT_STATUS_LABELS[st]}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {canEdit && (
                      <>
                        <EventMarkdownEditor
                          compact
                          rows={4}
                          maxLength={5000}
                          value={draft}
                          placeholder={isMod ? '填写队列主备注（支持 Markdown 与时间轴）…' : '填写我的审核意见（支持 Markdown 与时间轴）…'}
                          getCurrentTimeMs={getCurrentTimeMs}
                          getCurrentTimestampText={getCurrentTimestampText}
                          onTimestampClick={onSeekToTime}
                          onChange={(next) =>
                            setNoteDrafts((prev) => ({ ...prev, [targetSub.id]: next }))
                          }
                        />
                        <div className="flex justify-end">
                          <button
                            type="button"
                            className="hsb-eqp-save-btn"
                            disabled={busySubId === targetSub.id}
                            onClick={() =>
                              isMod && modSub
                                ? void handleSaveModNote(modSub)
                                : eventSub && postId
                                  ? void handleSaveEventNote(postId, eventSub)
                                  : undefined
                            }
                          >
                            {isMod ? '保存备注' : '保存意见'}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
                </div>
              </div>
            );
          })(),
          reviewPanelHost,
        )}

      {detachedNote &&
        typeof document !== 'undefined' &&
        createPortal(
          (() => {
            const isMod = detachedNote.kind === 'mod_queue';
            const modSub = isMod ? modDetail?.submissions.find((s) => s.id === detachedNote.subId) : undefined;
            const eventSub = !isMod ? eventDetail?.review.submissions.find((s) => s.id === detachedNote.subId) : undefined;
            const targetSub = modSub ?? eventSub;
            if (!targetSub) return null;
            const titleText = targetSub.title || targetSub.oszFilename || '未命名谱面';
            const eventReviewNotes =
              eventSub && eventSub.reviewNotes && eventSub.reviewNotes.length > 0
                ? eventSub.reviewNotes
                : eventSub && eventSub.reviewNote && eventSub.reviewer
                  ? [{ reviewer: eventSub.reviewer, note: eventSub.reviewNote, updatedAt: eventSub.reviewedAt ?? eventSub.updatedAt }]
                  : [];
            const myEventNote =
              eventSub && user && eventSub.reviewNotes
                ? (eventSub.reviewNotes.find((n) => n.reviewer.osuId === user.osu_id)?.note ?? '')
                : eventSub && user && eventSub.reviewer?.osuId === user.osu_id
                  ? eventSub.reviewNote
                  : '';
            const myEventVote: EventReviewVote =
              (eventSub && user && eventSub.reviewNotes
                ? eventSub.reviewNotes.find((n) => n.reviewer.osuId === user.osu_id)?.vote
                : undefined) ?? 'comment';
            const canFinalizeEvent = Boolean(
              eventSub && (eventSub.canFinalize ?? eventDetail?.review.viewer.canFinalize ?? eventDetail?.review.viewer.isAdmin),
            );
            const draft = isMod
              ? (noteDrafts[targetSub.id] ?? modSub?.ownerNote ?? '')
              : (noteDrafts[targetSub.id] ?? myEventNote);
            const canEdit = isMod ? Boolean(modSub?.canManage) : Boolean(eventSub?.canReview);
            return (
              <div
                ref={floatingNoteRef}
                className="hsb-eqp-floating-note"
                style={{ left: `${detachedNote.x}px`, top: `${detachedNote.y}px` }}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <div className="hsb-eqp-floating-head" onPointerDown={startFloatingHeaderDrag}>
                  <GripHorizontal size={14} className="shrink-0 text-zinc-400" />
                  <span className="hsb-eqp-floating-tag">{isMod ? '队列备注' : '审图意见'}</span>
                  <span className="hsb-eqp-floating-title">{titleText}</span>
                  <button
                    type="button"
                    className="hsb-eqp-icon-btn"
                    title="收回侧栏"
                    onClick={() => {
                      setExpandedNoteId(targetSub.id);
                      setDetachedNote(null);
                    }}
                  >
                    <Minimize2 size={13} />
                  </button>
                  <button
                    type="button"
                    className="hsb-eqp-icon-btn"
                    title="关闭"
                    onClick={() => setDetachedNote(null)}
                  >
                    <X size={13} />
                  </button>
                </div>
                <div className="hsb-eqp-floating-body osu-scroll">
                  <div className="hsb-eqp-review-inner">
                  {targetSub.note && (
                    <div className="hsb-eqp-submitter-note">
                      <div className="hsb-eqp-submitter-note-label">投稿附言</div>
                      <div className="hsb-eqp-submitter-note-text">{targetSub.note}</div>
                    </div>
                  )}
                  {!isMod && eventReviewNotes.length > 0 && (
                    <>
                      <div className="hsb-eqp-block-label">评审记录 ({eventReviewNotes.length})</div>
                      <div className="hsb-eqp-reviewer-notes">
                      {eventReviewNotes.map((item) => {
                        const k = `float:${targetSub.id}:${item.reviewer.osuId}`;
                        const hasBody = item.note.trim().length > 0;
                        const open = hasBody && Boolean(expandedEditorReviewerNotes[k]);
                        const vt: EventReviewVote = item.vote ?? 'comment';
                        return (
                          <div key={k} className="hsb-eqp-reviewer-note-item">
                            <button
                              type="button"
                              className="hsb-eqp-reviewer-note-head"
                              disabled={!hasBody}
                              onClick={() =>
                                hasBody &&
                                setExpandedEditorReviewerNotes((prev) => ({ ...prev, [k]: !prev[k] }))
                              }
                            >
                              {hasBody ? (
                                open ? <ChevronDown size={12} /> : <ChevronRight size={12} />
                              ) : (
                                <span className="w-3 shrink-0" />
                              )}
                              {item.reviewer.avatar && (
                                <img src={item.reviewer.avatar} alt="" className="hsb-eqp-reviewer-avatar" />
                              )}
                              <span className="truncate">{item.reviewer.username}</span>
                              {Boolean(user && item.reviewer.osuId === user.osu_id) && (
                                <span className="hsb-eqp-me-pill">我</span>
                              )}
                              <span className={`hsb-eqp-vote-pill is-${vt}`}>
                                {EVENT_VOTE_LABELS[vt]}
                              </span>
                            </button>
                            {open && (
                              <div className="hsb-eqp-reviewer-note-body">
                                <EventMarkdownBody content={item.note} onTimestampClick={onSeekToTime} />
                              </div>
                            )}
                          </div>
                        );
                      })}
                      </div>
                    </>
                  )}
                  {(canEdit || (!isMod && eventSub && detachedNote.postId && (eventSub.canReview || canFinalizeEvent))) && (
                    <div className="hsb-eqp-my-review-box">
                      {!isMod && eventSub && detachedNote.postId && !canFinalizeEvent && eventSub.canReview && (
                        <div className="hsb-eqp-float-ctrl-row">
                          <span className="hsb-eqp-float-ctrl-label">我的表决</span>
                          <div className="hsb-eqp-seg" role="group" aria-label="个人表决">
                            {(['comment', 'approve', 'reject'] as const).map((vt) => (
                              <button
                                key={vt}
                                type="button"
                                className={`hsb-eqp-seg-btn is-vote-${vt} ${myEventVote === vt ? 'is-on' : ''}`}
                                aria-pressed={myEventVote === vt}
                                disabled={busySubId === eventSub.id || myEventVote === vt}
                                onClick={() => void handleEventVoteChange(detachedNote.postId!, eventSub, vt)}
                              >
                                {EVENT_VOTE_LABELS[vt]}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {!isMod && eventSub && detachedNote.postId && canFinalizeEvent && (
                        <div className="hsb-eqp-float-ctrl-row">
                          <span className="hsb-eqp-float-ctrl-label">最终状态</span>
                          <div className="hsb-eqp-seg is-compact" role="group" aria-label="最终审核状态">
                            {(['pending', 'approved', 'rejected'] as const).map((st) => (
                              <button
                                key={st}
                                type="button"
                                className={`hsb-eqp-seg-btn is-${st} ${eventSub.status === st ? 'is-on' : ''}`}
                                aria-pressed={eventSub.status === st}
                                disabled={busySubId === eventSub.id || eventSub.status === st}
                                onClick={() => void handleEventStatusChange(detachedNote.postId!, eventSub, st)}
                              >
                                {EVENT_STATUS_LABELS[st]}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {canEdit && (
                        <>
                          <EventMarkdownEditor
                            compact
                            rows={4}
                            maxLength={5000}
                            value={draft}
                            placeholder={isMod ? '填写队列主备注（支持 Markdown 与时间轴）…' : '填写我的审核意见（支持 Markdown 与时间轴）…'}
                            getCurrentTimeMs={getCurrentTimeMs}
                            getCurrentTimestampText={getCurrentTimestampText}
                            onTimestampClick={onSeekToTime}
                            onChange={(next) =>
                              setNoteDrafts((prev) => ({ ...prev, [targetSub.id]: next }))
                            }
                          />
                          <div className="flex justify-end">
                            <button
                              type="button"
                              className="hsb-eqp-save-btn"
                              disabled={busySubId === targetSub.id}
                              onClick={() =>
                                isMod && modSub
                                  ? void handleSaveModNote(modSub)
                                  : eventSub && detachedNote.postId
                                    ? void handleSaveEventNote(detachedNote.postId, eventSub)
                                    : undefined
                              }
                            >
                              {isMod ? '保存备注' : '保存意见'}
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                  </div>
                </div>
              </div>
            );
          })(),
          document.body,
        )}
    </>
  );
}
