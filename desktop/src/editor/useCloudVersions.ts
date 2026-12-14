import { useCallback, useEffect, useRef, useState } from 'react';
import type { CloudApi, CloudSaveList } from './cloud/cloudApi';

/** 历史菜单与发送窗口共用单文件版本页；身份／文件切换隔离旧结果。 */
export function useCloudVersions(api: CloudApi, userId: number, fileKey: string | null, refreshKey?: unknown) {
  const scopeRef = useRef<{ active: boolean; pending: boolean; controller: AbortController; fileKey: string | null; userId: number } | null>(null);
  const [state, setState] = useState<{ fileKey: string | null; userId: number; page: CloudSaveList | null; loading: boolean; error: string | null } | null>(null);
  const load = useCallback(async (cursor?: string) => {
    const scope = scopeRef.current;
    if (!scope?.active || scope.pending || !fileKey || scope.fileKey !== fileKey || scope.userId !== userId) return;
    scope.pending = true;
    const current = () => scope.active && scopeRef.current === scope;
    setState(previous => ({ fileKey, userId, page: cursor && previous?.fileKey === fileKey && previous.userId === userId ? previous.page : null, loading: true, error: null }));
    try {
      const page = await api.listSaves({ fileKey, ...(cursor ? { cursor } : {}) }, scope.controller.signal);
      if (!current()) return;
      if (cursor && page.nextCursor === cursor) throw new Error('历史分页未前进，请刷新后重试');
      setState(previous => {
        const saves = cursor && previous?.page ? [...previous.page.saves, ...page.saves] : page.saves;
        return { fileKey, userId, page: { ...page, saves: [...new Map(saves.map(save => [save.id, save])).values()] }, loading: false, error: null };
      });
    } catch (error) {
      if (current()) setState(previous => ({ fileKey, userId, page: previous?.fileKey === fileKey && previous.userId === userId ? previous.page : null, loading: false, error: error instanceof Error ? error.message : '历史读取失败' }));
    } finally { scope.pending = false; }
  }, [api, userId, fileKey]);
  useEffect(() => {
    const scope = { active: true, pending: false, controller: new AbortController(), fileKey, userId };
    scopeRef.current = scope;
    void load();
    return () => { scope.active = false; scope.controller.abort(); };
  }, [api, userId, fileKey, refreshKey, load]);
  const visible = state?.fileKey === fileKey && state.userId === userId ? state : null;
  return { saves: visible?.page?.saves ?? [], loading: visible?.loading ?? !!fileKey, error: visible?.error ?? null,
    nextCursor: visible?.page?.nextCursor ?? null, loadMore: () => load(visible?.page?.nextCursor ?? undefined), refresh: () => load() };
}
