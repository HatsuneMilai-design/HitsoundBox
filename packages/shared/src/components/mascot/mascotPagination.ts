const DEFAULT_MAX_CHARS_PER_PAGE = 115;
const ORPHAN_TOLERANCE_CHARS = 18;
const SHORT_INTRO_MERGE_MAX = 28;

const ATOMIC_TOKEN_RE = /\[[^\]]+\]\([^)\s]+\)|\b\d{1,2}:[0-5]\d:\d{3}\b/g;

function stripControlChars(input: string): string {
  let out = '';
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code === 10 || code === 9 || (code >= 32 && code !== 127)) {
      out += ch;
    }
  }
  return out;
}

/**
 * 兜底清洗回复里残留的 AI 排版符号（加粗/反引号/标题/列表/长破折号），
 * 同时完整保留 `[文字](链接)`、`MM:SS:mmm` 时间点与 `……`。
 */
export function sanitizeMascotDisplayText(raw: string): string {
  const normalized = stripControlChars(String(raw ?? ''))
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!normalized) return '……';

  const savedLinks: string[] = [];
  let text = normalized.replace(/\[[^\]]+\]\([^)\s]+\)/g, (match) => {
    const idx = savedLinks.length;
    savedLinks.push(match);
    return `\uE000LINK${idx}\uE001`;
  });

  text = text
    .replace(/^[ \t]*```[^\n]*\n?/gm, '')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/(?<![A-Za-z0-9_])__([^_\n]+?)__(?![A-Za-z0-9_])/g, '$1')
    .replace(/`([^`\n]+?)`/g, '$1')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*(?:[-*•]|[0-9]{1,2}\.)[ \t]+/gm, '')
    .replace(/—{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n');

  text = text.replace(/\uE000LINK(\d+)\uE001/g, (_, idxStr: string) => {
    const idx = Number(idxStr);
    return savedLinks[idx] ?? '';
  });

  return text.trim() || '……';
}

function findAtomicSpans(text: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  ATOMIC_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATOMIC_TOKEN_RE.exec(text)) !== null) {
    spans.push({ start: match.index, end: match.index + match[0].length });
  }
  return spans;
}

function findSafeBreakpoint(text: string, maxLen: number): number {
  const spans = findAtomicSpans(text);
  const insideAtom = (idx: number) => spans.find((s) => idx > s.start && idx < s.end);
  const minIdx = Math.max(1, Math.floor(maxLen * 0.45));

  for (let i = maxLen; i >= minIdx; i -= 1) {
    if (text[i - 1] === '\n' && !insideAtom(i)) return i;
  }
  for (let i = maxLen; i >= minIdx; i -= 1) {
    if ('。！？!?'.includes(text[i - 1]) && !insideAtom(i)) return i;
  }
  for (let i = maxLen; i >= minIdx; i -= 1) {
    if ('，,；; '.includes(text[i - 1]) && !insideAtom(i)) return i;
  }

  const blocker = insideAtom(maxLen);
  if (blocker) {
    if (blocker.start >= Math.max(1, Math.floor(maxLen * 0.25))) {
      return blocker.start;
    }
    return blocker.end;
  }
  return maxLen;
}

function adjustSurrogateBoundary(text: string, idx: number): number {
  if (idx <= 0 || idx >= text.length) return idx;
  const prev = text.charCodeAt(idx - 1);
  const next = text.charCodeAt(idx);
  if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
    return idx - 1 > 0 ? idx - 1 : idx + 1;
  }
  return idx;
}

function splitLongParagraph(paragraph: string, maxLen: number): string[] {
  const chunks: string[] = [];
  let remaining = paragraph.trim();

  while (remaining.length > maxLen + ORPHAN_TOLERANCE_CHARS) {
    const rawCut = adjustSurrogateBoundary(remaining, findSafeBreakpoint(remaining, maxLen));
    const cut = Math.max(1, Math.min(remaining.length, rawCut));
    const head = remaining.slice(0, cut).trim();
    if (head) chunks.push(head);
    remaining = remaining.slice(cut).trimStart();
  }

  if (remaining.trim()) {
    chunks.push(remaining.trim());
  }
  return chunks;
}

/**
 * 将十云的长回复按自然段与安全断句拆分为适合单气泡翻阅的多页文本（每页约 80–120 字）。
 * 优先保证一条审图问题占一页，绝不从 `[文字](链接)` 或 `MM:SS:mmm` 时间点中间切断。
 */
export function paginateMascotReply(
  raw: string,
  options?: { maxCharsPerPage?: number; sanitize?: boolean },
): string[] {
  const maxLen = Math.max(40, Math.floor(options?.maxCharsPerPage ?? DEFAULT_MAX_CHARS_PER_PAGE));
  const shouldSanitize = options?.sanitize !== false;

  const text = shouldSanitize
    ? sanitizeMascotDisplayText(raw)
    : stripControlChars(String(raw ?? ''))
        .replace(/\r\n?/g, '\n')
        .trim() || '……';

  const paragraphs = text
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (paragraphs.length === 0) return ['……'];
  if (paragraphs.length === 1 && paragraphs[0].length <= maxLen + ORPHAN_TOLERANCE_CHARS) {
    return [paragraphs[0]];
  }

  const pages: string[] = [];
  for (const para of paragraphs) {
    const chunks =
      para.length <= maxLen + ORPHAN_TOLERANCE_CHARS ? [para] : splitLongParagraph(para, maxLen);
    for (const chunk of chunks) {
      const prev = pages[pages.length - 1];
      if (prev && prev.length <= SHORT_INTRO_MERGE_MAX && prev.length + 2 + chunk.length <= maxLen) {
        pages[pages.length - 1] = `${prev}\n\n${chunk}`;
      } else {
        pages.push(chunk);
      }
    }
  }

  return pages.length > 0 ? pages : ['……'];
}
