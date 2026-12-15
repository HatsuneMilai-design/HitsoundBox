import { useCallback, useEffect, useRef, useState } from 'react';
import { apiSessionVersion, favoriteRequestRevision, fetchMyFavoritesApi } from '@/lib/api';
import { removeFavorite } from '@/lib/profileFavorites';
import { useStore } from '@/store';
import type { FavoriteGroups } from '@/types';

export function useMyFavorites() {
  const userId = useStore((state) => state.user?.id ?? null);
  const session = apiSessionVersion();
  const [result, setResult] = useState<{ userId: number; session: number; groups: FavoriteGroups | null; error: string | null; loading: boolean } | null>(null);
  const request = useRef(0);
  const refresh = useCallback(async (options?: { silent?: boolean }) => {
    if (userId === null) return;
    const version = ++request.current;
    const current = () => version === request.current && apiSessionVersion() === session && useStore.getState().user?.id === userId;
    if (!options?.silent) {
      setResult((previous) => ({ userId, session, groups: previous?.userId === userId && previous.session === session ? previous.groups : null, error: null, loading: true }));
    }
    try {
      while (current()) {
        const revision = favoriteRequestRevision();
        const groups = await fetchMyFavoritesApi(undefined, { includeCounts: true });
        if (!current()) return;
        // 旧 GET 不能复活已经取消的收藏；读取被并行操作作废后重试。
        if (revision !== favoriteRequestRevision()) continue;
        setResult({ userId, session, groups, error: null, loading: false });
        return;
      }
    } catch (error) {
      if (!current() || options?.silent) return;
      setResult((previous) => ({ userId, session, groups: previous?.userId === userId && previous.session === session ? previous.groups : null, loading: false, error: error instanceof Error ? error.message : '收藏加载失败' }));
    }
  }, [userId, session]);

  useEffect(() => {
    const tracker = request;
    void refresh();
    return () => { tracker.current++; };
  }, [refresh]);

  const changed = (type: 'library' | 'file' | 'beatmap', id: string, favorited: boolean) => {
    if (favorited) {
      void refresh();
    } else {
      request.current++;
      setResult((previous) => previous?.userId === userId && previous.session === apiSessionVersion() && previous.groups
        ? { ...previous, groups: removeFavorite(previous.groups, type, id), loading: false }
        : previous);
      void refresh();
    }
  };
  const visible = result?.userId === userId && result.session === apiSessionVersion() ? result : null;
  return { groups: visible?.groups ?? null, error: visible?.error ?? null, loading: visible?.loading ?? true, refresh, changed };
}
