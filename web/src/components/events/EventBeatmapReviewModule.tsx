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
  FileText,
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
  fetchEventReviewsPage,
  removeEventReviewReviewerApi,
  reviewEventSubmissionApi,
  saveEventReviewConfigApi,
  submitEventFormApi,
  submitEventReviewLinkApi,
  submitEventReviewOszApi,
  updateEventReviewReviewerRoleApi,
  type EventReviewDetailResponse,
  type EventReviewReviewerRole,
  type EventReviewSubmission,
  type EventReviewSubmissionStatus,
  type EventReviewVote,
} from '@/lib/eventPostsApi';
import {
  buildSubmissionAnswerItems,
  exportSubmissionsToCsv,
  getBeatmapBlock,
  isDisplayBlock,
  isInputBlock,
  legacyConfigToFormSchema,
  stripDuplicateLegacyNotice,
  validateAndNormalizeFormAnswers,
  validateAndNormalizeFormSchema,
  type EventFormAnswers,
  type EventFormSchema,
} from '@/lib/eventFormSchema';
import type { BeatmapRecommendation } from '@/types';
import EventFormBuilder from './EventFormBuilder';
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

  // Submit modal (shared for dynamic forms and legacy beatmap submissions)
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitMode, setSubmitMode] = useState<'link' | 'osz'>('link');
  const [osuUrl, setOsuUrl] = useState('');
  const [oszFile, setOszFile] = useState<File | null>(null);
  const [qqNumber, setQqNumber] = useState('');
  const [confirmedForContext, setConfirmedForContext] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [formDraft, setFormDraft] = useState<EventFormAnswers>({});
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

  // Admin config modal (Google Forms builder)
  const [configOpen, setConfigOpen] = useState(false);
  const [cfgTitle, setCfgTitle] = useState('');
  const [cfgDesc, setCfgDesc] = useState('');
  const [cfgIsOpen, setCfgIsOpen] = useState(true);
  const [cfgDeadline, setCfgDeadline] = useState('');
  const [cfgMaxPerUser, setCfgMaxPerUser] = useState(1);
  const [cfgSchema, setCfgSchema] = useState<EventFormSchema>(() => legacyConfigToFormSchema(null));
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
      if (e.key !== 'Escape' || document.querySelector('[data-testid="hsb-confirm-dialog"]') || document.querySelector('[data-hsb-datetime-picker="open"]')) return;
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

  const { config, viewer } = data;
  const hasCustomSchema = Boolean(config.formSchema);
  const effectiveSchema = useMemo(
    () => stripDuplicateLegacyNotice(config.formSchema ?? legacyConfigToFormSchema(config), config.description),
    [config],
  );
  const beatmapBlock = useMemo(() => getBeatmapBlock(effectiveSchema), [effectiveSchema]);
  const hasBeatmap = Boolean(beatmapBlock);
  const reviewEnabled = effectiveSchema.enableReview;
  const displayBlocks = useMemo(
    () => effectiveSchema.blocks.filter(isDisplayBlock),
    [effectiveSchema],
  );
  const inputBlocks = useMemo(
    () => effectiveSchema.blocks.filter(isInputBlock),
    [effectiveSchema],
  );

  const requireQq = !hasCustomSchema && config.requireQq !== false;
  const confirmContext = `${requireQq ? '1' : '0'}:${config.qqGroup}`;
  if (confirmedForContext !== null && confirmedForContext !== confirmContext) {
    setConfirmedForContext(null);
  }
  const confirmedInGroup = confirmedForContext === confirmContext;
  const canManageReviewers = Boolean(viewer.canManageReviewers ?? (viewer.isAdmin || viewer.isLead));
  const canFinalizeAny = Boolean(viewer.canFinalize ?? (viewer.isAdmin || viewer.isLead));

  const filteredSubmissions = useMemo(() => {
    const list = data.submissions;
    if (filter === 'mine') return list.filter((s) => s.isMine);
    if (!reviewEnabled || filter === 'all') return list;
    return list.filter((s) => s.status === filter);
  }, [data.submissions, filter, reviewEnabled]);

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
  const acceptsSubmission = () =>
    config.isOpen && (config.deadlineAt == null || Date.now() < config.deadlineAt);
  const canSubmitNow = Boolean(config.isOpen && !isDeadlinePassed);

  const openSubmitModal = () => {
    setConfirmedForContext(null);
    if (!acceptsSubmission()) {
      toast.error('活动已关闭或已截止');
      return;
    }
    if (beatmapBlock) {
      if (submitMode === 'link' && !beatmapBlock.allowLink && beatmapBlock.allowOsz) setSubmitMode('osz');
      else if (submitMode === 'osz' && !beatmapBlock.allowOsz && beatmapBlock.allowLink) setSubmitMode('link');
    }
    setFormDraft({});
    setOsuUrl('');
    setOszFile(null);
    setNote('');
    setSubmitOpen(true);
  };

  const openConfigModal = () => {
    if (!viewer?.canReview) return;
    setCfgTitle(config.title);
    setCfgDesc(config.description);
    setCfgIsOpen(config.isOpen);
    setCfgDeadline(toDatetimeLocalValue(config.deadlineAt));
    setCfgMaxPerUser(config.maxPerUser);
    setCfgSchema(
      stripDuplicateLegacyNotice(
        config.formSchema ? structuredClone(config.formSchema) : legacyConfigToFormSchema(config),
        config.description,
      ),
    );
    setConfigOpen(true);
  };

  const handleSaveConfig = async () => {
    if (!viewer?.canReview) return;
    if (!cfgTitle.trim()) {
      toast.error('请填写模块标题');
      return;
    }
    let normalizedSchema: EventFormSchema;
    try {
      normalizedSchema = validateAndNormalizeFormSchema(cfgSchema);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '表单配置无效');
      return;
    }
    setSavingConfig(true);
    try {
      const deadlineAt = normalizedSchema.hasDeadline && cfgDeadline ? new Date(cfgDeadline).getTime() : null;
      await saveEventReviewConfigApi(postId, {
        title: cfgTitle.trim(),
        description: cfgDesc.trim(),
        qqGroup: '',
        qqGroupNote: '',
        isOpen: cfgIsOpen,
        requireQq: false,
        deadlineAt: deadlineAt && Number.isFinite(deadlineAt) ? deadlineAt : null,
        maxPerUser: normalizedSchema.hasLimit ? Math.max(1, Math.min(10, Math.round(cfgMaxPerUser) || 1)) : 10,
        formSchema: normalizedSchema,
      });
      toast.success('模块配置已保存');
      setConfigOpen(false);
      await onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSavingConfig(false);
    }
  };

  const [exportingCsv, setExportingCsv] = useState(false);

  const handleExportCsv = async () => {
    if (exportingCsv) return;
    setExportingCsv(true);
    try {
      const merged = new Map<string, EventReviewSubmission>();
      for (const s of data.submissions) merged.set(s.id, s);
      let cursor = data.nextCursor ?? null;
      let pages = 0;
      while (cursor && pages < 100) {
        pages += 1;
        const page = await fetchEventReviewsPage(postId, cursor);
        for (const s of page.submissions) merged.set(s.id, s);
        cursor = page.nextCursor ?? null;
      }
      const csv = exportSubmissionsToCsv(effectiveSchema, [...merged.values()]);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const safeName = (config.title || postId).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeName || 'submissions'}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      if (cursor) toast.warning(`已导出前 ${merged.size} 条记录（达到单次导出页数上限）`);
      else toast.success(`已导出 ${merged.size} 条记录`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '导出 CSV 失败');
    } finally {
      setExportingCsv(false);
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
    if (!acceptsSubmission()) {
      toast.error('活动已关闭或已截止');
      return;
    }

    if (hasCustomSchema) {
      let normalizedAnswers: EventFormAnswers;
      try {
        normalizedAnswers = validateAndNormalizeFormAnswers(effectiveSchema, formDraft);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '请检查必填项');
        return;
      }

      const wantsBeatmap =
        Boolean(beatmapBlock) &&
        (beatmapBlock!.required ||
          (submitMode === 'link' && Boolean(osuUrl.trim())) ||
          (submitMode === 'osz' && Boolean(oszFile)));

      if (wantsBeatmap && beatmapBlock) {
        if (submitMode === 'link' && !osuUrl.trim()) {
          toast.error('请填写 osu! 谱面链接');
          return;
        }
        if (submitMode === 'osz' && !oszFile) {
          toast.error('请选择 .osz 谱面压缩包');
          return;
        }
      }

      setSubmitting(true);
      try {
        if (!wantsBeatmap) {
          await submitEventFormApi(postId, { formAnswers: normalizedAnswers });
        } else if (submitMode === 'link') {
          await submitEventReviewLinkApi(postId, {
            osuUrl: osuUrl.trim(),
            qqNumber: '',
            note: '',
            formAnswers: normalizedAnswers,
          });
        } else if (oszFile) {
          await submitEventReviewOszApi(postId, {
            file: oszFile,
            qqNumber: '',
            note: '',
            formAnswers: normalizedAnswers,
          });
        }
        toast.success(reviewEnabled ? '提交成功，请等待审核' : '提交成功');
        closeSubmit();
        setOsuUrl('');
        setFormDraft({});
        await onRefresh();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : '提交失败');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // Legacy submission flow (for older posts without formSchema)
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
      title: sub.sourceType === 'form' ? '确认撤回提交？' : '确认撤回投稿？',
      description: '撤回后将删除该条提交记录及其关联附件/审核意见，且无法恢复。',
      confirmLabel: '确认撤回',
      tone: 'danger',
    });
    if (!confirmed) return;
    setWithdrawingIds((prev) => new Set(prev).add(sub.id));
    try {
      await deleteEventSubmissionApi(postId, sub.id);
      toast.success('已撤回记录');
      await onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '撤回失败');
    } finally {
      setWithdrawingIds((prev) => {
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

  const renderFormAnswers = (sub: EventReviewSubmission) => {
    const entries = buildSubmissionAnswerItems(inputBlocks, sub);
    if (entries.length === 0) return null;
    const inlineEntries = entries.filter((e) => !e.fullWidth);
    const fullWidthEntries = entries.filter((e) => e.fullWidth);
    const renderAnswerItem = (entry: (typeof entries)[number]) => {
      const hideLabel =
        entry.fullWidth &&
        (entry.key === 'legacy_note' || /^(备注说明|备注)[:：]?$/.test(entry.label.trim()));
      return (
        <div
          key={entry.key}
          className={`ef-answer-item${entry.fullWidth ? ' is-full-width' : ''}`}
          aria-label={hideLabel ? entry.label : undefined}
          title={hideLabel ? entry.label : undefined}
        >
          {!hideLabel && (
            <span className="ef-answer-label">
              {/[:：]\s*$/.test(entry.label) ? entry.label : `${entry.label}：`}
            </span>
          )}
          {entry.copyable ? (
            <div className="ef-answer-value-row">
              <span className="ef-answer-value">{entry.value}</span>
              <button
                type="button"
                className="ef-answer-copy-btn"
                onClick={() => copyText(entry.value, `已复制 ${entry.label.replace(/[:：]\s*$/, '')}：${entry.value}`)}
                title={`复制${entry.label}`}
                aria-label={`复制${entry.label}`}
              >
                <Copy className="h-3 w-3 text-[#FF66AB]" />
              </button>
            </div>
          ) : (
            <span className="ef-answer-value">{entry.value}</span>
          )}
        </div>
      );
    };
    return (
      <div className="ef-answers-grid">
        {inlineEntries.length > 0 && (
          <div className="ef-answers-meta">{inlineEntries.map(renderAnswerItem)}</div>
        )}
        {fullWidthEntries.map(renderAnswerItem)}
      </div>
    );
  };

  const renderDynamicInputBlock = (block: (typeof effectiveSchema.blocks)[number]) => {
    if (block.type === 'text_notice') {
      return (
        <div key={block.id} className="ef-submit-group-notice">
          <div>
            {block.title && <strong>{block.title}</strong>}
            {block.description && <p className="whitespace-pre-wrap">{block.description}</p>}
          </div>
        </div>
      );
    }

    if (block.type === 'info_card') {
      return (
        <div key={block.id} className="ef-info-card">
          <div className="ef-info-card-main">
            {block.title && <span className="ef-info-card-title">{block.title}</span>}
            {block.content && <strong className="ef-info-card-content">{block.content}</strong>}
            {block.description && <span className="ef-info-card-desc">{block.description}</span>}
          </div>
          {block.copyable && block.content && (
            <button
              type="button"
              className="mq-btn text-xs py-1 px-2.5 shrink-0"
              onClick={() => copyText(block.content, `已复制：${block.content}`)}
            >
              <Copy className="h-3 w-3" />
              复制
            </button>
          )}
        </div>
      );
    }

    if (block.type === 'beatmap') {
      return (
        <div key={block.id} className="ef-submit-beatmap-block">
          <div className="mq-field-label-row">
            <span className="text-xs font-semibold text-zinc-200">
              {block.title || '谱面投稿'}
              {block.required && <span className="ef-req-mark"> *</span>}
            </span>
            {block.description && <p className="text-[11.5px] text-zinc-400">{block.description}</p>}
          </div>
          {block.allowLink && block.allowOsz && (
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
          )}
          {submitMode === 'link' && block.allowLink ? (
            <input
              className="mq-input"
              placeholder="https://osu.ppy.sh/beatmapsets/..."
              value={osuUrl}
              onChange={(e) => setOsuUrl(e.target.value)}
            />
          ) : (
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
          )}
        </div>
      );
    }

    if (block.type === 'short_text') {
      const val = typeof formDraft[block.id] === 'string' ? (formDraft[block.id] as string) : '';
      return (
        <label key={block.id} className="mq-field">
          <span>
            {block.title || '单行文本'}
            {block.required && <span className="ef-req-mark"> *</span>}
          </span>
          {block.description && <small className="ef-field-desc">{block.description}</small>}
          <input
            className="mq-input"
            maxLength={block.maxLength}
            placeholder={block.placeholder}
            value={val}
            onChange={(e) => setFormDraft((prev) => ({ ...prev, [block.id]: e.target.value }))}
          />
        </label>
      );
    }

    if (block.type === 'long_text') {
      const val = typeof formDraft[block.id] === 'string' ? (formDraft[block.id] as string) : '';
      return (
        <label key={block.id} className="mq-field">
          <span>
            {block.title || '多行文本'}
            {block.required && <span className="ef-req-mark"> *</span>}
          </span>
          {block.description && <small className="ef-field-desc">{block.description}</small>}
          <textarea
            className="mq-textarea"
            rows={3}
            maxLength={block.maxLength}
            placeholder={block.placeholder}
            value={val}
            onChange={(e) => setFormDraft((prev) => ({ ...prev, [block.id]: e.target.value }))}
          />
        </label>
      );
    }

    if (block.type === 'single_choice') {
      const selected = typeof formDraft[block.id] === 'string' ? (formDraft[block.id] as string) : '';
      return (
        <div key={block.id} className="mq-field">
          <span>
            {block.title || '单选题'}
            {block.required && <span className="ef-req-mark"> *</span>}
          </span>
          {block.description && <small className="ef-field-desc">{block.description}</small>}
          <div className="ef-choice-group" role="radiogroup" aria-label={block.title || '单选题'}>
            {block.options.map((opt) => (
              <button
                key={opt}
                type="button"
                role="radio"
                aria-checked={selected === opt}
                className={`ef-choice-option${selected === opt ? ' is-selected' : ''}`}
                onClick={() => setFormDraft((prev) => ({ ...prev, [block.id]: opt }))}
              >
                <span className="ef-choice-radio" aria-hidden="true" />
                <span>{opt}</span>
              </button>
            ))}
          </div>
        </div>
      );
    }

    if (block.type === 'multi_choice') {
      const selected = Array.isArray(formDraft[block.id]) ? (formDraft[block.id] as string[]) : [];
      return (
        <div key={block.id} className="mq-field">
          <span>
            {block.title || '多选题'}
            {block.required && <span className="ef-req-mark"> *</span>}
          </span>
          {block.description && <small className="ef-field-desc">{block.description}</small>}
          <div className="ef-choice-group">
            {block.options.map((opt) => {
              const checked = selected.includes(opt);
              return (
                <label key={opt} className="ef-submit-group-check">
                  <HsbCheckbox
                    checked={checked}
                    onCheckedChange={(next) => {
                      setFormDraft((prev) => {
                        const curr = Array.isArray(prev[block.id]) ? (prev[block.id] as string[]) : [];
                        const updated = next ? [...new Set([...curr, opt])] : curr.filter((x) => x !== opt);
                        return { ...prev, [block.id]: updated };
                      });
                    }}
                  />
                  <span>{opt}</span>
                </label>
              );
            })}
          </div>
        </div>
      );
    }

    if (block.type === 'checkbox_confirm') {
      const checked = formDraft[block.id] === true;
      return (
        <div key={block.id} className="mq-field">
          {block.title && (
            <span>
              {block.title}
              {block.required && <span className="ef-req-mark"> *</span>}
            </span>
          )}
          {block.description && <small className="ef-field-desc">{block.description}</small>}
          <label className="ef-submit-group-check">
            <HsbCheckbox
              checked={checked}
              onCheckedChange={(next) => setFormDraft((prev) => ({ ...prev, [block.id]: Boolean(next) }))}
            />
            <span>{block.checkLabel}</span>
          </label>
        </div>
      );
    }

    return null;
  };

  return (
    <div className="ne-section ef-review-module" aria-label={hasBeatmap ? '谱面审核投稿面板' : '活动表单面板'}>
      <section className="ne-hero">
        <div className="ne-hero-top">
          <div className="ne-hero-title-wrap">
            <div className="ne-hero-badges">
              <StatusBadge tone={canSubmitNow ? 'success' : 'neutral'}>
                {canSubmitNow ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                {canSubmitNow ? (hasBeatmap ? '征稿进行中' : '开放提交中') : isDeadlinePassed ? '已截止' : '暂未开放'}
              </StatusBadge>
              {displayBlocks
                .filter((b): b is Extract<typeof b, { type: 'info_card' }> => b.type === 'info_card' && Boolean(b.content))
                .map((card) =>
                  card.copyable ? (
                    <button
                      key={card.id}
                      type="button"
                      className="ne-qq-pill"
                      onClick={() => copyText(card.content, `已复制${card.title || '信息'}：${card.content}`)}
                      title={card.description || '点击复制'}
                    >
                      <span>{card.title ? `${card.title}：${card.content}` : card.content}</span>
                      <Copy className="h-3 w-3 text-[#FF66AB]" />
                    </button>
                  ) : (
                    <span key={card.id} className="ne-qq-pill" title={card.description}>
                      {card.title ? `${card.title}：${card.content}` : card.content}
                    </span>
                  ),
                )}
            </div>
          </div>

          <div className="ne-hero-actions">
            {user ? (
              <button
                type="button"
                className={isDeadlinePassed ? 'mq-btn mq-btn-expired' : 'mq-btn mq-btn-primary'}
                disabled={!canSubmitNow || viewer.myActiveCount >= config.maxPerUser}
                onClick={openSubmitModal}
              >
                {isDeadlinePassed ? <Clock className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                {isDeadlinePassed ? '已过期' : hasBeatmap ? '投稿谱面' : '填写表单'}
              </button>
            ) : (
              <a className="mq-btn mq-btn-primary" href={loginUrlFor(`/events/${postId}`)}>
                <LogIn className="h-4 w-4" />
                {hasBeatmap ? '使用 osu! 登录投稿' : '使用 osu! 登录填写'}
              </a>
            )}
            {viewer.canReview && (
              <button type="button" className="mq-btn" onClick={openConfigModal}>
                <Settings className="h-4 w-4" />
                审核配置
              </button>
            )}
            {viewer.canReview && data.submissions.length > 0 && (
              <button
                type="button"
                className="mq-btn"
                disabled={exportingCsv}
                onClick={() => void handleExportCsv()}
              >
                {exportingCsv ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                {exportingCsv ? '导出中...' : '导出 CSV'}
              </button>
            )}
            {reviewEnabled && (
              <button type="button" className="mq-btn" onClick={() => setReviewersOpen(true)}>
                <Users className="h-4 w-4" />
                {canManageReviewers ? `审核员权限 (${data.reviewers.length})` : `审核员 (${data.reviewers.length})`}
              </button>
            )}
          </div>
        </div>

        {config.description && <p className="ne-rules">{config.description}</p>}

        {hasCustomSchema &&
          displayBlocks
            .filter((b): b is Extract<typeof b, { type: 'text_notice' }> => b.type === 'text_notice' && Boolean(b.title || b.description))
            .map((notice) => (
              <div key={notice.id} className="ef-notice-box">
                {notice.title && <strong>{notice.title}</strong>}
                {notice.description && <p>{notice.description}</p>}
              </div>
            ))}

        <div className="ne-hero-meta">
          {(effectiveSchema.hasDeadline || config.deadlineAt != null) && (
            <span>截止：{formatDeadline(config.deadlineAt)}</span>
          )}
          {user ? (
            <span>
              我的提交 {viewer.myActiveCount} / {config.maxPerUser}
            </span>
          ) : (
            <span>每人限填 {config.maxPerUser} 次</span>
          )}
          {!hasCustomSchema && config.qqGroupNote && <span>{config.qqGroupNote}</span>}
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
          {reviewEnabled && (
            <>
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
            </>
          )}
          {user && (
            <button
              type="button"
              className={`mq-pill ${filter === 'mine' ? 'is-active' : ''}`}
              onClick={() => setFilter('mine')}
            >
              {hasBeatmap ? '我的投稿' : '我的提交'}
            </button>
          )}
        </div>
        <button type="button" className="mq-btn" onClick={() => void onRefresh()} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </button>
      </div>

      {filteredSubmissions.length === 0 ? (
        <div className="mq-empty">
          {hasBeatmap ? <Music2 className="h-8 w-8 text-zinc-500" /> : <FileText className="h-8 w-8 text-zinc-500" />}
          <p>{hasBeatmap ? '当前筛选下暂无投稿谱面' : '当前筛选下暂无提交记录'}</p>
        </div>
      ) : (() => {
        const renderSubmissionCard = (sub: EventReviewSubmission) => {
          const isFormOnly = sub.sourceType === 'form';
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
          const canFinalize = reviewEnabled && (sub.canFinalize ?? canFinalizeAny);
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
                {!isFormOnly && (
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
                )}

                <div className="ne-card-body">
                  <div className="ne-card-head">
                    <h4 className="ne-card-title">
                      {isFormOnly ? (
                        <span className="inline-flex items-center gap-1.5">
                          <FileText className="h-4 w-4 text-[#FF66AB] shrink-0" />
                          {sub.title || `${sub.submitter.username} 的提交`}
                        </span>
                      ) : (
                        <>
                          {sub.artist ? `${sub.artist} - ` : ''}
                          {sub.title || sub.oszFilename || '未命名谱面'}
                        </>
                      )}
                    </h4>
                    {reviewEnabled && (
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
                    )}
                  </div>

                  {!isFormOnly && (
                    <div className="ne-card-sub">
                      {sub.mapper && <span>Mapper: {sub.mapper}</span>}
                      {sub.difficulty && <span>难度: {sub.difficulty}</span>}
                      {sub.stars != null && <span>★ {sub.stars.toFixed(2)}</span>}
                      {sub.bpm != null && <span>{Math.round(sub.bpm)} BPM</span>}
                      <span>{sub.sourceType === 'osz' ? '来源: .osz 上传' : '来源: osu! 链接'}</span>
                    </div>
                  )}

                  <div className="ne-submitter-row">
                    {sub.submitter.avatar && (
                      <img className="ne-avatar" src={sub.submitter.avatar} alt={sub.submitter.username} />
                    )}
                    <span>{isFormOnly ? '提交人：' : '投稿人：'}{sub.submitter.username}</span>
                    <span className="text-zinc-500">{formatRelTime(sub.createdAt)}</span>
                  </div>
                </div>
              </div>

              {renderFormAnswers(sub)}

              <div className="ne-card-actions">
                <div className="ne-action-group">
                  {!isFormOnly && safeHttpUrl(sub.osuUrl) && (
                    <a className="mq-btn" href={safeHttpUrl(sub.osuUrl)} target="_blank" rel="noreferrer">
                      <ExternalLink className="h-3.5 w-3.5" />
                      在 osu! 打开
                    </a>
                  )}
                  {sub.sourceType === 'link' && sub.osuUrl && (
                    <button type="button" className="mq-btn" onClick={() => openInEditor()}>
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
                  {reviewEnabled && (reviewNotesList.length > 0 || sub.canReview) && (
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
                      {isFormOnly ? '撤回提交' : '撤回投稿'}
                    </button>
                  )}
                </div>
              </div>

              {reviewEnabled && (reviewNotesList.length > 0 || sub.canReview) && (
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

      {/* 提交 / 投稿弹窗 */}
      {submitOpen && renderModalPortal(
        <div
          className="mq-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={hasBeatmap ? '投稿谱面' : '填写表单'}
          onClick={() => !submitting && closeSubmit()}
        >
          <div className="mq-modal" onClick={(e) => e.stopPropagation()}>
            <div className="mq-modal-head">
              <h2>{hasBeatmap ? '投稿谱面到活动' : config.title || '填写活动表单'}</h2>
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
              {hasCustomSchema ? (
                effectiveSchema.blocks.map(renderDynamicInputBlock)
              ) : (
                <>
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
                </>
              )}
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
                {hasBeatmap ? '确认投稿' : '确认提交'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 管理员模块配置弹窗（与文章编辑页共用 Google Forms 构建器） */}
      {configOpen && renderModalPortal(
        <div
          className="mq-modal-backdrop ef-editor-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="编辑模块配置"
          onClick={() => !savingConfig && setConfigOpen(false)}
        >
          <div className="ef-editor-modal" onClick={(e) => e.stopPropagation()}>
            <div className="ef-editor-head">
              <div className="ef-editor-head-title">
                <Settings size={16} className="text-[#ff66ab]" />
                <h2>活动表单 / 模块配置</h2>
              </div>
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
            <div className="ef-editor-body osu-scroll">
              <EventFormBuilder
                mode="config-modal"
                enabled
                title={cfgTitle}
                onTitleChange={setCfgTitle}
                description={cfgDesc}
                onDescriptionChange={setCfgDesc}
                isOpen={cfgIsOpen}
                onIsOpenChange={setCfgIsOpen}
                deadlineStr={cfgDeadline}
                onDeadlineStrChange={setCfgDeadline}
                maxPerUser={cfgMaxPerUser}
                onMaxPerUserChange={setCfgMaxPerUser}
                schema={cfgSchema}
                onSchemaChange={setCfgSchema}
              />
            </div>
            <div className="ef-editor-foot">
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
