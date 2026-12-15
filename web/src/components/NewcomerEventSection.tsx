import { PlayPauseMorphIcon, StatusBadge } from '@/components/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  FilePenLine,
  Link2,
  ListMusic,
  Loader2,
  LogIn,
  Music2,
  Plus,
  RefreshCw,
  Save,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { useStore } from '@/store';
import { createLatestRequest } from '@/lib/latestRequest';
import { loginUrlFor } from '@/lib/route';
import { useActivePageRefresh } from '@/lib/siteEvents';
import {
  beatmapPreviewId,
  stopBeatmapPreview,
  subscribeBeatmapPreview,
  toggleBeatmapPreview,
} from '@/lib/beatmapPreview';
import { queueBeatmapEditorIntent, queueBeatmapOszEditorIntent } from '@/lib/beatmapLinkIntent';
import {
  NEWCOMER_EVENT_OSZ_MAX_BYTES,
  addNewcomerEventReviewerApi,
  deleteNewcomerEventSubmissionApi,
  fetchNewcomerEventApi,
  newcomerEventSubmissionOszUrl,
  removeNewcomerEventReviewerApi,
  reviewNewcomerEventSubmissionApi,
  saveNewcomerEventConfigApi,
  submitNewcomerEventLinkApi,
  submitNewcomerEventOszApi,
  type NewcomerEventDetailResponse,
  type NewcomerEventSubmission,
  type NewcomerEventSubmissionStatus,
  type NewcomerEventReviewVote,
} from '@/lib/newcomerEventApi';
import type { BeatmapRecommendation } from '@/types';
import './NewcomerEventSection.css';

type FilterTab = 'all' | 'pending' | 'approved' | 'rejected' | 'mine';

const STATUS_LABELS: Record<NewcomerEventSubmissionStatus, string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '未通过',
};

function toPreviewRec(sub: NewcomerEventSubmission): BeatmapRecommendation {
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

export default function NewcomerEventSection({
  onReadyChange,
  onBrowseQueues,
}: {
  onReadyChange?: (ready: boolean) => void;
  onBrowseQueues?: () => void;
}) {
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

  const [data, setData] = useState<NewcomerEventDetailResponse | null>(null);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterTab>('all');

  const latestRef = useRef(createLatestRequest());
  useEffect(() => {
    const req = latestRef.current;
    return () => req.cancel();
  }, []);

  const loadEvent = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await latestRef.current.run(() => fetchNewcomerEventApi());
      if (!result.current) return;
      setData(result.value);
      setNowTs(Date.now());
      setLoading(false);
      setReady(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载活动数据失败');
      setLoading(false);
      setReady(true);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadEvent();
    }, 0);
    return () => clearTimeout(t);
  }, [loadEvent, user?.id]);

  useEffect(() => {
    onReadyChange?.(ready);
  }, [onReadyChange, ready]);

  useActivePageRefresh({
    active: true,
    scopes: ['mod_queues'],
    onRefresh: loadEvent,
  });

  // Submit modal
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitMode, setSubmitMode] = useState<'link' | 'osz'>('link');
  const [osuUrl, setOsuUrl] = useState('');
  const [oszFile, setOszFile] = useState<File | null>(null);
  const [qqNumber, setQqNumber] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Admin config modal
  const [configOpen, setConfigOpen] = useState(false);
  const [cfgTitle, setCfgTitle] = useState('');
  const [cfgDesc, setCfgDesc] = useState('');
  const [cfgQqGroup, setCfgQqGroup] = useState('');
  const [cfgQqNote, setCfgQqNote] = useState('');
  const [cfgIsOpen, setCfgIsOpen] = useState(true);
  const [cfgDeadline, setCfgDeadline] = useState('');
  const [cfgMaxPerUser, setCfgMaxPerUser] = useState(1);
  const [savingConfig, setSavingConfig] = useState(false);

  // Admin reviewers modal
  const [reviewersOpen, setReviewersOpen] = useState(false);
  const [newReviewerOsuId, setNewReviewerOsuId] = useState('');
  const [reviewerBusy, setReviewerBusy] = useState(false);

  useEffect(() => {
    if (!submitOpen && !configOpen && !reviewersOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (submitOpen && !submitting) setSubmitOpen(false);
      else if (configOpen && !savingConfig) setConfigOpen(false);
      else if (reviewersOpen && !reviewerBusy) setReviewersOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [submitOpen, submitting, configOpen, savingConfig, reviewersOpen, reviewerBusy]);

  const renderModalPortal = (node: ReactNode) =>
    typeof document !== 'undefined' ? createPortal(node, document.body) : node;

  // Inline review state per submission
  const [reviewDrafts, setReviewDrafts] = useState<
    Record<string, { status: NewcomerEventSubmissionStatus; vote: NewcomerEventReviewVote; reviewNote: string; saving?: boolean }>
  >({});

  const filteredSubmissions = useMemo(() => {
    const list = data?.submissions ?? [];
    if (filter === 'mine') return list.filter((s) => s.isMine);
    if (filter === 'all') return list;
    return list.filter((s) => s.status === filter);
  }, [data?.submissions, filter]);

  const config = data?.config;
  const viewer = data?.viewer;
  const isDeadlinePassed = Boolean(config?.deadlineAt && nowTs > config.deadlineAt);
  const canSubmitNow = Boolean(config?.isOpen && !isDeadlinePassed);

  const openConfigModal = () => {
    if (!config) return;
    setCfgTitle(config.title);
    setCfgDesc(config.description);
    setCfgQqGroup(config.qqGroup);
    setCfgQqNote(config.qqGroupNote);
    setCfgIsOpen(config.isOpen);
    setCfgDeadline(toDatetimeLocalValue(config.deadlineAt));
    setCfgMaxPerUser(config.maxPerUser);
    setConfigOpen(true);
  };

  const handleSaveConfig = async () => {
    if (!cfgTitle.trim()) {
      toast.error('请填写活动标题');
      return;
    }
    setSavingConfig(true);
    try {
      const deadlineAt = cfgDeadline ? new Date(cfgDeadline).getTime() : null;
      await saveNewcomerEventConfigApi({
        title: cfgTitle.trim(),
        description: cfgDesc.trim(),
        qqGroup: cfgQqGroup.trim(),
        qqGroupNote: cfgQqNote.trim(),
        isOpen: cfgIsOpen,
        deadlineAt: deadlineAt && Number.isFinite(deadlineAt) ? deadlineAt : null,
        maxPerUser: Math.max(1, Math.min(10, Math.round(cfgMaxPerUser) || 1)),
      });
      toast.success('活动配置已保存');
      setConfigOpen(false);
      await loadEvent();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleAddReviewer = async () => {
    const id = Number(newReviewerOsuId.trim());
    if (!Number.isSafeInteger(id) || id <= 0) {
      toast.error('请输入有效的 osu! 用户 ID');
      return;
    }
    setReviewerBusy(true);
    try {
      const reviewers = await addNewcomerEventReviewerApi(id);
      setData((prev) => (prev ? { ...prev, reviewers } : prev));
      setNewReviewerOsuId('');
      toast.success('已添加审核员');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '添加失败');
    } finally {
      setReviewerBusy(false);
    }
  };

  const handleRemoveReviewer = async (osuId: number) => {
    setReviewerBusy(true);
    try {
      const reviewers = await removeNewcomerEventReviewerApi(osuId);
      setData((prev) => (prev ? { ...prev, reviewers } : prev));
      toast.success('已移除审核员');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '移除失败');
    } finally {
      setReviewerBusy(false);
    }
  };

  const handleSubmit = async () => {
    const qq = qqNumber.trim();
    if (!/^[1-9]\d{4,14}$/.test(qq)) {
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
        await submitNewcomerEventLinkApi({ osuUrl: osuUrl.trim(), qqNumber: qq, note: note.trim() });
      } else if (oszFile) {
        await submitNewcomerEventOszApi({ file: oszFile, qqNumber: qq, note: note.trim() });
      }
      toast.success('投稿成功，请等待审核员审核');
      setSubmitOpen(false);
      setOsuUrl('');
      setOszFile(null);
      setNote('');
      await loadEvent();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '投稿失败');
    } finally {
      setSubmitting(false);
    }
  };

  const initialDraft = (sub: NewcomerEventSubmission) => {
    const own = sub.reviewNotes?.find(note => note.reviewer.osuId === user?.osu_id);
    return { status: sub.status, vote: own?.vote ?? 'comment', reviewNote: own?.note ?? (user && sub.reviewer?.osuId === user.osu_id ? sub.reviewNote : ''), saving: false };
  };
  const handleSaveReview = async (sub: NewcomerEventSubmission) => {
    const draft = reviewDrafts[sub.id] ?? initialDraft(sub);
    setReviewDrafts((prev) => ({ ...prev, [sub.id]: { ...(prev[sub.id] ?? draft), saving: true } }));
    try {
      await reviewNewcomerEventSubmissionApi(sub.id, {
        ...(viewer?.isAdmin ? { status: draft.status } : {}),
        vote: draft.vote,
        reviewNote: draft.reviewNote,
      });
      toast.success('审核结果已更新');
      await loadEvent();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '更新审核失败');
    } finally {
      setReviewDrafts((prev) => ({
        ...prev,
        [sub.id]: { ...(prev[sub.id] ?? draft), saving: false },
      }));
    }
  };

  const handleWithdraw = async (sub: NewcomerEventSubmission) => {
    try {
      await deleteNewcomerEventSubmissionApi(sub.id);
      toast.success('已撤回投稿');
      await loadEvent();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '撤回失败');
    }
  };

  const copyText = (text: string, okMsg: string) => {
    void navigator.clipboard.writeText(text).then(
      () => toast.success(okMsg),
      () => toast.error('复制失败，请手动复制'),
    );
  };

  if (!data && loading) {
    return (
      <div className="ne-empty-state">
        <div className="ne-empty-icon">
          <Loader2 className="h-7 w-7 animate-spin text-[#FF66AB]" />
        </div>
        <h3 className="ne-empty-title">正在加载活动信息…</h3>
      </div>
    );
  }

  if (!data && error) {
    return (
      <div className="ne-empty-state is-error">
        <div className="ne-empty-icon is-error">
          <AlertCircle className="h-7 w-7" />
        </div>
        <h3 className="ne-empty-title">活动信息加载失败</h3>
        <p className="ne-empty-desc">{error}</p>
        <button type="button" className="hsb-mq-btn is-primary" onClick={() => void loadEvent()}>
          <RefreshCw className="h-4 w-4" />
          重试
        </button>
      </div>
    );
  }

  if (ready && !data && !error) {
    return (
      <div className="ne-empty-state">
        <div className="ne-empty-icon">
          <Sparkles className="h-7 w-7" />
        </div>
        <h3 className="ne-empty-title">暂无进行中的活动</h3>
        <p className="ne-empty-desc">活动开启后会第一时间出现在这里，先去投稿队列看看吧</p>
        {onBrowseQueues && (
          <button type="button" className="hsb-mq-btn is-primary" onClick={onBrowseQueues}>
            <ListMusic className="h-4 w-4" />
            去看看投稿队列
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="ne-section">
      {/* 专题活动 Hero */}
      <section className="ne-hero">
        <div className="ne-hero-top">
          <div className="ne-hero-title-wrap">
            <div className="ne-hero-badges">
              <StatusBadge tone={canSubmitNow ? 'success' : 'neutral'}>
                {canSubmitNow ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                {canSubmitNow ? '征稿进行中' : isDeadlinePassed ? '已截止' : '暂未开放'}
              </StatusBadge>
              {config?.qqGroup ? (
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
            <h2 className="ne-hero-title">{config?.title || 'osu! 新人地图审核投稿活动'}</h2>
          </div>

          <div className="ne-hero-actions">
            {user ? (
              <button
                type="button"
                className="mq-btn mq-btn-primary"
                disabled={!canSubmitNow || (viewer?.myActiveCount ?? 0) >= (config?.maxPerUser ?? 1)}
                onClick={() => setSubmitOpen(true)}
              >
                <Plus className="h-4 w-4" />
                投稿谱面
              </button>
            ) : (
              <a className="mq-btn mq-btn-primary" href={loginUrlFor('/newcomer-event')}>
                <LogIn className="h-4 w-4" />
                使用 osu! 登录投稿
              </a>
            )}
            <button
              type="button"
              className="mq-btn"
              onClick={() => copyText(`${window.location.origin}/newcomer-event`, '已复制活动分享链接')}
            >
              <Copy className="h-4 w-4" />
              复制活动链接
            </button>
            {viewer?.isAdmin && (
              <>
                <button type="button" className="mq-btn" onClick={openConfigModal}>
                  <Settings className="h-4 w-4" />
                  活动配置
                </button>
                <button type="button" className="mq-btn" onClick={() => setReviewersOpen(true)}>
                  <Users className="h-4 w-4" />
                  审核员 ({data?.reviewers.length ?? 0})
                </button>
              </>
            )}
          </div>
        </div>

        {config?.description && <p className="ne-rules">{config.description}</p>}

        <div className="ne-hero-meta">
          <span>截止时间：{formatDeadline(config?.deadlineAt ?? null)}</span>
          <span>每人有效投稿上限：{config?.maxPerUser ?? 1} 张（未通过可重新投稿）</span>
          {config?.qqGroupNote && <span>群内说明：{config.qqGroupNote}</span>}
          {user && (
            <span>
              我的有效投稿：{viewer?.myActiveCount ?? 0} / {config?.maxPerUser ?? 1}
            </span>
          )}
          {viewer?.canReview && (
            <span className="inline-flex items-center gap-1 text-[#FF66AB]">
              <ShieldCheck className="h-3.5 w-3.5" />
              {viewer.isAdmin ? '管理员权限' : '活动审核员权限'}（可审核与查看 QQ 号）
            </span>
          )}
        </div>
      </section>

      {/* 筛选栏 */}
      <div className="ne-filter-bar">
        <div className="ne-filter-pills">
          <button
            type="button"
            className={`mq-pill ${filter === 'all' ? 'is-active' : ''}`}
            onClick={() => setFilter('all')}
          >
            全部 ({data?.counts.all ?? 0})
          </button>
          <button
            type="button"
            className={`mq-pill ${filter === 'pending' ? 'is-active' : ''}`}
            onClick={() => setFilter('pending')}
          >
            待审核 ({data?.counts.pending ?? 0})
          </button>
          <button
            type="button"
            className={`mq-pill ${filter === 'approved' ? 'is-active' : ''}`}
            onClick={() => setFilter('approved')}
          >
            已通过 ({data?.counts.approved ?? 0})
          </button>
          <button
            type="button"
            className={`mq-pill ${filter === 'rejected' ? 'is-active' : ''}`}
            onClick={() => setFilter('rejected')}
          >
            未通过 ({data?.counts.rejected ?? 0})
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
        <button type="button" className="mq-btn" onClick={() => void loadEvent()} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </button>
      </div>

      {/* 投稿列表 */}
      {filteredSubmissions.length === 0 ? (
        <div className="mq-empty">
          <Music2 className="h-8 w-8 text-zinc-500" />
          <p>当前筛选下暂无投稿谱面</p>
        </div>
      ) : (
        <div className="ne-list">
          {filteredSubmissions.map((sub) => {
            const previewRec = toPreviewRec(sub);
            const previewKey = `newcomer-event:${sub.id}`;
            const previewPlaying = beatmapPreviewId() === previewKey && Boolean(sub.previewUrl);
            const draft = reviewDrafts[sub.id] ?? initialDraft(sub);
            return (
              <article key={sub.id} className="ne-card">
                <div className="ne-card-main">
                  <div className="ne-cover">
                    {sub.background ? (
                      <img src={sub.background} alt={sub.title || '谱面封面'} />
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
                      <h3 className="ne-card-title">
                        {sub.artist ? `${sub.artist} - ` : ''}
                        {sub.title || sub.oszFilename || '未命名谱面'}
                      </h3>
                      <span className={`ne-sub-status ${sub.status}`}>
                        {sub.status === 'pending' && <Clock className="h-3 w-3" />}
                        {sub.status === 'approved' && <CheckCircle2 className="h-3 w-3" />}
                        {sub.status === 'rejected' && <XCircle className="h-3 w-3" />}
                        {STATUS_LABELS[sub.status]}
                      </span>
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
                      <span className="text-zinc-500">· {formatRelTime(sub.createdAt)}</span>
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

                {sub.note && (
                  <div className="ne-note-box">
                    <span className="ne-note-label">投稿备注：</span>
                    {sub.note}
                  </div>
                )}

                {(sub.reviewNote || sub.reviewer) && (
                  <div className="ne-review-box">
                    <span>
                      审核意见{sub.reviewer ? `（${sub.reviewer.username}）` : ''}：
                      {sub.reviewNote || '已更新审核状态'}
                    </span>
                  </div>
                )}

                <div className="ne-card-actions">
                  <div className="ne-action-group">
                    {sub.osuUrl && (
                      <a
                        className="mq-btn"
                        href={sub.osuUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        在 osu! 打开
                      </a>
                    )}
                    {sub.sourceType === 'link' && sub.osuUrl && (
                      <button
                        type="button"
                        className="mq-btn"
                        onClick={() => {
                          queueBeatmapEditorIntent(sub.osuUrl!);
                          setView('editor');
                        }}
                      >
                        <FilePenLine className="h-3.5 w-3.5" />
                        在编辑器打开
                      </button>
                    )}
                    {sub.canAccessOsz && (
                      <>
                        <a className="mq-btn" href={newcomerEventSubmissionOszUrl(sub.id)} download={sub.oszFilename || 'submission.osz'}>
                          <Download className="h-3.5 w-3.5" />
                          下载 .osz
                        </a>
                        <button
                          type="button"
                          className="mq-btn"
                          onClick={() => {
                            queueBeatmapOszEditorIntent(
                              newcomerEventSubmissionOszUrl(sub.id),
                              sub.oszFilename || 'submission.osz',
                              { accountId: user?.osu_id ?? null },
                            );
                            setView('editor');
                          }}
                        >
                          <FilePenLine className="h-3.5 w-3.5" />
                          在编辑器打开
                        </button>
                      </>
                    )}
                  </div>

                  <div className="ne-action-group">
                    {sub.canWithdraw && (
                      <button
                        type="button"
                        className="mq-btn text-red-300"
                        onClick={() => void handleWithdraw(sub)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        撤回投稿
                      </button>
                    )}
                  </div>
                </div>

                {sub.canReview && (
                  <div className="ne-review-controls">
                    <select className="mq-input w-32" aria-label="我的表决" value={draft.vote}
                      onChange={(e) => {
                        const vote = e.target.value as NewcomerEventReviewVote;
                        setReviewDrafts(prev => ({ ...prev, [sub.id]: { ...(prev[sub.id] ?? draft), vote } }));
                      }}>
                      <option value="comment">仅评论</option><option value="approve">赞成</option><option value="reject">反对</option>
                    </select>
                    {viewer?.isAdmin && <select
                      className="mq-input w-32"
                      value={draft.status}
                      onChange={(e) =>
                        setReviewDrafts((prev) => ({
                          ...prev,
                          [sub.id]: {
                            ...draft,
                            status: e.target.value as NewcomerEventSubmissionStatus,
                          },
                        }))
                      }
                    >
                      <option value="pending">待审核</option>
                      <option value="approved">已通过</option>
                      <option value="rejected">未通过</option>
                    </select>}
                    <input
                      type="text"
                      className="mq-input flex-1 min-w-[200px]"
                      placeholder="填写审核评语（选填，将通知投稿人）"
                      value={draft.reviewNote}
                      maxLength={5000}
                      onChange={(e) => {
                        const reviewNote = e.target.value;
                        setReviewDrafts(prev => ({ ...prev, [sub.id]: { ...(prev[sub.id] ?? draft), reviewNote } }));
                      }}
                    />
                    <button
                      type="button"
                      className="mq-btn mq-btn-primary"
                      disabled={draft.saving}
                      onClick={() => void handleSaveReview(sub)}
                    >
                      {draft.saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                      保存审核
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* 投稿弹窗 */}
      {submitOpen && renderModalPortal(
        <div
          className="mq-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="投稿到新人地图审核活动"
          onClick={() => !submitting && setSubmitOpen(false)}
        >
          <div className="mq-modal" onClick={(e) => e.stopPropagation()}>
            <div className="mq-modal-head">
              <h2>投稿谱面到活动</h2>
              <button type="button" className="mq-icon-btn" disabled={submitting} onClick={() => setSubmitOpen(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mq-modal-body">
              <div className="mq-mode-switch">
                <button
                  type="button"
                  className={`mq-pill ${submitMode === 'link' ? 'is-active' : ''}`}
                  onClick={() => setSubmitMode('link')}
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
                    type="file"
                    accept=".osz"
                    className="mq-input"
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      if (f && f.size > NEWCOMER_EVENT_OSZ_MAX_BYTES) {
                        toast.error('文件大小不能超过 50 MB');
                        return;
                      }
                      setOszFile(f);
                    }}
                  />
                </label>
              )}

              <label className="mq-field">
                <span>QQ 号（必填，仅审核员与本人可见）</span>
                <input
                  className="mq-input"
                  placeholder="请输入 5~15 位 QQ 号，用于核对群成员身份"
                  value={qqNumber}
                  onChange={(e) => setQqNumber(e.target.value)}
                />
              </label>

              <label className="mq-field">
                <span>投稿备注（选填）</span>
                <textarea
                  className="mq-textarea"
                  rows={3}
                  maxLength={500}
                  placeholder="可填写希望审核员重点关注的地方…"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
            </div>
            <div className="mq-modal-foot">
              <button type="button" className="mq-btn" onClick={() => setSubmitOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="mq-btn mq-btn-primary"
                disabled={submitting}
                onClick={() => void handleSubmit()}
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                提交投稿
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
          aria-label="活动配置"
          onClick={() => !savingConfig && setConfigOpen(false)}
        >
          <div className="mq-modal" onClick={(e) => e.stopPropagation()}>
            <div className="mq-modal-head">
              <h2>活动配置</h2>
              <button type="button" className="mq-icon-btn" disabled={savingConfig} onClick={() => setConfigOpen(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mq-modal-body">
              <label className="mq-field">
                <span>活动标题</span>
                <input className="mq-input" value={cfgTitle} maxLength={120} onChange={(e) => setCfgTitle(e.target.value)} />
              </label>
              <label className="mq-field">
                <span>活动规则说明</span>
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
                <input className="mq-input" value={cfgQqGroup} maxLength={40} onChange={(e) => setCfgQqGroup(e.target.value)} />
              </label>
              <label className="mq-field">
                <span>群内说明（选填）</span>
                <input className="mq-input" value={cfgQqNote} maxLength={200} onChange={(e) => setCfgQqNote(e.target.value)} />
              </label>
              <label className="mq-field">
                <span>截止时间（留空表示长期开放）</span>
                <div className="flex gap-2">
                  <input
                    type="datetime-local"
                    className="mq-input flex-1"
                    value={cfgDeadline}
                    onChange={(e) => setCfgDeadline(e.target.value)}
                  />
                  {cfgDeadline && (
                    <button type="button" className="mq-btn" onClick={() => setCfgDeadline('')}>
                      清空
                    </button>
                  )}
                </div>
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
              <label className="flex items-center gap-2 text-sm text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfgIsOpen}
                  onChange={(e) => setCfgIsOpen(e.target.checked)}
                />
                开放活动投稿
              </label>
            </div>
            <div className="mq-modal-foot">
              <button type="button" className="mq-btn" onClick={() => setConfigOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="mq-btn mq-btn-primary"
                disabled={savingConfig}
                onClick={() => void handleSaveConfig()}
              >
                {savingConfig ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                保存配置
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 管理员审核员管理弹窗 */}
      {reviewersOpen && renderModalPortal(
        <div
          className="mq-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="活动审核员管理"
          onClick={() => !reviewerBusy && setReviewersOpen(false)}
        >
          <div className="mq-modal" onClick={(e) => e.stopPropagation()}>
            <div className="mq-modal-head">
              <h2>活动审核员管理</h2>
              <button type="button" className="mq-icon-btn" disabled={reviewerBusy} onClick={() => setReviewersOpen(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mq-modal-body">
              <div className="flex gap-2">
                <input
                  className="mq-input flex-1"
                  placeholder="输入审核员 osu! 用户 ID"
                  value={newReviewerOsuId}
                  onChange={(e) => setNewReviewerOsuId(e.target.value)}
                />
                <button
                  type="button"
                  className="mq-btn mq-btn-primary"
                  disabled={reviewerBusy}
                  onClick={() => void handleAddReviewer()}
                >
                  <Plus className="h-4 w-4" />
                  添加
                </button>
              </div>
              <div className="ne-reviewer-list">
                {(data?.reviewers ?? []).length === 0 ? (
                  <p className="text-xs text-zinc-400">暂未添加指定审核员（站点管理员默认拥有审核权限）。</p>
                ) : (
                  (data?.reviewers ?? []).map((r) => (
                    <div key={r.osuId} className="ne-reviewer-item">
                      <div className="flex items-center gap-2 min-w-0">
                        {r.avatar && <img className="ne-avatar" src={r.avatar} alt={r.username} />}
                        <span className="text-sm text-white truncate">
                          {r.username} <span className="text-xs text-zinc-400">(ID: {r.osuId})</span>
                        </span>
                      </div>
                      <button
                        type="button"
                        className="mq-btn text-red-300"
                        disabled={reviewerBusy}
                        onClick={() => void handleRemoveReviewer(r.osuId)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        移除
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="mq-modal-foot">
              <button type="button" className="mq-btn" onClick={() => setReviewersOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
