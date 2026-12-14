// 编辑器音效库面板的文件树规则（2026-10-08，与主页 CategoryTree / SoundList §8.1.2 同逻辑）：
// 父级文件夹点击只展开 / 收起，不改变列表；只有末级（无子文件夹）目录点击才选中（再点取消），
// 列表只列该目录自己的文件；未选中 → 空列表（面板提示选最内层文件夹）。纯函数。

import type { SoundEntry, TreeNode } from '@/types';

/** 点击树节点：toggle = 是否切换展开；select = 点击后的选中路径（null = 无选中）。 */
export function libraryTreeClick(node: TreeNode, selected: string | null): { toggle: boolean; select: string | null } {
  if (node.children.length > 0) return { toggle: true, select: selected };
  return { toggle: false, select: selected === node.path ? null : node.path };
}

/** 选中末级目录的条目（只含该目录自己的文件）；未选中 → 空。 */
export function leafEntries(entries: readonly SoundEntry[], category: string | null): SoundEntry[] {
  if (category === null) return [];
  return entries.filter((e) => e.category === category);
}
