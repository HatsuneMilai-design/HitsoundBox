import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession } from '../../cloud/src/db';
import { apiNotificationsRead } from '../../cloud/src/social';
import { securityDbFixture } from './securityDbFixture';

let f: ReturnType<typeof securityDbFixture>;
let token: string;
beforeEach(async () => {
  f = securityDbFixture();
  f.sqlite.exec(`INSERT INTO users(id,osu_id,username) VALUES(1,101,'reader');
    INSERT INTO notifications(user_id,type,payload,read_at) VALUES
      (1,'comment','{}',NULL),(1,'reply','{}',NULL);`);
  token = await createSession(f.db, 1);
});
afterEach(() => f.sqlite.close());

describe('通知已读请求的正文边界', () => {
  it('正文超过 64KiB 时返回 413，即使 ids 合法也不能退化成全部已读', async () => {
    const raw = JSON.stringify({ ids: [1], padding: 'x'.repeat(64 * 1024) });
    const bytes = new TextEncoder().encode(raw);
    let sent = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { if (!sent) { sent = true; controller.enqueue(bytes); controller.close(); } },
    });
    const request = new Request('https://example.test/api/notifications/read', {
      method: 'POST', headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'application/json' },
      body: stream, duplex: 'half',
    } as RequestInit & { duplex: string });
    const response = await apiNotificationsRead(request, f.env);
    expect(response.status).toBe(413);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL').get()).toEqual({ n: 2 });
  });
});

describe('通知已读参数边界', () => {
  const req = (body: string) => new Request('https://example.test/api/notifications/read', {
    method: 'POST', headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'application/json' }, body,
  });
  it('空/坏 JSON 不再默认全部已读', async () => {
    for (const body of ['', '{bad', '{}', '{"ids":[]}']) {
      const res = await apiNotificationsRead(req(body), f.env);
      expect(res.status, body).toBe(400);
    }
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL').get()).toEqual({ n: 2 });
  });
  it('ids 数量超过 1000 拒绝', async () => {
    const res = await apiNotificationsRead(req(JSON.stringify({ ids: Array.from({ length: 1001 }, (_, i) => i + 1) })), f.env);
    expect(res.status).toBe(400);
  });
});
