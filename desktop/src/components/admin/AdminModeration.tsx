import { confirmDialog } from '@/components/ui/confirm-dialog';
/**
 * Phase I2 admin tabs: review queue (approve/reject + owner notification),
 * reports (resolve / dismiss / hide), comment moderation (hide / delete).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSiteEvents } from '@/lib/siteEvents';
import { Check, Eye, Loader2, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  deleteAdminCommentApi, fetchAdminCommentsApi, fetchAdminReportsApi, fetchReviewQueueApi,
  reportActionApi, reviewActionApi, setCommentStatusApi,
} from '@/lib/api';
import type { AdminCommentRow, AdminLibraryRow, ReportRow } from '@/types';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import RevisionPreview from '@/components/RevisionPreview';
import { formatBytes, parseUtcDate } from '@/lib/format';
import { createLatestRequest } from '@/lib/latestRequest';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { AppSelect } from '@/components/ui/app-select';

function relTime(iso: string): string {
  return parseUtcDate(iso).toLocaleString();
}

// ── review queue ─────────────────────────────────────────────────────────────

export function AdminReview() {
  const [libs, setLibs] = useState<AdminLibraryRow[] | null>(null);
  const [rejecting, setRejecting] = useState<AdminLibraryRow | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<AdminLibraryRow | null>(null);
  const [error, setError] = useState('');
  const latest = useRef(createLatestRequest());

  const load = useCallback(async () => {
    setError('');
    try {
      const result = await latest.current.run(() => fetchReviewQueueApi());
      if (result.current) setLibs(result.value.libraries);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '加载失败';
      setError(msg);
      toast.error(msg);
    }
  }, []);

  useEffect(() => {
    const request = latest.current;
    queueMicrotask(() => void load());
    return () => request.cancel();
  }, [load]);

  useSiteEvents(['admin', 'libraries'], () => {
    void fetchReviewQueueApi().then((r) => setLibs(r.libraries)).catch(() => { /* keep existing */ });
  });

  const act = async (lib: AdminLibraryRow, action: 'approve' | 'reject', rs = '') => {
    setBusy(true);
    try {
      await reviewActionApi(lib.id, action, rs, lib.pending_revision_id);
      toast.success(
        action === 'approve' ? `已通过「${lib.library_name}」并通知作者` : `已驳回「${lib.library_name}」并通知作者`,
      );
      setRejecting(null);
      setPreview(null);
      setReason('');
      void load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  if (error && !libs) {
    return (
      <div className="flex flex-col items-center gap-2 py-16 text-xs text-zinc-400">
        <p>{error}</p>
        <Button size="sm" variant="outline" onClick={() => void load()}>重试</Button>
      </div>
    );
  }

  if (!libs) {
    return (
      <div className="flex justify-center py-16 text-zinc-500">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-[11px] text-zinc-500">
        待审核的转载 / 强制送审音效库，按提交时间升序。通过 / 驳回都会通知作者并写入日志。
      </p>
      <div className="overflow-x-auto rounded-lg border border-[#28243c]">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[#28243c] bg-[#0e0d18] text-[10px] uppercase tracking-wider text-zinc-500">
              <th className="px-3 py-2">音效库</th>
              <th className="px-3 py-2">作者</th>
              <th className="px-3 py-2">溯源</th>
              <th className="px-3 py-2 text-right">文件</th>
              <th className="px-3 py-2">提交时间</th>
              <th className="px-3 py-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {libs.map((lib) => (
              <tr key={lib.id} className="border-b border-[#28243c]/60 text-zinc-300 hover:bg-[#181628]">
                <td className="max-w-48 px-3 py-1.5">
                  <div className="truncate font-medium">{lib.library_name}</div>
                  {lib.pending_revision_id ? (
                    <div className="mt-1 text-[10px] text-amber-300">
                      待审 v{lib.pending_version} · 当前{lib.visibility === 'private' ? '私密' : '公开'} v{lib.version}
                    </div>
                  ) : <div className="text-[10px] text-amber-300">首次提交待审 · v{lib.version}</div>}
                  <div className="truncate text-[10px] text-zinc-500">{lib.tags || '—'}</div>
                </td>
                <td className="px-3 py-1.5 text-zinc-400">{lib.owner_username}</td>
                <td className="max-w-56 px-3 py-1.5">
                  {lib.source_type === 'reupload' ? (
                    <div className="text-[10px] text-zinc-500">
                      <div className="truncate">原作者：{lib.original_creator}（{lib.original_creator_id ?? '—'}）</div>
                      {lib.source_url && /^https?:\/\//i.test(lib.source_url) && (
                        <a href={lib.source_url} target="_blank" rel="noreferrer" className="text-[#FF66AB] hover:underline">
                          来源链接
                        </a>
                      )}
                      <div className="truncate" title={lib.license_info ?? ''}>授权：{lib.license_info || '—'}</div>
                    </div>
                  ) : (
                    <span className="text-[10px] text-zinc-500">原创（强制送审）</span>
                  )}
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums">
                  {lib.file_count ?? 0}
                  <div className="text-[10px] text-zinc-500">{formatBytes(lib.total_size ?? 0)}</div>
                </td>
                <td className="px-3 py-1.5 whitespace-nowrap text-zinc-500">{relTime(lib.submitted_at ?? lib.created_at)}</td>
                <td className="px-3 py-1.5 text-right">
                  <div className="flex justify-end gap-1">
                    <Button size="sm" variant="outline" className="h-6 gap-1 border-[#28243c] bg-[#1c192e] px-2 text-[11px] hover:bg-[#28243c] hover:text-zinc-100" disabled={busy} onClick={() => setPreview(lib)}>
                      <Eye className="h-3 w-3" />预览
                    </Button>
                    <Button
                      size="sm"
                      className="h-6 gap-1 bg-emerald-600 px-2 text-[11px] text-white hover:bg-emerald-500"
                      disabled={busy}
                      onClick={() => void act(lib, 'approve')}
                    >
                      <Check className="h-3 w-3" /> 通过
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 gap-1 px-2 text-[11px] text-red-400 hover:bg-red-500/10"
                      disabled={busy}
                      onClick={() => {
                        setReason('');
                        setRejecting(lib);
                      }}
                    >
                      <X className="h-3 w-3" /> 驳回
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
            {libs.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-8 text-center text-zinc-600">审核队列为空 🎉</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={rejecting !== null} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent className="border-[#28243c] bg-[#12111f] text-white">
          <DialogHeader>
            <DialogTitle className="text-sm">驳回「{rejecting?.library_name}」v{rejecting?.pending_version ?? rejecting?.version}</DialogTitle>
            <DialogDescription className="text-xs">
              驳回原因会随通知发给作者（必填）。
            </DialogDescription>
          </DialogHeader>
          <Input
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            placeholder="驳回原因…"
            className="border-[#28243c] bg-[#0e0d18] text-xs"
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRejecting(null)}>取消</Button>
            <Button
              className="bg-red-500 text-white hover:bg-red-400"
              disabled={busy || !reason.trim()}
              onClick={() => rejecting && void act(rejecting, 'reject', reason.trim())}
            >
              {busy ? '提交中…' : '确认驳回'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {preview && (
        <RevisionPreview libraryId={preview.id} libraryName={preview.library_name} revisionId={preview.pending_revision_id}
          version={preview.pending_version ?? preview.version} open onOpenChange={next => !next && setPreview(null)} />
      )}
    </div>
  );
}

// ── reports ──────────────────────────────────────────────────────────────────

const REPORT_KIND_LABEL: Record<string, string> = {
  spam: '垃圾', inappropriate: '不当内容', copyright: '侵权', other: '其他',
};
const REPORT_STATUS_LABEL: Record<string, string> = {
  open: '待处理', resolved: '已处理', dismissed: '已忽略',
};

export function AdminReports() {
  const [status, setStatus] = useState('open');
  const [reports, setReports] = useState<ReportRow[] | null>(null);
  const latest = useRef(createLatestRequest());

  const load = useCallback(async () => {
    try {
      const result = await latest.current.run(() => fetchAdminReportsApi(status));
      if (result.current) setReports(result.value.reports);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '加载失败');
    }
  }, [status]);

  useEffect(() => {
    const request = latest.current;
    queueMicrotask(() => void load());
    return () => request.cancel();
  }, [load]);

  useSiteEvents(['admin'], () => {
    void fetchAdminReportsApi(status).then((r) => setReports(r.reports)).catch(() => { /* keep existing */ });
  });

  const act = async (r: ReportRow, action: 'resolve' | 'dismiss' | 'hide') => {
    const label = action === 'resolve' ? '标记已处理' : action === 'dismiss' ? '忽略' : '隐藏目标并处理';
    if (action === 'hide' && !await confirmDialog(`隐藏该${r.target_type === 'library' ? '音效库' : '评论'}并将举报标记为已处理？`)) return;
    try {
      await reportActionApi(r.id, action);
      toast.success(`${label}（已写入日志）`);
      void load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <AppSelect
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="h-8 rounded-md border border-[#28243c] bg-[#0e0d18] px-2 text-xs text-zinc-300"
        >
          <option value="open">待处理</option>
          <option value="resolved">已处理</option>
          <option value="dismissed">已忽略</option>
          <option value="">全部</option>
        </AppSelect>
        <span className="text-[11px] text-zinc-500">「隐藏」会同时下架目标（库→hidden / 评论→hidden）</span>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[#28243c]">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[#28243c] bg-[#0e0d18] text-[10px] uppercase tracking-wider text-zinc-500">
              <th className="px-3 py-2">#</th>
              <th className="px-3 py-2">对象</th>
              <th className="px-3 py-2">类型</th>
              <th className="px-3 py-2">说明</th>
              <th className="px-3 py-2">举报人</th>
              <th className="px-3 py-2">时间</th>
              <th className="px-3 py-2">状态</th>
              <th className="px-3 py-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {(reports ?? []).map((r) => (
              <tr key={r.id} className="border-b border-[#28243c]/60 text-zinc-300 hover:bg-[#181628]">
                <td className="px-3 py-1.5 tabular-nums text-zinc-500">{r.id}</td>
                <td className="max-w-52 px-3 py-1.5">
                  <span className="mr-1 rounded bg-[#28243c] px-1 py-0.5 text-[9px] text-zinc-400">
                    {r.target_type === 'library' ? '库' : '评论'}
                  </span>
                  <span className="truncate" title={r.target_label ?? ''}>{r.target_label ?? `#${r.target_id}`}</span>
                </td>
                <td className="px-3 py-1.5">{REPORT_KIND_LABEL[r.kind] ?? r.kind}</td>
                <td className="max-w-56 truncate px-3 py-1.5 text-zinc-500" title={r.description}>
                  {r.description || '—'}
                </td>
                <td className="px-3 py-1.5 text-zinc-400">{r.reporter_username ?? '—'}</td>
                <td className="px-3 py-1.5 whitespace-nowrap text-zinc-500">{relTime(r.created_at)}</td>
                <td className="px-3 py-1.5">
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                    r.status === 'open'
                      ? 'bg-amber-500/15 text-amber-300'
                      : r.status === 'resolved'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-[#28243c] text-zinc-500'
                  }`}>
                    {REPORT_STATUS_LABEL[r.status] ?? r.status}
                  </span>
                </td>
                <td className="px-3 py-1.5 text-right">
                  {r.status === 'open' && (
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px] text-orange-300 hover:bg-orange-500/10" onClick={() => void act(r, 'hide')}>
                        隐藏
                      </Button>
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px] text-emerald-300 hover:bg-emerald-500/10" onClick={() => void act(r, 'resolve')}>
                        已处理
                      </Button>
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px] text-zinc-500" onClick={() => void act(r, 'dismiss')}>
                        忽略
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
            {reports && reports.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-8 text-center text-zinc-600">暂无举报</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── comments moderation ──────────────────────────────────────────────────────

export function AdminComments() {
  const [q, setQ] = useState('');
  const [comments, setComments] = useState<AdminCommentRow[] | null>(null);
  const latest = useRef(createLatestRequest());

  const load = useCallback(async () => {
    try {
      const result = await latest.current.run(() => fetchAdminCommentsApi(q));
      if (result.current) setComments(result.value.comments);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '加载失败');
    }
  }, [q]);

  useEffect(() => {
    const request = latest.current;
    const t = setTimeout(() => void load(), 250);
    return () => { clearTimeout(t); request.cancel(); };
  }, [load]);

  useSiteEvents(['admin', 'comments'], () => {
    void fetchAdminCommentsApi(q).then((r) => setComments(r.comments)).catch(() => { /* keep existing */ });
  });

  const toggle = async (c: AdminCommentRow) => {
    const next = c.status === 'hidden' ? 'visible' : 'hidden';
    try {
      await setCommentStatusApi(c.id, next);
      toast.success(next === 'hidden' ? '已隐藏（已写入日志）' : '已恢复显示');
      void load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    }
  };

  const remove = async (c: AdminCommentRow) => {
    if (!await confirmDialog({ tone: 'danger', description: `永久删除评论 #${c.id}？此操作不可恢复（回复将失去父级）。` })) return;
    try {
      await deleteAdminCommentApi(c.id);
      toast.success('已删除（已写入日志）');
      void load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除失败');
    }
  };

  return (
    <div className="space-y-3">
      <div className="relative max-w-sm">
        <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索评论内容 / 用户名…"
          className="h-8 border-[#28243c] bg-[#0e0d18] pl-8 text-xs"
        />
      </div>

      <div className="overflow-x-auto rounded-lg border border-[#28243c]">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[#28243c] bg-[#0e0d18] text-[10px] uppercase tracking-wider text-zinc-500">
              <th className="px-3 py-2">#</th>
              <th className="px-3 py-2">内容</th>
              <th className="px-3 py-2">作者</th>
              <th className="px-3 py-2">所属库</th>
              <th className="px-3 py-2">时间</th>
              <th className="px-3 py-2">状态</th>
              <th className="px-3 py-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {(comments ?? []).map((c) => (
              <tr key={c.id} className="border-b border-[#28243c]/60 text-zinc-300 hover:bg-[#181628]">
                <td className="px-3 py-1.5 tabular-nums text-zinc-500">{c.id}</td>
                <td className="max-w-72 px-3 py-1.5">
                  <span className="line-clamp-2 break-all" title={c.content}>{c.content}</span>
                </td>
                <td className="px-3 py-1.5 text-zinc-400">{c.username}</td>
                <td className="max-w-40 truncate px-3 py-1.5 text-zinc-500">{c.library_name}</td>
                <td className="px-3 py-1.5 whitespace-nowrap text-zinc-500">{relTime(c.created_at)}</td>
                <td className="px-3 py-1.5">
                  {c.status === 'hidden' ? (
                    <span className="rounded-full bg-orange-500/15 px-1.5 py-0.5 text-[10px] text-orange-300">已隐藏</span>
                  ) : (
                    <span className="text-[10px] text-zinc-500">可见</span>
                  )}
                </td>
                <td className="px-3 py-1.5 text-right">
                  <div className="flex justify-end gap-1">
                    <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={() => void toggle(c)}>
                      {c.status === 'hidden' ? '恢复' : '隐藏'}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-[11px] text-red-400 hover:bg-red-500/10"
                      onClick={() => void remove(c)}
                    >
                      删除
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
            {comments && comments.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-zinc-600">无匹配评论</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
