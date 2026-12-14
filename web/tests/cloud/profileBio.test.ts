import { expect, it } from 'vitest';
import { apiPatchMe } from '../../cloud/src/auth';
import { createSession } from '../../cloud/src/db';
import { securityDbFixture } from './securityDbFixture';

it('无效的个人简介请求保留原值，显式传入空字符串才清空', async () => {
  const { db, env, sqlite } = securityDbFixture();
  try {
    sqlite.exec("INSERT INTO users (id, osu_id, username, bio) VALUES (1, 123, 'alice', '原简介')");
    const token = await createSession(db, 1);
    const patch = (body: string) => apiPatchMe(new Request('https://example.test/api/me', {
      method: 'PATCH',
      headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'application/json' },
      body,
    }), env);
    for (const body of ['{', '{}', 'null', '{"bio":false}']) {
      expect((await patch(body)).status).toBe(400);
    }
    expect((await patch(JSON.stringify({ bio: 'a'.repeat(17000) }))).status).toBe(413);
    const saved = () => sqlite.prepare('SELECT bio FROM users WHERE id=1').get();
    expect(saved()).toEqual({ bio: '原简介' });
    expect((await patch(JSON.stringify({ bio: '' }))).status).toBe(200);
    expect(saved()).toEqual({ bio: '' });
  } finally {
    sqlite.close();
  }
});
