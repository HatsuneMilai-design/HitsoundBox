const NativeURL = typeof globalThis.URL === 'function' ? globalThis.URL : null;

/** 仅允许合法的 http(s) URL，过滤 javascript:/data:/相对伪协议等非安全链接。 */
export function safeHttpUrl(
  raw: string | null | undefined,
  options?: { httpsOnly?: boolean },
): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const URLCtor = typeof globalThis.URL === 'function' ? globalThis.URL : NativeURL;
  if (!URLCtor) return undefined;
  try {
    const parsed = new URLCtor(trimmed);
    const allowed = options?.httpsOnly
      ? parsed.protocol === 'https:'
      : parsed.protocol === 'https:' || parsed.protocol === 'http:';
    return allowed ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}
