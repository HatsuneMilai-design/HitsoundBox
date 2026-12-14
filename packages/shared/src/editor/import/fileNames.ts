// 文件名工具（.osz 导入 / 内嵌样本查找共用）。
// 2026-10-08：原 sampleMatch.ts 的「样本回配音效库」随自定义音效重做删除，只保留 basename。

/** basename（/ 与 \ 分隔均取末段）。 */
export function baseName(path: string): string {
  const seg = path.split(/[/\\]/).filter((s) => s.length > 0);
  return seg.length > 0 ? seg[seg.length - 1] : path;
}

/** Normalize the separators used by ZIP entries and .osu file references. */
export function samplePathKey(name: string): string {
  return name.replaceAll('\\', '/').split('/').filter(part => part !== '.').join('/').toLowerCase();
}

/** Keep the relative sample path unchanged on disk, or reject it before any assets are saved. */
export function sampleArchivePath(raw: string): string {
  const parts = raw.replaceAll('\\', '/').split('/').filter(part => part !== '.');
  // eslint-disable-next-line no-control-regex
  if (!parts.length || parts.some(p => !p || p === '..' || /[<>:"|?*\x00-\x1f]/.test(p) ||
      /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9]) *(\.|$)/i.test(p))) {
    throw new Error(`不安全的音效文件路径：${raw}`);
  }
  return parts.join('/');
}

/** osu! bank slots use root file stems. Explicit subdirectory files retain their full path and extension. */
export function embeddedSampleSlotKey(filename: string): string {
  const path = samplePathKey(filename);
  const dot = path.lastIndexOf('.');
  return path.includes('/') || dot <= 0 ? path : path.slice(0, dot);
}
