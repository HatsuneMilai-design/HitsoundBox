// 页面地址（2026-10-08 用户需求）：原先首页 / 社区 / 编辑器等只是内存里的 view 状态，地址栏永远是 /——
// 刷新回首页、后退键不能在页面间返回、页面不能分享。改为每个页面有独立地址（src/lib/route.ts）。

import { describe, expect, it } from 'vitest';
import { pathForRoute, routeFromPath, titleForRoute } from '@/lib/route';

describe('routeFromPath（地址 → 页面）', () => {
  it('保留页面各有地址，原社区地址回到首页', () => {
    expect(routeFromPath('/')).toEqual({ view: 'library', viewUserId: null });
    expect(routeFromPath('/community')).toEqual({ view: 'library', viewUserId: null });
    expect(routeFromPath('/editor')).toEqual({ view: 'editor', viewUserId: null });
    expect(routeFromPath('/me')).toEqual({ view: 'profile', viewUserId: null });
    expect(routeFromPath('/user/123456')).toEqual({ view: 'user', viewUserId: 123456 });
    expect(routeFromPath('/admin')).toEqual({ view: 'admin', viewUserId: null, adminTab: 'dashboard' });
  });

  it('客户端下载页 /download 与 /desktop 规范化、标题与登录回跳一致', async () => {
    const { loginUrlFor } = await import('@/lib/route');
    expect(routeFromPath('/download')).toEqual({ view: 'download', viewUserId: null });
    expect(routeFromPath('/desktop/')).toEqual({ view: 'download', viewUserId: null });
    expect(pathForRoute({ view: 'download', viewUserId: null })).toBe('/download');
    expect(titleForRoute({ view: 'download', viewUserId: null })).toBe('桌面客户端 - HitsoundBox');
    expect(loginUrlFor('/download')).toBe('/api/auth/osu?next=%2Fdownload');
  });

  it('版权声明页 /licenses 规范化、标题与登录回跳一致', async () => {
    const { loginUrlFor } = await import('@/lib/route');
    expect(routeFromPath('/licenses')).toEqual({ view: 'licenses', viewUserId: null });
    expect(routeFromPath('/LICENSES/')).toEqual({ view: 'licenses', viewUserId: null });
    expect(pathForRoute({ view: 'licenses', viewUserId: null })).toBe('/licenses');
    expect(titleForRoute({ view: 'licenses', viewUserId: null })).toBe('版权声明 - HitsoundBox');
    expect(loginUrlFor('/licenses')).toBe('/api/auth/osu?next=%2Flicenses');
  });

  it('更新日志独立路由、标题与登录回跳一致，旧后台日志不混入', async () => {
    const { loginUrlFor } = await import('@/lib/route');
    expect(routeFromPath('/changelog')).toEqual({ view:'changelog',viewUserId:null });
    expect(pathForRoute(routeFromPath('/CHANGELOG/'))).toBe('/changelog');
    expect(titleForRoute(routeFromPath('/changelog'))).toBe('更新日志 - HitsoundBox');
    expect(loginUrlFor('/changelog')).toBe('/api/auth/osu?next=%2Fchangelog');
    expect(loginUrlFor('/changelog?entry=live-capsule-chat&evil=1')).toBe('/api/auth/osu?next=%2Fchangelog%3Fentry%3Dlive-capsule-chat');
    expect(loginUrlFor('/changelog?entry=../bad')).toBe('/api/auth/osu?next=%2Fchangelog');
    expect(routeFromPath('/admin/logs')).toEqual({ view:'admin',viewUserId:null,adminTab:'logs' });
  });

  it('容忍结尾斜杠与大小写', () => {
    expect(routeFromPath('/editor/')).toEqual({ view: 'editor', viewUserId: null });
    expect(routeFromPath('/Community')).toEqual({ view: 'library', viewUserId: null });
    expect(routeFromPath('/user/42/')).toEqual({ view: 'user', viewUserId: 42 });
  });

  it('未知地址 / 非法用户 id → 首页', () => {
    expect(routeFromPath('/foo')).toEqual({ view: 'library', viewUserId: null });
    expect(routeFromPath('/user/abc')).toEqual({ view: 'library', viewUserId: null });
    expect(routeFromPath('/user/0')).toEqual({ view: 'library', viewUserId: null });
    expect(routeFromPath('/user/')).toEqual({ view: 'library', viewUserId: null });
    expect(routeFromPath('/community/12/a.wav')).toEqual({ view: 'library', viewUserId: null });
  });

  it('协同直播短链 /l/<6位码> 解析与回写互逆，登录回跳保留直播地址', async () => {
    const { loginUrlFor } = await import('@/lib/route');
    expect(routeFromPath('/l/k7m3x9')).toEqual({ view: 'editor', viewUserId: null, liveRoomCode: 'k7m3x9' });
    expect(routeFromPath('/L/K7M3X9/')).toEqual({ view: 'editor', viewUserId: null, liveRoomCode: 'k7m3x9' });
    expect(pathForRoute({ view: 'editor', viewUserId: null, liveRoomCode: 'k7m3x9' })).toBe('/l/k7m3x9');
    expect(titleForRoute({ view: 'editor', viewUserId: null, liveRoomCode: 'k7m3x9' })).toBe('协同直播 - 编辑器 - HitsoundBox');
    expect(loginUrlFor('/l/k7m3x9')).toBe('/api/auth/osu?next=%2Fl%2Fk7m3x9');
    expect(routeFromPath('/l/bad!')).toEqual({ view: 'library', viewUserId: null });
  });
});

describe('pathForRoute（页面 → 地址）', () => {
  it('与 routeFromPath 互逆', () => {
    for (const p of ['/', '/editor', '/me', '/user/7', '/admin']) {
      expect(pathForRoute(routeFromPath(p))).toBe(p);
    }
  });

  it('他人主页缺 id → 首页', () => {
    expect(pathForRoute({ view: 'user', viewUserId: null })).toBe('/');
  });
});

describe('titleForRoute（标签页标题）', () => {
  it('首页用站名；其他页面「页面名 - 站名」', () => {
    expect(titleForRoute({ view: 'library', viewUserId: null })).toBe('HitsoundBox');
    expect(titleForRoute({ view: 'editor', viewUserId: null })).toBe('编辑器 - HitsoundBox');
    expect(titleForRoute({ view: 'profile', viewUserId: null })).toBe('我的主页 - HitsoundBox');
  });
});

describe('loginUrlFor（登录链接带上当前页面）', () => {
  it('未知查询参数不进入编辑器 next，仅保留规范路径', async () => {
    const { loginUrlFor } = await import('@/lib/route');
    expect(loginUrlFor('/editor?discussion=share_123&next=https://evil.test')).toBe('/api/auth/osu?next=%2Feditor');
    expect(loginUrlFor('/me?discussion=share_123')).toBe('/api/auth/osu?next=%2Fme');
  });
  it('非首页带 next；首页不带', async () => {
    const { loginUrlFor } = await import('@/lib/route');
    expect(loginUrlFor('/editor')).toBe('/api/auth/osu?next=%2Feditor');
    expect(loginUrlFor('/user/42')).toBe('/api/auth/osu?next=%2Fuser%2F42');
    expect(loginUrlFor('/')).toBe('/api/auth/osu');
  });
  it('首页的库 / 目录 / 搜索状态进入 next，外站参数不进入', async () => {
    const { loginUrlFor } = await import('@/lib/route');
    expect(loginUrlFor('/?library=3&category=bell&q=x')).toBe('/api/auth/osu?next=%2F%3Flibrary%3D3%26category%3Dbell%26q%3Dx');
    expect(loginUrlFor('/?library=3&next=https%3A%2F%2Fevil.test')).toBe('/api/auth/osu?next=%2F%3Flibrary%3D3');
    expect(loginUrlFor('/?q=%20')).toBe('/api/auth/osu');
  });
  it('先按页面规范化（未知地址当首页）', async () => {
    const { loginUrlFor } = await import('@/lib/route');
    expect(loginUrlFor('/Community/')).toBe('/api/auth/osu');
    expect(loginUrlFor('/foo')).toBe('/api/auth/osu');
  });
});

describe('后台分页地址（2026-10-08）', () => {
  it('/admin = 仪表盘；/admin/<分页> = 对应分页；未知分页 → 仪表盘', () => {
    expect(routeFromPath('/admin')).toEqual({ view: 'admin', viewUserId: null, adminTab: 'dashboard' });
    expect(routeFromPath('/admin/users')).toEqual({ view: 'admin', viewUserId: null, adminTab: 'users' });
    expect(routeFromPath('/admin/Logs/')).toEqual({ view: 'admin', viewUserId: null, adminTab: 'logs' });
    expect(routeFromPath('/admin/nope')).toEqual({ view: 'admin', viewUserId: null, adminTab: 'dashboard' });
    expect(routeFromPath('/admin/dashboard')).toEqual({ view: 'admin', viewUserId: null, adminTab: 'dashboard' });
  });

  it('十二个分页都有地址，与 routeFromPath 互逆；仪表盘就是 /admin', () => {
    const tabs = ['users', 'libraries', 'files', 'review', 'event-reviewers', 'reports', 'comments', 'settings', 'storage', 'backup', 'changelog', 'logs'];
    for (const t of tabs) expect(pathForRoute(routeFromPath(`/admin/${t}`))).toBe(`/admin/${t}`);
    expect(pathForRoute({ view: 'admin', viewUserId: null, adminTab: 'dashboard' })).toBe('/admin');
    expect(pathForRoute({ view: 'admin', viewUserId: null })).toBe('/admin');
  });

  it('标题带分页名；登录链接带上分页', async () => {
    const { loginUrlFor } = await import('@/lib/route');
    expect(titleForRoute({ view: 'admin', viewUserId: null, adminTab: 'users' })).toBe('用户管理 - 管理后台 - HitsoundBox');
    expect(titleForRoute({ view: 'admin', viewUserId: null, adminTab: 'dashboard' })).toBe('管理后台 - HitsoundBox');
    expect(loginUrlFor('/admin/reports')).toBe('/api/auth/osu?next=%2Fadmin%2Freports');
  });
});
