/**
 * zipGuard.ts — server/lib/zipGuard.mjs 的逐字移植（纯函数，无 fs 依赖）。
 * 操作对象是 zip 中央目录解析出的条目描述：
 *   { name, dir, size（解压后）, compressed }
 *
 * 规则（spec §25，与原实现一致）：
 *  1. ≥1 个音频文件（wav/ogg/mp3，可由 allowedFormats 设置覆盖）
 *  2. 不支持的格式进 skipped（非致命）；可执行扩展名 → 致命
 *  3. 条目 ≤5000；解压总量 ≤1GB；单文件 ≤100MB；
 *     炸弹防护：解压比 >100 且解压后 >50MB → 拒绝
 *  4. 路径穿越：拒绝 `..`、开头 `/`/`\\`、盘符、百分号解码后的反斜杠、NUL
 *  5. `__MACOSX` / `.DS_Store` 静默忽略
 *  6. 含 .osu 谱面文件 → 致命（不再接受 .osz 谱面包，见 BEATMAP_FILE_RE）
 */

export const AUDIO_RE = /\.(wav|ogg|mp3)$/i;
export const EXEC_RE = /\.(exe|bat|cmd|msi|dll|com|scr|vbs|ps1|js|jar|lnk)$/i;
/** 谱面文件：压缩包里有它就当作 .osz 谱面包拒收（2026-10-11 用户定：音效库上传不再支持 .osz，改名成 .zip 也拒收）。 */
export const BEATMAP_FILE_RE = /\.osu$/i;
export const BEATMAP_ARCHIVE_REASON = '这是 osu! 谱面包（含 .osu 谱面文件），音效库不支持上传 .osz，请只打包音效文件后用 .zip 等格式上传';

/** 上传文件名是 .osz 谱面包。 */
export function isBeatmapArchiveName(filename: string): boolean {
  return /\.osz$/i.test(String(filename));
}

export const MAX_ENTRIES = 5000;
export const MAX_TOTAL_UNCOMPRESSED = 1024 * 1024 * 1024; // 1 GB
export const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100 MB
export const BOMB_RATIO = 100;
export const BOMB_MIN_UNCOMPRESSED = 50 * 1024 * 1024; // 50 MB

export interface ZipEntryLike {
  name: string;
  dir: boolean;
  size: number;
  compressed: number;
}

/** 静默忽略规则：任意一段为 __MACOSX，或文件名是 .DS_Store。 */
export function isIgnoredName(name: string): boolean {
  const segs = String(name).split('/');
  if (segs.includes('__MACOSX')) return true;
  const base = segs[segs.length - 1];
  return base === '.DS_Store';
}

/**
 * 由允许格式列表构造大小写不敏感的扩展名正则（['wav','ogg'] 或 'wav,ogg'）。
 * 空/非法输入返回 null —— 调用方回退到默认 AUDIO_RE。
 */
export function formatsRegex(formats: string[] | string | null | undefined): RegExp | null {
  if (formats == null) return null;
  const list = (Array.isArray(formats) ? formats : String(formats).split(','))
    .map((s) => String(s).trim().toLowerCase().replace(/^\./, ''))
    .filter((s) => /^[a-z0-9]+$/.test(s));
  if (list.length === 0) return null;
  return new RegExp(`\\.(${list.join('|')})$`, 'i');
}

/** 路径穿越/敌意文件名检查。返回原因字符串或 null。 */
export function unsafeNameReason(rawName: string): string | null {
  const name = String(rawName);
  if (name.includes('\u0000')) return `路径包含非法字符（NUL）：${JSON.stringify(name)}`;
  // eslint-disable-next-line no-control-regex -- intentionally rejects ASCII control characters in archive entry paths
  if (/[\u0000-\u001f\u007f]/.test(name)) return `路径包含控制字符：${JSON.stringify(name)}`;
  // 百分号解码以捕捉 %2e%2e / %5c 之类的伎俩
  let decoded = name;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    return `路径编码非法：${name}`;
  }
  if (decoded.includes('\u0000')) return `路径包含非法字符（NUL）：${name}`;
  if (decoded.includes('\\')) return `路径包含反斜杠：${decoded}`;
  if (decoded.startsWith('/') || name.startsWith('/')) return `绝对路径不允许：${decoded}`;
  if (/^[a-zA-Z]:[\\/]/.test(decoded) || /^[a-zA-Z]:$/.test(decoded))
    return `盘符路径不允许：${decoded}`;
  const segs = decoded.split('/');
  if (segs.some((s) => s === '..')) return `路径穿越不允许（..）：${decoded}`;
  if (segs.some((s) => /^[a-zA-Z]:/.test(s))) return `盘符路径不允许：${decoded}`;
  if (segs.some((s) => s === '.' || s === '')) return `路径包含空段或点段，无法安全读取：${decoded}`;
  return null;
}

export interface GuardVerdict<T extends ZipEntryLike = ZipEntryLike> {
  ok: boolean;
  reasons: string[];
  skipped: string[];
  files: T[];
  totalSize: number;
  formats: Record<string, number>;
}

/**
 * 校验条目描述列表（泛型保留调用方的条目类型——zipReader 的 ZipEntry
 * 带 method/localOffset，guard 后不丢字段）。
 * 返回 { ok, reasons, skipped, files, totalSize, formats } —— files 为获准解压的音频条目。
 */
export function guardZipEntries<T extends ZipEntryLike>(
  entries: T[],
  opts: { formats?: string[] } = {},
): GuardVerdict<T> {
  const audioRe = formatsRegex(opts.formats) ?? AUDIO_RE;
  const reasons: string[] = [];
  const skipped: string[] = [];
  const files: T[] = [];
  const seenNames = new Set<string>();
  const reportedDuplicates = new Set<string>();
  let totalSize = 0;
  let totalCompressed = 0;
  let counted = 0;

  for (const e of entries) {
    if (e.dir) continue;
    if (isIgnoredName(e.name)) continue;
    counted++;

    if (seenNames.has(e.name)) {
      if (!reportedDuplicates.has(e.name)) {
        reportedDuplicates.add(e.name);
        reasons.push(`压缩包有重复路径：${e.name}`);
      }
      continue;
    }
    seenNames.add(e.name);

    const bad = unsafeNameReason(e.name);
    if (bad) {
      reasons.push(bad);
      continue;
    }
    if (EXEC_RE.test(e.name)) {
      reasons.push(`包含可执行文件，已拒绝：${e.name}`);
      continue;
    }
    if (BEATMAP_FILE_RE.test(e.name)) {
      if (!reasons.includes(BEATMAP_ARCHIVE_REASON)) reasons.push(BEATMAP_ARCHIVE_REASON);
      continue;
    }
    if (!audioRe.test(e.name)) {
      skipped.push(e.name); // 不支持的格式 → 跳过，非致命
      continue;
    }
    const size = Number.isFinite(e.size) && e.size >= 0 ? e.size : 0;
    if (size > MAX_FILE_SIZE) {
      reasons.push(`单个文件超过 100MB：${e.name}`);
      continue;
    }
    totalSize += size;
    totalCompressed += Number.isFinite(e.compressed) && e.compressed > 0 ? e.compressed : 0;
    files.push(e);
  }

  if (counted > MAX_ENTRIES) reasons.push(`文件数量超限（${counted} > ${MAX_ENTRIES}）`);
  if (totalSize > MAX_TOTAL_UNCOMPRESSED)
    reasons.push(`解压后总大小超过 1GB（${(totalSize / 1024 / 1024).toFixed(0)}MB）`);
  if (totalCompressed > 0 && totalSize / totalCompressed > BOMB_RATIO && totalSize > BOMB_MIN_UNCOMPRESSED) {
    reasons.push('疑似压缩炸弹（解压比 > 100 且超过 50MB），已拒绝');
  }
  if (reasons.length === 0 && files.length === 0) reasons.push('压缩包内没有音频文件');

  const formats: Record<string, number> = {};
  for (const f of files) {
    const ext = (f.name.split('.').pop() ?? '').toLowerCase();
    formats[ext] = (formats[ext] ?? 0) + 1;
  }

  return { ok: reasons.length === 0, reasons, skipped, files, totalSize, formats };
}

export interface TreeNode {
  name: string;
  path: string;
  count: number;
  files: number;
  children: TreeNode[];
}

/**
 * 从解压后的相对路径构建嵌套树（形状与官方库 tree.json 一致）。
 * sizes: Map path → bytes（保留字段，暂不参与计算）。
 */
export function buildTree(paths: string[], sizes: Map<string, number> = new Map()): TreeNode {
  const root: TreeNode = { name: '', path: '', count: 0, files: 0, children: [] };
  const nodeMap = new Map<string, TreeNode>([['', root]]);
  const nodeFor = (p: string): TreeNode => {
    const hit = nodeMap.get(p);
    if (hit) return hit;
    const parent = nodeFor(p.split('/').slice(0, -1).join('/'));
    const node: TreeNode = { name: p.split('/').pop()!, path: p, count: 0, files: 0, children: [] };
    parent.children.push(node);
    nodeMap.set(p, node);
    return node;
  };
  for (const p of paths) {
    const dir = p.split('/').slice(0, -1).join('/');
    // 计数沿祖先链向上冒泡（含 root）
    let cur = dir;
    nodeFor(dir).files++;
    for (;;) {
      const n = nodeMap.get(cur)!;
      n.count++;
      if (!cur) break;
      cur = cur.split('/').slice(0, -1).join('/');
    }
    void sizes.get(p);
  }
  const sortRec = (n: TreeNode) => {
    n.children.sort((a, b) => a.name.localeCompare(b.name));
    n.children.forEach(sortRec);
  };
  sortRec(root);
  return root;
}
