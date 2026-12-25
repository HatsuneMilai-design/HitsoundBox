import { describe, it, expect, vi } from 'vitest';
import {
  apiSiteEventsTicket,
  apiSiteEventsWs,
  classifyMutationEvents,
  dispatchMutationSiteEvents,
  SiteEventsDO,
} from '../../cloud/src/siteEvents';
import { createSession, hashSessionToken } from '../../cloud/src/db';
import { apiAuthLogout } from '../../cloud/src/auth';
import { SESSION_COOKIE } from '../../cloud/src/guards';
import type { Env } from '../../cloud/src/env';
import { securityDbFixture } from './securityDbFixture';

if (typeof (globalThis as Record<string, unknown>).WebSocketRequestResponsePair === 'undefined') {
  (globalThis as Record<string, unknown>).WebSocketRequestResponsePair = class {
    request: string;
    response: string;
    constructor(request: string, response: string) {
      this.request = request;
      this.response = response;
    }
  };
}

function createMockState() {
  const storageMap = new Map<string, unknown>();
  const sockets: Array<{
    att: unknown;
    sent: string[];
    closed: boolean;
    serializeAttachment: (v: unknown) => void;
    deserializeAttachment: () => unknown;
    send: (data: string) => void;
    close: () => void;
  }> = [];

  const ctx = {
    setWebSocketAutoResponse: vi.fn(),
    getWebSockets: () => sockets as unknown as WebSocket[],
    acceptWebSocket: (ws: WebSocket) => {
      sockets.push(ws as unknown as (typeof sockets)[number]);
    },
    storage: {
      get: async <T>(key: string) => storageMap.get(key) as T | undefined,
      put: async (key: string, val: unknown) => {
        storageMap.set(key, val);
      },
    },
  } as unknown as DurableObjectState;

  const addMockSocket = (att: { userId: number | null; isAdmin: boolean; sessionHash?: string }) => {
    const sock = {
      att,
      sent: [] as string[],
      closed: false,
      serializeAttachment(v: unknown) {
        this.att = v;
      },
      deserializeAttachment() {
        return this.att;
      },
      send(data: string) {
        this.sent.push(data);
      },
      close() {
        this.closed = true;
      },
    };
    sockets.push(sock);
    return sock;
  };

  return { ctx, addMockSocket, storageMap };
}

describe('classifyMutationEvents', () => {
  it('classifies library, file, recommendation, comment, mod queue, changelog, and admin mutations', () => {
    expect(classifyMutationEvents('POST', '/api/libraries')).toEqual([
      { scope: 'libraries' },
      { scope: 'admin', adminOnly: true },
    ]);
    expect(classifyMutationEvents('POST', '/api/libraries/42/file/add')).toEqual([
      { scope: 'libraries', libraryId: '42' },
      { scope: 'library_files', libraryId: '42' },
    ]);
    expect(classifyMutationEvents('POST', '/api/recommendations')).toEqual([
      { scope: 'recommendations' },
    ]);
    expect(classifyMutationEvents('POST', '/api/libraries/42/comments')).toEqual([
      { scope: 'comments', libraryId: '42' },
      { scope: 'notifications', loggedInOnly: true },
    ]);
    expect(classifyMutationEvents('POST', '/api/mod-queues/by-user/1001/submissions')).toEqual([
      { scope: 'mod_queues' },
      { scope: 'notifications', loggedInOnly: true },
    ]);
    expect(classifyMutationEvents('POST', '/api/admin/changelog')).toEqual([
      { scope: 'changelog' },
      { scope: 'admin', adminOnly: true },
    ]);
    expect(classifyMutationEvents('POST', '/api/admin/review/7')).toEqual([
      { scope: 'admin', adminOnly: true },
      { scope: 'libraries' },
      { scope: 'notifications', loggedInOnly: true },
    ]);
  });

  it('ignores read-only or noisy endpoints such as play stats and auth', () => {
    expect(classifyMutationEvents('GET', '/api/libraries')).toEqual([]);
    expect(classifyMutationEvents('POST', '/api/stats/play')).toEqual([]);
    expect(classifyMutationEvents('POST', '/api/auth/logout')).toEqual([]);
  });
});

describe('SiteEventsDO', () => {
  it('routes private mutations only to the actor and preserves public and cross-user events', async () => {
    const f = securityDbFixture();
    try {
      f.sqlite.exec("INSERT INTO users(id, osu_id, username) VALUES(1, 101, 'Alice'), (2, 102, 'Bob')");
      const token = await createSession(f.db, 1);
      const { ctx, addMockSocket } = createMockState();
      const events = new SiteEventsDO(ctx, f.env);
      const env = { ...f.env, SITE_EVENTS: {
        idFromName: () => 'global',
        get: () => ({ fetch: (url: string, init: RequestInit) => events.fetch(new Request(url, init)) }),
      } as unknown as DurableObjectNamespace };
      const actor = addMockSocket({ userId: 1, isAdmin: false });
      const other = addMockSocket({ userId: 2, isAdmin: true });
      const guest = addMockSocket({ userId: null, isAdmin: false });
      const dispatch = async (method: string, path: string, session = token) => {
        const work: Promise<unknown>[] = [];
        const execution = { waitUntil: (promise: Promise<unknown>) => work.push(promise) } as unknown as ExecutionContext;
        dispatchMutationSiteEvents(execution, env, new Request('https://example.test/api/' + path, {
          method, headers: { Cookie: SESSION_COOKIE + '=' + session },
        }), new Response());
        expect(work).toHaveLength(1);
        await Promise.all(work);
      };
      const take = (socket: typeof actor) => socket.sent.splice(0).flatMap(data => JSON.parse(data).events);
      for (const [method, path, scope] of [
        ['POST', 'notifications/read', 'notifications'], ['PUT', 'notifications/preferences', 'notifications'],
        ['POST', 'boards', 'boards'], ['DELETE', 'boards/7', 'boards'],
        ['DELETE', 'editor/files/p_7', 'workshop'],
        ...['workshop/projects', 'editor/saves', 'editor/skins'].flatMap(path => [
          ['POST', path, 'workshop'], ['DELETE', path + '/7', 'workshop'],
        ]),
      ]) {
        await dispatch(method, path);
        expect(take(actor), path).toEqual([{ scope }]);
        expect(take(other), path).toEqual([]);
        expect(take(guest), path).toEqual([]);
      }
      await dispatch('POST', 'favorites/toggle');
      expect(take(actor)).toEqual([{ scope: 'favorites' }, { scope: 'libraries' }]);
      expect(take(other)).toEqual([{ scope: 'libraries' }]);
      expect(take(guest)).toEqual([{ scope: 'libraries' }]);
      await dispatch('POST', 'favorites/toggle', 'invalid');
      await dispatch('POST', 'boards', 'invalid');
      for (const socket of [actor, other, guest]) expect(take(socket)).toEqual([{ scope: 'libraries' }]);
      await dispatch('POST', 'editor/transfers');
      expect(take(other)).toEqual([{ scope: 'transfers' }, { scope: 'notifications' }]);
      expect(take(guest)).toEqual([]);
    } finally { f.sqlite.close(); }
  });

  it('登出撤销本会话和旧版连接，保留其他设备，迟到票据不能重连', async () => {
    const f = securityDbFixture();
    try {
      f.sqlite.exec("INSERT INTO users(id, osu_id, username) VALUES(1, 101, 'User')");
      const { ctx, storageMap, addMockSocket } = createMockState();
      const events = new SiteEventsDO(ctx, f.env);
      const env = { ...f.env, SITE_EVENTS: {
        idFromName: () => 'global',
        get: () => ({ fetch: (url: string, init: RequestInit) => events.fetch(new Request(url, init)) }),
      } as unknown as DurableObjectNamespace };
      const token = await createSession(f.db, 1), sessionHash = await hashSessionToken(token);
      const account = { userId: 1, isAdmin: false };
      const current = addMockSocket({ ...account, sessionHash });
      const legacy = addMockSocket(account);
      const other = addMockSocket({ ...account, sessionHash: await hashSessionToken(await createSession(f.db, 1)) });
      const request = (path: string) => new Request('https://hitsoundbox.com/api/' + path, {
        method: 'POST', headers: { Cookie: SESSION_COOKIE + '=' + token },
      });
      const issued = await apiSiteEventsTicket(request('events/ticket'), env);
      const key = new URL(((await issued.json()) as { wsUrl: string }).wsUrl).searchParams.get('token')!;
      const tickets = () => storageMap.get('tickets') as Record<string, unknown>;
      expect.soft(tickets()[key]).toMatchObject({ sessionHash });
      const OriginalResponse = Response;
      const socket = addMockSocket(account);
      vi.stubGlobal('WebSocketPair', class { 0 = {}; 1 = socket; });
      vi.stubGlobal('Response', class extends OriginalResponse {
        constructor(body?: BodyInit | null, init?: ResponseInit) {
          super(body, init?.status === 101 ? { status: 200 } : init);
        }
      });
      const second = await apiSiteEventsTicket(request('events/ticket'), env);
      const url = ((await second.json()) as { wsUrl: string }).wsUrl;
      expect((await events.fetch(new Request(url, { headers: { Upgrade: 'websocket' } }))).status).toBe(200);
      expect(socket.deserializeAttachment()).toMatchObject({ sessionHash, userId: 1 });
      expect((await apiAuthLogout(request('auth/logout'), env)).status).toBe(200);
      expect(socket.closed).toBe(true);
      expect.soft([current.closed, legacy.closed, other.closed]).toEqual([true, true, false]);
      expect.soft(tickets()[key]).toBeUndefined();
      await events.fetch(new Request('https://site-events/ticket', {
        method: 'POST', body: JSON.stringify({ ...account, token: 'late', sessionHash }),
      }));
      const res = await events.fetch(new Request('https://site-events/ws?token=late', { headers: { Upgrade: 'websocket' } }));
      expect(res.status).toBe(403);
    } finally {
      vi.unstubAllGlobals();
      f.sqlite.close();
    }
  });

  it('stores tickets and filters emitted events by guest / logged-in / admin permissions', async () => {
    const { ctx, addMockSocket, storageMap } = createMockState();
    const doInstance = new SiteEventsDO(ctx, {} as Env);

    const ticketRes = await doInstance.fetch(
      new Request('https://site-events/ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'tok-1', userId: 7, isAdmin: true }),
      }),
    );
    expect(ticketRes.status).toBe(204);
    expect((storageMap.get('tickets') as Record<string, unknown>)['tok-1']).toBeTruthy();

    const guestSock = addMockSocket({ userId: null, isAdmin: false });
    const userSock = addMockSocket({ userId: 12, isAdmin: false });
    const adminSock = addMockSocket({ userId: 1, isAdmin: true });

    const emitRes = await doInstance.fetch(
      new Request('https://site-events/emit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ts: 123456,
          events: [
            { scope: 'libraries', libraryId: '9' },
            { scope: 'notifications', loggedInOnly: true },
            { scope: 'admin', adminOnly: true },
          ],
        }),
      }),
    );
    expect(emitRes.status).toBe(204);

    const guestMsg = JSON.parse(guestSock.sent[0]);
    expect(guestMsg.events).toEqual([{ scope: 'libraries', libraryId: '9' }]);

    const userMsg = JSON.parse(userSock.sent[0]);
    expect(userMsg.events).toEqual([
      { scope: 'libraries', libraryId: '9' },
      { scope: 'notifications' },
    ]);

    const adminMsg = JSON.parse(adminSock.sent[0]);
    expect(adminMsg.events).toEqual([
      { scope: 'libraries', libraryId: '9' },
      { scope: 'notifications' },
      { scope: 'admin' },
    ]);
  });

  it('校验 ticket、拒绝跨站 Origin、封禁用户禁领票且支持实时降权与踢线', async () => {
    const f = securityDbFixture();
    try {
      f.sqlite.exec(`
        INSERT INTO users (id, osu_id, username, role, status, status_reason)
        VALUES (1, 1001, 'Admin', 'admin', 'normal', ''),
               (2, 2002, 'Banned', 'user', 'normal', 'spam');
      `);
      const bannedTok = await createSession(f.db, 2);
      f.sqlite.exec("UPDATE users SET status='banned' WHERE id=2");
      const { ctx, addMockSocket } = createMockState();
      const doInstance = new SiteEventsDO(ctx, f.env);
      const env = {
        ...f.env,
        SITE_EVENTS: {
          idFromName: () => ({ toString: () => 'global' }) as unknown as DurableObjectId,
          get: () => ({
            fetch: (input: RequestInfo | URL, init?: RequestInit) => {
              const req = input instanceof Request ? input : new Request(input, init);
              return doInstance.fetch(req);
            },
          }),
        } as unknown as DurableObjectNamespace,
      } as Env;

      // 1. 封禁用户不能签发 ticket
      const bannedRes = await apiSiteEventsTicket(
        new Request('https://hitsoundbox.com/api/events/ticket', {
          method: 'POST',
          headers: { Cookie: `${SESSION_COOKIE}=${bannedTok}` },
        }),
        env,
      );
      expect(bannedRes.status).toBe(403);

      // 2. 匿名访客也可签发短期一次性 ticket
      const anonRes = await apiSiteEventsTicket(
        new Request('https://hitsoundbox.com/api/events/ticket', {
          method: 'POST',
          headers: { 'CF-Connecting-IP': '10.0.0.1' },
        }),
        env,
      );
      expect(anonRes.status).toBe(200);
      const anonData = (await anonRes.json()) as { wsUrl: string; authenticated: boolean };
      expect(anonData.authenticated).toBe(false);
      expect(anonData.wsUrl).toContain('?token=');

      // 3. 拒绝无 token 的 WS 升级与恶意 Origin
      const noTokenRes = await apiSiteEventsWs(
        new Request('https://hitsoundbox.com/api/events/ws', {
          headers: { Upgrade: 'websocket', Origin: 'https://hitsoundbox.com' },
        }),
        env,
      );
      expect(noTokenRes.status).toBe(401);

      const evilOriginRes = await apiSiteEventsWs(
        new Request(anonData.wsUrl.replace('wss://', 'https://'), {
          headers: { Upgrade: 'websocket', Origin: 'https://evil.example' },
        }),
        env,
      );
      expect(evilOriginRes.status).toBe(403);

      // 4. 桌面回环 Origin 允许通过（验证 DO /revoke 降权与踢线）
      const adminSock = addMockSocket({ userId: 1, isAdmin: true });
      const userSock = addMockSocket({ userId: 2, isAdmin: false });
      for (const userId of [1, 2]) await doInstance.fetch(new Request('https://site-events/ticket', {
        method: 'POST', body: JSON.stringify({ userId, isAdmin: true, token: 'pending-' + userId }),
      }));
      await doInstance.fetch(
        new Request('https://site-events/revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: 1, mode: 'demote' }),
        }),
      );
      expect((adminSock.deserializeAttachment() as { isAdmin: boolean }).isAdmin).toBe(false);
      await doInstance.fetch(
        new Request('https://site-events/revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: 2, mode: 'close' }),
        }),
      );
      expect(userSock.closed).toBe(true);
      for (const userId of [1, 2]) {
        expect((await doInstance.fetch(new Request('https://site-events/ws?token=pending-' + userId,
          { headers: { Upgrade: 'websocket' } }))).status).toBe(401);
      }
      // The issuer might have read the session just before the ban and reached the DO afterwards.
      await doInstance.fetch(new Request('https://site-events/ticket', { method:'POST',
        body:JSON.stringify({userId:2,isAdmin:true,token:'stale-issuer'}) }));
      expect((await doInstance.fetch(new Request('https://site-events/ws?token=stale-issuer',
        {headers:{Upgrade:'websocket'}}))).status).toBe(403);
    } finally {
      f.sqlite.close();
    }
  });

  it('A23: 非公开库写事件向未授权/匿名连接过滤或剥离私有 libraryId，公开库仍正常广播', async () => {
    const f = securityDbFixture();
    try {
      f.sqlite.exec(`
        INSERT INTO users(id, osu_id, username, role) VALUES
          (1, 101, 'Owner', 'user'),
          (2, 102, 'OtherUser', 'user'),
          (3, 103, 'AdminUser', 'admin');
        INSERT INTO libraries(id, owner_id, library_name, visibility, verification_status, status, is_system) VALUES
          (10, 1, 'PrivatePack', 'private', 'approved', 'visible', 0),
          (11, 1, 'PendingPack', 'public', 'pending', 'visible', 0),
          (12, 1, 'HiddenPack', 'public', 'approved', 'hidden', 0),
          (13, 1, 'PublicPack', 'public', 'approved', 'visible', 0);
      `);
      const ownerToken = await createSession(f.db, 1);
      const adminToken = await createSession(f.db, 3);
      const { ctx, addMockSocket } = createMockState();
      const events = new SiteEventsDO(ctx, f.env);
      const env = {
        ...f.env,
        SITE_EVENTS: {
          idFromName: () => 'global',
          get: () => ({ fetch: (url: string, init: RequestInit) => events.fetch(new Request(url, init)) }),
        } as unknown as DurableObjectNamespace,
      };
      const ownerSock = addMockSocket({ userId: 1, isAdmin: false });
      const otherSock = addMockSocket({ userId: 2, isAdmin: false });
      const adminSock = addMockSocket({ userId: 3, isAdmin: true });
      const guestSock = addMockSocket({ userId: null, isAdmin: false });

      const dispatch = async (method: string, path: string, token = ownerToken) => {
        const work: Promise<unknown>[] = [];
        const execution = { waitUntil: (promise: Promise<unknown>) => work.push(promise) } as unknown as ExecutionContext;
        dispatchMutationSiteEvents(
          execution,
          env,
          new Request('https://example.test' + path, {
            method,
            headers: { Cookie: `${SESSION_COOKIE}=${token}` },
          }),
          new Response('{}', { status: 200 }),
        );
        await Promise.all(work);
      };
      const take = (sock: typeof ownerSock) => sock.sent.splice(0).flatMap((raw) => JSON.parse(raw).events);

      // 1) 私有库写入：仅库主收到 libraryId；匿名、其他用户、甚至其他管理员都收不到
      await dispatch('POST', '/api/libraries/10/file/add', ownerToken);
      expect(take(ownerSock)).toEqual([
        { scope: 'libraries', libraryId: '10' },
        { scope: 'library_files', libraryId: '10' },
      ]);
      expect(take(otherSock)).toEqual([]);
      expect(take(adminSock)).toEqual([]);
      expect(take(guestSock)).toEqual([]);

      // 2) 待审库写入：库主与管理员收到 libraryId；匿名与其他用户收不到
      await dispatch('POST', '/api/libraries/11/versions', ownerToken);
      expect(take(ownerSock)).toEqual([
        { scope: 'libraries', libraryId: '11' },
        { scope: 'library_files', libraryId: '11' },
      ]);
      expect(take(adminSock)).toEqual([
        { scope: 'libraries', libraryId: '11' },
        { scope: 'library_files', libraryId: '11' },
      ]);
      expect(take(otherSock)).toEqual([]);
      expect(take(guestSock)).toEqual([]);

      // 3) 管理员下架库：库主与管理员保留 libraryId；匿名与其他用户仅收到剥离 libraryId 的 scope 刷新
      await dispatch('POST', '/api/admin/libraries/12/status', adminToken);
      expect(take(ownerSock)).toEqual([
        { scope: 'libraries', libraryId: '12' },
        { scope: 'library_files', libraryId: '12' },
        { scope: 'recommendations' },
      ]);
      expect(take(adminSock)).toEqual([
        { scope: 'admin' },
        { scope: 'libraries', libraryId: '12' },
        { scope: 'library_files', libraryId: '12' },
        { scope: 'recommendations' },
      ]);
      expect(take(guestSock)).toEqual([
        { scope: 'libraries' },
        { scope: 'library_files' },
        { scope: 'recommendations' },
      ]);
      expect(take(otherSock)).toEqual([
        { scope: 'libraries' },
        { scope: 'library_files' },
        { scope: 'recommendations' },
      ]);

      // 4) 已删除库（行已不在 D1）：匿名与其他用户剥离 libraryId
      await dispatch('DELETE', '/api/libraries/999', ownerToken);
      expect(take(ownerSock)).toEqual([{ scope: 'libraries', libraryId: '999' }, { scope: 'recommendations' }]);
      expect(take(adminSock)).toEqual([{ scope: 'libraries', libraryId: '999' }, { scope: 'recommendations' }, { scope: 'admin' }]);
      expect(take(guestSock)).toEqual([{ scope: 'libraries' }, { scope: 'recommendations' }]);
      expect(take(otherSock)).toEqual([{ scope: 'libraries' }, { scope: 'recommendations' }]);

      // 5) 公开已过审库：全员照常广播 libraryId
      await dispatch('POST', '/api/libraries/13/file/add', ownerToken);
      for (const sock of [ownerSock, otherSock, adminSock, guestSock]) {
        expect(take(sock)).toEqual([
          { scope: 'libraries', libraryId: '13' },
          { scope: 'library_files', libraryId: '13' },
        ]);
      }

      // 6) R-P2-4: 公开库改为私密库（PATCH /api/libraries/:id 后 D1 为 private）
      //    库主保留完整 libraryId；其他在线用户/游客收到剥离 libraryId 的 { scope: 'libraries' } 以便刷新列表且不泄露私有 ID；
      //    非库主管理员同样不泄露私有 libraryId，但收到 { scope: 'libraries' } 与 { scope: 'admin' }。
      await dispatch('PATCH', '/api/libraries/10', ownerToken);
      expect(take(ownerSock)).toEqual([
        { scope: 'libraries', libraryId: '10' },
        { scope: 'library_files', libraryId: '10' },
      ]);
      expect(take(otherSock)).toEqual([{ scope: 'libraries' }]);
      expect(take(guestSock)).toEqual([{ scope: 'libraries' }]);
      expect(take(adminSock)).toEqual([{ scope: 'libraries' }, { scope: 'admin' }]);

      // 7) PATCH /api/libraries/:id 使公开库回到待审状态：库主与管理员保留 libraryId，其他用户与游客收到剥离后的 { scope: 'libraries' }
      await dispatch('PATCH', '/api/libraries/11', ownerToken);
      expect(take(ownerSock)).toEqual([
        { scope: 'libraries', libraryId: '11' },
        { scope: 'library_files', libraryId: '11' },
      ]);
      expect(take(adminSock)).toEqual([
        { scope: 'libraries', libraryId: '11' },
        { scope: 'library_files', libraryId: '11' },
        { scope: 'admin' },
      ]);
      expect(take(otherSock)).toEqual([{ scope: 'libraries' }]);
      expect(take(guestSock)).toEqual([{ scope: 'libraries' }]);

      // 8) 大库异步删除（HTTP 202，D1 行仍在 status='deleting' / 非公开）：其他在线用户与游客也必须收到剥离 libraryId 的 { scope: 'libraries' }
      await dispatch('DELETE', '/api/libraries/10', ownerToken);
      expect(take(ownerSock)).toEqual([{ scope: 'libraries', libraryId: '10' }, { scope: 'recommendations' }]);
      expect(take(otherSock)).toEqual([{ scope: 'libraries' }, { scope: 'recommendations' }]);
      expect(take(guestSock)).toEqual([{ scope: 'libraries' }, { scope: 'recommendations' }]);
      expect(take(adminSock)).toEqual([{ scope: 'libraries' }, { scope: 'recommendations' }, { scope: 'admin' }]);
    } finally {
      f.sqlite.close();
    }
  });
});
