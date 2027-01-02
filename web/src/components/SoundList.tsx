import { Pagination } from '@/components/ui';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SoundEntry } from '@/types';
import { useStore } from '@/store';
import { Input } from '@/components/ui/input';
import { entryKey } from '@/lib/api';
import SoundCard from './SoundCard';
import { Filter, AlertTriangle, Info, ArrowUpDown } from 'lucide-react';
import { AppSelect } from '@/components/ui/app-select';

const COMPACT_MEDIA_QUERY = '(max-width: 599px)';

const MemoSoundCard = memo(SoundCard);
const PAGE = 80;

interface SoundListProps {
  sounds: SoundEntry[] | null;
  error: string | null;
}

export default function SoundList({ sounds, error }: SoundListProps) {
  const selectedCategory = useStore((s) => s.selectedCategory);
  const search = useStore((s) => s.search);
  const setCategory = useStore((s) => s.setSelectedCategory);
  const setSearch = useStore((s) => s.setSearch);
  const libraryScope = useStore((s) => s.libraryScope);
  const officialOverview = libraryScope === 'official' && selectedCategory === null;
  const communityLibraries = useStore((s) => s.communityLibraries);
  const openLibraryDetail = useStore((s) => s.openLibraryDetail);
  // 用户层目录按分类合并多个库；只有当前目录明确属于一个库时才显示「库详情」。
  const currentLibrary = useMemo(() => {
    if (libraryScope === 'official') return null;
    const ids = new Set<number>();
    if (selectedCategory !== null && sounds) {
      for (const sound of sounds) {
        if (sound.category !== selectedCategory) continue;
        const id = /^\/community\/(\d+)/.exec(sound.baseUrl ?? '')?.[1];
        if (id) ids.add(Number(id));
      }
    }
    if (libraryScope.kind === 'community') ids.add(libraryScope.id);
    if (ids.size !== 1) return null;
    return communityLibraries.find((library) => library.id === [...ids][0]) ?? null;
  }, [libraryScope, selectedCategory, sounds, communityLibraries]);

  const [sort, setSort] = useState<'name' | 'size' | 'format'>('name');
  const [pagination, setPagination] = useState({ category: selectedCategory, search, sort, count: PAGE });
  const visibleCount = pagination.category === selectedCategory && pagination.search === search && pagination.sort === sort
    ? pagination.count : PAGE;
  const setVisibleCount = useCallback((update: (count: number) => number) => {
    setPagination((previous) => ({
      category: selectedCategory, search, sort,
      count: update(previous.category === selectedCategory && previous.search === search && previous.sort === sort
        ? previous.count : PAGE),
    }));
  }, [selectedCategory, search, sort]);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const scrollRootRef = useRef<HTMLDivElement>(null);

  // 本目录有直接音效时可单独查看；没有直接音效的父目录仍需继续选择。
  const isLeaf = useMemo(() => {
    if (officialOverview) return true;
    if (!sounds || selectedCategory === null) return false;
    if (selectedCategory === '') return true;
    if (sounds.some((sound) => sound.category === selectedCategory)) return true;
    return !sounds.some((s) => s.category.startsWith(selectedCategory + '/'));
  }, [sounds, selectedCategory, officialOverview]);

  // 只列本目录直接文件，避免合并多库时混入更深层的音效。
  const filtered = useMemo(() => {
    if (!sounds || (!officialOverview && selectedCategory === null) || !isLeaf) return [];
    const q = search.trim().toLowerCase();
    const list = sounds.filter((s) => {
      if (!officialOverview && s.category !== selectedCategory) return false;
      if (q && !s.name.toLowerCase().includes(q)) return false;
      return true;
    });
    const byName = (a: SoundEntry, b: SoundEntry) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
    return [...list].sort((a, b) => {
      if (sort === 'size') return b.size - a.size || byName(a, b);
      if (sort === 'format') return a.format.localeCompare(b.format) || byName(a, b);
      return byName(a, b);
    });
  }, [sounds, selectedCategory, isLeaf, search, sort, officialOverview]);

  // Intersection-triggered append.
  // IntersectionObserver 只在 intersecting 状态「变化」时触发，加载第一页后哨兵若仍在
  // rootMargin 内则不再触发。回调里 unobserve+observe 强制下次渲染后重新检测状态，确保
  // 只要哨兵可见就持续追加，直到全部加载完毕。
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const mq = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(COMPACT_MEDIA_QUERY)
      : null;
    let io: IntersectionObserver | null = null;
    const connect = () => {
      io?.disconnect();
      io = new IntersectionObserver(
        (entries, observer) => {
          if (entries.some((e) => e.isIntersecting)) {
            setVisibleCount((c) => Math.min(c + PAGE, filtered.length));
            // 重新连接让下一帧再次检测：若追加后哨兵仍在视口内，下次回调继续追加。
            observer.unobserve(el);
            observer.observe(el);
          }
        },
        { root: mq?.matches ? null : scrollRootRef.current, rootMargin: '600px' },
      );
      io.observe(el);
    };
    connect();
    mq?.addEventListener('change', connect);
    return () => {
      mq?.removeEventListener('change', connect);
      io?.disconnect();
    };
  }, [filtered.length, setVisibleCount]);

  const shown = filtered.slice(0, visibleCount);
  const hasMore = visibleCount < filtered.length;

  return (
    <section className="home-browser-panel home-sound-panel flex min-h-0 min-w-0 flex-col" aria-label="试听与下载">
      {/* header */}
      <div data-tour="sound-toolbar" className="home-sound-toolbar flex shrink-0 flex-wrap items-center gap-3 border-b border-[#322e4c]/70 px-4 py-3">
        {officialOverview && <span className="shrink-0 text-xs text-zinc-400">官方音效</span>}
        {selectedCategory === '' && (
          <button type="button" className="shrink-0 text-xs text-zinc-400" onClick={() => setCategory('')}>未分类</button>
        )}
        {/* search */}
        <div className="home-file-filter relative w-52">
          <Filter size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="筛选当前目录文件名"
            aria-label="过滤当前目录音效文件名"
            className="pl-7 h-8 text-xs bg-[#0e0d18] border-[#28243c] focus-visible:ring-[#FF66AB]/50"
          />
        </div>

        <label className="home-sound-sort">
          <ArrowUpDown size={14} aria-hidden="true" />
          <AppSelect
            value={sort}
            onChange={(event) => setSort(event.target.value as typeof sort)}
            aria-label="音效列表排序"
            title="音效列表排序"
          >
            <option value="name">文件名</option>
            <option value="size">大小（大→小）</option>
            <option value="format">格式</option>
          </AppSelect>
        </label>

        {currentLibrary && (
          <button
            type="button"
            className="home-sound-detail"
            onClick={() => openLibraryDetail(currentLibrary)}
            title="查看音效库详情、评分与评论"
            aria-label={`查看 ${currentLibrary.library_name} 详情`}
          >
            <Info size={15} />
            库详情
          </button>
        )}
      </div>
      <div className="home-sound-columns" aria-hidden="true"><span>音效文件</span><span>格式</span><span>大小</span><span /></div>

      {/* body */}
      {error ? (
        <div className="m-4 p-4 rounded-lg border border-[#FF66AB]/30 bg-[#FF66AB]/5 flex items-start gap-3">
          <AlertTriangle size={18} className="text-[#FF66AB] shrink-0 mt-0.5" />
          <div>
            <div className="text-sm font-medium text-white">音效加载失败</div>
            <div className="text-xs text-zinc-400 mt-1">
              请稍后重试或重新选择分类。
              <span className="block mt-1 text-zinc-600">{error}</span>
            </div>
          </div>
        </div>
      ) : !sounds ? (
        <div className="p-4 space-y-2">
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} className="h-16 rounded-lg bg-[#181628] border border-[#28243c] animate-pulse" />
          ))}
        </div>
      ) : (
        <div ref={scrollRootRef} data-tour="sound-list" className="flex-1 min-h-0 overflow-y-auto osu-scroll">
          <div className="home-sound-rows p-3 space-y-1.5">
            {shown.map((s) => (
              <MemoSoundCard key={entryKey(s)} sound={s} />
            ))}
            {selectedCategory === null && !officialOverview && (
              <div className="py-20 text-center">
                <div className="text-sm text-zinc-400">从音效目录选择一个最内层文件夹</div>
                <div className="mt-1 text-xs text-zinc-600">选中后这里会列出该文件夹中的音效</div>
              </div>
            )}
            {selectedCategory !== null && !isLeaf && (
              <div className="py-20 text-center">
                <div className="text-sm text-zinc-400">该文件夹下还有子文件夹</div>
                <div className="mt-1 text-xs text-zinc-600">请在音效目录继续点选到最内层文件夹</div>
              </div>
            )}
            {(selectedCategory !== null || officialOverview) && isLeaf && filtered.length === 0 && (
              <div className="py-16 text-center text-xs text-zinc-600">没有匹配的音效</div>
            )}
            {hasMore && (
              <>
                <div ref={sentinelRef} className="h-1" />
                <Pagination className="w-full" onLoadMore={() => setVisibleCount((c) => Math.min(c + PAGE, filtered.length))}
                  nextLabel={"加载更多（" + visibleCount + " / " + filtered.length + "）"} />
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
