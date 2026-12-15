import { useCallback, useEffect, useRef, useState } from 'react';
import { appendProfileBeatmaps, fetchProfileBeatmapCountsApi, fetchProfileBeatmapsApi } from '@/lib/profileBeatmaps';
import type { ProfileBeatmap, ProfileBeatmapCounts, ProfileBeatmapType } from '@/types';

interface BeatmapsState {
  osuId: number;
  type: ProfileBeatmapType;
  beatmaps: ProfileBeatmap[];
  nextOffset: number | null;
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

interface RequestScope {
  osuId: number;
  type: ProfileBeatmapType;
  active: boolean;
  controller: AbortController | null;
}

export function useProfileBeatmaps(osuId: number, type: ProfileBeatmapType) {
  const [result, setResult] = useState<BeatmapsState | null>(null);
  const scopeRef = useRef<RequestScope | null>(null);
  const load = useCallback(async (offset: number) => {
    const scope = scopeRef.current;
    if (!scope?.active || scope.osuId !== osuId || scope.type !== type || scope.controller) return;
    const controller = new AbortController();
    scope.controller = controller;
    let requestOffset = offset;
    const current = () => scope.active && scopeRef.current === scope && !controller.signal.aborted;
    setResult((previous) => ({
      osuId, type,
      beatmaps: offset > 0 && previous?.osuId === osuId && previous.type === type ? previous.beatmaps : [],
      nextOffset: offset,
      loaded: offset > 0,
      loading: true,
      error: null,
    }));
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const page = await fetchProfileBeatmapsApi(osuId, type, requestOffset, controller.signal);
        if (!current()) return;
        if (page.nextOffset !== null && (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= requestOffset)) {
          throw new Error('谱面分页数据无效，请重试');
        }
        // 官网 ranked 列表可能含 approved；空过滤页不能说明没有 Ranked 图。
        // 连续最多查四页，避免一次进入主页无界拉取大量官网列表。
        if (page.beatmaps.length === 0 && page.nextOffset !== null && attempt < 3) {
          requestOffset = page.nextOffset;
          continue;
        }
        setResult((previous) => ({
          osuId, type,
          beatmaps: appendProfileBeatmaps(offset > 0 && previous?.osuId === osuId && previous.type === type ? previous.beatmaps : [], page.beatmaps),
          nextOffset: page.nextOffset,
          loaded: true,
          loading: false,
          error: null,
        }));
        break;
      }
    } catch (error) {
      if (!current()) return;
      setResult((previous) => ({
        osuId, type,
        beatmaps: previous?.osuId === osuId && previous.type === type ? previous.beatmaps : [],
        nextOffset: requestOffset,
        loaded: offset > 0,
        loading: false,
        error: error instanceof Error ? error.message : '谱面加载失败',
      }));
    } finally {
      if (scope.controller === controller) scope.controller = null;
    }
  }, [osuId, type]);

  useEffect(() => {
    const scope: RequestScope = { osuId, type, active: true, controller: null };
    scopeRef.current = scope;
    void load(0);
    return () => {
      scope.active = false;
      scope.controller?.abort();
    };
  }, [osuId, type, load]);

  const visible = result?.osuId === osuId && result.type === type ? result : null;
  return {
    beatmaps: visible?.beatmaps ?? [],
    nextOffset: visible?.nextOffset ?? null,
    loaded: visible?.loaded ?? false,
    loading: visible?.loading ?? true,
    error: visible?.error ?? null,
    loadMore: () => load(visible?.nextOffset ?? 0),
  };
}

export function useProfileBeatmapCounts(osuId: number, enabled = true): ProfileBeatmapCounts | null {
  const [result, setResult] = useState<{ osuId: number; counts: ProfileBeatmapCounts | null } | null>(null);
  useEffect(() => {
    if (!enabled || !Number.isSafeInteger(osuId) || osuId <= 0) return;
    const controller = new AbortController();
    void fetchProfileBeatmapCountsApi(osuId, controller.signal)
      .then((counts) => {
        if (!controller.signal.aborted) setResult({ osuId, counts });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ osuId, counts: null });
      });
    return () => controller.abort();
  }, [osuId, enabled]);
  return enabled && result?.osuId === osuId ? result.counts : null;
}
