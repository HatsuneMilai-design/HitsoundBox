// 页面地址：首页 / 编辑器 / 我的主页 / 他人主页 / 管理后台各有独立地址——刷新留在原页面、
// 浏览器前进后退在页面间切换、链接可分享。视图状态仍在 store（view / viewUserId / adminTab），App 负责与地址栏双向同步。
// 后台分页也进地址：/admin = 仪表盘，/admin/<分页>（2026-10-08）。
// 纯函数（零 DOM 依赖，tests/route.test.ts）。
// /community 页面已退役，旧链接回首页；/community/<id>/<path> 音效流继续保留。
// 登录回原页的白名单在 cloud/src/auth.ts safeNextPath——新增页面 / 分页地址时两边一起改。

import type { View } from '../store';
import { buildLibraryQuery, parseLibraryUrl } from './libraryUrl';
import { buildChangelogUrl, parseChangelogEntryFromSearch } from './changelog';

/** 后台分页（顺序 = 左侧导航顺序）。 */
export const ADMIN_TABS = [
  'dashboard',
  'users',
  'libraries',
  'files',
  'review',
  'event-reviewers',
  'reports',
  'comments',
  'settings',
  'storage',
  'operations',
  'backup',
  'changelog',
  'logs',
] as const;
export type AdminTab = (typeof ADMIN_TABS)[number];

export const ADMIN_TAB_LABELS: Record<AdminTab, string> = {
  dashboard: '仪表盘',
  users: '用户管理',
  libraries: '音效库管理',
  files: '文件管理',
  review: '审核队列',
  'event-reviewers': '活动审核员',
  reports: '举报处理',
  comments: '评论管理',
  settings: '运营设置',
  storage: '存储维护',
  operations: '运维中心',
  backup: '备份恢复',
  changelog: '更新日志',
  logs: '日志',
};

export type ModQueueTab = 'events' | 'queues';

export interface Route {
  view: View;
  /** 他人主页的 osu! id（其余页面为 null）。 */
  viewUserId: number | null;
  /** 后台分页（只在 view = admin 时有意义；缺省 = 仪表盘）。 */
  adminTab?: AdminTab;
  /** 协同直播房间短码（/l/<code>，进入编辑器并自动加入该房间）。 */
  liveRoomCode?: string | null;
  /** Mod Queue 目标队列主 osu! id（null = 大厅页）。 */
  modQueueOsuId?: number | null;
  /** 活动页分页（'events' = 活动动态 /events，'queues' = 投稿队列 /mod-queue）。 */
  modQueueTab?: ModQueueTab;
  eventPostId?: string | null;
}

const HOME: Route = { view: 'library', viewUserId: null };

const STATIC_PATHS: Record<Exclude<View, 'user' | 'admin' | 'modqueue'>, string> = {
  library: '/',
  editor: '/editor',
  profile: '/me',
  changelog: '/changelog',
  workshop: '/workshop',
  download: '/download',
  licenses: '/licenses',
};

const PAGE_TITLES: Record<View, string> = {
  library: '',
  editor: '编辑器',
  profile: '我的主页',
  user: '用户主页',
  admin: '管理后台',
  changelog: '更新日志',
  workshop: '音效工坊',
  modqueue: '活动',
  download: '桌面客户端',
  licenses: '版权声明',
};

const SITE = 'HitsoundBox';

const isAdminTab = (t: string): t is AdminTab => (ADMIN_TABS as readonly string[]).includes(t);

/** 地址 → 页面（容忍结尾斜杠与大小写；未知地址 / 非法用户 id → 首页；未知后台分页 → 仪表盘）。 */
export function routeFromPath(pathname: string): Route {
  const p = pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const live = /^\/l\/([23456789abcdefghjkmnpqrstuvwxyz]{4,12})$/.exec(p);
  if (live) {
    return { view: 'editor', viewUserId: null, liveRoomCode: live[1] };
  }
  if (p === '/user/self') return { view: 'profile', viewUserId: null };
  const user = /^\/user\/(\d+)$/.exec(p);
  if (user) {
    const id = Number(user[1]);
    return Number.isSafeInteger(id) && id > 0 ? { view: 'user', viewUserId: id } : HOME;
  }
  const event = /^\/events(?:\/([a-z0-9_-]{4,64}))?$/.exec(p);
  if (event || p === '/newcomer-event') {
    const eventPostId = event ? event[1] ?? null : 'newcomer-event';
    return { view: 'modqueue', viewUserId: null, modQueueOsuId: null, modQueueTab: 'events', eventPostId };
  }
  const mq = /^\/mod-queue(?:\/(\d+))?$/.exec(p);
  if (mq) {
    if (!mq[1]) return { view: 'modqueue', viewUserId: null, modQueueOsuId: null, modQueueTab: 'queues' };
    const id = Number(mq[1]);
    return Number.isSafeInteger(id) && id > 0
      ? { view: 'modqueue', viewUserId: null, modQueueOsuId: id, modQueueTab: 'queues' }
      : { view: 'modqueue', viewUserId: null, modQueueOsuId: null, modQueueTab: 'queues' };
  }
  const admin = /^\/admin(?:\/([a-z-]+))?$/.exec(p);
  if (admin) {
    const tab = admin[1] ?? 'dashboard';
    return { view: 'admin', viewUserId: null, adminTab: isAdminTab(tab) ? tab : 'dashboard' };
  }
  for (const [view, path] of Object.entries(STATIC_PATHS) as [Exclude<View, 'user' | 'admin' | 'modqueue'>, string][]) {
    if (p === path) return { view, viewUserId: null };
  }
  if (p === '/desktop') return { view: 'download', viewUserId: null };
  return HOME;
}

/** 页面 → 地址。 */
export function pathForRoute(r: Route): string {
  if (r.view === 'editor' && r.liveRoomCode) return `/l/${r.liveRoomCode}`;
  if (r.view === 'user') return r.viewUserId ? `/user/${r.viewUserId}` : '/';
  if (r.view === 'modqueue') {
    if (r.modQueueOsuId) return `/mod-queue/${r.modQueueOsuId}`;
    if (r.modQueueTab === 'queues') return '/mod-queue';
    return r.eventPostId ? '/events/' + r.eventPostId : '/events';
  }
  if (r.view === 'admin') return !r.adminTab || r.adminTab === 'dashboard' ? '/admin' : `/admin/${r.adminTab}`;
  return STATIC_PATHS[r.view];
}

/** 标签页标题：首页 = 站名；其他 = 「页面名 - 站名」；后台分页 = 「分页名 - 管理后台 - 站名」（仪表盘不加）。 */
export function titleForRoute(r: Route): string {
  if (r.view === 'editor' && r.liveRoomCode) return `协同直播 - 编辑器 - ${SITE}`;
  const page = PAGE_TITLES[r.view];
  if (r.view === 'modqueue' && !r.modQueueOsuId) {
    const sub = r.modQueueTab === 'queues' ? '投稿队列' : r.eventPostId ? '动态详情' : '活动动态';
    return `${sub} - ${page} - ${SITE}`;
  }
  if (r.view === 'admin' && r.adminTab && r.adminTab !== 'dashboard') {
    return `${ADMIN_TAB_LABELS[r.adminTab]} - ${page} - ${SITE}`;
  }
  return page ? `${page} - ${SITE}` : SITE;
}

/**
 * osu! 登录链接：带上当前页面（规范化后的页面地址），授权回来回到这里；
 * 首页带库 / 目录 / 搜索状态时也写进 next，后端只保留白名单字段。
 * 后端 cloud/src/auth.ts safeNextPath 只认同一组页面地址（防开放跳转）。
 */
export function loginUrlFor(pathname: string): string {
  const [pathnameOnly, search = ''] = pathname.split('?');
  let path = pathForRoute(routeFromPath(pathnameOnly));
  // 首页的库 / 目录 / 搜索状态也带进 next；安全白名单在 Worker safeNextPath 复验。
  if (path === '/') {
    const query = buildLibraryQuery(parseLibraryUrl(search));
    if (query) path = `/?${query}`;
  } else if (path === '/changelog' && search) {
    path = buildChangelogUrl(parseChangelogEntryFromSearch(search));
  }
  return path === '/' ? '/api/auth/osu' : `/api/auth/osu?next=${encodeURIComponent(path)}`;
}

/** Match the profile actually rendered, including a numeric link to yourself. */
export function profileView<T extends string>(view: T, target: number | null, self: number | null): T | 'profile' {
  return view === 'user' && self !== null && target === self ? 'profile' : view;
}
