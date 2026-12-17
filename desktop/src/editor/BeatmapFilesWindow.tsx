import { HsbCheckbox, HsbSlider } from '@/components/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  FileCode2,
  FileText,
  FolderPlus,
  Image as ImageIcon,
  LayoutGrid,
  LayoutList,
  Lock,
  Music,
  Pause,
  Play,
  RefreshCw,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { claimAudition, releaseAudition } from '../lib/audio/auditionGate';
import { transcodeUnsupportedWavBlob } from '../lib/audio/wavFallback';
import { usePresence } from '../lib/usePresence';
import { EDITOR_MODAL_ATTR, useModalEscape } from './editorModal';
import {
  buildBatchDeleteConfirmMessage,
  filterBeatmapFileItems,
  formatFileBytes,
  isPreviewableImageFilename,
  MAX_BATCH_ADD_FILES,
  resolveBeatmapFileSelectionToggle,
  type BeatmapFileCategory,
  type BeatmapFileItem,
} from './persistence/beatmapFiles';
import './BeatmapFilesWindow.css';

export interface BeatmapFilesWindowProps {
  open: boolean;
  readOnly: boolean;
  items: readonly BeatmapFileItem[];
  loading?: boolean;
  onClose: () => void;
  onPauseEditorTrack: () => void;
  onSwitchDifficulty: (difficultyId: string) => void | Promise<void>;
  onAddFiles: (files: File[]) => Promise<{ added: number; skipped: string[]; error?: string }>;
  onReplaceMainAudio: (file: File) => Promise<{ ok: true } | { ok: false; error: string }>;
  onSetBackground: (item: BeatmapFileItem) => Promise<{ ok: true } | { ok: false; error: string }>;
  onDeleteItem: (item: BeatmapFileItem) => Promise<{ ok: true } | { ok: false; error: string }>;
}

const CATEGORIES: { id: BeatmapFileCategory; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'beatmap', label: '谱面' },
  { id: 'audio', label: '音频' },
  { id: 'image', label: '图片' },
  { id: 'sample', label: '音效' },
  { id: 'other', label: '其他' },
];

const MIN_WIDTH = 500;
const MIN_HEIGHT = 360;

function clampRect(rect: { x: number; y: number; w: number; h: number }) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const maxW = Math.max(MIN_WIDTH, vw - 24);
  const maxH = Math.max(MIN_HEIGHT, vh - 24);
  const w = Math.min(Math.max(MIN_WIDTH, rect.w), maxW);
  const h = Math.min(Math.max(MIN_HEIGHT, rect.h), maxH);
  const x = Math.min(Math.max(12, rect.x), Math.max(12, vw - w - 12));
  const y = Math.min(Math.max(12, rect.y), Math.max(12, vh - h - 12));
  return { x, y, w, h };
}

function defaultRect() {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const w = Math.min(760, Math.max(MIN_WIDTH, vw - 64));
  const h = Math.min(540, Math.max(MIN_HEIGHT, vh - 96));
  return clampRect({
    x: Math.round((vw - w) / 2),
    y: Math.round((vh - h) / 2),
    w,
    h,
  });
}

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function BlobImage({ blob, alt, className }: { blob: Blob; alt: string; className?: string }) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    const el = imgRef.current;
    if (el) el.src = url;
    return () => {
      if (el) el.removeAttribute('src');
      URL.revokeObjectURL(url);
    };
  }, [blob]);
  return <img ref={imgRef} alt={alt} className={className} decoding="async" />;
}

function FileTypeIcon({ item }: { item: BeatmapFileItem }) {
  if (item.kind === 'osu') return <FileCode2 size={18} />;
  if (item.kind === 'audio-track') return <Music size={18} />;
  if (item.category === 'image') return <ImageIcon size={18} />;
  if (item.category === 'sample' || item.category === 'audio') return <AudioLines size={18} />;
  return <FileText size={18} />;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function kindLabel(item: BeatmapFileItem): string {
  switch (item.kind) {
    case 'osu':
      return item.isCurrentDifficulty ? '当前难度' : '谱面难度';
    case 'audio-track':
      return '主音轨';
    case 'background':
      return item.isCurrentBackground ? '当前背景' : '背景图';
    case 'sample':
      return item.isReferenced ? '音效（已引用）' : '音效（未引用）';
    case 'extra':
      return item.category === 'image' ? '图谱图片' : item.category === 'audio' ? '附加音频' : '附加文件';
  }
}

export function BeatmapFilesWindow(props: BeatmapFilesWindowProps) {
  const presence = usePresence(props.open);
  const [rect, setRect] = useState(defaultRect);
  const [category, setCategory] = useState<BeatmapFileCategory>('all');
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [draggingOver, setDraggingOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; isError: boolean } | null>(null);
  const [prevOpen, setPrevOpen] = useState(props.open);
  const [confirmTargetIds, setConfirmTargetIds] = useState<string[] | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [lightboxId, setLightboxId] = useState<string | null>(null);

  if (prevOpen !== props.open) {
    setPrevOpen(props.open);
    if (!props.open) {
      setSelectedIds(new Set());
      setAnchorId(null);
      setConfirmTargetIds(null);
    }
  }

  const [activeAudioId, setActiveAudioId] = useState<string | null>(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioCurrentSec, setAudioCurrentSec] = useState(0);
  const [audioDurationSec, setAudioDurationSec] = useState(0);

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const audioPlayTokenRef = useRef(0);
  const addInputRef = useRef<HTMLInputElement | null>(null);
  const replaceAudioInputRef = useRef<HTMLInputElement | null>(null);
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const shiftSelectRef = useRef(false);
  const dragDepthRef = useRef(0);
  const activePointerCleanupRef = useRef<(() => void) | null>(null);

  const filteredItems = useMemo(
    () => filterBeatmapFileItems(props.items, category, query),
    [props.items, category, query],
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<BeatmapFileCategory, number> = {
      all: props.items.length,
      beatmap: 0,
      audio: 0,
      image: 0,
      sample: 0,
      other: 0,
    };
    for (const item of props.items) counts[item.category] += 1;
    return counts;
  }, [props.items]);

  const activeAudioItem = useMemo(
    () => (activeAudioId ? props.items.find((i) => i.id === activeAudioId && i.canPreviewAudio && i.blob) ?? null : null),
    [activeAudioId, props.items],
  );

  const lightboxItem = useMemo(
    () =>
      lightboxId
        ? props.items.find(
            (i) => i.id === lightboxId && i.canPreviewImage && i.blob && isPreviewableImageFilename(i.filename),
          ) ?? null
        : null,
    [lightboxId, props.items],
  );

  const activeConfirmTargets = useMemo(() => {
    if (!confirmTargetIds || confirmTargetIds.length === 0) return [];
    const wanted = new Set(confirmTargetIds);
    return props.items.filter((item) => wanted.has(item.id) && !item.isProtected);
  }, [confirmTargetIds, props.items]);

  const deletableIdSet = useMemo(
    () => new Set(props.items.filter((i) => !i.isProtected).map((i) => i.id)),
    [props.items],
  );

  const deletableFilteredItems = useMemo(
    () => filteredItems.filter((item) => !item.isProtected),
    [filteredItems],
  );

  const activeSelectedIds = useMemo(() => {
    if (props.readOnly) return new Set<string>();
    const next = new Set<string>();
    for (const id of selectedIds) {
      if (deletableIdSet.has(id)) next.add(id);
    }
    return next;
  }, [deletableIdSet, props.readOnly, selectedIds]);

  const selectedItems = useMemo(
    () => props.items.filter((item) => !item.isProtected && activeSelectedIds.has(item.id)),
    [activeSelectedIds, props.items],
  );

  const selectedVisibleCount = useMemo(
    () => deletableFilteredItems.reduce((acc, item) => acc + (activeSelectedIds.has(item.id) ? 1 : 0), 0),
    [activeSelectedIds, deletableFilteredItems],
  );

  const allVisibleSelected = deletableFilteredItems.length > 0 && selectedVisibleCount === deletableFilteredItems.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const stopAudioPreview = useCallback(() => {
    audioPlayTokenRef.current += 1;
    const el = audioElRef.current;
    if (el) {
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    releaseAudition('beatmap-preview');
    setActiveAudioId(null);
    setAudioPlaying(false);
    setAudioCurrentSec(0);
    setAudioDurationSec(0);
  }, []);

  useEffect(() => {
    if (!props.open || (activeAudioId && !activeAudioItem)) {
      audioPlayTokenRef.current += 1;
      const el = audioElRef.current;
      if (el) {
        el.pause();
        el.removeAttribute('src');
      }
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
      releaseAudition('beatmap-preview');
    }
  }, [props.open, activeAudioId, activeAudioItem]);

  useEffect(() => {
    const el = audioElRef.current;
    return () => {
      audioPlayTokenRef.current += 1;
      if (el) {
        el.pause();
        el.removeAttribute('src');
      }
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
      releaseAudition('beatmap-preview');
    };
  }, [presence.value]);

  useEffect(() => {
    const onResize = () => setRect((prev) => clampRect(prev));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => () => activePointerCleanupRef.current?.(), []);

  useModalEscape(Boolean(lightboxItem) && presence.state !== 'closed', () => setLightboxId(null));

  const playOrToggleAudio = useCallback(
    (item: BeatmapFileItem) => {
      if (!item.blob || !item.canPreviewAudio) return;
      const el = audioElRef.current;
      if (!el) return;

      if (activeAudioId === item.id && audioUrlRef.current) {
        audioPlayTokenRef.current += 1;
        if (el.paused) {
          props.onPauseEditorTrack();
          claimAudition('beatmap-preview', stopAudioPreview);
          void el.play().catch(() => {
            setNotice({ text: `无法播放「${item.filename}」`, isError: true });
          });
        } else {
          el.pause();
          releaseAudition('beatmap-preview');
        }
        return;
      }

      const token = ++audioPlayTokenRef.current;
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
      props.onPauseEditorTrack();
      claimAudition('beatmap-preview', stopAudioPreview);
      const url = URL.createObjectURL(item.blob);
      audioUrlRef.current = url;
      el.src = url;
      el.currentTime = 0;
      setActiveAudioId(item.id);
      setAudioCurrentSec(0);
      setAudioDurationSec(0);
      void el.play().catch(async () => {
        if (audioPlayTokenRef.current !== token || !item.blob) return;
        const transcoded = await transcodeUnsupportedWavBlob(item.blob).catch(() => null);
        if (audioPlayTokenRef.current !== token) return;
        if (!transcoded) {
          setNotice({ text: `无法解码播放「${item.filename}」`, isError: true });
          stopAudioPreview();
          return;
        }
        const currentEl = audioElRef.current;
        if (!currentEl) {
          stopAudioPreview();
          return;
        }
        if (audioUrlRef.current) {
          URL.revokeObjectURL(audioUrlRef.current);
          audioUrlRef.current = null;
        }
        const fallbackUrl = URL.createObjectURL(transcoded);
        audioUrlRef.current = fallbackUrl;
        currentEl.src = fallbackUrl;
        currentEl.currentTime = 0;
        try {
          await currentEl.play();
        } catch {
          if (audioPlayTokenRef.current !== token) return;
          setNotice({ text: `无法解码播放「${item.filename}」`, isError: true });
          stopAudioPreview();
        }
      });
    },
    [activeAudioId, props, stopAudioPreview],
  );

  const startDragMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest('button')) return;
      e.preventDefault();
      activePointerCleanupRef.current?.();
      const startX = e.clientX;
      const startY = e.clientY;
      const origin = rect;
      const onMove = (ev: PointerEvent) => {
        setRect(
          clampRect({
            ...origin,
            x: origin.x + (ev.clientX - startX),
            y: origin.y + (ev.clientY - startY),
          }),
        );
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        if (activePointerCleanupRef.current === cleanup) {
          activePointerCleanupRef.current = null;
        }
      };
      activePointerCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    [rect],
  );

  const startResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      activePointerCleanupRef.current?.();
      const startX = e.clientX;
      const startY = e.clientY;
      const origin = rect;
      const onMove = (ev: PointerEvent) => {
        setRect(
          clampRect({
            x: origin.x,
            y: origin.y,
            w: origin.w + (ev.clientX - startX),
            h: origin.h + (ev.clientY - startY),
          }),
        );
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        if (activePointerCleanupRef.current === cleanup) {
          activePointerCleanupRef.current = null;
        }
      };
      activePointerCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    [rect],
  );

  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      if (props.readOnly || busy || files.length === 0) return;
      if (files.length > MAX_BATCH_ADD_FILES) {
        setNotice({
          text: `一次最多添加 ${MAX_BATCH_ADD_FILES} 个文件（当前选择了 ${files.length} 个）`,
          isError: true,
        });
        return;
      }
      setBusy(true);
      setNotice(null);
      try {
        const res = await props.onAddFiles(files);
        if (res.error) {
          setNotice({ text: res.error, isError: true });
        } else if (res.skipped.length > 0) {
          setNotice({
            text: `已添加 ${res.added} 个文件，跳过 ${res.skipped.length} 个：${res.skipped.slice(0, 2).join('；')}`,
            isError: res.added === 0,
          });
        } else {
          setNotice({ text: `已添加 ${res.added} 个文件`, isError: false });
        }
      } finally {
        setBusy(false);
      }
    },
    [busy, props],
  );

  const handleReplaceAudioFile = useCallback(
    async (file: File | undefined) => {
      if (!file || props.readOnly || busy) return;
      setBusy(true);
      setNotice(null);
      try {
        const res = await props.onReplaceMainAudio(file);
        if (!res.ok) {
          setNotice({ text: res.error, isError: true });
        } else {
          setNotice({ text: `已更换主音轨为「${file.name}」`, isError: false });
        }
      } finally {
        setBusy(false);
      }
    },
    [busy, props],
  );

  const handleToggleSelect = useCallback(
    (id: string, shiftKey: boolean) => {
      if (props.readOnly || busy) return;
      const deletableIds = deletableFilteredItems.map((i) => i.id);
      const next = resolveBeatmapFileSelectionToggle(deletableIds, activeSelectedIds, anchorId, id, shiftKey);
      setSelectedIds(next.selected);
      setAnchorId(next.anchorId);
    },
    [activeSelectedIds, anchorId, busy, deletableFilteredItems, props.readOnly],
  );

  const handleToggleSelectAllVisible = useCallback(() => {
    if (props.readOnly || busy) return;
    if (deletableFilteredItems.length === 0) return;
    setSelectedIds((prev) => {
      const next = new Set<string>();
      for (const id of prev) {
        if (deletableIdSet.has(id)) next.add(id);
      }
      if (allVisibleSelected) {
        for (const item of deletableFilteredItems) next.delete(item.id);
      } else {
        for (const item of deletableFilteredItems) next.add(item.id);
      }
      return next;
    });
    setAnchorId(deletableFilteredItems[0]?.id ?? null);
  }, [allVisibleSelected, busy, deletableFilteredItems, deletableIdSet, props.readOnly]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setAnchorId(null);
  }, []);

  const handleConfirmDelete = useCallback(async () => {
    if (activeConfirmTargets.length === 0 || props.readOnly || busy) return;
    const targets = activeConfirmTargets;
    const targetIds = new Set(targets.map((t) => t.id));
    if (activeAudioId && targetIds.has(activeAudioId)) stopAudioPreview();
    if (lightboxId && targetIds.has(lightboxId)) setLightboxId(null);
    setBusy(true);
    setNotice(null);
    const removedIds = new Set<string>();
    const errors: string[] = [];
    try {
      for (const target of targets) {
        const res = await props.onDeleteItem(target);
        if (res.ok) {
          removedIds.add(target.id);
        } else {
          errors.push(`「${target.filename}」：${res.error}`);
        }
      }
      if (removedIds.size > 0) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of removedIds) next.delete(id);
          return next;
        });
      }
      if (targets.length === 1) {
        if (errors.length === 0) {
          setNotice({ text: `已移除「${targets[0].filename}」`, isError: false });
        } else {
          setNotice({ text: errors[0].replace(/^「[^」]+」：/, ''), isError: true });
        }
      } else if (errors.length === 0) {
        setNotice({ text: `已批量移除 ${removedIds.size} 个文件`, isError: false });
      } else if (removedIds.size > 0) {
        setNotice({
          text: `已移除 ${removedIds.size} 个文件，${errors.length} 个失败（${errors[0]}）`,
          isError: true,
        });
      } else {
        setNotice({ text: `批量删除失败：${errors[0]}`, isError: true });
      }
    } finally {
      setConfirmTargetIds(null);
      setBusy(false);
    }
  }, [activeAudioId, activeConfirmTargets, busy, lightboxId, props, stopAudioPreview]);

  const handleSetBg = useCallback(
    async (item: BeatmapFileItem) => {
      if (props.readOnly || busy) return;
      setBusy(true);
      setNotice(null);
      try {
        const res = await props.onSetBackground(item);
        if (!res.ok) {
          setNotice({ text: res.error, isError: true });
        } else {
          setNotice({ text: `已将「${item.filename}」设为当前难度背景`, isError: false });
        }
      } finally {
        setBusy(false);
      }
    },
    [busy, props],
  );

  if (!presence.value) return null;

  return (
    <>
      <section
        tabIndex={-1}
        className={`hsb-files-window${presence.state === 'closed' ? ' is-exiting' : ''}`}
        style={{
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
        }}
        role="region"
        aria-label="当前图谱文件"
        onKeyDown={(e) => {
          if (props.readOnly || lightboxItem || isEditableTarget(e.target)) return;
          if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
            if (deletableFilteredItems.length > 0) {
              e.preventDefault();
              e.stopPropagation();
              setSelectedIds((prev) => {
                const next = new Set<string>();
                for (const id of prev) {
                  if (deletableIdSet.has(id)) next.add(id);
                }
                for (const item of deletableFilteredItems) next.add(item.id);
                return next;
              });
              setAnchorId(deletableFilteredItems[0]?.id ?? null);
            }
            return;
          }
          if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Delete') {
            if (selectedItems.length > 0 && !busy && activeConfirmTargets.length === 0) {
              e.preventDefault();
              e.stopPropagation();
              setConfirmTargetIds(selectedItems.map((i) => i.id));
            }
          }
        }}
        onDragEnter={(e) => {
          if (props.readOnly) return;
          e.preventDefault();
          dragDepthRef.current += 1;
          setDraggingOver(true);
        }}
        onDragOver={(e) => {
          if (props.readOnly) return;
          e.preventDefault();
        }}
        onDragLeave={() => {
          if (props.readOnly) return;
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setDraggingOver(false);
        }}
        onDrop={(e) => {
          if (props.readOnly) return;
          e.preventDefault();
          dragDepthRef.current = 0;
          setDraggingOver(false);
          const dropped = Array.from(e.dataTransfer.files ?? []);
          if (dropped.length > 0) void handleUploadFiles(dropped);
        }}
      >
        <audio
          ref={audioElRef}
          onPlay={() => setAudioPlaying(true)}
          onPause={() => setAudioPlaying(false)}
          onTimeUpdate={(e) => setAudioCurrentSec(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            setAudioDurationSec(Number.isFinite(d) ? d : 0);
          }}
          onEnded={() => {
            setAudioPlaying(false);
            setAudioCurrentSec(0);
            releaseAudition('beatmap-preview');
          }}
        />

        <input
          ref={addInputRef}
          type="file"
          multiple
          hidden
          accept=".wav,.ogg,.mp3,.flac,.jpg,.jpeg,.png,.webp,.bmp,.gif,.osb,.txt"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length > 0) void handleUploadFiles(files);
          }}
        />
        <input
          ref={replaceAudioInputRef}
          type="file"
          hidden
          accept=".wav,.ogg,.mp3,.flac"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            void handleReplaceAudioFile(file);
          }}
        />

        <header className="hsb-files-head" onPointerDown={startDragMove}>
          <div className="hsb-files-title-wrap">
            <h3>当前图谱文件</h3>
            {props.readOnly && <span className="hsb-files-readonly-pill">实时房间只读</span>}
          </div>
          <div className="hsb-files-head-actions">
            {!props.readOnly && (
              <>
                <button
                  type="button"
                  className="hsb-files-btn is-primary"
                  disabled={busy}
                  onClick={() => addInputRef.current?.click()}
                >
                  <FolderPlus size={13} />
                  添加文件
                </button>
                <button
                  type="button"
                  className="hsb-files-btn"
                  disabled={busy}
                  onClick={() => replaceAudioInputRef.current?.click()}
                >
                  <RefreshCw size={12} />
                  替换主音轨
                </button>
              </>
            )}
            <button
              type="button"
              className="hsb-files-icon-btn"
              aria-label="关闭窗口"
              onClick={() => {
                stopAudioPreview();
                props.onClose();
              }}
            >
              <X size={15} />
            </button>
          </div>
        </header>

        <div className="hsb-files-toolbar">
          <div className="hsb-files-cats" role="tablist" aria-label="文件分类筛选">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={category === cat.id}
                className="hsb-files-cat"
                onClick={() => setCategory(cat.id)}
              >
                <span>{cat.label}</span>
                <span>({categoryCounts[cat.id]})</span>
              </button>
            ))}
          </div>
          <div className="hsb-files-tools-right">
            <div className="hsb-files-search">
              <Search size={13} />
              <input
                type="text"
                value={query}
                placeholder="搜索文件名…"
                aria-label="搜索图谱文件名"
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="hsb-files-search-clear"
                  aria-label="清除搜索"
                  onClick={() => setQuery('')}
                >
                  <X size={12} />
                </button>
              )}
            </div>
            <button
              type="button"
              className="hsb-files-icon-btn"
              aria-pressed={viewMode === 'list'}
              aria-label="列表视图"
              title="列表视图"
              onClick={() => setViewMode('list')}
            >
              <LayoutList size={14} />
            </button>
            <button
              type="button"
              className="hsb-files-icon-btn"
              aria-pressed={viewMode === 'grid'}
              aria-label="网格缩略图视图"
              title="网格缩略图视图"
              onClick={() => setViewMode('grid')}
            >
              <LayoutGrid size={14} />
            </button>
          </div>
        </div>

        {!props.readOnly && (deletableFilteredItems.length > 0 || selectedItems.length > 0) && (
          <div className="hsb-files-batchbar" data-testid="bf-batchbar">
            <HsbCheckbox
              ref={selectAllRef}
              size="sm"
              checked={allVisibleSelected}
              disabled={busy || deletableFilteredItems.length === 0}
              onCheckedChange={handleToggleSelectAllVisible}
              label={allVisibleSelected ? '取消全选' : `全选当前 (${deletableFilteredItems.length})`}
              data-testid="bf-select-all"
            />
            {selectedItems.length > 0 && (
              <div className="hsb-files-batch-actions">
                <span className="hsb-files-batch-count">已选 {selectedItems.length} 项</span>
                <button
                  type="button"
                  className="hsb-files-btn"
                  disabled={busy}
                  onClick={clearSelection}
                  data-testid="bf-clear-selection"
                >
                  清空选择
                </button>
                <button
                  type="button"
                  className="hsb-files-btn is-danger"
                  disabled={busy}
                  onClick={() => setConfirmTargetIds(selectedItems.map((i) => i.id))}
                  data-testid="bf-batch-delete"
                >
                  <Trash2 size={12} />
                  批量删除 ({selectedItems.length})
                </button>
              </div>
            )}
          </div>
        )}

        {activeAudioItem && (
          <div className="hsb-files-player">
            <button
              type="button"
              className="hsb-files-icon-btn"
              aria-label={audioPlaying ? '暂停试听' : '继续试听'}
              onClick={() => playOrToggleAudio(activeAudioItem)}
            >
              {audioPlaying ? <Pause size={13} /> : <Play size={13} />}
            </button>
            <span className="hsb-files-player-name" title={activeAudioItem.filename}>
              {activeAudioItem.filename}
            </span>
            <HsbSlider
              size="compact"
              className="hsb-files-player-range"
              aria-label="试听进度"
              min={0}
              max={audioDurationSec > 0 ? audioDurationSec : 1}
              step={0.05}
              value={Math.min(audioCurrentSec, audioDurationSec > 0 ? audioDurationSec : 1)}
              onChange={(e) => {
                const next = Number(e.target.value);
                if (audioElRef.current && Number.isFinite(next)) {
                  audioElRef.current.currentTime = next;
                }
                setAudioCurrentSec(next);
              }}
            />
            <span className="hsb-files-player-time">
              {formatClock(audioCurrentSec)} / {formatClock(audioDurationSec)}
            </span>
            <button
              type="button"
              className="hsb-files-icon-btn"
              aria-label="停止试听"
              onClick={stopAudioPreview}
            >
              <Square size={12} />
            </button>
          </div>
        )}

        {activeConfirmTargets.length > 0 && !props.readOnly && (
          <div className="hsb-files-confirm" role="alert">
            <span>{buildBatchDeleteConfirmMessage(activeConfirmTargets)}</span>
            <div className="hsb-files-confirm-actions">
              <button
                type="button"
                className="hsb-files-btn"
                disabled={busy}
                onClick={() => setConfirmTargetIds(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="hsb-files-btn is-danger"
                disabled={busy}
                onClick={() => void handleConfirmDelete()}
                data-testid="bf-confirm-delete"
              >
                确认删除
              </button>
            </div>
          </div>
        )}

        <div className="hsb-files-body" data-wheel-scroll="true">
          {draggingOver && !props.readOnly && (
            <div className="hsb-files-drop-mask">松开鼠标即可添加到当前图谱</div>
          )}

          {props.loading && filteredItems.length === 0 ? (
            <div className="hsb-files-empty">正在读取图谱文件…</div>
          ) : filteredItems.length === 0 ? (
            <div className="hsb-files-empty">当前筛选条件下没有匹配文件</div>
          ) : viewMode === 'list' ? (
            <div className="hsb-files-list">
              {filteredItems.map((item) => {
                const isThisAudio = activeAudioItem?.id === item.id;
                const nonStdOsu = item.kind === 'osu' && item.difficultyMode !== undefined && item.difficultyMode !== 0;
                const isSelected = activeSelectedIds.has(item.id);
                return (
                  <div key={item.id} className={`hsb-files-row${isSelected ? ' is-selected' : ''}`}>
                    {!props.readOnly && (
                      <div
                        className="hsb-files-check-cell"
                        onPointerDown={(e) => {
                          shiftSelectRef.current = e.shiftKey;
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          shiftSelectRef.current = e.shiftKey;
                        }}
                      >
                        <HsbCheckbox
                          size="sm"
                          checked={isSelected}
                          disabled={busy || item.isProtected}
                          aria-label={item.isProtected ? `${item.filename}（受保护不可选）` : `选择 ${item.filename}`}
                          onCheckedChange={() => {
                            const shift = shiftSelectRef.current;
                            shiftSelectRef.current = false;
                            handleToggleSelect(item.id, shift);
                          }}
                          data-testid={`bf-check-${item.id}`}
                        />
                      </div>
                    )}
                    <div
                      className={`hsb-files-thumb${item.canPreviewImage && item.blob ? ' is-clickable' : ''}`}
                      onClick={() => {
                        if (item.canPreviewImage && item.blob) setLightboxId(item.id);
                      }}
                    >
                      {item.canPreviewImage && item.blob && isPreviewableImageFilename(item.filename) ? (
                        <BlobImage blob={item.blob} alt={item.filename} />
                      ) : (
                        <FileTypeIcon item={item} />
                      )}
                    </div>
                    <div className="hsb-files-meta">
                      <div className="hsb-files-name-line">
                        <span className="hsb-files-filename" title={item.filename}>
                          {item.filename}
                        </span>
                        <span
                          className={`hsb-files-badge${
                            item.isCurrentDifficulty || item.isCurrentBackground
                              ? ' is-accent'
                              : item.isReferenced
                                ? ' is-ok'
                                : ''
                          }`}
                        >
                          {kindLabel(item)}
                        </span>
                      </div>
                      <div className="hsb-files-subline">{formatFileBytes(item.size)}</div>
                    </div>
                    <div className="hsb-files-row-actions">
                      {item.canPreviewImage && item.blob && (
                        <button
                          type="button"
                          className="hsb-files-btn"
                          onClick={() => setLightboxId(item.id)}
                        >
                          预览
                        </button>
                      )}
                      {item.canPreviewImage && !item.isCurrentBackground && !props.readOnly && (
                        <button
                          type="button"
                          className="hsb-files-btn"
                          disabled={busy}
                          onClick={() => void handleSetBg(item)}
                        >
                          设为背景
                        </button>
                      )}
                      {item.canPreviewAudio && item.blob && (
                        <button
                          type="button"
                          className="hsb-files-btn"
                          onClick={() => playOrToggleAudio(item)}
                        >
                          {isThisAudio && audioPlaying ? <Pause size={12} /> : <Play size={12} />}
                          {isThisAudio && audioPlaying ? '暂停' : '试听'}
                        </button>
                      )}
                      {item.kind === 'osu' && !item.isCurrentDifficulty && item.difficultyId && (
                        <button
                          type="button"
                          className="hsb-files-btn"
                          disabled={busy || nonStdOsu}
                          title={nonStdOsu ? '仅支持切换到 osu!standard 难度' : '切换到此难度'}
                          onClick={() => void props.onSwitchDifficulty(item.difficultyId!)}
                        >
                          切换
                        </button>
                      )}
                      {item.kind === 'audio-track' && !props.readOnly && (
                        <button
                          type="button"
                          className="hsb-files-btn"
                          disabled={busy}
                          onClick={() => replaceAudioInputRef.current?.click()}
                        >
                          替换
                        </button>
                      )}
                      {item.isProtected ? (
                        <span className="hsb-files-badge" title={item.protectReason}>
                          <Lock size={10} /> 保护
                        </span>
                      ) : (
                        !props.readOnly && (
                          <button
                            type="button"
                            className="hsb-files-icon-btn"
                            disabled={busy}
                            aria-label={`删除 ${item.filename}`}
                            title="删除文件"
                            onClick={() => setConfirmTargetIds([item.id])}
                          >
                            <Trash2 size={13} />
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="hsb-files-grid">
              {filteredItems.map((item) => {
                const isThisAudio = activeAudioItem?.id === item.id;
                const nonStdOsu = item.kind === 'osu' && item.difficultyMode !== undefined && item.difficultyMode !== 0;
                const isSelected = activeSelectedIds.has(item.id);
                return (
                  <div key={item.id} className={`hsb-files-card${isSelected ? ' is-selected' : ''}`}>
                    <div
                      className={`hsb-files-card-preview${item.canPreviewImage && item.blob ? ' is-clickable' : ''}`}
                      onClick={() => {
                        if (item.canPreviewImage && item.blob) setLightboxId(item.id);
                      }}
                    >
                      {!props.readOnly && !item.isProtected && (
                        <div
                          className="hsb-files-card-check"
                          onPointerDown={(e) => {
                            shiftSelectRef.current = e.shiftKey;
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            shiftSelectRef.current = e.shiftKey;
                          }}
                        >
                          <HsbCheckbox
                            size="sm"
                            checked={isSelected}
                            disabled={busy}
                            aria-label={`选择 ${item.filename}`}
                            onCheckedChange={() => {
                              const shift = shiftSelectRef.current;
                              shiftSelectRef.current = false;
                              handleToggleSelect(item.id, shift);
                            }}
                            data-testid={`bf-grid-check-${item.id}`}
                          />
                        </div>
                      )}
                      {item.canPreviewImage && item.blob && isPreviewableImageFilename(item.filename) ? (
                        <BlobImage blob={item.blob} alt={item.filename} />
                      ) : (
                        <FileTypeIcon item={item} />
                      )}
                    </div>
                    <div className="hsb-files-filename" title={item.filename}>
                      {item.filename}
                    </div>
                    <div className="hsb-files-subline">
                      {kindLabel(item)} · {formatFileBytes(item.size)}
                    </div>
                    <div className="hsb-files-card-actions">
                      {item.canPreviewImage && item.blob && (
                        <button type="button" className="hsb-files-btn" onClick={() => setLightboxId(item.id)}>
                          预览
                        </button>
                      )}
                      {item.canPreviewImage && !item.isCurrentBackground && !props.readOnly && (
                        <button
                          type="button"
                          className="hsb-files-btn"
                          disabled={busy}
                          onClick={() => void handleSetBg(item)}
                        >
                          设为背景
                        </button>
                      )}
                      {item.canPreviewAudio && item.blob && (
                        <button type="button" className="hsb-files-btn" onClick={() => playOrToggleAudio(item)}>
                          {isThisAudio && audioPlaying ? <Pause size={12} /> : <Play size={12} />}
                          {isThisAudio && audioPlaying ? '暂停' : '试听'}
                        </button>
                      )}
                      {item.kind === 'osu' && !item.isCurrentDifficulty && item.difficultyId && (
                        <button
                          type="button"
                          className="hsb-files-btn"
                          disabled={busy || nonStdOsu}
                          onClick={() => void props.onSwitchDifficulty(item.difficultyId!)}
                        >
                          切换
                        </button>
                      )}
                      {!item.isProtected && !props.readOnly && (
                        <button
                          type="button"
                          className="hsb-files-icon-btn"
                          disabled={busy}
                          aria-label={`删除 ${item.filename}`}
                          onClick={() => setConfirmTargetIds([item.id])}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <footer className="hsb-files-foot">
          <span className={`hsb-files-notice${notice?.isError ? ' is-error' : ''}`}>
            {notice?.text ?? ''}
          </span>
          <div className="hsb-files-resize" onPointerDown={startResize} aria-hidden="true" />
        </footer>
      </section>

      {lightboxItem?.blob && presence.state !== 'closed' && (
        <div
          className="hsb-files-lightbox"
          {...{ [EDITOR_MODAL_ATTR]: 'true' }}
          role="dialog"
          aria-modal="true"
          aria-label={`图片预览 ${lightboxItem.filename}`}
          onClick={() => setLightboxId(null)}
        >
          <div className="hsb-files-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <div className="hsb-files-lightbox-head">
              <span>
                {lightboxItem.filename} · {formatFileBytes(lightboxItem.size)}
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                {!lightboxItem.isCurrentBackground && !props.readOnly && (
                  <button
                    type="button"
                    className="hsb-files-btn is-primary"
                    disabled={busy}
                    onClick={() => void handleSetBg(lightboxItem)}
                  >
                    设为当前背景
                  </button>
                )}
                <button
                  type="button"
                  className="hsb-files-icon-btn"
                  aria-label="关闭图片预览"
                  onClick={() => setLightboxId(null)}
                >
                  <X size={15} />
                </button>
              </div>
            </div>
            <div className="hsb-files-lightbox-img-wrap">
              <BlobImage blob={lightboxItem.blob} alt={lightboxItem.filename} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
