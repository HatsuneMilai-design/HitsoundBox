// Phase 8：sampleMap —— F.4 导出音效映射（entryKey → 净化文件名）。
// 净化规则照搬 mosu src/osu/osz.ts 的 sanitize（剥文件系统非法字符）；
// 同名去重（a.wav / a.wav → a.wav / a-2.wav，大小写不敏感）；输入序稳定。

/** mosu osz.ts sanitize：剥 <>:"/\|?* 与控制字符，两端 trim。 */
export function sanitizeSampleFilename(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim();
}

/** entryKey（baseUrl + '|' + path）→ path 末段文件名；无分隔符原样返回。 */
export function sampleBaseName(entryKey: string): string {
  const path = entryKey.includes('|') ? entryKey.slice(entryKey.indexOf('|') + 1) : entryKey;
  const seg = path.split('/').filter((s) => s.length > 0);
  return seg.length > 0 ? seg[seg.length - 1] : path;
}

function splitExt(filename: string): { stem: string; ext: string } {
  const i = filename.lastIndexOf('.');
  if (i < 0) return { stem: filename, ext: '' };
  return { stem: filename.slice(0, i), ext: filename.slice(i) };
}

/**
 * 构造 entryKey → 净化文件名映射。
 * - 已在 existing 中的映射原样保留（旧映射稳定）；
 * - 新条目按输入序先到先得；冲突（大小写不敏感）时追加 -2/-3… 后缀；
 * - 净化后主名为空回退 "sample"。
 */
export function buildSampleMap(
  entryKeys: Iterable<string>,
  existing: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const map: Record<string, string> = { ...existing };
  const used = new Set<string>(Object.values(existing).map((v) => v.toLowerCase()));

  for (const key of entryKeys) {
    if (key in map) continue;
    const { stem, ext } = splitExt(sanitizeSampleFilename(sampleBaseName(key)));
    const safeStem = stem || 'sample';
    let candidate = `${safeStem}${ext}`;
    let n = 2;
    while (used.has(candidate.toLowerCase())) candidate = `${safeStem}-${n++}${ext}`;
    used.add(candidate.toLowerCase());
    map[key] = candidate;
  }
  return map;
}
