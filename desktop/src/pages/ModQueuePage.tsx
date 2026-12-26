import { confirmDialog, HsbSwitch, Pagination } from '@/components/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  FileArchive,
  FilePenLine,
  Link2,
  ListMusic,
  Loader2,
  Lock,
  LogIn,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import TopBar from '@/components/TopBar';
import EventFeedSection from '@/components/events/EventFeedSection';
import EventMarkdownBody from '@/components/events/EventMarkdownBody';
import EventMarkdownEditor from '@/components/events/EventMarkdownEditor';
import { useStore } from '@/store';
import { apiSessionVersion } from '@/lib/api';
import { useActivePageRefresh } from '@/lib/siteEvents';
import { getPublicSiteOrigin } from '@/lib/desktopBridge';
import { createLatestRequest } from '@/lib/latestRequest';
import { loginUrlFor } from '@/lib/route';
import { usePageReady } from '@/lib/pageTransition';
import {
  beatmapPreviewId,
  stopBeatmapPreview,
  subscribeBeatmapPreview,
  toggleBeatmapPreview,
} from '@/lib/beatmapPreview';
import { queueBeatmapEditorIntent, queueBeatmapOszEditorIntent } from '@/lib/beatmapLinkIntent';
import {
  MOD_QUEUE_OSZ_MAX_BYTES,
  deleteModQueueSubmissionApi,
  fetchModQueueByUserApi, appendUniqueItems,
  fetchModQueuesApi,
  fetchMyModQueueApi,
  modQueueSubmissionOszUrl,
  patchModQueueSubmissionApi,
  saveMyModQueueApi,
  submitModQueueLinkApi,
  submitModQueueOszApi,
  type ModQueueDetailResponse,
  type ModQueueSubmission,
  type ModQueueSummary,
} from '@/lib/modQueueApi';
import type { BeatmapRecommendation } from '@/types';
import './ModQueuePage.css';

function toPreviewRec(sub: ModQueueSubmission): BeatmapRecommendation {
  return {
    id: 0,
    user_id: sub.queueUserId,
    beatmapset_id: sub.beatmapsetId ?? 0,
    beatmap_id: sub.beatmapId,
    title: sub.title,
    artist: sub.artist,
    mapper: sub.mapper,
    difficulty: sub.difficulty,
    background: sub.background,
    preview_url: sub.previewUrl,
    bpm: sub.bpm,
    stars: sub.stars,
    osu_url: sub.osuUrl ?? '',
    created_at: new Date(sub.createdAt).toISOString(),
  };
}

const CAP_PRESETS = [5, 10, 20, 50];

function formatRelTime(ts: number): string {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
}

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '-';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatRemainingDays(expiresAt: number | null): string | null {
  if (!expiresAt) return null;
  const diff = expiresAt - Date.now();
  if (diff <= 0) return '已过期';
  const days = Math.ceil(diff / (24 * 60 * 60 * 1000));
  return `剩余 ${days} 天`;
}

interface QueueData {
  myQueueState: { userId: number | null; queue: ModQueueSummary | null; loaded: boolean };
  dirQueues: ModQueueSummary[];
  detailState: { osuId: number; data: ModQueueDetailResponse | null; error: string | null } | null;
}

export default function ModQueuePage(props: { osuId?: number | null } = {}) {
  const viewerKey = useStore(s => `${apiSessionVersion()}/${s.user ? `${s.user.id}/${s.user.role}/${s.user.status}` : 'guest'}`);
  return <ModQueueForViewer key={viewerKey} {...props} />;
}

function ModQueueForViewer({ osuId }: { osuId?: number | null }) {
  const user = useStore((s) => s.user);
  const view = useStore((s) => s.view);
  const storeModQueueOsuId = useStore((s) => s.modQueueOsuId);
  const modQueueTab = useStore((s) => s.modQueueTab);
  const eventPostId = useStore((s) => s.eventPostId);
  const openModQueue = useStore((s) => s.openModQueue);
  const openEventPost = useStore((s) => s.openEventPost);
  const setRoute = useStore((s) => s.setRoute);
  const targetOsuId = osuId !== undefined ? osuId : storeModQueueOsuId;
  const hubScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (targetOsuId === null) {
      hubScrollRef.current?.scrollTo({ top: 0 });
    }
  }, [modQueueTab, eventPostId, targetOsuId]);

  // Audio preview subscription
  const [, setPreviewTick] = useState(0);
  useEffect(() => {
    const unsub = subscribeBeatmapPreview(() => setPreviewTick((n) => n + 1));
    return () => {
      unsub();
      stopBeatmapPreview();
    };
  }, []);

  // A status response must reconcile all three views against the same current submission.
  const [{ myQueueState, dirQueues, detailState }, setQueueData] = useState<QueueData>({
    myQueueState: { userId: null, queue: null, loaded: false },
    dirQueues: [],
    detailState: null,
  });

  const myQueue = user && myQueueState.userId === user.id ? myQueueState.queue : null;
  const myQueueLoaded = !user || (myQueueState.userId === user.id && myQueueState.loaded);
  const setMyQueue = useCallback(
    (q: ModQueueSummary | null) => {
      setQueueData(prev => ({ ...prev, myQueueState: { userId: user?.id ?? null, queue: q, loaded: true } }));
    },
    [user?.id],
  );

  const myQueueRequest = useRef(createLatestRequest());
  const loadMyQueue = useCallback(async () => {
    if (!user) return;
    const result = await myQueueRequest.current.run(signal => fetchMyModQueueApi(signal));
    if (result.current) setMyQueue(result.value);
  }, [user, setMyQueue]);

  useEffect(() => {
    const request = myQueueRequest.current;
    void loadMyQueue().catch(() => setMyQueue(null));
    return () => request.cancel();
  }, [loadMyQueue, setMyQueue]);

  // Directory state
  const [dirLoading, setDirLoading] = useState(false);
  const [dirReady, setDirReady] = useState(false);
  const [dirRevision, setDirRevision] = useState(0);
  const [dirQuery, setDirQuery] = useState('');
  const [dirStatusFilter, setDirStatusFilter] = useState<'all' | 'open'>('all');
  const [eventReady, setEventReady] = useState(false);

  const dirLatestRef = useRef(createLatestRequest());
  const detailLatestRef = useRef(createLatestRequest());
  const loadedDirKeyRef = useRef<string | null>(null);
  const pagingRequest = useRef(createLatestRequest());

  useEffect(() => {
    const dirReq = dirLatestRef.current;
    const detailReq = detailLatestRef.current;
    return () => {
      dirReq.cancel();
      detailReq.cancel();
    };
  }, []);

  const loadDirectory = useCallback(async (q: string, status: 'all' | 'open', silent = false) => {
    if (!silent) setDirLoading(true);
    try {
      const result = await dirLatestRef.current.run(signal =>
        fetchModQueuesApi({ q, status, limit: 60, offset: 0, signal }),
      );
      if (!result.current) return;
      const res = result.value;
      loadedDirKeyRef.current = `${q}\0${status}`;
      setQueueData(prev => ({ ...prev, dirQueues: res.queues }));
      setDirLoading(false);
      setDirReady(true);
    } catch (e) {
      if (!silent) toast.error(e instanceof Error ? e.message : '加载队列列表失败');
      setDirLoading(false);
      setDirReady(true);
    }
  }, []);

  useEffect(() => {
    if (targetOsuId != null) return;
    const key = `${dirQuery}\0${dirStatusFilter}`;
    if (dirReady && loadedDirKeyRef.current === key) {
      const request = dirLatestRef.current;
      return () => request.cancel();
    }
    const timer = window.setTimeout(() => {
      void loadDirectory(dirQuery, dirStatusFilter);
    }, dirQuery ? 220 : 0);
    const request = dirLatestRef.current;
    return () => { window.clearTimeout(timer); request.cancel(); };
  }, [targetOsuId, dirQuery, dirStatusFilter, dirReady, dirRevision, loadDirectory]);

  // Queue Detail state (keyed by osuId to avoid stale flashes on switch or initial render)
  const [detailRefreshing, setDetailRefreshing] = useState(false);
  const [detailTargetTracker, setDetailTargetTracker] = useState<number | null>(targetOsuId ?? null);
  const [activeTab, setActiveTab] = useState<'unread' | 'read'>('unread');
  const [subQuery, setSubQuery] = useState('');
  const [selectedSubId, setSelectedSubId] = useState<string | null>(null);
  const [failedCovers, setFailedCovers] = useState<{ scope: unknown; urls: ReadonlySet<string> }>(() => ({
    scope: null,
    urls: new Set(),
  }));
  const [savingNote, setSavingNote] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  if (detailTargetTracker !== (targetOsuId ?? null)) {
    setDetailTargetTracker(targetOsuId ?? null);
    setQueueData(prev => ({ ...prev, detailState: null }));
    setActiveTab('unread');
    setSubQuery('');
    setSelectedSubId(null);
    setDetailRefreshing(false);
  }

  const currentDetail = targetOsuId != null && detailState?.osuId === targetOsuId ? detailState : null;
  const detail = currentDetail?.data ?? null;
  const detailError = currentDetail?.error ?? null;
  const detailLoading = targetOsuId != null && (currentDetail === null || detailRefreshing);

  const setDetail = useCallback(
    (updater: (prev: ModQueueDetailResponse | null) => ModQueueDetailResponse | null) => {
      if (targetOsuId == null) return;
      setQueueData(prev => {
        const current = prev.detailState;
        if (current?.osuId !== targetOsuId) return prev;
        return { ...prev, detailState: { ...current, data: updater(current.data) } };
      });
    },
    [targetOsuId],
  );

  const [paging, setPaging] = useState(false);
  async function loadMore() {
    if (!detail?.nextCursor || paging) return;
    setPaging(true);
    try {
      const cursor = detail.nextCursor;
      const result = await pagingRequest.current.run(signal => fetchModQueueByUserApi(detail.queue.owner.osuId, cursor, signal));
      if (!result.current) return;
      const page = result.value;
      setDetail(old => old === detail ? { ...page, submissions:
        page.listHidden !== detail.listHidden || page.viewerRole !== detail.viewerRole ? page.submissions :
          appendUniqueItems(detail.submissions, page.submissions) } : old);
    } catch (e) { toast.error(e instanceof Error ? e.message : '加载下一页失败'); }
    setPaging(false);
  }

  const loadDetail = useCallback(async (id: number, silent = false) => {
    if (!silent) setDetailRefreshing(true);
    try {
      const result = await detailLatestRef.current.run(signal => fetchModQueueByUserApi(id, undefined, signal));
      if (!result.current) return;
      setQueueData(prev => ({ ...prev, detailState: { osuId: id, data: result.value, error: null } }));
      setDetailRefreshing(false);
    } catch (e) {
      const denied = [401, 403, 404].includes((e as { status?: number })?.status ?? 0);
      setQueueData(prev => {
        if (silent && !denied && prev.detailState?.osuId === id && prev.detailState.data) return prev;
        return { ...prev, detailState: {
          osuId: id, data: null, error: e instanceof Error ? e.message : '加载队列详情失败',
        } };
      });
      setDetailRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (targetOsuId == null) return;
    const req = detailLatestRef.current;
    const pages = pagingRequest.current;
    setPaging(false);
    void loadDetail(targetOsuId);
    return () => { req.cancel(); pages.cancel(); };
  }, [targetOsuId, loadDetail]);

  usePageReady(targetOsuId == null ? (modQueueTab === 'events' ? eventReady : dirReady) : currentDetail !== null);

  useActivePageRefresh({
    active: view === 'modqueue',
    backgroundRefresh: true,
    scopes: ['mod_queues'],
    onRefresh: async () => {
      loadedDirKeyRef.current = null;
      void loadMyQueue().catch(() => { /* keep existing */ });
      if (targetOsuId == null) {
        await loadDirectory(dirQuery, dirStatusFilter, true);
      } else {
        await loadDetail(targetOsuId, true);
      }
    },
  });

  // Settings Modal state
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [formName, setFormName] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formIsOpen, setFormIsOpen] = useState(true);
  const [formIsListed, setFormIsListed] = useState(true);
  const [formPublic, setFormPublic] = useState(true);
  const [formMaxPending, setFormMaxPending] = useState(50);
  const [savingSettings, setSavingSettings] = useState(false);
  const settingsPending = useRef(false);

  // Patch mounted summaries immediately. Recheck filtering and ordering on return to the hall.
  const invalidateSummaries = (queue: ModQueueSummary) => {
    dirLatestRef.current.cancel();
    setDirLoading(false);
    // Invalidate even when the first directory request has not reached ready yet.
    setDirRevision(revision => revision + 1);
    loadedDirKeyRef.current = null;
    setDirReady(false);
    if (queue.owner.osuId === user?.osu_id) myQueueRequest.current.cancel();
  };

  const withSummaries = (prev: QueueData, queue: ModQueueSummary, update: (row: ModQueueSummary) => ModQueueSummary): QueueData => {
    const rows = prev.dirQueues.flatMap(row => {
      if (row.owner.osuId !== queue.owner.osuId) return [row];
      const next = update(row);
      if (!next.isListed || (dirStatusFilter === 'open' && !next.isOpen)) return [];
      return [next];
    });
    const mine = prev.myQueueState;
    return {
      ...prev,
      dirQueues: rows,
      myQueueState: queue.owner.osuId === user?.osu_id ? {
        userId: user.id,
        queue: update(mine.userId === user.id && mine.queue ? mine.queue : queue),
        loaded: true,
      } : mine,
    };
  };

  const syncSummary = (queue: ModQueueSummary, update: (row: ModQueueSummary) => ModQueueSummary = () => queue) => {
    invalidateSummaries(queue);
    setQueueData(prev => withSummaries(prev, queue, update));
  };

  const openSettingsModal = () => {
    if (!user) {
      triggerLogin();
      return;
    }
    const base = myQueue ?? (detail?.viewerRole === 'owner' ? detail.queue : null);
    setFormName(base?.name || `${user.username} 的 Mod Queue`);
    setFormDesc(base?.description ?? '');
    setFormIsOpen(base ? base.isOpen : true);
    setFormIsListed(base ? base.isListed : true);
    setFormPublic(base ? base.submissionsPublic : true);
    setFormMaxPending(base?.maxPending ?? 50);
    setSettingsOpen(true);
  };

  const handleSaveSettings = async () => {
    if (settingsPending.current) return;
    settingsPending.current = true;
    setSavingSettings(true);
    try {
      const saved = await saveMyModQueueApi({
        name: formName.trim(),
        description: formDesc.trim(),
        isOpen: formIsOpen,
        isListed: formIsListed,
        submissionsPublic: formPublic,
        maxPending: Math.min(50, Math.max(1, Math.round(formMaxPending) || 50)),
      });
      syncSummary(saved);
      setSettingsOpen(false);
      toast.success('Mod Queue 设置已保存');
      if (user && targetOsuId === user.osu_id) {
        void loadDetail(targetOsuId);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存设置失败');
    } finally {
      settingsPending.current = false;
      setSavingSettings(false);
    }
  };

  // Quick open/close toggle for queue owner on detail page
  const handleQuickToggleOpen = async () => {
    if (!detail || detail.viewerRole !== 'owner' || settingsPending.current) return;
    settingsPending.current = true;
    setSavingSettings(true);
    const q = detail.queue;
    try {
      const saved = await saveMyModQueueApi({
        name: q.name,
        description: q.description,
        isOpen: !q.isOpen,
        isListed: q.isListed,
        submissionsPublic: q.submissionsPublic,
        maxPending: q.maxPending,
      });
      syncSummary(saved);
      setDetail((prev) => (prev ? { ...prev, queue: saved } : prev));
      toast.success(saved.isOpen ? '队列已开启，开始接收投稿' : '队列已暂停接收新投稿');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '切换队列状态失败');
    } finally {
      settingsPending.current = false;
      setSavingSettings(false);
    }
  };

  // Submit Modal state
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitMode, setSubmitMode] = useState<'link' | 'osz'>('link');
  const [submitUrl, setSubmitUrl] = useState('');
  const [submitFile, setSubmitFile] = useState<File | null>(null);
  const [submitNote, setSubmitNote] = useState('');
  const [submitDragging, setSubmitDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!settingsOpen && !submitOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (submitOpen && !submitting) {
        e.preventDefault();
        setSubmitOpen(false);
      } else if (settingsOpen && !savingSettings) {
        e.preventDefault();
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen, submitOpen, savingSettings, submitting]);

  const triggerLogin = () => {
    window.dispatchEvent(new CustomEvent('hsb-desktop-request-login'));
    if (!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
      window.location.href = loginUrlFor(window.location.pathname + window.location.search);
    }
  };

  const pickOszFile = (file: File | null) => {
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.osu')) {
      toast.error('不支持单独上传 .osu 文件，请上传完整的 .osz 压缩包或粘贴 osu! 谱面链接');
      return;
    }
    if (!lower.endsWith('.osz')) {
      toast.error('仅支持上传 .osz 格式的谱面压缩包');
      return;
    }
    if (file.size > MOD_QUEUE_OSZ_MAX_BYTES) {
      toast.error('上传的 .osz 文件不能超过 50 MB');
      return;
    }
    setSubmitFile(file);
  };

  const handleSubmit = async () => {
    if (!targetOsuId) return;
    setSubmitting(true);
    try {
      const created =
        submitMode === 'link'
          ? await submitModQueueLinkApi(targetOsuId, submitUrl.trim(), submitNote.trim())
          : submitFile
            ? await submitModQueueOszApi(targetOsuId, submitFile, submitNote.trim())
            : null;
      if (!created) {
        toast.error('请选择要上传的 .osz 文件');
        return;
      }
      toast.success('投稿成功！已加入待阅队列');
      if (detail) syncSummary(detail.queue, row => ({ ...row, pendingCount: row.pendingCount + 1 }));
      setSubmitOpen(false);
      setSubmitUrl('');
      setSubmitFile(null);
      setSubmitNote('');
      setActiveTab('unread');
      await loadDetail(targetOsuId);
      setSelectedSubId(created.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '投稿失败');
    } finally {
      setSubmitting(false);
    }
  };

  // Filtered submissions for current tab
  const filteredSubs = useMemo(() => {
    if (!detail) return [];
    const q = subQuery.trim().toLowerCase();
    return detail.submissions.filter((s) => {
      if (s.status !== activeTab) return false;
      if (!q) return true;
      return (
        (s.title ?? '').toLowerCase().includes(q) ||
        (s.artist ?? '').toLowerCase().includes(q) ||
        (s.mapper ?? '').toLowerCase().includes(q) ||
        (s.oszFilename ?? '').toLowerCase().includes(q) ||
        s.submitter.username.toLowerCase().includes(q) ||
        String(s.submitter.osuId).includes(q)
      );
    });
  }, [detail, activeTab, subQuery]);

  const selectedSub = useMemo(() => {
    if (!filteredSubs.length) return null;
    return filteredSubs.find((s) => s.id === selectedSubId) ?? filteredSubs[0];
  }, [filteredSubs, selectedSubId]);

  useEffect(() => {
    if (filteredSubs.length > 0 && !filteredSubs.some((s) => s.id === selectedSubId)) {
      setSelectedSubId(filteredSubs[0].id);
    }
  }, [selectedSubId, filteredSubs]);

  const noteId = selectedSub?.id ?? null;
  const ownerNote = selectedSub?.ownerNote ?? '';
  const [ownerNoteState, setOwnerNoteState] = useState({ id: noteId, synced: ownerNote, value: ownerNote });
  if (ownerNoteState.id !== noteId ||
      (ownerNoteState.synced !== ownerNote && ownerNoteState.value === ownerNoteState.synced)) {
    setOwnerNoteState({ id: noteId, synced: ownerNote, value: ownerNote });
  }
  const ownerNoteDraft = ownerNoteState.value;
  const setOwnerNoteDraft = (value: string) =>
    setOwnerNoteState(prev => prev.id === noteId ? { ...prev, value } : prev);

  const unreadCount = useMemo(
    () => (detail ? detail.submissions.filter((s) => s.status === 'unread').length : 0),
    [detail],
  );
  const readCount = useMemo(
    () => (detail ? detail.submissions.filter((s) => s.status === 'read').length : 0),
    [detail],
  );

  const applyStatus = (updated: ModQueueSubmission) => {
    if (!detail) return;
    invalidateSummaries(detail.queue);
    setQueueData(prev => {
      const current = prev.detailState;
      if (!current?.data || current.osuId !== targetOsuId) return prev;
      const { queue, submissions } = current.data;
      const existing = submissions.find(item => item.id === updated.id);
      if (!existing) return prev;
      // A site event can deliver the transition before the PATCH resolves.
      const delta = Number(updated.status === 'unread') - Number(existing.status === 'unread');
      const pendingCount = Math.max(0, queue.pendingCount + delta);
      const readCount = Math.max(0, queue.readCount - delta);
      const counts = (row: ModQueueSummary) => ({ ...row, pendingCount, readCount });
      const data = { ...current.data, queue: counts(queue),
        submissions: submissions.map(item => item.id === updated.id ? updated : item) };
      return { ...withSummaries(prev, queue, counts), detailState: { ...current, data } };
    });
  };

  // Open in editor (auto marks as read for queue owner!)
  const handleOpenInEditor = async (sub: ModQueueSubmission, seekMs?: number) => {
    const isOwner = detail?.viewerRole === 'owner';
    if (sub.sourceType === 'osz') {
      if (sub.oszExpired) {
        toast.error('该 .osz 文件已过期清理');
        return;
      }
      if (!sub.canAccessOsz) {
        toast.error('该 .osz 文件不可用');
        return;
      }
    } else if (!sub.osuUrl) {
      toast.error('该投稿缺少有效的谱面链接');
      return;
    }

    if (isOwner && sub.status === 'unread') {
      setActionBusyId(sub.id);
      try {
        const updated = await patchModQueueSubmissionApi(sub.id, { status: 'read', viaEditor: true });
        applyStatus(updated);
        toast.success('已自动标为已阅并在编辑器中打开');
      } catch (e) {
        toast.error(e instanceof Error ? e.message : '标记已阅失败');
        return;
      } finally {
        setActionBusyId(null);
      }
    }

    stopBeatmapPreview();
    if (!setRoute({ view: 'editor', viewUserId: null })) return;
    const ownerOsuId = detail?.queue.owner.osuId ?? targetOsuId;
    const source = ownerOsuId ? { kind: 'mod_queue' as const, ownerOsuId, submissionId: sub.id, accountId: user?.osu_id ?? null } : undefined;
    if (sub.sourceType === 'osz') {
      queueBeatmapOszEditorIntent(
        modQueueSubmissionOszUrl(sub.id),
        sub.oszFilename || `${sub.title || 'beatmap'}.osz`,
        { accountId: user?.osu_id ?? null, beatmapId: sub.beatmapId, setId: sub.beatmapsetId, source, seekMs },
      );
    } else if (sub.osuUrl) {
      const baseOsuUrl = sub.osuUrl.split('#')[0];
      queueBeatmapEditorIntent(sub.beatmapId ? `${baseOsuUrl}#osu/${sub.beatmapId}` : sub.osuUrl, source, seekMs);
    }
  };

  const handleToggleSubStatus = async (sub: ModQueueSubmission) => {
    const nextStatus = sub.status === 'unread' ? 'read' : 'unread';
    setActionBusyId(sub.id);
    try {
      const updated = await patchModQueueSubmissionApi(sub.id, { status: nextStatus });
      applyStatus(updated);
      toast.success(nextStatus === 'read' ? '已移入已阅' : '已移回待阅');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '更新状态失败');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleSaveOwnerNote = async () => {
    if (!selectedSub || detail?.viewerRole !== 'owner') return;
    setSavingNote(true);
    try {
      const updated = await patchModQueueSubmissionApi(selectedSub.id, {
        ownerNote: ownerNoteDraft.trim(),
      });
      setOwnerNoteState(prev => prev.id === updated.id && prev.value === ownerNoteDraft
        ? { id: updated.id, synced: updated.ownerNote, value: updated.ownerNote }
        : prev);
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              submissions: prev.submissions.map((x) => (x.id === updated.id ? updated : x)),
            }
          : prev,
      );
      toast.success('备注已保存');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存备注失败');
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteSub = async (sub: ModQueueSubmission) => {
    const confirmed = await confirmDialog({
      title: sub.canManage ? '确认移除投稿？' : '确认撤回投稿？',
      description: sub.canManage
        ? '从队列移除该投稿将删除投稿记录及关联谱面附件，且无法撤销。'
        : '撤回你的投稿将删除投稿记录及关联谱面附件，且无法撤销。',
      confirmLabel: sub.canManage ? '确认移除' : '确认撤回',
      tone: 'danger',
    });
    if (!confirmed) return;
    setActionBusyId(sub.id);
    try {
      await deleteModQueueSubmissionApi(sub.id);
      const removeCount = (q: ModQueueSummary) => ({
        ...q,
        pendingCount: Math.max(0, q.pendingCount - Number(sub.status === 'unread')),
        readCount: Math.max(0, q.readCount - Number(sub.status === 'read')),
      });
      if (detail) syncSummary(detail.queue, removeCount);
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              queue: removeCount(prev.queue),
              myPendingCount:
                sub.isMine && sub.status === 'unread'
                  ? Math.max(0, prev.myPendingCount - 1)
                  : prev.myPendingCount,
              submissions: prev.submissions.filter((x) => x.id !== sub.id),
            }
          : prev,
      );
      toast.success(sub.canManage ? '已移除该投稿' : '已撤回投稿');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setActionBusyId(null);
    }
  };

  const copyShareLink = (id: number) => {
    const url = `${getPublicSiteOrigin()}/mod-queue/${id}`;
    void navigator.clipboard.writeText(url).then(
      () => toast.success('已复制队列直达链接'),
      () => toast.error('复制失败，请手动复制地址栏链接'),
    );
  };

  return (
    <div className="hsb-mq-shell">
      <TopBar />

      {/* ── 活动中心大厅视图（活动动态 / 投稿队列），保持挂载避免切换重复加载 ── */}
      <div
        ref={hubScrollRef}
        className="hsb-mq-page is-scroll-page osu-scroll"
        style={targetOsuId != null ? { display: 'none' } : undefined}
        aria-hidden={targetOsuId != null || undefined}
      >
        <div className="hsb-mq-container">
          <div className="hsb-mq-hub-tabs" role="tablist" aria-label="活动中心视图">
            <button
              type="button"
              role="tab"
              aria-selected={modQueueTab === 'events'}
              className={`hsb-mq-hub-tab${modQueueTab === 'events' ? ' is-active' : ''}`}
              onClick={() => openModQueue(null, 'events')}
            >
              <Sparkles size={15} />
              活动动态
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={modQueueTab === 'queues'}
              className={`hsb-mq-hub-tab${modQueueTab === 'queues' ? ' is-active' : ''}`}
              onClick={() => openModQueue(null, 'queues')}
            >
              <ListMusic size={15} />
              投稿队列
            </button>
          </div>

          <div
            style={modQueueTab !== 'events' ? { display: 'none' } : { display: 'contents' }}
            aria-hidden={modQueueTab !== 'events' || undefined}
          >
            <EventFeedSection
              postId={eventPostId}
              onSelectPost={(id) => openEventPost(id)}
              onReadyChange={setEventReady}
              onBrowseQueues={() => openModQueue(null, 'queues')}
              shareOrigin={getPublicSiteOrigin()}
            />
          </div>

          {modQueueTab === 'queues' && (
            <>
                <div className="hsb-mq-hero">
                  <div className="hsb-mq-title-block">
                    <div className="hsb-mq-title-row">
                      <h1>投稿队列</h1>
                    </div>
                  </div>

                  <div className="hsb-mq-header-actions">
                    {user && myQueue ? (
                      <>
                        <button
                          type="button"
                          className="hsb-mq-btn is-primary"
                          onClick={() => openModQueue(user.osu_id)}
                        >
                          <ListMusic size={15} />
                          我的队列（{myQueue.pendingCount} 待阅）
                        </button>
                        <button type="button" className="hsb-mq-btn" onClick={openSettingsModal}>
                          <Settings size={14} />
                          队列设置
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="hsb-mq-btn is-primary"
                        onClick={openSettingsModal}
                        disabled={Boolean(user && !myQueueLoaded)}
                      >
                        <Plus size={15} />
                        {user ? '开通我的队列' : '登录并开通队列'}
                      </button>
                    )}
                  </div>
                </div>

                <div className="hsb-mq-toolbar">
                  <div className="hsb-mq-search">
                    <Search size={15} />
                    <input
                      type="text"
                      value={dirQuery}
                      onChange={(e) => setDirQuery(e.target.value)}
                      placeholder="搜索队列名称、简介、队列主昵称或 osu! ID..."
                      aria-label="搜索 Mod Queue"
                    />
                    {dirQuery && (
                      <button
                        type="button"
                        className="hsb-mq-clear"
                        onClick={() => setDirQuery('')}
                        aria-label="清空搜索"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>

                  <div className="hsb-mq-tabs" role="tablist" aria-label="筛选队列状态">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={dirStatusFilter === 'all'}
                      className={`hsb-mq-tab${dirStatusFilter === 'all' ? ' is-active' : ''}`}
                      onClick={() => setDirStatusFilter('all')}
                    >
                      全部队列
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={dirStatusFilter === 'open'}
                      className={`hsb-mq-tab${dirStatusFilter === 'open' ? ' is-active' : ''}`}
                      onClick={() => setDirStatusFilter('open')}
                    >
                      仅看开启中
                    </button>
                  </div>

                  <button
                    type="button"
                    className="hsb-mq-btn is-ghost"
                    onClick={() => void loadDirectory(dirQuery, dirStatusFilter)}
                    disabled={dirLoading}
                  >
                    <RefreshCw size={14} className={dirLoading ? 'animate-spin' : ''} />
                    刷新
                  </button>
                </div>

                <div className="hsb-mq-list-wrap">
                  {dirLoading && dirQueues.length === 0 ? (
                    <div className="hsb-mq-empty">
                      <Loader2 size={24} className="animate-spin text-[#ff66ab]" />
                      <p>正在加载 Mod Queue 列表...</p>
                    </div>
                  ) : dirQueues.length === 0 ? (
                    <div className="hsb-mq-empty">
                      <div className="hsb-mq-empty-circle">
                        <ListMusic size={24} />
                      </div>
                      <p>
                        {dirQuery || dirStatusFilter === 'open'
                          ? '没有符合条件的队列'
                          : '暂无公开队列'}
                      </p>
                      <button type="button" className="hsb-mq-btn is-primary" onClick={openSettingsModal}>
                        <Plus size={15} />
                        {user ? '开通我的队列' : '登录并开通队列'}
                      </button>
                    </div>
                  ) : (
                    <div className="hsb-mq-grid">
                      {dirQueues.map((q) => {
                        const pct = q.maxPending > 0 ? Math.min(100, Math.round((q.pendingCount / q.maxPending) * 100)) : 0;
                        const isFull = q.maxPending > 0 && q.pendingCount >= q.maxPending;
                        return (
                          <div
                            key={q.userId}
                            role="button"
                            tabIndex={0}
                            className="hsb-mq-qcard"
                            onClick={() => openModQueue(q.owner.osuId)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                openModQueue(q.owner.osuId);
                              }
                            }}
                          >
                            <div className="hsb-mq-qcard-top">
                              <div className="hsb-mq-avatar">
                                {q.owner.avatar ? (
                                  <img src={q.owner.avatar} alt={q.owner.username} />
                                ) : (
                                  q.owner.username.slice(0, 1).toUpperCase()
                                )}
                              </div>
                              <div className="hsb-mq-qcard-head">
                                <h3 className="hsb-mq-qcard-title">{q.name}</h3>
                              </div>
                              <span className={`hsb-mq-chip ${q.isOpen ? 'is-open' : 'is-closed'}`}>
                                {q.isOpen ? '开启中' : '已关闭'}
                              </span>
                            </div>

                            <div className="hsb-mq-qcard-progress">
                              <div className="hsb-mq-qcard-progress-meta">
                                <span>
                                  待阅 {q.pendingCount} / {q.maxPending}
                                </span>
                                <span>已阅 {q.readCount}</span>
                              </div>
                              <div className="hsb-mq-qcard-bar">
                                <div
                                  className={`hsb-mq-qcard-bar-fill${isFull ? ' is-full' : ''}`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>

                            <div className="hsb-mq-qcard-footer">
                              <div className="hsb-mq-qcard-badges">
                                {!q.submissionsPublic && (
                                  <span className="hsb-mq-chip is-hidden" title="投稿列表仅队列主可见">
                                    <Lock size={11} /> 仅主可见
                                  </span>
                                )}
                              </div>
                              <div className="hsb-mq-qcard-actions">
                                <button
                                  type="button"
                                  className="hsb-mq-btn is-sm is-ghost"
                                  title="复制队列链接"
                                  aria-label="复制队列链接"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    copyShareLink(q.owner.osuId);
                                  }}
                                >
                                  <Copy size={13} />
                                </button>
                                <button
                                  type="button"
                                  className={`hsb-mq-btn is-sm${q.isOpen ? ' is-primary' : ''}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openModQueue(q.owner.osuId);
                                  }}
                                >
                                  进入队列
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
            </>
          )}
        </div>
      </div>

      {targetOsuId != null && (
        /* ── 单个队列详情视图 (/mod-queue/:osuId) ── */
        <div className="hsb-mq-page">
          <div className="hsb-mq-container">
          {detailLoading && !detail ? (
            <div className="hsb-mq-empty">
              <Loader2 size={26} className="animate-spin text-[#ff66ab]" />
              <p>正在加载队列详情...</p>
            </div>
          ) : detailError || !detail ? (
            <div className="hsb-mq-empty">
              <div className="hsb-mq-empty-circle">
                <ListMusic size={24} />
              </div>
              <p>{detailError || '未找到该 Mod Queue'}</p>
              <div className="flex items-center gap-2">
                <button type="button" className="hsb-mq-btn" onClick={() => openModQueue(null, 'queues')}>
                  <ArrowLeft size={14} />
                  返回 Mod Queue 大厅
                </button>
                {user && user.osu_id === targetOsuId && (
                  <button type="button" className="hsb-mq-btn is-primary" onClick={openSettingsModal}>
                    <Plus size={15} />
                    立即开通我的队列
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="hsb-mq-qhead">
                <div className="hsb-mq-qhead-crumb">
                  <button
                    type="button"
                    className="hsb-mq-btn is-sm is-ghost"
                    onClick={() => openModQueue(null, 'queues')}
                    title="返回 Mod Queue 大厅"
                  >
                    <ArrowLeft size={14} />
                    返回大厅
                  </button>
                </div>

                <div className="hsb-mq-qhead-main">
                  <div className="hsb-mq-avatar is-lg">
                    {detail.queue.owner.avatar ? (
                      <img src={detail.queue.owner.avatar} alt={detail.queue.owner.username} />
                    ) : (
                      detail.queue.owner.username.slice(0, 1).toUpperCase()
                    )}
                  </div>

                  <div className="hsb-mq-qhead-info">
                    <div className="hsb-mq-title-row">
                      <h1>{detail.queue.name}</h1>
                      <span className={`hsb-mq-chip ${detail.queue.isOpen ? 'is-open' : 'is-closed'}`}>
                        {detail.queue.isOpen ? '开启中' : '已关闭'}
                      </span>
                      {detail.viewerRole === 'owner' && !detail.queue.isListed && (
                        <span className="hsb-mq-chip is-hidden" title="未在 Mod Queue 大厅展示，仅通过直达链接或个人主页可访问">
                          <EyeOff size={11} /> 未在大厅展示
                        </span>
                      )}
                    </div>
                    <p className="hsb-mq-qhead-owner">
                      队列主：{detail.queue.owner.username} · osu! ID {detail.queue.owner.osuId}
                    </p>
                    <p className={`hsb-mq-qhead-desc${detail.queue.description ? '' : ' is-empty'}`}>
                      {detail.queue.description || '队列主暂未填写队列简介。'}
                    </p>
                  </div>

                  <div className="hsb-mq-qhead-right">
                    <div className="hsb-mq-qhead-stats">
                      <div className="hsb-mq-qhead-stat">
                        <span className="hsb-mq-qhead-stat-val">
                          <strong>{detail.queue.pendingCount}</strong> / {detail.queue.maxPending}
                        </span>
                        <span className="hsb-mq-qhead-stat-label">待阅队列</span>
                      </div>
                      <div className="hsb-mq-qhead-stat">
                        <span className="hsb-mq-qhead-stat-val">
                          <strong>{detail.queue.readCount}</strong>
                        </span>
                        <span className="hsb-mq-qhead-stat-label">累计已阅</span>
                      </div>
                    </div>

                    <div className="hsb-mq-header-actions">
                      <button
                        type="button"
                        className="hsb-mq-btn is-ghost"
                        onClick={() => copyShareLink(detail.queue.owner.osuId)}
                      >
                        <Copy size={14} />
                        分享链接
                      </button>

                      {detail.viewerRole === 'owner' && (
                        <>
                          <button
                            type="button"
                            className="hsb-mq-btn"
                            disabled={savingSettings}
                            onClick={() => void handleQuickToggleOpen()}
                          >
                            {detail.queue.isOpen ? '暂停队列' : '开启队列'}
                          </button>
                          <button type="button" className="hsb-mq-btn" onClick={openSettingsModal}>
                            <Settings size={14} />
                            队列设置
                          </button>
                        </>
                      )}

                      {detail.viewerRole === 'guest' ? (
                        <button type="button" className="hsb-mq-btn is-primary" onClick={triggerLogin}>
                          <LogIn size={14} />
                          登录后投稿
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="hsb-mq-btn is-primary"
                          disabled={
                            !detail.queue.isOpen ||
                            detail.queue.pendingCount >= detail.queue.maxPending ||
                            detail.myPendingCount >= detail.perSubmitterCap
                          }
                          onClick={() => setSubmitOpen(true)}
                          title={
                            !detail.queue.isOpen
                              ? '该队列当前已暂停接收投稿'
                              : detail.queue.pendingCount >= detail.queue.maxPending
                                ? '该队列待阅已满'
                                : detail.myPendingCount >= detail.perSubmitterCap
                                  ? `你在该队列同时最多只能有 ${detail.perSubmitterCap} 张待阅`
                                  : '投稿谱面链接或 .osz'
                          }
                        >
                          <Plus size={15} />
                          投稿谱面
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Tabs & Filter Bar */}
              <div className="hsb-mq-toolbar">
                <div className="hsb-mq-tabs" role="tablist" aria-label="队列选项卡">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'unread'}
                    className={`hsb-mq-tab${activeTab === 'unread' ? ' is-active' : ''}`}
                    onClick={() => setActiveTab('unread')}
                  >
                    待阅
                    <span className="hsb-mq-tab-count">
                      {detail.listHidden ? unreadCount : detail.queue.pendingCount}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'read'}
                    className={`hsb-mq-tab${activeTab === 'read' ? ' is-active' : ''}`}
                    onClick={() => setActiveTab('read')}
                  >
                    已阅
                    <span className="hsb-mq-tab-count">
                      {detail.listHidden ? readCount : detail.queue.readCount}
                    </span>
                  </button>
                </div>

                {detail.nextCursor && <Pagination disabled={paging} onLoadMore={() => void loadMore()} nextLabel="加载更多投稿" />}
                <div className="hsb-mq-search">
                  <Search size={15} />
                  <input
                    type="text"
                    value={subQuery}
                    onChange={(e) => setSubQuery(e.target.value)}
                    placeholder="筛选曲名、艺术家、谱师或投稿人..."
                    aria-label="筛选队列投稿"
                  />
                  {subQuery && (
                    <button
                      type="button"
                      className="hsb-mq-clear"
                      onClick={() => setSubQuery('')}
                      aria-label="清空筛选"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  className="hsb-mq-btn is-ghost"
                  onClick={() => void loadDetail(targetOsuId)}
                  disabled={detailLoading}
                >
                  <RefreshCw size={14} className={detailLoading ? 'animate-spin' : ''} />
                  刷新
                </button>
              </div>

              {/* Split Submission List + Right Detail Panel */}
              <div className="hsb-mq-split">
                <div className="hsb-mq-list-wrap">
                  {filteredSubs.length === 0 ? (
                    <div className="hsb-mq-empty is-lg">
                      <div className="hsb-mq-empty-circle is-lg">
                        {detail.listHidden ? <Lock size={28} /> : <Music2 size={28} />}
                      </div>
                      <h3 className="hsb-mq-empty-title">
                        {detail.listHidden
                          ? '投稿列表仅队列主可见'
                          : activeTab === 'unread'
                            ? '当前待阅队列是空的'
                            : '还没有已阅记录'}
                      </h3>
                      <p>
                        {detail.listHidden
                          ? '该队列已开启「仅队列主可见投稿列表」，这里仅展示你自己投过的谱面。'
                          : activeTab === 'unread'
                            ? '暂时没有等待审阅的谱面投稿。'
                            : '已阅选项卡暂时没有记录。'}
                      </p>
                      {activeTab === 'unread' &&
                        (detail.viewerRole === 'guest' ? (
                          <button type="button" className="hsb-mq-btn is-primary" onClick={triggerLogin}>
                            <LogIn size={14} />
                            登录后投稿
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="hsb-mq-btn is-primary"
                            disabled={
                              !detail.queue.isOpen ||
                              detail.queue.pendingCount >= detail.queue.maxPending ||
                              detail.myPendingCount >= detail.perSubmitterCap
                            }
                            onClick={() => setSubmitOpen(true)}
                            title={
                              !detail.queue.isOpen
                                ? '该队列当前已暂停接收投稿'
                                : detail.queue.pendingCount >= detail.queue.maxPending
                                  ? '该队列待阅已满'
                                  : detail.myPendingCount >= detail.perSubmitterCap
                                    ? `你在该队列同时最多只能有 ${detail.perSubmitterCap} 张待阅`
                                    : '投稿谱面链接或 .osz'
                            }
                          >
                            <Plus size={15} />
                            投稿谱面
                          </button>
                        ))}
                    </div>
                  ) : (
                    <div className="hsb-mq-list">
                      {filteredSubs.map((sub) => {
                        const isSelected = selectedSub?.id === sub.id;
                        const previewKey = `mq:${sub.id}`;
                        const isPlaying = beatmapPreviewId() === previewKey;
                        return (
                          <div
                            key={sub.id}
                            role="button"
                            tabIndex={0}
                            className={`hsb-mq-card${isSelected ? ' is-selected' : ''}`}
                            onClick={() => setSelectedSubId(sub.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setSelectedSubId(sub.id);
                              }
                            }}
                          >
                            <div className="hsb-mq-thumb">
                              {sub.background && !(failedCovers.scope === detail && failedCovers.urls.has(sub.background)) ? (
                                <img
                                  src={sub.background}
                                  alt=""
                                  onError={() => {
                                    const url = sub.background;
                                    if (!url) return;
                                    setFailedCovers((prev) => {
                                      const base = prev.scope === detail ? prev.urls : new Set<string>();
                                      if (base.has(url)) return prev;
                                      const next = new Set(base);
                                      next.add(url);
                                      return { scope: detail, urls: next };
                                    });
                                  }}
                                />
                              ) : sub.sourceType === 'osz' ? (
                                <FileArchive size={24} />
                              ) : (
                                <Music2 size={24} />
                              )}
                              {sub.previewUrl && (
                                <button
                                  type="button"
                                  className={`hsb-mq-play-btn${isPlaying ? ' is-playing' : ''}`}
                                  aria-label={isPlaying ? '停止试听' : '试听预览'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleBeatmapPreview(toPreviewRec(sub), previewKey);
                                  }}
                                >
                                  {isPlaying ? <Pause size={12} /> : <Play size={12} />}
                                </button>
                              )}
                            </div>

                            <div className="hsb-mq-card-info">
                              <div className="hsb-mq-card-top">
                                <h3 className="hsb-mq-card-title">
                                  {sub.title || sub.oszFilename || '未命名谱面'}
                                </h3>
                                <span
                                  className={`hsb-mq-chip ${sub.sourceType === 'osz' ? 'is-osz' : 'is-link'}`}
                                >
                                  {sub.sourceType === 'osz' ? '.osz' : 'osu! 链接'}
                                </span>
                              </div>
                              <div className="hsb-mq-card-sub">
                                {[sub.artist, sub.difficulty ? `[${sub.difficulty}]` : null]
                                  .filter(Boolean)
                                  .join(' · ') || '-'}
                              </div>
                              <div className="hsb-mq-card-meta">
                                <span className="hsb-mq-card-meta-left">
                                  投稿人：{sub.submitter.username} · {formatRelTime(sub.createdAt)}
                                  {sub.note ? ` · “${sub.note}”` : ''}
                                </span>
                                <span className="hsb-mq-card-meta-right">
                                  {(sub.sourceType === 'link' || sub.canAccessOsz) && (
                                    <button
                                      type="button"
                                      className="hsb-mq-btn is-sm"
                                      disabled={actionBusyId === sub.id}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleOpenInEditor(sub);
                                      }}
                                    >
                                      <FilePenLine size={12} />
                                      在编辑器打开
                                    </button>
                                  )}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Right Submission Detail Card */}
                {filteredSubs.length > 0 && selectedSub && (
                  <aside className="hsb-mq-detail" aria-label="投稿详情">
                    <div className="hsb-mq-detail-body">
                      <div className="hsb-mq-detail-cover">
                        {selectedSub.background && !(failedCovers.scope === detail && failedCovers.urls.has(selectedSub.background)) ? (
                          <img
                            src={selectedSub.background}
                            alt=""
                            onError={() => {
                              const url = selectedSub.background;
                              if (!url) return;
                              setFailedCovers((prev) => {
                                const base = prev.scope === detail ? prev.urls : new Set<string>();
                                if (base.has(url)) return prev;
                                const next = new Set(base);
                                next.add(url);
                                return { scope: detail, urls: next };
                              });
                            }}
                          />
                        ) : selectedSub.sourceType === 'osz' ? (
                          <div className="flex flex-col items-center gap-1.5">
                            <FileArchive size={28} />
                            <span>.osz 谱面压缩包</span>
                          </div>
                        ) : (
                          <Music2 size={28} />
                        )}
                        {selectedSub.previewUrl && (
                          <button
                            type="button"
                            className={`hsb-mq-play-btn${beatmapPreviewId() === `mq:${selectedSub.id}` ? ' is-playing' : ''}`}
                            aria-label="试听预览"
                            onClick={() =>
                              toggleBeatmapPreview(toPreviewRec(selectedSub), `mq:${selectedSub.id}`)
                            }
                          >
                            {beatmapPreviewId() === `mq:${selectedSub.id}` ? (
                              <Pause size={12} />
                            ) : (
                              <Play size={12} />
                            )}
                          </button>
                        )}
                      </div>

                      <h2 className="hsb-mq-detail-title">
                        {selectedSub.title || selectedSub.oszFilename || '未命名谱面'}
                      </h2>
                      <p className="hsb-mq-detail-sub">
                        {selectedSub.artist || '未知艺术家'}
                        {selectedSub.mapper ? ` · Mapper: ${selectedSub.mapper}` : ''}
                      </p>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`hsb-mq-chip ${selectedSub.sourceType === 'osz' ? 'is-osz' : 'is-link'}`}
                        >
                          {selectedSub.sourceType === 'osz' ? '.osz 上传' : 'osu! 谱面链接'}
                        </span>
                        <span
                          className={`hsb-mq-chip ${selectedSub.status === 'read' ? 'is-read' : 'is-open'}`}
                        >
                          {selectedSub.status === 'read' ? '已阅' : '待阅'}
                        </span>
                        {selectedSub.sourceType === 'osz' && (
                          <span className="hsb-mq-chip is-closed">
                            <Clock size={10} />
                            {selectedSub.oszExpired
                              ? '文件已过期清理'
                              : formatRemainingDays(selectedSub.oszExpiresAt) || '有效'}
                          </span>
                        )}
                      </div>

                      <div className="hsb-mq-divider" />

                      <div className="hsb-mq-stats-grid">
                        <div className="hsb-mq-stat-tile">
                          <span className="hsb-mq-stat-label">投稿人</span>
                          <span className="hsb-mq-stat-value">{selectedSub.submitter.username}</span>
                        </div>
                        <div className="hsb-mq-stat-tile">
                          <span className="hsb-mq-stat-label">BPM / 星数</span>
                          <span className="hsb-mq-stat-value">
                            {selectedSub.bpm ? `${selectedSub.bpm} BPM` : '-'}
                            {selectedSub.stars != null ? ` · ${selectedSub.stars.toFixed(2)}★` : ''}
                          </span>
                        </div>
                        <div className="hsb-mq-stat-tile">
                          <span className="hsb-mq-stat-label">难度</span>
                          <span className="hsb-mq-stat-value">
                            {selectedSub.difficulty || `${selectedSub.difficultyCount} 个难度`}
                          </span>
                        </div>
                        <div className="hsb-mq-stat-tile">
                          <span className="hsb-mq-stat-label">
                            {selectedSub.sourceType === 'osz' ? '压缩包大小' : '投稿时间'}
                          </span>
                          <span className="hsb-mq-stat-value">
                            {selectedSub.sourceType === 'osz'
                              ? formatBytes(selectedSub.oszSize)
                              : formatRelTime(selectedSub.createdAt)}
                          </span>
                        </div>
                      </div>

                      <div className="hsb-mq-note-box">
                        <span className="hsb-mq-note-label">投稿人留言</span>
                        <p className="hsb-mq-note-body">
                          {selectedSub.note || '未填写留言。'}
                        </p>
                      </div>

                      {/* Owner Note (editable for owner, read-only for others) */}
                      {detail.viewerRole === 'owner' ? (
                        <div className="hsb-mq-note-box">
                          <span className="hsb-mq-note-label">队列主备注（支持 Markdown / 图片 / 时间戳，保存后通知投稿人）</span>
                          <EventMarkdownEditor
                            value={ownerNoteDraft}
                            onChange={setOwnerNoteDraft}
                            maxLength={5000}
                            rows={4}
                            compact
                            disabled={savingNote}
                            placeholder="写下审图反馈或进度说明，支持 Markdown、粘贴图片与 00:01:234 时间戳..."
                          />
                          <div className="flex justify-end">
                            <button
                              type="button"
                              className="hsb-mq-btn is-sm"
                              disabled={savingNote || ownerNoteDraft.trim() === selectedSub.ownerNote}
                              onClick={() => void handleSaveOwnerNote()}
                            >
                              <Save size={12} />
                              {savingNote ? '保存中...' : '保存备注'}
                            </button>
                          </div>
                        </div>
                      ) : selectedSub.ownerNote ? (
                        <div className="hsb-mq-note-box">
                          <span className="hsb-mq-note-label">队列主备注</span>
                          <div className="hsb-mq-note-body hsb-mq-note-md">
                            <EventMarkdownBody
                              content={selectedSub.ownerNote}
                              onTimestampClick={
                                (selectedSub.sourceType === 'link' && selectedSub.osuUrl) ||
                                (selectedSub.canAccessOsz && !selectedSub.oszExpired)
                                  ? (ms) => void handleOpenInEditor(selectedSub, ms)
                                  : undefined
                              }
                            />
                          </div>
                        </div>
                      ) : null}

                      {/* Primary Open in Editor CTA */}
                    </div>
                    <div className="hsb-mq-detail-footer">
                      {(selectedSub.sourceType === 'link' || selectedSub.canAccessOsz) && (
                        <button
                          type="button"
                          className="hsb-mq-btn is-primary w-full"
                          disabled={
                            actionBusyId === selectedSub.id ||
                            (selectedSub.sourceType === 'osz' && selectedSub.oszExpired)
                          }
                          onClick={() => void handleOpenInEditor(selectedSub)}
                        >
                          <FilePenLine size={15} />
                          {detail.viewerRole === 'owner' && selectedSub.status === 'unread'
                            ? '在编辑器打开（自动标已阅）'
                            : '在编辑器打开'}
                        </button>
                      )}

                      <div className="flex items-center gap-2 flex-wrap">
                        {selectedSub.osuUrl && /^https?:\/\//i.test(selectedSub.osuUrl) && (
                          <a
                            href={selectedSub.osuUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="hsb-mq-btn is-ghost flex-1"
                          >
                            <ExternalLink size={13} />
                            osu! 官网
                          </a>
                        )}
                        {selectedSub.sourceType === 'osz' && selectedSub.canAccessOsz && !selectedSub.oszExpired && (
                          <a
                            href={modQueueSubmissionOszUrl(selectedSub.id)}
                            download={selectedSub.oszFilename || 'beatmap.osz'}
                            className="hsb-mq-btn is-ghost flex-1"
                          >
                            <Download size={13} />
                            下载 .osz
                          </a>
                        )}
                      </div>

                      {detail.viewerRole === 'owner' && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            className="hsb-mq-btn flex-1"
                            disabled={actionBusyId === selectedSub.id}
                            onClick={() => void handleToggleSubStatus(selectedSub)}
                          >
                            {selectedSub.status === 'unread' ? (
                              <>
                                <CheckCircle2 size={14} /> 移入已阅
                              </>
                            ) : (
                              <>
                                <RotateCcw size={14} /> 标回待阅
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            className="hsb-mq-btn is-danger"
                            disabled={actionBusyId === selectedSub.id}
                            onClick={() => void handleDeleteSub(selectedSub)}
                            title="从队列移除"
                          >
                            <Trash2 size={14} />
                            移除
                          </button>
                        </div>
                      )}

                      {detail.viewerRole !== 'owner' && selectedSub.canWithdraw && (
                        <button
                          type="button"
                          className="hsb-mq-btn is-danger w-full"
                          disabled={actionBusyId === selectedSub.id}
                          onClick={() => void handleDeleteSub(selectedSub)}
                        >
                          <Trash2 size={14} />
                          撤回我的投稿
                        </button>
                      )}
                    </div>
                  </aside>
                )}
              </div>
            </>
          )}
          </div>
        </div>
      )}

      {/* ── 队列设置弹窗 ── */}
      {settingsOpen && (
        <div
          className="hsb-mq-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Mod Queue 设置"
          onClick={() => !savingSettings && setSettingsOpen(false)}
        >
          <div className="hsb-mq-modal" onClick={(e) => e.stopPropagation()}>
            <div className="hsb-mq-modal-header">
              <h2>我的 Mod Queue 设置</h2>
              <button
                type="button"
                className="hsb-mq-clear"
                disabled={savingSettings}
                onClick={() => setSettingsOpen(false)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>

            <div className="hsb-mq-field">
              <label htmlFor="mq-name-input">队列名称</label>
              <input
                id="mq-name-input"
                type="text"
                className="hsb-mq-input"
                maxLength={80}
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="例如：我的 Hitsound Mod Queue"
              />
            </div>

            <div className="hsb-mq-field">
              <label htmlFor="mq-desc-input">队列简介</label>
              <textarea
                id="mq-desc-input"
                className="hsb-mq-textarea"
                maxLength={1000}
                value={formDesc}
                onChange={(e) => setFormDesc(e.target.value)}
                placeholder="说明你偏好的曲风、审图重点、是否接受 WIP .osz 等..."
              />
            </div>

            <div className="hsb-mq-toggle-row">
              <div className="hsb-mq-toggle-info">
                <span className="hsb-mq-toggle-title">开启队列（接收新投稿）</span>
                <span className="hsb-mq-toggle-desc">关闭后暂停接收新投稿，已有队列记录仍可随时处理。</span>
              </div>
              <HsbSwitch checked={formIsOpen} onCheckedChange={setFormIsOpen} aria-label="接收新投稿" />
            </div>

            <div className="hsb-mq-toggle-row">
              <div className="hsb-mq-toggle-info">
                <span className="hsb-mq-toggle-title">显示在 Mod Queue 大厅页面</span>
                <span className="hsb-mq-toggle-desc">
                  关闭后将从大厅列表中隐藏，但通过直达链接或个人主页依然可以访问与投稿。
                </span>
              </div>
              <HsbSwitch checked={formIsListed} onCheckedChange={setFormIsListed} aria-label="显示在 Mod Queue 大厅页面" />
            </div>

            <div className="hsb-mq-toggle-row">
              <div className="hsb-mq-toggle-info">
                <span className="hsb-mq-toggle-title">公开队列中的投稿列表</span>
                <span className="hsb-mq-toggle-desc">
                  开启时其他人可看到排队曲目与进度，关闭后仅队列主及站务管理员可见完整列表。无论是否开启，未过期的 .osz 文件可凭链接公开下载。
                </span>
              </div>
              <HsbSwitch checked={formPublic} onCheckedChange={setFormPublic} aria-label="公开队列中的投稿列表" />
            </div>

            <div className="hsb-mq-field">
              <label htmlFor="mq-cap-input">待阅上限（1–50 张）</label>
              <div className="flex items-center gap-2 flex-wrap">
                {CAP_PRESETS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`hsb-mq-btn is-sm${formMaxPending === n ? ' is-primary' : ''}`}
                    onClick={() => setFormMaxPending(n)}
                  >
                    {n} 张
                  </button>
                ))}
                <input
                  id="mq-cap-input"
                  type="number"
                  min={1}
                  max={50}
                  className="hsb-mq-input"
                  style={{ width: 84 }}
                  value={formMaxPending}
                  onChange={(e) => setFormMaxPending(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="hsb-mq-modal-footer">
              <button
                type="button"
                className="hsb-mq-btn is-ghost"
                onClick={() => setSettingsOpen(false)}
                disabled={savingSettings}
              >
                取消
              </button>
              <button
                type="button"
                className="hsb-mq-btn is-primary"
                onClick={() => void handleSaveSettings()}
                disabled={savingSettings}
              >
                <Check size={14} />
                {savingSettings ? '保存中...' : '保存设置'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 投稿弹窗 ── */}
      {submitOpen && detail && (
        <div
          className="hsb-mq-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="向 Mod Queue 投稿"
          onClick={() => !submitting && setSubmitOpen(false)}
        >
          <div className="hsb-mq-modal" onClick={(e) => e.stopPropagation()}>
            <div className="hsb-mq-modal-header">
              <h2>投稿至「{detail.queue.name}」</h2>
              <button
                type="button"
                className="hsb-mq-clear"
                disabled={submitting}
                onClick={() => setSubmitOpen(false)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>

            <div className="hsb-mq-tabs" role="tablist" aria-label="投稿方式">
              <button
                type="button"
                role="tab"
                aria-selected={submitMode === 'link'}
                className={`hsb-mq-tab flex-1 justify-center${submitMode === 'link' ? ' is-active' : ''}`}
                onClick={() => setSubmitMode('link')}
              >
                <Link2 size={14} />
                osu! 谱面链接
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={submitMode === 'osz'}
                className={`hsb-mq-tab flex-1 justify-center${submitMode === 'osz' ? ' is-active' : ''}`}
                onClick={() => setSubmitMode('osz')}
              >
                <FileArchive size={14} />
                上传 .osz 文件
              </button>
            </div>

            {submitMode === 'link' ? (
              <div className="hsb-mq-field">
                <label htmlFor="mq-submit-url">osu! 谱面链接</label>
                <input
                  id="mq-submit-url"
                  type="url"
                  className="hsb-mq-input"
                  value={submitUrl}
                  onChange={(e) => setSubmitUrl(e.target.value)}
                  placeholder="https://osu.ppy.sh/beatmapsets/..."
                />
                <span className="hsb-mq-field-hint">
                  将自动抓取曲名、封面、难度、BPM 与星数；队列主可直接一键在编辑器中加载。
                </span>
              </div>
            ) : (
              <div className="hsb-mq-field">
                <label>上传 .osz 压缩包（不支持单独 .osu 文件）</label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".osz"
                  className="hidden"
                  onChange={(e) => {
                    pickOszFile(e.target.files?.[0] ?? null);
                    e.target.value = '';
                  }}
                />
                <div
                  role="button"
                  tabIndex={0}
                  className={`hsb-mq-dropzone${submitDragging ? ' is-dragging' : ''}`}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setSubmitDragging(true);
                  }}
                  onDragLeave={() => setSubmitDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setSubmitDragging(false);
                    pickOszFile(e.dataTransfer.files?.[0] ?? null);
                  }}
                >
                  <Upload size={22} />
                  {submitFile ? (
                    <>
                      <strong className="text-[#f5f3f7]">{submitFile.name}</strong>
                      <span>{formatBytes(submitFile.size)} · 点击可重新选择</span>
                    </>
                  ) : (
                    <>
                      <span>点击选择或拖入 .osz 文件</span>
                      <span className="text-[11px] text-[#837ea9]">
                        单文件 ≤ 50 MB · 所有人均可下载和在编辑器打开 · 未阅保留 30 天 / 已阅保留 14 天
                      </span>
                    </>
                  )}
                </div>
              </div>
            )}

            <div className="hsb-mq-field">
              <label htmlFor="mq-submit-note">投稿留言（可选，≤ 500 字）</label>
              <textarea
                id="mq-submit-note"
                className="hsb-mq-textarea"
                maxLength={500}
                value={submitNote}
                onChange={(e) => setSubmitNote(e.target.value)}
                placeholder="例如：希望重点看副歌的鼓组和过渡段 Hitsound..."
              />
            </div>

            <div className="hsb-mq-modal-footer">
              <button
                type="button"
                className="hsb-mq-btn is-ghost"
                onClick={() => setSubmitOpen(false)}
                disabled={submitting}
              >
                取消
              </button>
              <button
                type="button"
                className="hsb-mq-btn is-primary"
                disabled={
                  submitting ||
                  (submitMode === 'link' ? !submitUrl.trim() : !submitFile)
                }
                onClick={() => void handleSubmit()}
              >
                {submitting ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                {submitting ? '提交中...' : '确认投稿'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
