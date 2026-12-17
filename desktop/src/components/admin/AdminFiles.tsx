import { confirmDialog, promptDialog } from '@/components/ui/confirm-dialog';
/**
 * Phase I2 admin tab: global file management — search across all libraries,
 * replace content (same extension), re-probe duration, delete. Official
 * library rows are read-only except __extra__/ overlay files (superadmin),
 * which are managed here too, plus an overlay upload panel.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, Search, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import {
  deleteAdminFileApi, deleteOfficialFileApi, fetchAdminFilesApi, invalidateIndexCache,
  regenAdminFileApi, replaceAdminFileApi, uploadOfficialFilesApi,
} from '@/lib/api';
import type { AdminFileRow } from '@/types';
import { useStore } from '@/store';
import { createLatestRequest } from '@/lib/latestRequest';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';

function fmtSize(n: number): string {
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function fmtDur(d: number | null): string {
  if (d == null) return '—';
  const m = Math.floor(d / 60);
  const s = Math.round(d % 60);
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${d.toFixed(1)}s`;
}

/** Superadmin: upload audio files into the official overlay (official-extra). */
function OfficialUpload({ onUploaded }: { onUploaded: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const onPick = async (list: FileList | null) => {
    if (!list || list.length === 0 || busy) return;
    const files = Array.from(list).slice(0, 50);
    const prefix = await promptDialog('子目录前缀（可选，如 extras/ui；留空则放在 overlay 根目录）');
    if (prefix === null) {
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    const clean = prefix.trim().replace(/^\/+|\/+$/g, '');
    const rels = files.map((f) => (clean ? `${clean}/${f.name}` : f.name));
    setBusy(true);
    try {
      const r = await uploadOfficialFilesApi(files, rels);
      invalidateIndexCache();
      toast.success(`已上传 ${r.files.length} 个官方覆盖文件`);
      onUploaded();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '上传失败');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className="flex items-center gap-2 rounded-lg border border-[#FF66AB]/30 bg-[#FF66AB]/5 px-3 py-2">
      <Upload className="h-3.5 w-3.5 text-[#FF66AB]" />
      <span className="text-[11px] text-zinc-400">
        官方库覆盖文件：写入 data/official-extra，以 __extra__/ 前缀登记，经 /sounds-extra 提供。
      </span>
      <input
        ref={inputRef}
        type="file"
        accept=".wav,.ogg,.mp3"
        multiple
        className="hidden"
        onChange={(e) => void onPick(e.target.files)}
      />
      <Button
        size="sm"
        className="ml-auto h-7 bg-[#FF66AB] px-2.5 text-[11px] text-[var(--hsb-on-accent,#2a0f1f)] hover:bg-[#ff7fb6]"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
      >
        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : '上传覆盖文件'}
      </Button>
    </div>
  );
}

export function AdminFiles() {
  const user = useStore((s) => s.user);
  const [q, setQ] = useState('');
  const [libraryId, setLibraryId] = useState('');
  const [data, setData] = useState<{ files: AdminFileRow[]; total: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const replaceRef = useRef<HTMLInputElement>(null);
  const [replaceTarget, setReplaceTarget] = useState<AdminFileRow | null>(null);

  const isSuper = user?.role === 'superadmin';

  const latest = useRef(createLatestRequest());
  const reload = useRef<(() => Promise<void>) | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await latest.current.run(() => fetchAdminFilesApi({
        q, libraryId: Number.isInteger(Number(libraryId)) && Number(libraryId) > 0 ? Number(libraryId) : undefined,
      }));
      if (!result.current) return;
      setData(result.value); setLoading(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '加载失败'); setLoading(false);
    }
  }, [q, libraryId]);

  useEffect(() => {
    reload.current = load;
    const t = setTimeout(() => void load(), 250);
    const request = latest.current;
    return () => { clearTimeout(t); request.cancel(); reload.current = null; };
  }, [load]);

  /** Read-only official rows can only be browsed; overlay rows are manageable. */
  const readOnly = (f: AdminFileRow) => !!f.is_system && !f.path.startsWith('__extra__/');

  const doDelete = async (f: AdminFileRow) => {
    if (!await confirmDialog({ tone: 'danger', description: `删除 ${f.library_name} / ${f.path}？文件、标签与统计都会移除。` })) return;
    try {
      if (f.path.startsWith('__extra__/')) {
        await deleteOfficialFileApi(f.path);
        invalidateIndexCache();
      } else {
        await deleteAdminFileApi(f.library_id, f.path);
      }
      toast.success('已删除（已写入日志）');
      void reload.current?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除失败');
    }
  };

  const doRegen = async (f: AdminFileRow) => {
    try {
      const r = await regenAdminFileApi(f.library_id, f.path);
      toast.success(r.duration != null ? `时长已更新：${r.duration.toFixed(2)}s` : '无法解析时长（保持为空）');
      void reload.current?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '重算失败');
    }
  };

  const onReplacePick = async (list: FileList | null) => {
    const f = replaceTarget;
    setReplaceTarget(null);
    try {
      if (!list || list.length === 0 || !f) return;
      const file = list[0];
      const oldExt = f.path.split('.').pop()?.toLowerCase();
      if (!file.name.toLowerCase().endsWith(`.${oldExt}`)) {
        toast.error(`替换文件需与原文件格式一致（.${oldExt}）`);
        return;
      }
      if (!await confirmDialog({ tone: 'danger', description: `用「${file.name}」覆盖 ${f.library_name} / ${f.path}？原文件将被替换且无法撤销。` })) {
        return;
      }
      await replaceAdminFileApi(f.library_id, f.path, file);
      toast.success('已替换并重算时长');
      void reload.current?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '替换失败');
    } finally {
      if (replaceRef.current) replaceRef.current.value = '';
    }
  };

  return (
    <div className="space-y-3">
      {isSuper && <OfficialUpload onUploaded={() => void reload.current?.()} />}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索文件名 / 路径…"
            className="h-8 border-[#28243c] bg-[#0e0d18] pl-8 text-xs"
          />
        </div>
        <Input
          value={libraryId}
          onChange={(e) => setLibraryId(e.target.value.replace(/\D/g, ''))}
          placeholder="库 ID"
          className="h-8 w-24 border-[#28243c] bg-[#0e0d18] text-xs"
        />
      </div>

      <input
        ref={replaceRef}
        type="file"
        accept=".wav,.ogg,.mp3"
        className="hidden"
        onChange={(e) => void onReplacePick(e.target.files)}
      />

      <div className="overflow-x-auto rounded-lg border border-[#28243c]">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-[#28243c] bg-[#0e0d18] text-xs font-medium text-zinc-400">
              <th className="px-3 py-2">文件</th>
              <th className="px-3 py-2">所属库</th>
              <th className="px-3 py-2 text-right">大小</th>
              <th className="px-3 py-2 text-right">时长</th>
              <th className="px-3 py-2 text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {(data?.files ?? []).map((f) => (
              <tr key={f.id} className="border-b border-[#28243c]/60 text-zinc-300 hover:bg-[#181628]">
                <td className="max-w-72 px-3 py-1.5">
                  <div className="truncate font-mono text-[11px]" title={f.path}>
                    {f.path.startsWith('__extra__/') && (
                      <span className="mr-1 rounded bg-[#FF66AB]/15 px-1 py-0.5 text-[9px] text-[#FF66AB]">overlay</span>
                    )}
                    {f.path}
                  </div>
                  <div className="text-[10px] text-zinc-600">.{f.format}</div>
                </td>
                <td className="max-w-44 truncate px-3 py-1.5 text-zinc-400">
                  {f.library_name}
                  {!!f.is_system && <span className="ml-1 text-[10px] text-[#FF66AB]">官方</span>}
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums text-zinc-500">{fmtSize(f.size)}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-zinc-500">{fmtDur(f.duration)}</td>
                <td className="px-3 py-1.5 text-right">
                  {readOnly(f) ? (
                    <span className="text-[10px] text-zinc-600" title="官方目录文件受系统托管，只读">只读</span>
                  ) : (
                    <div className="flex justify-end gap-0.5">
                      <button
                        className="cursor-pointer rounded p-1 text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#28243c] hover:text-white active:scale-90"
                        title="替换文件内容（同扩展名）"
                        onClick={() => {
                          setReplaceTarget(f);
                          replaceRef.current?.click();
                        }}
                      >
                        <Upload className="h-3.5 w-3.5" />
                      </button>
                      <button
                        className="cursor-pointer rounded p-1 text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#28243c] hover:text-white active:scale-90"
                        title="重算时长"
                        onClick={() => void doRegen(f)}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </button>
                      <button
                        className="cursor-pointer rounded p-1 text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-red-500/10 hover:text-red-400 active:scale-90"
                        title="删除文件"
                        onClick={() => void doDelete(f)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
            {data && data.files.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-zinc-600">无匹配文件</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-zinc-500 tabular-nums">
        {loading ? '加载中…' : `共 ${data?.total ?? 0} 个文件（最多显示 200 条）`}
      </p>
    </div>
  );
}
