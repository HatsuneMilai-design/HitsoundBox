export interface OrganizerSourceFile {
  name: string;
  path: string;
  category: string;
  format: string;
  size: number;
  duration: number | null;
  fileId?: number;
}

export interface OrganizerDraftFile<T extends OrganizerSourceFile = OrganizerSourceFile> {
  originalPath: string;
  path: string;
  name: string;
  folder: string;
  source: T;
}

export interface OrganizerFolderNode {
  path: string;
  name: string;
  directCount: number;
  totalCount: number;
  children: OrganizerFolderNode[];
}

export const MAX_SEGMENT_LENGTH = 256;
export const MAX_PATH_LENGTH = 512;
export const MAX_ORGANIZE_OPERATIONS = 2000;
export const MAX_ORGANIZE_BODY_BYTES = 256 * 1024;

export function isValidFolderSegment(segment: string): boolean {
  if (!segment || segment.length > MAX_SEGMENT_LENGTH) return false;
  if (segment === '.' || segment === '..') return false;
  if (segment.includes('/') || segment.includes('\\') || segment.includes('\u0000')) return false;
  for (const ch of segment) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

export function isValidRelativePath(raw: string): boolean {
  if (!raw || raw.length > MAX_PATH_LENGTH || raw.startsWith('/') || raw.endsWith('/')) return false;
  return raw.split('/').every(isValidFolderSegment);
}

export function parentFolderOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx >= 0 ? relPath.slice(0, idx) : '';
}

export function basenameOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx >= 0 ? relPath.slice(idx + 1) : relPath;
}

function extOf(relPath: string): string {
  const base = basenameOf(relPath);
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function isInsideFolder(folderPath: string, targetFolder: string): boolean {
  if (!targetFolder) return true;
  return folderPath === targetFolder || folderPath.startsWith(`${targetFolder}/`);
}

export function toOrganizerDraftFiles<T extends OrganizerSourceFile>(
  files: readonly T[],
): OrganizerDraftFile<T>[] {
  return files.map((file) => {
    const folder = parentFolderOf(file.path);
    return {
      originalPath: file.path,
      path: file.path,
      name: basenameOf(file.path) || file.name,
      folder,
      source: file,
    };
  });
}

export function collectFolderPaths<T extends OrganizerSourceFile>(
  files: readonly OrganizerDraftFile<T>[],
  customFolders: ReadonlySet<string>,
): Set<string> {
  const paths = new Set<string>();
  const addAncestors = (folder: string) => {
    if (!folder) return;
    const parts = folder.split('/');
    let acc = '';
    for (const part of parts) {
      if (!part) continue;
      acc = acc ? `${acc}/${part}` : part;
      paths.add(acc);
    }
  };
  for (const file of files) addAncestors(file.folder);
  for (const folder of customFolders) addAncestors(folder);
  return paths;
}

export function buildOrganizerFolderTree<T extends OrganizerSourceFile>(
  files: readonly OrganizerDraftFile<T>[],
  customFolders: ReadonlySet<string>,
): OrganizerFolderNode {
  const root: OrganizerFolderNode = {
    path: '',
    name: '根目录',
    directCount: 0,
    totalCount: 0,
    children: [],
  };
  const nodes = new Map<string, OrganizerFolderNode>([['', root]]);

  const ensureNode = (folderPath: string): OrganizerFolderNode => {
    const existing = nodes.get(folderPath);
    if (existing) return existing;
    const parentPath = parentFolderOf(folderPath);
    const parent = ensureNode(parentPath);
    const node: OrganizerFolderNode = {
      path: folderPath,
      name: basenameOf(folderPath),
      directCount: 0,
      totalCount: 0,
      children: [],
    };
    parent.children.push(node);
    nodes.set(folderPath, node);
    return node;
  };

  for (const folder of customFolders) {
    if (folder) ensureNode(folder);
  }
  for (const file of files) {
    const node = file.folder ? ensureNode(file.folder) : root;
    node.directCount += 1;
  }

  const finalize = (node: OrganizerFolderNode): number => {
    node.children.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    let total = node.directCount;
    for (const child of node.children) {
      total += finalize(child);
    }
    node.totalCount = total;
    return total;
  };
  finalize(root);
  return root;
}

export function validateCreateFolder(
  parentPath: string,
  folderName: string,
  existingFolderPaths: ReadonlySet<string>,
): { ok: true; folderPath: string } | { ok: false; error: string } {
  const trimmed = folderName.trim();
  if (!isValidFolderSegment(trimmed)) {
    return { ok: false, error: '文件夹名称不能为空，且不能包含斜杠或特殊控制字符' };
  }
  const folderPath = parentPath ? `${parentPath}/${trimmed}` : trimmed;
  if (folderPath.length > MAX_PATH_LENGTH) {
    return { ok: false, error: '文件夹路径过长' };
  }
  const lowerTarget = folderPath.toLowerCase();
  for (const existing of existingFolderPaths) {
    if (existing.toLowerCase() === lowerTarget) {
      return { ok: false, error: `文件夹「${trimmed}」已存在` };
    }
  }
  return { ok: true, folderPath };
}

export function applyRenameFolder<T extends OrganizerSourceFile>(
  files: readonly OrganizerDraftFile<T>[],
  customFolders: ReadonlySet<string>,
  oldFolderPath: string,
  newName: string,
):
  | { ok: true; files: OrganizerDraftFile<T>[]; customFolders: Set<string>; newFolderPath: string }
  | { ok: false; error: string } {
  if (!oldFolderPath) {
    return { ok: false, error: '根目录不能重命名' };
  }
  const trimmed = newName.trim();
  if (!isValidFolderSegment(trimmed)) {
    return { ok: false, error: '文件夹名称不能为空，且不能包含斜杠或特殊控制字符' };
  }
  const parent = parentFolderOf(oldFolderPath);
  const newFolderPath = parent ? `${parent}/${trimmed}` : trimmed;
  if (newFolderPath.length > MAX_PATH_LENGTH) {
    return { ok: false, error: '文件夹路径过长' };
  }
  if (newFolderPath === oldFolderPath) {
    return { ok: true, files: [...files], customFolders: new Set(customFolders), newFolderPath };
  }

  const allFolders = collectFolderPaths(files, customFolders);
  const lowerNew = newFolderPath.toLowerCase();
  const lowerOld = oldFolderPath.toLowerCase();
  for (const existing of allFolders) {
    if (isInsideFolder(existing, oldFolderPath)) continue;
    if (existing.toLowerCase() === lowerNew && lowerNew !== lowerOld) {
      return { ok: false, error: `同级目录已存在「${trimmed}」` };
    }
  }

  const nextFiles = files.map((file) => {
    if (!isInsideFolder(file.folder, oldFolderPath)) return file;
    const suffix = file.folder.slice(oldFolderPath.length);
    const nextFolder = `${newFolderPath}${suffix}`;
    const nextPath = `${nextFolder}/${file.name}`;
    return { ...file, folder: nextFolder, path: nextPath };
  });

  const seenLower = new Set<string>();
  for (const file of nextFiles) {
    if (file.path.length > MAX_PATH_LENGTH) {
      return { ok: false, error: `重命名后文件路径「${file.name}」超过 ${MAX_PATH_LENGTH} 字符上限` };
    }
    const lower = file.path.toLowerCase();
    if (seenLower.has(lower)) {
      return { ok: false, error: '重命名后存在同名文件冲突' };
    }
    seenLower.add(lower);
  }

  const nextCustom = new Set<string>();
  let hadCustomInside = false;
  for (const folder of customFolders) {
    if (isInsideFolder(folder, oldFolderPath)) {
      hadCustomInside = true;
      nextCustom.add(`${newFolderPath}${folder.slice(oldFolderPath.length)}`);
    } else {
      nextCustom.add(folder);
    }
  }
  if (hadCustomInside || !nextFiles.some((file) => isInsideFolder(file.folder, newFolderPath))) {
    nextCustom.add(newFolderPath);
  }

  return { ok: true, files: nextFiles, customFolders: nextCustom, newFolderPath };
}

export function applyDeleteFolder<T extends OrganizerSourceFile>(
  files: readonly OrganizerDraftFile<T>[],
  customFolders: ReadonlySet<string>,
  folderPath: string,
): { files: OrganizerDraftFile<T>[]; customFolders: Set<string>; deletedCount: number } {
  if (!folderPath) {
    return { files: [...files], customFolders: new Set(customFolders), deletedCount: 0 };
  }
  const nextFiles: OrganizerDraftFile<T>[] = [];
  let deletedCount = 0;
  for (const file of files) {
    if (isInsideFolder(file.folder, folderPath)) {
      deletedCount += 1;
    } else {
      nextFiles.push(file);
    }
  }
  const nextCustom = new Set<string>();
  for (const folder of customFolders) {
    if (!isInsideFolder(folder, folderPath)) {
      nextCustom.add(folder);
    }
  }
  return { files: nextFiles, customFolders: nextCustom, deletedCount };
}

export function applyMoveFile<T extends OrganizerSourceFile>(
  files: readonly OrganizerDraftFile<T>[],
  fromPath: string,
  targetFolderPath: string,
): { ok: true; files: OrganizerDraftFile<T>[]; toPath: string } | { ok: false; error: string } {
  const index = files.findIndex((file) => file.path === fromPath);
  if (index < 0) return { ok: false, error: '未找到要移动的音效文件' };
  const target = files[index];
  const toPath = targetFolderPath ? `${targetFolderPath}/${target.name}` : target.name;
  if (toPath.length > MAX_PATH_LENGTH) {
    return { ok: false, error: '目标路径过长' };
  }
  if (toPath === fromPath) {
    return { ok: true, files: [...files], toPath };
  }
  const lowerTo = toPath.toLowerCase();
  if (files.some((file, i) => i !== index && file.path.toLowerCase() === lowerTo)) {
    return { ok: false, error: `目标目录已存在同名文件「${target.name}」` };
  }
  const nextFiles = files.slice();
  nextFiles[index] = { ...target, folder: targetFolderPath, path: toPath };
  return { ok: true, files: nextFiles, toPath };
}

export function applyRenameOrMoveFilePath<T extends OrganizerSourceFile>(
  files: readonly OrganizerDraftFile<T>[],
  fromPath: string,
  rawNextPath: string,
): { ok: true; files: OrganizerDraftFile<T>[]; toPath: string } | { ok: false; error: string } {
  const nextPath = rawNextPath.trim();
  if (!isValidRelativePath(nextPath)) {
    return { ok: false, error: '文件路径不合法' };
  }
  if (extOf(fromPath) !== extOf(nextPath)) {
    return { ok: false, error: '重命名请保持原扩展名' };
  }
  const index = files.findIndex((file) => file.path === fromPath);
  if (index < 0) return { ok: false, error: '未找到要修改的音效文件' };
  if (nextPath === fromPath) {
    return { ok: true, files: [...files], toPath: nextPath };
  }
  const lowerTo = nextPath.toLowerCase();
  if (files.some((file, i) => i !== index && file.path.toLowerCase() === lowerTo)) {
    return { ok: false, error: `目标路径「${nextPath}」已存在` };
  }
  const nextFiles = files.slice();
  nextFiles[index] = {
    ...files[index],
    path: nextPath,
    name: basenameOf(nextPath),
    folder: parentFolderOf(nextPath),
  };
  return { ok: true, files: nextFiles, toPath: nextPath };
}

export function applyDeleteFile<T extends OrganizerSourceFile>(
  files: readonly OrganizerDraftFile<T>[],
  targetPath: string,
): OrganizerDraftFile<T>[] {
  return files.filter((file) => file.path !== targetPath);
}

export function computeOrganizePayload<T extends OrganizerSourceFile>(
  initialFiles: readonly T[],
  draftFiles: readonly OrganizerDraftFile<T>[],
): {
  moves: Array<{ from: string; to: string }>;
  deletes: string[];
  hasChanges: boolean;
} {
  const keptOrigins = new Set(draftFiles.map((file) => file.originalPath));
  const deletes = initialFiles
    .filter((file) => !keptOrigins.has(file.path))
    .map((file) => file.path);
  const moves = draftFiles
    .filter((file) => file.path !== file.originalPath)
    .map((file) => ({ from: file.originalPath, to: file.path }));
  return {
    moves,
    deletes,
    hasChanges: moves.length > 0 || deletes.length > 0,
  };
}

export function validateOrganizeBatchLimit(payload: {
  moves?: Array<{ from: string; to: string }>;
  deletes?: string[];
  expectedManifestSha256?: string;
}): { ok: true } | { ok: false; error: string } {
  const opCount = (payload.moves?.length ?? 0) + (payload.deletes?.length ?? 0);
  if (opCount > MAX_ORGANIZE_OPERATIONS) {
    return { ok: false, error: `单次最多整理 ${MAX_ORGANIZE_OPERATIONS} 个文件，请分批保存` };
  }
  const bytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
  if (bytes > MAX_ORGANIZE_BODY_BYTES) {
    return { ok: false, error: '本次目录调整请求体积超过上限，请分批保存' };
  }
  return { ok: true };
}

export async function computeOrganizeManifestSha256(
  files: ReadonlyArray<{ fileId?: number; path: string }>,
): Promise<string | undefined> {
  if (files.some((file) => typeof file.fileId !== 'number' || !Number.isSafeInteger(file.fileId))) {
    return undefined;
  }
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    return undefined;
  }
  const canonical = files
    .map((file) => `${file.fileId}:${file.path}`)
    .sort()
    .join('\n');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
