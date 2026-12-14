/** 试听板持久化边界：仅保留可试听来源，并限制整个映射的 UTF-8 字节数。 */
const BOARD_KEY_RE = /^[a-z-]+$/;
const BOARD_KEY_MAX = 64;
const BOARD_VALUE_MAX = 500;
const BOARD_MAPPING_BYTES_MAX = 64 * 1024;

export type BoardMapping = Record<string, { source: 'official' | 'community'; path?: string; url?: string }>;
type MappingResult = { mapping: BoardMapping; error?: never } | { error: string; mapping?: never };

export function normalizeBoardMapping(mapping: unknown): MappingResult {
  if (typeof mapping !== 'object' || mapping === null || Array.isArray(mapping)) {
    return { error: 'mapping 需为对象' };
  }
  const entries = Object.entries(mapping);
  if (entries.length > 64) return { error: 'mapping 键过多（≤64）' };
  const normalized: BoardMapping = {};
  for (const [key, value] of entries) {
    if (key.length > BOARD_KEY_MAX || !BOARD_KEY_RE.test(key)) {
      return { error: '按键名需为不超过 64 个小写字母或连字符' };
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return { error: `按键 ${key} 的 source 需为 official 或 community` };
    }
    const candidate = value as Record<string, unknown>;
    if (candidate.source !== 'official' && candidate.source !== 'community') {
      return { error: `按键 ${key} 的 source 需为 official 或 community` };
    }
    const path = typeof candidate.path === 'string' ? candidate.path : undefined;
    const url = typeof candidate.url === 'string' ? candidate.url : undefined;
    if (!path && !url) return { error: `按键 ${key} 需要 path 或 url` };
    if ((path?.length ?? 0) > BOARD_VALUE_MAX || (url?.length ?? 0) > BOARD_VALUE_MAX) {
      return { error: `按键 ${key} 的 path / url 过长（≤${BOARD_VALUE_MAX} 字符）` };
    }
    normalized[key] = {
      source: candidate.source,
      ...(path !== undefined ? { path } : {}),
      ...(url !== undefined ? { url } : {}),
    };
  }
  if (new TextEncoder().encode(JSON.stringify(normalized)).byteLength > BOARD_MAPPING_BYTES_MAX) {
    return { error: 'mapping 总大小过大（≤64 KiB）' };
  }
  return { mapping: normalized };
}
