import { useEffect, useRef, useState } from 'react';
import { useStore } from '@/store';
import { buildLibraryQuery, EMPTY_LIBRARY_FILTERS, parseLibraryUrl, type LibraryFilters } from '@/lib/libraryUrl';

/**
 * 把首页的库 / 用户 / 目录 / 全站搜索 / 目录筛选同步到地址栏。
 * 只在首页生效；其它页面由 route.ts 管路径。
 */
export function useLibraryUrlState() {
  const libraryScope = useStore((s) => s.libraryScope);
  const selectedCategory = useStore((s) => s.selectedCategory);
  const search = useStore((s) => s.search);
  // 登录态落定会把库范围重置为官方；地址是用户意图，身份变化后要重新应用。
  const identity = useStore((s) => `${s.user?.id ?? ''}:${s.user?.role ?? ''}:${s.user?.status ?? ''}`);
  const navigationRevision = useStore((s) => s.libraryNavigationRevision);
  const [globalQuery, setGlobalQuery] = useState('');
  const [searchFilters, setSearchFilters] = useState<LibraryFilters>(EMPTY_LIBRARY_FILTERS);
  const skipNextWrite = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const apply = (fromPopstate: boolean) => {
      // 必须在 setState 之前置位：Zustand 的外部 store 通知可能在同一 effect
      // 提交里触发同步重渲染，否则旧的 store 状态会先把地址写成空。
      skipNextWrite.current = true;
      const state = parseLibraryUrl(window.location.search);
      const scope = state.library != null ? { kind: 'community' as const, id: state.library }
        : state.user != null ? { kind: 'user' as const, id: state.user } : 'official';
      const current = useStore.getState();
      const sameTarget = JSON.stringify(current.libraryScope) === JSON.stringify(scope) && current.selectedCategory === state.category;
      useStore.setState({
        libraryScope: scope, selectedCategory: state.category, search: state.filter,
        selectedSound: sameTarget ? current.selectedSound : null,
      });
      setGlobalQuery(state.q);
      setSearchFilters(state.filters);
      // popstate 时地址本身已经是目标值；等本轮 state 落定后再允许后续用户操作写回。
      if (fromPopstate) setTimeout(() => { skipNextWrite.current = false; }, 0);
    };
    apply(false);
    const onPop = () => {
      if (window.location.pathname === '/') apply(true);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [identity, navigationRevision]);

  useEffect(() => {
    if (typeof window === 'undefined' || window.location.pathname !== '/') return;
    if (skipNextWrite.current) {
      skipNextWrite.current = false;
      return;
    }
    const query = buildLibraryQuery({
      library: libraryScope !== 'official' && libraryScope.kind === 'community' ? libraryScope.id : null,
      user: libraryScope !== 'official' && libraryScope.kind === 'user' ? libraryScope.id : null,
      category: selectedCategory,
      q: globalQuery,
      filter: search,
      filters: searchFilters,
    });
    // login_error 由 App 读取后再删除；这里先保留，避免登录失败提示被地址同步吃掉。
    const loginError = new URLSearchParams(window.location.search).get('login_error');
    const nextSearch = `${query}${loginError ? `${query ? '&' : ''}login_error=${encodeURIComponent(loginError)}` : ''}`;
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) window.history.replaceState(null, '', nextUrl);
  }, [libraryScope, selectedCategory, search, globalQuery, searchFilters]);

  return { globalQuery, setGlobalQuery, searchFilters, setSearchFilters };
}
