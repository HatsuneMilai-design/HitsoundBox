import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Pencil, Plus, Search, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useStore } from '@/store';
import type { CommunityLibrary, SoundEntry } from '@/types';
import { formatBytes, formatDuration } from '@/lib/format';
import { ownerFileAddApi, ownerFileDeleteApi, ownerFileRenameApi, ownerFileReplaceApi } from '@/lib/api';
import SoundSourceAttribution from './SoundSourceAttribution';

const AUDIO_ACCEPT = '.wav,.ogg,.mp3,audio/*';
const MAX_BYTES = 32 * 1024 * 1024;

/** 库主单文件维护：替换 / 删除 / 重命名 / 追加；每次都会切换完整的新不可变目录。 */
export default function LibraryFilesDialog({
  lib,
  open,
  onOpenChange,
  onChanged,
}: {
  lib: CommunityLibrary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}) {
  const [files, setFiles] = useState<SoundEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(100);
  const [busy, setBusy] = useState<string | null>(null);
  const [folder, setFolder] = useState('');
  const [renamePath, setRenamePath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const openKey = `${open ? '1' : '0'}:${lib.id}`;
  const [prevOpenKey, setPrevOpenKey] = useState(openKey);
  if (prevOpenKey !== openKey) {
    setPrevOpenKey(openKey);
    if (open) {
      setLoading(true);
      setError(null);
      setQuery('');
      setVisible(100);
      setRenamePath(null);
    }
  }
  const replacePath = useRef<string | null>(null);
  const addInput = useRef<HTMLInputElement | null>(null);
  const replaceInput = useRef<HTMLInputElement | null>(null);
  const serial = useRef({ value: 0 });

  const load = useCallback(async () => {
    const counter = serial.current;
    const generation = ++counter.value;
    setLoading(true);
    setError(null);
    try {
      const next = await useStore.getState().refreshCommunityFiles(lib.id);
      if (generation === counter.value) setFiles(next);
    } catch (err) {
      if (generation === counter.value) setError(err instanceof Error ? err.message : '文件列表加载失败');
    } finally {
      if (generation === counter.value) setLoading(false);
    }
  }, [lib.id]);

  useEffect(() => {
    if (!open) return;
    const counter = serial.current;
    const generation = ++counter.value;
    void useStore.getState().refreshCommunityFiles(lib.id)
      .then((next) => {
        if (generation === counter.value) {
          setFiles(next);
          setError(null);
        }
      })
      .catch((err) => {
        if (generation === counter.value) setError(err instanceof Error ? err.message : '文件列表加载失败');
      })
      .finally(() => {
        if (generation === counter.value) setLoading(false);
      });
    // 请求代次是可变计数器，不是 DOM 节点；关闭 / 换库时作废旧请求。
    return () => { counter.value++; };
  }, [open, lib.id]);

  const changed = async () => {
    await load();
    onChanged();
  };

  const run = async (label: string, work: () => Promise<unknown>): Promise<boolean> => {
    if (busy) return false;
    setBusy(label);
    try {
      await work();
      await changed();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `${label}失败`);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const chooseReplace = (path: string) => {
    replacePath.current = path;
    replaceInput.current?.click();
  };

  const onReplace = (file: File | undefined) => {
    const path = replacePath.current;
    replacePath.current = null;
    if (!file || !path) return;
    if (file.size > MAX_BYTES) {
      toast.error('单个文件不能超过 32MB');
      return;
    }
    void run('替换文件', () => ownerFileReplaceApi(lib.id, path, file));
  };

  const onAdd = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_BYTES) {
      toast.error('单个文件不能超过 32MB');
      return;
    }
    void run('添加文件', () => ownerFileAddApi(lib.id, file, folder));
  };

  const saveRename = () => {
    if (!renamePath) return;
    const next = renameValue.trim();
    if (!next) return;
    void run('重命名文件', () => ownerFileRenameApi(lib.id, renamePath, next)).then((ok) => { if (ok) setRenamePath(null); });
  };

  const remove = async (path: string) => {
    if (!await confirmDialog({ tone: 'danger', description: `删除「${path}」？当前版本会立即更新，历史批准版本保留。` })) return;
    void run('删除文件', () => ownerFileDeleteApi(lib.id, path));
  };

  const filtered = (files ?? []).filter((file) => {
    const q = query.trim().toLowerCase();
    return !q || file.name.toLowerCase().includes(q) || file.path.toLowerCase().includes(q);
  });
  const shown = filtered.slice(0, visible);
  const hasMore = visible < filtered.length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[86dvh] max-w-2xl border-[#322e4c] bg-[#12111f] p-0 text-zinc-200">
        <div className="flex max-h-[86dvh] flex-col">
          <DialogHeader className="border-b border-[#28243c] px-5 py-4">
            <DialogTitle className="text-base">文件管理 · {lib.library_name}</DialogTitle>
            <DialogDescription className="text-xs text-zinc-500">
              单文件维护会立即切换当前公开目录（整库复制，临时约需双倍空间），旧批准版本保留；转载库、审核模式为「全部」或超出配额时请发新版本。
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center gap-2 border-b border-[#28243c] px-5 py-3">
            <div className="relative min-w-[180px] flex-1">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索文件名或路径"
                aria-label="搜索库内文件"
                className="h-8 border-[#322e4c] bg-[#0e0d18] pl-8 text-xs"
              />
            </div>
            <Input
              value={folder}
              onChange={(event) => setFolder(event.target.value)}
              placeholder="新文件目录（可留空）"
              aria-label="新文件目录"
              className="h-8 w-40 border-[#322e4c] bg-[#0e0d18] text-xs"
            />
            <button
              type="button"
              disabled={!!busy}
              onClick={() => addInput.current?.click()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#3c375b] px-3 text-xs text-zinc-300 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:border-[#FF66AB]/50 hover:bg-[#FF66AB]/10 hover:text-white active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus size={14} /> 添加文件
            </button>
            <input
              ref={addInput}
              type="file"
              accept={AUDIO_ACCEPT}
              className="hidden"
              aria-label="选择要添加的音效文件"
              onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; onAdd(file); }}
            />
            <input
              ref={replaceInput}
              type="file"
              accept={AUDIO_ACCEPT}
              className="hidden"
              aria-label="选择替换的音效文件"
              onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; onReplace(file); }}
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
            {loading ? (
              <div className="flex items-center gap-2 py-8 text-xs text-zinc-500"><Loader2 size={14} className="animate-spin" /> 正在读取文件…</div>
            ) : error ? (
              <div className="rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-300">
                {error} <button type="button" className="underline transition-opacity cursor-pointer hover:opacity-80 active:opacity-65" onClick={() => void load()}>重试</button>
              </div>
            ) : filtered.length === 0 ? (
              <p className="py-8 text-center text-xs text-zinc-500">{files?.length ? '没有匹配的文件' : '这个库还没有文件。'}</p>
            ) : (
              <div className="space-y-1.5">
                {shown.map((file) => (
                  <div key={file.path} className="rounded-lg border border-[#28243c] bg-[#181628] px-3 py-2">
                    {renamePath === file.path ? (
                      <div className="flex items-center gap-2">
                        <Input
                          value={renameValue}
                          onChange={(event) => setRenameValue(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                              event.preventDefault();
                              saveRename();
                            }
                          }}
                          aria-label={`重命名 ${file.path}`}
                          className="h-8 border-[#322e4c] bg-[#0e0d18] text-xs"
                        />
                        <button type="button" disabled={!!busy} onClick={saveRename} className="rounded px-1.5 py-0.5 text-xs text-[#FF66AB] transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/15 hover:text-[#ff85bd] active:scale-95 disabled:opacity-40">保存</button>
                        <button type="button" disabled={!!busy} onClick={() => setRenamePath(null)} className="rounded px-1.5 py-0.5 text-xs text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-white/5 hover:text-zinc-200 active:scale-95 disabled:opacity-40">取消</button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs text-zinc-200">{file.name}</div>
                          <div className="truncate text-[10px] text-zinc-500" title={file.path}>
                            {file.path} · {file.format.toUpperCase()} · {formatBytes(file.size)} · {formatDuration(file.duration)}
                          </div>
                          <SoundSourceAttribution source={file.source} currentLibraryId={lib.id} onNavigate={() => onOpenChange(false)} />
                        </div>
                        <button type="button" disabled={!!busy} title="重命名 / 移动" aria-label={`重命名 ${file.name}`} onClick={() => { setRenamePath(file.path); setRenameValue(file.path); }} className="rounded-md p-1.5 text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/12 hover:text-[#FF66AB] active:scale-90 disabled:cursor-not-allowed disabled:opacity-40"><Pencil size={14} /></button>
                        <button type="button" disabled={!!busy} title="替换文件" aria-label={`替换 ${file.name}`} onClick={() => chooseReplace(file.path)} className="rounded-md p-1.5 text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/12 hover:text-[#FF66AB] active:scale-90 disabled:cursor-not-allowed disabled:opacity-40"><Upload size={14} /></button>
                        <button type="button" disabled={!!busy} title="删除文件" aria-label={`删除 ${file.name}`} onClick={() => remove(file.path)} className="rounded-md p-1.5 text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-red-500/15 hover:text-red-400 active:scale-90 disabled:cursor-not-allowed disabled:opacity-40"><Trash2 size={14} /></button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            {!loading && !error && hasMore && (
              <button
                type="button"
                onClick={() => setVisible((value) => value + 100)}
                className="mt-2 w-full rounded-md border border-[#28243c] py-2 text-xs text-zinc-400 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:border-[#FF66AB]/40 hover:bg-[#FF66AB]/8 hover:text-[#FF66AB] active:scale-[0.99]"
              >
                显示更多（已显示 {shown.length} / {filtered.length}）
              </button>
            )}
          </div>

          {busy && <div className="border-t border-[#28243c] px-5 py-2 text-xs text-zinc-400" role="status"><Loader2 size={13} className="mr-1 inline animate-spin" />{busy}…</div>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
