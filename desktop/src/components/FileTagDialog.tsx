import { useEffect, useRef, useState } from 'react';
import { Plus, Tag, X } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { addFileTagApi, removeFileTagApi } from '@/lib/api';

/** 文件级标签编辑：只有库主 / 管理员入口会打开它。 */
export default function FileTagDialog({
  libraryId,
  path,
  filename,
  tags,
  open,
  onOpenChange,
  onTags,
}: {
  libraryId: number;
  path: string;
  filename: string;
  tags: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onTags: (tags: string[]) => void;
}) {
  const [current, setCurrent] = useState(tags);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const fileKey = `${libraryId}:${path}`;
  const syncKey = `${open ? '1' : '0'}:${fileKey}`;
  const [prevSync, setPrevSync] = useState({ syncKey, tags });
  if (prevSync.syncKey !== syncKey || prevSync.tags !== tags) {
    const fileChanged = prevSync.syncKey !== syncKey;
    setPrevSync({ syncKey, tags });
    setCurrent(tags);
    if (fileChanged) setValue('');
  }
  const activeKeyRef = useRef(fileKey);
  const mountedRef = useRef(true);
  useEffect(() => {
    activeKeyRef.current = fileKey;
  }, [fileKey]);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const add = async () => {
    const tag = value.trim().toLowerCase();
    if (!tag || busy) return;
    if (tag.length > 24) {
      toast.error('标签最多 24 个字符');
      return;
    }
    const reqKey = fileKey;
    setBusy(true);
    try {
      const result = await addFileTagApi(libraryId, path, tag);
      if (!mountedRef.current || activeKeyRef.current !== reqKey) return;
      setCurrent(result.tags);
      onTags(result.tags);
      setValue('');
    } catch (err) {
      if (mountedRef.current && activeKeyRef.current === reqKey) {
        toast.error(err instanceof Error ? err.message : '添加标签失败');
      }
    } finally {
      if (mountedRef.current && activeKeyRef.current === reqKey) setBusy(false);
    }
  };

  const remove = async (tag: string) => {
    if (busy) return;
    const reqKey = fileKey;
    setBusy(true);
    try {
      const result = await removeFileTagApi(libraryId, path, tag);
      if (!mountedRef.current || activeKeyRef.current !== reqKey) return;
      setCurrent(result.tags);
      onTags(result.tags);
    } catch (err) {
      if (mountedRef.current && activeKeyRef.current === reqKey) {
        toast.error(err instanceof Error ? err.message : '删除标签失败');
      }
    } finally {
      if (mountedRef.current && activeKeyRef.current === reqKey) setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md border-[#322e4c] bg-[#12111f] text-zinc-200">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Tag size={16} className="text-[#FF66AB]" /> 文件标签
          </DialogTitle>
          <DialogDescription className="truncate text-xs text-zinc-500" title={path}>
            {filename}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-8">
          {current.length === 0 ? (
            <p className="text-xs text-zinc-500">还没有标签。标签会出现在搜索结果里，也会参与搜索。</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {current.map((tag) => (
                <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-[#FF66AB]/10 px-2 py-1 text-[11px] text-[#ff9cc8]">
                  {tag}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void remove(tag)}
                    className="rounded-full text-[#d892b0] hover:text-white disabled:opacity-40"
                    aria-label={`删除标签 ${tag}`}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Input
            value={value}
            maxLength={24}
            placeholder="输入标签，回车添加"
            aria-label="新标签"
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault();
                void add();
              }
            }}
            className="h-8 border-[#322e4c] bg-[#0e0d18] text-xs"
          />
          <button
            type="button"
            disabled={busy || !value.trim()}
            onClick={() => void add()}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-[#FF66AB] px-3 text-xs font-medium text-[var(--hsb-on-accent,#2a0f1f)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Plus size={13} /> 添加
          </button>
        </div>
        <p className="text-[10px] text-zinc-600">1–24 个字符，每个文件最多 20 个标签。</p>
      </DialogContent>
    </Dialog>
  );
}
