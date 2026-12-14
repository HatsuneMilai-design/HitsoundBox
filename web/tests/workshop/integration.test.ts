import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { routeFromPath, pathForRoute, titleForRoute, loginUrlFor } from '@/lib/route';
import { safeNextPath } from '../../cloud/src/auth';

describe('工坊入口与既有页面隔离', () => {
  it('独立地址支持刷新、标题和登录返回，拒绝非白名单跳转', () => {
    expect(routeFromPath('/WORKSHOP/')).toEqual({ view: 'workshop', viewUserId: null });
    expect(pathForRoute({ view: 'workshop', viewUserId: null })).toBe('/workshop');
    expect(titleForRoute({ view: 'workshop', viewUserId: null })).toBe('音效工坊 - HitsoundBox');
    expect(loginUrlFor('/workshop')).toBe('/api/auth/osu?next=%2Fworkshop');
    expect(safeNextPath('/workshop')).toBe('/workshop');
    for (const path of ['//evil.test/workshop', '/workshop/other', '/workshop?next=https://evil.test', 'https://evil.test/workshop']) expect(safeNextPath(path)).toBe('/');
  });
  it('按需加载并向页面过渡报告就绪，有专属帮助和导航入口', () => {
    const app = readFileSync('src/App.tsx', 'utf8'), page = readFileSync('src/pages/WorkshopPage.tsx', 'utf8');
    expect(app).toContain("lazy(() => import('./pages/WorkshopPage'))");
    expect(page).toContain('usePageReady(ready)');
    expect(readFileSync('src/components/TopBar.tsx', 'utf8')).toContain('nav-workshop');
    expect(readFileSync('src/components/HelpButton.tsx', 'utf8')).toContain('音效工坊 · 使用方法');
  });
  it('不依赖谱面时钟、云保存、第三方采样或在线处理端点', () => {
    for (const file of ['src/workshop/render.ts', 'src/workshop/player.ts', 'src/workshop/storage.ts']) {
      const text = readFileSync(file, 'utf8');
      expect(text).not.toMatch(/from ['"].*(?:editor\/|trackPlayer|heardClock|cloudApi)/);
      expect(text).not.toMatch(/fetch\(['"]https?:\/\//);
    }
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(pkg.dependencies['signalsmith-stretch']).toBeDefined();
    expect(pkg.dependencies.tone).toBeUndefined();
  });
});
