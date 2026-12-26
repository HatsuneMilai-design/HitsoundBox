import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, deleteSession, getSessionUser, hashSessionToken, listFollowees, setUserStatus } from '../../cloud/src/db';
import { buildSearchQueries } from '../../cloud/src/search';
import { canSeeLibrary, requireAuth, sessionUser } from '../../cloud/src/guards';
import { securityDbFixture } from './securityDbFixture';

vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
vi.mock('../../cloud/src/libraryClassification', async (original) => ({
  ...await original<typeof import('../../cloud/src/libraryClassification')>(), ensureLibraryClassification: async () => {},
}));
vi.mock('../../cloud/src/fileCounts', async (original) => ({
  ...await original<typeof import('../../cloud/src/fileCounts')>(), ensureFileCounts: async () => {},
}));
import { apiAdminLibraryStatus, apiAdminReportAction } from '../../cloud/src/adminOps';
import worker from '../../cloud/src/worker';

let f: ReturnType<typeof securityDbFixture>;
beforeEach(() => {
  f = securityDbFixture();
  f.sqlite.exec(`INSERT INTO users(id, osu_id, username, role) VALUES
    (1, 101, 'owner', 'user'), (2, 102, 'viewer', 'user'),
    (3, 103, 'admin', 'admin'), (4, 104, 'super', 'superadmin');`);
});
afterEach(() => f.sqlite.close());

describe('会话只接受 cookie 原文的摘要，不接受摘要或遗留明文作为凭据', () => {
  it('in-flight logins cannot mint a session after a ban, and legacy rows grant no read access', async () => {
    const before = await createSession(f.db, 1);
    const inFlight = createSession(f.db, 1);
    f.sqlite.exec("UPDATE users SET status='banned' WHERE id=1");
    await expect(inFlight).rejects.toThrow('账号无法登录');
    const req = new Request('https://local.test/api/notifications', { headers: { Cookie: 'osl_session=' + before } });
    expect(await getSessionUser(f.db, before)).toBeNull();
    expect(await sessionUser(req, f.env)).toBeNull();
    expect(await requireAuth(req, f.env)).toMatchObject({ res: { status: 403 } });
    await setUserStatus(f.db, 1, 'banned', 'reason', 3);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=1').get()).toEqual({ n: 0 });
  });
  it('新会话原文照常登录，数据库中的摘要不能重放，也不会被改写', async () => {
    const token = await createSession(f.db, 1);
    const digest = await hashSessionToken(token);
    expect(await getSessionUser(f.db, token)).toMatchObject({ id: 1 });
    expect(await getSessionUser(f.db, digest)).toBeNull();
    expect(f.sqlite.prepare('SELECT token FROM sessions').all()).toEqual([{ token: digest }]);
  });

  it('遗留明文会话需重新登录，新摘要会话保持有效', async () => {
    f.sqlite.exec("INSERT INTO sessions(token,user_id,expires_at) VALUES ('legacy-token',1,datetime('now','+1 day'))");
    const token = await createSession(f.db, 1);
    expect(await getSessionUser(f.db, 'legacy-token')).toBeNull();
    expect(await getSessionUser(f.db, token)).toMatchObject({ id: 1 });
  });

  it('登出只删除给定 cookie 原文对应的摘要行，摘要不能用来删除别人的会话', async () => {
    const token = await createSession(f.db, 1);
    await deleteSession(f.db, await hashSessionToken(token));
    expect(await getSessionUser(f.db, token)).toMatchObject({ id: 1 });
    await deleteSession(f.db, token);
    expect(await getSessionUser(f.db, token)).toBeNull();
  });

  it('过期摘要会话仍顺手回收，空 cookie 仍匿名', async () => {
    const token = await createSession(f.db, 1);
    f.sqlite.exec("UPDATE sessions SET expires_at=datetime('now','-1 day')");
    expect(await getSessionUser(f.db, token)).toBeNull();
    expect(f.sqlite.prepare('SELECT * FROM sessions').all()).toEqual([]);
    expect(await getSessionUser(f.db, '')).toBeNull();
  });
});

describe('公开库计数统一审核、hidden 与可见性规则', () => {
  beforeEach(() => {
    f.sqlite.exec(`INSERT INTO follows(follower_id,followee_id) VALUES(2,1);
      INSERT INTO libraries(id,owner_id,library_name,visibility,verification_status,status,is_system) VALUES
        (1,1,'public','public','verified','visible',0),
        (2,1,'approved','public','approved',NULL,0),
        (3,1,'hidden','public','verified','hidden',0),
        (4,1,'pending','public','pending','visible',0),
        (5,1,'private','private','verified','visible',0),
        (6,1,'official','public','pending','visible',1),
        (7,1,'hidden-official','public','verified','hidden',1);`);
  });

  it('关注页计数不包含 hidden、private 或待审核普通库', async () => {
    expect(await listFollowees(f.db, 2)).toEqual([expect.objectContaining({ library_count: 3 })]);
  });

  it('首页公开库列表排除 hidden 普通库和官方库，保留已审核与正常官方库', async () => {
    const response = await worker.fetch(new Request('https://example.test/api/libraries'),
      { ...f.env, RATE_LIMITS: 'off', EDGE_CACHE: 'off' }, { waitUntil() {} } as unknown as ExecutionContext);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.libraries.map((lib: { id: number }) => lib.id).sort((a: number, b: number) => a - b)).toEqual([1, 2, 6]);
  });

  it('已经删除的社区热门和精选接口不再可用', async () => {
    const env = { ...f.env, RATE_LIMITS: 'off', EDGE_CACHE: 'off' };
    const ctx = { waitUntil() {} } as unknown as ExecutionContext;
    expect((await worker.fetch(new Request('https://example.test/api/libraries/popular'), env, ctx)).status).toBe(404);
    expect((await worker.fetch(new Request('https://example.test/api/admin/libraries/1/featured', {
      method: 'POST', headers: { Origin: 'https://example.test', 'Content-Type': 'application/json' }, body: '{"featured":1}',
    }), env, ctx)).status).toBe(404);
  });

  it('搜索用户的计数对匿名与其他用户只含公开库，库主仍可看自己的全部库', () => {
    for (const viewer of [null, 2]) {
      const query = buildSearchQueries('owner', viewer)!.users;
      expect(f.sqlite.prepare(query.sql).all(...query.args)).toEqual([expect.objectContaining({ library_count: 3 })]);
    }
    const ownQuery = buildSearchQueries('owner', 1)!.users;
    expect(f.sqlite.prepare(ownQuery.sql).all(...ownQuery.args)).toEqual([expect.objectContaining({ library_count: 7 })]);
  });

  it('公开 SQL 与共享门禁逐项一致，保留 owner 与管理员查看 hidden 的规则', async () => {
    const { publicLibrarySql, isPublicLibrary } = await import('../../cloud/src/publicLibraryPolicy');
    const libs = f.sqlite.prepare('SELECT * FROM libraries').all();
    const ids = f.sqlite.prepare(`SELECT id FROM libraries l WHERE ${publicLibrarySql('l')}`).all().map(row => row.id);
    expect(ids).toEqual([1, 2, 6]);
    for (const lib of libs) {
      expect(isPublicLibrary(lib)).toBe(canSeeLibrary(f.env, lib, null));
      expect(isPublicLibrary(lib)).toBe(ids.includes(lib.id));
    }
    const hidden = libs.find(lib => lib.id === 3);
    const privateLib = libs.find(lib => lib.id === 5);
    expect(canSeeLibrary(f.env, hidden, { id: 1, role: 'user' })).toBe(true);
    expect(canSeeLibrary(f.env, hidden, { id: 3, role: 'admin' })).toBe(true);
    expect(canSeeLibrary(f.env, privateLib, { id: 3, role: 'admin' })).toBe(false);
  });
});

describe('官方库下架的两个服务端入口具有同一 superadmin 门禁', () => {
  beforeEach(() => {
    f.sqlite.exec(`INSERT INTO libraries(id,owner_id,library_name,is_system) VALUES(1,1,'official',1),(2,1,'ordinary',0);
      INSERT INTO reports(id,target_type,target_id,reporter_id,kind,status) VALUES
        (1,'library','1',2,'other','open'),(2,'library','2',2,'other','open');`);
  });
  async function requestAs(actor: number, path: string, body: unknown) {
    const token = await createSession(f.db, actor);
    return new Request(`https://example.test${path}`, {
      method: 'POST', headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  }
  it('管理员既不能直接隐藏官方库，也不能用举报 hide 绕过，举报仍待处理', async () => {
    const status = await apiAdminLibraryStatus(await requestAs(3, '/api/admin/libraries/1/status', { status: 'hidden' }), f.env, '1');
    const report = await apiAdminReportAction(await requestAs(3, '/api/admin/reports/1', { action: 'hide' }), f.env, '1');
    expect([status.status, report.status]).toEqual([403, 403]);
    expect(f.sqlite.prepare('SELECT status FROM libraries WHERE id=1').get()).toEqual({ status: 'visible' });
    expect(f.sqlite.prepare('SELECT status FROM reports WHERE id=1').get()).toEqual({ status: 'open' });
    expect(f.sqlite.prepare('SELECT * FROM admin_actions').all()).toEqual([]);
  });
  it('超级管理员举报 hide 正常下架官方库并处理举报', async () => {
    const response = await apiAdminReportAction(await requestAs(4, '/api/admin/reports/1', { action: 'hide' }), f.env, '1');
    expect(response.status).toBe(200);
    expect(f.sqlite.prepare('SELECT status FROM libraries WHERE id=1').get()).toEqual({ status: 'hidden' });
    expect(f.sqlite.prepare('SELECT status FROM reports WHERE id=1').get()).toEqual({ status: 'resolved' });
  });
  it('普通库 hide 和仅 resolve 官方库举报仍允许普通管理员', async () => {
    const response = await apiAdminReportAction(await requestAs(3, '/api/admin/reports/2', { action: 'hide' }), f.env, '2');
    expect(response.status).toBe(200);
    expect(f.sqlite.prepare('SELECT status FROM libraries WHERE id=2').get()).toEqual({ status: 'hidden' });
    expect((await apiAdminReportAction(await requestAs(3, '/api/admin/reports/1', { action: 'resolve' }), f.env, '1')).status).toBe(200);
    expect(f.sqlite.prepare('SELECT status FROM libraries WHERE id=1').get()).toEqual({ status: 'visible' });
  });
  it('100 并发举报竞争（hide/dismiss/resolve 混合）仅成功一次且零部分提交', async () => {
    f.sqlite.exec(`INSERT INTO comments(id,library_id,user_id,content,status) VALUES(10,2,2,'hello','visible');
      INSERT INTO reports(id,target_type,target_id,reporter_id,kind,status) VALUES(3,'comment','10',2,'spam','open');`);
    const actions = ['hide', 'dismiss', 'resolve'] as const;
    const requests = await Promise.all(
      Array.from({ length: 100 }, (_, i) => requestAs(i % 2 === 0 ? 3 : 4, '/api/admin/reports/3', { action: actions[i % actions.length] })),
    );
    const responses = await Promise.all(requests.map((req) => apiAdminReportAction(req, f.env, '3')));
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.every((s) => s === 200 || s === 409 || s === 422)).toBe(true);

    const audits = f.sqlite.prepare('SELECT action, target FROM admin_actions WHERE target = ?').all('comment:10') as { action: string; target: string }[];
    expect(audits).toHaveLength(1);
    const reportRow = f.sqlite.prepare('SELECT status FROM reports WHERE id = 3').get() as { status: string };
    const commentRow = f.sqlite.prepare('SELECT status FROM comments WHERE id = 10').get() as { status: string };
    if (audits[0].action === 'report.hide') {
      expect(reportRow.status).toBe('resolved');
      expect(commentRow.status).toBe('hidden');
    } else if (audits[0].action === 'report.dismiss') {
      expect(reportRow.status).toBe('dismissed');
      expect(commentRow.status).toBe('visible');
    } else {
      expect(audits[0].action).toBe('report.resolve');
      expect(reportRow.status).toBe('resolved');
      expect(commentRow.status).toBe('visible');
    }
  });
  it('显式交错竞态：dismiss 与 hide 同时通过 open 检查后，dismiss 先提交则 hide 返回 409 且不隐藏目标', async () => {
    f.sqlite.exec(`INSERT INTO comments(id,library_id,user_id,content,status) VALUES(11,2,2,'race','visible');
      INSERT INTO reports(id,target_type,target_id,reporter_id,kind,status) VALUES(4,'comment','11',2,'spam','open');`);
    const hideReq = await requestAs(3, '/api/admin/reports/4', { action: 'hide' });
    const dismissReq = await requestAs(4, '/api/admin/reports/4', { action: 'dismiss' });

    const origBatch = f.db.batch.bind(f.db);
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let batchCount = 0;
    let firstEntered!: () => void;
    const entered = new Promise<void>((resolve) => { firstEntered = resolve; });
    vi.spyOn(f.db, 'batch').mockImplementation(async (stmts) => {
      batchCount += 1;
      if (batchCount === 1) {
        firstEntered();
        await gate;
      }
      return origBatch(stmts);
    });

    const hidePromise = apiAdminReportAction(hideReq, f.env, '4');
    await entered;
    const dismissRes = await apiAdminReportAction(dismissReq, f.env, '4');
    releaseFirst();
    const hideRes = await hidePromise;
    vi.restoreAllMocks();

    expect(dismissRes.status).toBe(200);
    expect(hideRes.status).toBe(409);
    expect(f.sqlite.prepare('SELECT status FROM reports WHERE id = 4').get()).toEqual({ status: 'dismissed' });
    expect(f.sqlite.prepare('SELECT status FROM comments WHERE id = 11').get()).toEqual({ status: 'visible' });
    expect(f.sqlite.prepare('SELECT action FROM admin_actions WHERE target = ?').all('comment:11')).toEqual([
      { action: 'report.dismiss' },
    ]);
  });
  it('普通管理员 hide 普通库时若库在 batch 前被升为官方库，返回 403 且不写虚假审计也不关闭举报', async () => {
    const req = await requestAs(3, '/api/admin/reports/2', { action: 'hide' });
    const origBatch = f.db.batch.bind(f.db);
    vi.spyOn(f.db, 'batch').mockImplementationOnce(async (stmts) => {
      f.sqlite.exec('UPDATE libraries SET is_system = 1 WHERE id = 2');
      return origBatch(stmts);
    });
    const res = await apiAdminReportAction(req, f.env, '2');
    expect(res.status).toBe(403);
    expect(f.sqlite.prepare('SELECT status FROM libraries WHERE id = 2').get()).toEqual({ status: 'visible' });
    expect(f.sqlite.prepare('SELECT status FROM reports WHERE id = 2').get()).toEqual({ status: 'open' });
    expect(f.sqlite.prepare('SELECT * FROM admin_actions WHERE target = ?').all('library:2')).toEqual([]);
  });
});
