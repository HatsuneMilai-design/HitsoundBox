import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSession } from '../../cloud/src/db';
import { apiLiveRoomClose, apiLiveRoomCreate, apiLiveRoomStatus } from '../../cloud/src/liveApi';
import { LiveRoomDO } from '../../cloud/src/liveRoom';
import { apiNotificationPrefsGet, apiNotificationPrefsPut } from '../../cloud/src/notificationPrefs';
import { securityDbFixture } from './securityDbFixture';

class FakeSocket {
  sent: unknown[] = [];
  closed = false;
  attachment: unknown = null;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  serializeAttachment(v: unknown) {
    this.attachment = structuredClone(v);
  }
  deserializeAttachment() {
    return this.attachment;
  }
}

function createFakeDoState() {
  const kv = new Map<string, unknown>();
  const sockets = new Set<FakeSocket>();
  const storage = {
    get: async <T>(key: string) => (kv.has(key) ? (structuredClone(kv.get(key)) as T) : undefined),
    put: async (key: string, val: unknown) => {
      kv.set(key, structuredClone(val));
    },
    delete: async (key: string) => kv.delete(key),
    deleteAll: async () => kv.clear(),
    setAlarm: async () => {},
  };
  return {
    state: {
      storage,
      acceptWebSocket: (ws: FakeSocket) => {
        sockets.add(ws);
      },
      getWebSockets: () => [...sockets].filter((ws) => !ws.closed),
    } as unknown as DurableObjectState,
    sockets,
  };
}

const fixtures: ReturnType<typeof securityDbFixture>[] = [];
afterEach(() => {
  while (fixtures.length) fixtures.pop()!.sqlite.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setupEnv() {
  const f = securityDbFixture();
  fixtures.push(f);
  const rooms = new Map<string, { room: LiveRoomDO; fake: ReturnType<typeof createFakeDoState> }>();
  const getRoom = (name: string) => {
    let entry = rooms.get(name);
    if (!entry) {
      const fake = createFakeDoState();
      entry = { room: new LiveRoomDO(fake.state, f.env), fake };
      rooms.set(name, entry);
    }
    return entry;
  };
  f.env.LIVE_ROOMS = {
    idFromName: (name: string) => ({ toString: () => name }) as unknown as DurableObjectId,
    get: (id: DurableObjectId) => ({
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        return getRoom(id.toString()).room.fetch(req);
      },
    }),
  } as unknown as DurableObjectNamespace;

  f.sqlite.exec(`
    INSERT INTO users(id, osu_id, username, avatar, is_system_user) VALUES
      (10, 20010, 'HostStreamer', 'https://a.ppy.sh/20010', 0),
      (11, 20011, 'FollowerOn', 'https://a.ppy.sh/20011', 0),
      (12, 20012, 'FollowerOff', 'https://a.ppy.sh/20012', 0),
      (13, 20013, 'NonFollowerOn', 'https://a.ppy.sh/20013', 0);
    INSERT INTO follows(follower_id, followee_id) VALUES
      (10, 10),
      (11, 10),
      (12, 10);
  `);

  return { ...f, getRoom };
}

describe('通知偏好与关注主播开播推送 / 状态查询', () => {
  it('GET / PUT /api/notifications/preferences 默认全部关闭，修改后持久化且拦截非法字段', async () => {
    const f = setupEnv();
    const token = await createSession(f.db, 11);

    const getRes1 = await apiNotificationPrefsGet(
      new Request('https://example.test/api/notifications/preferences', {
        headers: { Cookie: `osl_session=${token}` },
      }),
      f.env,
    );
    expect(getRes1.status).toBe(200);
    expect(await getRes1.json()).toEqual({ notifyUpdates: false, notifyFollowedLive: false });

    const badPut = await apiNotificationPrefsPut(
      new Request('https://example.test/api/notifications/preferences', {
        method: 'PUT',
        headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ notifyUpdates: 'yes' }),
      }),
      f.env,
    );
    expect(badPut.status).toBe(400);

    const putRes = await apiNotificationPrefsPut(
      new Request('https://example.test/api/notifications/preferences', {
        method: 'PUT',
        headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ notifyFollowedLive: true }),
      }),
      f.env,
    );
    expect(putRes.status).toBe(200);
    expect(await putRes.json()).toEqual({ notifyUpdates: false, notifyFollowedLive: true });

    const getRes2 = await apiNotificationPrefsGet(
      new Request('https://example.test/api/notifications/preferences', {
        headers: { Cookie: `osl_session=${token}` },
      }),
      f.env,
    );
    expect(await getRes2.json()).toEqual({ notifyUpdates: false, notifyFollowedLive: true });
  });

  it('开播时仅向开启关注直播提醒的粉丝推送 live_started（排除本人与未开启用户），10 分钟内不重复刷屏', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:00:00.000Z'));

    const f = setupEnv();
    const hostToken = await createSession(f.db, 10);
    const followerOnToken = await createSession(f.db, 11);
    const nonFollowerOnToken = await createSession(f.db, 13);

    // 粉丝 11 与非粉丝 13 开启直播推送；主播 10 也开启；粉丝 12 保持默认关闭
    await apiNotificationPrefsPut(
      new Request('https://example.test/api/notifications/preferences', {
        method: 'PUT',
        headers: { Cookie: `osl_session=${followerOnToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ notifyFollowedLive: true }),
      }),
      f.env,
    );
    await apiNotificationPrefsPut(
      new Request('https://example.test/api/notifications/preferences', {
        method: 'PUT',
        headers: { Cookie: `osl_session=${nonFollowerOnToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ notifyFollowedLive: true }),
      }),
      f.env,
    );
    await apiNotificationPrefsPut(
      new Request('https://example.test/api/notifications/preferences', {
        method: 'PUT',
        headers: { Cookie: `osl_session=${hostToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ notifyFollowedLive: true }),
      }),
      f.env,
    );

    const create1 = await apiLiveRoomCreate(
      new Request('https://example.test/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: `osl_session=${hostToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '第一场直播' }),
      }),
      f.env,
    );
    expect(create1.status).toBe(201);
    const room1 = (await create1.json()) as { code: string };

    const notifs1 = f.sqlite
      .prepare('SELECT user_id, type, payload FROM notifications ORDER BY id ASC')
      .all() as Array<{ user_id: number; type: string; payload: string }>;
    expect(notifs1).toHaveLength(1);
    expect(notifs1[0].user_id).toBe(11);
    expect(notifs1[0].type).toBe('live_started');
    expect(JSON.parse(notifs1[0].payload)).toMatchObject({
      roomCode: room1.code,
      title: '第一场直播',
      from: { osu_id: 20010, username: 'HostStreamer' },
    });

    // 5 分钟后同一主播再次开播：命中 10 分钟冷却，不应再推送
    vi.setSystemTime(new Date('2026-11-30T12:05:00.000Z'));
    const create2 = await apiLiveRoomCreate(
      new Request('https://example.test/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: `osl_session=${hostToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '五分钟内重开' }),
      }),
      f.env,
    );
    expect(create2.status).toBe(201);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM notifications').get()).toEqual({ n: 1 });

    // 超过 10 分钟后再次开播：应恢复推送
    vi.setSystemTime(new Date('2026-11-30T12:11:00.000Z'));
    const create3 = await apiLiveRoomCreate(
      new Request('https://example.test/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: `osl_session=${hostToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '十一分钟后重开' }),
      }),
      f.env,
    );
    expect(create3.status).toBe(201);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM notifications').get()).toEqual({ n: 2 });
  });

  it('GET /api/live/rooms/:code/status 正确返回 live、host_reconnecting 与 ended 状态', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T12:00:00.000Z'));

    const createdPairs: Array<[FakeSocket, FakeSocket]> = [];
    vi.stubGlobal(
      'WebSocketPair',
      class {
        0: FakeSocket;
        1: FakeSocket;
        constructor() {
          this[0] = new FakeSocket();
          this[1] = new FakeSocket();
          createdPairs.push([this[0], this[1]]);
        }
      },
    );
    const origResponse = globalThis.Response;
    vi.stubGlobal(
      'Response',
      class extends origResponse {
        webSocket?: FakeSocket;
        constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: FakeSocket }) {
          super(body, init?.status === 101 ? { ...init, status: 200 } : init);
          if (init?.webSocket) this.webSocket = init.webSocket;
        }
      },
    );

    const f = setupEnv();
    const hostToken = await createSession(f.db, 10);
    const createRes = await apiLiveRoomCreate(
      new Request('https://example.test/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: `osl_session=${hostToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Camellia - 测试曲目' }),
      }),
      f.env,
    );
    const created = (await createRes.json()) as { code: string; wsUrl: string };

    // 超过 5 秒建房宽限期且房主未连接 WS，状态应为 host_reconnecting
    vi.setSystemTime(new Date('2026-11-30T12:00:06.000Z'));
    const reconnectRes = await apiLiveRoomStatus(
      new Request(`https://example.test/api/live/rooms/${created.code}/status`),
      f.env,
      created.code,
    );
    expect(reconnectRes.status).toBe(200);
    const reconnectBody = (await reconnectRes.json()) as {
      status: string;
      participantCount: number;
      host: { username: string; osuId: number };
      title: string;
    };
    expect(reconnectBody.status).toBe('host_reconnecting');
    expect(reconnectBody.host.username).toBe('HostStreamer');
    expect(reconnectBody.title).toBe('Camellia - 测试曲目');

    // 模拟房主 WS 连入 DO
    const { room } = f.getRoom(created.code);
    const hostTicket = new URL(created.wsUrl).searchParams.get('ticket')!;
    const wsRes = await room.fetch(
      new Request(`https://live.internal/ws?ticket=${hostTicket}`, { headers: { Upgrade: 'websocket' } }),
    );
    expect((wsRes as unknown as { webSocket?: FakeSocket }).webSocket).toBeDefined();

    const liveRes = await apiLiveRoomStatus(
      new Request(`https://example.test/api/live/rooms/${created.code}/status`),
      f.env,
      created.code,
    );
    const liveBody = (await liveRes.json()) as {
      status: string;
      participantCount: number;
      participants: Array<{ username: string; isHost: boolean }>;
      roomSettings: { allowAllEdit: boolean } | null;
    };
    expect(liveBody.status).toBe('live');
    expect(liveBody.participantCount).toBe(1);
    expect(liveBody.participants[0]?.username).toBe('HostStreamer');
    expect(liveBody.participants[0]?.isHost).toBe(true);
    expect(liveBody.roomSettings).not.toBeNull();

    // 关闭房间后应返回 ended
    const closeRes = await apiLiveRoomClose(
      new Request(`https://example.test/api/live/rooms/${created.code}`, {
        method: 'DELETE',
        headers: { Cookie: `osl_session=${hostToken}` },
      }),
      f.env,
      created.code,
    );
    expect(closeRes.status).toBe(200);

    const endedRes = await apiLiveRoomStatus(
      new Request(`https://example.test/api/live/rooms/${created.code}/status`),
      f.env,
      created.code,
    );
    const endedBody = (await endedRes.json()) as { status: string; participants: unknown[] };
    expect(endedBody.status).toBe('ended');
    expect(endedBody.participants).toEqual([]);
  });
});
