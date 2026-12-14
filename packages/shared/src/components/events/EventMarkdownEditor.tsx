import { useLayoutEffect, useRef, useState } from 'react';
import {
  Bold,
  Clock,
  Code,
  Eye,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  Loader2,
  Pencil,
  Quote,
} from 'lucide-react';
import { toast } from 'sonner';
import { EVENT_MEDIA_MAX_BYTES, uploadEventMediaApi } from '../../lib/eventPostsApi';
import { formatOsuTimestamp } from '../../lib/eventMarkdown';
import EventMarkdownBody from './EventMarkdownBody';
import '../NewcomerEventSection.css';

export interface EventMarkdownEditorProps {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  maxLength?: number;
  rows?: number;
  compact?: boolean;
  disabled?: boolean;
  canUploadMedia?: boolean;
  getCurrentTimeMs?: () => number;
  getCurrentTimestampText?: () => string | null | undefined;
  onTimestampClick?: (timeMs: number, raw: string) => void;
}

export default function EventMarkdownEditor({
  value,
  onChange,
  placeholder = '支持 Markdown、上传图片或 osu! 官方图片链接，以及 osu! 时间轴（如 00:32:100）…',
  maxLength = 5000,
  rows = 4,
  compact = false,
  disabled = false,
  canUploadMedia = true,
  getCurrentTimeMs,
  getCurrentTimestampText,
  onTimestampClick,
}: EventMarkdownEditorProps) {
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [uploading, setUploading] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const valueRef = useRef(value);
  useLayoutEffect(() => { valueRef.current = value; }, [value]);

  const insertSnippet = (before: string, after = '', fallback = '') => {
    const el = textareaRef.current;
    const value = el?.value ?? valueRef.current;
    const start = Math.min(el?.selectionStart ?? value.length, value.length);
    const end = Math.min(el?.selectionEnd ?? start, value.length);
    const selected = value.slice(start, end) || fallback;
    const separator = !el && value && !value.endsWith('\n') ? '\n' : '';
    const next = value.slice(0, start) + separator + before + selected + after + value.slice(end);
    if (next.length > maxLength) {
      toast.error(`插入后将超过 ${maxLength} 字`);
      return false;
    }
    onChange(next);
    if (el) requestAnimationFrame(() => {
      el.focus();
      const cursor = start + before.length;
      el.setSelectionRange(cursor, cursor + selected.length);
    });
    return true;
  };

  const handleUploadImage = async (file: File | null) => {
    if (!file || disabled || !canUploadMedia) return;
    if (!/^image\/(jpeg|png|webp|gif)$/i.test(file.type)) {
      toast.error('仅支持 JPG、PNG、WebP 或 GIF 图片');
      return;
    }
    if (file.size > EVENT_MEDIA_MAX_BYTES) {
      toast.error('单张图片不能超过 10 MB');
      return;
    }
    setUploading(true);
    try {
      const uploaded = await uploadEventMediaApi(file);
      const alt = file.name.replace(/\.[^.]+$/, '').replace(/[[\]()]/g, '').trim() || '图片';
      if (insertSnippet(`\n![${alt}](${uploaded.url})\n`)) toast.success('图片已上传并插入');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '图片上传失败');
    } finally {
      setUploading(false);
    }
  };

  const handleInsertCurrentTime = () => {
    if (disabled) return;
    const custom = getCurrentTimestampText?.()?.trim();
    if (custom) {
      insertSnippet(`${custom} `);
      return;
    }
    if (!getCurrentTimeMs) return;
    const stamp = formatOsuTimestamp(getCurrentTimeMs());
    insertSnippet(`${stamp} - `);
  };

  return (
    <div className={`ef-md-comment-editor ${compact ? 'is-compact' : ''}`}>
      <div className="ef-md-comment-toolbar">
        <div className="ef-md-comment-tools">
          <button
            type="button"
            className="ef-tool-btn"
            title="二级标题"
            disabled={disabled}
            onClick={() => insertSnippet('\n## ', '', '小节标题')}
          >
            <Heading2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="ef-tool-btn"
            title="三级标题"
            disabled={disabled}
            onClick={() => insertSnippet('\n### ', '', '子标题')}
          >
            <Heading3 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="ef-tool-btn"
            title="粗体"
            disabled={disabled}
            onClick={() => insertSnippet('**', '**', '粗体')}
          >
            <Bold className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="ef-tool-btn"
            title="斜体"
            disabled={disabled}
            onClick={() => insertSnippet('*', '*', '斜体')}
          >
            <Italic className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="ef-tool-btn"
            title="引用"
            disabled={disabled}
            onClick={() => insertSnippet('\n> ', '', '引用内容')}
          >
            <Quote className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="ef-tool-btn"
            title="列表"
            disabled={disabled}
            onClick={() => insertSnippet('\n- ', '', '列表项')}
          >
            <List className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="ef-tool-btn"
            title="行内代码"
            disabled={disabled}
            onClick={() => insertSnippet('`', '`', 'code')}
          >
            <Code className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="ef-tool-btn"
            title="插入链接"
            disabled={disabled}
            onClick={() => insertSnippet('[', '](https://)', '链接文字')}
          >
            <Link2 className="h-3.5 w-3.5" />
          </button>

          {canUploadMedia && (
            <>
              <span className="ef-tool-sep" />
              <button
                type="button"
                className="ef-tool-btn is-text"
                disabled={disabled || uploading}
                onClick={() => fileInputRef.current?.click()}
                title="上传图片（支持粘贴图片）"
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ImagePlus className="h-3.5 w-3.5" />
                )}
                {!compact && <span>上传图片</span>}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  e.currentTarget.value = '';
                  void handleUploadImage(file);
                }}
              />
            </>
          )}

          {(getCurrentTimeMs || getCurrentTimestampText) && (
            <>
              <span className="ef-tool-sep" />
              <button
                type="button"
                className="ef-tool-btn is-text is-time"
                disabled={disabled}
                onClick={handleInsertCurrentTime}
                title="插入当前编辑器时间轴"
              >
                <Clock className="h-3.5 w-3.5" />
                <span>插入时间</span>
              </button>
            </>
          )}
        </div>

        <div className="ef-editor-tabs" role="tablist" aria-label="编辑模式切换">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'write'}
            aria-label="编辑"
            title="编辑"
            className={`ef-editor-tab ${tab === 'write' ? 'is-active' : ''}`}
            onClick={() => setTab('write')}
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'preview'}
            aria-label="预览"
            title="预览"
            className={`ef-editor-tab ${tab === 'preview' ? 'is-active' : ''}`}
            onClick={() => setTab('preview')}
          >
            <Eye className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {tab === 'write' ? (
        <textarea
          ref={textareaRef}
          className="ef-md-comment-textarea"
          rows={rows}
          maxLength={maxLength}
          disabled={disabled || uploading}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onPaste={(e) => {
            if (!canUploadMedia || disabled) return;
            const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'));
            if (file) {
              e.preventDefault();
              void handleUploadImage(file);
            }
          }}
        />
      ) : (
        <div className="ef-md-comment-preview">
          <EventMarkdownBody
            content={value}
            emptyPlaceholder="暂无内容，切换到编辑区输入评语…"
            onTimestampClick={onTimestampClick}
          />
        </div>
      )}
    </div>
  );
}
