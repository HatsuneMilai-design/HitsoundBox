import { describe, expect, it } from 'vitest';
import type { CommunityLibrary, SoundEntry } from '@/types';
import { entryKey, entryUrl } from '@/lib/api';
import { groupUserLibraries, userLibraryFiles, userLibraryTree } from '@/lib/sounds/userLibraryTree';

const library = (id: number, owner: number, username: string, count = 1): CommunityLibrary => ({
  id, owner_id: owner, owner_username: username, library_name: `上传库 ${id}`,
  cover_image: '', visibility: 'public', tags: '', created_at: '', file_count: count,
});
const sound = (category: string, path: string): SoundEntry => ({
  category, path, name: path.split('/').pop()!, format: 'wav', size: 10, duration: null,
});

describe('用户层级音效分类', () => {
  it('按真正库主聚合，忽略系统库，缺少 osu ID 的不同用户不会合并', () => {
    const groups = groupUserLibraries([
      library(5, 30, 'Zed'), library(3, 20, 'Alice', 2), library(4, 20, 'Alice', 3),
      { ...library(2, 10, 'osu!'), is_system: 1 },
    ]);
    expect(groups.map((g) => [g.id, g.username, g.count, g.libraries.map((l) => l.id)]))
      .toEqual([[20, 'Alice', 5, [3, 4]], [30, 'Zed', 1, [5]]]);
  });

  it('同用户多个上传库的同名分类合并，保留每条音频的库 ID 与独立播放身份', () => {
    const group = groupUserLibraries([library(3, 20, 'Alice'), library(4, 20, 'Alice')])[0];
    const cache = { 3: [sound('drums/kick', 'drums/kick/a.wav')], 4: [sound('drums/kick', 'drums/kick/a.wav')] };
    const files = userLibraryFiles(group, cache);
    expect(files.map(entryUrl)).toEqual(['/community/3/drums/kick/a.wav', '/community/4/drums/kick/a.wav']);
    expect(new Set(files.map(entryKey)).size).toBe(2);
    const tree = userLibraryTree(group, cache);
    expect(tree.name).toBe('Alice');
    expect(tree.count).toBe(2);
    expect(tree.children).toHaveLength(1);
    expect(tree.children[0].children[0]).toMatchObject({ name: 'kick', path: 'drums/kick', count: 2 });
    expect(cache[3][0].baseUrl).toBeUndefined();
  });

  it('不同用户的同名分类互不混入，未加载的库不会带入其他库文件', () => {
    const [alice, bob] = groupUserLibraries([library(3, 20, 'Alice'), library(4, 30, 'Bob')]);
    const cache = { 3: [sound('clap', 'clap/a.wav')], 4: [sound('clap', 'clap/b.wav')] };
    expect(userLibraryFiles(alice, cache).map((f) => f.name)).toEqual(['a.wav']);
    expect(userLibraryFiles(bob, {}).length).toBe(0);
  });

  it('没有文件夹的上传音效可从用户下面的未分类叶子选择，不改原始路径', () => {
    const group = groupUserLibraries([library(3, 20, 'Alice', 2)])[0];
    const tree = userLibraryTree(group, { 3: [sound('', 'a.wav'), sound('fx', 'fx/b.wav')] });
    expect(tree.children.find((n) => n.path === '')).toEqual({ name: '未分类', path: '', count: 1, files: 1, children: [] });
    expect(tree.count).toBe(2);
    expect(tree.children.reduce((sum, n) => sum + n.count, 0)).toBe(2);
  });

  it('多库合并成父目录时，原叶子的直接文件仍有本目录入口且不重复计数', () => {
    const group = groupUserLibraries([library(3, 20, 'Alice'), library(4, 20, 'Alice')])[0];
    const tree = userLibraryTree(group, {
      3: [sound('fx', 'fx/own.wav')], 4: [sound('fx/drum', 'fx/drum/deep.wav')],
    });
    const parent = tree.children[0];
    expect(parent).toMatchObject({ name: 'fx', path: 'fx', count: 2, files: 0 });
    expect(parent.children).toEqual([
      { name: '本目录', path: 'fx', count: 1, files: 1, children: [] },
      { name: 'drum', path: 'fx/drum', count: 1, files: 1, children: [] },
    ]);
    expect(tree.count).toBe(2);
    expect(parent.children.reduce((sum, node) => sum + node.count, parent.files)).toBe(2);
  });
});
