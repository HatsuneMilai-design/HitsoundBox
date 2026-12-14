import { confirmDialog } from '@/components/ui/confirm-dialog';
/**
 * Phase I2 admin tab: library management — global list (incl. pending /
 * rejected / hidden), hide/unhide, jump to detail.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createLatestRequest } from '@/lib/latestRequest';
import { useSiteEvents } from '@/lib/siteEvents';
import { Search } from 'lucide-react';
import { toast } from 'sonner';
import {
  fetchAdminLibrariesApi, setLibraryStatusApi,
} from '@/lib/api';
import type { AdminLibraryRow } from '@/types';
import { useStore } from '@/store';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { AppSelect } from '@/components/ui/app-select';

const VER_LABEL: Record<string, string> = {
  verified: '已验证', pending: '待审核', approved: '已通过', rejected: '已驳回',
};
const VER_BADGE: Record<string, string> = {
  verified: 'bg-emerald-500/15 text-emerald-300',
  pending: 'bg-amber-500/15 text-amber-300',
  approved: 'bg-sky-500/15 text-sky-300',
  rejected: 'bg-red-500/15 text-red-400',
};

function fmtSize(n: number): string {
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

export function AdminLibraries() {
  const user = useStore((s) => s.user);
  const navigateLibrary = useStore((s) => s.navigateLibrary);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [verification, setVerification] = useState('');
  const [data, setData] = useState<{ libraries: AdminLibraryRow[]; total: number } | null>(null);
  const [loading, setLoading] = useState(false);

  const latest = useRef(createLatestRequest());
  const reload = useRef<(() => Promise<void>) | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await latest.current.run(() => fetchAdminLibrariesApi({ q, status, verification }));
      if (!result.current) return;
      setData(result.value); setLoading(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '加载失败'); setLoading(false);
    }
  }, [q, status, verification]);

  useEffect(() => {
    reload.current = load;
    const t = setTimeout(() => void load(), 250);
    const request = latest.current;
    return () => { clearTimeout(t); request.cancel(); reload.current = null; };
  }, [load]);

  useSiteEvents(['admin', 'libraries', 'library_files', 'official_sounds'], () => {
    void fetchAdminLibrariesApi({ q, status, verification }).then((r) => setData(r)).catch(() => { /* keep existing */ });
  });

  const isSuper = user?.role === 'superadmin';

  const toggleHide = async (lib: AdminLibraryRow) => {
    const next = (lib.status ?? 'visible') === 'hidden' ? 'visible' : 'hidden';
    if (lib.is_system && !isSuper) {
      toast.error('官方库仅超级管理员可修改');
      return;
    }
    if (!await confirmDialog(`${next === 'hidden' ? '隐藏' : '恢复显示'}「${lib.library_name}」？隐藏后公共列表 / 搜索 / 详情对普通用户不可见。`)) return;
    try {
      await setLibraryStatusApi(lib.id, next);
      toast.success(`已${next === 'hidden' ? '隐藏' : '恢复'}（已写入日志）`);
      void reload.current?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '操作失败');
    }
  };

  const open = (lib: AdminLibraryRow) => {
    navigateLibrary(lib.is_system ? 'official' : { kind: 'community', id: lib.id });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索库名 / 作者…"
            className="h-8 border-[#28243c] bg-[#0e0d18] pl-8 text-xs"
          />
        </div>
        <AppSelect
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="h-8 rounded-md border border-[#28243c] bg-[#0e0d18] px-2 text-xs text-zinc-300"
        >
          <option value="">全部状态</option>
          <option value="visible">可见</option>
          <option value="hidden">已隐藏</option>
        </AppSelect>
        <AppSelect
          value={verification}
          onChange={(e) => setVerification(e.target.value)}
          className="h-8 rounded-md border border-[#28243c] bg-[#0e0d18] px-2 text-xs text-zinc-300"
        >
          <option value="">全部审核态</option>
          <option value="verified">已验证</option>
          <option value="pending">待审核</option>
          <option value="approved">已通过</option>
          <option value="rejected">已驳回</option>
        </AppSelect>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[#28243c]">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[#28243c] bg-[#0e0d18] text-[10px] uppercase tracking-wider text-zinc-500">
              <th className="px-3 py-2">音效库</th>
              <th className="px-3 py-2">作者</th>
              <th className="px-3 py-2 text-right">文件</th>
              <th className="px-3 py-2 text-right">大小</th>
              <th className="px-3 py-2">审核</th>
              <th className="px-3 py-2">状态</th>
              <th className="px-3 py-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {(data?.libraries ?? []).map((lib) => (
              <tr key={lib.id} className="border-b border-[#28243c]/60 text-zinc-300 hover:bg-[#181628]">
                <td className="max-w-52 px-3 py-1.5">
                  <button className="cursor-pointer truncate font-medium transition-colors hover:text-[#FF66AB] active:opacity-80" onClick={() => open(lib)}>
                    {lib.library_name}
                  </button>
                  {!!lib.is_system && (
                    <span className="ml-1.5 rounded-full bg-[#FF66AB]/15 px-1.5 py-0.5 text-[10px] text-[#FF66AB]">官方</span>
                  )}
                </td>
                <td className="px-3 py-1.5">
                  <span className="flex items-center gap-1.5 text-zinc-400">
                    <Avatar className="h-4 w-4">
                      <AvatarImage src={lib.owner_avatar || undefined} alt="" />
                      <AvatarFallback className="bg-[#28243c] text-[7px] text-white">
                        {(lib.owner_username ?? '?').slice(0, 1).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                    {lib.owner_username}
                  </span>
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums">{lib.file_count ?? 0}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-zinc-500">{fmtSize(lib.total_size ?? 0)}</td>
                <td className="px-3 py-1.5">
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${VER_BADGE[lib.verification_status ?? 'verified']}`}>
                    {VER_LABEL[lib.verification_status ?? 'verified']}
                  </span>
                </td>
                <td className="px-3 py-1.5">
                  {(lib.status ?? 'visible') === 'hidden' ? (
                    <span className="rounded-full bg-orange-500/15 px-1.5 py-0.5 text-[10px] text-orange-300">已隐藏</span>
                  ) : (
                    <span className="text-[10px] text-zinc-500">可见</span>
                  )}
                </td>
                <td className="px-3 py-1.5 text-right">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-[11px]"
                    disabled={!!lib.is_system && !isSuper}
                    onClick={() => void toggleHide(lib)}
                  >
                    {(lib.status ?? 'visible') === 'hidden' ? '恢复显示' : '隐藏'}
                  </Button>
                </td>
              </tr>
            ))}
            {data && data.libraries.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-zinc-600">无匹配音效库</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-zinc-500 tabular-nums">
        {loading ? '加载中…' : `共 ${data?.total ?? 0} 个音效库（最多显示 200 条）`}
      </p>
    </div>
  );
}
