import { Pagination } from '@/components/ui';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useDeviceAdaptation } from '@/lib/useDeviceAdaptation';
/**
 * Phase I1-5: admin console — view 'admin'.
 * Layout: TopBar + breadcrumb ("Admin"), left sub-nav
 * (仪表盘 / 用户管理 / 日志 / 运营工具(下一阶段, disabled)).
 * Non-admin visitors get a 403 notice page.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createLatestRequest } from '@/lib/latestRequest';
import { toast } from 'sonner';
import {
  Activity, ChevronRight, DatabaseBackup, FileAudio, FileText, HardDrive, Heart, Loader2,
  MessageSquare, ScrollText, ShieldAlert, ShieldCheck, Star, Download, Play,
  Users, UserCog, UserPlus, Library, Wrench, Search, Flag, Eye,
} from 'lucide-react';
import { useStore } from '@/store';
import { getDesktopBridge, postDesktopMessage, syncDesktopSignedInCookie } from '@/lib/desktopBridge';
import { ADMIN_TAB_LABELS, type AdminTab } from '@/lib/route';
import { parseUtcDate } from '@/lib/format';
import {
  fetchAdminDashboardApi, fetchAdminLogsApi, fetchAdminUsersApi,
  setUserRoleApi, setUserStatusApi,
} from '@/lib/api';
import type { AdminDashboard, AdminLogRow, AdminUserRow, UserStatus } from '@/types';
import TopBar from '@/components/TopBar';
import { SparkChart } from '@/components/SparkChart';
import { AdminLibraries } from '@/components/admin/AdminLibraries';
import { AdminFiles } from '@/components/admin/AdminFiles';
import { AdminReview, AdminReports, AdminComments } from '@/components/admin/AdminModeration';
import { AdminEventReviewers } from '@/components/admin/AdminEventReviewers';
import { AdminSettingsTab, AdminStorage, AdminBackup } from '@/components/admin/AdminSystem';
import { AdminChangelog } from '@/components/admin/AdminChangelog';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { usePageReady } from '@/lib/pageTransition';
import { useActivePageRefresh, useSiteEvents } from '@/lib/siteEvents';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { AppSelect } from '@/components/ui/app-select';


const ROLE_BADGE: Record<string, string> = {
  superadmin: 'bg-[#FF66AB]/15 text-[#FF66AB]',
  admin: 'bg-sky-500/15 text-sky-300',
  user: 'bg-[#28243c] text-zinc-400',
};
const ROLE_LABEL: Record<string, string> = { superadmin: 'SuperAdmin', admin: 'Admin', user: 'User' };

const STATUS_BADGE: Record<string, string> = {
  normal: 'bg-emerald-500/15 text-emerald-300',
  warning: 'bg-amber-500/15 text-amber-300',
  suspended: 'bg-orange-500/15 text-orange-300',
  banned: 'bg-red-500/15 text-red-400',
};
const STATUS_LABEL: Record<string, string> = {
  normal: '正常', warning: '警告', suspended: '暂停', banned: '封禁',
};

// ── dashboard ────────────────────────────────────────────────────────────────

function Dashboard() {
  const adaptDevice = useDeviceAdaptation();
  const [data, setData] = useState<AdminDashboard | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    fetchAdminDashboardApi()
      .then((res) => { if (alive) { setError(''); setData(res); } })
      .catch((e) => {
        const msg = e instanceof Error ? e.message : '加载失败';
        if (alive) setError(msg);
        toast.error(msg);
      });
    return () => { alive = false; };
  }, [attempt]);

  useActivePageRefresh({
    active: true,
    backgroundRefresh: true,
    scopes: ['admin', 'libraries', 'comments', 'changelog', 'official_sounds'],
    onRefresh: () => {
      void fetchAdminDashboardApi().then((res) => { setError(''); setData(res); }).catch(() => { /* keep existing */ });
    },
  });

  if (error && !data) {
    return (
      <div className="flex flex-col items-center gap-2 py-16 text-xs text-zinc-400">
        <p>{error}</p>
        <Button size="sm" variant="outline" onClick={() => { setError(''); setAttempt((n) => n + 1); }}>重试</Button>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex justify-center py-16 text-zinc-500">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  const cards: [string, number, typeof Users][] = [
    ['用户总数', data.totals.users, Users],
    ['7 日新用户', data.totals.newUsers7d, UserPlus],
    ['社区音效库', data.totals.libraries, Library],
    ['文件总数', data.totals.files, FileAudio],
    ['总播放', data.totals.plays, Play],
    ['总下载', data.totals.downloads, Download],
    ['收藏数', data.totals.favorites, Heart],
    ['评分数', data.totals.ratings, Star],
    ['评论数', data.totals.comments, MessageSquare],
    ['举报（待处理）', data.totals.reports, Flag],
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {cards.map(([label, value, Icon]) => (
          <div key={label} className={adaptDevice ? "min-w-0 rounded-lg border border-[#28243c] bg-[#12111f] px-3 py-2.5" : "rounded-lg border border-[#28243c] bg-[#12111f] px-3 py-2.5"}>
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-400">
              <Icon className="h-3 w-3 text-[#FF66AB]" />
              {label}
            </div>
            <div className="mt-1 text-lg font-bold tabular-nums text-zinc-100">
              {value.toLocaleString()}
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {(
          [
            ['新用户（14 天）', data.trends.users, '#FF66AB'],
            ['新音效库（14 天）', data.trends.libraries, '#7dd3fc'],
          ] as const
        ).map(([title, points, color]) => (
          <div key={title} className={adaptDevice ? "min-w-0 rounded-lg border border-[#28243c] bg-[#12111f] p-3" : "rounded-lg border border-[#28243c] bg-[#12111f] p-3"}>
            <div className="mb-1 text-[11px] font-semibold text-zinc-400">{title}</div>
            <SparkChart
              values={points.map((p) => p.count)}
              labels={points.map((p) => p.day)}
              color={color}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

// ── users ────────────────────────────────────────────────────────────────────

const STATUS_ACTIONS: { status: UserStatus; label: string; needReason: boolean }[] = [
  { status: 'normal', label: '恢复正常', needReason: false },
  { status: 'warning', label: '警告', needReason: true },
  { status: 'suspended', label: '暂停', needReason: true },
  { status: 'banned', label: '封禁', needReason: true },
];

function UsersTab() {
  const adaptDevice = useDeviceAdaptation();
  const me = useStore((s) => s.user);
  const setViewUser = useStore((s) => s.setViewUser);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ users: AdminUserRow[]; total: number; pageSize: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [reasonFor, setReasonFor] = useState<{ user: AdminUserRow; status: UserStatus } | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  // 只认最后一次查询：快速改筛选 / 翻页时，慢的旧响应不覆盖新结果（2026-10-11 交互审查）。
  const latestLoad = useRef(createLatestRequest());
  useEffect(() => () => latestLoad.current.cancel(), []);
  const load = useCallback(async (query: string, st: string, p: number) => {
    setLoading(true);
    try {
      const r = await latestLoad.current.run(() => fetchAdminUsersApi({ q: query, status: st, page: p }));
      if (!r.current) return;
      setData(r.value);
      setLoading(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '加载失败');
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(q, status, page), 250);
    return () => clearTimeout(t);
  }, [q, status, page, load]);

  useSiteEvents(['admin'], () => {
    void fetchAdminUsersApi({ q, status, page }).then((r) => setData(r)).catch(() => { /* keep existing */ });
  });

  const isSuper = me?.role === 'superadmin';

  const doRole = async (u: AdminUserRow, role: 'user' | 'admin') => {
    if (!await confirmDialog(`将 ${u.username} 的角色改为 ${ROLE_LABEL[role]}？`)) return;
    try {
      await setUserRoleApi(u.id, role);
      toast.success(`已设为 ${ROLE_LABEL[role]}（已写入日志）`);
      void load(q, status, page);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    }
  };

  const doStatus = async (u: AdminUserRow, st: UserStatus, rs: string) => {
    setBusy(true);
    try {
      await setUserStatusApi(u.id, st, rs);
      toast.success(`已${STATUS_LABEL[st]} ${u.username}（已写入日志）`);
      setReasonFor(null);
      setReason('');
      void load(q, status, page);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-3">
      <div className={adaptDevice ? "flex flex-wrap items-center gap-2" : "flex items-center gap-2"}>
        <div className={adaptDevice ? "relative min-w-0 flex-1 basis-40" : "relative flex-1"}>
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <Input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="搜索用户名 / osu! id…"
            className="h-8 border-[#28243c] bg-[#0e0d18] pl-8 text-xs"
          />
        </div>
        <AppSelect
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          className="h-8 rounded-md border border-[#28243c] bg-[#0e0d18] px-2 text-xs text-zinc-300"
        >
          <option value="">全部状态</option>
          <option value="normal">正常</option>
          <option value="warning">警告</option>
          <option value="suspended">暂停</option>
          <option value="banned">封禁</option>
        </AppSelect>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[#28243c]">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[#28243c] bg-[#0e0d18] text-xs font-medium text-zinc-400">
              <th className="px-3 py-2">用户</th>
              <th className="px-3 py-2">osu! id</th>
              <th className="px-3 py-2">角色</th>
              <th className="px-3 py-2">状态</th>
              <th className="px-3 py-2 text-right">库</th>
              <th className="px-3 py-2">注册时间</th>
              <th className="px-3 py-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {(data?.users ?? []).map((u) => (
              <tr key={u.id} className="border-b border-[#28243c]/60 text-zinc-300 hover:bg-[#181628]">
                <td className="px-3 py-1.5">
                  <span className="flex items-center gap-2">
                    <Avatar className="h-6 w-6">
                      <AvatarImage src={u.avatar || undefined} alt="" />
                      <AvatarFallback className="bg-[#28243c] text-[9px] text-white">
                        {u.username.slice(0, 1).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                    <span className="max-w-36 truncate">{u.username}</span>
                  </span>
                </td>
                <td className="px-3 py-1.5 tabular-nums text-zinc-500">{u.osu_id}</td>
                <td className="px-3 py-1.5">
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${ROLE_BADGE[u.role] ?? ROLE_BADGE.user}`}>
                    {ROLE_LABEL[u.role] ?? u.role}
                  </span>
                </td>
                <td className="px-3 py-1.5">
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] ${STATUS_BADGE[u.status] ?? STATUS_BADGE.normal}`}
                    title={u.status_reason || undefined}
                  >
                    {STATUS_LABEL[u.status] ?? u.status}
                  </span>
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums">{u.library_count}</td>
                <td className="px-3 py-1.5 text-zinc-500">
                  {parseUtcDate(u.created_at).toLocaleDateString()}
                </td>
                <td className="px-3 py-1.5 text-right">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button className="cursor-pointer rounded px-1.5 py-0.5 text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#28243c] hover:text-white active:scale-90">
                        ⋯
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44 border-[#28243c] bg-[#181628] text-zinc-200">
                      <DropdownMenuItem className="cursor-pointer focus:bg-[#28243c]" onClick={() => setViewUser(u.osu_id)}>
                        <Eye className="h-3.5 w-3.5" /> 查看主页
                      </DropdownMenuItem>
                      {isSuper && u.id !== me?.id && u.role !== 'superadmin' && (
                        <>
                          {u.role !== 'admin' && (
                            <DropdownMenuItem className="cursor-pointer focus:bg-[#28243c]" onClick={() => void doRole(u, 'admin')}>
                              <ShieldCheck className="h-3.5 w-3.5" /> 设为 Admin
                            </DropdownMenuItem>
                          )}
                          {u.role !== 'user' && (
                            <DropdownMenuItem className="cursor-pointer focus:bg-[#28243c]" onClick={() => void doRole(u, 'user')}>
                              <ShieldAlert className="h-3.5 w-3.5" /> 设为 User
                            </DropdownMenuItem>
                          )}
                        </>
                      )}
                      {u.id !== me?.id && (isSuper || u.role !== 'superadmin') && (
                        <DropdownMenuSub>
                          <DropdownMenuSubTrigger className="focus:bg-[#28243c]">
                            <Activity className="h-3.5 w-3.5" /> 状态操作
                          </DropdownMenuSubTrigger>
                          <DropdownMenuSubContent className="w-36 border-[#28243c] bg-[#181628] text-zinc-200">
                            {STATUS_ACTIONS.filter((a) => a.status !== u.status).map((a) => (
                              <DropdownMenuItem
                                key={a.status}
                                className="cursor-pointer focus:bg-[#28243c]"
                                onClick={() => {
                                  if (a.needReason) {
                                    setReason('');
                                    setReasonFor({ user: u, status: a.status });
                                  } else {
                                    void doStatus(u, a.status, '');
                                  }
                                }}
                              >
                                {a.label}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuSubContent>
                        </DropdownMenuSub>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </td>
              </tr>
            ))}
            {data && data.users.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-zinc-600">
                  无匹配用户
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className={adaptDevice ? "flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500" : "flex items-center justify-between text-[11px] text-zinc-500"}>
        <span className="tabular-nums">
          {loading ? '加载中…' : `共 ${data?.total ?? 0} 个用户 · 第 ${page}/${totalPages} 页`}
        </span>
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </div>

      {/* reason dialog for warning/suspended/banned */}
      <Dialog open={reasonFor !== null} onOpenChange={(o) => !o && setReasonFor(null)}>
        <DialogContent className="border-[#28243c] bg-[#12111f] text-white">
          <DialogHeader>
            <DialogTitle className="text-sm">
              {reasonFor ? `${STATUS_LABEL[reasonFor.status]} ${reasonFor.user.username}` : ''}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {reasonFor?.status === 'banned'
                ? '封禁后该用户所有会话立即失效，且无法再次登录。'
                : reasonFor?.status === 'suspended'
                  ? '暂停期间该用户无法上传 / 评论 / 评分 / 收藏。'
                  : '警告不限制功能，用户会看到黄色横幅提示。'}
            </DialogDescription>
          </DialogHeader>
          <Input
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            placeholder="原因（必填）…"
            className="border-[#28243c] bg-[#0e0d18] text-xs"
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setReasonFor(null)}>取消</Button>
            <Button
              className="bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] hover:bg-[#ff7fb6]"
              disabled={busy || !reason.trim()}
              onClick={() => reasonFor && void doStatus(reasonFor.user, reasonFor.status, reason.trim())}
            >
              {busy ? '提交中…' : '确认'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── logs ─────────────────────────────────────────────────────────────────────

function LogsTab() {
  const [logs, setLogs] = useState<AdminLogRow[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    fetchAdminLogsApi()
      .then((r) => { if (alive) { setError(''); setLogs(r.logs); } })
      .catch((e) => {
        const msg = e instanceof Error ? e.message : '加载失败';
        if (alive) setError(msg);
        toast.error(msg);
      });
    return () => { alive = false; };
  }, [attempt]);

  useSiteEvents(['admin', 'libraries', 'comments', 'changelog', 'official_sounds'], () => {
    void fetchAdminLogsApi().then((r) => { setError(''); setLogs(r.logs); }).catch(() => { /* keep existing */ });
  });

  if (error && !logs) {
    return (
      <div className="flex flex-col items-center gap-2 py-16 text-xs text-zinc-400">
        <p>{error}</p>
        <Button size="sm" variant="outline" onClick={() => { setError(''); setAttempt((n) => n + 1); }}>重试</Button>
      </div>
    );
  }

  if (!logs) {
    return (
      <div className="flex justify-center py-16 text-zinc-500">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-[#28243c]">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-[#28243c] bg-[#0e0d18] text-xs font-medium text-zinc-400">
            <th className="px-3 py-2">时间</th>
            <th className="px-3 py-2">操作者</th>
            <th className="px-3 py-2">动作</th>
            <th className="px-3 py-2">目标</th>
            <th className="px-3 py-2">详情</th>
          </tr>
        </thead>
        <tbody>
          {logs.map((l) => (
            <tr key={l.id} className="border-b border-[#28243c]/60 text-zinc-300 hover:bg-[#181628]">
              <td className="px-3 py-1.5 whitespace-nowrap tabular-nums text-zinc-500">
                {parseUtcDate(l.created_at).toLocaleString()}
              </td>
              <td className="px-3 py-1.5 text-[#FF66AB]">{l.actor_name}</td>
              <td className="px-3 py-1.5 font-mono text-[11px]">{l.action}</td>
              <td className="px-3 py-1.5 font-mono text-[11px] text-zinc-500">{l.target}</td>
              <td className="px-3 py-1.5 max-w-80 truncate" title={l.detail}>{l.detail || '-'}</td>
            </tr>
          ))}
          {logs.length === 0 && (
            <tr>
              <td colSpan={5} className="px-3 py-8 text-center text-zinc-600">
                暂无日志
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

// ── layout ───────────────────────────────────────────────────────────────────

export default function AdminPage() {
  const adaptDevice = useDeviceAdaptation();
  const user = useStore((s) => s.user);
  const meChecked = useStore((s) => s.meChecked);
  // 跳转加载动画：登录状态查完就算好（各分页有自己的加载转圈）
  usePageReady(meChecked);
  // 分页进地址（/admin/<分页>，2026-10-08）：状态在 store，App 负责与地址栏同步
  const tab = useStore((s) => s.adminTab);
  const setTab = useStore((s) => s.setAdminTab);
  const isAdmin = user && (user.role === 'admin' || user.role === 'superadmin');

  const nav: { key: AdminTab; label: string; icon: typeof Users }[] = [
    { key: 'dashboard', label: ADMIN_TAB_LABELS.dashboard, icon: Activity },
    { key: 'users', label: ADMIN_TAB_LABELS.users, icon: Users },
    { key: 'libraries', label: ADMIN_TAB_LABELS.libraries, icon: Library },
    { key: 'files', label: ADMIN_TAB_LABELS.files, icon: FileAudio },
    { key: 'review', label: ADMIN_TAB_LABELS.review, icon: ShieldCheck },
    { key: 'event-reviewers', label: ADMIN_TAB_LABELS['event-reviewers'], icon: UserCog },
    { key: 'reports', label: ADMIN_TAB_LABELS.reports, icon: Flag },
    { key: 'comments', label: ADMIN_TAB_LABELS.comments, icon: MessageSquare },
    { key: 'settings', label: ADMIN_TAB_LABELS.settings, icon: Wrench },
    { key: 'storage', label: ADMIN_TAB_LABELS.storage, icon: HardDrive },
    { key: 'backup', label: ADMIN_TAB_LABELS.backup, icon: DatabaseBackup },
    { key: 'changelog', label: ADMIN_TAB_LABELS.changelog, icon: FileText },
    { key: 'logs', label: ADMIN_TAB_LABELS.logs, icon: ScrollText },
  ];

  return (
    <div className="admin-page flex h-dvh w-screen flex-col overflow-hidden bg-[#0f0e19] text-white">
      <TopBar />
      {/* breadcrumb */}
      <div className="shrink-0 border-b border-[#28243c] bg-[#0f0e19] text-[11px] text-zinc-500">
        <div className="mx-auto flex w-[calc(100%-var(--hsb-page-gutter,48px))] max-w-[var(--hsb-page-max-width,1520px)] items-center gap-1 py-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-[#FF66AB]" />
          <span className="font-semibold text-zinc-300">管理后台</span>
          <ChevronRight className="h-3 w-3" />
          <span>{nav.find((n) => n.key === tab)?.label ?? ''}</span>
        </div>
      </div>

      {!meChecked && !isAdmin ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin text-[#FF66AB]" />
          <span>正在验证管理员权限…</span>
        </div>
      ) : !isAdmin ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-zinc-500">
          <ShieldAlert size={32} className="text-red-400/70" />
          <p className="text-sm font-semibold text-zinc-300">403 · 需要管理员权限</p>
          <p className="text-xs">只有 Admin / SuperAdmin 可以访问管理后台。</p>
          {getDesktopBridge()?.signedIn && (
            <Button
              size="sm"
              variant="outline"
              data-testid="admin-reverify-btn"
              className="mt-1 border-[#28243c] bg-[#181628] text-xs text-zinc-200 hover:bg-[#28243c]"
              onClick={() => {
                syncDesktopSignedInCookie(true);
                postDesktopMessage({ type: 'refreshIdentity' });
                void useStore.getState().fetchMe();
              }}
            >
              重新验证权限
            </Button>
          )}
        </div>
      ) : (
        <div className={adaptDevice ? "mx-auto flex min-h-0 w-[calc(100%-var(--hsb-page-gutter,48px))] max-w-[var(--hsb-page-max-width,1520px)] flex-1 flex-col md:flex-row" : "mx-auto flex min-h-0 w-[calc(100%-var(--hsb-page-gutter,48px))] max-w-[var(--hsb-page-max-width,1520px)] flex-1"}>
          {/* left sub-nav */}
          <nav aria-label="后台分页" data-testid="admin-navigation" className={adaptDevice ? "flex min-h-0 w-full shrink-0 gap-1 overflow-x-auto border-b border-[#28243c] bg-[#12111f] p-2 md:block md:w-44 md:space-y-0.5 md:overflow-y-auto md:border-b-0 md:border-x" : "w-44 shrink-0 space-y-0.5 border-x border-[#28243c] bg-[#12111f] p-2"}>
            {nav.map((n) => (
              <button
                key={n.key}
                onClick={() => setTab(n.key)}
                aria-current={tab === n.key ? 'page' : undefined}
                className={`${adaptDevice ? 'flex min-h-11 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs transition-[background-color,border-color,color,box-shadow,opacity,transform] active:scale-[0.98] md:min-h-0 md:w-full' : 'flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-xs transition-[background-color,border-color,color,box-shadow,opacity,transform] active:scale-[0.98]'} ${
                  tab === n.key
                    ? 'bg-[#FF66AB]/15 text-[#FF66AB]'
                    : 'text-zinc-400 hover:bg-[#28243c] hover:text-white'
                }`}
              >
                <n.icon className="h-3.5 w-3.5" />
                {n.label}
              </button>
            ))}
          </nav>
          <main data-testid="admin-content" className={adaptDevice ? "min-h-0 min-w-0 flex-1 overflow-y-auto p-4 osu-scroll" : "min-w-0 flex-1 overflow-y-auto p-4 osu-scroll"}>
            {tab === 'dashboard' && <Dashboard />}
            {tab === 'users' && <UsersTab />}
            {tab === 'libraries' && <AdminLibraries />}
            {tab === 'files' && <AdminFiles />}
            {tab === 'review' && <AdminReview />}
            {tab === 'event-reviewers' && <AdminEventReviewers />}
            {tab === 'reports' && <AdminReports />}
            {tab === 'comments' && <AdminComments />}
            {tab === 'settings' && <AdminSettingsTab />}
            {tab === 'storage' && <AdminStorage />}
            {tab === 'backup' && <AdminBackup />}
            {tab === 'changelog' && <AdminChangelog />}
            {tab === 'logs' && <LogsTab />}
          </main>
        </div>
      )}
    </div>
  );
}
