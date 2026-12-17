import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  Download, FolderOpen, Link2, Loader2, MessageSquare, Send, Trash2,
} from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Textarea } from '@/components/ui/textarea';
import { FavoriteButton, StarRating } from '@/components/social/widgets';
import { ReportButton } from '@/components/ReportButton';
import { useStore } from '@/store';
import {
  deleteCommentApi, fetchCommentsApi, fetchLibraryDetail, libraryZipUrl, postCommentApi,
} from '@/lib/api';
import { getPublicSiteOrigin } from '@/lib/desktopBridge';
import { loginUrlFor } from '@/lib/route';
import { buildLibraryQuery } from '@/lib/libraryUrl';
import { usePublicSettings } from '@/lib/usePublicSettings';
import { useSiteEvents } from '@/lib/siteEvents';
import type { CommentRow, CommunityLibrary } from '@/types';

/** DB 里的时间没有时区；按 UTC 解析，和通知铃保持一致。 */
function relativeTime(value: string): string {
  const iso = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value.replace(' ', 'T')}Z`;
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return value;
  const seconds = Math.max(0, (Date.now() - time) / 1000);
  if (seconds < 60) return '刚刚';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  if (seconds < 86400 * 30) return `${Math.floor(seconds / 86400)} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

interface CommentNode {
  comment: CommentRow;
  children: CommentNode[];
}

/** 后端返回扁平列表；父评论被删后，回复作为顶层继续显示。 */
function buildCommentTree(rows: CommentRow[]): CommentNode[] {
  const nodes = new Map<number, CommentNode>();
  for (const comment of rows) nodes.set(comment.id, { comment, children: [] });
  const roots: CommentNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.comment.parent_id == null ? null : nodes.get(node.comment.parent_id);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

const actionClass = 'inline-flex items-center gap-1.5 rounded-md border border-[#322e4c] bg-[#1a182c] px-3 py-1.5 text-xs text-zinc-300 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:border-[#FF66AB]/40 hover:bg-[#231f3a] hover:text-white active:scale-[0.97]';

export default function LibraryDetailDialog() {
  const lib = useStore((s) => s.libraryDetail);
  // 关闭时整块卸载：公开设置、评论请求和订阅都不该在其它页面常驻；按 lib.id 挂载保证换库状态彻底隔离。
  return lib ? <LibraryDetailDialogContent key={lib.id} lib={lib} /> : null;
}

function LibraryDetailDialogContent({ lib }: { lib: CommunityLibrary }) {
  const close = useStore((s) => s.closeLibraryDetail);
  const user = useStore((s) => s.user);
  const navigateLibrary = useStore((s) => s.navigateLibrary);
  const setViewUser = useStore((s) => s.setViewUser);
  const settings = usePublicSettings();
  const libId = lib.id;

  const [info, setInfo] = useState<CommunityLibrary>(lib);
  const [coverOk, setCoverOk] = useState(true);
  const [comments, setComments] = useState<CommentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [replyTo, setReplyTo] = useState<CommentRow | null>(null);
  const [sending, setSending] = useState(false);
  const [rating, setRating] = useState<{ avg: number | null; count: number }>(() => ({
    avg: lib.avg_rating ?? null,
    count: lib.rating_count ?? 0,
  }));
  const serial = useRef({ value: 0 });
  const initialHasStatsRef = useRef(lib.avg_rating !== undefined && lib.rating_count !== undefined);

  const load = useCallback(async (id: number) => {
    const counter = serial.current;
    const generation = ++counter.value;
    setLoading(true);
    setError(null);
    try {
      const result = await fetchCommentsApi(id);
      if (generation === counter.value) setComments(result.comments);
    } catch (err) {
      if (generation === counter.value) {
        setError(err instanceof Error ? err.message : '评论加载失败，请重试');
      }
    } finally {
      if (generation === counter.value) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const counter = serial.current;
    const generation = ++counter.value;
    void fetchCommentsApi(libId)
      .then((result) => {
        if (generation === counter.value) {
          setComments(result.comments);
          setError(null);
        }
      })
      .catch((err) => {
        if (generation === counter.value) {
          setError(err instanceof Error ? err.message : '评论加载失败，请重试');
        }
      })
      .finally(() => {
        if (generation === counter.value) setLoading(false);
      });
    return () => { counter.value++; };
  }, [libId]);

  // 公开主页的库列表不带社交统计；打开详情时按 libId 补一次当前库数据（不因父组件新对象引用重复拉取）。
  useEffect(() => {
    if (initialHasStatsRef.current) return;
    let alive = true;
    void fetchLibraryDetail(libId).then((detail) => {
      if (!alive) return;
      setInfo((prev) => ({
        ...prev,
        ...detail.library,
        owner_username: detail.owner?.username ?? prev.owner_username,
        owner_avatar: detail.owner?.avatar ?? prev.owner_avatar,
        owner_osu_id: detail.owner?.osu_id ?? prev.owner_osu_id,
      }));
      setRating({
        avg: detail.library.avg_rating ?? null,
        count: detail.library.rating_count ?? 0,
      });
    }).catch(() => { /* 统计读取失败时保留卡片数据 */ });
    return () => { alive = false; };
  }, [libId]);

  useSiteEvents(
    ['comments', 'libraries'],
    () => {
      const counter = serial.current;
      const generation = ++counter.value;
      void fetchCommentsApi(libId)
        .then((result) => {
          if (generation === counter.value) {
            setComments(result.comments);
            setError(null);
          }
        })
        .catch(() => { /* keep existing comments */ });
      void fetchLibraryDetail(libId, { force: true })
        .then((detail) => {
          setInfo((prev) => ({
            ...prev,
            ...detail.library,
            owner_username: detail.owner?.username ?? prev.owner_username,
            owner_avatar: detail.owner?.avatar ?? prev.owner_avatar,
            owner_osu_id: detail.owner?.osu_id ?? prev.owner_osu_id,
          }));
          setRating({
            avg: detail.library.avg_rating ?? null,
            count: detail.library.rating_count ?? 0,
          });
        })
        .catch(() => { /* keep existing detail */ });
    },
    { libraryId: libId },
  );

  const tree = useMemo(() => buildCommentTree(comments), [comments]);

  const shown = info;

  const isOwn = user?.id === shown.owner_id;
  const commentsEnabled = settings?.commentsEnabled !== false;
  const ownerName = shown.owner_username ?? '未知用户';
  const tags = (shown.tags ?? '').split(',').map((tag) => tag.trim()).filter(Boolean);
  const canDelete = (comment: CommentRow) =>
    !!user && (comment.user.osu_id === user.osu_id || user.role !== 'user');

  const openLibrary = () => {
    navigateLibrary(shown.is_system ? 'official' : { kind: 'community', id: shown.id });
    close();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = body.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const result = await postCommentApi(shown.id, { content: text, parentId: replyTo?.id });
      if (user) {
        setComments((current) => [...current, {
          ...result.comment,
          user: { username: user.username, avatar: user.avatar, osu_id: user.osu_id },
        }]);
      }
      setBody('');
      setReplyTo(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '评论发送失败，输入已保留');
    } finally {
      setSending(false);
    }
  };

  const copyLink = async () => {
    const query = buildLibraryQuery({ library: shown.id, user: null, category: null, q: '', filter: '' });
    const url = `${getPublicSiteOrigin()}/?${query}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success('音效库链接已复制');
    } catch {
      toast.error('复制失败，请手动复制地址栏');
    }
  };

  const removeComment = async (comment: CommentRow) => {
    if (!await confirmDialog({ tone: 'danger', description: '删除这条评论？' })) return;
    try {
      await deleteCommentApi(comment.id);
      setComments((current) => current.filter((item) => item.id !== comment.id));
      if (replyTo?.id === comment.id) setReplyTo(null);
      toast.success('评论已删除');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    }
  };

  const renderComment = (node: CommentNode, depth: number): ReactNode => (
    <div
      key={node.comment.id}
      className="rounded-lg border border-[#28243c] bg-[#181628] px-3 py-2"
      style={depth ? { marginLeft: Math.min(depth, 3) * 14 } : undefined}
    >
      <div className="flex items-start gap-2">
        <Avatar className="mt-0.5 h-6 w-6 shrink-0">
          <AvatarImage src={node.comment.user.avatar || undefined} alt={node.comment.user.username} />
          <AvatarFallback className="bg-[#28243c] text-[10px] text-white">
            {node.comment.user.username.slice(0, 1).toUpperCase()}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-xs font-medium text-zinc-200">{node.comment.user.username}</span>
            <span className="text-[10px] text-zinc-500">{relativeTime(node.comment.created_at)}</span>
            <span className="ml-auto flex items-center gap-2 text-[10px]">
              <button
                type="button"
                className="rounded px-1.5 py-0.5 text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/10 hover:text-[#FF66AB] active:scale-95"
                onClick={() => setReplyTo(node.comment)}
              >
                回复
              </button>
              {user && node.comment.user.osu_id !== user.osu_id && (
                <ReportButton targetType="comment" targetId={node.comment.id} size={12} />
              )}
              {canDelete(node.comment) && (
                <button
                  type="button"
                  className="rounded p-1 text-zinc-600 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-red-500/10 hover:text-red-400 active:scale-90"
                  onClick={() => void removeComment(node.comment)}
                  aria-label={`删除 ${node.comment.user.username} 的评论`}
                >
                  <Trash2 size={12} />
                </button>
              )}
            </span>
          </div>
          <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-300">
            {node.comment.content}
          </p>
        </div>
      </div>
      {node.children.length > 0 && (
        <div className="mt-2 space-y-2">
          {node.children.map((child) => renderComment(child, depth + 1))}
        </div>
      )}
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="flex max-h-[88dvh] flex-col gap-0 overflow-hidden border-[#322e4c] bg-[#12111f] p-0 text-zinc-200 sm:max-w-3xl">
        <div className="relative h-36 shrink-0 overflow-hidden bg-linear-to-br/srgb from-[#FF66AB]/40 via-[#7a2d55]/30 to-[#12111f]">
          {shown.cover_image && coverOk ? (
            <img
              src={`/api/libraries/${shown.id}/cover`}
              alt={shown.library_name}
              className="h-full w-full object-cover"
              onError={() => setCoverOk(false)}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center">
              <span className="text-5xl font-bold text-white/60">
                {shown.library_name.slice(0, 1).toUpperCase()}
              </span>
            </div>
          )}
          <div className="absolute inset-0 bg-linear-to-t/srgb from-[#12111f] via-[#12111f]/20 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 p-5">
            <DialogTitle className="truncate pr-8 text-xl font-semibold text-white">
              {shown.library_name}
            </DialogTitle>
            <DialogDescription className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
              <button
                type="button"
                className="inline-flex items-center gap-1.5 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:text-[#FF66AB] active:scale-[0.98] disabled:cursor-default disabled:hover:text-inherit"
                onClick={() => {
                  if (shown.owner_osu_id) {
                    setViewUser(shown.owner_osu_id);
                    close();
                  }
                }}
                disabled={!shown.owner_osu_id}
              >
                <Avatar className="h-4 w-4">
                  <AvatarImage src={shown.owner_avatar || undefined} alt={ownerName} />
                  <AvatarFallback className="bg-[#28243c] text-[8px] text-white">
                    {ownerName.slice(0, 1).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                {ownerName}
              </button>
              <span>·</span>
              <span>v{shown.version ?? '1.0'}</span>
              {shown.visibility === 'private' && <span className="text-amber-300">· 私人</span>}
            </DialogDescription>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <StarRating
              libraryId={shown.id}
              avg={rating.avg}
              count={rating.count}
              isOwn={isOwn}
              size={16}
              onRated={(avg, count) => setRating({ avg, count })}
            />
            <FavoriteButton
              targetType="library"
              targetId={String(shown.id)}
              initialCount={shown.favorite_count ?? 0}
            />
            {!shown.is_system && (
              <a
                href={libraryZipUrl(shown.id)}
                download
                className={actionClass}
                title="下载整库 ZIP（超过 300MB 时请逐文件下载）"
              >
                <Download size={14} /> 下载整库 ZIP
              </a>
            )}
            <button type="button" className={actionClass} onClick={openLibrary}>
              <FolderOpen size={14} /> 打开音效库
            </button>
            {!shown.is_system && (
              <button type="button" className={actionClass} onClick={() => void copyLink()}>
                <Link2 size={14} /> 复制链接
              </button>
            )}
            {!shown.is_system && !isOwn && (
              <ReportButton targetType="library" targetId={shown.id} size={14} className="ml-auto inline-flex items-center" />
            )}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg border border-[#28243c] bg-[#181628] p-2.5">
              <div className="text-base font-semibold tabular-nums text-white">{shown.file_count ?? 0}</div>
              <div className="text-[10px] text-zinc-500">音效文件</div>
            </div>
            <div className="rounded-lg border border-[#28243c] bg-[#181628] p-2.5">
              <div className="text-base font-semibold tabular-nums text-white">{shown.downloads ?? 0}</div>
              <div className="text-[10px] text-zinc-500">整库下载</div>
            </div>
            <div className="rounded-lg border border-[#28243c] bg-[#181628] p-2.5">
              <div className="text-base font-semibold tabular-nums text-white">{rating.count}</div>
              <div className="text-[10px] text-zinc-500">评分人数</div>
            </div>
            <div className="rounded-lg border border-[#28243c] bg-[#181628] p-2.5">
              <div className="truncate text-base font-semibold text-white">v{shown.version ?? '1.0'}</div>
              <div className="text-[10px] text-zinc-500">当前版本</div>
            </div>
          </div>

          {tags.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <span key={tag} className="rounded-full bg-[#28243c] px-2 py-0.5 text-[10px] text-zinc-400">
                  {tag}
                </span>
              ))}
            </div>
          )}

          <section className="mt-5 border-t border-[#28243c] pt-4" aria-labelledby="library-detail-comments">
            <div className="flex items-center gap-2">
              <MessageSquare size={15} className="text-[#FF66AB]" />
              <h2 id="library-detail-comments" className="text-sm font-semibold text-white">评论</h2>
              <span className="text-[10px] tabular-nums text-zinc-500">{comments.length}</span>
              <button
                type="button"
                className="ml-auto rounded px-1.5 py-0.5 text-[10px] text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/10 hover:text-[#FF66AB] active:scale-95 disabled:opacity-40"
                disabled={loading}
                onClick={() => void load(shown.id)}
              >
                刷新
              </button>
            </div>

            {error && (
              <div className="mt-3 rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-300">
                {error}
                <button type="button" className="ml-2 underline transition-opacity cursor-pointer hover:opacity-80 active:opacity-65" onClick={() => void load(shown.id)}>重试</button>
              </div>
            )}

            <div className="mt-3 space-y-2">
              {loading && comments.length === 0 ? (
                <div className="flex items-center gap-2 py-3 text-xs text-zinc-500">
                  <Loader2 size={14} className="animate-spin" /> 正在读取评论…
                </div>
              ) : comments.length === 0 ? (
                <p className="py-2 text-xs text-zinc-500">还没有评论。说说这个库怎么样？</p>
              ) : (
                tree.map((node) => renderComment(node, 0))
              )}
            </div>

            {!commentsEnabled ? (
              <p className="mt-4 rounded-md border border-[#28243c] bg-[#181628] px-3 py-2 text-xs text-zinc-500">
                评论功能暂时关闭。
              </p>
            ) : user ? (
              <form className="mt-4" onSubmit={submit}>
                {replyTo && (
                  <div className="mb-1.5 flex items-center gap-2 text-[10px] text-zinc-500">
                    回复 @{replyTo.user.username}
                    <button type="button" className="text-zinc-400 underline transition-colors cursor-pointer hover:text-white active:opacity-75" onClick={() => setReplyTo(null)}>取消</button>
                  </div>
                )}
                <Textarea
                  value={body}
                  maxLength={1000}
                  rows={3}
                  placeholder="写下你的评论…"
                  aria-label="评论内容"
                  onChange={(event) => setBody(event.target.value)}
                  className="min-h-20 resize-none border-[#322e4c] bg-[#0e0d18] text-xs text-zinc-200"
                />
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-[10px] tabular-nums text-zinc-600">{body.length} / 1000</span>
                  <button
                    type="submit"
                    disabled={sending || !body.trim()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#FF66AB] px-3 py-1.5 text-xs font-medium text-[var(--hsb-on-accent,#2a0f1f)] transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#ff80ba] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-[#FF66AB]"
                  >
                    {sending ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                    {sending ? '发送中…' : '发送'}
                  </button>
                </div>
              </form>
            ) : (
              <a
                href={loginUrlFor(window.location.pathname + window.location.search)}
                className="mt-4 inline-flex rounded-md border border-[#FF66AB]/40 bg-[#FF66AB]/10 px-3 py-1.5 text-xs text-[#FF9CC8] transition-colors hover:bg-[#FF66AB]/20"
              >
                登录后评论
              </a>
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
