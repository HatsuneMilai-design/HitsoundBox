import { useEffect, useRef, useState } from 'react';
import type { SoundEntry } from '@/types';
import { useStore } from '@/store';
import { communityFileDownloadUrl, entryDownloadUrl, entryKey, entryUrl, soundFavoriteTargetId, soundLibraryId } from '@/lib/api';
import { recordPlay } from '@/lib/playStats';
import { startSoundCardPlayback, type SoundCardPlaybackHandle } from '@/lib/audio/audition';
import { claimAudition } from '@/lib/audio/auditionGate';
import { emitMascotSoundEvent } from '@/lib/mascotEditorBridge';
import { formatBytes, formatDuration } from '@/lib/format';
import { STABLE_BASE_URL, STABLE_INDEX_PREFIX } from '@/lib/officialStable';
import { FavoriteButton } from '@/components/social/widgets';
import { Download, Loader2, Play, Pause, SlidersHorizontal, Tag } from 'lucide-react';
import FileTagDialog from './FileTagDialog';
import SoundSourceAttribution from './SoundSourceAttribution';

import { requestWorkshopEdit } from '@/workshop/libraryRequest';

interface SoundCardProps {
  sound: SoundEntry;
  /** 收藏侧栏复用试听与下载逻辑，只调整行内布局。 */
  favorite?: { targetId: string; libraryName: string | null; onOpen: () => void; onChange: (favorited: boolean) => void };
}

export default function SoundCard({ sound, favorite }: SoundCardProps) {
  const playbackRef = useRef<SoundCardPlaybackHandle | null>(null);
  const loadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastReqTs = useRef(0);
  const [loadingReqTs, setLoadingReqTs] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [tagsOverride, setTagsOverride] = useState<{ source: typeof sound.tags; value: string[] } | null>(null);
  const tags = tagsOverride && tagsOverride.source === sound.tags ? tagsOverride.value : (sound.tags ?? []);
  const [tagOpen, setTagOpen] = useState(false);
  const selectedSound = useStore((s) => s.selectedSound);
  const setSelectedSound = useStore((s) => s.setSelectedSound);
  const playingPath = useStore((s) => s.playingPath);
  const setPlayingPath = useStore((s) => s.setPlayingPath);
  const requestPlay = useStore((s) => s.requestPlay);
  const playRequest = useStore((s) => s.playRequest);
  const volume = useStore((s) => s.volume);
  const libraries = useStore((s) => s.communityLibraries);
  const user = useStore((s) => s.user);
  const sourceKey = entryKey(sound);
  const latestSound = useRef(sound);
  useEffect(() => { latestSound.current = sound; }, [sound]);
  // 旧路径别名可能指向同一静态文件；每条收藏仍有独立试听归属，避免两行一起起播。
  const myKey = favorite ? `favorite:${favorite.targetId}` : sourceKey;
  const isPlaying = playingPath === myKey;
  const loading = isPlaying && loadingReqTs !== null && playRequest?.path === myKey && playRequest.ts === loadingReqTs;
  const officialLibraryId = libraries.find((l) => l.is_system)?.id ?? null;
  const libraryId = soundLibraryId(sound, officialLibraryId);
  const library = libraryId !== null ? libraries.find((l) => l.id === libraryId) : undefined;
  const canTag = !!user && !!library && (user.id === library.owner_id || user.role !== 'user');
  const favoriteTargetId = favorite?.targetId ?? soundFavoriteTargetId(sound, officialLibraryId);

  const applyTags = (next: string[]) => {
    setTagsOverride({ source: sound.tags, value: next });
    const state = useStore.getState();
    if (libraryId !== null) {
      const files = state.communityFiles[libraryId];
      if (files) {
        useStore.setState({
          communityFiles: {
            ...state.communityFiles,
            [libraryId]: files.map((file) => file.path === sound.path ? { ...file, tags: next } : file),
          },
        });
      }
    }
    if (state.selectedSound && entryKey(state.selectedSound) === sourceKey) {
      state.setSelectedSound({ ...state.selectedSound, tags: next });
    }
  };

  const clearLoadingTimer = () => {
    if (loadingTimerRef.current !== null) {
      clearTimeout(loadingTimerRef.current);
      loadingTimerRef.current = null;
    }
  };

  // 组件卸载时停止当前 Web Audio 试听并清理状态；卡片只保留显式试听时的单次解码。
  useEffect(() => {
    return () => {
      clearLoadingTimer();
      playbackRef.current?.stop();
      playbackRef.current = null;
      if (useStore.getState().playingPath === myKey) setPlayingPath(null);
      // 播放请求留在全站状态里；卡片卸载（离开首页、列表滚出）后再挂载会把它当成新请求重播，故一并撤销。
      useStore.getState().clearPlayRequest(myKey);
    };
  }, [myKey, sourceKey, setPlayingPath]);

  useEffect(() => {
    if (playingPath !== myKey) {
      clearLoadingTimer();
      playbackRef.current?.stop();
      playbackRef.current = null;
    }
  }, [playingPath, myKey]);

  const reqTs = playRequest?.path === myKey ? playRequest.ts : undefined;
  useEffect(() => {
    if (reqTs === undefined || reqTs === lastReqTs.current) return;
    lastReqTs.current = reqTs;
    const sound = latestSound.current;
    let live = true;
    const current = () => {
      const state = useStore.getState();
      return live && state.playingPath === myKey
        && state.playRequest?.path === myKey && state.playRequest.ts === reqTs;
    };

    playbackRef.current?.stop();
    playbackRef.current = null;
    clearLoadingTimer();
    // 延迟 120ms 再显示加载态，本地缓存命中（0–8ms）时不闪烁「加载中」。
    loadingTimerRef.current = setTimeout(() => {
      loadingTimerRef.current = null;
      if (current()) {
        setFailed(false);
        setLoadingReqTs(reqTs);
      }
    }, 120);

    // 接收显式播放请求时立即占用播放标记，加载途中也可以点击暂停取消。
    // 与搜索结果试听 / 谱面预览互斥：它们开始时清掉播放标记，各卡片随之暂停（2026-10-11 交互审查）。
    claimAudition('sound-card', () => useStore.getState().setPlayingPath(null));
    emitMascotSoundEvent({ name: sound.name, category: sound.category, action: 'audition' });
    setPlayingPath(myKey);
    const duckToken = `sound-card:${myKey}`;
    const handle = startSoundCardPlayback({
      url: entryUrl(sound),
      volume: useStore.getState().volume,
      duckToken,
      onPlayStart: () => {
        clearLoadingTimer();
        if (!current()) {
          handle.stop();
          return;
        }
        setFailed(false);
        setLoadingReqTs(null);
        const officialId = useStore.getState().communityLibraries.find((lib) => lib.is_system)?.id ?? null;
        const currentLibraryId = soundLibraryId({ baseUrl: sound.baseUrl }, officialId);
        if (currentLibraryId !== null) {
          recordPlay(currentLibraryId, sound.baseUrl === STABLE_BASE_URL ? STABLE_INDEX_PREFIX + sound.path : sound.path);
        }
      },
      onEnded: () => {
        clearLoadingTimer();
        if (playbackRef.current === handle) playbackRef.current = null;
        if (!live) return;
        setLoadingReqTs(null);
        if (useStore.getState().playingPath === myKey) setPlayingPath(null);
      },
      onError: () => {
        clearLoadingTimer();
        if (playbackRef.current === handle) playbackRef.current = null;
        if (!current()) return;
        setLoadingReqTs(null);
        setFailed(true);
        setPlayingPath(null);
      },
    });
    if (live) {
      playbackRef.current = handle;
    } else {
      handle.stop();
    }
    return () => {
      live = false;
      clearLoadingTimer();
      handle.stop();
      if (playbackRef.current === handle) playbackRef.current = null;
      const state = useStore.getState();
      if (state.playingPath === myKey && state.playRequest?.path !== myKey) setPlayingPath(null);
    };
  }, [reqTs, myKey, sourceKey, setPlayingPath]);

  useEffect(() => {
    playbackRef.current?.setVolume(volume);
  }, [volume]);

  const togglePlay = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (isPlaying) {
      clearLoadingTimer();
      setLoadingReqTs(null);
      playbackRef.current?.stop();
      playbackRef.current = null;
      setPlayingPath(null);
      return;
    }
    setFailed(false);
    setSelectedSound(sound);
    setPlayingPath(myKey);
    requestPlay(myKey);
  };
  const selected = selectedSound !== null && entryKey(selectedSound) === sourceKey;

  return (
    <>
    <div
      role="button"
      tabIndex={0}
      aria-label={`${sound.name}，${formatDuration(sound.duration)}`}
      onClick={favorite ? undefined : () => setSelectedSound(sound)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (favorite) favorite.onOpen();
          else setSelectedSound(sound);
          return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const next = event.key === 'ArrowDown' ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
          if (next instanceof HTMLElement && next.matches('[data-sound]')) {
            event.preventDefault();
            next.focus();
          }
        }
      }}
      className={`${favorite ? 'profile-favorite-sound ' : ''}home-sound-item group flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 transition-colors ${
        selected ? 'border-[#FF66AB]/50 bg-[#FF66AB]/7' : 'border-[#322e4c]/65 bg-[#1a182c] hover:border-[#FF66AB]/30 hover:bg-[#1e1b33]'
      }`}
      data-sound={myKey}
      data-selected={selected || undefined}
      data-playing={isPlaying || undefined}
    >
      <button
        onClick={togglePlay}
        className={`home-sound-play flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-[background-color,border-color,color,box-shadow,opacity,transform] active:scale-95 ${
          isPlaying ? 'bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] shadow-[0_0_14px_#FF66AB40]' : 'bg-[#FF66AB]/12 text-[#FF66AB] hover:bg-[#FF66AB] hover:text-[var(--hsb-on-accent,#2a0f1f)]'
        }`}
        aria-label={`${isPlaying ? '暂停' : '试听'} ${sound.name}`}
        title={isPlaying ? '暂停试听' : '试听'}
      >
        {isPlaying && loading ? <Loader2 size={15} className="animate-spin" /> : isPlaying ? <Pause size={15} /> : <Play size={15} className="ml-0.5" />}
      </button>
      <div className="home-sound-details min-w-0 flex-1">
        <div className="home-sound-name-row">
          {favorite ? <button type="button" onClick={favorite.onOpen} className="profile-favorite-filename" title={`打开所在目录：${sound.path}`}>{sound.name}</button> : <span className="home-sound-name truncate text-xs text-zinc-200" title={sound.name}>{sound.name}</span>}
          {isPlaying && <span className="home-sound-playing-label">{loading ? '加载中' : '试听中'}</span>}
        </div>
        {!favorite && <span className="home-sound-path hidden" title={sound.category}>{sound.category || '本目录'}</span>}
        <SoundSourceAttribution source={sound.source} currentLibraryId={libraryId} />
        {(tags.length || failed) ? <div className="home-sound-tags flex min-w-0 flex-wrap items-center gap-1.5">
          {tags.map((tag) => <span key={tag} className="rounded bg-[#FF66AB]/8 px-1.5 py-px text-[9px] text-[#d892b0]">{tag}</span>)}
          {failed && <span role="status" className="text-[10px] text-red-400">试听失败，可重试或下载</span>}
        </div> : null}
      </div>
      {favorite?.libraryName && <span className="profile-favorite-library-name" title={favorite.libraryName}>{favorite.libraryName}</span>}
      {!favorite && <span className="home-sound-format">{sound.format}</span>}
      {!favorite && <span className="home-sound-duration">{formatDuration(sound.duration)}</span>}
      {!favorite && <span className="home-sound-size">{formatBytes(sound.size)}</span>}
      <div className="home-sound-actions flex shrink-0 items-center gap-1">
        {canTag && libraryId !== null && (
          <button
            type="button"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#FF66AB]/12 hover:text-[#FF66AB] active:scale-90"
            title="编辑文件标签"
            aria-label={`编辑 ${sound.name} 的标签`}
            onClick={(event) => { event.stopPropagation(); setTagOpen(true); }}
          >
            <Tag size={15} />
          </button>
        )}
        <button type="button" className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#FF66AB]/12 hover:text-[#FF66AB] active:scale-90" title="在音效工坊编辑副本" aria-label={`在工坊编辑 ${sound.name}`} onClick={event => { event.stopPropagation(); setSelectedSound(sound); requestWorkshopEdit(sound); useStore.getState().setView('workshop'); }}><SlidersHorizontal size={15} /></button>
        {favoriteTargetId !== null && (
          <span onClick={(event) => event.stopPropagation()} className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-[#FF66AB]/12 hover:text-[#FF66AB]" title="收藏此音效">
            <FavoriteButton targetType="file" targetId={favoriteTargetId} showCount={false} initialFavorited={!!favorite} onToggleConfirmed={favorite?.onChange} />
          </span>
        )}
        <a
          href={sound.baseUrl?.startsWith('/community/') && libraryId !== null ? communityFileDownloadUrl(libraryId, sound.path) : entryDownloadUrl(sound)}
          download={sound.name}
          onClick={(event) => event.stopPropagation()}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#FF66AB]/12 hover:text-[#FF66AB] active:scale-90"
          title="下载"
          aria-label={`下载 ${sound.name}`}
        ><Download size={15} /></a>
      </div>
    </div>
    {canTag && libraryId !== null && (
      <FileTagDialog
        libraryId={libraryId}
        path={sound.path}
        filename={sound.name}
        tags={tags}
        open={tagOpen}
        onOpenChange={setTagOpen}
        onTags={applyTags}
      />
    )}
    </>
  );
}
