import { parseChangelogEntryFromSearch } from '@/lib/changelog';
import { routeFromPath } from '@/lib/route';
import { useStore } from '@/store';
import { classifyMascotHref } from './mascotLinkParser';

export * from './mascotLinkParser';

/** 桌面客户端内 SPA 导航；首页查询参数通过 history + libraryNavigationRevision 同步生效。 */
export function navigateMascotLink(href: string): boolean {
  const classified = classifyMascotHref(href);
  if (!classified || classified.external) return false;
  if (typeof window === 'undefined') return false;

  const url = new URL(classified.href, window.location.origin);
  if (url.pathname === '/') {
    const ok = useStore.getState().setRoute({ view: 'library', viewUserId: null });
    if (!ok) return false;
    const targetUrl = url.pathname + url.search + url.hash;
    window.history.pushState(null, '', targetUrl);
    useStore.setState((s) => ({ libraryNavigationRevision: s.libraryNavigationRevision + 1 }));
    return true;
  }

  const parsedRoute = routeFromPath(url.pathname);
  const ok = useStore.getState().setRoute(parsedRoute);
  if (ok && parsedRoute.view === 'changelog') {
    const entryId = parseChangelogEntryFromSearch(url.search);
    if (entryId) {
      useStore.setState({ changelogTargetId: entryId });
    }
  }
  return ok;
}
