import type { CommunityLibrary, SoundEntry, TreeNode } from '@/types';
import { buildCategoryTree } from './soundLibraryService';

export interface UserLibraryGroup {
  id: number;
  username: string;
  avatar: string;
  osuId: number | null;
  libraries: CommunityLibrary[];
  count: number;
}

/** 浏览按库主分组；上传库仍各自保留 ID 与权限，不再作为目录层。 */
export function groupUserLibraries(libraries: readonly CommunityLibrary[]): UserLibraryGroup[] {
  const users = new Map<number, UserLibraryGroup>();
  for (const library of libraries) {
    if (library.is_system) continue;
    let user = users.get(library.owner_id);
    if (!user) {
      user = {
        id: library.owner_id, username: library.owner_username ?? '未知用户',
        avatar: library.owner_avatar ?? '', osuId: library.owner_osu_id ?? null,
        libraries: [], count: 0,
      };
      users.set(user.id, user);
    }
    user.libraries.push(library);
    user.count += library.file_count ?? 0;
  }
  return [...users.values()].sort((a, b) => a.username.localeCompare(b.username) || a.id - b.id);
}

/** 同用户的分类可合并，同名文件仍使用各自的源库地址与 entryKey。 */
export function userLibraryFiles(user: UserLibraryGroup, cache: Readonly<Record<number, SoundEntry[]>>): SoundEntry[] {
  return user.libraries.flatMap((library) => (cache[library.id] ?? []).map((file) => ({
    ...file, baseUrl: `/community/${library.id}`,
  })));
}

export function userLibraryTree(user: UserLibraryGroup, cache: Readonly<Record<number, SoundEntry[]>>): TreeNode {
  const tree = buildCategoryTree(userLibraryFiles(user, cache), user.username);
  const exposeDirectFiles = (node: TreeNode) => {
    node.children.forEach(exposeDirectFiles);
    // 多库合并可能把原来的叶子变成父目录；直接文件仍需可选入口。
    if (node.files > 0 && (node.path === '' || node.children.length > 0)) {
      node.children.unshift({
        name: node.path === '' ? '未分类' : '本目录', path: node.path,
        count: node.files, files: node.files, children: [],
      });
      node.files = 0;
    }
  };
  exposeDirectFiles(tree);
  return tree;
}

/**
 * 打开单个音效库时默认选中的目录（2026-10-11 交互审查：个人页 / 他人主页 / 通知 / 搜索结果「打开音效库」
 * 原先只切范围不选目录，首页右侧一直是空的引导提示）：取有音效的目录里按路径排序的第一个（根目录 '' 优先）。
 */
export function firstSoundCategory(files: readonly SoundEntry[]): string | null {
  if (files.length === 0) return null;
  return [...new Set(files.map((f) => f.category))].sort((a, b) => a.localeCompare(b))[0];
}
