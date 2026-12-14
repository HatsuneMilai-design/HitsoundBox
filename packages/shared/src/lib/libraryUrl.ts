/**
 * 首页浏览状态的 URL 表示（库 / 用户 / 目录 / 全站搜索 / 目录筛选）。
 *
 * 只接受可重建的短参数；`normalizeLibraryQuery` 同时给前端登录回跳和
 * Worker 的 safeNextPath 使用，保证两端只保留同一组字段。
 */
export interface LibraryFilters {
  format: string;
  minSizeKb: string;
  maxSizeKb: string;
  minDur: string;
  maxDur: string;
  tag: string;
  sort: string;
  minRating: string;
  libSort: string;
}

export const EMPTY_LIBRARY_FILTERS: LibraryFilters = {
  format: '', minSizeKb: '', maxSizeKb: '', minDur: '', maxDur: '', tag: '', sort: '', minRating: '', libSort: '',
};

export interface LibraryUrlState {
  /** /community/<id> 形式的单个社区库；与 user 二选一。 */
  library: number | null;
  /** 用户层（合并该用户的全部公开库）；与 library 二选一。 */
  user: number | null;
  /** null = 未选择目录；'' = 根目录（未分类）；其余为分类路径。 */
  category: string | null;
  /** 全站搜索关键词。 */
  q: string;
  /** 当前目录文件名筛选。 */
  filter: string;
  /** 全站搜索的筛选条件（空串 = 不限）。 */
  filters: LibraryFilters;
}

const ID_RE = /^[1-9]\d{0,11}$/;
const MAX_TEXT = 200;
const MAX_CATEGORY = 512;

const hasControl = (value: string) => {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

const text = (value: string | null, max: number) =>
  value != null && value.length <= max && !hasControl(value) ? value : null;

const readId = (params: URLSearchParams, key: string): number | null => {
  const raw = params.get(key);
  return raw && ID_RE.test(raw) ? Number(raw) : null;
};

const numericText = (value: string | null): string =>
  value != null && /^\d+(?:\.\d+)?$/.test(value) && Number(value) > 0 ? value : '';

const enumText = (value: string | null, allowed: readonly string[]): string =>
  value != null && allowed.includes(value) ? value : '';

export function parseLibraryUrl(search: string): LibraryUrlState {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const library = readId(params, 'library');
  const user = library == null ? readId(params, 'user') : null;
  const rawCategory = params.get('category');
  const category = rawCategory == null ? null : text(rawCategory, MAX_CATEGORY);
  return {
    library,
    user,
    category,
    q: text(params.get('q'), MAX_TEXT)?.trim() ?? '',
    filter: text(params.get('filter'), MAX_TEXT)?.trim() ?? '',
    filters: {
      format: enumText(params.get('format'), ['wav', 'ogg', 'mp3']),
      minSizeKb: numericText(params.get('minKb')),
      maxSizeKb: numericText(params.get('maxKb')),
      minDur: numericText(params.get('minDur')),
      maxDur: numericText(params.get('maxDur')),
      tag: text(params.get('tag'), MAX_TEXT)?.trim() ?? '',
      sort: enumText(params.get('sort'), ['downloads', 'plays', 'size', 'duration']),
      minRating: enumText(params.get('minRating'), ['3', '4', '4.5']),
      libSort: enumText(params.get('libSort'), ['rating', 'downloads', 'newest']),
    },
  };
}

/** 生成不带 `?` 的规范 query；没有内容时返回空串。 */
export function buildLibraryQuery(state: Partial<LibraryUrlState>): string {
  const params = new URLSearchParams();
  if (state.library != null && Number.isSafeInteger(state.library) && state.library > 0) {
    params.set('library', String(state.library));
  } else if (state.user != null && Number.isSafeInteger(state.user) && state.user > 0) {
    params.set('user', String(state.user));
  }
  if (state.category !== null && state.category !== undefined) params.set('category', state.category);
  const q = (state.q ?? '').trim();
  const filter = (state.filter ?? '').trim();
  if (q) params.set('q', q);
  if (filter) params.set('filter', filter);
  const f = state.filters;
  if (f) {
    if (f.format) params.set('format', f.format);
    if (f.minSizeKb) params.set('minKb', f.minSizeKb);
    if (f.maxSizeKb) params.set('maxKb', f.maxSizeKb);
    if (f.minDur) params.set('minDur', f.minDur);
    if (f.maxDur) params.set('maxDur', f.maxDur);
    const tag = f.tag.trim();
    if (tag) params.set('tag', tag);
    if (f.sort) params.set('sort', f.sort);
    if (f.minRating) params.set('minRating', f.minRating);
    if (f.libSort) params.set('libSort', f.libSort);
  }
  return params.toString();
}

/** 登录回跳 / Worker 白名单共用的规范化入口。 */
export function normalizeLibraryQuery(search: string): string {
  return buildLibraryQuery(parseLibraryUrl(search));
}
