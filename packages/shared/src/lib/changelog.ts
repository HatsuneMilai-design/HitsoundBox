export type ChangelogKind = 'feature' | 'improvement' | 'fix';
export type ChangelogVisibility = 'public' | 'admin';
export interface ChangelogEntry {
  id: string;
  /** 北京时间日期；项目初期没有保留日期时为null。 */
  date: string | null;
  time: string | null;
  timeSource: 'release' | 'record' | 'unknown';
  kind: ChangelogKind;
  areas: readonly string[];
  title: string;
  items: readonly string[];
  visibility?: ChangelogVisibility;
}

export const ADMIN_CHANGELOG_AREA_RE = /^(?:管理后台|网站管理|后台管理)$/;

export function isAdminOnlyChangelogEntry(
  entry: Pick<ChangelogEntry, 'visibility' | 'areas'>,
): boolean {
  return entry.visibility === 'admin' || entry.areas.some((area) => ADMIN_CHANGELOG_AREA_RE.test(area.trim()));
}

export function filterVisibleChangelogEntries(
  entries: readonly ChangelogEntry[],
  isAdmin: boolean,
): ChangelogEntry[] {
  return isAdmin ? [...entries] : entries.filter((entry) => !isAdminOnlyChangelogEntry(entry));
}
export interface ChangelogFilter { query: string; kind: ChangelogKind | 'all'; month: string }
export const CHANGELOG_KINDS: readonly { value: ChangelogKind | 'all'; label: string }[] = [
  { value: 'all', label: '全部更新' }, { value: 'feature', label: '新功能' },
  { value: 'improvement', label: '体验改进' }, { value: 'fix', label: '问题修复' },
];
export function filterChangelog(entries: readonly ChangelogEntry[], filter: ChangelogFilter): ChangelogEntry[] {
  const query = filter.query.trim().toLowerCase();
  return entries.filter(entry => {
    if (filter.kind !== 'all' && entry.kind !== filter.kind) return false;
    if (filter.month === 'early' ? entry.date !== null : filter.month !== 'all' && !entry.date?.startsWith(filter.month)) return false;
    return !query || [entry.title, ...entry.items, ...entry.areas, entry.date ?? '项目建立初期', entry.time ?? '时间未记录'].join(' ').toLowerCase().includes(query);
  });
}
export interface ChangelogDay { id: string; date: string | null; entries: ChangelogEntry[] }
export function groupChangelog(entries: readonly ChangelogEntry[]): ChangelogDay[] {
  const groups = new Map<string, ChangelogDay>();
  for (const entry of entries) {
    const id = entry.date ?? 'early';
    if (!groups.has(id)) groups.set(id, { id, date: entry.date, entries: [] });
    groups.get(id)!.entries.push(entry);
  }
  return [...groups.values()];
}
export function monthOptions(entries: readonly ChangelogEntry[]): { value: string; label: string }[] {
  const months = [...new Set(entries.flatMap(entry => entry.date ? [entry.date.slice(0, 7)] : []))].sort().reverse();
  return [{ value: 'all', label: '全部时间' }, ...months.map(value => ({ value, label: `${value.slice(0, 4)}年${Number(value.slice(5))}月` })),
    ...(entries.some(entry => entry.date === null) ? [{ value: 'early', label: '项目初期' }] : [])];
}
export function formatChangelogDate(date: string | null): string {
  return date ? `${date.slice(0, 4)}年${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日` : '项目建立初期';
}
export function changelogTimeLabel(entry: Pick<ChangelogEntry, 'time' | 'timeSource'>): string {
  if (!entry.time) return '时间未记录';
  return entry.timeSource === 'record' ? `记录时间 ${entry.time}` : entry.time;
}
export function changelogWeekday(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return ['星期日','星期一','星期二','星期三','星期四','星期五','星期六'][new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}

export const CHANGELOG_ENTRY_ID_RE = /^[a-z0-9][a-z0-9-]{0,120}$/i;

export function normalizeChangelogEntryId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return CHANGELOG_ENTRY_ID_RE.test(trimmed) ? trimmed : null;
}

/** 从 URL query (?entry=<id>) 或 hash (#changelog-entry-<id> / #<id>) 提取合法的更新项 ID。 */
export function parseChangelogEntryFromSearch(search: string, hash = ''): string | null {
  if (search) {
    const query = search.startsWith('?') ? search.slice(1) : search;
    const params = new URLSearchParams(query);
    const fromQuery = normalizeChangelogEntryId(params.get('entry'));
    if (fromQuery) return fromQuery;
  }
  if (hash) {
    const cleaned = hash.startsWith('#') ? hash.slice(1) : hash;
    const stripped = cleaned.startsWith('changelog-entry-') ? cleaned.slice('changelog-entry-'.length) : cleaned;
    const fromHash = normalizeChangelogEntryId(stripped);
    if (fromHash) return fromHash;
  }
  return null;
}

export function buildChangelogUrl(entryId?: string | null): string {
  const id = normalizeChangelogEntryId(entryId);
  return id ? `/changelog?entry=${encodeURIComponent(id)}` : '/changelog';
}

export function isValidChangelogEntry(raw: unknown): raw is ChangelogEntry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const e = raw as Record<string, unknown>;
  if (!normalizeChangelogEntryId(typeof e.id === 'string' ? e.id : null)) return false;
  if (typeof e.title !== 'string' || !e.title.trim()) return false;
  if (e.kind !== 'feature' && e.kind !== 'improvement' && e.kind !== 'fix') return false;
  if (e.date !== null && (typeof e.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date))) return false;
  if (e.time !== null && (typeof e.time !== 'string' || !/^\d{2}:\d{2}:\d{2}$/.test(e.time))) return false;
  if (e.timeSource !== 'release' && e.timeSource !== 'record' && e.timeSource !== 'unknown') return false;
  if (!Array.isArray(e.areas) || !e.areas.every((a) => typeof a === 'string')) return false;
  if (!Array.isArray(e.items) || e.items.length === 0 || !e.items.every((item) => typeof item === 'string')) return false;
  if (e.visibility !== undefined && e.visibility !== 'public' && e.visibility !== 'admin') return false;
  return true;
}

/** 合并远端最新更新日志与本地静态备份：优先保留远端最新版本，剔除后台已删除条目并按 id 去重。 */
export function mergeChangelogEntries(
  remote: readonly unknown[],
  local: readonly ChangelogEntry[],
  deletedIds?: readonly string[],
): ChangelogEntry[] {
  const deleted = new Set(deletedIds ?? []);
  const seen = new Set<string>();
  const merged: ChangelogEntry[] = [];
  for (const item of remote) {
    if (!isValidChangelogEntry(item) || deleted.has(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  for (const item of local) {
    if (deleted.has(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
}
