import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Loader2, Plus, RefreshCw, ShieldCheck, Trash2, Users } from 'lucide-react';
import { toast } from 'sonner';
import {
  addEventReviewReviewerApi,
  fetchEventPostDetailApi,
  fetchManageableEventReviewsApi,
  removeEventReviewReviewerApi,
  updateEventReviewReviewerRoleApi,
  type EventReviewReviewer,
  type EventReviewReviewerRole,
  type ManageableEventReviewSummary,
} from '../../../../packages/shared/src/lib/eventPostsApi';
import { useStore } from '@/store';
import { createLatestRequest } from '@/lib/latestRequest';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function AdminEventReviewers() {
  const openEventPost = useStore((s) => s.openEventPost);
  const [events, setEvents] = useState<ManageableEventReviewSummary[] | null>(null);
  const [selectedPostId, setSelectedPostId] = useState<string>('');
  const [reviewers, setReviewers] = useState<EventReviewReviewer[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [loadingReviewers, setLoadingReviewers] = useState(false);
  const [error, setError] = useState('');
  const [newOsuId, setNewOsuId] = useState('');
  const [newRole, setNewRole] = useState<EventReviewReviewerRole>('reviewer');
  const [busy, setBusy] = useState(false);
  const [updatingOsuId, setUpdatingOsuId] = useState<number | null>(null);

  const eventsReq = useRef(createLatestRequest());
  const detailReq = useRef(createLatestRequest());

  const loadEvents = useCallback(async () => {
    setLoadingEvents(true);
    setError('');
    try {
      const res = await eventsReq.current.run((signal) => fetchManageableEventReviewsApi(signal));
      if (!res.current) return;
      setEvents(res.value);
      setSelectedPostId((prev) => {
        if (prev && res.value.some((ev) => ev.postId === prev)) return prev;
        return res.value[0]?.postId ?? '';
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : '加载活动列表失败';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoadingEvents(false);
    }
  }, []);

  const loadReviewers = useCallback(async (postId: string) => {
    if (!postId) {
      setReviewers([]);
      return;
    }
    setLoadingReviewers(true);
    try {
      const res = await detailReq.current.run((signal) => fetchEventPostDetailApi(postId, signal));
      if (!res.current) return;
      setReviewers(res.value?.review?.reviewers ?? []);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '加载审核员名单失败');
    } finally {
      setLoadingReviewers(false);
    }
  }, []);

  useEffect(() => {
    const req = eventsReq.current;
    queueMicrotask(() => void loadEvents());
    return () => req.cancel();
  }, [loadEvents]);

  useEffect(() => {
    const req = detailReq.current;
    queueMicrotask(() => void loadReviewers(selectedPostId));
    return () => req.cancel();
  }, [selectedPostId, loadReviewers]);

  const selectedEvent = useMemo(
    () => events?.find((ev) => ev.postId === selectedPostId) ?? null,
    [events, selectedPostId],
  );

  const handleAdd = async () => {
    if (!selectedPostId || busy) return;
    const id = Number(newOsuId.trim());
    if (!Number.isSafeInteger(id) || id <= 0) {
      toast.error('请输入有效的 osu! 用户 ID');
      return;
    }
    setBusy(true);
    try {
      const next = await addEventReviewReviewerApi(selectedPostId, id, newRole);
      setReviewers(next);
      setNewOsuId('');
      toast.success(newRole === 'lead' ? '已添加主审' : '已添加审核员');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '添加失败');
    } finally {
      setBusy(false);
    }
  };

  const handleRoleChange = async (osuId: number, role: EventReviewReviewerRole) => {
    if (!selectedPostId || busy) return;
    setBusy(true);
    setUpdatingOsuId(osuId);
    try {
      const next = await updateEventReviewReviewerRoleApi(selectedPostId, osuId, role);
      setReviewers(next);
      toast.success(role === 'lead' ? '已设为主审' : '已降为审核员');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '更新层级失败');
    } finally {
      setBusy(false);
      setUpdatingOsuId(null);
    }
  };

  const handleRemove = async (osuId: number) => {
    if (!selectedPostId || busy) return;
    setBusy(true);
    try {
      const next = await removeEventReviewReviewerApi(selectedPostId, osuId);
      setReviewers(next);
      toast.success('已移除审核员');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '移除失败');
    } finally {
      setBusy(false);
    }
  };

  if (loadingEvents && !events) {
    return (
      <div className="flex justify-center py-16 text-zinc-500">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  if (error && !events) {
    return (
      <div className="flex flex-col items-center gap-2 py-16 text-xs text-zinc-400">
        <p>{error}</p>
        <Button size="sm" variant="outline" onClick={() => void loadEvents()}>
          重试
        </Button>
      </div>
    );
  }

  if (!events || events.length === 0) {
    return (
      <div className="rounded-xl border border-[#28243c] bg-[#12111f] p-6 text-center text-xs text-zinc-400">
        <Users className="mx-auto mb-2 h-6 w-6 text-zinc-500" />
        <p className="text-sm font-medium text-zinc-200">暂无谱面审核活动</p>
        <p className="mt-1">请先在「活动动态」中发布带有「谱面审核投稿活动」模块的帖子，再回来管理审核员权限。</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#28243c] bg-[#12111f] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <ShieldCheck className="h-4 w-4 text-[#FF66AB]" />
              活动审核员权限管理
            </h2>
            <p className="mt-1 text-xs text-zinc-400">
              「主审」可终审改状态、撤回投稿、管理普通审核员；「审核员」可调整配置、填写评语、撤回投稿、查看 QQ 号与下载 .osz；两者均不可进入管理后台。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={loadingEvents || loadingReviewers || busy}
              onClick={() => {
                void loadEvents();
                if (selectedPostId) void loadReviewers(selectedPostId);
              }}
            >
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              刷新
            </Button>
            {selectedPostId && (
              <Button size="sm" variant="outline" onClick={() => openEventPost(selectedPostId)}>
                <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                打开活动页
              </Button>
            )}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {events.map((ev) => {
            const active = ev.postId === selectedPostId;
            return (
              <button
                key={ev.postId}
                type="button"
                onClick={() => setSelectedPostId(ev.postId)}
                className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-[background-color,border-color,color,box-shadow,opacity,transform] active:scale-[0.98] ${
                  active
                    ? 'border-[#FF66AB]/60 bg-[#FF66AB]/15 text-[#ffd6e9]'
                    : 'border-[#28243c] bg-[#0e0d18] text-zinc-300 hover:border-[#3c365a] hover:text-white'
                }`}
              >
                <span className="max-w-[220px] truncate font-medium">{ev.title || ev.postId}</span>
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${ev.isOpen ? 'bg-emerald-500/15 text-emerald-300' : 'bg-zinc-700/40 text-zinc-400'}`}>
                  {ev.isOpen ? '征稿中' : '已截止'}
                </span>
                <span className="text-[11px] text-zinc-400">{ev.totalCount} 稿</span>
              </button>
            );
          })}
        </div>
      </div>

      {selectedEvent && (
        <div className="rounded-xl border border-[#28243c] bg-[#12111f] p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="h-8 max-w-[220px] border-[#28243c] bg-[#0e0d18] text-xs text-white"
              inputMode="numeric"
              placeholder="输入 osu! 用户 ID"
              value={newOsuId}
              onChange={(e) => setNewOsuId(e.target.value.replace(/\D/g, ''))}
              disabled={busy}
            />
            <div
              className="inline-flex items-center rounded-lg border border-white/10 bg-white/5 p-0.5"
              role="group"
              aria-label="选择添加的审核层级"
            >
              {(['reviewer', 'lead'] as const).map((roleOption) => {
                const active = newRole === roleOption;
                return (
                  <button
                    key={roleOption}
                    type="button"
                    aria-pressed={active}
                    disabled={busy}
                    onClick={() => setNewRole(roleOption)}
                    className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-[background-color,border-color,color,box-shadow,opacity,transform] enabled:active:scale-95 disabled:cursor-not-allowed ${
                      active ? 'bg-[#FF66AB]/25 text-[#ffd6e9]' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {roleOption === 'lead' ? '主审' : '审核员'}
                  </button>
                );
              })}
            </div>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void handleAdd()}
              className="h-8 bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] hover:bg-[#ff4d9b]"
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              添加
            </Button>
          </div>

          <div className="mt-4 space-y-2">
            {loadingReviewers ? (
              <div className="flex justify-center py-8 text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            ) : reviewers.length === 0 ? (
              <p className="py-4 text-xs text-zinc-500">该活动暂未额外指定审核员（网站管理员默认拥有全部权限）。</p>
            ) : (
              reviewers.map((r) => {
                const isUpdatingThis = updatingOsuId === r.osuId;
                return (
                  <div
                    key={r.osuId}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {r.avatar && <img src={r.avatar} alt={r.username} className="h-6 w-6 rounded-full object-cover" />}
                      <span className="truncate text-sm text-zinc-100">{r.username}</span>
                      <span className="text-xs text-zinc-500">#{r.osuId}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <div
                        className="inline-flex items-center rounded-lg border border-white/10 bg-white/5 p-0.5"
                        role="group"
                        aria-label={`切换 ${r.username} 审核层级`}
                      >
                        {(['reviewer', 'lead'] as const).map((roleOption) => {
                          const active = r.role === roleOption;
                          return (
                            <button
                              key={roleOption}
                              type="button"
                              aria-pressed={active}
                              disabled={busy}
                              onClick={() => {
                                if (!active) void handleRoleChange(r.osuId, roleOption);
                              }}
                              className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium transition-[background-color,border-color,color,box-shadow,opacity,transform] enabled:active:scale-95 disabled:cursor-not-allowed disabled:opacity-55 ${
                                active ? 'bg-[#FF66AB]/25 text-[#ffd6e9]' : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              {isUpdatingThis && !active ? '切换中...' : roleOption === 'lead' ? '主审' : '审核员'}
                            </button>
                          );
                        })}
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handleRemove(r.osuId)}
                        className="h-7 border-red-500/30 text-xs text-red-300 hover:bg-red-500/10 hover:text-red-200"
                      >
                        <Trash2 className="mr-1 h-3 w-3" />
                        移除
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
