import { useDeviceAdaptation } from '@/lib/useDeviceAdaptation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Upload, FolderOpen, FileAudio, ImagePlus, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { fetchJson } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { ARCHIVE_ACCEPT, stripArchiveExt } from '@/lib/archives';
import type { CommunityLibrary, SoundReuseCounts } from '@/types';
import SoundReuseSummary from './SoundReuseSummary';
import { useStore } from '@/store';
import { useScanLease } from '@/lib/useScanLease';
import { scanArchive, DIRECT_UPLOAD_MAX } from '@/lib/uploadArchive';

interface TreeNode {
  name: string;
  path: string;
  count: number;
  files: number;
  children: TreeNode[];
}

interface ScanOk extends SoundReuseCounts {
  uploadId: string;
  totalFiles: number;
  totalSize: number;
  formats: Record<string, number>;
  tree: TreeNode;
  /** names of skipped non-audio entries */
  skipped: string[];
}

interface ScanRejected {
  reasons: string[];
}

function collectCounts(node: TreeNode, acc: { dirs: number; files: number }) {
  acc.files += node.files;
  if (node.path) acc.dirs += 1;
  for (const c of node.children) collectCounts(c, acc);
  return acc;
}

export function UploadLibraryButton({
  variant = 'outline',
  size = 'sm',
  className = '',
  label = '上传音效库',
  compact = false,
}: {
  variant?: 'outline' | 'default' | 'secondary' | 'ghost';
  size?: 'sm' | 'default';
  className?: string;
  label?: string;
  /** Small screens retain an icon entry; larger screens keep the full label. */
  compact?: boolean;
}) {
  const adaptDevice = useDeviceAdaptation();
  const user = useStore((s) => s.user);
  const fetchLibraries = useStore((s) => s.fetchLibraries);
  const fetchMine = useStore((s) => s.fetchMine);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const coverRef = useRef<HTMLInputElement | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [mpBusy, setMpBusy] = useState(false); // 大包分片上传中（>16MB）
  const { scan, adopt, release, consume } = useScanLease<ScanOk>(Boolean(user));
  const [rejected, setRejected] = useState<ScanRejected | null>(null);
  const [name, setName] = useState('');
  const [tags, setTags] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [sourceType, setSourceType] = useState<'original' | 'reupload'>('original');
  const [originalCreator, setOriginalCreator] = useState('');
  const [originalCreatorId, setOriginalCreatorId] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [licenseInfo, setLicenseInfo] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // 封面预览的临时地址：换图、清空、关闭弹窗或组件卸载时都释放（原先只在下次选压缩包时才释放，2026-10-11）。
  useEffect(() => () => {
    if (coverPreview) URL.revokeObjectURL(coverPreview);
  }, [coverPreview]);
  useEffect(() => () => {
    scanAbortRef.current?.abort();
  }, []);
  const clearCover = () => {
    setCoverFile(null);
    setCoverPreview(null);
    if (coverRef.current) coverRef.current.value = '';
  };
  /** 关闭弹窗（取消 / 点外面）：撤回已扫描的上传并清掉封面。 */
  const closeDialog = () => {
    scanAbortRef.current?.abort();
    clearCover();
    void release();
  };

  const pickFile = () => {
    if (!user) {
      toast.info('请先登录后再上传音效库');
      return;
    }
    fileRef.current?.click();
  };

  const onFile = async (f: File | null) => {
    if (!f) return;
    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;
    setBusy(true);
    setMpBusy(f.size > DIRECT_UPLOAD_MAX);
    try {
      await release();
      const r = await scanArchive(f, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (r.status === 401) {
        toast.info('请先登录后再上传音效库');
        return;
      }
      if (r.status === 413) {
        const d = await r.json().catch(() => null);
        toast.error(d?.reasons?.[0] ?? d?.error ?? '压缩包超过大小上限');
        return;
      }
      const data = (await r.json().catch(() => null)) as (ScanOk & ScanRejected & { error?: string }) | null;
      if (r.status === 422 || !r.ok || !data) {
        setRejected({ reasons: data?.reasons ?? [data?.error ?? '压缩包解析失败'] });
        return;
      }
      await adopt(data);
      setName(stripArchiveExt(f.name).slice(0, 60));
      setTags('');
      setVisibility('public');
      setSourceType('original');
      setOriginalCreator('');
      setOriginalCreatorId('');
      setSourceUrl('');
      setLicenseInfo('');
      setFieldErrors({});
      clearCover();
    } catch (e) {
      if (controller.signal.aborted) return;
      toast.error(`扫描失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (scanAbortRef.current === controller) scanAbortRef.current = null;
      setBusy(false);
      setMpBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const create = async () => {
    if (!scan) return;
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error('请填写库名称');
      return;
    }
    setCreating(true);
    setFieldErrors({});
    try {
      const created = await consume(upload => fetchJson<{ library: CommunityLibrary }>('/api/libraries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadId: upload.uploadId,
          name: trimmed,
          tags: tags.trim(),
          visibility,
          sourceType,
          ...(sourceType === 'reupload'
            ? { originalCreator, originalCreatorId, sourceUrl, licenseInfo }
            : {}),
        }),
      }));
      const lib = created.library;
      if (coverFile) {
        // 封面是建库后的独立操作：网络异常不能让已消费 uploadId 的建库被误报为失败。
        try {
          const fd = new FormData();
          fd.append('cover', coverFile);
          const r = await fetch(`/api/libraries/${lib.id}/cover`, {
            method: 'POST',
            body: fd,
            credentials: 'same-origin',
          });
          if (!r.ok) {
            const errBody = await r.json().catch(() => null) as { hint?: string; error?: string } | null;
            toast.error(errBody?.hint ?? errBody?.error ?? '封面上传失败（库已创建）');
          }
        } catch {
          toast.error('封面上传失败（库已创建）');
        }
      }
      if (lib.verification_status === 'pending') {
        toast.success(lib.source_type === 'reupload' ? '转载库已提交，等待审核' : '音效库已提交，等待审核', {
          description: `「${lib.library_name}」通过审核前仅自己可见`,
        });
      } else {
        toast.success(`音效库「${lib.library_name}」已创建（${lib.file_count} 个文件）`);
      }
      clearCover();
      fetchLibraries('');
      if (user) fetchMine();
    } catch (e) {
      const fe = (e as { fields?: Record<string, string> }).fields;
      if (fe) {
        setFieldErrors(fe);
        toast.error('来源声明不完整，请检查标红字段');
      } else {
        toast.error(`创建失败：${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      setCreating(false);
    }
  };

  const counts = scan ? collectCounts(scan.tree, { dirs: 0, files: 0 }) : null;

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        accept={ARCHIVE_ACCEPT}
        className="hidden"
        onChange={(e) => onFile(e.target.files?.[0] ?? null)}
      />
      <Button
        variant={variant}
        size={size}
        className={adaptDevice ? `border-[#FF66AB]/60 bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] hover:border-[#FF66AB] hover:bg-[#ff7fb6] hover:text-[var(--hsb-on-accent,#2a0f1f)] ${compact ? 'h-10 w-10 px-0 has-[>svg]:px-0 sm:h-8 sm:w-auto sm:px-3 sm:has-[>svg]:px-2.5' : ''} ${className}` : `border-[#FF66AB]/60 bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] hover:border-[#FF66AB] hover:bg-[#ff7fb6] hover:text-[var(--hsb-on-accent,#2a0f1f)] ${className}`}
        onClick={pickFile}
        disabled={busy || creating}
        aria-label={label}
        aria-busy={busy || creating}
        title={adaptDevice ? busy ? (mpBusy ? '分片上传中…' : '扫描中…') : label : undefined}
      >
        {adaptDevice && busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
        {adaptDevice ? <span className={compact ? 'hidden sm:inline' : undefined}>{busy ? (mpBusy ? '分片上传中…' : '扫描中…') : label}</span> : busy ? (mpBusy ? '分片上传中…' : '扫描中…') : label}
      </Button>

      {/* 扫描被拒绝 */}
      <Dialog open={!!rejected} onOpenChange={(o) => !o && setRejected(null)}>
        <DialogContent className="border-[#28243c] bg-[#12111f] text-zinc-200 sm:max-w-md">
          <DialogHeader>
            <DialogTitle>压缩包未通过安全检查</DialogTitle>
            <DialogDescription className="text-zinc-500">
              该压缩包未被收录，请修正后重新打包上传。
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-64 space-y-1.5 overflow-y-auto text-sm text-zinc-300">
            {rejected?.reasons.map((r, i) => (
              <li key={i} className="flex gap-2">
                <span className="text-[#FF66AB]">·</span>
                <span>{r}</span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" className="border-[#28243c]" onClick={() => setRejected(null)}>
              知道了
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 创建库 */}
      <Dialog open={!!scan} onOpenChange={(o) => !o && !creating && closeDialog()}>
        <DialogContent className="border-[#28243c] bg-[#12111f] text-zinc-200 sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>创建音效库</DialogTitle>
            <DialogDescription className="text-zinc-500">
              扫描通过，确认元信息后收录到社区。
            </DialogDescription>
          </DialogHeader>
          {scan && counts && (
            <div className="space-y-4">
              <div className={adaptDevice ? "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-[#28243c] bg-[#0e0d18] p-3 text-xs text-zinc-400" : "flex items-center gap-4 rounded-lg border border-[#28243c] bg-[#0e0d18] p-3 text-xs text-zinc-400"}>
                <span className="flex items-center gap-1">
                  <FileAudio className="h-3.5 w-3.5 text-[#FF66AB]" />
                  {scan.totalFiles} 个音频
                </span>
                <span className="flex items-center gap-1">
                  <FolderOpen className="h-3.5 w-3.5 text-zinc-500" />
                  {counts.dirs} 个目录
                </span>
                <span>{formatBytes(scan.totalSize)}</span>
                <span>
                  {Object.entries(scan.formats)
                    .map(([k, v]) => `${k}×${v}`)
                    .join(' / ')}
                </span>
                {scan.skipped.length > 0 && (
                  <span className="text-zinc-600">
                    跳过 {scan.skipped.length} 个非音频
                  </span>
                )}
              </div>
              <SoundReuseSummary reusedFiles={scan.reusedFiles} newFiles={scan.newFiles} />
              <div className="space-y-1.5">
                <Label htmlFor="lib-name">库名称（必填，1–60 字）</Label>
                <Input
                  id="lib-name"
                  value={name}
                  maxLength={60}
                  onChange={(e) => setName(e.target.value)}
                  className="border-[#28243c] bg-[#0e0d18]"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="lib-tags">标签（逗号分隔，可留空）</Label>
                <Input
                  id="lib-tags"
                  value={tags}
                  placeholder="例如：meme, 经典, hitsound"
                  onChange={(e) => setTags(e.target.value)}
                  className="border-[#28243c] bg-[#0e0d18]"
                />
              </div>
              <div className="space-y-1.5">
                <Label>可见性</Label>
                <Select value={visibility} onValueChange={(v) => setVisibility(v as 'public' | 'private')}>
                  <SelectTrigger className="border-[#28243c] bg-[#0e0d18]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="border-[#28243c] bg-[#181628] text-zinc-200">
                    <SelectItem value="public">公开 — 所有人可见</SelectItem>
                    <SelectItem value="private">私密 — 仅自己可见</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {/* 来源声明（§45–49）：转载必须填写原作者/来源/授权 */}
              <div className="space-y-1.5">
                <Label>
                  来源类型（必选）
                  {fieldErrors.sourceType && (
                    <span className="ml-2 text-[11px] text-red-400">{fieldErrors.sourceType}</span>
                  )}
                </Label>
                <div className="flex gap-2">
                  {(
                    [
                      ['original', '原创'],
                      ['reupload', '转载'],
                    ] as const
                  ).map(([v, label]) => (
                    <button
                      key={v}
                      type="button"
                      aria-pressed={sourceType === v}
                      onClick={() => setSourceType(v)}
                      className={`flex-1 rounded-md border px-3 py-1.5 text-xs transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer active:scale-[0.98] ${
                        sourceType === v
                          ? 'border-[#FF66AB] bg-[#FF66AB]/15 text-[#FF66AB]'
                          : 'border-[#28243c] text-zinc-400 hover:border-[#3c375b] hover:bg-white/[0.03] hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {sourceType === 'reupload' && (
                <div className="space-y-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
                  <p className="text-[11px] text-amber-300/90">
                    转载库提交后进入待审核状态，通过审核前仅自己可见。
                  </p>
                  <div className={adaptDevice ? "grid grid-cols-1 gap-3 min-[420px]:grid-cols-2" : "grid grid-cols-2 gap-3"}>
                    <div className="space-y-1.5">
                      <Label htmlFor="lib-oc">原作者名称（必填）</Label>
                      <Input
                        id="lib-oc"
                        value={originalCreator}
                        maxLength={60}
                        onChange={(e) => setOriginalCreator(e.target.value)}
                        className="border-[#28243c] bg-[#0e0d18]"
                      />
                      {fieldErrors.originalCreator && (
                        <p className="text-[11px] text-red-400">{fieldErrors.originalCreator}</p>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="lib-ocid">原作者 osu ID（必填）</Label>
                      <Input
                        id="lib-ocid"
                        value={originalCreatorId}
                        inputMode="numeric"
                        onChange={(e) => setOriginalCreatorId(e.target.value)}
                        className="border-[#28243c] bg-[#0e0d18]"
                      />
                      {fieldErrors.originalCreatorId && (
                        <p className="text-[11px] text-red-400">{fieldErrors.originalCreatorId}</p>
                      )}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="lib-srcurl">来源链接（必填，http/https）</Label>
                    <Input
                      id="lib-srcurl"
                      value={sourceUrl}
                      placeholder="https://…"
                      onChange={(e) => setSourceUrl(e.target.value)}
                      className="border-[#28243c] bg-[#0e0d18]"
                    />
                    {fieldErrors.sourceUrl && (
                      <p className="text-[11px] text-red-400">{fieldErrors.sourceUrl}</p>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="lib-license">授权说明（必填，1–500 字）</Label>
                    <Textarea
                      id="lib-license"
                      value={licenseInfo}
                      maxLength={500}
                      rows={3}
                      placeholder="例如：原作者在发布页声明可自由转载 / 已获私信授权…"
                      onChange={(e) => setLicenseInfo(e.target.value)}
                      className="border-[#28243c] bg-[#0e0d18]"
                    />
                    {fieldErrors.licenseInfo && (
                      <p className="text-[11px] text-red-400">{fieldErrors.licenseInfo}</p>
                    )}
                  </div>
                </div>
              )}
              <div className="space-y-1.5">
                <Label>封面（可选，jpg/png ≤ 5MB）</Label>
                <div className={adaptDevice ? "flex min-w-0 items-center gap-3" : "flex items-center gap-3"}>
                  <input
                    ref={coverRef}
                    type="file"
                    accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      setCoverFile(f);
                      setCoverPreview(f ? URL.createObjectURL(f) : null);
                    }}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className={adaptDevice ? "min-w-0 max-w-full shrink border-[#28243c] text-zinc-300" : "border-[#28243c] text-zinc-300"}
                    onClick={() => coverRef.current?.click()}
                  >
                    <ImagePlus className="h-3.5 w-3.5" />
                    {adaptDevice ? <span className="min-w-0 truncate">{coverFile ? coverFile.name : '选择图片'}</span> : coverFile ? coverFile.name : '选择图片'}
                  </Button>
                  {coverPreview && (
                    <img src={coverPreview} alt="封面预览" className={adaptDevice ? "h-12 w-12 shrink-0 rounded object-cover" : "h-12 w-12 rounded object-cover"} />
                  )}
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={closeDialog} disabled={creating}>
              取消
            </Button>
            <Button
              className="bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] hover:bg-[#ff7fb6]"
              onClick={create}
              disabled={creating || !name.trim()}
            >
              {creating ? '创建中…' : '创建音效库'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
