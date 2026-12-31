import { useCallback, useEffect, useRef, useState } from 'react';
import { apiSessionVersion, searchOfficialBeatmapsApi } from '../lib/api';
import type { OfficialBeatmapHit } from '../types';

interface SearchScope {
  query: string;
  account: number | null;
  session: number;
  active: boolean;
  controller: AbortController | null;
  timer: ReturnType<typeof setTimeout> | null;
  usedCursors: Set<string>;
}
interface SearchState {
  scope: SearchScope;
  beatmaps: OfficialBeatmapHit[];
  nextCursor: string | null;
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

/** Independent public upstream search; sound filters and local pagination never enter its scope. */
export function useOfficialBeatmapSearch(query: string, account: number | null) {
  const term = query.trim();
  const session = apiSessionVersion();
  const [result, setResult] = useState<SearchState | null>(null);
  const scopeRef = useRef<SearchScope | null>(null);
  const load = useCallback(async (scope: SearchScope, cursor: string | null) => {
    if (!scope.active || scopeRef.current !== scope || scope.controller || scope.timer !== null) return;
    const controller = new AbortController();
    scope.controller = controller;
    const current = () => scope.active && scopeRef.current === scope &&
      !controller.signal.aborted && apiSessionVersion() === scope.session;
    setResult(previous => ({
      scope, beatmaps: previous?.scope === scope ? previous.beatmaps : [], nextCursor: cursor,
      loaded: previous?.scope === scope && previous.loaded, loading: true, error: null,
    }));
    try {
      const page = await searchOfficialBeatmapsApi(scope.query, cursor, { signal: controller.signal });
      if (!current()) return;
      if (page.nextCursor !== null && (page.nextCursor === cursor || scope.usedCursors.has(page.nextCursor))) {
        throw new Error('官网分页游标未前进，请重试');
      }
      if (cursor !== null) scope.usedCursors.add(cursor);
      setResult(previous => {
        const maps = new Map((cursor !== null && previous?.scope === scope ? previous.beatmaps : [])
          .map(map => [map.beatmapset_id, map]));
        for (const map of page.beatmaps) maps.set(map.beatmapset_id, map);
        return { scope, beatmaps: [...maps.values()], nextCursor: page.nextCursor, loaded: true, loading: false, error: null };
      });
    } catch (error) {
      if (!current()) return;
      setResult(previous => ({
        scope, beatmaps: previous?.scope === scope ? previous.beatmaps : [], nextCursor: cursor,
        loaded: previous?.scope === scope && previous.loaded, loading: false,
        error: error instanceof Error ? error.message : '官网谱面搜索失败，请重试',
      }));
    } finally {
      if (scope.controller === controller) scope.controller = null;
    }
  }, []);

  useEffect(() => {
    if (!term) { scopeRef.current = null; return; }
    const scope: SearchScope = { query: term, account, session, active: true, controller: null, timer: null, usedCursors: new Set() };
    scopeRef.current = scope;
    scope.timer = setTimeout(() => { scope.timer = null; void load(scope, null); }, 500);
    return () => {
      scope.active = false;
      if (scope.timer !== null) clearTimeout(scope.timer);
      scope.timer = null;
      scope.controller?.abort();
    };
  }, [term, account, session, load]);

  const visible = result?.scope.active && result.scope.query === term && result.scope.account === account && result.scope.session === session ? result : null;
  return {
    beatmaps: visible?.beatmaps ?? [], nextCursor: visible?.nextCursor ?? null,
    loaded: visible?.loaded ?? false, loading: term.length > 0 && (visible?.loading ?? true),
    error: visible?.error ?? null,
    loadMore: () => {
      const scope = scopeRef.current;
      // An old rendered callback cannot paginate a later A -> B -> A search.
      if (!visible || scope !== visible.scope || (visible.loaded && visible.nextCursor === null && !visible.error)) return;
      return load(scope, visible.nextCursor);
    },
  };
}
