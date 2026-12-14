import { parseChangelogEntryFromSearch } from '@/lib/changelog';
import { routeFromPath } from '@/lib/route';
import { useStore } from '@/store';

export type MascotTextSegment =
  | { type: 'text'; text: string }
  | { type: 'link'; label: string; href: string; external: boolean }
  | { type: 'timestamp'; label: string; timeMs: number };

const INTERNAL_ALLOWED_PATH =
  /^\/(?:$|editor$|workshop$|changelog$|beatmaps$|settings$|me$|user\/\d+$|mod-queue(?:\/\d+)?$|admin(?:\/[a-z]+)?$|l\/[23456789abcdefghjkmnpqrstuvwxyz]{4,12}$)/i;

/** 判断链接是否属于允许渲染的站内/桌面客户端路由或 osu.ppy.sh 安全链接。 */
export function classifyMascotHref(rawHref: string): { href: string; external: boolean } | null {
  const trimmed = rawHref.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    try {
      const parsed = new URL(trimmed, 'https://hitsoundbox.invalid');
      if (parsed.origin !== 'https://hitsoundbox.invalid') return null;
      const normalizedPath = parsed.pathname.replace(/\/+$/, '') || '/';
      if (!INTERNAL_ALLOWED_PATH.test(normalizedPath)) return null;
      return { href: normalizedPath + parsed.search + parsed.hash, external: false };
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && parsed.hostname === 'osu.ppy.sh') {
      return { href: parsed.href, external: true };
    }
  } catch {
    return null;
  }
  return null;
}

const LINK_RE = /\[([^\]]+)\]\(([^)\s]+)\)/g;
const TIMESTAMP_RE = /\b(\d{1,2}):([0-5]\d):(\d{3})\b/g;

function parseTimestampMatch(minutes: string, seconds: string, millis: string): number {
  return (Number(minutes) * 60 + Number(seconds)) * 1000 + Number(millis);
}

/** 从回复文本中提取标准 osu! 时间戳 `MM:SS:mmm`（按时间点去重，最多保留 6 个）。 */
export function extractMascotTimestamps(text: string): Array<{ label: string; timeMs: number }> {
  const seen = new Set<number>();
  const hits: Array<{ label: string; timeMs: number }> = [];
  TIMESTAMP_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TIMESTAMP_RE.exec(text)) !== null) {
    const timeMs = parseTimestampMatch(match[1], match[2], match[3]);
    if (!seen.has(timeMs)) {
      seen.add(timeMs);
      hits.push({ label: match[0], timeMs });
      if (hits.length >= 6) break;
    }
  }
  return hits;
}

function appendPlainOrTimestampSegments(
  out: MascotTextSegment[],
  chunk: string,
  enableTimestamps: boolean,
) {
  if (!chunk) return;
  if (!enableTimestamps) {
    out.push({ type: 'text', text: chunk });
    return;
  }

  let cursor = 0;
  TIMESTAMP_RE.lastIndex = 0;
  let tsMatch: RegExpExecArray | null;
  while ((tsMatch = TIMESTAMP_RE.exec(chunk)) !== null) {
    if (tsMatch.index > cursor) {
      out.push({ type: 'text', text: chunk.slice(cursor, tsMatch.index) });
    }
    out.push({
      type: 'timestamp',
      label: tsMatch[0],
      timeMs: parseTimestampMatch(tsMatch[1], tsMatch[2], tsMatch[3]),
    });
    cursor = tsMatch.index + tsMatch[0].length;
  }
  if (cursor < chunk.length) {
    out.push({ type: 'text', text: chunk.slice(cursor) });
  }
}

/** 把回复文本解析为纯文本、安全超链接与可选的编辑器时间点片段（非法链接降级为普通文本）。 */
export function parseMascotSegments(
  text: string,
  options?: { enableTimestamps?: boolean },
): MascotTextSegment[] {
  const enableTimestamps = Boolean(options?.enableTimestamps);
  const out: MascotTextSegment[] = [];
  let lastIndex = 0;
  LINK_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = LINK_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      appendPlainOrTimestampSegments(out, text.slice(lastIndex, match.index), enableTimestamps);
    }
    const label = match[1];
    const classified = classifyMascotHref(match[2]);
    if (classified) {
      out.push({
        type: 'link',
        label,
        href: classified.href,
        external: classified.external,
      });
    } else {
      appendPlainOrTimestampSegments(out, label, enableTimestamps);
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    appendPlainOrTimestampSegments(out, text.slice(lastIndex), enableTimestamps);
  }
  return out;
}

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
