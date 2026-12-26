import { confirmDialog, HsbCheckbox, PlayPauseMorphIcon, StatusBadge } from '@/components/ui';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  FilePenLine,
  Link2,
  Loader2,
  LogIn,
  MessageSquare,
  Music2,
  Plus,
  RefreshCw,
  Save,
  Settings,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { useStore } from '@/store';
import { loginUrlFor } from '@/lib/route';
import { safeHttpUrl } from '@/lib/safeUrl';
import {
  beatmapPreviewId,
  stopBeatmapPreview,
  subscribeBeatmapPreview,
  toggleBeatmapPreview,
} from '@/lib/beatmapPreview';
import { queueBeatmapEditorIntent, queueBeatmapOszEditorIntent } from '@/lib/beatmapLinkIntent';
import {
  EVENT_POST_OSZ_MAX_BYTES,
  addEventReviewReviewerApi,
  deleteEventSubmissionApi,
  eventSubmissionOszUrl,
  removeEventReviewReviewerApi,
  reviewEventSubmissionApi,
  saveEventReviewConfigApi,
  submitEventReviewLinkApi,
  submitEventReviewOszApi,
  updateEventReviewReviewerRoleApi,
  type EventReviewDetailResponse,
  type EventReviewReviewerRole,
  type EventReviewSubmission,
  type EventReviewSubmissionStatus,
  type EventReviewVote,
} from '@/lib/eventPostsApi';
import type { BeatmapRecommendation } from '@/types';
import EventMarkdownBody from './EventMarkdownBody';
import EventMarkdownEditor from './EventMarkdownEditor';
import '@/components/NewcomerEventSection.css';

function renderModalPortal(node: ReactNode) {
  return typeof document !== 'undefined' ? createPortal(node, document.body) : node;
}

type FilterTab = 'all' | 'pending' | 'approved' | 'rejected' | 'mine';

const STATUS_LABELS: Record<EventReviewSubmissionStatus, string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '未通过',
};

const VOTE_LABELS: Record<EventReviewVote, string> = {
  comment: '仅评语',
  approve: '建议通过',
  reject: '建议未通过',
};

function toPreviewRec(sub: EventReviewSubmission): BeatmapRecommendation {
  return {
    id: 0,
    user_id: sub.submitter.osuId,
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

function formatRelTime(ts: number): string {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
}

function formatDeadline(ts: number | null): string {
  if (!ts) return '长期开放';
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toDatetimeLocalValue(ts: number | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface EventBeatmapReviewModuleProps {
  postId: string;
  data: EventReviewDetailResponse;
  loading?: boolean;
  onRefresh: () => Promise<void> | void;
}

export default function EventBeatmapReviewModule({
  postId,
  data,
  loading = false,
  onRefresh,
}: EventBeatmapReviewModuleProps) {
  const user = useStore((s) => s.user);
  const setView = useStore((s) => s.setView);

  const [, setPreviewTick] = useState(0);
  useEffect(() => {
    const unsub = subscribeBeatmapPreview(() => setPreviewTick((n) => n + 1));
    return () => {
      unsub();
      stopBeatmapPreview();
    };
  }, []);

  const [filter, setFilter] = useState<FilterTab>('all');
  const [nowTs, setNowTs] = useState(() => Date.now());

  // Submit modal
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitMode, setSubmitMode] = useState<'link' | 'osz'>('link');
  const [osuUrl, setOsuUrl] = useState('');
  const [oszFile, setOszFile] = useState<File | null>(null);
  const [qqNumber, setQqNumber] = useState('');
  const [confirmedForContext, setConfirmedForContext] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [withdrawingIds, setWithdrawingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [failedCovers, setFailedCovers] = useState<{ scope: unknown; urls: ReadonlySet<string> }>(() => ({
    scope: null,
    urls: new Set(),
  }));

  function closeSubmit() {
    setSubmitOpen(false);
    setOszFile(null);
  }

  // Admin config modal
  const [configOpen, setConfigOpen] = useState(false);
  const [cfgTitle, setCfgTitle] = useState('');
  const [cfgDesc, setCfgDesc] = useState('');
  const [cfgQqGroup, setCfgQqGroup] = useState('');
  const [cfgQqNote, setCfgQqNote] = useState('');
  const [cfgRequireQq, setCfgRequireQq] = useState(true);
  const [cfgIsOpen, setCfgIsOpen] = useState(true);
  const [cfgDeadline, setCfgDeadline] = useState('');
  const [cfgMaxPerUser, setCfgMaxPerUser] = useState(1);
  const [savingConfig, setSavingConfig] = useState(false);

  // Admin reviewers modal
  const [reviewersOpen, setReviewersOpen] = useState(false);
  const [newReviewerOsuId, setNewReviewerOsuId] = useState('');
  const [newReviewerRole, setNewReviewerRole] = useState<EventReviewReviewerRole>('reviewer');
  const [reviewerBusy, setReviewerBusy] = useState(false);
  const [updatingReviewerOsuId, setUpdatingReviewerOsuId] = useState<number | null>(null);

  // Inline review state per submission
  const [reviewDrafts, setReviewDrafts] = useState<
    Record<string, { vote: EventReviewVote; reviewNote: string; saving?: boolean }>
  >({});
  const [finalizingSubId, setFinalizingSubId] = useState<string | null>(null);
  const [expandedPanels, setExpandedPanels] = useState<Record<string, boolean>>({});
  const [expandedReviewNotes, setExpandedReviewNotes] = useState<Record<string, boolean>>({});
  const [activeCardId, setActiveCardId] = useState<string | null>(null);

  useEffect(() => {
    if (!submitOpen && !configOpen && !reviewersOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('[data-testid="hsb-confirm-dialog"]')) return;
      if (submitOpen && !submitting) closeSubmit();
      else if (configOpen && !savingConfig) setConfigOpen(false);
      else if (reviewersOpen && !reviewerBusy) setReviewersOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [submitOpen, submitting, configOpen, savingConfig, reviewersOpen, reviewerBusy]);

  useEffect(() => {
    if (!activeCardId) return;
    const onDocPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target?.closest('.ne-card')) {
        setActiveCardId(null);
      }
    };
    document.addEventListener('pointerdown', onDocPointerDown);
    return () => document.removeEventListener('pointerdown', onDocPointerDown);
  }, [activeCardId]);
  const [isSingleCol, setIsSingleCol] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 1024px)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(max-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => setIsSingleCol(e.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  const filteredSubmissions = useMemo(() => {
    const list = data.submissions;
    if (filter === 'mine') return list.filter((s) => s.isMine);
    if (filter === 'all') return list;
    return list.filter((s) => s.status === filter);
  }, [data.submissions, filter]);

  const { config, viewer } = data;
  const requireQq = config.requireQq !== false;
  const confirmContext = `${requireQq ? '1' : '0'}:${config.qqGroup}`;
  if (confirmedForContext !== null && confirmedForContext !== confirmContext) {
    setConfirmedForContext(null);
  }
  const confirmedInGroup = confirmedForContext === confirmContext;
  const canManageReviewers = Boolean(viewer.canManageReviewers ?? (viewer.isAdmin || viewer.isLead));
  const canFinalizeAny = Boolean(viewer.canFinalize ?? (viewer.isAdmin || viewer.isLead));
  useEffect(() => {
    const deadline = config.deadlineAt;
    if (deadline == null) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const now = Date.now();
      setNowTs(now);
      if (now < deadline) timer = setTimeout(tick, Math.min(deadline - now, 2_147_483_647));
    };
    timer = setTimeout(tick, Math.min(Math.max(0, deadline - Date.now()), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [config.deadlineAt]);
  const isDeadlinePassed = config.deadlineAt != null && nowTs >= config.deadlineAt;
  const acceptsSubmission = () => config.isOpen && (config.deadlineAt == null || Date.now() < config.deadlineAt);
  const canSubmitNow = Boolean(config.isOpen && !isDeadlinePassed);

  const openConfigModal = () => {
    if (!viewer?.canReview) return;
    setCfgTitle(config.title);
    setCfgDesc(config.description);
    setCfgQqGroup(config.qqGroup);
    setCfgQqNote(config.qqGroupNote);
    setCfgIsOpen(config.isOpen);
    setCfgRequireQq(requireQq);
    setCfgDeadline(toDatetimeLocalValue(config.deadlineAt));
    setCfgMaxPerUser(config.maxPerUser);
    setConfigOpen(true);
  };

  const handleSaveConfig = async () => {
    if (!viewer?.canReview) return;
    if (!cfgTitle.trim()) {
      toast.error('请填写活动模块标题');
      return;
    }
    setSavingConfig(true);
    try {
      const deadlineAt = cfgDeadline ? new Date(cfgDeadline).getTime() : null;
      await saveEventReviewConfigApi(postId, {
        title: cfgTitle.trim(),
        description: cfgDesc.trim(),
        qqGroup: cfgQqGroup.trim(),
        qqGroupNote: cfgQqNote.trim(),
        isOpen: cfgIsOpen,
        requireQq: cfgRequireQq,
        deadlineAt: deadlineAt && Number.isFinite(deadlineAt) ? deadlineAt : null,
        maxPerUser: Math.max(1, Math.min(10, Math.round(cfgMaxPerUser) || 1)),
      });
      toast.success('谱面审核配置已保存');
      setConfigOpen(false);
      await onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleAddReviewer = async () => {
    if (!canManageReviewers) return;
    const id = Number(newReviewerOsuId.trim());
    if (!Number.isSafeInteger(id) || id <= 0) {
      toast.error('请输入有效的 osu! 用户 ID');
      return;
    }
    const role: EventReviewReviewerRole = viewer.isAdmin ? newReviewerRole : 'reviewer';
    setReviewerBusy(true);
    try {
      await addEventReviewReviewerApi(postId, id, role);
      setNewReviewerOsuId('');
      toast.success(role === 'lead' ? '已添加主审' : '已添加审核员');
      await onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '添加失败');
    } finally {
      setReviewerBusy(false);
    }
  };

  const handleUpdateReviewerRole = async (osuId: number, role: EventReviewReviewerRole) => {
    if (!viewer.isAdmin || reviewerBusy) return;
    setReviewerBusy(true);
    setUpdatingReviewerOsuId(osuId);
    try {
      await updateEventReviewReviewerRoleApi(postId, osuId, role);
      toast.success(role === 'lead' ? '已设为主审' : '已降为审核员');
      await onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '更新层级失败');
    } finally {
      setReviewerBusy(false);
      setUpdatingReviewerOsuId(null);
    }
  };

  const handleRemoveReviewer = async (osuId: number) => {
    if (!canManageReviewers || reviewerBusy) return;
    const confirmed = await confirmDialog({
      title: '确认移除审核员？',
      description: '移除后该用户将不再拥有此活动的审核权限。',
      confirmLabel: '确认移除',
      tone: 'danger',
    });
    if (!confirmed) return;
    setReviewerBusy(true);
    try {
      await removeEventReviewReviewerApi(postId, osuId);
      toast.success('已移除审核员');
      await onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '移除失败');
    } finally {
      setReviewerBusy(false);
    }
  };

  const handleSubmit = async () => {
    if (!acceptsSubmission()) { toast.error('活动已关闭或已截止'); return; }
    if (requireQq && !confirmedInGroup) {
      toast.error('仅限已加入活动 QQ 群的成员投稿，请先勾选确认已加群');
      return;
    }
    const qq = qqNumber.trim();
    if ((requireQq || qq !== '') && !/^[1-9]\d{4,14}$/.test(qq)) {
      toast.error('请填写有效的 5~15 位 QQ 号');
      return;
    }
    if (submitMode === 'link' && !osuUrl.trim()) {
      toast.error('请填写 osu! 谱面链接');
      return;
    }
    if (submitMode === 'osz' && !oszFile) {
      toast.error('请选择 .osz 谱面压缩包');
      return;
    }
    setSubmitting(true);
    try {
      if (submitMode === 'link') {
        await submitEventReviewLinkApi(postId, { osuUrl: osuUrl.trim(), qqNumber: qq, note: note.trim() });
      } else if (oszFile) {
        await submitEventReviewOszApi(postId, { file: oszFile, qqNumber: qq, note: note.trim() });
      }
      toast.success('投稿成功，请等待审核员审核');
      closeSubmit();
      setOsuUrl('');
      setConfirmedForContext(null);
      setNote('');
      await onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '投稿失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveReview = async (sub: EventReviewSubmission) => {
    const myNote =
      user && sub.reviewNotes
        ? sub.reviewNotes.find((n) => n.reviewer.osuId === user.osu_id)
        : undefined;
    const draft = reviewDrafts[sub.id] ?? {
      vote: myNote?.vote ?? 'comment',
      reviewNote: myNote?.note ?? (user && sub.reviewer?.osuId === user.osu_id ? sub.reviewNote : ''),
    };
    const isFinalizer = sub.canFinalize ?? canFinalizeAny;
    setReviewDrafts((prev) => ({ ...prev, [sub.id]: { ...(prev[sub.id] ?? draft), saving: true } }));
    try {
      await reviewEventSubmissionApi(
        postId,
        sub.id,
        isFinalizer
          ? { reviewNote: draft.reviewNote }
          : { vote: draft.vote, reviewNote: draft.reviewNote },
      );
      toast.success('已保存我的审核意见');
      await onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存审核意见失败');
    } finally {
      setReviewDrafts((prev) => ({
        ...prev,
        [sub.id]: { ...(prev[sub.id] ?? draft), saving: false },
      }));
    }
  };

  const handleFinalizeStatus = async (
    sub: EventReviewSubmission,
    status: EventReviewSubmissionStatus,
  ) => {
    if (finalizingSubId || sub.status === status) return;
    setFinalizingSubId(sub.id);
    try {
      await reviewEventSubmissionApi(postId, sub.id, { status });
      toast.success(`已将最终状态设为「${STATUS_LABELS[status]}」`);
      await onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '更新最终状态失败');
    } finally {
      setFinalizingSubId(null);
    }
  };

  const handleWithdraw = async (sub: EventReviewSubmission) => {
    if (withdrawingIds.has(sub.id)) return;
    const confirmed = await confirmDialog({
      title: '确认撤回投稿？',
      description: '撤回后将删除投稿记录、关联谱面附件及审核意见，且无法恢复。',
      confirmLabel: '确认撤回',
      tone: 'danger',
    });
    if (!confirmed) return;
    setWithdrawingIds(prev => new Set(prev).add(sub.id));
    try {
      await deleteEventSubmissionApi(postId, sub.id);
      toast.success('已撤回投稿');
      await onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '撤回失败');
    } finally {
      setWithdrawingIds(prev => {
        const next = new Set(prev);
        next.delete(sub.id);
        return next;
      });
    }
  };

  const copyText = (text: string, okMsg: string) => {
    void navigator.clipboard.writeText(text).then(
      () => toast.success(okMsg),
      () => toast.error('复制失败，请手动复制'),
    );
  };

  return (
    <div className="ne-section ef-review-module" aria-label="谱面审核投稿面板">
      <section className="ne-hero">
        <div className="ne-hero-top">
          <div className="ne-hero-title-wrap">
            <div className="ne-hero-badges">
              <StatusBadge tone={canSubmitNow ? 'success' : 'neutral'}>
                {canSubmitNow ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                {canSubmitNow ? '征稿进行中' : isDeadlinePassed ? '已截止' : '暂未开放'}
              </StatusBadge>
              {config.qqGroup ? (
                <button
                  type="button"
                  className="ne-qq-pill"
                  onClick={() => copyText(config.qqGroup, `已复制活动 QQ 群号：${config.qqGroup}`)}
                  title="点击复制 QQ 群号"
                >
                  <span>活动 QQ 群：{config.qqGroup}</span>
                  <Copy className="h-3 w-3 text-[#FF66AB]" />
                </button>
              ) : (
                <span className="ne-qq-pill">活动 QQ 群：待管理员配置</span>
              )}
            </div>
          </div>

          <div className="ne-hero-actions">
            {user ? (
              <button
                type="button"
                className="mq-btn mq-btn-primary"
                disabled={!canSubmitNow || viewer.myActiveCount >= config.maxPerUser}
                onClick={() => {
                  setConfirmedForContext(null);
                  if (!acceptsSubmission()) { toast.error('活动已关闭或已截止'); return; }
                  setSubmitOpen(true);
                }}
              >
                <Plus className="h-4 w-4" />
                投稿谱面
              </button>
            ) : (
              <a className="mq-btn mq-btn-primary" href={loginUrlFor(`/events/${postId}`)}>
                <LogIn className="h-4 w-4" />
                使用 osu! 登录投稿
              </a>
            )}
            {viewer.canReview && (
              <button type="button" className="mq-btn" onClick={openConfigModal}>
                <Settings className="h-4 w-4" />
                审核配置
              </button>
            )}
            <button type="button" className="mq-btn" onClick={() => setReviewersOpen(true)}>
              <Users className="h-4 w-4" />
              {canManageReviewers ? `审核员权限 (${data.reviewers.length})` : `审核员 (${data.reviewers.length})`}
            </button>
          </div>
        </div>

        {config.description && <p className="ne-rules">{config.description}</p>}

        <div className="ne-hero-meta">
          <span>截止：{formatDeadline(config.deadlineAt)}</span>
          {user ? (
            <span>
              我的投稿 {viewer.myActiveCount} / {config.maxPerUser}
            </span>
          ) : (
            <span>每人限投 {config.maxPerUser} 张</span>
          )}
          {config.qqGroupNote && <span>{config.qqGroupNote}</span>}
        </div>
      </section>

      <div className="ne-filter-bar">
        <div className="ne-filter-pills">
          <button
            type="button"
            className={`mq-pill ${filter === 'all' ? 'is-active' : ''}`}
            onClick={() => setFilter('all')}
          >
            全部 ({data.counts.all})
          </button>
          <button
            type="button"
            className={`mq-pill ${filter === 'pending' ? 'is-active' : ''}`}
            onClick={() => setFilter('pending')}
          >
            待审核 ({data.counts.pending})
          </button>
          <button
            type="button"
            className={`mq-pill ${filter === 'approved' ? 'is-active' : ''}`}
            onClick={() => setFilter('approved')}
          >
            已通过 ({data.counts.approved})
          </button>
          <button
            type="button"
            className={`mq-pill ${filter === 'rejected' ? 'is-active' : ''}`}
            onClick={() => setFilter('rejected')}
          >
            未通过 ({data.counts.rejected})
          </button>
          {user && (
            <button
              type="button"
              className={`mq-pill ${filter === 'mine' ? 'is-active' : ''}`}
              onClick={() => setFilter('mine')}
            >
              我的投稿
            </button>
          )}
        </div>
        <button type="button" className="mq-btn" onClick={() => void onRefresh()} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          刷新投稿
        </button>
      </div>

      {filteredSubmissions.length === 0 ? (
        <div className="mq-empty">
          <Music2 className="h-8 w-8 text-zinc-500" />
          <p>当前筛选下暂无投稿谱面</p>
        </div>
      ) : (() => {
        const renderSubmissionCard = (sub: EventReviewSubmission) => {
            const previewRec = toPreviewRec(sub);
            const previewKey = `event-review:${postId}:${sub.id}`;
            const previewPlaying = beatmapPreviewId() === previewKey && Boolean(sub.previewUrl);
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
            const myOwnReviewNote =
              myNoteRecord?.note ??
              (user && sub.reviewer?.osuId === user.osu_id ? sub.reviewNote : '');
            const draft = reviewDrafts[sub.id] ?? {
              vote: (myNoteRecord?.vote ?? 'comment') as EventReviewVote,
              reviewNote: myOwnReviewNote,
            };
            const canFinalize = sub.canFinalize ?? canFinalizeAny;
            const approveVotes = sub.voteCounts?.approve ?? 0;
            const rejectVotes = sub.voteCounts?.reject ?? 0;
            const panelOpen = Boolean(expandedPanels[sub.id]);
            const oszUrl = eventSubmissionOszUrl(postId, sub.id);
            const editorUrl = sub.osuUrl && sub.beatmapId && sub.beatmapId > 0 && Number.isInteger(sub.beatmapId)
              ? sub.osuUrl.split('#')[0] + '#osu/' + sub.beatmapId : sub.osuUrl;
            const openInEditor = (seekMs?: number) => {
              if (sub.sourceType === 'link' && editorUrl) {
                queueBeatmapEditorIntent(editorUrl, { kind: 'event_review', postId, submissionId: sub.id, accountId: user?.osu_id ?? null }, seekMs);
                setView('editor');
                return;
              }
              if (sub.canAccessOsz) {
                queueBeatmapOszEditorIntent(oszUrl, sub.oszFilename || 'submission.osz', {
                  beatmapId: sub.beatmapId,
                  setId: sub.beatmapsetId,
                  source: { kind: 'event_review', postId, submissionId: sub.id, accountId: user?.osu_id ?? null },
                  seekMs,
                });
                setView('editor');
              }
            };
            return (
              <article
                key={sub.id}
                className={`ne-card ${activeCardId === sub.id ? 'is-active' : ''}`}
                onPointerDownCapture={() => setActiveCardId(sub.id)}
              >
                <div className="ne-card-main">
                  <div className="ne-cover">
                    {sub.background && !(failedCovers.scope === data && failedCovers.urls.has(sub.background)) ? (
                      <img
                        src={sub.background}
                        alt={sub.title || '谱面封面'}
                        onError={() => {
                          const url = sub.background;
                          if (!url) return;
                          setFailedCovers((prev) => {
                            const base = prev.scope === data ? prev.urls : new Set<string>();
                            if (base.has(url)) return prev;
                            const next = new Set(base);
                            next.add(url);
                            return { scope: data, urls: next };
                          });
                        }}
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-zinc-500">
                        <Music2 className="h-5 w-5" />
                      </div>
                    )}
                    {sub.previewUrl && (
                      <button
                        type="button"
                        className={`ne-cover-play ${previewPlaying ? 'is-playing' : ''}`}
                        onClick={() => toggleBeatmapPreview(previewRec, previewKey)}
                        aria-label={previewPlaying ? '暂停试听' : '试听谱面'}
                        aria-pressed={previewPlaying}
                      >
                        <PlayPauseMorphIcon playing={previewPlaying} className="ne-cover-play-icon h-4 w-4" />
                      </button>
                    )}
                  </div>

                  <div className="ne-card-body">
                    <div className="ne-card-head">
                      <h4 className="ne-card-title">
                        {sub.artist ? `${sub.artist} - ` : ''}
                        {sub.title || sub.oszFilename || '未命名谱面'}
                      </h4>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {(approveVotes > 0 || rejectVotes > 0) && (
                          <span className="ne-vote-summary" title="审核员表决汇总">
                            {approveVotes > 0 && (
                              <span className="ne-vote-count is-approve">✓ {approveVotes}</span>
                            )}
                            {rejectVotes > 0 && (
                              <span className="ne-vote-count is-reject">✕ {rejectVotes}</span>
                            )}
                          </span>
                        )}
                        <span className={`ne-sub-status ${sub.status}`}>
                          {sub.status === 'pending' && <Clock className="h-3 w-3" />}
                          {sub.status === 'approved' && <CheckCircle2 className="h-3 w-3" />}
                          {sub.status === 'rejected' && <XCircle className="h-3 w-3" />}
                          {STATUS_LABELS[sub.status]}
                        </span>
                      </div>
                    </div>

                    <div className="ne-card-sub">
                      {sub.mapper && <span>Mapper: {sub.mapper}</span>}
                      {sub.difficulty && <span>难度: {sub.difficulty}</span>}
                      {sub.stars != null && <span>★ {sub.stars.toFixed(2)}</span>}
                      {sub.bpm != null && <span>{Math.round(sub.bpm)} BPM</span>}
                      <span>{sub.sourceType === 'osz' ? '来源: .osz 上传' : '来源: osu! 链接'}</span>
                    </div>

                    <div className="ne-submitter-row">
                      {sub.submitter.avatar && (
                        <img className="ne-avatar" src={sub.submitter.avatar} alt={sub.submitter.username} />
                      )}
                      <span>投稿人：{sub.submitter.username}</span>
                      <span className="text-zinc-500">{formatRelTime(sub.createdAt)}</span>
                      {sub.qqNumber && (
                        <button
                          type="button"
                          className="ne-qq-pill"
                          onClick={() => copyText(sub.qqNumber!, `已复制 QQ 号：${sub.qqNumber}`)}
                          title="点击复制 QQ 号"
                        >
                          <span>QQ: {sub.qqNumber}</span>
                          <Copy className="h-3 w-3 text-[#FF66AB]" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {sub.note && <div className="ne-note-box">投稿备注：{sub.note}</div>}

                <div className="ne-card-actions">
                  <div className="ne-action-group">
                    {safeHttpUrl(sub.osuUrl) && (
                      <a className="mq-btn" href={safeHttpUrl(sub.osuUrl)} target="_blank" rel="noreferrer">
                        <ExternalLink className="h-3.5 w-3.5" />
                        在 osu! 打开
                      </a>
                    )}
                    {sub.sourceType === 'link' && sub.osuUrl && (
                      <button
                        type="button"
                        className="mq-btn"
                        onClick={() => openInEditor()}
                      >
                        <FilePenLine className="h-3.5 w-3.5" />
                        在编辑器打开
                      </button>
                    )}
                    {sub.canAccessOsz && (
                      <>
                        <a className="mq-btn" href={oszUrl} download={sub.oszFilename || 'submission.osz'}>
                          <Download className="h-3.5 w-3.5" />
                          下载 .osz
                        </a>
                        <button
                          type="button"
                          className="mq-btn"
                          onClick={() => {
                            queueBeatmapOszEditorIntent(oszUrl, sub.oszFilename || 'submission.osz', {
                              beatmapId: sub.beatmapId,
                              setId: sub.beatmapsetId,
                              source: { kind: 'event_review', postId, submissionId: sub.id, accountId: user?.osu_id ?? null },
                            });
                            setView('editor');
                          }}
                        >
                          <FilePenLine className="h-3.5 w-3.5" />
                          在编辑器打开
                        </button>
                      </>
                    )}
                    {(reviewNotesList.length > 0 || sub.canReview) && (
                      <button
                        type="button"
                        className={`mq-btn ne-review-drawer-btn ${panelOpen ? 'is-open' : ''}`}
                        aria-expanded={panelOpen}
                        onClick={() =>
                          setExpandedPanels((prev) => ({ ...prev, [sub.id]: !prev[sub.id] }))
                        }
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                        {reviewNotesList.length > 0
                          ? `审核意见 (${reviewNotesList.length})`
                          : '填写审核意见'}
                        <ChevronRight
                          className={`h-3.5 w-3.5 ne-drawer-chevron ${panelOpen ? 'is-open' : ''}`}
                        />
                      </button>
                    )}
                  </div>

                  <div className="ne-action-group">
                    {sub.canWithdraw && (
                      <button
                        type="button"
                        className="mq-btn text-red-300"
                        onClick={() => void handleWithdraw(sub)}
                        disabled={withdrawingIds.has(sub.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        撤回投稿
                      </button>
                    )}
                  </div>
                </div>

                {(reviewNotesList.length > 0 || sub.canReview) && (
                  <div
                    className={`ne-review-drawer-wrap ${panelOpen ? 'is-open' : ''}`}
                    aria-hidden={!panelOpen}
                  >
                    <div className="ne-review-drawer-inner">
                      <div className="ne-review-drawer">
                    {reviewNotesList.length > 0 && (
                      <div className="ne-review-notes-list">
                        {reviewNotesList.map((item) => {
                          const noteKey = `${sub.id}:${item.reviewer.osuId}`;
                          const hasBody = item.note.trim().length > 0;
                          const isExpanded = hasBody && Boolean(expandedReviewNotes[noteKey]);
                          const isMe = Boolean(user && item.reviewer.osuId === user.osu_id);
                          const vote: EventReviewVote = item.vote ?? 'comment';
                          return (
                            <div key={noteKey} className="ne-review-note-item">
                              <button
                                type="button"
                                className={`ne-review-note-toggle ${hasBody ? '' : 'is-empty-note'}`}
                                aria-expanded={hasBody ? isExpanded : undefined}
                                disabled={!hasBody}
                                onClick={() =>
                                  hasBody &&
                                  setExpandedReviewNotes((prev) => ({ ...prev, [noteKey]: !prev[noteKey] }))
                                }
                              >
                                {hasBody ? (
                                  isExpanded ? (
                                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                                  )
                                ) : (
                                  <span className="w-3.5 shrink-0" />
                                )}
                                {item.reviewer.avatar && (
                                  <img className="ne-avatar" src={item.reviewer.avatar} alt={item.reviewer.username} />
                                )}
                                <span className="font-medium text-zinc-100 truncate">
                                  {item.reviewer.username}
                                </span>
                                <span className={`ne-vote-badge is-${vote}`}>
                                  {VOTE_LABELS[vote]}
                                </span>
                                {isMe && <span className="ne-review-note-me">我</span>}
                                {!hasBody && (
                                  <span className="text-[11px] text-zinc-500 shrink-0">未留评语</span>
                                )}
                                <span className="ml-auto text-[11px] text-zinc-500 shrink-0">
                                  {formatRelTime(item.updatedAt)}
                                </span>
                              </button>
                              {isExpanded && (
                                <div className="ne-review-note-body">
                                  <EventMarkdownBody
                                    content={item.note}
                                    onTimestampClick={(ms) => openInEditor(ms)}
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {sub.canReview && (
                      <div className="ne-review-panel">
                        <div className="ne-review-panel-head">
                          <span className="ne-review-panel-title">
                            {canFinalize ? '审核评语' : '我的审核'}
                          </span>
                          {!canFinalize && (
                            <div className="ne-review-seg" role="group" aria-label="个人表决">
                              {(['comment', 'approve', 'reject'] as const).map((vt) => (
                                <button
                                  key={vt}
                                  type="button"
                                  className={`ne-review-seg-btn is-vote-${vt} ${draft.vote === vt ? 'is-on' : ''}`}
                                  aria-pressed={draft.vote === vt}
                                  disabled={draft.saving}
                                  onClick={() =>
                                    setReviewDrafts((prev) => ({
                                      ...prev,
                                      [sub.id]: { ...(prev[sub.id] ?? draft), vote: vt },
                                    }))
                                  }
                                >
                                  {VOTE_LABELS[vt]}
                                </button>
                              ))}
                            </div>
                          )}
                          <button
                            type="button"
                            className="mq-btn mq-btn-primary ne-review-save"
                            disabled={draft.saving}
                            onClick={() => void handleSaveReview(sub)}
                          >
                            {draft.saving ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Save className="h-3.5 w-3.5" />
                            )}
                            保存意见
                          </button>
                        </div>
                        <EventMarkdownEditor
                          compact
                          rows={3}
                          maxLength={5000}
                          value={draft.reviewNote}
                          placeholder="填写我的审核评语（支持 Markdown、粘贴图片及 osu! 时间轴如 00:32:100）"
                          onChange={(next) =>
                            setReviewDrafts((prev) => ({
                              ...prev,
                              [sub.id]: { ...(prev[sub.id] ?? draft), reviewNote: next },
                            }))
                          }
                          onTimestampClick={(ms) => openInEditor(ms)}
                        />
                      </div>
                    )}
                      </div>
                    </div>
                  </div>
                )}

                {canFinalize && (
                  <div className="ne-finalize-bar">
                    <span className="ne-review-panel-title">最终状态</span>
                    <div className="ne-review-seg" role="group" aria-label="最终审核状态">
                      {(['pending', 'approved', 'rejected'] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          className={`ne-review-seg-btn is-${st} ${sub.status === st ? 'is-on' : ''}`}
                          aria-pressed={sub.status === st}
                          disabled={finalizingSubId === sub.id || sub.status === st}
                          onClick={() => void handleFinalizeStatus(sub, st)}
                        >
                          {STATUS_LABELS[st]}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </article>
            );
          };

          if (!isSingleCol && filteredSubmissions.length > 1) {
            const leftCol = filteredSubmissions.filter((_, idx) => idx % 2 === 0);
            const rightCol = filteredSubmissions.filter((_, idx) => idx % 2 === 1);
            return (
              <div className="ne-list">
                <div className="ne-list-col">{leftCol.map(renderSubmissionCard)}</div>
                <div className="ne-list-col">{rightCol.map(renderSubmissionCard)}</div>
              </div>
            );
          }

          return <div className="ne-list">{filteredSubmissions.map(renderSubmissionCard)}</div>;
        })()}

      {/* 投稿弹窗 */}
      {submitOpen && renderModalPortal(
        <div
          className="mq-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="投稿谱面"
          onClick={() => !submitting && closeSubmit()}
        >
          <div className="mq-modal" onClick={(e) => e.stopPropagation()}>
            <div className="mq-modal-head">
              <h2>投稿谱面到活动</h2>
              <button
                type="button"
                className="mq-icon-btn"
                disabled={submitting}
                onClick={closeSubmit}
                aria-label="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mq-modal-body">
              {requireQq && (
                <div className="ef-submit-group-notice">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#FF66AB]" />
                  <div>
                    <strong>仅限已加入活动 QQ 群的成员投稿</strong>
                    <p>
                      {config.qqGroup
                        ? `本活动仅面向已加入 QQ 群（${config.qqGroup}）的群成员开放，请填写你在群内使用的 QQ 号供审核员核对成员身份。`
                        : '本活动仅面向已加入活动 QQ 群的成员开放，请填写你在群内使用的 QQ 号供审核员核对成员身份。'}
                    </p>
                  </div>
                </div>
              )}

              <div className="mq-mode-switch">
                <button
                  type="button"
                  className={`mq-pill ${submitMode === 'link' ? 'is-active' : ''}`}
                  onClick={() => {
                    setSubmitMode('link');
                    setOszFile(null);
                  }}
                >
                  <Link2 className="h-3.5 w-3.5" />
                  osu! 谱面链接
                </button>
                <button
                  type="button"
                  className={`mq-pill ${submitMode === 'osz' ? 'is-active' : ''}`}
                  onClick={() => setSubmitMode('osz')}
                >
                  <FileArchive className="h-3.5 w-3.5" />
                  上传 .osz 压缩包
                </button>
              </div>

              {submitMode === 'link' ? (
                <label className="mq-field">
                  <span>osu! 谱面链接</span>
                  <input
                    className="mq-input"
                    placeholder="https://osu.ppy.sh/beatmapsets/..."
                    value={osuUrl}
                    onChange={(e) => setOsuUrl(e.target.value)}
                  />
                </label>
              ) : (
                <label className="mq-field">
                  <span>选择 .osz 文件（最大 50 MB）</span>
                  <input
                    key="osz"
                    type="file"
                    accept=".osz"
                    className="mq-input"
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      if (f && f.size > EVENT_POST_OSZ_MAX_BYTES) {
                        e.target.value = '';
                        setOszFile(null);
                        toast.error('文件大小不能超过 50 MB');
                        return;
                      }
                      setOszFile(f);
                    }}
                  />
                </label>
              )}

              <label className="mq-field">
                <span>{requireQq ? '群内 QQ 号（必填，仅管理员、审核员与你本人可见）' : '联系 QQ 号（选填，仅管理员、审核员与你本人可见）'}</span>
                <input
                  className="mq-input"
                  inputMode="numeric"
                  placeholder={requireQq ? '请输入你已在群内使用的 5~15 位 QQ 号，供核对群成员身份' : '选填，5~15 位 QQ 号，便于审核员联系'}
                  value={qqNumber}
                  onChange={(e) => setQqNumber(requireQq ? e.target.value.replace(/\D/g, '').slice(0, 15) : e.target.value)}
                />
              </label>

              {requireQq && (
                <label className="ef-submit-group-check">
                  <HsbCheckbox
                    checked={confirmedInGroup}
                    onCheckedChange={(checked) => setConfirmedForContext(checked ? confirmContext : null)}
                  />
                  <span>
                    {config.qqGroup
                      ? `我确认已加入活动 QQ 群（${config.qqGroup}），并填写了本人在群内的 QQ 号`
                      : '我确认已加入活动 QQ 群，并填写了本人在群内的 QQ 号'}
                  </span>
                </label>
              )}

              <label className="mq-field">
                <span>投稿备注（选填）</span>
                <textarea
                  className="mq-textarea"
                  rows={3}
                  maxLength={500}
                  placeholder="可填写创作背景、难点说明或希望重点反馈的部分"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
            </div>
            <div className="mq-modal-foot">
              <button
                type="button"
                className="mq-btn"
                onClick={closeSubmit}
                disabled={submitting}
              >
                取消
              </button>
              <button
                type="button"
                className="mq-btn mq-btn-primary"
                onClick={() => void handleSubmit()}
                disabled={submitting}
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                确认投稿
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 管理员活动配置弹窗 */}
      {configOpen && renderModalPortal(
        <div
          className="mq-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="编辑谱面审核配置"
          onClick={() => !savingConfig && setConfigOpen(false)}
        >
          <div className="mq-modal" onClick={(e) => e.stopPropagation()}>
            <div className="mq-modal-head">
              <h2>谱面审核模块配置</h2>
              <button
                type="button"
                className="mq-icon-btn"
                disabled={savingConfig}
                onClick={() => setConfigOpen(false)}
                aria-label="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mq-modal-body">
              <label className="mq-field">
                <span>模块标题</span>
                <input
                  className="mq-input"
                  maxLength={80}
                  value={cfgTitle}
                  onChange={(e) => setCfgTitle(e.target.value)}
                />
              </label>
              <label className="mq-field">
                <span>投稿规则简述（选填）</span>
                <textarea
                  className="mq-textarea"
                  rows={4}
                  maxLength={2000}
                  value={cfgDesc}
                  onChange={(e) => setCfgDesc(e.target.value)}
                />
              </label>
              <label className="mq-field">
                <span>活动 QQ 群号</span>
                <input
                  className="mq-input"
                  maxLength={40}
                  placeholder="例如：123456789"
                  value={cfgQqGroup}
                  onChange={(e) => setCfgQqGroup(e.target.value)}
                />
              </label>
              <label className="mq-field">
                <span>群内说明（选填）</span>
                <input
                  className="mq-input"
                  maxLength={200}
                  placeholder="例如：仅限已加入活动群的成员投稿，请填写群内 QQ 号以便核对"
                  value={cfgQqNote}
                  onChange={(e) => setCfgQqNote(e.target.value)}
                />
              </label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="mq-field">
                  <span>截止时间（留空为长期开放）</span>
                  <input
                    type="datetime-local"
                    className="mq-input"
                    value={cfgDeadline}
                    onChange={(e) => setCfgDeadline(e.target.value)}
                  />
                </label>
                <label className="mq-field">
                  <span>每人有效投稿上限（1~10）</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    className="mq-input"
                    value={cfgMaxPerUser}
                    onChange={(e) => setCfgMaxPerUser(Number(e.target.value))}
                  />
                </label>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-200 select-none">
                <HsbCheckbox
                  checked={cfgIsOpen}
                  onCheckedChange={(checked) => setCfgIsOpen(checked)}
                />
                <span>开放投稿（关闭后停止接受新投稿）</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-200 select-none">
                <HsbCheckbox
                  checked={cfgRequireQq}
                  onCheckedChange={(checked) => setCfgRequireQq(checked)}
                />
                <span>投稿时要求填写 QQ 号并确认已加群（关闭后不强制要求 QQ 号）</span>
              </label>
            </div>
            <div className="mq-modal-foot">
              <button
                type="button"
                className="mq-btn"
                onClick={() => setConfigOpen(false)}
                disabled={savingConfig}
              >
                取消
              </button>
              <button
                type="button"
                className="mq-btn mq-btn-primary"
                onClick={() => void handleSaveConfig()}
                disabled={savingConfig}
              >
                {savingConfig ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                保存配置
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 审核员弹窗 */}
      {reviewersOpen && renderModalPortal(
        <div
          className="mq-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={canManageReviewers ? '管理活动审核员' : '活动审核员'}
          onClick={() => !reviewerBusy && setReviewersOpen(false)}
        >
          <div className="mq-modal" onClick={(e) => e.stopPropagation()}>
            <div className="mq-modal-head">
              <h2>{canManageReviewers ? '管理活动审核员' : '活动审核员'}</h2>
              <button
                type="button"
                className="mq-icon-btn"
                disabled={reviewerBusy}
                onClick={() => setReviewersOpen(false)}
                aria-label="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mq-modal-body">
              {canManageReviewers && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    className="mq-input min-w-[140px] flex-1"
                    inputMode="numeric"
                    placeholder="输入 osu! 用户 ID"
                    value={newReviewerOsuId}
                    onChange={(e) => setNewReviewerOsuId(e.target.value.replace(/\D/g, ''))}
                  />
                  {viewer.isAdmin && (
                    <div className="ne-reviewer-role-toggle" role="group" aria-label="选择审核层级">
                      {(['reviewer', 'lead'] as const).map((roleOption) => (
                        <button
                          key={roleOption}
                          type="button"
                          className={`ne-reviewer-role-btn ${newReviewerRole === roleOption ? 'is-active' : ''}`}
                          onClick={() => setNewReviewerRole(roleOption)}
                          disabled={reviewerBusy}
                        >
                          {roleOption === 'lead' ? '主审' : '审核员'}
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    className="mq-btn mq-btn-primary"
                    onClick={() => void handleAddReviewer()}
                    disabled={reviewerBusy}
                  >
                    <Plus className="h-4 w-4" />
                    添加
                  </button>
                </div>
              )}
              <div className="ne-reviewer-list">
                {data.reviewers.length === 0 ? (
                  <p className="text-xs text-zinc-500">暂未添加额外审核员</p>
                ) : (
                  data.reviewers.map((r) => {
                    const isLeadMember = r.role === 'lead';
                    const canRemoveMember = viewer.isAdmin || (Boolean(viewer.isLead) && !isLeadMember);
                    const isUpdatingThis = updatingReviewerOsuId === r.osuId;
                    return (
                      <div key={r.osuId} className="ne-reviewer-item">
                        <div className="flex items-center gap-2 min-w-0">
                          {r.avatar && <img className="ne-avatar" src={r.avatar} alt={r.username} />}
                          <span className="truncate text-sm text-zinc-100">{r.username}</span>
                          <span className="text-xs text-zinc-500">#{r.osuId}</span>
                          {!viewer.isAdmin && (
                            <span className={`ne-role-badge ${isLeadMember ? 'is-lead' : 'is-reviewer'}`}>
                              {isLeadMember ? '主审' : '审核员'}
                            </span>
                          )}
                        </div>
                        {(viewer.isAdmin || canRemoveMember) && (
                          <div className="ne-reviewer-actions">
                            {viewer.isAdmin && (
                              <div className="ne-reviewer-role-toggle is-compact" role="group" aria-label={`切换 ${r.username} 审核层级`}>
                                {(['reviewer', 'lead'] as const).map((roleOption) => {
                                  const active = r.role === roleOption;
                                  return (
                                    <button
                                      key={roleOption}
                                      type="button"
                                      className={`ne-reviewer-role-btn ${active ? 'is-active' : ''}`}
                                      aria-pressed={active}
                                      disabled={reviewerBusy}
                                      onClick={() => {
                                        if (!active) void handleUpdateReviewerRole(r.osuId, roleOption);
                                      }}
                                    >
                                      {isUpdatingThis && !active ? '切换中...' : roleOption === 'lead' ? '主审' : '审核员'}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                            {canRemoveMember && (
                              <button
                                type="button"
                                className="mq-btn text-red-300"
                                onClick={() => void handleRemoveReviewer(r.osuId)}
                                disabled={reviewerBusy}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                移除
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
            <div className="mq-modal-foot">
              <button type="button" className="mq-btn" disabled={reviewerBusy} onClick={() => setReviewersOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
