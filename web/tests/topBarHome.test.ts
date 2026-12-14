import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { useStore } from '@/store';

describe('首页按钮回到官方库', () => {
  it('store 的 setLibraryScope(official) 清除社区库范围与旧分类', () => {
    useStore.setState({
      view: 'library',
      libraryScope: { kind: 'community', id: 42 },
      selectedCategory: 'drums',
    });
    useStore.getState().setLibraryScope('official');
    expect(useStore.getState().libraryScope).toBe('official');
    expect(useStore.getState().selectedCategory).toBeNull();
  });

  it('TopBar 首页按钮在切回 library 时显式重置 libraryScope', () => {
    const source = readFileSync('src/components/TopBar.tsx', 'utf8');
    const label = source.indexOf('首页');
    const button = source.slice(source.lastIndexOf('<button', label), source.indexOf('</button>', label));
    expect(button).toContain("navigateLibrary('official')");
  });

  it('TopBar 移除独立设置齿轮按钮，未登录展示看板娘游客头像菜单含登录与设置', () => {
    const source = readFileSync('src/components/TopBar.tsx', 'utf8');
    expect(source).not.toContain('topbar-web-settings-btn');
    expect(source).toContain('guest-avatar.webp');
    expect(source).toContain('data-testid="topbar-guest-avatar"');
    expect(source).toContain('data-testid="topbar-guest-login"');
    expect(source).toContain('data-testid="topbar-web-settings"');
  });
});
