import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isAdminOnlyChangelogEntry, type ChangelogEntry } from '../../src/lib/changelog';
import { CHANGELOG } from '../../src/data/changelog';
import { safeNextPath } from '../../cloud/src/auth';
import { apiChangelog, syncChangelogNotifications } from '../../cloud/src/changelogNotifications';
import { ensureNotificationPrefsSchema } from '../../cloud/src/notificationPrefs';
import { createSession } from '../../cloud/src/db';
import { apiNotifications, apiNotificationsRead } from '../../cloud/src/social';
import { securityDbFixture } from './securityDbFixture';

const entry = (id: string, title: string, date = '2026-11-24', kind: ChangelogEntry['kind'] = 'feature'): ChangelogEntry => ({
  id,
  title,
  date,
  time: '12:00:00',
  timeSource: 'record',
  kind,
  areas: ['编辑器'],
  items: [`${title} 的详细说明`],
});

let f: ReturnType<typeof securityDbFixture>;

beforeEach(() => {
  f = securityDbFixture();
  f.sqlite.exec(`
    INSERT INTO users(id, osu_id, username, is_system_user) VALUES
      (1, 1001, 'alice', 0),
      (2, 1002, 'bob', 0),
      (3, 896613, 'Lasse', 1);
  `);
});

afterEach(() => f.sqlite.close());

describe('更新日志全员通知广播（changelogNotifications）', () => {
  it('首次初始化仅记录历史基线，不向用户补发老日志刷屏', async () => {
    const initial = [entry('old-2', '旧更新二', '2026-11-22'), entry('old-1', '旧更新一', '2026-11-21')];
    const r1 = await syncChangelogNotifications(f.db, initial);
    expect(r1).toEqual({ seeded: 2, broadcasted: 0, recipients: 0, cached: false });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM notifications').get()).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM changelog_broadcasts WHERE seeded = 1').get()).toEqual({ n: 2 });

    // 同指纹再次调用直接命中实例缓存
    const r2 = await syncChangelogNotifications(f.db, initial);
    expect(r2).toEqual({ seeded: 0, broadcasted: 0, recipients: 0, cached: true });
  });

  it('默认关闭更新推送时新日志不推给未开启的用户；开启后仅向已开启的非系统用户推送', async () => {
    const base = [entry('old-1', '旧更新一', '2026-11-21')];
    await syncChangelogNotifications(f.db, base);

    // 未配置 user_notification_prefs（默认关闭）：新增日志时 recipients 应为 0
    const defaultOffRes = await syncChangelogNotifications(f.db, [
      entry('opt-off-only', '默认关闭不推送'),
      ...base,
    ]);
    expect(defaultOffRes).toEqual({ seeded: 0, broadcasted: 1, recipients: 0, cached: false });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM notifications').get()).toEqual({ n: 0 });

    // 为 alice(1), bob(2) 和系统用户 Lasse(3) 开启 notify_updates
    f.sqlite.exec(`
      INSERT INTO user_notification_prefs (user_id, notify_updates, notify_followed_live, updated_at) VALUES
        (1, 1, 0, datetime('now')),
        (2, 1, 0, datetime('now')),
        (3, 1, 0, datetime('now'))
      ON CONFLICT(user_id) DO UPDATE SET notify_updates = 1;
    `);

    // 一次新增两条（newest 在前，older-new 在后）
    const updated = [
      entry('new-2', '最新功能二', '2026-11-24', 'feature'),
      entry('new-1', '体验优化一', '2026-11-23', 'improvement'),
      entry('opt-off-only', '默认关闭不推送'),
      ...base,
    ];
    const r = await syncChangelogNotifications(f.db, updated);
    expect(r).toEqual({ seeded: 0, broadcasted: 2, recipients: 4, cached: false });

    // 系统用户 Lasse (id=3) 即使表内有记录也不收通知；alice 和 bob 各收到 2 条
    const lasseCount = f.sqlite.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = 3').get();
    expect(lasseCount).toEqual({ n: 0 });

    const aliceRows = f.sqlite
      .prepare('SELECT id, type, payload, read_at FROM notifications WHERE user_id = 1 ORDER BY id DESC')
      .all() as { id: number; type: string; payload: string; read_at: string | null }[];
    expect(aliceRows).toHaveLength(2);
    expect(aliceRows[0].type).toBe('changelog');
    expect(JSON.parse(aliceRows[0].payload)).toEqual({
      changelogId: 'new-2',
      title: '最新功能二',
      kind: 'feature',
      date: '2026-11-24',
    });
    expect(JSON.parse(aliceRows[1].payload)).toEqual({
      changelogId: 'new-1',
      title: '体验优化一',
      kind: 'improvement',
      date: '2026-11-23',
    });
    expect(aliceRows[0].read_at).toBeNull();
  });

  it('多实例并发同步或重复同步同一批新日志绝对幂等，不重复推送', async () => {
    await ensureNotificationPrefsSchema(f.db);
    f.sqlite.exec(`
      INSERT INTO user_notification_prefs (user_id, notify_updates, notify_followed_live, updated_at) VALUES
        (1, 1, 0, datetime('now')),
        (2, 1, 0, datetime('now'));
    `);
    const base = [entry('old-1', '旧更新一')];
    await syncChangelogNotifications(f.db, base);

    const updated = [entry('new-concurrent', '并发测试更新'), ...base];
    // 构造两个独立 D1Database 包装对象，模拟两个冷启动 Worker 实例同时访问同一库
    const dbClone = { ...f.db } as typeof f.db;
    const results = await Promise.all([
      syncChangelogNotifications(f.db, updated),
      syncChangelogNotifications(f.db, updated),
      syncChangelogNotifications(dbClone, updated),
    ]);
    expect(results.reduce((sum, result) => sum + result.recipients, 0)).toBe(2);
    expect(f.sqlite.prepare("SELECT COUNT(*) AS n FROM notifications WHERE type = 'changelog'").get()).toEqual({ n: 2 });

    // 新注册用户不会收到已广播过的旧日志
    f.sqlite.exec("INSERT INTO users(id, osu_id, username, is_system_user) VALUES (4, 1004, 'charlie', 0)");
    const dbClone2 = { ...f.db } as typeof f.db;
    const r3 = await syncChangelogNotifications(dbClone2, updated);
    expect(r3).toEqual({ seeded: 0, broadcasted: 0, recipients: 0, cached: false });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = 4').get()).toEqual({ n: 0 });
  });

  it('GET /api/notifications 会触发同步并可正常标记单条已读', async () => {
    await ensureNotificationPrefsSchema(f.db);
    f.sqlite.exec(`
      INSERT INTO user_notification_prefs (user_id, notify_updates, notify_followed_live, updated_at)
      VALUES (1, 1, 0, datetime('now'));
    `);
    // 预先把除最新一条外的全部 CHANGELOG 记为基线，模拟刚推送了一条最新更新日志
    const [latest, ...previous] = CHANGELOG;
    await syncChangelogNotifications(f.db, previous);

    const token = await createSession(f.db, 1);
    const req = new Request('https://example.test/api/notifications', {
      headers: { Cookie: `osl_session=${token}` },
    });
    const res = await apiNotifications(req, f.env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      notifications: { id: number; type: string; payload: { changelogId?: string; title?: string }; read_at: string | null }[];
      unreadCount: number;
    };
    expect(body.unreadCount).toBe(1);
    expect(body.notifications[0].type).toBe('changelog');
    expect(body.notifications[0].payload.changelogId).toBe(latest.id);
    expect(body.notifications[0].payload.title).toBe(latest.title);

    const readRes = await apiNotificationsRead(
      new Request('https://example.test/api/notifications/read', {
        method: 'POST',
        headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [body.notifications[0].id] }),
      }),
      f.env,
    );
    expect(readRes.status).toBe(200);
    expect(await readRes.json()).toEqual({ ok: true, unreadCount: 0 });
  });

  it('GET /api/changelog 返回公开更新日志列表；safeNextPath 只放行合法 entry 深链', async () => {
    const res = await apiChangelog(new Request('https://example.test/api/changelog'), f.env);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toContain('private');
    expect(res.headers.get('Vary')).toContain('Cookie');
    const data = (await res.json()) as { changelog: ChangelogEntry[] };
    const expectedPublic = CHANGELOG.filter((e) => !isAdminOnlyChangelogEntry(e));
    expect(data.changelog.length).toBe(expectedPublic.length);
    expect(data.changelog[0].id).toBe(expectedPublic[0].id);

    expect(safeNextPath('/changelog?entry=live-capsule-chat')).toBe('/changelog?entry=live-capsule-chat');
    expect(safeNextPath('/changelog?entry=live-capsule-chat&next=https://evil.test')).toBe('/changelog?entry=live-capsule-chat');
    expect(safeNextPath('/changelog?entry=../bad')).toBe('/changelog');
  });
});
