import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommunityLibrary, SoundEntry } from '@/types';
import { LibraryBrowseTree } from '@/components/CategoryTree';

const harness = vi.hoisted(() => ({
  expanded: false,
  libraries: [] as CommunityLibrary[],
  files: {} as Record<number, SoundEntry[]>,
}));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => actual.useState(harness.expanded && initial === false ? true : initial),
  };
});
vi.mock('@/store', () => ({
  useStore: (selector: (state: unknown) => unknown) => selector({
    communityLibraries: harness.libraries, communityFiles: harness.files,
    libraryScope: 'official', selectedCategory: null,
    fetchLibraries: () => Promise.resolve(), fetchCommunityFiles: () => Promise.resolve(),
    setLibraryScope: () => {}, setSelectedCategory: () => {}, setViewUser: () => {},
  }),
}));

function library(id: number, ownerId: number, username: string): CommunityLibrary {
  return {
    id, owner_id: ownerId, owner_username: username, library_name: `上传库 ${id}`,
    cover_image: '', visibility: 'public', tags: '', created_at: '', file_count: 1, is_system: 0,
  };
}
function file(category: string): SoundEntry {
  return { name: 'clap.wav', path: `${category}/clap.wav`, category, format: 'wav', size: 1, duration: null };
}

beforeEach(() => {
  harness.expanded = false;
  harness.libraries = [library(1, 2, 'Lasse'), library(3, 2, 'Lasse'), library(4, 1, 'Alice'), {
    ...library(9, 9, 'osu!'), is_system: 1,
  }];
  harness.files = { 1: [file('合并分类')], 3: [file('合并分类')], 4: [file('其他分类')] };
});

describe('首页音效库直接按用户分类', () => {
  it('官方与站内音效库同级固定在最前，所有普通用户都在顶层，不显示库名与社区总层', () => {
    const html = renderToStaticMarkup(createElement(LibraryBrowseTree));
    expect(html.indexOf('osu!音效库')).toBeGreaterThan(-1);
    expect(html.indexOf('站内音效库')).toBeGreaterThan(html.indexOf('osu!音效库'));
    expect(html).toContain('下载站内音效库的全部音效');
    expect(html.indexOf('站内音效库')).toBeLessThan(html.indexOf('Alice'));
    expect(html.indexOf('Alice')).toBeLessThan(html.indexOf('Lasse'));
    expect(html).not.toContain('上传库 ');
    expect(html).not.toContain('社区用户');
    expect(html).not.toContain('客户端内置音效');
    expect(html).not.toMatch(/>\d+<\/span>/);
  });

  it('展开后直接列合并分类，只有一级缩进且不重复同名分类', () => {
    harness.expanded = true;
    const html = renderToStaticMarkup(createElement(LibraryBrowseTree));
    expect(html.match(/>合并分类</g)).toHaveLength(1);
    const userCategories = html.slice(html.indexOf('>Alice<'));
    expect(userCategories).toContain('padding-left:20px');
    expect(userCategories).not.toContain('padding-left:34px');
    expect(html).toContain('>其他分类<');
    expect(html).not.toContain('上传库 ');
    expect(html).not.toMatch(/>\d+<\/span>/);
  });
});
