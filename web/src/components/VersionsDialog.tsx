import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { History, RotateCcw, Upload, Loader2, Eye, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  fetchVersionsApi,
  createVersionApi,
  restoreVersionApi,
  cancelRevisionApi,
} from '@/lib/api';
import { formatBytes, parseUtcDate } from '@/lib/format';
import { ARCHIVE_ACCEPT } from '@/lib/archives';
import type { CommunityLibrary, LibraryVersion, SoundReuseCounts } from '@/types';
import SoundReuseSummary from './SoundReuseSummary';
import RevisionPreview from '@/components/RevisionPreview';
import { useScanLease } from '@/lib/useScanLease';
import { scanArchive } from '@/lib/uploadArchive';

/** bump the last numeric segment: 1.0 → 1.1, 1.2.3 → 1.2.4 */
function suggestNextVersion(current: string): string {
  const m = /^(\d+\.\d+(?:\.\d+)?)$/.exec(current);
  if (!m) return '';
  const parts = current.split('.').map(Number);
  parts[parts.length - 1] += 1;
  return parts.join('.');
}

function ChangeSummary({ v }: { v: LibraryVersion }) {
  const fc = v.file_changes;
  if (fc && typeof fc === 'object' && !Array.isArray(fc)) {
    return (
      <span className="text-zinc-500">
        <span className="text-emerald-400">+{fc.added.length}</span>
        {' / '}
        <span className="text-red-400">−{fc.removed.length}</span>
        {' / '}
        <span className="text-amber-300">~{fc.changed.length}</span>
      </span>
    );
  }
  return null;
}

export default function VersionsDialog({
  lib,
  open,
  onOpenChange,
  onChanged,
}: {
  lib: CommunityLibrary;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onChanged: () => void;
}) {
  const [versions, setVersions] = useState<LibraryVersion[]>([]);
  const [current, setCurrent] = useState(lib.version ?? '1.0');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const loadSeqRef = useRef({ value: 0 });
  const mountedRef = useRef(true);

  // upload-new-version sub-flow
  const fileRef = useRef<HTMLInputElement | null>(null);
  const { scan, adopt, release, consume } = useScanLease<{ uploadId: string; totalFiles: number; totalSize: number } & SoundReuseCounts>(open);
  const [newVersion, setNewVersion] = useState('');
  const [notes, setNotes] = useState('');
  const [preview, setPreview] = useState<LibraryVersion | null>(null);
  const openKey = `${open ? '1' : '0'}:${lib.id}`;
  const [prevOpenKey, setPrevOpenKey] = useState(openKey);
  if (prevOpenKey !== openKey) {
    setPrevOpenKey(openKey);
    if (open) {
      setNewVersion('');
      setNotes('');
      setCurrent(lib.version ?? '1.0');
      setLoading(true);
    }
  }
  const currentContinuation = lib.visibility === 'private' ? '保持私密' : '继续公开';

  useEffect(() => {
    const seqCounter = loadSeqRef.current;
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqCounter.value++;
    };
  }, []);

  const refresh = async () => {
    const seqCounter = loadSeqRef.current;
    const seq = ++seqCounter.value;
    setLoading(true);
    try {
      const r = await fetchVersionsApi(lib.id);
      if (!mountedRef.current || seq !== seqCounter.value) return;
      setVersions(r.versions);
      setCurrent(r.current);
    } catch (e) {
      if (!mountedRef.current || seq !== seqCounter.value) return;
      toast.error(`版本列表加载失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (mountedRef.current && seq === seqCounter.value) setLoading(false);
    }
  };

  useEffect(() => {
    const seqCounter = loadSeqRef.current;
    if (open) {
      const seq = ++seqCounter.value;
      void fetchVersionsApi(lib.id)
        .then((r) => {
          if (!mountedRef.current || seq !== seqCounter.value) return;
          setVersions(r.versions);
          setCurrent(r.current);
        })
        .catch((e) => {
          if (!mountedRef.current || seq !== seqCounter.value) return;
          toast.error(`版本列表加载失败：${e instanceof Error ? e.message : String(e)}`);
        })
        .finally(() => {
          if (mountedRef.current && seq === seqCounter.value) setLoading(false);
        });
      return () => { seqCounter.value++; };
    }
    seqCounter.value++;
    void release();
  }, [open, lib.id, release]);

  const onPickZip = async (f: File | null) => {
    if (!f) return;
    setBusy(true);
    try {
      await release();
      const r = await scanArchive(f);
      const data = await r.json().catch(() => null);
      if (!r.ok) {
        toast.error(data?.reasons?.[0] ?? data?.error ?? '压缩包未通过检查');
        return;
      }
      await adopt({ uploadId: data.uploadId, totalFiles: data.totalFiles, totalSize: data.totalSize, reusedFiles: data.reusedFiles, newFiles: data.newFiles });
      setNewVersion(suggestNextVersion(current));
    } catch (e) {
      toast.error(`扫描失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const submitVersion = async () => {
    if (!scan) return;
    setBusy(true);
    try {
      const requestedVersion = newVersion.trim();
      const r = await consume(upload => createVersionApi(lib.id, {
        version: requestedVersion,
        notes: notes.trim(),
        uploadId: upload.uploadId,
      }));
      toast.success(r.pending
        ? `v${requestedVersion} 已提交审核，当前 v${r.library.version} ${currentContinuation}`
        : `已发布 v${r.library.version}（+${r.diff.added.length} −${r.diff.removed.length} ~${r.diff.changed.length}）`);
      setNotes('');
      await refresh();
      onChanged();
    } catch (e) {
      toast.error(`发布失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const restore = async (v: string) => {
    if (!await confirmDialog(`确定恢复到 v${v}？\n需审核的恢复将独立提交，审核通过前当前版本继续公开。`))
      return;
    setBusy(true);
    try {
      const r = await restoreVersionApi(lib.id, v);
      toast.success(r.pending
        ? `恢复到 v${v} 已提交审核，当前 v${r.library.version} ${currentContinuation}`
        : `已恢复到 v${v}（${r.fileCount} 个文件）`);
      await refresh();
      onChanged();
    } catch (e) {
      toast.error(`恢复失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const cancelPending = async (v: LibraryVersion) => {
    if (!v.revision_id || !await confirmDialog(`取消待审 v${v.version}？当前公开版本不会改变。`)) return;
    setBusy(true);
    try {
      await cancelRevisionApi(lib.id, v.revision_id);
      setPreview(null);
      toast.success(`已取消待审 v${v.version}`);
      await refresh();
      onChanged();
    } catch (e) { toast.error(`取消失败：${e instanceof Error ? e.message : String(e)}`); }
    finally { setBusy(false); }
  };
  const changeOpen = (next: boolean) => {
    if (busy) return;
    if (!next) { setPreview(null); void release(); }
    onOpenChange(next);
  };

  return (
    <>
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="border-[#28243c] bg-[#12111f] text-zinc-200 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="h-4 w-4 text-[#FF66AB]" />
            版本管理 — {lib.library_name}
            <span className="rounded-full bg-[#FF66AB]/15 px-2 py-0.5 text-[10px] text-[#FF66AB]">
              当前 v{current}
            </span>
          </DialogTitle>
          {versions.some(v => v.review_status === 'pending') && (
            <p className="text-xs text-zinc-400">审核通过前，旧版本{currentContinuation}。</p>
          )}
        </DialogHeader>

        {/* history */}
        <div className="max-h-56 space-y-1.5 overflow-y-auto">
          {loading ? (
            <p className="py-4 text-center text-xs text-zinc-600">加载中…</p>
          ) : versions.length === 0 ? (
            <p className="py-4 text-center text-xs text-zinc-600">暂无版本记录</p>
          ) : (
            versions.map((v) => (
              <div
                key={v.id}
                className="flex items-center gap-3 rounded-lg border border-[#28243c] bg-[#0e0d18] px-3 py-2 text-xs"
              >
                <span
                  className={`rounded px-1.5 py-0.5 font-mono tabular-nums ${
                    v.review_status === 'pending' ? 'bg-amber-500/15 text-amber-300' :
                      v.version === current && v.review_status !== 'rejected' ? 'bg-[#FF66AB]/15 text-[#FF66AB]' : 'bg-[#28243c] text-zinc-300'
                  }`}
                >
                  v{v.version}
                  {v.review_status === 'pending' ? ' · 待审' : v.review_status === 'rejected' ? ' · 已驳回' : ''}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-zinc-300">{v.notes || '—'}</div>
                  <div className="text-[10px] text-zinc-600">
                    {parseUtcDate(v.created_at).toLocaleString()}
                    {v.file_changes && typeof v.file_changes === 'object' && !Array.isArray(v.file_changes) && (
                      <>
                        {' · '}
                        <ChangeSummary v={v} />
                      </>
                    )}
                  </div>
                </div>
                {v.revision_id && v.review_status === 'pending' && (
                  <div className="flex shrink-0 gap-1">
                    <Button variant="outline" size="sm" className="h-6 border-[#28243c] bg-[#1c192e] px-2 text-[10px] hover:bg-[#28243c] hover:text-zinc-100" disabled={busy} onClick={() => setPreview(v)}>
                      <Eye className="h-3 w-3" />预览
                    </Button>
                    <Button variant="ghost" size="sm" className="h-6 px-2 text-[10px] text-red-400 hover:bg-red-500/10 hover:text-red-300" disabled={busy} onClick={() => void cancelPending(v)}>
                      <X className="h-3 w-3" />取消待审
                    </Button>
                  </div>
                )}
                {v.version !== current && v.review_status !== 'pending' && v.review_status !== 'rejected' && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-6 border-[#28243c] px-2 text-[10px] text-zinc-300 hover:bg-[#28243c] hover:text-zinc-100"
                    disabled={busy}
                    onClick={() => void restore(v.version)}
                  >
                    <RotateCcw className="h-3 w-3" />
                    恢复
                  </Button>
                )}
              </div>
            ))
          )}
        </div>

        {/* upload new version */}
        <div className="space-y-3 border-t border-[#28243c] pt-3">
          <input
            ref={fileRef}
            type="file"
            accept={ARCHIVE_ACCEPT}
            className="hidden"
            onChange={(e) => void onPickZip(e.target.files?.[0] ?? null)}
          />
          {!scan ? (
            <Button
              variant="outline"
              size="sm"
              className="w-full border-[#28243c] bg-[#1c192e] text-zinc-300 hover:bg-[#28243c] hover:text-zinc-100"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              上传新版本
            </Button>
          ) : (
            <div className="space-y-2.5 rounded-lg border border-[#28243c] bg-[#0e0d18] p-3">
              <p className="text-xs text-zinc-400">
                新包：{scan.totalFiles} 个音频 · {formatBytes(scan.totalSize)}
              </p>
              <SoundReuseSummary reusedFiles={scan.reusedFiles} newFiles={scan.newFiles} />
              <div className="flex items-center gap-3">
                <div className="w-28 space-y-1">
                  <Label htmlFor="ver-num">版本号</Label>
                  <Input
                    id="ver-num"
                    value={newVersion}
                    placeholder="x.y"
                    onChange={(e) => setNewVersion(e.target.value)}
                    className="border-[#28243c] bg-[#12111f]"
                  />
                </div>
                <div className="flex-1 space-y-1">
                  <Label htmlFor="ver-notes">更新说明（可选）</Label>
                  <Textarea
                    id="ver-notes"
                    value={notes}
                    rows={1}
                    maxLength={500}
                    onChange={(e) => setNotes(e.target.value)}
                    className="border-[#28243c] bg-[#12111f]"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => void release()} disabled={busy}>
                  取消
                </Button>
                <Button
                  size="sm"
                  className="bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] hover:bg-[#ff7fb6]"
                  disabled={busy || !/^\d+\.\d+(\.\d+)?$/.test(newVersion.trim())}
                  onClick={() => void submitVersion()}
                >
                  {busy ? '发布中…' : '发布新版本'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
    {preview && (
      <RevisionPreview libraryId={lib.id} libraryName={lib.library_name} revisionId={preview.revision_id}
        version={preview.version} open={open} onOpenChange={next => !next && setPreview(null)} />
    )}
    </>
  );
}
