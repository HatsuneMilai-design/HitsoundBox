import { useMemo, useState } from 'react';
import { Loader2, LogIn, MessageSquare, Reply, Send, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { confirmDialog } from '@/components/ui';
import { useStore } from '@/store';
import { loginUrlFor } from '@/lib/route';
import { safeHttpUrl } from '@/lib/safeUrl';
import {
  deleteEventCommentApi,
  safeIsoDate,
  postEventCommentApi,
  type EventPostComment,
} from '@/lib/eventPostsApi';

interface EventCommentsSectionProps {
  postId: string;
  comments: EventPostComment[];
  onChanged: () => Promise<void> | void;
}

function formatCommentTime(ts: number): string {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function EventCommentsSection({
  postId,
  comments,
  onChanged,
}: EventCommentsSectionProps) {
  const user = useStore((s) => s.user);
  const setViewUser = useStore((s) => s.setViewUser);

  const [body, setBody] = useState('');
  const [replyTo, setReplyTo] = useState<EventPostComment | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deletingIds, setDeletingIds] = useState<ReadonlySet<string>>(() => new Set());

  // 组织一二级楼层：若父评论已删除则自动提升为顶层，避免孤儿回复消失。
  const { roots, repliesByParent } = useMemo(() => {
    const idSet = new Set(comments.map((c) => c.id));
    const rootList: EventPostComment[] = [];
    const replyMap = new Map<string, EventPostComment[]>();
    for (const c of comments) {
      if (c.parentId && idSet.has(c.parentId)) {
        const list = replyMap.get(c.parentId) ?? [];
        list.push(c);
        replyMap.set(c.parentId, list);
      } else {
        rootList.push(c);
      }
    }
    return { roots: rootList, repliesByParent: replyMap };
  }, [comments]);

  const handleSubmit = async () => {
    const text = body.trim();
    if (!text) {
      toast.error('请输入评论内容');
      return;
    }
    if (text.length > 1000) {
      toast.error('评论内容不能超过 1000 字');
      return;
    }
    setSubmitting(true);
    try {
      await postEventCommentApi(postId, {
        body: text,
        parentId: replyTo ? replyTo.id : null,
      });
      setBody('');
      setReplyTo(null);
      toast.success('评论已发布');
      await onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '发表评论失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (comment: EventPostComment) => {
    if (deletingIds.has(comment.id)) return;
    const confirmed = await confirmDialog({
      title: '确认删除评论？',
      description: '删除后无法恢复。',
      confirmLabel: '确认删除',
      tone: 'danger',
    });
    if (!confirmed) return;
    setDeletingIds(prev => new Set(prev).add(comment.id));
    try {
      await deleteEventCommentApi(postId, comment.id);
      if (replyTo?.id === comment.id) setReplyTo(null);
      toast.success('评论已删除');
      await onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除评论失败');
    } finally {
      setDeletingIds(prev => {
        const next = new Set(prev);
        next.delete(comment.id);
        return next;
      });
    }
  };

  const renderComment = (comment: EventPostComment, isReply = false) => {
    const avatar = safeHttpUrl(comment.author.avatar, { httpsOnly: true });
    return (
      <div key={comment.id} className={`ef-comment-item${isReply ? ' is-reply' : ''}`}>
        <button
          type="button"
          className="ef-comment-avatar-btn"
          onClick={() => setViewUser(comment.author.osuId)}
          title={`查看 ${comment.author.username} 的主页`}
        >
          {avatar ? (
            <img src={avatar} alt={comment.author.username} className="ef-comment-avatar" />
          ) : (
            <span className="ef-comment-avatar ef-avatar-fallback">
              {comment.author.username.slice(0, 1).toUpperCase()}
            </span>
          )}
        </button>

        <div className="ef-comment-main">
          <div className="ef-comment-meta">
            <button
              type="button"
              className="ef-comment-author"
              onClick={() => setViewUser(comment.author.osuId)}
            >
              {comment.author.username}
            </button>
            <time className="ef-comment-time" dateTime={safeIsoDate(comment.createdAt)}>
              {formatCommentTime(comment.createdAt)}
            </time>
            <div className="ef-comment-actions">
              {user && (
                <button
                  type="button"
                  className="ef-comment-action-btn"
                  onClick={() => setReplyTo(comment)}
                >
                  <Reply size={12} />
                  回复
                </button>
              )}
              {comment.canDelete && (
                <button
                  type="button"
                  className="ef-comment-action-btn is-danger"
                  disabled={deletingIds.has(comment.id)}
                  onClick={() => void handleDelete(comment)}
                >
                  {deletingIds.has(comment.id) ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Trash2 size={12} />
                  )}
                  删除
                </button>
              )}
            </div>
          </div>

          <p className="ef-comment-body">{comment.body}</p>
        </div>
      </div>
    );
  };

  return (
    <section className="ef-comments" aria-label="讨论区">
      <header className="ef-comments-head">
        <h3 className="ef-comments-title">
          <MessageSquare size={16} />
          讨论区
          <span className="ef-comments-count">{comments.length}</span>
        </h3>
      </header>

      {user ? (
        <div className="ef-comment-composer">
          {replyTo && (
            <div className="ef-reply-banner">
              <span>
                正在回复 <strong>{replyTo.author.username}</strong>：
                {replyTo.body.slice(0, 48)}
                {replyTo.body.length > 48 ? '…' : ''}
              </span>
              <button
                type="button"
                className="ef-reply-cancel"
                onClick={() => setReplyTo(null)}
                aria-label="取消回复"
              >
                <X size={13} />
              </button>
            </div>
          )}
          <textarea
            className="ef-comment-textarea"
            rows={3}
            maxLength={1000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={
              replyTo ? `回复 ${replyTo.author.username}...` : '写下你的想法、问题或反馈...'
            }
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !submitting) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
          />
          <div className="ef-comment-composer-foot">
            <span className="ef-comment-hint">
              {body.trim().length} / 1000
            </span>
            <button
              type="button"
              className="mq-btn mq-btn-primary"
              disabled={submitting || !body.trim()}
              onClick={() => void handleSubmit()}
            >
              {submitting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
              {submitting ? '发送中...' : '发表评论'}
            </button>
          </div>
        </div>
      ) : (
        <div className="ef-comment-guest">
          <span>登录后即可参与讨论与回复</span>
          <a className="mq-btn mq-btn-primary" href={loginUrlFor(`/events/${postId}`)}>
            <LogIn size={14} />
            使用 osu! 登录
          </a>
        </div>
      )}

      {roots.length === 0 ? (
        <div className="ef-comments-empty">还没有评论，来发表第一条讨论吧</div>
      ) : (
        <div className="ef-comment-list">
          {roots.map((root) => {
            const replies = repliesByParent.get(root.id) ?? [];
            return (
              <div key={root.id} className="ef-comment-thread">
                {renderComment(root, false)}
                {replies.length > 0 && (
                  <div className="ef-comment-replies">
                    {replies.map((reply) => renderComment(reply, true))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
