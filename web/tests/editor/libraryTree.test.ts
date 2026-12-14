// 编辑器左侧音效库文件树（2026-10-08，与主页 CategoryTree / SoundList §8.1.2 同逻辑）：
// 父级文件夹点击只展开 / 收起；只有末级（无子文件夹）目录点击才选中（再点取消），列表只列
// 该目录自己的文件；未选中 → 列表为空（提示选最内层文件夹）。

import { describe, expect, it } from 'vitest';
import { libraryTreeClick, leafEntries } from '@/editor/libraryTree';
import type { SoundEntry, TreeNode } from '@/types';

const leaf = (path: string): TreeNode => ({ name: path.split('/').pop()!, path, count: 1, files: 1, children: [] });
const folder = (path: string, children: TreeNode[]): TreeNode => ({
  name: path.split('/').pop()!,
  path,
  count: children.length,
  files: 0,
  children,
});

const entry = (category: string, name: string) => ({ category, name }) as unknown as SoundEntry;

describe('libraryTreeClick', () => {
  it('父级文件夹：只切换展开，不改选中', () => {
    expect(libraryTreeClick(folder('lib/drums', [leaf('lib/drums/kick')]), 'lib/x')).toEqual({ toggle: true, select: 'lib/x' });
  });

  it('末级目录：选中；再点已选中的取消选中；不展开', () => {
    expect(libraryTreeClick(leaf('lib/drums/kick'), null)).toEqual({ toggle: false, select: 'lib/drums/kick' });
    expect(libraryTreeClick(leaf('lib/drums/kick'), 'lib/drums/kick')).toEqual({ toggle: false, select: null });
    expect(libraryTreeClick(leaf('lib/drums/kick'), 'lib/other')).toEqual({ toggle: false, select: 'lib/drums/kick' });
  });
});

describe('leafEntries', () => {
  const all = [
    entry('lib/drums/kick', 'kick1.wav'),
    entry('lib/drums/kick', 'kick2.wav'),
    entry('lib/drums/kick/old', 'legacy.wav'),
    entry('lib/drums', 'loose.wav'),
    entry('lib/fx', 'whoosh.wav'),
  ];

  it('未选中 → 空列表（不再一下子列出全部）', () => {
    expect(leafEntries(all, null)).toEqual([]);
  });

  it('只列该目录自己的文件（不含子目录、不含父目录）', () => {
    expect(leafEntries(all, 'lib/drums/kick').map((e) => e.name)).toEqual(['kick1.wav', 'kick2.wav']);
    expect(leafEntries(all, 'lib/fx').map((e) => e.name)).toEqual(['whoosh.wav']);
  });
});
