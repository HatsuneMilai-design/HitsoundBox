import { confirmDialog, promptDialog } from '@/components/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  GripVertical,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useStore } from '@/store';
import type { CommunityLibrary, SoundEntry } from '@/types';
import { formatBytes, formatDuration } from '@/lib/format';
import {
  ownerFileAddApi,
  ownerFileReplaceApi,
  ownerFilesOrganizeApi,
} from '@/lib/api';
import {
  applyDeleteFile,
  applyDeleteFolder,
  applyMoveFile,
  applyRenameFolder,
  applyRenameOrMoveFilePath,
  buildOrganizerFolderTree,
  collectFolderPaths,
  computeOrganizeManifestSha256,
  computeOrganizePayload,
  isInsideFolder,
  parentFolderOf,
  toOrganizerDraftFiles,
  validateCreateFolder,
  validateOrganizeBatchLimit,
  type OrganizerDraftFile,
  type OrganizerFolderNode,
} from '@/lib/libraryFolderOrganizer';
import SoundSourceAttribution from './SoundSourceAttribution';

const AUDIO_ACCEPT = '.wav,.ogg,.mp3,audio/*';
const MAX_BYTES = 32 * 1024 * 1024;
const DRAG_FILE_MIME = 'application/x-hsb-lib-file';

/** 库主文件与目录管理：支持多级文件夹新建/重命名/删除、拖拽整理与批量提交。 */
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
  const [draftFiles, setDraftFiles] = useState<OrganizerDraftFile<SoundEntry>[]>([]);
  const [customFolders, setCustomFolders] = useState<Set<string>>(() => new Set());
  const [selectedFolder, setSelectedFolder] = useState('');
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set(['']));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(100);
  const [busy, setBusy] = useState<string | null>(null);
  const [renamePath, setRenamePath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [dragFilePath, setDragFilePath] = useState<string | null>(null);
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);

  const openKey = `${open ? '1' : '0'}:${lib.id}`;
  const [prevOpenKey, setPrevOpenKey] = useState(openKey);
  if (prevOpenKey !== openKey) {
    setPrevOpenKey(openKey);
    if (open) {
      setFiles(null);
      setLoading(true);
      setError(null);
      setQuery('');
      setVisible(100);
      setRenamePath(null);
      setSelectedFolder('');
      setExpandedFolders(new Set(['']));
      setCustomFolders(new Set());
      setDraftFiles([]);
      setDragFilePath(null);
      setDragOverFolder(null);
    }
  }

  const replacePath = useRef<string | null>(null);
  const addInput = useRef<HTMLInputElement | null>(null);
  const replaceInput = useRef<HTMLInputElement | null>(null);
  const serial = useRef({ value: 0 });

  const syncFromLoaded = useCallback((next: SoundEntry[]) => {
    setFiles(next);
    const nextDraft = toOrganizerDraftFiles(next);
    setDraftFiles(nextDraft);
    setCustomFolders(new Set());
    setRenamePath(null);
    const topFolders = new Set<string>(['']);
    for (const item of nextDraft) {
      if (!item.folder) continue;
      const first = item.folder.split('/')[0];
      if (first) topFolders.add(first);
    }
    setExpandedFolders(topFolders);
  }, []);

  const load = useCallback(async () => {
    const counter = serial.current;
    const generation = ++counter.value;
    setLoading(true);
    setError(null);
    try {
      const next = await useStore.getState().refreshCommunityFiles(lib.id);
      if (generation === counter.value) syncFromLoaded(next);
    } catch (err) {
      if (generation === counter.value) setError(err instanceof Error ? err.message : '文件列表加载失败');
    } finally {
      if (generation === counter.value) setLoading(false);
    }
  }, [lib.id, syncFromLoaded]);

  useEffect(() => {
    if (!open) return;
    const counter = serial.current;
    const generation = ++counter.value;
    void useStore.getState().refreshCommunityFiles(lib.id)
      .then((next) => {
        if (generation === counter.value) {
          syncFromLoaded(next);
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
  }, [open, lib.id, syncFromLoaded]);

  const changed = async (): Promise<boolean> => {
    const counter = serial.current;
    const generation = ++counter.value;
    setLoading(true);
    try {
      const next = await useStore.getState().refreshCommunityFiles(lib.id);
      if (generation === counter.value) {
        syncFromLoaded(next);
        setError(null);
      }
      onChanged();
      return true;
    } catch (err) {
      if (generation === counter.value) {
        setError(err instanceof Error ? err.message : '文件列表刷新失败，请点击重试');
      }
      onChanged();
      return false;
    } finally {
      if (generation === counter.value) setLoading(false);
    }
  };

  const run = async (label: string, work: () => Promise<unknown>): Promise<{ ok: boolean; refreshed: boolean }> => {
    if (busy) return { ok: false, refreshed: false };
    setBusy(label);
    try {
      await work();
      const refreshed = await changed();
      return { ok: true, refreshed };
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `${label}失败`);
      return { ok: false, refreshed: false };
    } finally {
      setBusy(null);
    }
  };

  const organizePlan = useMemo(() => {
    if (files === null || loading || error) {
      return { moves: [] as Array<{ from: string; to: string }>, deletes: [] as string[], hasChanges: false };
    }
    return computeOrganizePayload(files, draftFiles);
  }, [files, loading, error, draftFiles]);
  const folderTree = useMemo(
    () => buildOrganizerFolderTree(draftFiles, customFolders),
    [draftFiles, customFolders],
  );
  const existingFolders = useMemo(
    () => collectFolderPaths(draftFiles, customFolders),
    [draftFiles, customFolders],
  );
  const activeFolder = selectedFolder && !existingFolders.has(selectedFolder) ? '' : selectedFolder;

  const chooseReplace = (originalPath: string) => {
    if (organizePlan.hasChanges) {
      toast.error('请先保存或还原目录调整后再替换文件');
      return;
    }
    replacePath.current = originalPath;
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
    void run('添加文件', () => ownerFileAddApi(lib.id, file, activeFolder));
  };

  const expandAncestors = (folderPath: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      next.add('');
      if (folderPath) {
        let acc = '';
        for (const seg of folderPath.split('/')) {
          if (!seg) continue;
          acc = acc ? `${acc}/${seg}` : seg;
          next.add(acc);
        }
      }
      return next;
    });
  };

  const createFolder = async (parentPath: string) => {
    const name = await promptDialog({
      title: '新建文件夹',
      description: parentPath ? `在「${parentPath}」下新建子文件夹` : '在根目录新建文件夹',
      placeholder: '输入文件夹名称（例如：Kick）',
      confirmLabel: '新建',
    });
    if (name === null) return;
    const res = validateCreateFolder(parentPath, name, existingFolders);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    setCustomFolders((prev) => {
      const next = new Set(prev);
      next.add(res.folderPath);
      return next;
    });
    expandAncestors(parentPath);
    setSelectedFolder(res.folderPath);
  };

  const renameFolder = async (folderPath: string, currentName: string) => {
    const nextName = await promptDialog({
      title: '重命名文件夹',
      description: `重命名文件夹「${folderPath}」（其下子文件夹与文件会同步迁移）`,
      defaultValue: currentName,
      placeholder: '输入新的文件夹名称',
      confirmLabel: '确定',
    });
    if (nextName === null) return;
    const res = applyRenameFolder(draftFiles, customFolders, folderPath, nextName);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    setDraftFiles(res.files);
    setCustomFolders(res.customFolders);
    setRenamePath(null);
    if (isInsideFolder(activeFolder, folderPath)) {
      setSelectedFolder(`${res.newFolderPath}${activeFolder.slice(folderPath.length)}`);
    }
    setExpandedFolders((prev) => {
      const next = new Set<string>();
      for (const p of prev) {
        if (isInsideFolder(p, folderPath)) {
          next.add(`${res.newFolderPath}${p.slice(folderPath.length)}`);
        } else {
          next.add(p);
        }
      }
      return next;
    });
  };

  const deleteFolder = async (node: OrganizerFolderNode) => {
    if (!node.path) return;
    if (node.totalCount > 0) {
      const ok = await confirmDialog({
        tone: 'danger',
        title: '删除文件夹',
        description: `确定删除文件夹「${node.path}」及其中的 ${node.totalCount} 个音效文件？\n将在点击「保存调整」后生效，历史批准版本保留。`,
        confirmLabel: '删除文件夹及文件',
      });
      if (!ok) return;
    }
    const res = applyDeleteFolder(draftFiles, customFolders, node.path);
    setDraftFiles(res.files);
    setCustomFolders(res.customFolders);
    if (renamePath && isInsideFolder(parentFolderOf(renamePath), node.path)) {
      setRenamePath(null);
    }
    if (isInsideFolder(activeFolder, node.path)) {
      setSelectedFolder(parentFolderOf(node.path));
    }
  };

  const moveFileToFolder = (fromPath: string, targetFolder: string) => {
    const res = applyMoveFile(draftFiles, fromPath, targetFolder);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    setDraftFiles(res.files);
    if (renamePath === fromPath) setRenamePath(null);
    expandAncestors(targetFolder);
  };

  const saveRename = () => {
    if (!renamePath) return;
    const res = applyRenameOrMoveFilePath(draftFiles, renamePath, renameValue);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    setDraftFiles(res.files);
    setRenamePath(null);
  };

  const removeFile = (path: string) => {
    setDraftFiles((prev) => applyDeleteFile(prev, path));
    if (renamePath === path) setRenamePath(null);
  };

  const resetDraft = () => {
    if (!files) return;
    syncFromLoaded(files);
  };

  const saveOrganize = async () => {
    if (!organizePlan.hasChanges || !files || loading || error) return;
    const expectedManifestSha256 = await computeOrganizeManifestSha256(files);
    const payload = {
      moves: organizePlan.moves,
      deletes: organizePlan.deletes,
      ...(expectedManifestSha256 ? { expectedManifestSha256 } : {}),
    };
    const limitCheck = validateOrganizeBatchLimit(payload);
    if (!limitCheck.ok) {
      toast.error(limitCheck.error);
      return;
    }
    const committedBaseline: SoundEntry[] = draftFiles.map((item) => ({
      ...item.source,
      path: item.path,
      name: item.name,
      category: item.folder,
    }));
    const { ok, refreshed } = await run('保存目录调整', async () => {
      await ownerFilesOrganizeApi(lib.id, payload);
      // 写入已成功时立即推进本地基线，避免后续刷新失败造成重复提交互换/误删。
      syncFromLoaded(committedBaseline);
    });
    if (ok) {
      if (refreshed) {
        toast.success('目录与文件调整已保存');
      } else {
        toast.warning('目录调整已保存，但列表刷新失败，请点击重试');
      }
    }
  };

  const confirming = useRef(false);
  const canLeave = async () => {
    if (busy || confirming.current) return false;
    if (!organizePlan.hasChanges) return true;
    const generation = serial.current.value;
    confirming.current = true;
    try {
      const confirmed = await confirmDialog({
        tone: 'danger',
        title: '放弃未保存的目录调整？',
        description: '当前还有尚未提交的目录或文件调整，关闭弹窗后更改不会生效。',
        confirmLabel: '放弃并关闭',
        cancelLabel: '继续整理',
      });
      return confirmed && generation === serial.current.value;
    } finally {
      confirming.current = false;
    }
  };
  const handleOpenChange = async (nextOpen: boolean) => {
    if (nextOpen || await canLeave()) onOpenChange(nextOpen);
  };

  const q = query.trim().toLowerCase();
  const filtered = draftFiles.filter((file) => {
    if (q) {
      return file.name.toLowerCase().includes(q) || file.path.toLowerCase().includes(q);
    }
    return file.folder === activeFolder;
  });
  const shown = filtered.slice(0, visible);
  const hasMore = visible < filtered.length;

  const toggleExpand = (folderPath: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const onFolderDragOver = (event: DragEvent, folderPath: string) => {
    if (busy) return;
    const hasCustom = event.dataTransfer.types.includes(DRAG_FILE_MIME) || dragFilePath !== null;
    if (!hasCustom) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dragOverFolder !== folderPath) setDragOverFolder(folderPath);
  };

  const onFolderDrop = (event: DragEvent, folderPath: string) => {
    event.preventDefault();
    setDragOverFolder(null);
    const from = event.dataTransfer.getData(DRAG_FILE_MIME) || dragFilePath;
    setDragFilePath(null);
    if (!from || busy) return;
    moveFileToFolder(from, folderPath);
  };

  const renderFolderNode = (node: OrganizerFolderNode, depth: number) => {
    const isRoot = node.path === '';
    const hasChildren = node.children.length > 0;
    const isExpanded = isRoot || expandedFolders.has(node.path);
    const isSelected = activeFolder === node.path && !q;
    const isDropTarget = dragOverFolder === node.path;

    return (
      <div key={node.path || '__root__'}>
        <div
          className={`group flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors cursor-pointer ${
            isDropTarget
              ? 'bg-[#FF66AB]/25 text-white ring-1 ring-[#FF66AB]'
              : isSelected
                ? 'bg-[#FF66AB]/15 text-white'
                : 'text-zinc-300 hover:bg-white/5 hover:text-white'
          }`}
          style={{ paddingLeft: `${depth * 14 + 6}px` }}
          onClick={() => {
            setSelectedFolder(node.path);
            setVisible(100);
          }}
          onDragOver={(e) => onFolderDragOver(e, node.path)}
          onDragLeave={() => {
            if (dragOverFolder === node.path) setDragOverFolder(null);
          }}
          onDrop={(e) => onFolderDrop(e, node.path)}
          data-testid={isRoot ? 'org-folder-root' : `org-folder-${node.path}`}
        >
          <button
            type="button"
            className={`grid h-4 w-4 shrink-0 place-items-center text-zinc-500 hover:text-zinc-200 ${hasChildren && !isRoot ? 'visible' : 'invisible'}`}
            aria-label={isExpanded ? `收起 ${node.name}` : `展开 ${node.name}`}
            onClick={(e) => {
              e.stopPropagation();
              if (!isRoot && hasChildren) toggleExpand(node.path);
            }}
          >
            {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
          {isExpanded ? (
            <FolderOpen size={14} className="shrink-0 text-[#FF66AB]" />
          ) : (
            <Folder size={14} className="shrink-0 text-zinc-400" />
          )}
          <span className="min-w-0 flex-1 truncate" title={node.path || '根目录'}>
            {node.name}
          </span>
          {!isRoot && node.totalCount === 0 ? (
            <span className="shrink-0 text-[10px] text-amber-400/80" title="空文件夹需拖入至少 1 个音效文件并保存才会保留">
              空
            </span>
          ) : (
            <span className="shrink-0 text-[10px] text-zinc-500 tabular-nums">
              {node.totalCount}
            </span>
          )}
          <div className="flex shrink-0 items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              disabled={!!busy}
              title="新建子文件夹"
              aria-label={`在 ${node.name} 新建子文件夹`}
              onClick={(e) => {
                e.stopPropagation();
                void createFolder(node.path);
              }}
              className="rounded p-0.5 text-zinc-400 hover:bg-[#FF66AB]/20 hover:text-[#FF66AB] disabled:opacity-40"
            >
              <FolderPlus size={12} />
            </button>
            {!isRoot && (
              <>
                <button
                  type="button"
                  disabled={!!busy}
                  title="重命名文件夹"
                  aria-label={`重命名文件夹 ${node.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void renameFolder(node.path, node.name);
                  }}
                  className="rounded p-0.5 text-zinc-400 hover:bg-[#FF66AB]/20 hover:text-[#FF66AB] disabled:opacity-40"
                >
                  <Pencil size={12} />
                </button>
                <button
                  type="button"
                  disabled={!!busy}
                  title="删除文件夹"
                  aria-label={`删除文件夹 ${node.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void deleteFolder(node);
                  }}
                  className="rounded p-0.5 text-zinc-400 hover:bg-red-500/20 hover:text-red-400 disabled:opacity-40"
                >
                  <Trash2 size={12} />
                </button>
              </>
            )}
          </div>
        </div>
        {isExpanded && node.children.map((child) => renderFolderNode(child, depth + 1))}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[88dvh] max-w-4xl border-[#322e4c] bg-[#12111f] p-0 text-zinc-200">
        <div className="flex max-h-[88dvh] flex-col">
          <DialogHeader className="border-b border-[#28243c] px-5 py-4">
            <DialogTitle className="text-base">文件与目录管理 · {lib.library_name}</DialogTitle>
            <DialogDescription className="text-xs text-zinc-500">
              在左侧新建/重命名/删除文件夹，将右侧音效文件拖拽到任意文件夹目录即可调整归属；完成后点击底部「保存调整」一次性提交生效，历史批准版本保留。
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center gap-2 border-b border-[#28243c] px-5 py-3">
            <div className="relative min-w-[200px] flex-1">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
              <Input
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setVisible(100);
                }}
                placeholder="全局搜索文件名或路径（清空后按左侧目录浏览）"
                aria-label="搜索库内文件"
                className="h-8 border-[#322e4c] bg-[#0e0d18] pl-8 text-xs"
              />
            </div>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => void createFolder(activeFolder)}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#3c375b] px-3 text-xs text-zinc-300 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:border-[#FF66AB]/50 hover:bg-[#FF66AB]/10 hover:text-white active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <FolderPlus size={14} /> 新建文件夹
            </button>
            <button
              type="button"
              disabled={!!busy || organizePlan.hasChanges}
              title={organizePlan.hasChanges ? '请先保存或还原目录调整后再上传新文件' : `上传音效到${activeFolder ? `「${activeFolder}」` : '根目录'}`}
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

          <div className="grid min-h-[320px] flex-1 grid-cols-1 overflow-hidden md:grid-cols-[240px_minmax(0,1fr)]">
            <aside className="flex min-h-0 flex-col border-b border-[#28243c] bg-[#0f0e1a] p-3 md:border-r md:border-b-0">
              <div className="mb-2 flex items-center justify-between px-1 text-[11px] font-medium text-zinc-400">
                <span>目录结构</span>
                <span className="text-[10px] text-zinc-500">空目录需放文件才保存</span>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto space-y-0.5 pr-1">
                {loading ? (
                  <div className="flex items-center gap-2 px-2 py-4 text-xs text-zinc-500">
                    <Loader2 size={13} className="animate-spin" /> 加载目录…
                  </div>
                ) : (
                  renderFolderNode(folderTree, 0)
                )}
              </div>
            </aside>

            <div className="flex min-h-0 flex-col overflow-hidden">
              <div className="flex items-center justify-between border-b border-[#28243c]/80 px-4 py-2 text-[11px] text-zinc-400">
                <span className="truncate">
                  {q ? `搜索「${query.trim()}」` : `当前目录：${activeFolder || '根目录'}`}
                </span>
                <span className="shrink-0 tabular-nums text-zinc-500">
                  {filtered.length} 个文件
                </span>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                {loading ? (
                  <div className="flex items-center gap-2 py-8 text-xs text-zinc-500"><Loader2 size={14} className="animate-spin" /> 正在读取文件…</div>
                ) : error ? (
                  <div className="rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-300">
                    {error} <button type="button" className="underline transition-opacity cursor-pointer hover:opacity-80 active:opacity-65" onClick={() => void load()}>重试</button>
                  </div>
                ) : filtered.length === 0 ? (
                  <p className="py-10 text-center text-xs text-zinc-500">
                    {q ? '没有匹配的文件' : draftFiles.length ? '当前目录暂无音效文件，可从其他目录拖拽文件到左侧该文件夹。' : '这个库还没有文件。'}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {shown.map((file) => {
                      const moved = file.path !== file.originalPath;
                      return (
                        <div
                          key={file.originalPath}
                          draggable={!busy && renamePath !== file.path}
                          onDragStart={(e) => {
                            setDragFilePath(file.path);
                            e.dataTransfer.setData(DRAG_FILE_MIME, file.path);
                            e.dataTransfer.setData('text/plain', file.name);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragEnd={() => {
                            setDragFilePath(null);
                            setDragOverFolder(null);
                          }}
                          className={`rounded-lg border px-3 py-2 transition-colors ${
                            moved
                              ? 'border-[#FF66AB]/45 bg-[#22192d]'
                              : 'border-[#28243c] bg-[#181628]'
                          } ${!busy && renamePath !== file.path ? 'cursor-grab active:cursor-grabbing' : ''}`}
                        >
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
                              <button type="button" disabled={!!busy} onClick={saveRename} className="rounded px-1.5 py-0.5 text-xs text-[#FF66AB] transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/15 hover:text-[#ff85bd] active:scale-95 disabled:opacity-40">确定</button>
                              <button type="button" disabled={!!busy} onClick={() => setRenamePath(null)} className="rounded px-1.5 py-0.5 text-xs text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-white/5 hover:text-zinc-200 active:scale-95 disabled:opacity-40">取消</button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <span className="shrink-0 text-zinc-600" title="拖动到左侧文件夹以移动">
                                <GripVertical size={14} />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-xs text-zinc-200">{file.name}</span>
                                  {moved && (
                                    <span className="shrink-0 rounded bg-[#FF66AB]/15 px-1.5 py-0.5 text-[10px] text-[#FF66AB]">
                                      待保存
                                    </span>
                                  )}
                                </div>
                                <div className="truncate text-[10px] text-zinc-500" title={file.path}>
                                  {file.path} · {file.source.format.toUpperCase()} · {formatBytes(file.source.size)} · {formatDuration(file.source.duration)}
                                </div>
                                <SoundSourceAttribution source={file.source.source} currentLibraryId={lib.id} beforeNavigate={canLeave} onNavigate={() => onOpenChange(false)} />
                              </div>
                              <button type="button" disabled={!!busy} title="重命名 / 修改路径" aria-label={`重命名 ${file.name}`} onClick={() => { setRenamePath(file.path); setRenameValue(file.path); }} className="rounded-md p-1.5 text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/12 hover:text-[#FF66AB] active:scale-90 disabled:cursor-not-allowed disabled:opacity-40"><Pencil size={14} /></button>
                              <button type="button" disabled={!!busy || organizePlan.hasChanges} title={organizePlan.hasChanges ? '请先保存或还原目录调整' : '替换文件'} aria-label={`替换 ${file.name}`} onClick={() => chooseReplace(file.originalPath)} className="rounded-md p-1.5 text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-[#FF66AB]/12 hover:text-[#FF66AB] active:scale-90 disabled:cursor-not-allowed disabled:opacity-40"><Upload size={14} /></button>
                              <button type="button" disabled={!!busy} title="删除文件" aria-label={`删除 ${file.name}`} onClick={() => removeFile(file.path)} className="rounded-md p-1.5 text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:bg-red-500/15 hover:text-red-400 active:scale-90 disabled:cursor-not-allowed disabled:opacity-40"><Trash2 size={14} /></button>
                            </div>
                          )}
                        </div>
                      );
                    })}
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
            </div>
          </div>

          {(organizePlan.hasChanges || busy) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#28243c] bg-[#161425] px-5 py-3 text-xs">
              <div className="text-zinc-300" role="status">
                {busy ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 size={13} className="animate-spin text-[#FF66AB]" />
                    {busy}…
                  </span>
                ) : (
                  <span>
                    待保存调整：
                    {organizePlan.moves.length > 0 && ` 移动/重命名 ${organizePlan.moves.length} 个文件`}
                    {organizePlan.moves.length > 0 && organizePlan.deletes.length > 0 && '，'}
                    {organizePlan.deletes.length > 0 && ` 删除 ${organizePlan.deletes.length} 个文件`}
                  </span>
                )}
              </div>
              {organizePlan.hasChanges && (
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={!!busy || loading || files === null || !!error}
                    onClick={resetDraft}
                    className="h-8 gap-1.5 text-xs text-zinc-400 hover:text-white"
                  >
                    <RotateCcw size={13} /> 还原更改
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!!busy || loading || files === null || !!error}
                    onClick={() => void saveOrganize()}
                    className="h-8 gap-1.5 bg-[#FF66AB] text-xs font-medium text-[var(--hsb-on-accent,#2a0f1f)] hover:bg-[#ff7fb6]"
                  >
                    <Save size={13} /> 保存调整
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
