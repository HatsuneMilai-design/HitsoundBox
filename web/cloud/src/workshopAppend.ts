/** 工坊只追加一个成品，不允许通过完整版本替换删除或覆盖现有音频。 */
export interface WorkshopSourceFields {
  sourceType: string;
  originalCreator: string;
  originalCreatorId: number | null;
  sourceUrl: string;
  licenseInfo: string;
}
export function workshopSourceMatches(lib: { source_type?: string; original_creator?: string; original_creator_id?: number | null; source_url?: string; license_info?: string }, source: WorkshopSourceFields): boolean {
  if ((lib.source_type ?? 'original') !== source.sourceType) return false;
  if (source.sourceType === 'original') return true;
  return (lib.original_creator ?? '') === source.originalCreator && (lib.original_creator_id ?? null) === source.originalCreatorId &&
    (lib.source_url ?? '') === source.sourceUrl && (lib.license_info ?? '') === source.licenseInfo;
}
export function nextWorkshopVersion(version: string): string {
  const parts = version.split('.');
  if (!/^\d+\.\d+(\.\d+)?$/.test(version)) throw Object.assign(new Error('当前版本号无法递增，请在个人主页检查音效库'), { status: 409 });
  parts[parts.length - 1] = (BigInt(parts.at(-1)!) + 1n).toString();
  return parts.join('.');
}
export function assertWorkshopAppendPaths(existing: readonly { path: string }[], incoming: readonly { path: string; size: number }[]): void {
  if (incoming.length !== 1 || !/\.wav$/i.test(incoming[0].path) || incoming[0].size > 20 * 1024 * 1024) {
    throw Object.assign(new Error('工坊每次只能保存一个不超过20 MiB的WAV成品'), { status: 422 });
  }
  if (existing.some(file => file.path.toLowerCase() === incoming[0].path.toLowerCase())) {
    throw Object.assign(new Error('此库已有同名音效，请修改文件名后重试，原文件未覆盖'), { status: 409 });
  }
}
