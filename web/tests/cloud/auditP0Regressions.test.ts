import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import worker from '../../cloud/src/worker';
import { parseIdList, type Env } from '../../cloud/src/env';
import { isAdmin } from '../../cloud/src/guards';
import { createSession } from '../../cloud/src/db';
import { ensureEditorSchema } from '../../cloud/src/editorSaves';
import { ensureEditorReservations } from '../../cloud/src/editorBlobReservations';
import { securityDbFixture } from './securityDbFixture';

const fixtures: ReturnType<typeof securityDbFixture>[] = [];
function makeFixture() {
  const f = securityDbFixture();
  fixtures.push(f);
  return f;
}

afterEach(() => {
  while (fixtures.length) fixtures.pop()!.sqlite.close();
});

describe('P0 安全与可靠性回归测试', () => {
  it('parseIdList 忽略空串、0 与非法值，避免 ADMIN_OSU_IDS="" 赋予 osu_id=0 管理员权限', () => {
    expect(parseIdList(undefined)).toEqual([]);
    expect(parseIdList('')).toEqual([]);
    expect(parseIdList(' , , 0, -1, abc, 1.5 ')).toEqual([]);
    expect(parseIdList('3045895, 0, , 12345')).toEqual([3045895, 12345]);

    const fakeEnv = { ADMIN_OSU_IDS: '', OSU_SUPER_ADMINS: '' } as unknown as Env;
    expect(isAdmin(fakeEnv, { id: 1, osu_id: 0, username: 'zero', role: 'user', status: 'normal' })).toBe(false);
    expect(isAdmin({ ...fakeEnv, ADMIN_OSU_IDS: '3045895' }, { id: 2, osu_id: 3045895, username: 'admin', role: 'user', status: 'normal' })).toBe(true);
  });

  it('editorSaves 在账号锁被占用时经 worker.fetch 返回 409 而非 500', async () => {
    const f = makeFixture();
    await ensureEditorSchema(f.db);
    await ensureEditorReservations(f.env);
    f.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,1001,'owner','user','normal')");
    const token = await createSession(f.db, 1);
    const sha = 'a'.repeat(64);
    f.sqlite.prepare('INSERT INTO editor_account_locks(user_id,token,lease_until) VALUES(?,?,?)').run(1, 'busy-token', Date.now() + 60_000);
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

    const createReq = new Request('https://local.test/api/editor/saves', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `osl_session=${token}` },
      body: JSON.stringify({ fileKey: 'map-1', name: 'Test', manifest: sha, blobs: [sha] }),
    });
    const createRes = await worker.fetch(createReq, f.env, ctx);
    expect(createRes.status).toBe(409);

    const deleteReq = new Request('https://local.test/api/editor/saves/11111111-1111-4111-8111-111111111111', {
      method: 'DELETE',
      headers: { Cookie: `osl_session=${token}` },
    });
    const deleteRes = await worker.fetch(deleteReq, f.env, ctx);
    expect(deleteRes.status).toBe(409);
  });

  it('已下线的 /api/editor/bookmarks* 路由统一返回 404', async () => {
    const f = makeFixture();
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const res = await worker.fetch(new Request('https://local.test/api/editor/bookmarks'), f.env, ctx);
    expect(res.status).toBe(404);
  });
});
