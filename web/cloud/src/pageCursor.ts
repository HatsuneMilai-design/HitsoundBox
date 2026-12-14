export const DETAIL_PAGE_SIZE = 50;
export type DetailCursor = [number, string | number];

export function readDetailCursor(request: Request, key: string, numericId = false): DetailCursor | null {
  const raw = new URL(request.url).searchParams.get(key);
  if (raw === null) return null;
  try {
    if (raw.length > 256) throw new Error();
    const v = JSON.parse(raw);
    if (Array.isArray(v) && v.length === 2 && Number.isSafeInteger(v[0]) && v[0] >= 0 &&
      (numericId ? Number.isSafeInteger(v[1]) && v[1] > 0 : typeof v[1] === 'string' && v[1].length > 0 && v[1].length <= 128)) return [v[0],v[1]];
  } catch { /* invalid request */ }
  throw Object.assign(new Error('分页游标无效'), { status: 422 });
}

export function detailPage<T>(rows: T[], key: (row: T) => DetailCursor) {
  const items = rows.slice(0, DETAIL_PAGE_SIZE);
  return { items, nextCursor: rows.length > items.length ? JSON.stringify(key(items[items.length - 1])) : null };
}
