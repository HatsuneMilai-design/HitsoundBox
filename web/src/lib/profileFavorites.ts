import type { BeatmapRecommendation, FavoriteGroups, SoundEntry } from '@/types';
import { OFFICIAL_STABLE_SOUNDS, STABLE_INDEX_PREFIX } from '@/lib/officialStable';

export type FavoriteFile = NonNullable<FavoriteGroups['file']>[number];
export type FavoriteBeatmap = NonNullable<FavoriteGroups['beatmap']>[number];

export function favoriteSoundEntry(file: FavoriteFile): SoundEntry | null {
  if (!file.available || file.libraryId === null) return null;
  const path = file.path.startsWith(STABLE_INDEX_PREFIX) ? file.path.slice(STABLE_INDEX_PREFIX.length) : file.path;
  const stable = file.is_system ? OFFICIAL_STABLE_SOUNDS.find((sound) => sound.path === path) : undefined;
  if (stable) return stable;
  return {
    name: file.filename,
    path: file.path,
    category: file.category ?? file.path.slice(0, Math.max(0, file.path.lastIndexOf('/'))),
    format: file.format ?? file.filename.split('.').pop()?.toLowerCase() ?? '',
    size: file.size ?? 0,
    duration: file.duration ?? null,
    baseUrl: file.is_system ? undefined : `/community/${file.libraryId}`,
    ...(file.sha256 ? { sha256: file.sha256 } : {}),
    ...(file.source ? { source: file.source } : {}),
  };
}

export function favoriteBeatmapCard(favorite: FavoriteBeatmap): BeatmapRecommendation {
  return {
    ...favorite,
    // 收藏与推荐各有独立数据库主键；负值隔离同页的预览归属。
    id: -favorite.id,
    beatmapset_id: Number(favorite.target_id),
    comment: null,
  };
}

export function removeFavorite(groups: FavoriteGroups, type: 'library' | 'file' | 'beatmap', id: string): FavoriteGroups {
  const rows = groups[type] ?? [];
  const remaining = rows.filter(row => row.target_id !== id);
  if (rows.length === remaining.length) return groups;
  return {
    ...groups, [type]: remaining,
    ...(groups.counts && { counts: { ...groups.counts, [type]: Math.max(0, groups.counts[type] - 1) } }),
  };
}
