import { FileAudio, Heart, Loader2 } from 'lucide-react';
import SoundCard from '@/components/SoundCard';
import { BeatmapCard } from '@/components/BeatmapCard';
import { FavoriteButton } from '@/components/social/widgets';
import { favoriteSoundEntry, favoriteBeatmapCard, type FavoriteFile } from '@/lib/profileFavorites';
import { useStore } from '@/store';
import type { useMyFavorites } from '@/lib/useMyFavorites';

type FavoritesState = ReturnType<typeof useMyFavorites>;

function FavoriteStatus({ favorites }: { favorites: FavoritesState }) {
  if (favorites.error) return <div className="profile-favorite-status" role="status">
    <p>收藏加载失败：{favorites.error}</p>
    <button type="button" onClick={() => void favorites.refresh()} disabled={favorites.loading}>重试</button>
  </div>;
  if (!favorites.groups) return <p className="profile-favorite-status" role="status"><Loader2 size={14} className="animate-spin" />加载收藏中…</p>;
  return null;
}

export function FavoriteSounds({ favorites }: { favorites: FavoritesState }) {
  const navigateLibrary = useStore((state) => state.navigateLibrary);
  const openLibrary = (id: number, official: boolean) => {
    navigateLibrary(official ? 'official' : { kind: 'community', id });
  };
  const openFile = (file: FavoriteFile) => {
    const sound = favoriteSoundEntry(file);
    if (!sound) return;
    if (file.libraryId === null) {
      navigateLibrary('official', { category: sound.category, sound });
      return;
    }
    navigateLibrary(file.is_system ? 'official' : { kind: 'community', id: file.libraryId }, { category: sound.category, sound });
  };
  const libraries = favorites.groups?.library ?? [];
  const files = favorites.groups?.file ?? [];
  const libraryCount = favorites.groups?.counts?.library ?? libraries.length;
  const fileCount = favorites.groups?.counts?.file ?? files.length;
  return <section className="profile-panel profile-favorites" data-tour="profile-favorites" aria-labelledby="profile-favorites-title">
    <h2 id="profile-favorites-title" className="profile-panel-title"><Heart size={17} />我的收藏</h2>
    <FavoriteStatus favorites={favorites} />
    {favorites.groups && <div className="profile-favorite-groups">
      <div className="profile-favorite-group">
        <h3 className="profile-favorite-heading">音效库（{libraryCount}）</h3>
        <div className="profile-favorite-items osu-scroll">
          {libraries.length === 0 ? <p className="profile-favorite-empty">暂无收藏的音效库</p> : libraries.map((favorite) => <div key={favorite.id} className="profile-favorite-library">
            <button type="button" disabled={!favorite.available} onClick={() => openLibrary(Number(favorite.target_id), favorite.is_system)} title={favorite.name ?? undefined}>
              <FileAudio size={14} /><span>{favorite.name ?? `库 #${favorite.target_id}`}{!favorite.available && <small>暂不可用</small>}</span>
            </button>
            <FavoriteButton targetType="library" targetId={favorite.target_id} initialFavorited showCount={false} onToggleConfirmed={(value) => favorites.changed('library', favorite.target_id, value)} />
          </div>)}
        </div>
      </div>
      <div className="profile-favorite-group">
        <h3 className="profile-favorite-heading">音效文件（{fileCount}）</h3>
        <div className="profile-favorite-items profile-favorite-files osu-scroll">
          {files.length === 0 ? <p className="profile-favorite-empty">暂无收藏的音效文件</p> : files.map((favorite) => {
            const sound = favoriteSoundEntry(favorite);
            return sound ? <SoundCard key={favorite.id} sound={sound} favorite={{ targetId: favorite.target_id, libraryName: favorite.libraryName, onOpen: () => openFile(favorite), onChange: (value) => favorites.changed('file', favorite.target_id, value) }} /> : <div key={favorite.id} className="profile-favorite-unavailable">
              <FileAudio size={15} /><div><p title={favorite.path}>{favorite.filename}</p><small>暂不可用，仍可取消收藏</small></div>
              <FavoriteButton targetType="file" targetId={favorite.target_id} initialFavorited showCount={false} onToggleConfirmed={(value) => favorites.changed('file', favorite.target_id, value)} />
            </div>;
          })}
        </div>
      </div>
    </div>}
  </section>;
}

export function FavoriteBeatmaps({ favorites }: { favorites: FavoritesState }) {
  const beatmaps = favorites.groups?.beatmap ?? [];
  const beatmapCount = favorites.groups?.counts?.beatmap ?? beatmaps.length;
  return <section className="profile-favorite-beatmaps" data-tour="profile-favorite-beatmaps" aria-labelledby="profile-favorite-beatmaps-title">
    <div className="profile-section-heading"><h2 id="profile-favorite-beatmaps-title">收藏谱面</h2><span className="profile-section-count">{String(beatmapCount).padStart(2, '0')}</span></div>
    <FavoriteStatus favorites={favorites} />
    {favorites.groups && (beatmaps.length ? <div className="profile-recommendation-list">
      {beatmaps.map((favorite) => <BeatmapCard key={favorite.id} variant="profile" rec={favoriteBeatmapCard(favorite)} initialFavorited onFavoriteChange={(value) => favorites.changed('beatmap', favorite.target_id, value)} />)}
    </div> : <div className="profile-empty"><span className="profile-empty-icon"><Heart size={24} /></span><div><h3>还没有收藏谱面</h3><p>点击谱面卡片上的爱心，就能在这里随时试听和下载。</p></div></div>)}
  </section>;
}
