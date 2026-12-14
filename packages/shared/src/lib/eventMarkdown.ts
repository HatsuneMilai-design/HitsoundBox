/**
 * eventMarkdown.ts — 活动动态 / 论坛文章的安全 Markdown 与视频嵌入解析器（零 innerHTML，纯 AST）。
 *
 * 支持语法：
 * - 标题（# / ## / ###）、分隔线（---）、引用（>）、无序/有序列表、围栏代码块（```）
 * - 行内：加粗（**）、斜体（*）、行内代码（`）、链接（[text](url)）、图片（![alt](url)）
 * - 视频嵌入：
 *   - 显式语法：@[video](url) 或 ![video](url)
 *   - 独占一行的 Bilibili / YouTube 视频链接或 BV 号链接
 *
 * 安全性：
 * - 图片仅放行同源 `/api/events/media/...` 与 `https://` URL（拒绝 javascript: / data: / //）。
 * - 链接仅放行 `http://` / `https://` 或站内允许路径。
 * - 视频播放器 iframe 仅生成白名单主机（player.bilibili.com / www.youtube-nocookie.com）。
 */

export type VideoProvider = 'bilibili' | 'youtube';

export interface ParsedVideoEmbed {
  provider: VideoProvider;
  videoId: string;
  embedUrl: string;
  sourceUrl: string;
  label: string;
}

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'code'; text: string }
  | { type: 'link'; label: string; href: string }
  | { type: 'image'; alt: string; src: string }
  | { type: 'timestamp'; raw: string; timeMs: number };

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; children: InlineNode[] }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'blockquote'; lines: InlineNode[][] }
  | { type: 'list'; ordered: boolean; items: InlineNode[][] }
  | { type: 'code'; lang: string; code: string }
  | { type: 'hr' }
  | { type: 'image'; alt: string; src: string }
  | { type: 'video'; embed: ParsedVideoEmbed };

const BVID_RE = /\b(BV[0-9A-Za-z]{10})\b/;
const YT_ID_RE = /^[0-9A-Za-z_-]{11}$/;
const SAFE_EVENT_MEDIA_RE = /^\/api\/events\/media\/[0-9a-f-]{36}\.(?:jpg|png|webp|gif)$/i;

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** 允许的图片地址：同源活动图片或 osu! 官方图片。 */
export function sanitizeEventImageUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s || hasControlChars(raw)) return null;
  if (SAFE_EVENT_MEDIA_RE.test(s)) return s;
  if (!/^https:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' && !u.username && !u.password && !u.port && ['a.ppy.sh', 'assets.ppy.sh'].includes(u.hostname)) return u.toString();
  } catch {
    /* ignore */
  }
  return null;
}

/** 允许的普通链接地址：http(s) 外链或安全站内相对路径（拒绝 // 协议相对路径）。 */
export function sanitizeEventLinkUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s || hasControlChars(raw)) return null;
  if (s.startsWith('/')) {
    if (s.includes('\\') || s.startsWith('//')) return null;
    return new URL(s, 'https://hitsoundbox.invalid').origin === 'https://hitsoundbox.invalid' ? s : null;
  }
  if (!/^https?:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * 解析 B站（BV 号 / bilibili.com 链接 / player.bilibili.com 链接）或 YouTube 链接为安全白名单 iframe 地址。
 */
export function parseVideoEmbedUrl(raw: string): ParsedVideoEmbed | null {
  const s = raw.trim();
  if (!s || s.length > 512 || hasControlChars(s) || /\s/.test(s)) return null;

  // 允许管理员直接填裸 BV 号，例如 BV1xx411c7mD
  if (/^BV[0-9A-Za-z]{10}$/.test(s)) {
    return {
      provider: 'bilibili',
      videoId: s,
      embedUrl: `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(s)}&page=1&high_quality=1&danmaku=0&autoplay=0`,
      sourceUrl: `https://www.bilibili.com/video/${encodeURIComponent(s)}`,
      label: `哔哩哔哩视频 ${s}`,
    };
  }

  if (!/^https?:\/\//i.test(s)) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();

  // Bilibili
  if (
    host === 'www.bilibili.com' ||
    host === 'bilibili.com' ||
    host === 'm.bilibili.com' ||
    host === 'player.bilibili.com'
  ) {
    let bvid = u.searchParams.get('bvid') ?? '';
    if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) {
      const m = BVID_RE.exec(u.pathname);
      bvid = m ? m[1] : '';
    }
    if (!bvid) return null;
    const rawPage = Number(u.searchParams.get('p') ?? u.searchParams.get('page') ?? '1');
    const page = Number.isInteger(rawPage) && rawPage >= 1 && rawPage <= 999 ? rawPage : 1;
    return {
      provider: 'bilibili',
      videoId: bvid,
      embedUrl: `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvid)}&page=${page}&high_quality=1&danmaku=0&autoplay=0`,
      sourceUrl: `https://www.bilibili.com/video/${encodeURIComponent(bvid)}${page > 1 ? `?p=${page}` : ''}`,
      label: `哔哩哔哩视频 ${bvid}`,
    };
  }

  // YouTube
  if (
    host === 'www.youtube.com' ||
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtu.be' ||
    host === 'www.youtube-nocookie.com' ||
    host === 'youtube-nocookie.com'
  ) {
    let id = '';
    if (host === 'youtu.be') {
      id = u.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
    } else if (u.pathname === '/watch') {
      id = u.searchParams.get('v') ?? '';
    } else {
      const m = /^\/(?:embed|shorts|live)\/([0-9A-Za-z_-]{11})(?:\/|$)/.exec(u.pathname);
      if (m) id = m[1];
    }
    if (!YT_ID_RE.test(id)) return null;
    return {
      provider: 'youtube',
      videoId: id,
      embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?rel=0`,
      sourceUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,
      label: `YouTube 视频 ${id}`,
    };
  }

  return null;
}

const OSU_TIMESTAMP_RE = /(?<!\d)(\d{1,2}):([0-5]\d)[:.](\d{3})(?:\s*\([0-9,\s]+\))?(?:\s*-)?(?!\d)/g;

/** 将毫秒数格式化为 osu! 编辑器时间轴（MM:SS:mmm）。 */
export function formatOsuTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  const minutes = Math.floor(safe / 60000);
  const seconds = Math.floor((safe % 60000) / 1000);
  const millis = safe % 1000;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}:${String(millis).padStart(3, '0')}`;
}

/** 解析 osu! 时间轴文本为毫秒数，无效则返回 null。 */
export function parseOsuTimestampMs(raw: string): number | null {
  const m = /^(\d{1,2}):([0-5]\d)[:.](\d{3})/.exec(raw.trim());
  if (!m) return null;
  const minutes = Number(m[1]);
  const seconds = Number(m[2]);
  const millis = Number(m[3]);
  return minutes * 60000 + seconds * 1000 + millis;
}

/** 解析行内 Markdown（支持 code / image / link / strong / em / osu! timestamp，不解析原生 HTML）。 */
export function parseInlineMarkdown(input: string, depth = 0): InlineNode[] {
  if (!input) return [];
  if (depth > 4) return [{ type: 'text', text: input }];

  const nodes: InlineNode[] = [];
  let i = 0;
  let textBuf = '';

  const flushText = () => {
    if (!textBuf) return;
    OSU_TIMESTAMP_RE.lastIndex = 0;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = OSU_TIMESTAMP_RE.exec(textBuf)) !== null) {
      if (match.index > last) {
        nodes.push({ type: 'text', text: textBuf.slice(last, match.index) });
      }
      const raw = match[0];
      const timeMs = Number(match[1]) * 60000 + Number(match[2]) * 1000 + Number(match[3]);
      nodes.push({ type: 'timestamp', raw, timeMs });
      last = match.index + raw.length;
    }
    if (last < textBuf.length) {
      nodes.push({ type: 'text', text: textBuf.slice(last) });
    }
    textBuf = '';
  };

  while (i < input.length) {
    // 1. 行内代码 `...`
    if (input[i] === '`') {
      const end = input.indexOf('`', i + 1);
      if (end > i + 1) {
        flushText();
        nodes.push({ type: 'code', text: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // 2. 图片 ![alt](url)
    if (input[i] === '!' && input[i + 1] === '[') {
      const closeBracket = input.indexOf(']', i + 2);
      if (closeBracket !== -1 && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const alt = input.slice(i + 2, closeBracket);
          const rawUrl = input.slice(closeBracket + 2, closeParen);
          const safeSrc = sanitizeEventImageUrl(rawUrl);
          if (safeSrc) {
            flushText();
            nodes.push({ type: 'image', alt: alt.trim(), src: safeSrc });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // 3. 链接 [label](url)
    if (input[i] === '[') {
      const closeBracket = input.indexOf(']', i + 1);
      if (closeBracket > i + 1 && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const label = input.slice(i + 1, closeBracket);
          const rawUrl = input.slice(closeBracket + 2, closeParen);
          const safeHref = sanitizeEventLinkUrl(rawUrl);
          if (safeHref) {
            flushText();
            nodes.push({ type: 'link', label, href: safeHref });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // 4. 加粗 **...**
    if (input[i] === '*' && input[i + 1] === '*') {
      const end = input.indexOf('**', i + 2);
      if (end > i + 2) {
        flushText();
        nodes.push({ type: 'strong', children: parseInlineMarkdown(input.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }

    // 5. 斜体 *...*
    if (input[i] === '*' && input[i + 1] !== '*') {
      const end = input.indexOf('*', i + 1);
      if (end > i + 1) {
        flushText();
        nodes.push({ type: 'em', children: parseInlineMarkdown(input.slice(i + 1, end), depth + 1) });
        i = end + 1;
        continue;
      }
    }

    textBuf += input[i];
    i += 1;
  }

  flushText();
  return nodes;
}

const STANDALONE_VIDEO_RE = /^[@!]\[video\]\(([^)\s]+)\)$/i;
const STANDALONE_IMAGE_RE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;
const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const HR_RE = /^(?:---|\*\*\*|___)\s*$/;
const UL_RE = /^[-*+]\s+(.+)$/;
const OL_RE = /^\d+\.\s+(.+)$/;

/** 将 Markdown 正文解析为结构化安全 AST 块数组。 */
export function parseEventMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const rawLine = lines[idx];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      idx += 1;
      continue;
    }

    // 围栏代码块 ```
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim().slice(0, 24);
      const codeLines: string[] = [];
      idx += 1;
      while (idx < lines.length && !lines[idx].trim().startsWith('```')) {
        codeLines.push(lines[idx]);
        idx += 1;
      }
      if (idx < lines.length) idx += 1;
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // 分隔线
    if (HR_RE.test(trimmed)) {
      blocks.push({ type: 'hr' });
      idx += 1;
      continue;
    }

    // 标题
    const hMatch = HEADING_RE.exec(trimmed);
    if (hMatch) {
      const level = hMatch[1].length as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, children: parseInlineMarkdown(hMatch[2].trim()) });
      idx += 1;
      continue;
    }

    // 显式视频语法 @[video](url) / ![video](url)
    const videoTagMatch = STANDALONE_VIDEO_RE.exec(trimmed);
    if (videoTagMatch) {
      const embed = parseVideoEmbedUrl(videoTagMatch[1]);
      if (embed) {
        blocks.push({ type: 'video', embed });
        idx += 1;
        continue;
      }
    }

    // 独占一行的 Bilibili / YouTube 链接自动转为视频播放器
    if (/^https?:\/\/\S+$/i.test(trimmed)) {
      const embed = parseVideoEmbedUrl(trimmed);
      if (embed) {
        blocks.push({ type: 'video', embed });
        idx += 1;
        continue;
      }
    }

    // 独占一行的图片 ![alt](url)
    const imgMatch = STANDALONE_IMAGE_RE.exec(trimmed);
    if (imgMatch) {
      const safeSrc = sanitizeEventImageUrl(imgMatch[2]);
      if (safeSrc) {
        blocks.push({ type: 'image', alt: imgMatch[1].trim(), src: safeSrc });
        idx += 1;
        continue;
      }
    }

    // 引用块 >
    if (trimmed.startsWith('>')) {
      const quoteLines: InlineNode[][] = [];
      while (idx < lines.length && lines[idx].trim().startsWith('>')) {
        const content = lines[idx].trim().replace(/^>\s?/, '');
        quoteLines.push(parseInlineMarkdown(content));
        idx += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // 无序列表
    if (UL_RE.test(trimmed)) {
      const items: InlineNode[][] = [];
      while (idx < lines.length) {
        const m = UL_RE.exec(lines[idx].trim());
        if (!m) break;
        items.push(parseInlineMarkdown(m[1]));
        idx += 1;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    // 有序列表
    if (OL_RE.test(trimmed)) {
      const items: InlineNode[][] = [];
      while (idx < lines.length) {
        const m = OL_RE.exec(lines[idx].trim());
        if (!m) break;
        items.push(parseInlineMarkdown(m[1]));
        idx += 1;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    // 普通段落（合并连续普通文本行）
    const paraLines: string[] = [trimmed];
    idx += 1;
    while (idx < lines.length) {
      const next = lines[idx].trim();
      if (
        !next ||
        next.startsWith('```') ||
        HR_RE.test(next) ||
        HEADING_RE.test(next) ||
        STANDALONE_VIDEO_RE.test(next) ||
        STANDALONE_IMAGE_RE.test(next) ||
        next.startsWith('>') ||
        UL_RE.test(next) ||
        OL_RE.test(next) ||
        (/^https?:\/\/\S+$/i.test(next) && parseVideoEmbedUrl(next) !== null)
      ) {
        break;
      }
      paraLines.push(next);
      idx += 1;
    }
    blocks.push({ type: 'paragraph', children: parseInlineMarkdown(paraLines.join('\n')) });
  }

  return blocks;
}

/** 从 Markdown 正文提取干净纯文本摘要（列表卡片用）。 */
export function extractEventExcerpt(body: string, maxLen = 140): string {
  const plain = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^[@!]\[video\]\([^)]*\)$/gim, '[视频]')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt: string) => (alt.trim() ? `[图片: ${alt.trim()}]` : '[图片]'))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[-*+]\s+/gm, '')
    .replace(/^\d+\.\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= maxLen) return plain;
  return plain.slice(0, maxLen).trimEnd() + '…';
}

/** 提取正文中的第一张合法图片 URL（用于未手动设置封面图时的自动缩略图）。 */
export function extractFirstEventImage(body: string): string | null {
  const re = /!\[[^\]]*\]\(([^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const safe = sanitizeEventImageUrl(m[1]);
    if (safe) return safe;
  }
  return null;
}
