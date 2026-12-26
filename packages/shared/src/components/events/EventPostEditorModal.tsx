import { confirmDialog, HsbCheckbox, HsbSwitch } from '../ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  Bold,
  Code,
  Eye,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  Loader2,
  Music2,
  PenLine,
  Pin,
  Quote,
  Save,
  Sparkles,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import EventMarkdownBody from './EventMarkdownBody';
import { parseVideoEmbedUrl } from '../../lib/eventMarkdown';
import {
  EVENT_MEDIA_MAX_BYTES,
  EVENT_POST_CATEGORIES,
  createEventPostApi,
  updateEventPostApi,
  uploadEventMediaApi,
  type EventPostCategory,
  type EventPostDetail,
  type EventPostFeatureType,
  type EventReviewConfig,
  type SaveEventReviewConfigInput,
} from '../../lib/eventPostsApi';

interface EventPostEditorModalProps {
  open: boolean;
  editingPost?: EventPostDetail | null;
  editingReviewConfig?: EventReviewConfig | null;
  onClose: () => void;
  onSaved: (post: EventPostDetail, isNew: boolean) => Promise<void> | void;
}

function toDatetimeLocalValue(ts: number | null | undefined): string {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function EventPostEditorModal(props: EventPostEditorModalProps) {
  if (!props.open) return null;
  const resetKey = props.editingPost ? `${props.editingPost.id}:${props.editingPost.updatedAt}` : 'new';
  return <EventPostEditorModalInner key={resetKey} {...props} />;
}

function EventPostEditorModalInner({
  editingPost = null,
  editingReviewConfig = null,
  onClose,
  onSaved,
}: EventPostEditorModalProps) {
  const isEdit = Boolean(editingPost);

  const [title, setTitle] = useState(() => editingPost?.title ?? '');
  const [body, setBody] = useState(() => editingPost?.body ?? '');
  const [category, setCategory] = useState<EventPostCategory>(() => editingPost?.category ?? 'news');
  const [featureType, setFeatureType] = useState<EventPostFeatureType>(() => editingPost?.featureType ?? 'none');
  const [pinned, setPinned] = useState(() => editingPost?.pinned ?? false);
  const [coverImage, setCoverImage] = useState<string | null>(() => editingPost?.coverImage ?? null);
  const [notifyUsers, setNotifyUsers] = useState(false);

  // Beatmap review module fields (shown when featureType === 'beatmap_review')
  const [qqGroup, setQqGroup] = useState(() => editingReviewConfig?.qqGroup ?? '');
  const [qqGroupNote, setQqGroupNote] = useState(() => editingReviewConfig?.qqGroupNote ?? '');
  const [reviewDesc, setReviewDesc] = useState(() => editingReviewConfig?.description ?? '');
  const [deadlineStr, setDeadlineStr] = useState(() => toDatetimeLocalValue(editingReviewConfig?.deadlineAt));
  const [maxPerUser, setMaxPerUser] = useState(() => editingReviewConfig?.maxPerUser ?? 1);
  const [requireQq, setRequireQq] = useState(() => editingReviewConfig?.requireQq ?? true);
  const [isOpen, setIsOpen] = useState(() => editingReviewConfig?.isOpen ?? true);

  const [editorTab, setEditorTab] = useState<'write' | 'preview'>('write');
  const [videoPopoverOpen, setVideoPopoverOpen] = useState(false);
  const [videoInput, setVideoInput] = useState('');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [draggingMedia, setDraggingMedia] = useState(false);
  const [saving, setSaving] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const inlineUploadCountRef = useRef(0);
  const coverUploadCountRef = useRef(0);
  const bodyRef = useRef(body);
  useEffect(() => {
    bodyRef.current = body;
  }, [body]);

  const busy = saving || uploadingImage || uploadingCover;
  const [initial] = useState(() => ({
    title, body, category, featureType, pinned, coverImage, notifyUsers,
    qqGroup, qqGroupNote, reviewDesc, deadlineStr, maxPerUser, isOpen, requireQq,
  }));
  const isDirty =
    title !== initial.title || body !== initial.body || category !== initial.category ||
    featureType !== initial.featureType || pinned !== initial.pinned || coverImage !== initial.coverImage ||
    notifyUsers !== initial.notifyUsers || qqGroup !== initial.qqGroup || qqGroupNote !== initial.qqGroupNote ||
    reviewDesc !== initial.reviewDesc || deadlineStr !== initial.deadlineStr ||
    maxPerUser !== initial.maxPerUser || isOpen !== initial.isOpen || requireQq !== initial.requireQq;
  const confirmingClose = useRef(false);
  const requestClose = useCallback(async () => {
    if (busy || confirmingClose.current) return;
    if (isDirty) {
      confirmingClose.current = true;
      try {
        const confirmed = await confirmDialog({
          title: '放弃未保存的编辑？',
          description: '当前文章内容尚未保存，关闭后将丢失所有修改。',
          confirmLabel: '放弃修改',
          tone: 'danger',
        });
        if (!confirmed) return;
      } finally {
        confirmingClose.current = false;
      }
    }
    onClose();
  }, [busy, isDirty, onClose]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.ef-lightbox') || confirmingClose.current) return;
      e.stopPropagation();
      if (videoPopoverOpen) setVideoPopoverOpen(false);
      else void requestClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [videoPopoverOpen, requestClose]);

  const MAX_BODY_LENGTH = 40000;

  const insertSnippet = (before: string, after = '', placeholder = ''): boolean => {
    const el = textareaRef.current;
    if (!el) {
      const prev = bodyRef.current;
      const candidate = `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}${before}${placeholder}${after}`;
      if (candidate.length > MAX_BODY_LENGTH) {
        toast.error(`文章正文不能超过 ${MAX_BODY_LENGTH} 字`);
        return false;
      }
      bodyRef.current = candidate;
      setBody(candidate);
      return true;
    }
    const current = el.value;
    const start = el.selectionStart ?? current.length;
    const end = el.selectionEnd ?? current.length;
    const selected = current.slice(start, end) || placeholder;
    const next = current.slice(0, start) + before + selected + after + current.slice(end);
    if (next.length > MAX_BODY_LENGTH) {
      toast.error(`文章正文不能超过 ${MAX_BODY_LENGTH} 字`);
      return false;
    }
    bodyRef.current = next;
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursorStart = start + before.length;
      el.setSelectionRange(cursorStart, cursorStart + selected.length);
    });
    return true;
  };

  const handleUploadInlineImage = async (file: File | null) => {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp|gif)$/i.test(file.type)) {
      toast.error('仅支持 JPG、PNG、WebP 或 GIF 图片');
      return;
    }
    if (file.size > EVENT_MEDIA_MAX_BYTES) {
      toast.error('单张图片不能超过 10 MB');
      return;
    }
    inlineUploadCountRef.current += 1;
    setUploadingImage(true);
    try {
      const uploaded = await uploadEventMediaApi(file);
      const alt = file.name.replace(/\.[^.]+$/, '').replace(/[[\]()]/g, '').trim() || '图片';
      if (insertSnippet(`\n![${alt}](${uploaded.url})\n`)) {
        toast.success('图片已上传并插入正文');
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '图片上传失败');
    } finally {
      inlineUploadCountRef.current = Math.max(0, inlineUploadCountRef.current - 1);
      if (inlineUploadCountRef.current === 0) setUploadingImage(false);
    }
  };

  const handleUploadCoverImage = async (file: File | null) => {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp|gif)$/i.test(file.type)) {
      toast.error('封面仅支持 JPG、PNG、WebP 或 GIF 图片');
      return;
    }
    if (file.size > EVENT_MEDIA_MAX_BYTES) {
      toast.error('封面图片不能超过 10 MB');
      return;
    }
    coverUploadCountRef.current += 1;
    setUploadingCover(true);
    try {
      const uploaded = await uploadEventMediaApi(file);
      setCoverImage(uploaded.url);
      toast.success('封面图已上传');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '封面图上传失败');
    } finally {
      coverUploadCountRef.current = Math.max(0, coverUploadCountRef.current - 1);
      if (coverUploadCountRef.current === 0) setUploadingCover(false);
    }
  };

  const handleInsertVideo = () => {
    const parsed = parseVideoEmbedUrl(videoInput);
    if (!parsed) {
      toast.error('请输入有效的 B站链接（含 BV 号）或 YouTube 视频链接');
      return;
    }
    if (!insertSnippet(`\n@[video](${parsed.sourceUrl})\n`)) return;
    setVideoInput('');
    setVideoPopoverOpen(false);
    toast.success(`已插入${parsed.provider === 'bilibili' ? 'B站' : 'YouTube'}视频播放器`);
  };

  const handleSubmit = async () => {
    const cleanTitle = title.trim();
    const cleanBody = body.trim();
    if (!cleanTitle) {
      toast.error('请输入文章标题');
      return;
    }
    if (cleanTitle.length > 120) {
      toast.error('文章标题不能超过 120 字');
      return;
    }
    if (!cleanBody && featureType === 'none') {
      toast.error('请输入文章正文');
      return;
    }
    if (cleanBody.length > 40000) {
      toast.error('文章正文不能超过 40000 字');
      return;
    }

    const deadlineAt = deadlineStr ? new Date(deadlineStr).getTime() : null;
    const normalizedDeadlineAt = deadlineAt && Number.isFinite(deadlineAt) ? deadlineAt : null;
    const initialDeadlineAt = initial.deadlineStr ? new Date(initial.deadlineStr).getTime() : null;
    const normalizedInitialDeadlineAt =
      initialDeadlineAt && Number.isFinite(initialDeadlineAt) ? initialDeadlineAt : null;
    const normalizedMaxPerUser = Math.max(1, Math.min(10, Math.round(maxPerUser) || 1));
    const normalizedInitialMaxPerUser = Math.max(1, Math.min(10, Math.round(initial.maxPerUser) || 1));
    const trimmedReviewDesc = reviewDesc.trim();
    const trimmedQqGroup = qqGroup.trim();
    const trimmedQqGroupNote = qqGroupNote.trim();
    let reviewConfigPayload: Partial<SaveEventReviewConfigInput> | undefined;
    if (featureType === 'beatmap_review') {
      if (isEdit && editingReviewConfig) {
        const diff: Partial<SaveEventReviewConfigInput> = {};
        if (trimmedReviewDesc !== initial.reviewDesc.trim()) diff.description = trimmedReviewDesc;
        if (trimmedQqGroup !== initial.qqGroup.trim()) diff.qqGroup = trimmedQqGroup;
        if (trimmedQqGroupNote !== initial.qqGroupNote.trim()) diff.qqGroupNote = trimmedQqGroupNote;
        if (isOpen !== initial.isOpen) diff.isOpen = isOpen;
        if (requireQq !== initial.requireQq) diff.requireQq = requireQq;
        if (normalizedDeadlineAt !== normalizedInitialDeadlineAt) diff.deadlineAt = normalizedDeadlineAt;
        if (normalizedMaxPerUser !== normalizedInitialMaxPerUser) diff.maxPerUser = normalizedMaxPerUser;
        reviewConfigPayload = Object.keys(diff).length > 0 ? diff : undefined;
      } else {
        reviewConfigPayload = {
          title: cleanTitle,
          description: trimmedReviewDesc,
          qqGroup: trimmedQqGroup,
          qqGroupNote: trimmedQqGroupNote,
          isOpen,
          requireQq,
          deadlineAt: normalizedDeadlineAt,
          maxPerUser: normalizedMaxPerUser,
        };
      }
    }

    setSaving(true);
    try {
      let saved: EventPostDetail;
      if (isEdit && editingPost) {
        saved = await updateEventPostApi(editingPost.id, {
          editToken: editingPost.editToken ?? null,
          title: cleanTitle,
          body: cleanBody,
          category,
          featureType,
          pinned,
          coverImage,
          reviewConfig: reviewConfigPayload,
        });
        toast.success('文章已保存');
      } else {
        saved = await createEventPostApi({
          title: cleanTitle,
          body: cleanBody,
          category,
          featureType,
          pinned,
          coverImage,
          notifyUsers,
          reviewConfig: reviewConfigPayload,
        });
        toast.success('文章已发布');
      }
      await onSaved(saved, !isEdit);
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存文章失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="mq-modal-backdrop ef-editor-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={isEdit ? '编辑文章' : '发布新文章'}
      onClick={requestClose}
    >
      <div className="ef-editor-modal" onClick={(e) => e.stopPropagation()}>
        <div className="ef-editor-head">
          <div className="ef-editor-head-title">
            <PenLine size={16} className="text-[#ff66ab]" />
            <h2>{isEdit ? '编辑文章' : '发布新文章'}</h2>
          </div>
          <button
            type="button"
            className="mq-icon-btn"
            disabled={busy}
            onClick={requestClose}
            aria-label="关闭"
          >
            <X size={16} />
          </button>
        </div>

        <div className="ef-editor-body osu-scroll">
          {/* 标题与基础配置 */}
          <div className="ef-editor-top-grid">
            <label className="mq-field ef-editor-title-field">
              <span>文章标题</span>
              <input
                type="text"
                className="mq-input ef-editor-title-input"
                maxLength={120}
                placeholder="输入清晰的标题，例如：2026 冬季新人地图审核投稿活动开启"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>

            <div className="ef-editor-options-row">
              <div className="ef-option-group">
                <span className="ef-option-label">分类标签</span>
                <div className="ef-chip-row" role="radiogroup" aria-label="文章分类">
                  {EVENT_POST_CATEGORIES.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="radio"
                      aria-checked={category === c.id}
                      className={`ef-cat-pick is-${c.id}${category === c.id ? ' is-active' : ''}`}
                      onClick={() => setCategory(c.id)}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ef-option-group">
                <span className="ef-option-label">展示与通知</span>
                <div className="ef-toggle-row">
                  <label className="flex items-center gap-2">
                    <HsbSwitch checked={pinned} onCheckedChange={setPinned} />
                    <Pin size={13} />
                    {pinned ? '已置顶' : '置顶显示'}
                  </label>
                  {!isEdit && (
                    <label className="flex items-center gap-2"
                      title="开启后将向允许更新通知的用户推送站内通知">
                      <HsbSwitch checked={notifyUsers} onCheckedChange={setNotifyUsers} />
                      <Bell size={13} />
                      {notifyUsers ? '推送站内通知' : '不推送通知'}
                    </label>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* 挂载功能选择 */}
          <div className="ef-feature-picker">
            <span className="ef-option-label">文章挂载功能</span>
            <div className="ef-feature-cards" role="radiogroup" aria-label="文章功能模块">
              <button
                type="button"
                role="radio"
                aria-checked={featureType === 'none'}
                className={`ef-feature-card${featureType === 'none' ? ' is-active' : ''}`}
                onClick={() => setFeatureType('none')}
              >
                <Sparkles size={16} />
                <div>
                  <strong>普通新闻 / 公告文章</strong>
                  <span>纯图文视频内容与论坛评论区，不影响置顶活动</span>
                </div>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={featureType === 'beatmap_review'}
                className={`ef-feature-card${featureType === 'beatmap_review' ? ' is-active' : ''}`}
                onClick={() => {
                  setFeatureType('beatmap_review');
                  if (!isEdit && category === 'news') setCategory('event');
                }}
              >
                <Music2 size={16} />
                <div>
                  <strong>谱面审核投稿活动</strong>
                  <span>独立挂载 QQ 群、谱面链接/.osz 投稿、三态审核与审核员面板</span>
                </div>
              </button>
            </div>

            {featureType === 'beatmap_review' && (
              <div className="ef-feature-config">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="mq-field">
                    <span>活动 QQ 群号（选填）</span>
                    <input
                      className="mq-input"
                      maxLength={40}
                      placeholder="例如：876886164"
                      value={qqGroup}
                      onChange={(e) => setQqGroup(e.target.value)}
                    />
                  </label>
                  <label className="mq-field">
                    <span>群内说明（选填）</span>
                    <input
                      className="mq-input"
                      maxLength={200}
                      placeholder="例如：仅限已加入活动群的成员投稿，请填写群内 QQ 号以便核对"
                      value={qqGroupNote}
                      onChange={(e) => setQqGroupNote(e.target.value)}
                    />
                  </label>
                  <label className="mq-field">
                    <span>截止时间（留空为长期开放）</span>
                    <input
                      type="datetime-local"
                      className="mq-input"
                      value={deadlineStr}
                      onChange={(e) => setDeadlineStr(e.target.value)}
                    />
                  </label>
                  <label className="mq-field">
                    <span>每人有效投稿上限（1~10）</span>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      className="mq-input"
                      value={maxPerUser}
                      onChange={(e) => setMaxPerUser(Number(e.target.value))}
                    />
                  </label>
                </div>
                <label className="mq-field">
                  <span>审核面板补充规则（选填，显示在投稿面板顶部）</span>
                  <textarea
                    className="mq-textarea"
                    rows={2}
                    maxLength={2000}
                    placeholder="可简述投稿要求或留空（详细说明可写在下方文章正文里）"
                    value={reviewDesc}
                    onChange={(e) => setReviewDesc(e.target.value)}
                  />
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-200 select-none">
                  <HsbCheckbox
                    checked={isOpen}
                    onCheckedChange={(checked) => setIsOpen(checked)}
                  />
                  <span>立即开放谱面投稿</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-200 select-none">
                  <HsbCheckbox
                    checked={requireQq}
                    onCheckedChange={(checked) => setRequireQq(checked)}
                  />
                  <span>投稿时要求填写 QQ 号并确认已加群（关闭后不强制要求 QQ 号）</span>
                </label>
              </div>
            )}
          </div>

          {/* 可选封面图 */}
          <div className="ef-cover-field">
            <div className="ef-cover-field-head">
              <span className="ef-option-label">封面图（可选，未设时自动提取正文首图）</span>
              <div className="flex items-center gap-2">
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadCoverImage(e.target.files?.[0] ?? null);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  className="mq-btn text-xs py-1 px-2.5"
                  disabled={uploadingCover}
                  onClick={() => coverInputRef.current?.click()}
                >
                  {uploadingCover ? <Loader2 size={13} className="animate-spin" /> : <ImagePlus size={13} />}
                  {coverImage ? '更换封面' : '上传封面'}
                </button>
                {coverImage && (
                  <button
                    type="button"
                    className="mq-btn text-xs py-1 px-2.5 text-red-300"
                    onClick={() => setCoverImage(null)}
                  >
                    <Trash2 size={13} />
                    移除
                  </button>
                )}
              </div>
            </div>
            {coverImage && (
              <div className="ef-cover-preview">
                <img src={coverImage} alt="" aria-hidden="true" className="ef-cover-bg" />
                <img src={coverImage} alt="文章封面预览" className="ef-cover-fg" />
              </div>
            )}
          </div>

          {/* Markdown 编辑器 + 预览 */}
          <div className="ef-md-editor">
            <div className="ef-md-toolbar">
              <div className="ef-md-tools">
                <button
                  type="button"
                  className="ef-tool-btn"
                  title="二级标题"
                  disabled={editorTab === 'preview'}
                  onClick={() => insertSnippet('\n## ', '', '小标题')}
                >
                  <Heading2 size={14} />
                </button>
                <button
                  type="button"
                  className="ef-tool-btn"
                  title="三级标题"
                  disabled={editorTab === 'preview'}
                  onClick={() => insertSnippet('\n### ', '', '子标题')}
                >
                  <Heading3 size={14} />
                </button>
                <button
                  type="button"
                  className="ef-tool-btn"
                  title="加粗"
                  disabled={editorTab === 'preview'}
                  onClick={() => insertSnippet('**', '**', '重点文字')}
                >
                  <Bold size={14} />
                </button>
                <button
                  type="button"
                  className="ef-tool-btn"
                  title="斜体"
                  disabled={editorTab === 'preview'}
                  onClick={() => insertSnippet('*', '*', '斜体文字')}
                >
                  <Italic size={14} />
                </button>
                <button
                  type="button"
                  className="ef-tool-btn"
                  title="引用"
                  disabled={editorTab === 'preview'}
                  onClick={() => insertSnippet('\n> ', '', '引用内容')}
                >
                  <Quote size={14} />
                </button>
                <button
                  type="button"
                  className="ef-tool-btn"
                  title="列表"
                  disabled={editorTab === 'preview'}
                  onClick={() => insertSnippet('\n- ', '', '列表项')}
                >
                  <List size={14} />
                </button>
                <button
                  type="button"
                  className="ef-tool-btn"
                  title="代码块"
                  disabled={editorTab === 'preview'}
                  onClick={() => insertSnippet('\n```\n', '\n```\n', '代码或配置片段')}
                >
                  <Code size={14} />
                </button>
                <button
                  type="button"
                  className="ef-tool-btn"
                  title="插入链接"
                  disabled={editorTab === 'preview'}
                  onClick={() => insertSnippet('[', '](https://)', '链接文字')}
                >
                  <Link2 size={14} />
                </button>
                <span className="ef-tool-sep" />
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadInlineImage(e.target.files?.[0] ?? null);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  className="ef-tool-btn is-labeled"
                  disabled={editorTab === 'preview' || uploadingImage}
                  onClick={() => imageInputRef.current?.click()}
                >
                  {uploadingImage ? <Loader2 size={14} className="animate-spin" /> : <ImagePlus size={14} />}
                  上传图片
                </button>
                <button
                  type="button"
                  className={`ef-tool-btn is-labeled${videoPopoverOpen ? ' is-active' : ''}`}
                  disabled={editorTab === 'preview'}
                  onClick={() => setVideoPopoverOpen((v) => !v)}
                >
                  <Video size={14} />
                  插入视频
                </button>
              </div>

              <div className="ef-md-mode-tabs" role="tablist" aria-label="编辑模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorTab === 'write'}
                  className={`ef-md-mode-tab${editorTab === 'write' ? ' is-active' : ''}`}
                  onClick={() => setEditorTab('write')}
                >
                  <PenLine size={13} />
                  编辑
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorTab === 'preview'}
                  className={`ef-md-mode-tab${editorTab === 'preview' ? ' is-active' : ''}`}
                  onClick={() => setEditorTab('preview')}
                >
                  <Eye size={13} />
                  预览
                </button>
              </div>
            </div>

            {videoPopoverOpen && editorTab === 'write' && (
              <div className="ef-video-insert-bar">
                <input
                  type="text"
                  className="mq-input flex-1"
                  placeholder="粘贴 B站视频链接 / BV 号，或 YouTube 视频链接..."
                  value={videoInput}
                  onChange={(e) => setVideoInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleInsertVideo();
                    }
                  }}
                />
                <button type="button" className="mq-btn mq-btn-primary" onClick={handleInsertVideo}>
                  插入播放器
                </button>
                <button
                  type="button"
                  className="mq-icon-btn"
                  onClick={() => setVideoPopoverOpen(false)}
                  aria-label="收起"
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {editorTab === 'write' ? (
              <div
                className={`ef-md-textarea-wrap${draggingMedia ? ' is-dragging' : ''}`}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault();
                    setDraggingMedia(true);
                  }
                }}
                onDragLeave={() => setDraggingMedia(false)}
                onDrop={(e) => {
                  const file = e.dataTransfer.files?.[0];
                  if (file && file.type.startsWith('image/')) {
                    e.preventDefault();
                    setDraggingMedia(false);
                    void handleUploadInlineImage(file);
                  } else {
                    setDraggingMedia(false);
                  }
                }}
              >
                <textarea
                  ref={textareaRef}
                  className="ef-md-textarea"
                  rows={12}
                  maxLength={40000}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  onPaste={(e) => {
                    const items = e.clipboardData?.items;
                    if (!items) return;
                    for (const item of items) {
                      if (item.kind === 'file' && item.type.startsWith('image/')) {
                        const file = item.getAsFile();
                        if (file) {
                          e.preventDefault();
                          void handleUploadInlineImage(file);
                          break;
                        }
                      }
                    }
                  }}
                  placeholder="图片支持上传或 osu! 官方图片链接；直接粘贴或拖入图片自动上传，粘贴 B站 / YouTube 链接独占一行或点「插入视频」即可嵌入播放器..."
                />
                <div className="ef-md-status">
                  <span>支持粘贴/拖拽上传图片（≤ 10 MB）· 独占一行的 B站/YouTube 链接自动转为播放器</span>
                  <span>{body.length} / 40000</span>
                </div>
              </div>
            ) : (
              <div className="ef-md-preview-box">
                <EventMarkdownBody content={body} emptyPlaceholder="暂无正文内容，切回「编辑」开始撰写..." />
              </div>
            )}
          </div>
        </div>

        <div className="ef-editor-foot">
          <button type="button" className="mq-btn" disabled={busy} onClick={requestClose}>
            取消
          </button>
          <button
            type="button"
            className="mq-btn mq-btn-primary"
            disabled={busy}
            onClick={() => void handleSubmit()}
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            {saving ? '保存中...' : isEdit ? '保存更改' : '发布文章'}
          </button>
        </div>
      </div>
    </div>
  );
}
