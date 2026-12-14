/**
 * archives.ts — 上传支持的压缩包格式（与 cloud/src/archiveReader.ts 对齐）。
 */

/** <input accept> 值：zip/rar/7z/tar/tar.gz/tar.bz2/tar.xz（2026-10-11 起不再支持 .osz 谱面包） */
export const ARCHIVE_ACCEPT = '.zip,.rar,.7z,.tar,.tar.gz,.tgz,.tar.bz2,.tar.xz';

/** 剥掉文件名的压缩包扩展名（长的先匹配），用于预填库名称。 */
export const stripArchiveExt = (name: string): string =>
  name.replace(/\.(tar\.gz|tar\.bz2|tar\.xz|zip|rar|7z|tar|tgz|txz)$/i, '');
