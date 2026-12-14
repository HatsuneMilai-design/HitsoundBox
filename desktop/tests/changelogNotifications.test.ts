import { describe, expect, it } from 'vitest';
import {
  buildChangelogUrl,
  filterVisibleChangelogEntries,
  mergeChangelogEntries,
  normalizeChangelogEntryId,
  parseChangelogEntryFromSearch,
  type ChangelogEntry,
} from '@/lib/changelog';
import { loginUrlFor } from '@/lib/route';
import { useStore } from '@/store';
import { setLeaveGuard } from '@/lib/leaveGuard';

const sample = (id: string, title: string): ChangelogEntry => ({
  id,
  title,
  date: '2026-11-24',
  time: '12:00:00',
  timeSource: 'record',
  kind: 'feature',
  areas: ['编辑器'],
  items: [`${title} 说明`],
});

describe('更新日志深链解析、远端合并与导航状态', () => {
  it('解析并规范化 ?entry= 与 #changelog-entry- 深链，拒绝非法字符', () => {
    expect(normalizeChangelogEntryId('live-capsule-chat')).toBe('live-capsule-chat');
    expect(normalizeChangelogEntryId('../etc')).toBeNull();
    expect(parseChangelogEntryFromSearch('?entry=live-capsule-chat')).toBe('live-capsule-chat');
    expect(parseChangelogEntryFromSearch('', '#changelog-entry-live-capsule-chat')).toBe('live-capsule-chat');
    expect(parseChangelogEntryFromSearch('?entry=bad/id', '#fallback-id')).toBe('fallback-id');
    expect(buildChangelogUrl('live-capsule-chat')).toBe('/changelog?entry=live-capsule-chat');
    expect(buildChangelogUrl('../bad')).toBe('/changelog');
    expect(loginUrlFor('/changelog?entry=live-capsule-chat&foo=bar')).toBe(
      '/api/auth/osu?next=%2Fchangelog%3Fentry%3Dlive-capsule-chat',
    );
  });

  it('合并远端最新日志与本地静态备份时去重并过滤非法条目', () => {
    const local = [sample('a', '本地A'), sample('b', '本地B')];
    const remote = [
      sample('c', '网站最新C'),
      sample('a', '远端更新后的A'),
      { id: 'bad', title: '' },
      null,
    ];
    const merged = mergeChangelogEntries(remote, local);
    expect(merged.map((e) => `${e.id}:${e.title}`)).toEqual([
      'c:网站最新C',
      'a:远端更新后的A',
      'b:本地B',
    ]);
    const filtered = filterVisibleChangelogEntries(
      [...merged, { ...sample('adm', '后台更新'), areas: ['管理后台'], visibility: 'admin' }],
      false,
    );
    expect(filtered.some((e) => e.id === 'adm')).toBe(false);
    expect(
      filterVisibleChangelogEntries(
        [...merged, { ...sample('adm', '后台更新'), areas: ['管理后台'], visibility: 'admin' }],
        true,
      ).some((e) => e.id === 'adm'),
    ).toBe(true);
  });

  it('navigateChangelog 走离开守卫并正确写入目标条目与版本号', () => {
    useStore.setState({ view: 'library', changelogTargetId: null, changelogNavigationRevision: 0 });
    expect(useStore.getState().navigateChangelog('live-capsule-chat')).toBe(true);
    expect(useStore.getState().view).toBe('changelog');
    expect(useStore.getState().changelogTargetId).toBe('live-capsule-chat');
    expect(useStore.getState().changelogNavigationRevision).toBe(1);

    // 同一页面再次点击更新日志通知也会递增版本号以重新触发滚动高亮
    expect(useStore.getState().navigateChangelog('live-capsule-chat')).toBe(true);
    expect(useStore.getState().changelogNavigationRevision).toBe(2);

    // 手动切去其他页面后清空 target
    useStore.getState().setView('editor');
    expect(useStore.getState().changelogTargetId).toBeNull();

    // 离开守卫拦截时不切换视图也不改 target，放行后继续跳至目标更新项
    let blocked = false;
    const pending: { resume?: () => void } = {};
    const clearGuard = setLeaveGuard((proceed) => {
      blocked = true;
      pending.resume = proceed;
      return true;
    });
    try {
      expect(useStore.getState().navigateChangelog('live-capsule-chat')).toBe(false);
      expect(blocked).toBe(true);
      expect(useStore.getState().view).toBe('editor');
      expect(useStore.getState().changelogTargetId).toBeNull();
      pending.resume?.();
      expect(useStore.getState().view).toBe('changelog');
      expect(useStore.getState().changelogTargetId).toBe('live-capsule-chat');
    } finally {
      clearGuard();
    }
  });
});
