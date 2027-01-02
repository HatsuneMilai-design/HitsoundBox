import { useEffect, useRef, useState } from 'react';
import type { SoundEntry } from '@/types';
import { useStore } from '@/store';
import { communityFileDownloadUrl, entryDownloadUrl, entryKey, entryUrl, soundFavoriteTargetId, soundLibraryId } from '@/lib/api';
import { recordPlay } from '@/lib/playStats';
import { LazySoundAudio } from '@/lib/audio/lazySoundAudio';
import { claimAudition } from '@/lib/audio/auditionGate';
import { musicDucking } from '@/lib/audio/musicDucking';
import { formatBytes } from '@/lib/format';
import { STABLE_BASE_URL, STABLE_INDEX_PREFIX } from '@/lib/officialStable';
import { FavoriteButton } from '@/components/social/widgets';
import { Download, Loader2, Play, Pause, Tag } from 'lucide-react';
import FileTagDialog from './FileTagDialog';
import SoundSourceAttribution from './SoundSourceAttribution';
import { emitMascotSoundEvent } from '@/lib/mascotEditorBridge';

interface SoundCardProps {
  sound: SoundEntry;
  /** 收藏侧栏复用试听与下载逻辑，只调整行内布局。 */
  favorite?: { targetId: string; libraryName: string | null; onOpen: () => void; onChange: (favorited: boolean) => void };
}

const MAX_IDLE_AUDIO_CARDS = 6;
const mountedAudio = new Map<HTMLAudioElement, { key: string; release: () => void }>();

function trimIdleAudio() {
  if (mountedAudio.size <= MAX_IDLE_AUDIO_CARDS) return;
  const { playingPath } = useStore.getState();
  for (const [media, card] of mountedAudio) {
    if (card.key === playingPath) continue;
    mountedAudio.delete(media);
    card.release();
    if (mountedAudio.size <= MAX_IDLE_AUDIO_CARDS) break;
  }
}

function clampMediaVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

export default function SoundCard({ sound, favorite }: SoundCardProps) {
  const mediaRef = useRef<HTMLAudioElement | null>(null);
  const audioRef = useRef<LazySoundAudio | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const normGainRef = useRef(1);
  const lastReqTs = useRef(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [audioMounted, setAudioMounted] = useState(false);
  const [tagsOverride, setTagsOverride] = useState<{ source: typeof sound.tags; value: string[] } | null>(null);
  const tags = tagsOverride && tagsOverride.source === sound.tags ? tagsOverride.value : (sound.tags ?? []);
  const [tagOpen, setTagOpen] = useState(false);
  const setSelectedSound = useStore((s) => s.setSelectedSound);
  const setPlayingPath = useStore((s) => s.setPlayingPath);
  const requestPlay = useStore((s) => s.requestPlay);
  const sourceKey = entryKey(sound);
  // 旧路径别名可能指向同一静态文件；每条收藏仍有独立试听归属，避免两行一起起播。
  const myKey = favorite ? `favorite:${favorite.targetId}` : sourceKey;
  const selected = useStore((s) => s.selectedSound !== null && entryKey(s.selectedSound) === sourceKey);
  const isPlaying = useStore((s) => s.playingPath === myKey);
  const reqTs = useStore((s) => (s.playRequest?.path === myKey ? s.playRequest.ts : undefined));
  const activeVolume = useStore((s) => (s.playingPath === myKey ? s.volume : -1));
  const audioActive = audioMounted || isPlaying || reqTs !== undefined;
  const officialLibraryId = useStore((s) => s.communityLibraries.find((l) => l.is_system)?.id ?? null);
  const libraryId = soundLibraryId(sound, officialLibraryId);
  const canTag = useStore((s) => {
    if (!s.user || libraryId === null) return false;
    const library = s.communityLibraries.find((l) => l.id === libraryId);
    return !!library && (s.user.id === library.owner_id || s.user.role !== 'user');
  });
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

  // 不再创建波形。只有显式试听才读取音频及归一化缓存，媒体元素始终 preload=none。
  useEffect(() => {
    const media = mediaRef.current;
    if (!media) return;
    normGainRef.current = 1;
    const audio = new LazySoundAudio(entryUrl(sound), {
      preview: async () => {},
      load: async (blob, rec) => {
        normGainRef.current = rec.normGain;
        if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = URL.createObjectURL(blob);
        media.src = objectUrlRef.current;
        media.volume = clampMediaVolume(useStore.getState().volume * rec.normGain);
        media.load();
      },
    });
    audioRef.current = audio;
    mountedAudio.set(media, { key: myKey, release: () => setAudioMounted(false) });
    return () => {
      mountedAudio.delete(media);
      audio.dispose();
      audioRef.current = null;
      media.pause();
      media.removeAttribute('src');
      media.load();
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
      if (useStore.getState().playingPath === myKey) setPlayingPath(null);
      musicDucking.releaseDuck(`sound-card:${myKey}`);
      // 播放请求留在全站状态里；卡片卸载（离开首页、列表滚出）后再挂载会把它当成新请求重播，故一并撤销。
      useStore.getState().clearPlayRequest(myKey);
    };
    // sound 的音源身份由 myKey / sourceKey 决定，元数据变化不应重建音源。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myKey, sourceKey, setPlayingPath, audioActive]);

  useEffect(() => {
    if (!isPlaying) {
      mediaRef.current?.pause();
      setLoading(false);
      musicDucking.releaseDuck(`sound-card:${myKey}`);
    }
    trimIdleAudio();
  }, [isPlaying, myKey]);

  useEffect(() => {
    if (reqTs === undefined || reqTs === lastReqTs.current) return;
    const media = mediaRef.current;
    const audio = audioRef.current;
    if (!media || !audio) return;
    lastReqTs.current = reqTs;
    setAudioMounted(true);
    const card = mountedAudio.get(media);
    if (card) {
      mountedAudio.delete(media);
      mountedAudio.set(media, card);
    }
    let live = true;
    const duckAbort = new AbortController();
    const current = () => {
      const state = useStore.getState();
      return live && audioRef.current === audio && state.playingPath === myKey
        && state.playRequest?.path === myKey && state.playRequest.ts === reqTs;
    };
    setLoading(true);
    setFailed(false);
    // 接收显式播放请求时立即占用播放标记，下载途中也可以点击暂停取消。
    // 与搜索结果试听 / 谱面预览互斥：它们开始时清掉播放标记，各卡片随之暂停（2026-10-11 交互审查）。
    claimAudition('sound-card', () => useStore.getState().setPlayingPath(null));
    setPlayingPath(myKey);
    const duckToken = `sound-card:${myKey}`;
    void Promise.all([audio.load(), musicDucking.requestDuck(duckToken, duckAbort.signal)]).then(async ([record]) => {
      if (!record || !current()) {
        musicDucking.releaseDuck(duckToken);
        return;
      }
      media.volume = clampMediaVolume(useStore.getState().volume * normGainRef.current);
      await media.play();
      if (!current()) {
        // 同一媒体元素可能已有更新的播放请求，迟到的旧 Promise 不得将它暂停。
        if (useStore.getState().playingPath !== myKey) media.pause();
        musicDucking.releaseDuck(duckToken);
        return;
      }
      const officialId = useStore.getState().communityLibraries.find((library) => library.is_system)?.id ?? null;
      const currentLibraryId = soundLibraryId({ baseUrl: sound.baseUrl }, officialId);
      if (currentLibraryId !== null) recordPlay(currentLibraryId, sound.baseUrl === STABLE_BASE_URL ? STABLE_INDEX_PREFIX + sound.path : sound.path);
    }).catch(() => {
      musicDucking.releaseDuck(duckToken);
      if (!current()) return;
      setFailed(true);
      setPlayingPath(null);
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => {
      live = false;
      duckAbort.abort();
      const state = useStore.getState();
      if (state.playingPath === myKey && state.playRequest?.path !== myKey) {
        media.pause();
        musicDucking.releaseDuck(duckToken);
        setLoading(false);
        setPlayingPath(null);
      }
    };
  }, [reqTs, myKey, sound.baseUrl, sound.path, setPlayingPath, audioActive]);

  useEffect(() => {
    if (activeVolume >= 0 && mediaRef.current) mediaRef.current.volume = clampMediaVolume(activeVolume * normGainRef.current);
  }, [activeVolume]);

  const togglePlay = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (isPlaying) {
      mediaRef.current?.pause();
      setLoading(false);
      musicDucking.releaseDuck(`sound-card:${myKey}`);
      setPlayingPath(null);
      return;
    }
    setAudioMounted(true);
    setSelectedSound(sound);
    setPlayingPath(myKey);
    requestPlay(myKey);
    emitMascotSoundEvent({ name: sound.name, category: sound.category, action: 'audition' });
  };

  return (
    <>
    <div
      role="button"
      tabIndex={0}
      aria-label={sound.name}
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
      {audioActive && (
        <audio
          ref={mediaRef}
          preload="none"
          className="hidden"
          aria-hidden="true"
          onPause={({ currentTarget }) => {
            if (!currentTarget.paused || useStore.getState().playingPath !== myKey) return;
            musicDucking.releaseDuck(`sound-card:${myKey}`);
            setPlayingPath(null);
          }}
          onEnded={() => {
            musicDucking.releaseDuck(`sound-card:${myKey}`);
            if (useStore.getState().playingPath === myKey) setPlayingPath(null);
          }}
          onError={() => {
            if (!objectUrlRef.current) return;
            musicDucking.releaseDuck(`sound-card:${myKey}`);
            setLoading(false);
            setFailed(true);
            if (useStore.getState().playingPath === myKey) setPlayingPath(null);
          }}
        />
      )}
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
