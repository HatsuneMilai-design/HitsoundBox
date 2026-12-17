import { confirmDialog } from '@/components/ui/confirm-dialog';
/**
 * Phase I2 admin tabs: ops settings (superadmin writes), storage overview
 * (dir sizes + clean-tmp + reindex), cloud backup generation / restore.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { DatabaseBackup, HardDrive, Loader2, RefreshCw, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import {
  adminBackupUrl, cleanTmpApi, createAdminBackupApi, fetchAdminSettingsApi, fetchAdminStorageApi,
  invalidateIndexCache, invalidatePublicSettings, putAdminSettingsApi, reindexApi, restoreBackupApi,
} from '@/lib/api';
import type { AdminSettings, StorageInfo } from '@/types';
import { createLatestRequest } from '@/lib/latestRequest';
import { useStore } from '@/store';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { AppSelect } from '@/components/ui/app-select';

function fmtBytes(n: number): string {
  if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(2)} GB`;
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

// ── settings ─────────────────────────────────────────────────────────────────

export function AdminSettingsTab() {
  const user = useStore((s) => s.user);
  const isSuper = user?.role === 'superadmin';
  const [s, setS] = useState<AdminSettings | null>(null);
  const [busy, setBusy] = useState(false);
  /** 服务器上确认过的值：失焦没改就不提交；保存失败把输入框退回它（2026-10-11 交互审查）。 */
  const saved = useRef<AdminSettings | null>(null);
  const latest = useRef(createLatestRequest());

  const load = useCallback(async () => {
    try {
      const result = await latest.current.run(() => fetchAdminSettingsApi());
      if (!result.current) return;
      saved.current = result.value.settings;
      setS(result.value.settings);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '加载失败');
    }
  }, []);

  useEffect(() => {
    const request = latest.current;
    queueMicrotask(() => void load());
    return () => request.cancel();
  }, [load]);

  const save = async (patch: Partial<AdminSettings>) => {
    if (!s || busy) return;
    const base = saved.current;
    // 只是用 Tab 走过输入框、值没变：不提交、不写审计日志、不弹「已保存」。
    if (base && Object.entries(patch).every(([k, v]) => base[k as keyof AdminSettings] === v)) return;
    setBusy(true);
    try {
      const r = await putAdminSettingsApi(patch);
      saved.current = r.settings;
      setS(r.settings);
      invalidatePublicSettings();
      toast.success('设置已保存（已写入日志）');
    } catch (e) {
      const err = e as Error & { fields?: Record<string, string> };
      toast.error(err.fields ? Object.values(err.fields)[0] : err.message);
      // 被服务器拒绝（如清空、超范围）：把这些项退回服务器上的值，不留空白 / 错误值。
      if (base) setS((cur) => (cur ? { ...cur, ...Object.fromEntries(Object.keys(patch).map((k) => [k, base[k as keyof AdminSettings]])) } : cur));
    } finally {
      setBusy(false);
    }
  };

  if (!s) {
    return (
      <div className="flex justify-center py-16 text-zinc-500">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  const toggleRow = (
    key: 'commentsEnabled' | 'ratingsEnabled',
    label: string,
    hint: string,
  ) => (
    <div className="flex items-center gap-3 rounded-lg border border-[#28243c] bg-[#12111f] px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="text-xs font-medium text-zinc-200">{label}</div>
        <div className="text-[10px] text-zinc-500">{hint}</div>
      </div>
      <button
        disabled={!isSuper || busy}
        onClick={() => void save({ [key]: s[key] === '1' ? '0' : '1' })}
        className={`relative h-5 w-9 cursor-pointer rounded-full transition-[background-color,opacity,filter,transform] enabled:hover:brightness-110 enabled:active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${
          s[key] === '1' ? 'bg-[#FF66AB]' : 'bg-[#28243c]'
        }`}
        title={isSuper ? '' : '仅超级管理员可修改'}
      >
        <span
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-[left] ${
            s[key] === '1' ? 'left-4.5' : 'left-0.5'
          }`}
          style={{ left: s[key] === '1' ? '18px' : '2px' }}
        />
      </button>
    </div>
  );

  return (
    <div className="max-w-xl space-y-3">
      <p className="text-[11px] text-zinc-500">
        运营开关即时生效（下次请求即读取）。仅超级管理员可修改；所有修改写入日志。
      </p>

      {toggleRow('commentsEnabled', '评论功能', '关闭后所有音效库的评论输入隐藏，POST 返回 403')}
      {toggleRow('ratingsEnabled', '评分功能', '关闭后星级评分组件隐藏，POST 返回 403')}

      <div className="flex items-center gap-3 rounded-lg border border-[#28243c] bg-[#12111f] px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-zinc-200">上传大小上限（MB）</div>
          <div className="text-[10px] text-zinc-500">zip 压缩包 body 上限，1–2000</div>
        </div>
        <Input
          value={s.uploadMaxMB}
          disabled={!isSuper || busy}
          onChange={(e) => setS({ ...s, uploadMaxMB: e.target.value.replace(/\D/g, '') })}
          onBlur={() => void save({ uploadMaxMB: s.uploadMaxMB })}
          className="h-7 w-24 border-[#28243c] bg-[#0e0d18] text-right text-xs tabular-nums"
        />
      </div>

      {(
        [
          ['maxLibrariesPerUser', '每人音效库数上限', '超过后不能再新建（管理员不受限），1–1000'],
          ['maxStorageMBPerUser', '每人音效库存储上限（MB）', '按逻辑音频大小计，含历史版本；共享引用仍计入个人额度。超过后不能再上传（管理员不受限），1–102400'],
          ['maxEditorStorageMBPerUser', '每人编辑器云端上限（MB）', '编辑器「保存」存到云端的谱面与资源；超过后不能再存新文件（管理员不受限），1–10240'],
        ] as const
      ).map(([key, title, hint]) => (
        <div key={key} className="flex items-center gap-3 rounded-lg border border-[#28243c] bg-[#12111f] px-3 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-zinc-200">{title}</div>
            <div className="text-[10px] text-zinc-500">{hint}</div>
          </div>
          <Input
            value={s[key]}
            disabled={!isSuper || busy}
            onChange={(e) => setS({ ...s, [key]: e.target.value.replace(/\D/g, '') })}
            onBlur={() => void save({ [key]: s[key] })}
            className="h-7 w-24 border-[#28243c] bg-[#0e0d18] text-right text-xs tabular-nums"
          />
        </div>
      ))}

      <div className="flex items-center gap-3 rounded-lg border border-[#28243c] bg-[#12111f] px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-zinc-200">允许的音频格式</div>
          <div className="text-[10px] text-zinc-500">逗号分隔，wav/ogg/mp3 的子集；其余格式上传时被跳过</div>
        </div>
        <Input
          value={s.allowedFormats}
          disabled={!isSuper || busy}
          onChange={(e) => setS({ ...s, allowedFormats: e.target.value })}
          onBlur={() => void save({ allowedFormats: s.allowedFormats })}
          className="h-7 w-36 border-[#28243c] bg-[#0e0d18] text-right font-mono text-xs"
        />
      </div>

      <div className="flex items-center gap-3 rounded-lg border border-[#28243c] bg-[#12111f] px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-zinc-200">审核模式</div>
          <div className="text-[10px] text-zinc-500">
            reupload：仅转载需审核；all：所有新库（含原创）都进入待审队列
          </div>
        </div>
        <AppSelect
          value={s.reviewMode}
          disabled={!isSuper || busy}
          onChange={(e) => void save({ reviewMode: e.target.value })}
          className="h-7 rounded-md border border-[#28243c] bg-[#0e0d18] px-2 text-xs text-zinc-300 disabled:opacity-40"
        >
          <option value="reupload">reupload</option>
          <option value="all">all</option>
        </AppSelect>
      </div>
    </div>
  );
}

// ── storage ──────────────────────────────────────────────────────────────────

export function AdminStorage() {
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [busy, setBusy] = useState<'tmp' | 'reindex' | 'refresh' | null>(null);
  const [cleanupPending, setCleanupPending] = useState(false);
  const latest = useRef(createLatestRequest());

  const load = useCallback(async (refresh = false) => {
    try {
      const result = await latest.current.run(() => fetchAdminStorageApi(refresh));
      if (result.current) setInfo(result.value);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '加载失败');
    }
  }, []);

  useEffect(() => {
    const request = latest.current;
    queueMicrotask(() => void load());
    return () => request.cancel();
  }, [load]);

  const cleanTmp = async () => {
    if (busy) return;
    setBusy('tmp');
    try {
      const r = await cleanTmpApi();
      setCleanupPending(!r.done);
      const message = `本轮检查 ${r.scanned} 项，清理 ${r.deleted} 项${r.done ? '，清理完成' : '，可继续清理'}`;
      if (r.errors) toast.error(`${message}，${r.errors} 项错误可重试`);
      else toast.success(message);
      if (r.done) await load(true);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '清理失败');
    } finally {
      setBusy(null);
    }
  };

  const reindex = async () => {
    if (busy) return;
    if (!await confirmDialog('重建索引会重写官方库索引并逐个补齐缺失的音频时长，可能耗时较长。确定继续？')) return;
    setBusy('reindex');
    try {
      const r = await reindexApi();
      invalidateIndexCache(); // 本机的索引缓存立刻作废（2026-10-09）
      toast.success(`重建完成：官方库 ${r.officialFiles} 文件，补齐时长 ${r.durationsFilled} 条`);
      await load(true);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '重建失败');
    } finally {
      setBusy(null);
    }
  };

  const refresh = async () => {
    if (busy) return;
    setBusy('refresh');
    try { await load(true); }
    finally { setBusy(null); }
  };

  if (!info) {
    return (
      <div className="flex justify-center py-16 text-zinc-500">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="max-w-2xl space-y-3">
      <p className="text-[11px] leading-relaxed text-zinc-500">
        以下为所列区域的 R2 实际物理大小，包含小型文件引用和共享音频。相同内容共用音频存储，个人额度仍按逻辑音频大小计算。
      </p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {info.dirs.map((d) => (
          <div key={d.name} className="rounded-lg border border-[#28243c] bg-[#12111f] px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-400">
              <HardDrive className="h-3 w-3 text-[#FF66AB]" />
              {d.name === 'shared-audio' ? '共享音频' : d.name}
            </div>
            <div className="mt-1 text-sm font-bold tabular-nums text-zinc-100">{fmtBytes(d.bytes)}</div>
            <div className="text-[10px] tabular-nums text-zinc-500">{d.files} 个文件</div>
          </div>
        ))}
        <div className="rounded-lg border border-[#28243c] bg-[#12111f] px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-400">
            <DatabaseBackup className="h-3 w-3 text-[#FF66AB]" />
            D1 数据库
          </div>
          <div className="mt-1 text-sm font-bold tabular-nums text-zinc-100">{fmtBytes(info.dbBytes)}</div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {(
          [
            ['用户', info.counts.users],
            ['社区库', info.counts.libraries],
            ['待审核', info.counts.pendingReview],
            ['文件行', info.counts.files],
            ['评论', info.counts.comments],
            ['待处理举报', info.counts.reportsOpen],
          ] as const
        ).map(([label, v]) => (
          <div key={label} className="rounded-lg border border-[#28243c] bg-[#12111f] px-2.5 py-2 text-center">
            <div className="text-sm font-bold tabular-nums text-zinc-100">{v.toLocaleString()}</div>
            <div className="text-[10px] text-zinc-500">{label}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          variant="ghost"
          className="gap-1.5 border border-[#28243c] text-xs"
          disabled={busy !== null}
          onClick={() => void refresh()}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy === 'refresh' ? 'animate-spin' : ''}`} />
          刷新存储统计
        </Button>
        <Button
          variant="ghost"
          className="gap-1.5 border border-[#28243c] text-xs"
          disabled={busy !== null}
          onClick={() => void cleanTmp()}
        >
          {busy === 'tmp' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
          {cleanupPending ? '继续清理 tmp' : '清理 tmp（>1h 的扫描残留）'}
        </Button>
        <Button
          variant="ghost"
          className="gap-1.5 border border-[#28243c] text-xs"
          disabled={busy !== null}
          onClick={() => void reindex()}
        >
          {busy === 'reindex' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          重建索引（官方库同步 + 时长补齐）
        </Button>
      </div>
    </div>
  );
}

// ── backup ───────────────────────────────────────────────────────────────────

export function AdminBackup() {
  const user = useStore((s) => s.user);
  const isSuper = user?.role === 'superadmin';
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { blob, name } = await createAdminBackupApi();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      toast.success('备份已创建，开始下载');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '备份失败');
    } finally {
      setBusy(false);
    }
  };

  const restore = async (list: FileList | null) => {
    if (!list || list.length === 0 || busy) return;
    const file = list[0];
    if (
      !await confirmDialog({ tone: 'danger', description: `用备份包「${file.name}」恢复数据库？\n\n备份中的表会覆盖当前数据，恢复立即生效。请先创建当前数据的备份。` })
    ) {
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    setBusy(true);
    try {
      const r = await restoreBackupApi(file);
      invalidateIndexCache();
      invalidatePublicSettings();
      toast.success(`已恢复 ${r.totalRows} 条记录`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '恢复失败');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  if (!isSuper) {
    return <p className="py-10 text-center text-xs text-zinc-500">备份与恢复仅超级管理员可用。</p>;
  }

  return (
    <div className="max-w-xl space-y-3">
      <div className="rounded-lg border border-[#28243c] bg-[#12111f] px-4 py-3">
        <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
          <DatabaseBackup className="h-3.5 w-3.5 text-[#FF66AB]" />
          创建备份
        </div>
        <p className="mb-2 text-[11px] text-zinc-500">
          导出用户、音效库、活动动态与审图记录、评论、举报、运营设置、更新日志调整等站点数据（JSON）。不含音频与 .osz 文件、投稿队列、协作房间、编辑器存档 / 皮肤 / 工坊项目、会话和密钥。
          备份保存在云端，自动保留最新 10 份。
        </p>
        <Button
          disabled={busy}
          onClick={() => void create()}
          className="gap-1.5 text-xs"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <DatabaseBackup className="h-3.5 w-3.5" />}
          创建并下载备份
        </Button>
        <a href={adminBackupUrl()} className="ml-3 text-[11px] text-zinc-400 underline">下载已有最新备份</a>
      </div>

      <div className="rounded-lg border border-[#28243c] bg-[#12111f] px-4 py-3">
        <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
          <Upload className="h-3.5 w-3.5 text-[#FF66AB]" />
          从备份恢复
        </div>
        <p className="mb-2 text-[11px] text-zinc-500">
          上传本站导出的 JSON 数据备份 zip。恢复会覆盖包内对应的数据库表并立即生效，音频文件保持原样。
        </p>
        <input
          ref={inputRef}
          type="file"
          accept=".zip"
          className="hidden"
          onChange={(e) => void restore(e.target.files)}
        />
        <Button
          variant="ghost"
          className="gap-1.5 border border-[#28243c] text-xs"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
          选择备份包并恢复…
        </Button>
      </div>
    </div>
  );
}
