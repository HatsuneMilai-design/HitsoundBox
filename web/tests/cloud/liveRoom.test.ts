import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import { entryKey } from '../../src/lib/api';
import { LiveRtcMesh } from '../../src/editor/live/rtcMesh';
import { LiveRoomDO } from '../../cloud/src/liveRoom';
import {
  apiLiveBlobGet,
  apiLiveRoomStatus,
  ensureLiveSchema,
  apiLiveBlobPut,
  apiLiveBlobsBatchPut,
  apiLiveBlobsCheck,
  apiLiveRoomClose,
  apiLiveRoomCreate,
  apiLiveRoomTicket,
  apiLiveRoomWs,
  cleanupExpiredLiveRooms,
} from '../../cloud/src/liveApi';
import { encodeLiveBlobBatch } from '../../src/editor/live/liveApi';
import { storeLiveBlob, liveBlobInventory, reapLiveBlobWrites } from '../../cloud/src/liveBlobs';
import { LIVE_HOST_GRACE_MS, LIVE_ROOM_TTL_MS, LIVE_MAX_ROOM_BYTES } from '../../src/editor/live/protocol';
import { createSession, hashSessionToken, setUserStatus } from '../../cloud/src/db';
import { ensureEditorReservations } from '../../cloud/src/editorBlobReservations';
import type { Env } from '../../cloud/src/env';
import { securityDbFixture } from './securityDbFixture';
import { createEmptyBeatmapData } from '../../src/editor/beatmap/types';
import { createCircle, createSlider } from '../../src/editor/objects/hitObject';
import {
  applyLiveOpToData,
  LIVE_MAX_HIT_OBJECTS,
  LIVE_MAX_ROOM_BLOBS,
  LIVE_MAX_SNAPSHOT_BYTES,
  parseLiveRoomCodeFromInput,
  LIVE_MAX_PARTICIPANTS,
  type LiveParticipant,
  type LiveRtcSignal,
  type LiveAtomicOp,
  type LiveMapSnapshot,
  type LiveServerToClientMessage,
} from '../../src/editor/live/protocol';

class FakeSocket {
  sent: LiveServerToClientMessage[] = [];
  closed = false;
  closeCode: number | null = null;
  attachment: unknown = null;
  send(data: string) {
    this.sent.push(JSON.parse(data) as LiveServerToClientMessage);
  }
  close(code = 1000) {
    this.closed = true;
    this.closeCode = code;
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
  let alarmAt: number | null = null;
  const storage = {
    get: async <T>(key: string) => (kv.has(key) ? (structuredClone(kv.get(key)) as T) : undefined),
    put: async (key: string | Record<string, unknown>, val?: unknown) => {
      for (const [name, value] of Object.entries(structuredClone(typeof key === 'string' ? { [key]: val } : key))) kv.set(name, value);
    },
    deleteAll: async () => {
      kv.clear();
    },
    setAlarm: async (ts: number) => {
      alarmAt = ts;
    },
    deleteAlarm: async () => {
      alarmAt = null;
    },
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
    getAlarm: () => alarmAt,
  };
}

const fixtures: ReturnType<typeof securityDbFixture>[] = [];
afterEach(() => {
  while (fixtures.length) fixtures.pop()!.sqlite.close();
  vi.unstubAllGlobals();
});

function setupEnv() {
  const f = securityDbFixture();
  fixtures.push(f);
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const rooms = new Map<string, { room: LiveRoomDO; fake: ReturnType<typeof createFakeDoState> }>();

  f.env.SOUNDS = {
    head: async (key: string) => objects.has(key) ? {size: objects.get(key)!.bytes.byteLength} : null,
    put: async (key: string, value: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }) => {
      objects.set(key, { bytes: new Uint8Array(value), contentType: opts?.httpMetadata?.contentType ?? 'application/octet-stream' });
    },
    get: async (key: string, opts?: { range?: { offset: number; length: number } }) => {
      const hit = objects.get(key);
      if (!hit) return null;
      const slice = opts?.range ? hit.bytes.slice(opts.range.offset, opts.range.offset + opts.range.length) : hit.bytes;
      return { size: slice.byteLength, body: slice, httpMetadata: { contentType: hit.contentType } };
    },
    list: async ({ prefix }: { prefix: string }) => ({
      objects: [...objects.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })),
      truncated: false,
    }),
    delete: async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
    },
  } as unknown as Env['SOUNDS'];

  const getRoom = (name: string) => {
    let entry = rooms.get(name);
    if (!entry) {
      const fake = createFakeDoState();
      const room = new LiveRoomDO(fake.state, f.env);
      entry = { room, fake };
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

  return { ...f, objects, getRoom };
}

describe('live protocol helpers', () => {
  it('解析短链、相对路径与纯短码', () => {
    expect(parseLiveRoomCodeFromInput('https://hitsoundbox.com/l/k7m3x9')).toBe('k7m3x9');
    expect(parseLiveRoomCodeFromInput('hitsoundbox.com/l/K7M3X9/')).toBe('k7m3x9');
    expect(parseLiveRoomCodeFromInput('/l/a2b3c4')).toBe('a2b3c4');
    expect(parseLiveRoomCodeFromInput('k7m3x9', false)).toBeNull();
    expect(parseLiveRoomCodeFromInput('k7m3x9', true)).toBe('k7m3x9');
    expect(parseLiveRoomCodeFromInput('https://osu.ppy.sh/beatmapsets/12345')).toBeNull();
  });

  it('applyLiveOpToData 原子更新物件、红绿线、书签与自定义音效', () => {
    const data = createEmptyBeatmapData();
    const assets = { audio: null, background: null, embeddedSamples: {} };
    const c1 = createCircle({ id: 'obj-1', x: 100, y: 120, time: 1000 });
    const c2 = createCircle({ id: 'obj-2', x: 200, y: 200, time: 500 });
    applyLiveOpToData(data, assets, { kind: 'add-objects', objects: [c1, c2] });
    expect(data.hitObjects.map((o) => o.id)).toEqual(['obj-2', 'obj-1']);

    applyLiveOpToData(data, assets, { kind: 'patch-objects', patches: [{ id: c1.id, x: 300 }] });
    expect(data.hitObjects.find((o) => o.id === 'obj-1')?.x).toBe(300);

    applyLiveOpToData(data, assets, { kind: 'patch-bookmarks', add: [3000, 1000] });
    expect(data.editor.bookmarks).toEqual([1000, 3000]);

    const sha = 'a'.repeat(64);
    applyLiveOpToData(data, assets, {
      kind: 'set-sample-file',
      key: 'soft-hitclap2',
      source: { kind: 'embedded', filename: 'soft-hitclap2.wav' },
      asset: { filename: 'soft-hitclap2.wav', sha256: sha, size: 128 },
    });
    expect(data.sampleFiles['soft-hitclap2']).toEqual({ kind: 'embedded', filename: 'soft-hitclap2.wav' });
    expect(assets.embeddedSamples['soft-hitclap2.wav']?.sha256).toBe(sha);

    applyLiveOpToData(data, assets, { kind: 'remove-objects', ids: ['obj-2'] });
    expect(data.hitObjects.map((o) => o.id)).toEqual(['obj-1']);
  });

  it('校验并应用 set-general / set-colours / set-background 原子操作', async () => {
    const data = createEmptyBeatmapData();
    const assets = { audio: null, background: null, embeddedSamples: {} };
    const { isValidLiveOp } = await import('../../src/editor/live/protocol');
    expect(isValidLiveOp({ kind: 'set-general', general: { ...data.general, audioFilename: 'audio.mp3' } })).toBe(true);
    expect(isValidLiveOp({ kind: 'set-general', general: { ...data.general, audioFilename: 'bad\x00.mp3' } })).toBe(false);
    expect(isValidLiveOp({ kind: 'set-colours', colours: { combo: [[255, 102, 171]], custom: { SliderBorder: '255,255,255' } } })).toBe(true);
    expect(isValidLiveOp({ kind: 'set-colours', colours: { combo: [], custom: { ['__proto__']: '1,1,1' } } })).toBe(false);
    expect(isValidLiveOp({ kind: 'set-background', background: '../bg.jpg' })).toBe(false);

    applyLiveOpToData(data, assets, { kind: 'set-background', background: 'bg.jpg' });
    expect(data.events.background).toBe('bg.jpg');
    applyLiveOpToData(data, assets, { kind: 'set-background', background: null });
    expect(data.events.background).toBeUndefined();
  });
});

describe('LiveRoomDO 与 liveApi 端到端协作流程', () => {
  async function roomAtObjectLimit(compact = false) {
    const { env, db, sqlite } = setupEnv();
    sqlite.exec("INSERT INTO users(id,osu_id,username) VALUES(1,1,'Host')");
    const sessionHash = await hashSessionToken(await createSession(db, 1));
    await ensureLiveSchema(db);
    sqlite.prepare("INSERT INTO live_rooms(code,host_user_id,host_osu_id,host_username,created_at,expires_at) VALUES('abc123',1,1,'host',?,?)").run(Date.now(),Date.now()+LIVE_ROOM_TTL_MS);
    const { state, sockets } = createFakeDoState();
    const data = createEmptyBeatmapData();
    const circle = (id: string, time = 0) => createCircle({ id, x: 100, y: 120, time });
    // Minimal wire objects isolate the count limit from the independent snapshot budget.
    data.hitObjects = Array.from({ length: LIVE_MAX_HIT_OBJECTS }, (_, i) => compact
      ? { id: String(i), kind: 'circle', time: i + 1, x: 100, y: 120 } as ReturnType<typeof circle>
      : circle(String(i), i + 1));
    const snapshot: LiveMapSnapshot = {
      mapId: 'm', rev: 1, beatmap: data, formatVersion: 14, sampleMap: {},
      assets: { audio: null, background: null, embeddedSamples: {} },
    };
    await state.storage.put('map', snapshot);
    await state.storage.put('meta', { code:'abc123', closed: false, protocolVersion: 2 });
    const host = new FakeSocket();
    host.serializeAttachment({ clientId: 'host', isHost: true, userId: 1, sessionHash, patchOps: true });
    const viewer = new FakeSocket();
    viewer.serializeAttachment({ clientId: 'viewer', userId: null, isGuest: true, patchOps: true });
    sockets.add(host);
    sockets.add(viewer);
    const room = new LiveRoomDO(state, env);
    const submit = (opId: string, op: LiveAtomicOp) => room.webSocketMessage(
      host as unknown as WebSocket, JSON.stringify({ type: 'op', mapId: 'm', opId, op }),
    );
    // The full synthetic 20k-object map exceeds the wire budget. Its log must still replay,
    // but an assets update cannot checkpoint the oversized result or discard the log.
    const checkpoint = async (instance: LiveRoomDO) => {
      if (compact) return (instance as unknown as { loadMap(): Promise<LiveMapSnapshot> }).loadMap();
      const log = await state.storage.get('oplog');
      await instance.webSocketMessage(host as unknown as WebSocket, JSON.stringify({ type: 'assets-updated', mapId: 'm', assets: {} }));
      expect(host.sent.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('快照') });
      expect(await state.storage.get('oplog')).toEqual(log);
      expect((await state.storage.get<LiveMapSnapshot>('map'))?.rev).toBe(1);
      return (instance as unknown as { loadMap(): Promise<LiveMapSnapshot> }).loadMap();
    };
    return { room, state, env, circle, submit, checkpoint, host, viewer, snapshot };
  }

  it('超限的嵌套批次整批拒绝，不修改谱面或版本，不广播也不记日志', async () => {
    const { room, state, circle, submit, checkpoint, host, viewer, snapshot } = await roomAtObjectLimit();
    await submit('edit', { kind: 'batch', ops: [
      { kind: 'patch-bookmarks', add: [400] },
      { kind: 'batch', ops: [{ kind: 'add-objects', objects: [circle('new')] }] },
    ] });
    expect(host.sent).toEqual([expect.objectContaining({ type: 'error', opId: 'edit' })]);
    const rejection = host.sent[0];
    const correction = rejection.type === 'error' ? rejection.authoritativeMap : undefined;
    expect(correction?.rev).toBe(1);
    expect(correction?.mapId).toBe(snapshot.mapId);
    expect(correction?.beatmap.hitObjects.map(o => o.id)).toEqual(snapshot.beatmap.hitObjects.map(o => o.id));
    expect(viewer.sent).toEqual([]);
    expect(await state.storage.get('oplog')).toBeUndefined();
    const active = await checkpoint(room);
    expect(active.rev).toBe(1);
    expect(active.beatmap.editor.bookmarks).toEqual(snapshot.beatmap.editor.bookmarks);
    expect(active.beatmap.hitObjects.map(o => o.id)).toEqual(snapshot.beatmap.hitObjects.map(o => o.id));
  });

  it('按操作顺序计算最终数量，重复添加不占额，同一空位只能被一个新物件占用', async () => {
    const { room, state, env, circle, submit, checkpoint, viewer, host, snapshot } = await roomAtObjectLimit(true);
    await submit('duplicates', { kind: 'add-objects', objects: [circle('0'), circle('0')] });
    await submit('swap', { kind: 'batch', ops: [
      { kind: 'add-objects', objects: [circle('swap'), circle('swap')] },
      { kind: 'batch', ops: [{ kind: 'remove-objects', ids: ['0', '0', 'missing'] }] },
    ] });
    await submit('same-id', { kind: 'batch', ops: [
      { kind: 'remove-objects', ids: ['swap'] },
      { kind: 'add-objects', objects: [circle('swap', 7)] },
    ] });
    await submit('free', { kind: 'remove-objects', ids: ['1'] });
    await Promise.all(['left', 'right'].map(id => submit(id, { kind: 'add-objects', objects: [circle(id)] })));
    const ops = viewer.sent.filter(m => m.type === 'op');
    expect(ops.map(m => m.rev)).toEqual([2, 3, 4, 5, 6]);
    expect(host.sent.filter(m => m.type === 'error')).toHaveLength(1);
    expect(await state.storage.get('oplog')).toHaveLength(5);
    for (const m of ops) applyLiveOpToData(snapshot.beatmap, snapshot.assets, m.op);
    const restored = await checkpoint(new LiveRoomDO(state, env));
    const active = await checkpoint(room);
    for (const map of [restored, active]) {
      expect(map.rev).toBe(6);
      expect(map.beatmap.hitObjects).toHaveLength(LIVE_MAX_HIT_OBJECTS);
      expect(map.beatmap.hitObjects.map(o => o.id)).toEqual(snapshot.beatmap.hitObjects.map(o => o.id));
      expect(map.beatmap.hitObjects.find(o => o.id === 'swap')?.time).toBe(7);
    }
  });

  it('旧日志按当时每个版本的排序与截断规则恢复，然后按序重放后续编辑', async () => {
    const { room, state, circle } = await roomAtObjectLimit();
    await state.storage.put('oplog', [
      { rev: 2, op: { kind: 'set-bookmarks', bookmarks: [999] } },
      { rev: 3, op: { kind: 'batch', ops: [
        { kind: 'add-objects', objects: [circle('early', 0)] },
        { kind: 'patch-bookmarks', add: [400] },
      ] } },
      { rev: 4, op: { kind: 'remove-objects', ids: ['early'] } },
      { rev: 5, op: { kind: 'replace-timing-points', timingPoints: [] } },
    ]);
    const map = (await room['loadMap']())!;
    expect(map.rev).toBe(5);
    expect(map.beatmap.editor.bookmarks).toEqual([400, 999]);
    expect(map.beatmap.hitObjects).toHaveLength(LIVE_MAX_HIT_OBJECTS - 1);
    expect(map.beatmap.hitObjects.at(-1)?.id).toBe(String(LIVE_MAX_HIT_OBJECTS - 2));
  });

  const oldRow = { time: 10, beatLength: 500, meter: 4, sampleSet: 'normal' as const, sampleIndex: 0,
    uninherited: true, effects: 0, volume: 80 };
  async function recoveringRoom(oplog: unknown, protocolVersion?: number) {
    const { env } = setupEnv();
    const { state } = createFakeDoState();
    const beatmap = createEmptyBeatmapData();
    beatmap.timingPoints = [{ ...oldRow }];
    beatmap.hitObjects = [createCircle({ id: 'z', time: 5, x: 10, y: 10 })];
    const map: LiveMapSnapshot = { mapId: 'm', rev: 1, beatmap, formatVersion: 14, sampleMap: {},
      assets: { audio: null, background: null, embeddedSamples: {} } };
    const meta = { code: 'abc123', title: 'keep', protocolVersion };
    await state.storage.put({ map, meta, oplog });
    const wake = () => new LiveRoomDO(state, env);
    return { storage: state.storage, room: wake(), wake, map, meta };
  }

  it('旧房间嵌套日志按旧语义恢复，原子迁移后再次唤醒仍能按原 ID 应用补丁', async () => {
    const changed = createCircle({ id: 'z', time: 15, x: 40, y: 10 });
    const { room, storage, wake } = await recoveringRoom([
      { rev: 2, op: { kind: 'batch', ops: [
        { kind: 'update-objects', objects: [changed] },
        { kind: 'batch', ops: [
          { kind: 'replace-timing-points', timingPoints: [{ ...oldRow, uninherited: false, beatLength: -100 }, oldRow] },
          { kind: 'set-bookmarks', bookmarks: [99, 22.1, 99] },
        ] },
      ] } },
      { rev: 3, mapId: 'm', op: { kind: 'add-objects', objects: [{ ...changed, id: 'a' }] } },
    ]);
    const put = vi.spyOn(storage, 'put');
    const recovered = (await room['loadMap']())!;
    expect(recovered.beatmap.editor.bookmarks).toEqual([22, 99]);
    expect(recovered.beatmap.hitObjects).toEqual([changed, { ...changed, id: 'a' }]);
    const rows = recovered.beatmap.timingPoints;
    expect(rows.map(r => r.uninherited)).toEqual([true, false]);
    expect(rows.every(r => r.id)).toBe(true);
    expect(new Set(rows.map(r => r.id)).size).toBe(2);
    expect(put).toHaveBeenCalledExactlyOnceWith({ map: recovered, meta: expect.objectContaining({ title: 'keep', protocolVersion: 2 }), oplog: [] });
    await storage.put('oplog', [{ rev: 4, mapId: 'm', op: { kind: 'patch-timing-points', patch: {
      update: [{ id: rows[0].id, after: { ...rows[0], volume: 30 } }],
    } } }]);
    expect(await wake()['loadMap']()).toMatchObject({ rev: 4, beatmap: { timingPoints: [{ ...rows[0], volume: 30 }, rows[1]] } });
  });

  it.each([undefined, 2])('仅补齐 ID 也立即持久化且并发加载只生成一份快照 (proto=%s)', async version => {
    const { room, storage, wake } = await recoveringRoom([], version);
    const put = vi.spyOn(storage, 'put');
    const [a, b] = await Promise.all([room['loadMap'](), room['loadMap']()]);
    expect(a?.beatmap.timingPoints[0].id).toBeTruthy();
    expect(b).toEqual(a);
    expect(await wake()['loadMap']()).toEqual(a);
    expect(put).toHaveBeenCalledTimes(1);
    expect(await storage.get('map')).toEqual(a);
    expect(await storage.get('meta')).toMatchObject({ protocolVersion: 2 });
  });

  it.each([
    { rev: 3, op: { kind: 'future-operation' } },
    { rev: 3, op: { kind: 'batch', ops: [{ kind: 'set-bookmarks', bookmarks: [] }, { kind: 'unknown' }] } },
    { rev: 3, op: { kind: 'replace-timing-points', timingPoints: [{}] } },
    { rev: 2, op: { kind: 'patch-bookmarks', add: [42] } },
    { rev: 4, op: { kind: 'patch-bookmarks', add: [42] } },
    { rev: 3, mapId: 'another-map', op: { kind: 'patch-bookmarks', add: [42] } },
  ])('旧日志遇到无效操作、断层或混图时拒绝整次恢复，不覆盖原始数据 %#', async bad => {
    const log = [{ rev: 2, op: { kind: 'set-bookmarks', bookmarks: [1] } }, bad];
    const { room, storage, map, meta } = await recoveringRoom(log);
    await expect(room['loadMap']()).rejects.toThrow(/日志/);
    expect(await storage.get('map')).toEqual(map);
    expect(await storage.get('meta')).toEqual(meta);
    expect(await storage.get('oplog')).toEqual(log);
    await expect(room['loadMap']()).rejects.toThrow(/日志/);
  });

  it('迁移写入失败不发布临时 ID，后续恢复可重试', async () => {
    const { room, storage, map, wake } = await recoveringRoom([]);
    vi.spyOn(storage, 'put').mockRejectedValueOnce(new Error('disk busy'));
    await expect(room['loadMap']()).rejects.toThrow('disk busy');
    expect(await storage.get('map')).toEqual(map);
    const recovered = await room['loadMap']();
    expect(await wake()['loadMap']()).toEqual(recovered);
  });

  it('建房、免登进房、协同授权、R2 去重上传/Range 读取与定时清理全流程', async () => {
    const envCtx = setupEnv();
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,1001,'HostUser','user','normal')");
    const hostCookie = `osl_session=${await createSession(envCtx.db, 1)}`;

    // 1. 未登录不能开播
    const unauth = await apiLiveRoomCreate(new Request('https://hitsoundbox.com/api/live/rooms', { method: 'POST' }), envCtx.env);
    expect(unauth.status).toBe(401);

    // 2. 主播建房，拿到短链与 wsUrl
    const createRes = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: hostCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Artist - Song' }),
      }),
      envCtx.env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { code: string; shareUrl: string; wsUrl: string; editToken: string };
    expect(created.shareUrl).toBe(`https://hitsoundbox.com/l/${created.code}`);
    expect(created.wsUrl).toContain(`wss://hitsoundbox.com/api/live/rooms/${created.code}/ws?ticket=`);

    // 3. 拦截 WebSocketPair 模拟主播与游客 WS 连接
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

    const { room } = envCtx.getRoom(created.code);
    const hostTicket = new URL(created.wsUrl).searchParams.get('ticket')!;
    const hostWsRes = await room.fetch(
      new Request(`https://live.internal/ws?ticket=${hostTicket}&proto=2&patchOps=1`, { headers: { Upgrade: 'websocket' } }),
    );
    expect((hostWsRes as unknown as { webSocket: FakeSocket }).webSocket).toBeDefined();
    const hostServerWs = createdPairs.at(-1)![1];
    expect(hostServerWs.sent[0]?.type).toBe('welcome');

    // 4. 主播推初始谱面快照
    const initialBeatmap = createEmptyBeatmapData();
    const circle = createCircle({ id: 'c-1', x: 128, y: 128, time: 1000 });
    initialBeatmap.hitObjects.push(circle);
    await room.webSocketMessage(
      hostServerWs as unknown as WebSocket,
      JSON.stringify({
        type: 'map-snapshot',
        snapshot: {
          mapId: 'map-1',
          rev: 1,
          beatmap: initialBeatmap,
          formatVersion: 14,
          sampleMap: {},
          assets: { audio: null, background: null, embeddedSamples: {} },
        },
      }),
    );

    // 5. 未登录游客秒进房间
    const guestTicketRes = await apiLiveRoomTicket(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestName: '小明' }),
      }),
      envCtx.env,
      created.code,
    );
    expect(guestTicketRes.status).toBe(200);
    const guestJoined = (await guestTicketRes.json()) as { wsUrl: string; self: { clientId: string; username: string; isGuest: boolean } };
    expect(guestJoined.self.username).toBe('小明');
    expect(guestJoined.self.isGuest).toBe(true);

    const guestTicket = new URL(guestJoined.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${guestTicket}&proto=2&patchOps=1`, { headers: { Upgrade: 'websocket' } }));
    const guestServerWs = createdPairs.at(-1)![1];
    const guestWelcome = guestServerWs.sent[0];
    expect(guestWelcome?.type).toBe('welcome');
    if (guestWelcome?.type === 'welcome') {
      expect(guestWelcome.map?.beatmap.hitObjects).toHaveLength(1);
      expect(guestWelcome.self.canEdit).toBe(false);
    }

    // 6. 未授权时游客不能发送协同编辑 op
    await room.webSocketMessage(
      guestServerWs as unknown as WebSocket,
      JSON.stringify({
        type: 'op',
        opId: 'op-denied',
        mapId: 'map-1',
        op: { kind: 'patch-bookmarks', add: [2000] },
      }),
    );
    expect(guestServerWs.sent.at(-1)).toMatchObject({ type: 'error', opId: 'op-denied' });

    // 7. 主播授予游客编辑权 -> 收到 edit-token -> 游客可提交原子编辑并上传临时 R2 资源
    await room.webSocketMessage(
      hostServerWs as unknown as WebSocket,
      JSON.stringify({ type: 'set-permissions', targetClientId: guestJoined.self.clientId, canEdit: true }),
    );
    const tokenMsg = guestServerWs.sent.find((m) => m.type === 'edit-token');
    expect(tokenMsg?.type).toBe('edit-token');
    const guestEditToken = tokenMsg?.type === 'edit-token' ? tokenMsg.editToken : null;
    expect(guestEditToken).toBeTruthy();

    await room.webSocketMessage(
      guestServerWs as unknown as WebSocket,
      JSON.stringify({
        type: 'op',
        opId: 'op-ok',
        mapId: 'map-1',
        op: { kind: 'patch-bookmarks', add: [2000] },
      }),
    );
    expect(hostServerWs.sent.at(-1)).toMatchObject({ type: 'op', rev: 2, opId: 'op-ok' });

    // 8. R2 临时资产去重检查 + 上传 + Range 拉取
    const sampleBytes = new TextEncoder().encode('RIFF-fake-wav-data');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', sampleBytes));
    const sha = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');

    const checkRes = await apiLiveBlobsCheck(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/blobs/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Live-Token': guestEditToken! },
        body: JSON.stringify({ hashes: [sha] }),
      }),
      envCtx.env,
      created.code,
    );
    expect(await checkRes.json()).toEqual({ existing: [], missing: [sha] });

    const putRes = await apiLiveBlobPut(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/blobs/${sha}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'audio/wav', 'X-Live-Token': guestEditToken! },
        body: sampleBytes,
      }),
      envCtx.env,
      created.code,
      sha,
    );
    expect(putRes.status).toBe(201);

    const rangeRes = await apiLiveBlobGet(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/blobs/${sha}`, {
        headers: { Range: 'bytes=0-3' },
      }),
      envCtx.env,
      created.code,
      sha,
    );
    expect(rangeRes.status).toBe(206);
    expect(new TextDecoder().decode(await rangeRes.arrayBuffer())).toBe('RIFF');

    // 9. 主播关房 + Cron 清理 R2 临时资产
    const closeRes = await apiLiveRoomClose(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}`, {
        method: 'DELETE',
        headers: { Cookie: hostCookie },
      }),
      envCtx.env,
      created.code,
    );
    expect(closeRes.status).toBe(200);
    expect(guestServerWs.sent.at(-1)).toMatchObject({ type: 'room-closed', reason: 'host-closed' });

    envCtx.sqlite.prepare('UPDATE live_rooms SET expires_at = ? WHERE code = ?').run(Date.now() - 1000, created.code);
    const cleaned = await cleanupExpiredLiveRooms(envCtx.env);
    expect(cleaned).toBe(1);
    expect(envCtx.objects.size).toBe(0);
  });

  it('直播聊天广播、历史回放、观众发言开关、冷却限频与切图保留', async () => {
    const envCtx = setupEnv();
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,1001,'HostUser','user','normal')");
    const hostCookie = `osl_session=${await createSession(envCtx.db, 1)}`;

    const createRes = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: hostCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Chat Room' }),
      }),
      envCtx.env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { code: string; wsUrl: string };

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

    const { room } = envCtx.getRoom(created.code);
    const hostTicket = new URL(created.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${hostTicket}`, { headers: { Upgrade: 'websocket' } }));
    const hostServerWs = createdPairs.at(-1)![1];
    expect(hostServerWs.sent[0]).toMatchObject({
      type: 'welcome',
      room: { allowViewerChat: true },
      chatHistory: [],
    });

    // 1. 游客 1 加入并发送聊天消息
    const guest1TicketRes = await apiLiveRoomTicket(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestName: '观众A' }),
      }),
      envCtx.env,
      created.code,
    );
    const guest1Joined = (await guest1TicketRes.json()) as { wsUrl: string; self: { clientId: string; color: string } };
    const guest1Ticket = new URL(guest1Joined.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${guest1Ticket}`, { headers: { Upgrade: 'websocket' } }));
    const guest1ServerWs = createdPairs.at(-1)![1];

    await room.webSocketMessage(
      guest1ServerWs as unknown as WebSocket,
      JSON.stringify({ type: 'chat', clientMsgId: 'c1', text: '  看看 01:23:456\n这里加个 clap  ' }),
    );
    const hostChatMsg = hostServerWs.sent.at(-1);
    expect(hostChatMsg).toMatchObject({
      type: 'chat',
      message: {
        clientMsgId: 'c1',
        from: guest1Joined.self.clientId,
        username: '观众A',
        color: guest1Joined.self.color,
        isHost: false,
        text: '看看 01:23:456 这里加个 clap',
      },
    });
    expect(guest1ServerWs.sent.at(-1)).toEqual(hostChatMsg);

    // 2. 350ms 内连发触发限频错误并携带 clientMsgId
    await room.webSocketMessage(
      guest1ServerWs as unknown as WebSocket,
      JSON.stringify({ type: 'chat', clientMsgId: 'c2-fast', text: '刷屏测试' }),
    );
    expect(guest1ServerWs.sent.at(-1)).toMatchObject({ type: 'error', clientMsgId: 'c2-fast' });

    // 3. 主播切图（map-snapshot）保留聊天记录
    await room.webSocketMessage(
      hostServerWs as unknown as WebSocket,
      JSON.stringify({
        type: 'map-snapshot',
        snapshot: {
          mapId: 'map-2',
          rev: 1,
          beatmap: createEmptyBeatmapData(),
          formatVersion: 14,
          sampleMap: {},
          assets: { audio: null, background: null, embeddedSamples: {} },
        },
      }),
    );

    // 4. 晚进观众 2 收到完整 chatHistory
    const guest2TicketRes = await apiLiveRoomTicket(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestName: '观众B' }),
      }),
      envCtx.env,
      created.code,
    );
    const guest2Joined = (await guest2TicketRes.json()) as { wsUrl: string };
    const guest2Ticket = new URL(guest2Joined.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${guest2Ticket}`, { headers: { Upgrade: 'websocket' } }));
    const guest2ServerWs = createdPairs.at(-1)![1];
    expect(guest2ServerWs.sent[0]).toMatchObject({
      type: 'welcome',
      chatHistory: [
        {
          username: '观众A',
          text: '看看 01:23:456 这里加个 clap',
        },
      ],
    });

    // 5. 主播关闭「允许观众发言」后，观众发送被拒并带 clientMsgId，主播仍可发言
    await room.webSocketMessage(
      hostServerWs as unknown as WebSocket,
      JSON.stringify({ type: 'set-permissions', allowViewerChat: false }),
    );
    expect(guest2ServerWs.sent.at(-1)).toMatchObject({
      type: 'room-settings',
      room: { allowViewerChat: false },
    });

    await room.webSocketMessage(
      guest2ServerWs as unknown as WebSocket,
      JSON.stringify({ type: 'chat', clientMsgId: 'g2-blocked', text: '被禁言了' }),
    );
    expect(guest2ServerWs.sent.at(-1)).toMatchObject({ type: 'error', clientMsgId: 'g2-blocked' });

    await room.webSocketMessage(
      hostServerWs as unknown as WebSocket,
      JSON.stringify({ type: 'chat', clientMsgId: 'h1', text: '主播发言不受禁言影响' }),
    );
    expect(guest2ServerWs.sent.at(-1)).toMatchObject({
      type: 'chat',
      message: {
        clientMsgId: 'h1',
        username: 'HostUser',
        isHost: true,
        text: '主播发言不受禁言影响',
      },
    });
  });

  it('谱面集多难度快照、application/json 难度资产与 presence.difficultyId 完整透传', async () => {
    const envCtx = setupEnv();
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,3001,'HostDiff','user','normal')");
    const hostCookie = `osl_session=${await createSession(envCtx.db, 1)}`;

    const createRes = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: hostCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Multi-Diff Mapset' }),
      }),
      envCtx.env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { code: string; wsUrl: string; editToken: string };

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

    const { room } = envCtx.getRoom(created.code);
    const hostTicket = new URL(created.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${hostTicket}`, { headers: { Upgrade: 'websocket' } }));
    const hostServerWs = createdPairs.at(-1)![1];

    // 1. 主播上传 application/json 其余难度数据到直播 R2 临时池
    const siblingPayload = new TextEncoder().encode(JSON.stringify({ kind: 'beatmap', formatVersion: 14, sampleMap: {}, beatmap: createEmptyBeatmapData() }));
    const shaBuf = await crypto.subtle.digest('SHA-256', siblingPayload);
    const diffSha = [...new Uint8Array(shaBuf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const bgSha = 'b'.repeat(64);

    const putRes = await apiLiveBlobPut(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/blobs/${diffSha}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Live-Token': created.editToken,
        },
        body: siblingPayload,
      }),
      envCtx.env,
      created.code,
      diffSha,
    );
    expect(putRes.status).toBe(201);

    const getRes = await apiLiveBlobGet(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/blobs/${diffSha}`),
      envCtx.env,
      created.code,
      diffSha,
    );
    expect(getRes.status).toBe(200);
    expect(new Uint8Array(await getRes.arrayBuffer())).toEqual(siblingPayload);

    // 2. 主播推送带 setId + difficultySet 的 map-snapshot 与带 difficulties/backgroundFiles 的 assets-updated
    const mapData = createEmptyBeatmapData();
    mapData.metadata.version = 'Hard';
    await room.webSocketMessage(
      hostServerWs as unknown as WebSocket,
      JSON.stringify({
        type: 'map-snapshot',
        snapshot: {
          mapId: 'map-multi-1',
          rev: 1,
          beatmap: mapData,
          formatVersion: 14,
          sampleMap: {},
          setId: 'p_set_1',
          difficultySet: {
            currentId: 'd1',
            entries: [
              { id: 'd1', version: 'Hard', filename: 'song [Hard].osu', mode: 0, objectCount: 10 },
              { id: 'd2', version: 'Insane', filename: 'song [Insane].osu', mode: 0, objectCount: 25 },
              { id: 'd3', version: 'Taiko', filename: 'song [Taiko].osu', mode: 1, objectCount: 15 },
            ],
          },
          assets: { audio: null, background: null, embeddedSamples: {} },
        },
      }),
    );

    await room.webSocketMessage(
      hostServerWs as unknown as WebSocket,
      JSON.stringify({
        type: 'assets-updated',
        mapId: 'map-multi-1',
        assets: {
          audio: null,
          background: null,
          embeddedSamples: {},
          difficulties: {
            d2: { filename: 'song [Insane].osu', sha256: diffSha, size: siblingPayload.byteLength, contentType: 'application/json' },
          },
          backgroundFiles: {
            'BG_Insane.jpg': { filename: 'BG_Insane.jpg', sha256: bgSha, size: 1234, contentType: 'image/jpeg' },
          },
        },
      }),
    );

    // 3. 观众加入后 welcome 包含完整 setId、difficultySet、difficulties 和小写化 backgroundFiles
    const guestTicketRes = await apiLiveRoomTicket(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestName: '观众多难度' }),
      }),
      envCtx.env,
      created.code,
    );
    const guestJoined = (await guestTicketRes.json()) as { wsUrl: string; self: { clientId: string } };
    const guestTicket = new URL(guestJoined.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${guestTicket}`, { headers: { Upgrade: 'websocket' } }));
    const guestServerWs = createdPairs.at(-1)![1];
    const welcome = guestServerWs.sent[0];
    expect(welcome?.type).toBe('welcome');
    if (welcome?.type === 'welcome') {
      expect(welcome.map?.setId).toBe('p_set_1');
      expect(welcome.map?.difficultySet?.entries).toHaveLength(3);
      expect(welcome.map?.assets.difficulties?.d2?.sha256).toBe(diffSha);
      expect(welcome.map?.assets.backgroundFiles?.['bg_insane.jpg']?.sha256).toBe(bgSha);
    }

    // 4. 观众切到本地查看 d2 后发送带 difficultyId 的 presence，主播能收到该 difficultyId
    await room.webSocketMessage(
      guestServerWs as unknown as WebSocket,
      JSON.stringify({
        type: 'ephemeral',
        payload: {
          kind: 'presence',
          from: guestJoined.self.clientId,
          timeMs: 1200,
          isPlaying: false,
          rate: 1,
          followClientId: null,
          difficultyId: 'd2',
          area: 'playfield',
          cursor: { x: 200, y: 150 },
          selectedIds: [],
        },
      }),
    );
    expect(hostServerWs.sent.at(-1)).toMatchObject({
      type: 'ephemeral',
      payload: {
        kind: 'presence',
        from: guestJoined.self.clientId,
        difficultyId: 'd2',
      },
    });
  });

  it('小文件批量打包上传 /blobs/batch：去重、校验 SHA-256、不可变缓存头与拒绝篡改', async () => {
    const envCtx = setupEnv();
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,4001,'BatchHost','user','normal')");
    const hostCookie = `osl_session=${await createSession(envCtx.db, 1)}`;

    const createRes = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: hostCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Batch Room' }),
      }),
      envCtx.env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { code: string; editToken: string };

    const bytesA = new TextEncoder().encode('sample-A-payload');
    const bytesB = new TextEncoder().encode('sample-B-payload-longer');
    const shaA = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytesA))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const shaB = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytesB))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    const payload = await encodeLiveBlobBatch([
      { sha256: shaA, contentType: 'audio/wav', blob: new Blob([bytesA], { type: 'audio/wav' }) },
      { sha256: shaB, contentType: 'audio/ogg', blob: new Blob([bytesB], { type: 'audio/ogg' }) },
    ]);

    const batchRes = await apiLiveBlobsBatchPut(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/blobs/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Live-Token': created.editToken },
        body: payload,
      }),
      envCtx.env,
      created.code,
    );
    expect(batchRes.status).toBe(201);
    expect(await batchRes.json()).toEqual({ uploaded: [shaA, shaB], deduplicated: [] });

    // 二次重传自动去重
    const retryRes = await apiLiveBlobsBatchPut(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/blobs/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Live-Token': created.editToken },
        body: payload,
      }),
      envCtx.env,
      created.code,
    );
    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toEqual({ uploaded: [], deduplicated: [shaA, shaB] });

    // 拉取验证内容与 immutable 缓存头
    const getA = await apiLiveBlobGet(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/blobs/${shaA}`),
      envCtx.env,
      created.code,
      shaA,
    );
    expect(getA.status).toBe(200);
    expect(getA.headers.get('Cache-Control')).toContain('immutable');
    expect(new Uint8Array(await getA.arrayBuffer())).toEqual(bytesA);

    // 篡改 SHA-256 被 400 拦截
    const badSha = 'f'.repeat(64);
    const badPayload = await encodeLiveBlobBatch([
      { sha256: badSha, contentType: 'audio/wav', blob: new Blob([bytesA], { type: 'audio/wav' }) },
    ]);
    const badRes = await apiLiveBlobsBatchPut(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/blobs/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Live-Token': created.editToken },
        body: badPayload,
      }),
      envCtx.env,
      created.code,
    );
    expect(badRes.status).toBe(400);
  });

  it('apiLiveBlobsCheck 同账号服务端 R2 零上传复用（历史直播房 + 个人云端存档）且严格隔离跨账号', async () => {
    const envCtx = setupEnv();
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,5001,'HostOne','user','normal')");
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(2,5002,'OtherHost','user','normal')");
    const host1Cookie = `osl_session=${await createSession(envCtx.db, 1)}`;
    const host2Cookie = `osl_session=${await createSession(envCtx.db, 2)}`;

    // 1. 主播 1 在房间 1 上传 blob1
    const r1Res = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: host1Cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Room 1' }),
      }),
      envCtx.env,
    );
    const r1 = (await r1Res.json()) as { code: string; editToken: string };
    const b1 = new TextEncoder().encode('host1-previous-live-audio');
    const sha1 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', b1))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const put1 = await apiLiveBlobPut(
      new Request(`https://hitsoundbox.com/api/live/rooms/${r1.code}/blobs/${sha1}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'audio/mpeg', 'X-Live-Token': r1.editToken },
        body: b1,
      }),
      envCtx.env,
      r1.code,
      sha1,
    );
    expect(put1.status).toBe(201);

    // 2. 主播 1 在个人 editor_blobs 中有 blob2（有效）和 blob3（已在 editor_blob_deletions 中）
    await ensureEditorReservations(envCtx.env);
    const b2 = new TextEncoder().encode('host1-cloud-save-audio');
    const sha2 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', b2))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const b3 = new TextEncoder().encode('host1-deleted-cloud-audio');
    const sha3 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', b3))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const key2 = `editor/1/${sha2}`;
    const key3 = `editor/1/${sha3}`;
    await envCtx.env.SOUNDS.put(key2, b2, { httpMetadata: { contentType: 'audio/wav' } });
    await envCtx.env.SOUNDS.put(key3, b3, { httpMetadata: { contentType: 'audio/wav' } });
    envCtx.sqlite
      .prepare('INSERT INTO editor_blobs(user_id,sha256,size,created_at) VALUES(?,?,?,?)')
      .run(1, sha2, b2.byteLength, Date.now());
    envCtx.sqlite
      .prepare('INSERT INTO editor_blobs(user_id,sha256,size,created_at) VALUES(?,?,?,?)')
      .run(1, sha3, b3.byteLength, Date.now());
    envCtx.sqlite
      .prepare('INSERT INTO editor_blob_deletions(user_id,sha256,object_key,token,created_at) VALUES(?,?,?,?,?)')
      .run(1, sha3, key3, 'tok-del', Date.now());

    // 3. 仅持 editToken 的协作者（无主播 Cookie）不能触发复用主播私密云存档
    const r2Res = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: host1Cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Room 2' }),
      }),
      envCtx.env,
    );
    const r2 = (await r2Res.json()) as { code: string; editToken: string };
    const checkGuestTokenOnly = await apiLiveBlobsCheck(
      new Request(`https://hitsoundbox.com/api/live/rooms/${r2.code}/blobs/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Live-Token': r2.editToken },
        body: JSON.stringify({ hashes: [sha1, sha2, sha3] }),
      }),
      envCtx.env,
      r2.code,
    );
    expect(checkGuestTokenOnly.status).toBe(200);
    expect(await checkGuestTokenOnly.json()).toEqual({ existing: [], missing: [sha1, sha2, sha3] });

    // 4. 主播 1 凭本人会话 Cookie check [sha1, sha2, sha3] -> sha1/sha2 服务端零上传复用，sha3 保持 missing
    const checkHost1 = await apiLiveBlobsCheck(
      new Request(`https://hitsoundbox.com/api/live/rooms/${r2.code}/blobs/check`, {
        method: 'POST',
        headers: { Cookie: host1Cookie, 'Content-Type': 'application/json', 'X-Live-Token': r2.editToken },
        body: JSON.stringify({ hashes: [sha1, sha2, sha3] }),
      }),
      envCtx.env,
      r2.code,
    );
    expect(checkHost1.status).toBe(200);
    const body1 = (await checkHost1.json()) as { existing: string[]; missing: string[] };
    expect(new Set(body1.existing)).toEqual(new Set([sha1, sha2]));
    expect(body1.missing).toEqual([sha3]);

    // 复用后的 blob2 可直接从房间 2 读取
    const getReused = await apiLiveBlobGet(
      new Request(`https://hitsoundbox.com/api/live/rooms/${r2.code}/blobs/${sha2}`),
      envCtx.env,
      r2.code,
      sha2,
    );
    expect(getReused.status).toBe(200);
    expect(new Uint8Array(await getReused.arrayBuffer())).toEqual(b2);

    // 5. 主播 2 开房间 3 并 check [sha1, sha2] -> 严禁跨账号复用
    const r3Res = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: host2Cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Room 3' }),
      }),
      envCtx.env,
    );
    const r3 = (await r3Res.json()) as { code: string; editToken: string };
    const checkHost2 = await apiLiveBlobsCheck(
      new Request(`https://hitsoundbox.com/api/live/rooms/${r3.code}/blobs/check`, {
        method: 'POST',
        headers: { Cookie: host2Cookie, 'Content-Type': 'application/json', 'X-Live-Token': r3.editToken },
        body: JSON.stringify({ hashes: [sha1, sha2] }),
      }),
      envCtx.env,
      r3.code,
    );
    expect(checkHost2.status).toBe(200);
    expect(await checkHost2.json()).toEqual({ existing: [], missing: [sha1, sha2] });
  });

  it('LiveRoomDO 在 map-snapshot 与 assets-updated 中保留合法 mirrorSetId 并过滤非法值', async () => {
    const envCtx = setupEnv();
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,6001,'MirrorHost','user','normal')");
    const hostCookie = `osl_session=${await createSession(envCtx.db, 1)}`;

    const createRes = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: hostCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Mirror Room' }),
      }),
      envCtx.env,
    );
    const created = (await createRes.json()) as { code: string; wsUrl: string };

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

    const { room } = envCtx.getRoom(created.code);
    const hostTicket = new URL(created.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${hostTicket}`, { headers: { Upgrade: 'websocket' } }));
    const hostWs = createdPairs.at(-1)![1];

    // 1. 推送带合法 mirrorSetId=43107 的 map-snapshot
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({
        type: 'map-snapshot',
        snapshot: {
          mapId: 'map-mirror-1',
          rev: 1,
          beatmap: createEmptyBeatmapData(),
          formatVersion: 14,
          sampleMap: {},
          assets: { audio: null, background: null, embeddedSamples: {}, mirrorSetId: 43107, mirrorHashes: { audio: 'a'.repeat(64), invalid: 'bad' } },
        },
      }),
    );

    // 2. 观众进房收到 mirrorSetId=43107
    const guestRes = await apiLiveRoomTicket(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestName: '镜像观众' }),
      }),
      envCtx.env,
      created.code,
    );
    const guest = (await guestRes.json()) as { wsUrl: string };
    const guestTicket = new URL(guest.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${guestTicket}`, { headers: { Upgrade: 'websocket' } }));
    const guestWs = createdPairs.at(-1)![1];
    expect(guestWs.sent[0]).toMatchObject({
      type: 'welcome',
      map: { assets: { mirrorSetId: 43107, mirrorHashes: { audio: 'a'.repeat(64) } } },
    });

    const hello = hostWs.sent.find((msg) => msg.type === 'welcome');
    if (hello?.type !== 'welcome') throw new Error('host not connected');
    const signal = { kind: 'asset-fallback', mapId: 'map-mirror-1', missingHashes: ['a'.repeat(64)] };
    await room.webSocketMessage(guestWs as unknown as WebSocket, JSON.stringify({ type: 'rtc-signal', to: hello.self.clientId, signal }));
    expect(hostWs.sent.at(-1)).toMatchObject({ type: 'rtc-signal', signal });
    const sentCount = hostWs.sent.length;
    await room.webSocketMessage(guestWs as unknown as WebSocket, JSON.stringify({
      type: 'rtc-signal', to: hello.self.clientId, signal: { ...signal, missingHashes: ['bad'] },
    }));
    expect(hostWs.sent).toHaveLength(sentCount);

    // 3. assets-updated 携带非法 mirrorSetId=-5 时被丢弃，但先前合法值仍保留或仅接受正整数
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({
        type: 'assets-updated',
        mapId: 'map-mirror-1',
        assets: { audio: null, background: null, embeddedSamples: {}, mirrorSetId: -5 },
      }),
    );
    const updatedMsg = guestWs.sent.at(-1);
    expect(updatedMsg?.type).toBe('assets-updated');
    if (updatedMsg?.type === 'assets-updated') {
      expect(updatedMsg.assets.mirrorSetId).toBe(43107);
    }
  });

  it('已登录玩家多端顶号：只保留 1 条连接并继承颜色与单独编辑权限，同时透传头像', async () => {
    const envCtx = setupEnv();
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,avatar,role,status) VALUES(1,7001,'HostPlayer','https://a.ppy.sh/7001','user','normal')");
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,avatar,role,status) VALUES(2,7002,'ViewerPlayer','https://a.ppy.sh/7002','user','normal')");
    const hostCookie = `osl_session=${await createSession(envCtx.db, 1)}`;
    const viewerCookie = `osl_session=${await createSession(envCtx.db, 2)}`;

    const createRes = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: hostCookie },
      }),
      envCtx.env,
    );
    const created = (await createRes.json()) as { code: string; wsUrl: string; self: { avatar?: string | null } };
    expect(created.self.avatar).toBeTruthy();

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

    const { room } = envCtx.getRoom(created.code);
    const hostTicket = new URL(created.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${hostTicket}`, { headers: { Upgrade: 'websocket' } }));
    const hostWs = createdPairs.at(-1)![1];

    // 观众账号在设备 A 进房
    const resA = await apiLiveRoomTicket(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
        method: 'POST',
        headers: { Cookie: viewerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
      envCtx.env,
      created.code,
    );
    const dataA = (await resA.json()) as { wsUrl: string; self: { clientId: string; color: string; avatar?: string | null } };
    expect(dataA.self.avatar).toBeTruthy();
    const ticketA = new URL(dataA.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${ticketA}`, { headers: { Upgrade: 'websocket' } }));
    const wsA = createdPairs.at(-1)![1];

    // 主播单独授予设备 A 编辑权
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ type: 'set-permissions', targetClientId: dataA.self.clientId, canEdit: true }),
    );

    // 同一账号在设备 B 进房 -> 顶掉设备 A，并继承原颜色与编辑权
    const resB = await apiLiveRoomTicket(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
        method: 'POST',
        headers: { Cookie: viewerCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
      envCtx.env,
      created.code,
    );
    const dataB = (await resB.json()) as { wsUrl: string; self: { clientId: string; color: string; canEdit: boolean } };
    expect(dataB.self.color).toBe(dataA.self.color);
    expect(dataB.self.canEdit).toBe(true);
    const ticketB = new URL(dataB.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${ticketB}`, { headers: { Upgrade: 'websocket' } }));
    const wsB = createdPairs.at(-1)![1];

    expect(wsA.closed).toBe(true);
    expect(wsA.closeCode).toBe(4001);
    expect(wsA.sent.at(-1)).toEqual({ type: 'room-closed', reason: 'replaced' });

    const welcomeB = wsB.sent[0];
    expect(welcomeB?.type).toBe('welcome');
    if (welcomeB?.type === 'welcome') {
      // 房间中仅主播 + 设备 B 共 2 人，无重复玩家
      expect(welcomeB.participants.length).toBe(2);
      expect(welcomeB.self.color).toBe(dataA.self.color);
      expect(welcomeB.self.canEdit).toBe(true);
    }

    // 旧连接若晚触发 webSocketClose，不应再广播重复离开
    const hostMsgCountBefore = hostWs.sent.length;
    await room.webSocketClose(wsA as unknown as WebSocket);
    expect(hostWs.sent.length).toBe(hostMsgCountBefore);
  });

  it('游客同浏览器按 guestId 单端顶号，跨设备同 IP 限制最多 4 个并发游客', async () => {
    const envCtx = setupEnv();
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,avatar,role,status) VALUES(1,7010,'GuestRoomHost','https://a.ppy.sh/7010','user','normal')");
    const hostCookie = `osl_session=${await createSession(envCtx.db, 1)}`;

    const createRes = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: hostCookie },
      }),
      envCtx.env,
    );
    const created = (await createRes.json()) as { code: string; wsUrl: string };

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

    const { room } = envCtx.getRoom(created.code);
    const hostTicket = new URL(created.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${hostTicket}`, { headers: { Upgrade: 'websocket' } }));

    const joinGuest = async (guestId: string, ip: string, name: string) => {
      const res = await apiLiveRoomTicket(
        new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
          body: JSON.stringify({ guestName: name, guestId }),
        }),
        envCtx.env,
        created.code,
      );
      if (!res.ok) return { res, ws: null as FakeSocket | null, data: null as { self: { color: string } } | null };
      const data = (await res.json()) as { wsUrl: string; self: { color: string; avatar?: string | null } };
      expect(data.self.avatar).toBeUndefined();
      const ticket = new URL(data.wsUrl).searchParams.get('ticket')!;
      await room.fetch(new Request(`https://live.internal/ws?ticket=${ticket}`, { headers: { Upgrade: 'websocket' } }));
      return { res, ws: createdPairs.at(-1)![1], data };
    };

    // 同浏览器 guestId 进 2 个标签页 -> 第 2 个顶掉第 1 个且颜色不变
    const g1a = await joinGuest('g_browser_alpha_0001', '203.0.113.10', '游客A');
    const g1b = await joinGuest('g_browser_alpha_0001', '203.0.113.10', '游客A');
    expect(g1a.ws?.closed).toBe(true);
    expect(g1a.ws?.closeCode).toBe(4001);
    expect(g1b.data?.self.color).toBe(g1a.data?.self.color);

    // 同 IP 下再进 3 个不同设备游客（累计 4 个）均成功
    const g2 = await joinGuest('g_browser_beta__0002', '203.0.113.10', '游客B');
    const g3 = await joinGuest('g_browser_gamma_0003', '203.0.113.10', '游客C');
    const g4 = await joinGuest('g_browser_delta_0004', '203.0.113.10', '游客D');
    expect(g2.res.status).toBe(200);
    expect(g3.res.status).toBe(200);
    expect(g4.res.status).toBe(200);

    // 同 IP 第 5 个不同游客 -> 429 拒绝，且前面 4 个均不被误踢
    const g5 = await joinGuest('g_browser_epsil_0005', '203.0.113.10', '游客E');
    expect(g5.res.status).toBe(429);
    expect(g1b.ws?.closed).toBe(false);
    expect(g2.ws?.closed).toBe(false);

    // 同 IP 下已有 guestId 刷新顶号仍放行（不因满 4 人误拒）
    const g1c = await joinGuest('g_browser_alpha_0001', '203.0.113.10', '游客A');
    expect(g1c.res.status).toBe(200);
    expect(g1b.ws?.closed).toBe(true);

    // 另一 IP 的游客仍可正常加入
    const otherIp = await joinGuest('g_other_ip_guest_001', '198.51.100.7', '远端游客');
    expect(otherIp.res.status).toBe(200);
  });

  it('非主播成员断连后立即吊销 editToken，即使 allowAllEdit 开启也不能继续上传', async () => {
    const envCtx = setupEnv();
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,7020,'HostUser','user','normal')");
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(2,7021,'GuestEditor','user','normal')");
    const hostCookie = `osl_session=${await createSession(envCtx.db, 1)}`;
    const editorCookie = `osl_session=${await createSession(envCtx.db, 2)}`;

    const createRes = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: hostCookie },
      }),
      envCtx.env,
    );
    const created = (await createRes.json()) as { code: string; wsUrl: string };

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

    const { room } = envCtx.getRoom(created.code);
    const hostTicket = new URL(created.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${hostTicket}`, { headers: { Upgrade: 'websocket' } }));
    const hostWs = createdPairs.at(-1)![1];

    // 主播开启 allowAllEdit
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ type: 'set-permissions', allowAllEdit: true }),
    );

    // 成员进房从 welcome 消息获得 editToken
    const ticketRes = await apiLiveRoomTicket(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
        method: 'POST',
        headers: { Cookie: editorCookie },
      }),
      envCtx.env,
      created.code,
    );
    const ticketData = (await ticketRes.json()) as { wsUrl: string };
    const memberTicket = new URL(ticketData.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${memberTicket}`, { headers: { Upgrade: 'websocket' } }));
    const memberWs = createdPairs.at(-1)![1];
    const welcome = memberWs.sent.find((m) => m.type === 'welcome') as { type: 'welcome'; editToken: string | null } | undefined;
    expect(welcome?.editToken).toBeTruthy();
    const editToken = welcome!.editToken!;

    // 断连前 token 有效
    const verifyBefore = await room.fetch(
      new Request('https://live.internal/internal/verify-edit-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: editToken }),
      }),
    );
    expect(verifyBefore.status).toBe(200);

    // 成员断连后立即吊销
    await room.webSocketClose(memberWs as unknown as WebSocket);
    const verifyAfter = await room.fetch(
      new Request('https://live.internal/internal/verify-edit-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: editToken }),
      }),
    );
    expect(verifyAfter.status).toBe(403);
  });

  it('op 增量日志在休眠唤醒后可重放还原，且超过 32 条后自动压缩回完整快照', async () => {
    const envCtx = setupEnv();
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,7030,'HostUser','user','normal')");
    const hostCookie = `osl_session=${await createSession(envCtx.db, 1)}`;

    const createRes = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: hostCookie },
      }),
      envCtx.env,
    );
    const created = (await createRes.json()) as { code: string; wsUrl: string };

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

    const { room, fake } = envCtx.getRoom(created.code);
    const hostTicket = new URL(created.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${hostTicket}`, { headers: { Upgrade: 'websocket' } }));
    const hostWs = createdPairs.at(-1)![1];

    const initialBeatmap = createEmptyBeatmapData();
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({
        type: 'map-snapshot',
        snapshot: {
          mapId: 'map-oplog',
          rev: 1,
          beatmap: initialBeatmap,
          formatVersion: 14,
          sampleMap: {},
          assets: { audio: null, background: null, embeddedSamples: {} },
        },
      }),
    );

    // 发送 5 条 op（未达 32 条上限，应仅写 oplog）
    for (let i = 1; i <= 5; i++) {
      const c = createCircle({ id: `op-${i}`, x: 100 + i, y: 120, time: i * 500 });
      await room.webSocketMessage(
        hostWs as unknown as WebSocket,
        JSON.stringify({
          type: 'op',
          mapId: 'map-oplog',
          opId: `opid-${i}`,
          op: { kind: 'add-objects', objects: [c] },
        }),
      );
    }
    const storedMapBeforeCompact = await fake.state.storage.get<{ rev: number }>('map');
    const storedLogBeforeCompact = await fake.state.storage.get<unknown[]>('oplog');
    expect(storedMapBeforeCompact?.rev).toBe(1);
    expect(storedLogBeforeCompact?.length).toBe(5);

    // 模拟休眠唤醒：用同一 DurableObjectState 实例化全新 LiveRoomDO，新访客进房应拿到 rev=6 且含全部 5 个物件
    const wokeRoom = new LiveRoomDO(fake.state, envCtx.env);
    const guestRes = await apiLiveRoomTicket(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestName: 'WokeViewer' }),
      }),
      envCtx.env,
      created.code,
    );
    const guestData = (await guestRes.json()) as { wsUrl: string };
    const guestTicket = new URL(guestData.wsUrl).searchParams.get('ticket')!;
    await wokeRoom.fetch(new Request(`https://live.internal/ws?ticket=${guestTicket}`, { headers: { Upgrade: 'websocket' } }));
    const guestWs = createdPairs.at(-1)![1];
    const guestWelcome = guestWs.sent.find((m) => m.type === 'welcome') as {
      type: 'welcome';
      map: { rev: number; beatmap: { hitObjects: Array<{ id: string }> } } | null;
    };
    expect(guestWelcome.map?.rev).toBe(6);
    expect(guestWelcome.map?.beatmap.hitObjects.length).toBe(5);

    // 再发 27 条 op（累计第 32 条触发压缩写回 map 并清空 oplog）
    for (let i = 6; i <= 32; i++) {
      const c = createCircle({ id: `op-${i}`, x: 100 + i, y: 120, time: i * 500 });
      await wokeRoom.webSocketMessage(
        hostWs as unknown as WebSocket,
        JSON.stringify({
          type: 'op',
          mapId: 'map-oplog',
          opId: `opid-${i}`,
          op: { kind: 'add-objects', objects: [c] },
        }),
      );
    }
    const storedMapAfterCompact = await fake.state.storage.get<{ rev: number; beatmap: { hitObjects: unknown[] } }>('map');
    const storedLogAfterCompact = await fake.state.storage.get<unknown[]>('oplog');
    expect(storedMapAfterCompact?.rev).toBe(33);
    expect(storedMapAfterCompact?.beatmap.hitObjects.length).toBe(32);
    expect(storedLogAfterCompact?.length).toBe(0);
  });

  it('LiveRoomDO 安全边界：拦截超大/非法/超频 ephemeral、畸形 snapshot 与未登录刷票膨胀', async () => {
    const envCtx = setupEnv();
    envCtx.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,1001,'HostUser','user','normal')");
    const hostCookie = `osl_session=${await createSession(envCtx.db, 1)}`;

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

    const createRes = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: hostCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Hardening Test' }),
      }),
      envCtx.env,
    );
    const created = (await createRes.json()) as { code: string; wsUrl: string };
    const { room, fake } = envCtx.getRoom(created.code);
    const hostTicket = new URL(created.wsUrl).searchParams.get('ticket')!;
    await room.fetch(new Request(`https://live.internal/ws?ticket=${hostTicket}`, { headers: { Upgrade: 'websocket' } }));
    const hostWs = createdPairs.at(-1)![1];

    expect.soft(hostWs.sent.find(m => m.type === 'welcome')).toMatchObject({ snapshotAck: true });
    // 1. 畸形 map-snapshot 被拒绝（包含原型保留键与非法 hitObjects）
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      '{"type":"map-snapshot","snapshot":{"mapId":"bad-map","rev":1,"beatmap":{"metadata":{},"difficulty":{},"editor":{},"sampleFiles":{"__proto__":{}},"hitObjects":[],"timingPoints":[]},"formatVersion":14,"sampleMap":{},"assets":{"audio":null,"background":null,"embeddedSamples":{}}}}',
    );
    expect(hostWs.sent.some((m) => m.type === 'error' && m.message.includes('不合法'))).toBe(true);

    expect.soft(hostWs.sent.at(-1)).toMatchObject({ type: 'error', snapshotMapId: 'bad-map' });

    // 合法快照后启用 allowAllEdit
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({
        type: 'map-snapshot',
        snapshot: {
          mapId: 'good-map',
          rev: 1,
          beatmap: createEmptyBeatmapData(),
          formatVersion: 14,
          sampleMap: {},
          assets: { audio: null, background: null, embeddedSamples: {} },
        },
      }),
    );
    expect(hostWs.sent.at(-1)).toEqual({ type: 'map-snapshot-ack', mapId: 'good-map', rev: 1 });
    await room.webSocketMessage(
      hostWs as unknown as WebSocket,
      JSON.stringify({ type: 'set-permissions', allowAllEdit: true }),
    );

    // 2. 连刷 80 次 guest ticket：KEY_TICKETS 不超过 64，且 guest 未连 WS 时 tokens 不膨胀
    for (let i = 0; i < 80; i++) {
      await apiLiveRoomTicket(
        new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ guestId: `guest_ticket_${String(i).padStart(4, '0')}` }),
        }),
        envCtx.env,
        created.code,
      );
    }
    const storedTickets = await fake.state.storage.get<Record<string, unknown>>('tickets');
    const storedTokens = await fake.state.storage.get<Record<string, unknown>>('tokens');
    expect(Object.keys(storedTickets ?? {}).length).toBeLessThanOrEqual(64);
    expect(Object.keys(storedTokens ?? {}).length).toBe(1); // 只有 host 的 token

    // 3. 游客连接后测试 ephemeral 校验：非法 kind、超大帧、多余字段剥离、速率限制
    const joinRes = await apiLiveRoomTicket(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestName: 'SpamGuest', guestId: 'guest_real_tester_01' }),
      }),
      envCtx.env,
      created.code,
    );
    const joinData = (await joinRes.json()) as { wsUrl: string };
    await room.fetch(
      new Request(`https://live.internal/ws?ticket=${new URL(joinData.wsUrl).searchParams.get('ticket')!}`, {
        headers: { Upgrade: 'websocket' },
      }),
    );
    const guestWs = createdPairs.at(-1)![1];
    hostWs.sent.length = 0;

    // 3a. 未知 kind 被直接丢弃
    await room.webSocketMessage(
      guestWs as unknown as WebSocket,
      JSON.stringify({ type: 'ephemeral', payload: { kind: 'evil-kind', junk: 'x'.repeat(2000) } }),
    );
    expect(hostWs.sent.filter((m) => m.type === 'ephemeral')).toHaveLength(0);

    // 3b. 超大 presence (>4KB) 被丢弃
    await room.webSocketMessage(
      guestWs as unknown as WebSocket,
      JSON.stringify({
        type: 'ephemeral',
        payload: {
          kind: 'presence',
          timeMs: 100,
          isPlaying: false,
          rate: 1,
          followClientId: null,
          area: null,
          cursor: null,
          selectedIds: Array.from({ length: 200 }, (_, idx) => `id_${idx}_${'x'.repeat(30)}`),
        },
      }),
    );
    expect(hostWs.sent.filter((m) => m.type === 'ephemeral')).toHaveLength(0);

    // 3c. 正常 presence 会剥离额外字段
    await room.webSocketMessage(
      guestWs as unknown as WebSocket,
      JSON.stringify({
        type: 'ephemeral',
        payload: {
          kind: 'presence',
          from: 'spoofed-host',
          timeMs: 250,
          isPlaying: true,
          rate: 1.5,
          followClientId: null,
          area: 'playfield',
          cursor: { x: 100, y: 200 },
          selectedIds: ['obj-1'],
          extraSmuggledField: 'should-not-broadcast',
        },
      }),
    );
    const ephMsgs = hostWs.sent.filter((m) => m.type === 'ephemeral') as Array<{
      type: 'ephemeral';
      payload: Record<string, unknown>;
    }>;
    expect(ephMsgs).toHaveLength(1);
    expect(ephMsgs[0].payload.from).not.toBe('spoofed-host');
    expect('extraSmuggledField' in ephMsgs[0].payload).toBe(false);

    // 3d. 同秒内超频发 ephemeral 被限流截断（上限 60/s）
    hostWs.sent.length = 0;
    for (let i = 0; i < 80; i++) {
      await room.webSocketMessage(
        guestWs as unknown as WebSocket,
        JSON.stringify({
          type: 'ephemeral',
          payload: {
            kind: 'presence',
            timeMs: i,
            isPlaying: false,
            rate: 1,
            followClientId: null,
            area: null,
            cursor: null,
            selectedIds: [],
          },
        }),
      );
    }
    expect(hostWs.sent.filter((m) => m.type === 'ephemeral').length).toBeLessThanOrEqual(60);

    // 4. liveApi create 超大 body 返回 413
    const hugeCreate = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: hostCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'x'.repeat(100_000) }),
      }),
      envCtx.env,
    );
    expect(hugeCreate.status).toBe(413);
  });
});

describe('external live routing and leases', () => {
  afterEach(() => vi.restoreAllMocks());

  async function externalRoom() {
    const { env, sqlite, db } = setupEnv();
    sqlite.exec("INSERT INTO users(id,osu_id,username) VALUES(1,101,'Host')");
    const cookie = 'osl_session=' + await createSession(db, 1);
    env.LIVE_SERVER_ORIGIN = 'https://live.example.test';
    env.LIVE_SERVER_SECRET = 'test';
    const expires = Date.now() + LIVE_ROOM_TTL_MS;
    const renewed = expires + LIVE_ROOM_TTL_MS;
    const clock = vi.spyOn(Date, 'now');
    const statusReply = vi.fn(async () => Response.json({ closed: false, hostConnected: true, expiresAt: renewed }));
    const closeReply = vi.fn(async () => Response.json({ ok: true }));
    const remote = vi.fn(async (url: string) => {
      if (url.endsWith('/init')) return Response.json({ ticket: 'host', expiresAt: expires });
      if (url.endsWith('/status')) return statusReply();
      if (url.endsWith('/ticket')) return Response.json({ ticket: 'viewer' });
      if (url.includes('/close?generation=')) return closeReply();
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal('fetch', remote);
    const base = 'https://example.test/api/live/rooms';
    const created = await apiLiveRoomCreate(new Request(base, { method: 'POST', headers: { cookie } }), env);
    expect(created.status).toBe(201);
    const { code } = await created.json() as { code: string };
    const url = base + '/' + code;
    const row = () => sqlite.prepare('SELECT status, expires_at FROM live_rooms WHERE code=?').get(code);
    const status = () => apiLiveRoomStatus(new Request(url + '/status'), env, code);
    const ticket = () => apiLiveRoomTicket(new Request(url + '/ticket', { method: 'POST' }), env, code);
    const close = () => apiLiveRoomClose(new Request(url, { method: 'DELETE', headers: { cookie } }), env, code);
    const stub = vi.spyOn(env.LIVE_ROOMS!, 'get');
    return { env, sqlite, code, cookie, url, expires, renewed, clock, statusReply, closeReply, remote, row, status, ticket, close, stub };
  }

  it.each(['ws', 'blob', 'status', 'ticket', 'close'] as const)('keeps the external %s route when a code is reused immediately after the room read', async route => {
    const f = await externalRoom();
    const { env, code, sqlite, url } = f;
    const prepare = env.DB.prepare.bind(env.DB);
    let reused = false;
    const intercept = vi.spyOn(env.DB, 'prepare').mockImplementation(sql => {
      const statement = prepare(sql);
      if (!/\bFROM\s+live_rooms\b/i.test(sql)) return statement;
      intercept.mockRestore();
      const bind = statement.bind.bind(statement);
      vi.spyOn(statement, 'bind').mockImplementationOnce((...args) => {
        const bound = bind(...args);
        const first = bound.first.bind(bound);
        vi.spyOn(bound, 'first').mockImplementationOnce(async () => {
          const snapshot = await first();
          sqlite.prepare('DELETE FROM live_room_backends WHERE code=?').run(code);
          sqlite.prepare('UPDATE live_rooms SET created_at=created_at+1 WHERE code=?').run(code);
          sqlite.prepare("INSERT INTO live_room_backends SELECT code, created_at, 'external' FROM live_rooms WHERE code=?").run(code);
          reused = true;
          return snapshot;
        });
        return bound;
      });
      return statement;
    });
    const requests = {
      ws: () => apiLiveRoomWs(new Request(url + '/ws', { headers: { Upgrade: 'websocket' } }), env, code),
      blob: () => apiLiveBlobGet(new Request(url + '/blobs/' + 'a'.repeat(64)), env, code, 'a'.repeat(64)),
      status: f.status,
      ticket: f.ticket,
      close: f.close,
    };
    f.statusReply.mockResolvedValueOnce(new Response(null, { status: 404 }));
    const res = await requests[route]();
    expect(reused).toBe(true);
    expect(f.stub).not.toHaveBeenCalled();
    expect(f.row()?.status).toBe('active');
    if (route === 'ws' || route === 'blob') {
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: 'LIVE_EXTERNAL_BACKEND_REQUIRED' });
    } else if (route === 'status') {
      expect(f.statusReply).toHaveBeenCalledOnce();
      expect(await res.json()).toMatchObject({ status: 'ended' });
    } else if (route === 'ticket') {
      expect(await res.json()).toMatchObject({ transportMode: 'server-only' });
    } else {
      expect(res.status).toBe(200);
      expect(f.closeReply).not.toHaveBeenCalled();
    }
  });

  for (const route of ['status', 'ticket'] as const) {
    it.each(['404', 'closed', 'expired', 'reused'])(`keeps concurrent ${route} results final after %s`, async reason => {
      const f = await externalRoom();
      f.clock.mockReturnValue(f.expires);
      const reply = () => reason === '404' ? new Response(null, { status: 404 }) :
        Response.json({ closed: reason === 'closed', expiresAt: f.expires });
      let winner: Response | undefined;
      f.statusReply.mockImplementationOnce(async () => {
        winner = await f.status();
        if (reason === 'reused') {
          await cleanupExpiredLiveRooms(f.env);
          f.sqlite.prepare(`INSERT INTO live_rooms(code,host_user_id,host_osu_id,host_username,created_at,expires_at)
            VALUES(?,1,101,'Host',?,?)`).run(f.code, f.expires + 1, f.renewed);
        }
        return reply();
      }).mockImplementationOnce(async () => reply());
      const late = await f[route]();
      expect(f.statusReply).toHaveBeenCalledTimes(2);
      expect(await winner?.json()).toMatchObject({ status: 'ended' });
      expect(f.row()?.status).toBe(reason === 'reused' ? 'active' : 'closed');
      expect(late.status).toBe(route === 'status' ? 200 : 404);
      if (route === 'status') expect(await late.json()).toMatchObject({ status: 'ended' });
    });
  }

  it.each(['list', 'batch'])('protects a reused code when cleanup resumes at the R2 %s boundary', async pause => {
    const f = await externalRoom();
    const { env, sqlite, code } = f;
    const generation = Number(sqlite.prepare('SELECT created_at FROM live_rooms WHERE code=?').get(code)?.created_at) + 1;
    sqlite.prepare("UPDATE live_rooms SET status='closed', expires_at=? WHERE code=?").run(Date.now(), code);
    const prefix = `live/${code}/`;
    const key = prefix + 'uploads/new';
    let nestedCount: number | undefined;
    async function reuse() {
      nestedCount = await cleanupExpiredLiveRooms(env);
      sqlite.prepare(`INSERT INTO live_rooms(code,host_user_id,host_osu_id,host_username,created_at,expires_at)
        VALUES(?,1,101,'Host',?,?)`).run(code, generation, f.renewed);
      sqlite.prepare("INSERT INTO live_room_backends VALUES(?,?,'external')").run(code, generation);
      sqlite.prepare("INSERT INTO live_room_blobs VALUES(?, 'legacy', 1, 'audio/wav', ?)").run(code, generation);
      sqlite.prepare("INSERT INTO live_blob_writes VALUES(?, 'new', ?, 1, 'audio/wav', ?, 'ready')").run(code, key, generation);
      await env.SOUNDS.put(key, new Uint8Array([1]));
    }
    if (pause === 'list') {
      const list = env.SOUNDS.list.bind(env.SOUNDS);
      const spy = vi.spyOn(env.SOUNDS, 'list').mockImplementation(async opts => {
        if (opts?.prefix === prefix) {
          spy.mockRestore();
          await reuse();
        }
        return list(opts);
      });
    } else {
      const batch = env.DB.batch.bind(env.DB);
      const spy = vi.spyOn(env.DB, 'batch').mockImplementation(async statements => {
        if (f.row()?.status === 'deleting') {
          spy.mockRestore();
          await reuse();
        }
        return batch(statements);
      });
    }
    const cleaned = await cleanupExpiredLiveRooms(env);
    expect(nestedCount).toBe(1);
    expect(f.row()).toMatchObject({ status: 'active', expires_at: f.renewed });
    expect(sqlite.prepare('SELECT * FROM live_room_backends WHERE code=?').get(code))
      .toMatchObject({ created_at: generation, backend: 'external' });
    expect(sqlite.prepare('SELECT sha256 FROM live_room_blobs WHERE room_code=?').get(code)?.sha256).toBe('legacy');
    expect(sqlite.prepare('SELECT state FROM live_blob_writes WHERE room_code=?').get(code)?.state).toBe('ready');
    expect(await env.SOUNDS.head(key)).toBeTruthy();
    expect(cleaned).toBe(0);
  });

  it.each(['status', 'ticket'] as const)('rejects a late %s response without expiry after another request renewed', async route => {
    const f = await externalRoom();
    f.clock.mockReturnValue(f.expires);
    let renewal: Response | undefined;
    f.statusReply.mockImplementationOnce(async () => {
      renewal = await f.status();
      return Response.json({ closed: false, hostConnected: true });
    });
    const late = await f[route]();
    expect(await renewal?.json()).toMatchObject({ status: 'live', expiresAt: f.renewed });
    expect(f.row()).toMatchObject({ status: 'active', expires_at: f.renewed });
    expect(late.status).toBe(503);
    expect((await f.ticket()).status).toBe(200);
  });

  it('routes cron close to the external reservation while init is still pending after 60 seconds', async () => {
    const f = await externalRoom();
    const start = Date.now();
    f.clock.mockReturnValue(start);
    let reserved: string | undefined;
    let cleaned: number | undefined;
    f.remote.mockImplementationOnce(async url => {
      reserved = url.replace(/\/init$/, '/close?generation=' + start);
      f.clock.mockReturnValue(start + 60_001);
      cleaned = await cleanupExpiredLiveRooms(f.env);
      return Response.json({ ticket: 'late', expiresAt: f.renewed });
    });
    const res = await apiLiveRoomCreate(new Request('https://example.test/api/live/rooms', {
      method: 'POST', headers: { cookie: f.cookie },
    }), f.env);
    expect(res.status).toBe(502);
    expect(f.stub).not.toHaveBeenCalled();
    expect(f.closeReply).toHaveBeenCalledOnce();
    expect(f.remote.mock.calls.at(-1)?.[0]).toBe(reserved);
    expect(cleaned).toBe(1);
    expect(f.row()?.status).toBe('active');
    expect(f.sqlite.prepare('SELECT code FROM live_room_backends').all()).toEqual([{ code: f.code }]);
  });

  it('retries cleanup of a failed external init without touching DO', async () => {
    const f = await externalRoom();
    f.remote.mockResolvedValueOnce(new Response(null, { status: 502 }));
    const res = await apiLiveRoomCreate(new Request('https://example.test/api/live/rooms', {
      method: 'POST', headers: { cookie: f.cookie },
    }), f.env);
    expect(res.status).toBe(502);
    await cleanupExpiredLiveRooms(f.env);
    expect(f.stub).not.toHaveBeenCalled();
    expect(f.closeReply).toHaveBeenCalledOnce();
    expect(f.row()?.status).toBe('active');
  });

  it('does not overwrite a reused code when the old external init finally returns', async () => {
    const f = await externalRoom();
    f.remote.mockImplementationOnce(async () => {
      f.sqlite.exec("UPDATE live_rooms SET created_at=created_at+1, status='active' WHERE status='creating'");
      f.sqlite.prepare("INSERT OR REPLACE INTO live_room_backends SELECT code, created_at, 'do' FROM live_rooms WHERE code<>?").run(f.code);
      return Response.json({ ticket: 'late', expiresAt: f.expires });
    });
    const res = await apiLiveRoomCreate(new Request('https://example.test/api/live/rooms', {
      method: 'POST', headers: { cookie: f.cookie },
    }), f.env);
    expect(res.status).toBe(502);
    expect(f.sqlite.prepare('SELECT backend FROM live_room_backends WHERE code<>?').get(f.code)?.backend).toBe('do');
  });

  it.each(['ws', 'check', 'put', 'batch', 'get'])('rejects Worker %s before DO or R2 access', async route => {
    const { env, code, cookie, url, stub, remote } = await externalRoom();
    const reads = vi.spyOn(env.SOUNDS, 'get'), writes = vi.spyOn(env.SOUNDS, 'put'), heads = vi.spyOn(env.SOUNDS, 'head');
    const body = 'sample';
    const sha = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))).toString('hex');
    const headers = { cookie };
    const batch = await encodeLiveBlobBatch([{ sha256: sha, blob: new Blob([body], { type: 'audio/wav' }) }]);
    const requests = {
      ws: () => apiLiveRoomWs(new Request(url + '/ws', { headers: { Upgrade: 'websocket' } }), env, code),
      check: () => apiLiveBlobsCheck(new Request(url + '/blobs/check', { method: 'POST', headers, body: JSON.stringify({ hashes: [sha] }) }), env, code),
      put: () => apiLiveBlobPut(new Request(url + '/blobs/' + sha, { method: 'PUT', headers, body }), env, code, sha),
      batch: () => apiLiveBlobsBatchPut(new Request(url + '/blobs/batch', { method: 'POST', headers, body: batch }), env, code),
      get: () => apiLiveBlobGet(new Request(url + '/blobs/' + sha), env, code, sha),
    };
    const res = await requests[route as keyof typeof requests]();
    expect(res.status).toBe(409);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({
      error: '该直播间运行在独立节点，请刷新页面或更新桌面客户端后重试',
      code: 'LIVE_EXTERNAL_BACKEND_REQUIRED',
    });
    for (const spy of [reads, writes, heads, stub]) expect(spy).not.toHaveBeenCalled();
    expect(remote).toHaveBeenCalledTimes(1);
  });

  it.each(['cron', 'status', 'ticket', 'lead'])('renews the D1 lease via %s without closing an online room', async via => {
    const f = await externalRoom();
    f.clock.mockReturnValue(f.expires + (via === 'lead' ? -30 * 60_000 : 1));
    if (via === 'status') {
      expect(await (await f.status()).json()).toMatchObject({ status: 'live', expiresAt: f.renewed });
    } else if (via === 'ticket') {
      const res = await f.ticket();
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ transportMode: 'server-only', blobBaseUrl: 'https://live.example.test' });
    } else {
      expect(await cleanupExpiredLiveRooms(f.env)).toBe(0);
    }
    expect(f.statusReply).toHaveBeenCalledTimes(1);
    expect(f.row()).toMatchObject({ status: 'active', expires_at: f.renewed });
    expect(f.closeReply).not.toHaveBeenCalled();
    expect(f.stub).not.toHaveBeenCalled();
  });

  it('keeps an unreachable room until the 15 minute deadline without extending grace', async () => {
    const f = await externalRoom();
    f.statusReply.mockImplementation(async () => new Response(null, { status: 502 }));
    f.clock.mockReturnValue(f.expires + 15 * 60_000 - 1);
    expect((await f.status()).status).toBe(503);
    expect((await f.ticket()).status).toBe(503);
    await cleanupExpiredLiveRooms(f.env);
    expect(f.row()).toMatchObject({ status: 'active', expires_at: f.expires });
    expect(f.closeReply).not.toHaveBeenCalled();
    f.clock.mockReturnValue(f.expires + 15 * 60_000);
    expect(await cleanupExpiredLiveRooms(f.env)).toBe(1);
    expect(f.closeReply).toHaveBeenCalledOnce();
  });

  it.each(['404', 'closed', 'expired'])('closes and deletes the external binding on %s during pre-refresh', async reason => {
    const f = await externalRoom();
    f.clock.mockReturnValue(f.expires - 1);
    f.statusReply.mockResolvedValueOnce(reason === '404' ? new Response(null, { status: 404 }) :
      Response.json({ closed: reason === 'closed', expiresAt: reason === 'closed' ? f.renewed : Date.now() }));
    expect(f.sqlite.prepare('SELECT backend FROM live_room_backends WHERE code=?').get(f.code)?.backend).toBe('external');
    expect(await cleanupExpiredLiveRooms(f.env)).toBe(1);
    expect(f.row()).toBeFalsy();
    expect(f.sqlite.prepare('SELECT backend FROM live_room_backends WHERE code=?').get(f.code)).toBeFalsy();
    expect(f.stub).not.toHaveBeenCalled();
  });

  it.each(['status', 'ticket'] as const)('marks closed on a definitive %s result after expiry', async route => {
    const f = await externalRoom();
    f.clock.mockReturnValue(f.expires);
    f.statusReply.mockResolvedValueOnce(route === 'status' ? Response.json({ closed: true }) : new Response(null, { status: 404 }));
    const res = await f[route]();
    if (route === 'status') expect(await res.json()).toMatchObject({ status: 'ended' });
    else expect(res.status).toBe(404);
    expect(f.row()?.status).toBe('closed');
  });

  it('never shortens a valid lease and requires a fresh expiry once it lapses', async () => {
    const f = await externalRoom();
    f.clock.mockReturnValue(f.expires - 60_000);
    f.statusReply.mockResolvedValueOnce(Response.json({ closed: false, hostConnected: false, expiresAt: f.expires - 1 }));
    expect(await (await f.status()).json()).toMatchObject({ status: 'host_reconnecting' });
    f.statusReply.mockImplementation(async () => Response.json({ closed: false, hostConnected: true }));
    await cleanupExpiredLiveRooms(f.env);
    expect(f.row()).toMatchObject({ status: 'active', expires_at: f.expires });
    f.clock.mockReturnValue(f.expires);
    expect((await f.ticket()).status).toBe(404);
    expect(f.row()?.status).toBe('closed');
  });

  it('returns 503 without an origin and retries close only on the external backend', async () => {
    const f = await externalRoom();
    delete f.env.LIVE_SERVER_ORIGIN;
    expect((await f.status()).status).toBe(503);
    expect((await f.ticket()).status).toBe(503);
    expect((await f.close()).status).toBe(202);
    expect(f.row()?.status).toBe('closing');
    expect(f.stub).not.toHaveBeenCalled();
    f.env.LIVE_SERVER_ORIGIN = 'https://live.example.test';
    await cleanupExpiredLiveRooms(f.env);
    expect(f.closeReply).toHaveBeenCalledOnce();
    expect(f.row()?.status).toBe('closed');
  });
});

describe('直播上传和房间租期的并发约束', () => {
  async function hostFixture() {
    const ctx=setupEnv();
    ctx.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,1001,'Host','user','normal')");
    const cookie='osl_session='+await createSession(ctx.db,1);
    const create=async()=>apiLiveRoomCreate(new Request('https://hitsoundbox.com/api/live/rooms',{method:'POST',headers:{cookie}}),ctx.env);
    const initial=await create();
    expect(initial.status).toBe(201);
    const {code}=await initial.json() as {code:string};
    return {...ctx,code,cookie,create};
  }

  it('pending 资源不能查重、读取或竞争最后一个配额，已提交的同批文件保留', async()=>{
    const {env,sqlite,code}=await hostFixture();
    const insert=sqlite.prepare("INSERT INTO live_blob_writes VALUES(?,?,?,?,?,?,'ready')");
    for(let i=0;i<298;i++) insert.run(code,String(i),`test-key-${i}`,1,'audio/wav',Date.now());
    let started!:()=>void,release!:()=>void;
    const start=new Promise<void>(r=>{started=r}),gate=new Promise<void>(r=>{release=r});
    const item={sha256:'a'.repeat(64),size:1,contentType:'audio/wav'};
    const pending=storeLiveBlob(env,code,item,null,async key=>{started();await gate;await env.SOUNDS.put(key,new Uint8Array(1))});
    await start;
    expect((await liveBlobInventory(env,code,[item.sha256])).existing.size).toBe(0);
    const earlyGet=await apiLiveBlobGet(new Request('https://test.invalid'),env,code,item.sha256);
    expect(earlyGet.status).toBe(404);
    await expect(storeLiveBlob(env,code,item,null,async()=>{})).rejects.toMatchObject({status:409});
    const candidates=['b','c'].map(c=>({...item,sha256:c.repeat(64)}));
    const concurrent=await Promise.allSettled(candidates.map(i=>storeLiveBlob(env,code,i,null,async key=>{await env.SOUNDS.put(key,new Uint8Array(1))})));
    expect(concurrent.map(r=>r.status).sort()).toEqual(['fulfilled','rejected']);
    release();await pending;
    expect((await liveBlobInventory(env,code,[item.sha256])).existing.get(item.sha256)).toBe(1);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM live_blob_inventory WHERE room_code=?').get(code)?.n).toBe(300);
  });

  it('最后一个可用字节只允许一个并发预留',async()=>{
    const {env,sqlite,code}=await hostFixture();
    sqlite.prepare("INSERT INTO live_blob_writes VALUES(?,?,?,?,?,?,'ready')").run(code,'base','base-key',LIVE_MAX_ROOM_BYTES-1,'audio/wav',Date.now());
    const outcomes=await Promise.allSettled(['a','b'].map(id=>storeLiveBlob(env,code,
      {sha256:id.repeat(64),size:1,contentType:'audio/wav'},null,async key=>{await env.SOUNDS.put(key,new Uint8Array(1))})));
    expect(outcomes.map(r=>r.status).sort()).toEqual(['fulfilled','rejected']);
    expect((await liveBlobInventory(env,code,[])).currentBytes).toBe(LIVE_MAX_ROOM_BYTES);
  });

  it('批量上传两份音频时，第二份失败不会丢失已成功的文件或它的配额',async()=>{
    const {env,objects,code,cookie}=await hostFixture();
    const make=async(v:number)=>{
      const bytes=new Uint8Array([v]);
      const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
      return {sha256,bytes,contentType:'audio/wav'};
    };
    const items=await Promise.all([make(1),make(2)]);
    const original=env.SOUNDS.put.bind(env.SOUNDS);
    vi.spyOn(env.SOUNDS,'put').mockImplementation(async(key,data,options)=>{
      if(data instanceof Uint8Array && data[0]===2) throw Error('simulated R2 error');
      return original(key,data,options as Exclude<typeof options,undefined>);
    });
    const body=await encodeLiveBlobBatch(items.map(i=>({...i,size:i.bytes.length,blob:new Blob([i.bytes])})));
    const r=await apiLiveBlobsBatchPut(new Request('https://live.invalid',{method:'POST',headers:{Cookie:cookie},body}),env,code);
    expect(r.status).toBe(502);
    const inventory=await liveBlobInventory(env,code,items.map(i=>i.sha256));
    expect([...inventory.existing.keys()]).toEqual([items[0].sha256]);
    expect(inventory.currentBytes).toBe(1); expect(objects.size).toBe(1);
  });

  it('R2 写完后异常只清理本次对象，回收任务也识别无账本的迟到写入',async()=>{
    const {env,objects,code}=await hostFixture();
    const item={sha256:'a'.repeat(64),size:1,contentType:'audio/wav'};
    await storeLiveBlob(env,code,item,null,async key=>{await env.SOUNDS.put(key,new Uint8Array(1))});
    await expect(storeLiveBlob(env,code,{...item,sha256:'b'.repeat(64)},null,async key=>{
      await env.SOUNDS.put(key,new Uint8Array(1)); throw Error('simulated write failure');
    })).rejects.toThrow();
    const orphan='live/'+code+'/uploads/'+crypto.randomUUID();
    await env.SOUNDS.put(orphan,new Uint8Array(1));
    await reapLiveBlobWrites(env,Date.now());
    expect(objects.size).toBe(1);expect(objects.has(orphan)).toBe(false);
    expect((await liveBlobInventory(env,code,[item.sha256])).existing.has(item.sha256)).toBe(true);
  });

  it('并发开房保持两个活跃名额，初始化失败不驱逐现有房间',async()=>{
    const ctx=await hostFixture();
    const statuses=await Promise.all([ctx.create(),ctx.create(),ctx.create()]);
    expect(statuses.map(r=>r.status)).toEqual([201,201,201]);
    const active=()=>ctx.sqlite.prepare("SELECT code FROM live_rooms WHERE status='active' ORDER BY code").all().map(r=>r.code);
    const previous=active(); expect(previous).toHaveLength(2);
    vi.spyOn(ctx.env.LIVE_ROOMS!,'get').mockImplementationOnce(()=>({fetch:async()=>new Response(null,{status:503})}) as unknown as DurableObjectStub);
    expect((await ctx.create()).status).toBe(502);expect(active()).toEqual(previous);
  });

  it.each([LIVE_ROOM_TTL_MS, 60_000])('keeps the earlier host grace or room deadline on early alarm (TTL %i)', async ttl => {
    const ctx = await hostFixture();
    const { fake } = ctx.getRoom(ctx.code);
    const meta = await fake.state.storage.get<Record<string, unknown>>('meta');
    const disconnectedAt = Date.now();
    const expiresAt = disconnectedAt + ttl;
    ctx.sqlite.prepare('UPDATE live_rooms SET expires_at=? WHERE code=?').run(expiresAt, ctx.code);
    await fake.state.storage.put('meta', { ...meta, hostDisconnectedAt: disconnectedAt });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(disconnectedAt + 30_000);
    try {
      await new LiveRoomDO(fake.state, ctx.env).alarm();
      expect(fake.getAlarm()).toBe(Math.min(expiresAt, disconnectedAt + LIVE_HOST_GRACE_MS));
    } finally { clock.mockRestore(); }
  });

  it('上传延长 D1 与 DO 租期，旧闹钟不会关掉仍有效房间；签票不产生游离令牌',async()=>{
    const ctx=await hostFixture(), {room,fake}=ctx.getRoom(ctx.code);
    const now=Date.now(), clock=vi.spyOn(Date,'now');
    try {
      const before=await fake.state.storage.get<Record<string,unknown>>('meta');
      const tickets=()=>room.fetch(new Request('https://live.internal/internal/ticket',{method:'POST',body:JSON.stringify({userId:1,osuId:1001,username:'Host'})}));
      for(let i=0;i<8;i++) expect((await tickets()).status).toBe(200);
      expect(Object.keys((await fake.state.storage.get<Record<string,string>>('tokens'))??{})).toHaveLength(1);
      clock.mockReturnValue(now+10*60_000);
      await tickets();
      expect(Object.keys((await fake.state.storage.get<Record<string,string>>('tokens'))??{})).toHaveLength(0);
      // Represent a connected host so its separate disconnect-grace timer does not fire.
      await fake.state.storage.put('meta',{...before,hostDisconnectedAt:null});
      const resumed=new LiveRoomDO(fake.state,ctx.env);
      const item={sha256:'a'.repeat(64),size:1,contentType:'audio/wav'};
      await storeLiveBlob(ctx.env,ctx.code,item,null,async key=>{await ctx.env.SOUNDS.put(key,new Uint8Array(1))});
      const expires=Number(ctx.sqlite.prepare('SELECT expires_at FROM live_rooms WHERE code=?').get(ctx.code)?.expires_at);
      expect(expires).toBe(now+10*60_000+LIVE_ROOM_TTL_MS);
      // Simulate hibernation with an old local expiry after the D1 renewal was committed.
      await fake.state.storage.put('meta',{...before,hostDisconnectedAt:null});
      clock.mockReturnValue(now+LIVE_ROOM_TTL_MS+1);
      await resumed.alarm();
      expect((await fake.state.storage.get<{closed:boolean,expiresAt:number}>('meta'))?.expiresAt).toBe(expires);
      expect(fake.getAlarm()).toBe(expires);
      const socket=new FakeSocket();
      socket.serializeAttachment({clientId:before?.hostClientId,generation:before?.generation,isHost:true,userId:1,sessionHash:await hashSessionToken(ctx.cookie.split('=')[1])});
      fake.sockets.add(socket);
      await resumed.webSocketMessage(socket as unknown as WebSocket,JSON.stringify({type:'ping'}));
      expect(Number(ctx.sqlite.prepare('SELECT expires_at FROM live_rooms WHERE code=?').get(ctx.code)?.expires_at)).toBe(Date.now()+LIVE_ROOM_TTL_MS);
      expect(fake.getAlarm()).toBe(Date.now()+LIVE_ROOM_TTL_MS);
    } finally {clock.mockRestore();}
  });
});
describe('直播切谱、权限与跨存储状态回归', () => {
  async function openRoom() {
    const ctx = setupEnv();
    ctx.sqlite.exec("INSERT INTO users(id,osu_id,username) VALUES(1,101,'Host'),(2,102,'Editor')");
    const cookieFor = async (id: number) => 'osl_session='+await createSession(ctx.db,id);
    const hostCookie = await cookieFor(1), editorCookie = await cookieFor(2);
    const rooms = 'https://example.test/api/live/rooms';
    const created = await apiLiveRoomCreate(new Request(rooms, {method:'POST',headers:{cookie:hostCookie}}),ctx.env);
    expect(created.status).toBe(201);
    const {code,wsUrl,editToken} = await created.json() as {code:string;wsUrl:string;editToken:string};
    const {room,fake} = ctx.getRoom(code);
    const pairs: FakeSocket[] = [];
    vi.stubGlobal('WebSocketPair',class {0=new FakeSocket(); 1=new FakeSocket(); constructor(){pairs.push(this[1]);}});
    const OrigResponse=Response;
    vi.stubGlobal('Response',class extends OrigResponse {
      constructor(body?:BodyInit|null,init?:ResponseInit) {super(body,init?.status===101?{...init,status:200}:init);}
    });
    const issue=async(cookie:string) => {
      const res=await apiLiveRoomTicket(new Request(rooms+'/'+code+'/ticket',{method:'POST',headers:{cookie}}),ctx.env,code);
      expect(res.status).toBe(200);
      return ((await res.json()) as {wsUrl:string}).wsUrl;
    };
    const redeem=(url:string) => room.fetch(new Request('https://room/ws'+new URL(url).search,{headers:{Upgrade:'websocket'}}));
    const connect = async (url: string, capabilities = '&proto=2&patchOps=1') => {
      expect((await redeem(url + capabilities)).status).toBe(200);
      return pairs.at(-1)!;
    };
    const verify=(token:string) => room.fetch(new Request('https://room/internal/verify-edit-token',{method:'POST',body:JSON.stringify({token})}));
    const message=(ws:FakeSocket,value:unknown,instance=room) => instance.webSocketMessage(ws as unknown as WebSocket,JSON.stringify(value));
    const snapshot=(mapId:string)=>({type:'map-snapshot',snapshot:{mapId,rev:1,beatmap:createEmptyBeatmapData(),formatVersion:14,sampleMap:{},assets:{audio:null,background:null,embeddedSamples:{}}}});
    const op=(mapId:string,n:number)=>({type:'op',opId:'mark',mapId,op:{kind:'patch-bookmarks', add:[n]}});
    return {...ctx,room,fake,code,hostCookie,editorCookie,cookieFor,hostUrl:wsUrl,editToken,issue,redeem,connect,verify,message,snapshot,op};
  }

  it('B-P1-10 routes LiveRtcMesh ICE through the DO to a receiving mesh', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const viewer = await f.connect(await f.issue(f.editorCookie));
    const hostId = (host.attachment as LiveParticipant).clientId;
    const viewerId = (viewer.attachment as LiveParticipant).clientId;
    const peers: Peer[] = [];
    class Peer {
      constructor() { peers.push(this); }
      onicecandidate!: (event: { candidate: RTCIceCandidateInit }) => void;
      createDataChannel = () => ({ close: vi.fn() });
      createOffer = async () => ({ sdp: 'offer' });
      createAnswer = async () => ({ sdp: 'answer' });
      setLocalDescription = vi.fn();
      setRemoteDescription = vi.fn();
      addIceCandidate = vi.fn(async () => {});
      close = vi.fn();
    }
    vi.stubGlobal('RTCPeerConnection', Peer);
    const callbacks = { onMessage: vi.fn(), onPeerStateChange: vi.fn() };
    const receiver = new LiveRtcMesh({ ...callbacks, isHost: false, selfClientId: viewerId, sendSignal: vi.fn() });
    const route = async (to: string, signal: LiveRtcSignal) => {
      const before = viewer.sent.length;
      await f.message(host, { type: 'rtc-signal', to, signal });
      const msg = viewer.sent[before];
      if (msg?.type === 'rtc-signal') receiver.handleSignal(msg.from, msg.signal);
    };
    const sender = new LiveRtcMesh({ ...callbacks, isHost: true, selfClientId: hostId, sendSignal: route });
    sender.connectToViewer(viewerId);
    await vi.waitFor(() => expect(peers).toHaveLength(2));
    const candidate = { candidate: 'candidate:1 1 udp 1 192.0.2.1 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 };
    const legacy = { ...candidate, usernameFragment: 'ufrag' };
    await route(viewerId, { kind: 'ice', candidate: legacy });
    expect(peers[1].addIceCandidate).toHaveBeenLastCalledWith(legacy);
    peers[0].onicecandidate({ candidate });
    await vi.waitFor(() => expect(peers[1].addIceCandidate).toHaveBeenCalledWith(candidate));
    sender.dispose();
    receiver.dispose();
  });

  it('B-P1-10 checks both ICE representations at their wire limits', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const viewer = await f.connect(await f.issue(f.editorCookie));
    const to = (viewer.attachment as LiveParticipant).clientId;
    const send = (data: object) => f.message(host, { type: 'rtc-signal', to, signal: { kind: 'ice', ...data } });
    viewer.sent.length = 0;
    for (const invalid of [
      { candidate: 'c'.repeat(4097) }, { candidate: 'c', sdpMid: 'x'.repeat(129) }, { candidate: 'c', sdpMid: 1 },
      ...[-1, 1.5, 65, '1'].map(sdpMLineIndex => ({ candidate: 'c', sdpMLineIndex })),
      { candidate: [] }, { candidate: {} }, { candidate: { candidate: 1 } }, { candidate: { candidate: 'x'.repeat(8192) } },
    ]) await send(invalid);
    expect(viewer.sent).toHaveLength(0);
    await send({ candidate: 'c'.repeat(4096), sdpMid: 'x'.repeat(128), sdpMLineIndex: 64 });
    await send({ candidate: 'c', sdpMid: null, sdpMLineIndex: null });
    await send({ candidate: 'c' });
    expect(viewer.sent).toHaveLength(3);
  });

  it('B-P1-08 serializes host replacement and consumes each ticket only once', async () => {
    const f = await openRoom();
    const second = await f.issue(f.hostCookie);
    const results = await Promise.all([f.redeem(f.hostUrl), f.redeem(second), f.redeem(second)]);
    expect(results.map(r => r.status)).toEqual([200, 200, 401]);
    const [first, last] = [...f.fake.sockets];
    expect(first.attachment).toMatchObject({ replaced: true });
    expect(first.closeCode).toBe(4001);
    expect(f.fake.state.getWebSockets()).toEqual([last]);
    const meta = await f.fake.state.storage.get<{ hostClientId: string }>('meta');
    expect(last.attachment).toMatchObject({ clientId: meta!.hostClientId, isHost: true });
  });

  it('B-P1-08 counts sockets again after map recovery', async () => {
    const f = await openRoom();
    const url = await f.issue(f.editorCookie);
    const room = f.room as unknown as { loadMap(): Promise<null> };
    vi.spyOn(room, 'loadMap').mockImplementationOnce(async () => {
      for (let i = 0; i < LIVE_MAX_PARTICIPANTS; i++) {
        const ws = new FakeSocket();
        ws.serializeAttachment({ clientId: 'guest' + i, isGuest: true, userId: null });
        f.fake.sockets.add(ws);
      }
      return null;
    });
    expect((await f.redeem(url)).status).toBe(409);
  });

  it('B-P1-08 replaces a host visible only after lease renewal', async () => {
    const f = await openRoom();
    const old = new FakeSocket();
    const room = f.room as unknown as { syncLease(): Promise<boolean> };
    vi.spyOn(room, 'syncLease').mockImplementationOnce(async () => {
      old.serializeAttachment({ clientId: 'old', isHost: true, userId: 1 });
      f.fake.sockets.add(old);
      return true;
    });
    const host = await f.connect(f.hostUrl);
    expect(old.closeCode).toBe(4001);
    expect(f.fake.state.getWebSockets()).toEqual([host]);
  });

  it('B-P1-08 releases the admission queue after a failed recovery', async () => {
    const f = await openRoom();
    const next = await f.issue(f.hostCookie);
    const room = f.room as unknown as { loadMap(): Promise<null> };
    vi.spyOn(room, 'loadMap').mockRejectedValueOnce(new Error('recovery'));
    const [failed, accepted] = await Promise.allSettled([f.redeem(f.hostUrl), f.redeem(next)]);
    expect(failed).toMatchObject({ status: 'rejected', reason: new Error('recovery') });
    expect(accepted).toMatchObject({ status: 'fulfilled', value: { status: 200 } });
  });

  async function relayFixture() {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const author = await f.connect(await f.issue(f.editorCookie));
    f.sqlite.exec("INSERT INTO users(id,osu_id,username) VALUES(3,103,'Observer')");
    const observer = await f.connect(await f.issue(await f.cookieFor(3)));
    const { clientId: from, color } = author.attachment as LiveParticipant;
    const relay = (payload: object) => f.message(host, { type: 'ephemeral', payload: { from, ...payload } });
    const messages = (ws: FakeSocket) => ws.sent.filter(m => m.type === 'ephemeral').map(m => m.payload);
    return { ...f, host, author, observer, from, color, relay, messages };
  }

  it('B-P1-11 attributes presence to the viewer without echo or host mutations', async () => {
    const { host, author, observer, from, relay, messages } = await relayFixture();
    const before = structuredClone(host.attachment);
    const presence = { kind: 'presence', timeMs: 45, isPlaying: true, rate: 1.5, difficultyId: 'easy' };
    await relay(presence);
    expect(host.attachment).toEqual(before);
    expect(author.attachment).toMatchObject({ timeMs: 45, isPlaying: true, rate: 1.5, difficultyId: 'easy' });
    expect(messages(observer)).toMatchObject([{ ...presence, from }]);
    expect([...messages(author), ...messages(host)]).toEqual([]);
  });

  it('B-P1-11 drops unknown and replaced relay authors', async () => {
    const { author, observer, relay, messages } = await relayFixture();
    await relay({ kind: 'presence', from: 'missing' });
    author.serializeAttachment({ ...author.attachment as object, replaced: true });
    await relay({ kind: 'presence' });
    expect(messages(observer)).toEqual([]);
  });

  it('B-P1-11 enforces viewer draw and editor grants and stamps the author color', async () => {
    const { message, host, author, observer, from, color, relay, messages } = await relayFixture();
    const brush = { kind: 'brush', strokeId: 's', phase: 'move', timeMs: 15, points: [[1, 2]], color: 'fake' };
    const preview = { kind: 'preview', mapId: 'm', objects: null };
    await message(host, { type: 'set-permissions', allowViewerDraw: false, allowAllEdit: false });
    await relay(brush);
    await relay(preview);
    expect(messages(observer)).toEqual([]);
    await message(host, { type: 'set-permissions', allowViewerDraw: true, targetClientId: from, canEdit: true });
    await relay(brush);
    await relay(preview);
    expect(messages(observer)).toEqual([{ ...brush, from, color }, { ...preview, from }]);
    expect([...messages(author), ...messages(host)]).toEqual([]);
  });

  it('B-P1-11 does not escalate a suspended viewer through a host relay', async () => {
    const { sqlite, message, host, observer, relay, messages } = await relayFixture();
    sqlite.exec("UPDATE users SET status='suspended' WHERE id=2");
    await message(host, { type: 'set-permissions', allowViewerDraw: true, allowAllEdit: true });
    await relay({ kind: 'preview', mapId: 'm', objects: null });
    await relay({ kind: 'brush', strokeId: 's', phase: 'end', timeMs: 15, points: [] });
    await relay({ kind: 'presence', timeMs: 42 });
    expect(messages(observer).map(m => m.kind)).toEqual(['presence']);
  });

  it('B-P1-11 checks the viewer is still online after loading preview grants', async () => {
    const { room, author, observer, from, relay, messages } = await relayFixture();
    const state = room as unknown as { loadEditors(): Promise<Set<string>> };
    vi.spyOn(state, 'loadEditors').mockImplementationOnce(async () => {
      author.close();
      return new Set([from]);
    });
    await relay({ kind: 'preview', mapId: 'm', objects: null });
    expect(messages(observer)).toEqual([]);
  });

  it('B-P1-08 checks capacity after issuing an editor token and revokes it on rejection', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    await f.message(host, { type: 'set-permissions', allowAllEdit: true });
    const url = await f.issue(f.editorCookie);
    const room = f.room as unknown as { issueEditTokenForClient(id: string): Promise<string> };
    const issue = room.issueEditTokenForClient.bind(room);
    const before = await f.fake.state.storage.get('tokens');
    vi.spyOn(room, 'issueEditTokenForClient').mockImplementationOnce(async id => {
      const token = await issue(id);
      for (let i = 1; i < LIVE_MAX_PARTICIPANTS; i++) {
        const ws = new FakeSocket();
        ws.serializeAttachment({ clientId: 'guest' + i, isGuest: true, userId: null });
        f.fake.sockets.add(ws);
      }
      return token;
    });
    expect((await f.redeem(url)).status).toBe(409);
    expect(await f.fake.state.storage.get('tokens')).toEqual(before);
  });

  it.each([false, true])('presence 等待期间保留并发改名、降权和顶号 replaced=%s', async replaced => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const viewer = await f.connect(await f.issue(f.editorCookie));
    const pending = f.message(host, { type: 'ephemeral', payload: { kind: 'presence', timeMs: 42 } });
    host.serializeAttachment({ ...host.attachment as object, username: 'changed', canEdit: false, replaced });
    await pending;
    expect(host.attachment).toMatchObject({ username: 'changed', canEdit: false, replaced, timeMs: replaced ? 0 : 42 });
    expect(viewer.sent.some(m => m.type === 'ephemeral')).toBe(!replaced);
  });

  it('caps the host disconnect alarm at room expiry with 30 seconds left', async () => {
    const f = await openRoom();
    const host = await f.connect(f.hostUrl);
    const meta = await f.fake.state.storage.get<{ expiresAt: number }>('meta');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(meta!.expiresAt - 30_000);
    const setAlarm = vi.spyOn(f.fake.state.storage, 'setAlarm');
    try {
      host.close();
      await f.room.webSocketClose(host as unknown as WebSocket);
      expect(setAlarm).toHaveBeenLastCalledWith(meta!.expiresAt);
    } finally {
      setAlarm.mockRestore();
      clock.mockRestore();
    }
  });

  it('主播续租失败不发布未连接的 hostClientId', async () => {
    const f = await openRoom();
    await f.connect(f.hostUrl);
    const url = await f.issue(f.hostCookie);
    const before = await f.fake.state.storage.get('meta');
    const room = f.room as unknown as { syncLease: () => Promise<boolean>; metaCache?: unknown };
    vi.spyOn(room, 'syncLease').mockResolvedValueOnce(false);
    expect((await f.redeem(url)).status).toBe(404);
    expect(await f.fake.state.storage.get('meta')).toEqual(before);
    expect(room.metaCache).toBeUndefined();
  });

  const sample = { filename: 'x.wav', sha256: 'a'.repeat(64), size: 1 };
  const samples = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + '.wav', sample]));

  const timingOp = (count: number) => ({
    kind: 'patch-timing-points',
    patch: { add: Array.from({ length: count }, (_, time) => ({
      id: 't' + time, time, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 80, uninherited: true, effects: 0,
    })) },
  });

  it.each(['', '&proto=2', '&patchOps=1', '&proto=1&patchOps=1'])('sends committed snapshots to viewers without negotiated patches (%s)', async flags => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const viewer = await f.connect(await f.issue(f.editorCookie) + '&fullTiming=1&libraryPipe=1', flags);
    const snapshot = f.snapshot('map');
    snapshot.snapshot.beatmap.hitObjects = [createCircle({ id: 'c', x: 0, y: 0, time: 0 })];
    await f.message(host, snapshot);
    const resumed = new LiveRoomDO(f.fake.state, f.env);
    let rev = 1;
    for (const op of [
      { kind: 'batch', ops: [{ kind: 'batch', ops: [f.op('map', 10).op] }] },
      { kind: 'patch-objects', patches: [{ id: 'c', x: 33 }] },
      timingOp(2),
      { kind: 'set-sample-file', key: 'normal-hitnormal', source: null, unmounted: false },
    ]) {
      await f.message(host, { ...f.op('map', 1), op }, resumed);
      expect(host.sent.at(-1)).toMatchObject({ type: 'op', rev: ++rev });
      expect(viewer.sent.at(-1)).toMatchObject({ type: 'map-snapshot', snapshot: { rev, beatmap: { editor: { bookmarks: [10] } } } });
    }
    await f.message(host, { ...f.op('map', 1), op: { kind: 'remove-objects', ids: ['c'] } }, resumed);
    expect(viewer.sent.at(-1)).toMatchObject({ type: 'op', rev: rev + 1 });
  });

  it.each([false, true])('does not commit a patch that the legacy host cannot apply (grace=%s)', async grace => {
    const f = await openRoom(), host = await f.connect(f.hostUrl, '&fullTiming=1&libraryPipe=1');
    const editor = await f.connect(await f.issue(f.editorCookie));
    await f.message(host, { type: 'set-permissions', allowAllEdit: true });
    await f.message(host, f.snapshot('map'));
    if (grace) {
      host.close();
      await f.room.webSocketClose(host as unknown as WebSocket);
    }
    const resumed = new LiveRoomDO(f.fake.state, f.env);
    await f.message(editor, f.op('map', 12), resumed);
    expect(editor.sent.at(-1)).toMatchObject({ type: 'error', opId: 'mark',
      message: expect.stringContaining('主播客户端版本较旧'), authoritativeMap: { rev: 1 } });
    expect((await resumed['loadMap']())?.rev).toBe(1);
  });

  it('keeps unanchored volume changes and restored slider nodes across commit and hibernation', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const snapshot = f.snapshot('map');
    const rows = [20, 40, 90].map((volume, i) => ({ ...timingOp(1).patch.add[0], sampleSet: 'normal' as const,
      id: 'abc'[i], volume, uninherited: false, beatLength: -100 }));
    snapshot.snapshot.beatmap.timingPoints = rows;
    snapshot.snapshot.beatmap.hitObjects = [createSlider({ id: 's', x: 1, y: 2, time: 120, spanCount: 3, pixelLength: 100 })];
    await f.message(host, snapshot);
    await f.message(host, { ...f.op('map', 1), op: { kind: 'patch-timing-points', patch: { remove: ['a'] } } });
    const raw = { hitSample: '0:0:0:0:', edgeSounds: '0|0', edgeSets: '0:0|0:0' };
    await f.message(host, { ...f.op('map', 2), op: { kind: 'batch', ops: [
      { kind: 'patch-timing-points', patch: { update: [{ id: 'b', after: { ...rows[1], volume: 72 } }] } },
      { kind: 'patch-objects', patches: [{ id: 's', spanCount: 1, raw: JSON.stringify(raw) }] },
    ] } });
    expect(host.sent.at(-1)).toMatchObject({ type: 'op', rev: 3 });
    for (const room of [f.room, new LiveRoomDO(f.fake.state, f.env)]) {
      const map = (await room['loadMap']())!.beatmap;
      expect(map.timingPoints.map(p => p.volume)).toEqual([72, 90]);
      expect(map.hitObjects[0].raw).toEqual(raw);
    }
  });

  it('restores inherited NaN on snapshot, patch add/update and cold replay', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const frame = f.snapshot('map');
    const green = { ...timingOp(1).patch.add[0], sampleSet: 'normal' as const, uninherited: false, beatLength: NaN };
    frame.snapshot.beatmap.timingPoints = [green, { ...green, id: 'b', time: 10, beatLength: -100 }];
    await f.message(host, frame);
    expect((await f.room['loadMap']())?.beatmap.timingPoints[0].beatLength).toBeNaN();
    // Simulate a JSON-backed checkpoint, including the null sentinel in the base row.
    await f.fake.state.storage.put('map', JSON.parse(JSON.stringify(frame.snapshot)));
    await f.message(host, { ...f.op('map', 1), op: { kind: 'patch-timing-points', patch: {
      add: [{ ...green, id: 'c', time: 20 }],
      update: [{ id: 'b', after: { ...green, id: 'b', time: 10 } }],
    } } });
    expect(host.sent.at(-1)).toMatchObject({ type: 'op', rev: 2, op: { patch: {
      add: [{ beatLength: null }], update: [{ after: { beatLength: null } }],
    } } });
    for (const room of [f.room, new LiveRoomDO(f.fake.state, f.env)]) {
      const rows = (await room['loadMap']())!.beatmap.timingPoints;
      expect(rows.map(row => row.id)).toEqual(['t0', 'b', 'c']);
      for (const row of rows) expect(row.beatLength).toBeNaN();
    }
  });

  it('rejects red NaN serialized as null in a cold checkpoint', async () => {
    const f = await openRoom();
    const { snapshot } = f.snapshot('bad');
    snapshot.rev = 1;
    snapshot.beatmap.timingPoints = [{ ...timingOp(1).patch.add[0], sampleSet: 'normal', uninherited: true, beatLength: NaN }];
    await f.fake.state.storage.put('map', JSON.parse(JSON.stringify(snapshot)));
    const cold = new LiveRoomDO(f.fake.state, f.env);
    await expect(cold['loadMap']()).rejects.toThrow('直播基础快照格式损坏');
  });

  it('rejects red NaN sent as JSON null in snapshots and patches', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const frame = f.snapshot('bad');
    const red = { ...timingOp(1).patch.add[0], sampleSet: 'normal' as const, beatLength: NaN };
    frame.snapshot.beatmap.timingPoints = [red];
    await f.message(host, frame);
    expect(host.sent.at(-1)).toMatchObject({ type: 'error', snapshotMapId: 'bad' });
    await f.message(host, f.snapshot('map'));
    await f.message(host, { ...f.op('map', 1), op: { kind: 'patch-timing-points', patch: { add: [red] } } });
    expect(host.sent.at(-1)).toMatchObject({ type: 'error', opId: 'mark' });
    expect((await f.room['loadMap']())?.rev).toBe(1);
  });

  it('applies timing slots identically on commit and hibernated replay', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const snapshot = f.snapshot('map');
    const row = { ...timingOp(1).patch.add[0], sampleSet: 'normal' as const };
    snapshot.snapshot.beatmap.timingPoints = [{ ...row, id: 'winner' }, { ...row, time: 30, id: 'moved' }];
    await f.message(host, snapshot);
    await f.message(host, { ...f.op('map', 1), op: { kind: 'patch-timing-points', patch: {
      add: [{ ...row, id: 'restored', slot: 0 }],
      update: [{ id: 'moved', after: { ...row, id: 'moved' }, slot: 1 }],
    } } });
    expect(host.sent.at(-1)).toMatchObject({ type: 'op', rev: 2 });
    for (const room of [f.room, new LiveRoomDO(f.fake.state, f.env)]) {
      const rows = (await room['loadMap']())!.beatmap.timingPoints;
      expect(rows.map(r => r.id)).toEqual(['restored', 'moved', 'winner']);
      expect(rows.every(r => !('slot' in r))).toBe(true);
    }
  });

  it('marks v2 rooms, normalizes snapshot ids and rejects legacy or malformed patches atomically', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    expect(await f.fake.state.storage.get('meta')).toMatchObject({ protocolVersion: 2 });
    const snap = f.snapshot('v2');
    const row = { time: 0, beatLength: 500, meter: 4, sampleSet: 'normal' as const, sampleIndex: 0, volume: 70, uninherited: true, effects: 0 };
    snap.snapshot.beatmap.timingPoints = [row, { ...row }];
    snap.snapshot.beatmap.hitObjects = [createCircle({ id: 'c', time: 10, x: 2, y: 3 })];
    await f.message(host, snap);
    const base = await f.room['loadMap']();
    const rows = base!.beatmap.timingPoints;
    expect(new Set(rows.map(r => r.id)).size).toBe(2);
    const id = rows[0].id!;
    for (const op of [
      { kind: 'update-objects', objects: [] },
      { kind: 'patch-objects', patches: [{ id: 'c', x: 5, extra: true }] },
      { kind: 'patch-timing-points', patch: { update: [{ id, after: rows[1] }] } },
    ]) {
      await f.message(host, { ...f.op('v2', 1), op });
      expect(host.sent.at(-1)).toMatchObject({ type: 'error', authoritativeMap: { rev: 1 } });
    }
    await f.message(host, { ...f.op('v2', 1), op: { kind: 'batch', ops: [
      { kind: 'patch-objects', patches: [{ id: 'c', x: 99 }] },
      { kind: 'patch-timing-points', patch: { update: [{ id, after: { ...rows[0], volume: 88 } }] } },
    ] } });
    expect(base!.beatmap.hitObjects[0].x).toBe(2);
    expect(rows[0].volume).toBe(70);
    expect(await f.room['loadMap']()).toMatchObject({ rev: 2, beatmap: {
      hitObjects: [{ id: 'c', x: 99, y: 3 }], timingPoints: [{ id, volume: 88 }, rows[1]],
    } });
  });

  it('accepts snapshot-sized timing changes and sends old viewers a readable snapshot', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const viewer = await f.connect(await f.issue(f.editorCookie));
    await f.message(host, f.snapshot('map'));
    const op = { kind: 'batch', ops: [timingOp(10_000)] };
    await f.message(host, { ...f.op('map', 1), op });
    expect(host.sent.at(-1)?.type).toBe('op');
    const last = viewer.sent.at(-1);
    expect(last?.type === 'map-snapshot' && last.snapshot.beatmap.timingPoints.length).toBe(10_000);
    const saved = await f.fake.state.storage.get<LiveMapSnapshot>('map');
    expect(saved?.rev).toBe(2);
    expect(saved?.beatmap.timingPoints).toHaveLength(10_000);
  });

  it('rejects an over-budget resulting map, invalid count and oversized plain op with authoritative state', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const snap = f.snapshot('map');
    snap.snapshot.beatmap.metadata.title = '谱'.repeat(235_000);
    await f.message(host, snap);
    const overBudget = timingOp(9500);
    expect(new TextEncoder().encode(JSON.stringify([snap.snapshot, overBudget.patch.add])).length).toBeGreaterThan(LIVE_MAX_SNAPSHOT_BYTES);
    for (const op of [overBudget, timingOp(10_001), { kind: 'set-metadata', metadata: { title: '谱'.repeat(180_000) } }]) {
      await f.message(host, { ...f.op('map', 1), op });
      const reply = host.sent.at(-1);
      expect.soft(reply?.type === 'error' && reply.opId === 'mark' && reply.authoritativeMap?.rev).toBe(1);
    }
    expect((await f.fake.state.storage.get<LiveMapSnapshot>('map'))?.rev).toBe(1);
  });

  it('logs a small op without cloning or serializing the whole map, and commits only after storage', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    await f.message(host, f.snapshot('map'));
    const map = await f.room['loadMap']();
    const storage = f.fake.state.storage;
    const put = storage.put.bind(storage);
    vi.spyOn(storage, 'put').mockImplementationOnce(async (key: string | Record<string, unknown>, value?: unknown) => {
      expect(map?.rev).toBe(1);
      expect(map?.beatmap.editor.bookmarks).toEqual([]);
      if (typeof key === 'string') await put(key, value);
      else await put(key);
    });
    const clone = vi.spyOn(globalThis, 'structuredClone');
    const stringify = vi.spyOn(JSON, 'stringify');
    try {
      await f.message(host, f.op('map', 42));
      expect(clone.mock.calls.some(([value]) => value === map)).toBe(false);
      expect(stringify.mock.calls.some(([value]) => value && typeof value === 'object' && 'beatmap' in value)).toBe(false);
    } finally {
      clone.mockRestore();
      stringify.mockRestore();
    }
    expect(await f.room['loadMap']()).toMatchObject({ rev: 2, beatmap: { editor: { bookmarks: [42] } } });
  });

  it('accepts composite file ops, projects pipe keys and rejects nesting without advancing rev', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl + '&libraryPipe=1');
    const viewer = await f.connect(await f.issue(f.editorCookie) + '&fullTiming=1');
    await f.message(host, f.snapshot('map'));
    const source = { kind: 'composite', layers: [
      { kind: 'default', bank: 'soft', name: 'hitclap' }, { kind: 'library', entryKey: '/sounds|kick.wav' },
    ] };
    const op = { kind: 'set-sample-file', key: 'kick', source };
    await f.message(host, { ...f.op('map', 1), op });
    expect(host.sent.at(-1)).toMatchObject({ type: 'op', rev: 2, op });
    expect(viewer.sent.at(-1)).toMatchObject({ type: 'map-snapshot', snapshot: { rev: 2, beatmap: { sampleFiles: { kick: source } } } });
    await f.message(host, { ...f.op('map', 2), op: { ...op, source: { ...source, layers: [source, source] } } });
    expect(await f.room['loadMap']()).toMatchObject({ rev: 2, beatmap: { sampleFiles: { kick: source } } });
  });

  function pipeBinding(nested: boolean): LiveAtomicOp {
    const source = { kind: 'library' as const, entryKey: '/sounds|kick.wav' };
    if (!nested) return { kind: 'set-sample-file', key: 'kick', source };
    const circle = createCircle({ id: 'c', x: 10, y: 20, time: 100 });
    circle.hitSample.sampleRef = source;
    return { kind: 'batch', ops: [{ kind: 'patch-bookmarks', add: [15] },
      { kind: 'batch', ops: [{ kind: 'add-objects', objects: [circle] }] }] };
  }

  it.each([false, true])('sends a projected snapshot to timing-capable legacy viewers for pipe keys (nested=%s)', async nested => {
    const f = await openRoom(), host = await f.connect(f.hostUrl + '&libraryPipe=1');
    const viewer = await f.connect(await f.issue(f.editorCookie) + '&fullTiming=1');
    const snap = f.snapshot('map');
    await f.message(host, snap);
    const op = pipeBinding(nested);
    await f.message(host, { ...f.op('map', 1), op });
    expect(host.sent.at(-1)).toMatchObject({ type: 'op', op, rev: 2 });
    applyLiveOpToData(snap.snapshot.beatmap, snap.snapshot.assets, op);
    expect(viewer.sent.at(-1)).toEqual({ type: 'map-snapshot', snapshot: { ...snap.snapshot, rev: 2 } });
    await f.message(host, f.op('map', 2));
    expect(viewer.sent.at(-1)).toMatchObject({ type: 'op', rev: 3 });
  });

  it.each([0, 2])('serializes each compatibility frame once for %i legacy viewers', async legacyCount => {
    const f = await openRoom(), host = await f.connect(f.hostUrl + '&libraryPipe=1');
    await f.message(host, f.snapshot('map'));
    const peers = Array.from({ length: 2 + legacyCount }, (_, i) => {
      const peer = new FakeSocket();
      peer.serializeAttachment({ clientId: 'viewer-' + i, userId: null, isGuest: true, isHost: false, libraryPipe: i < 2 });
      f.fake.sockets.add(peer);
      return peer;
    });
    const stringify = vi.spyOn(JSON, 'stringify');
    try {
      await f.message(host, { ...f.op('map', 1), op: pipeBinding(false) });
      const frames = stringify.mock.calls.map(([value]) => value);
      expect.soft(frames.filter(v => v?.type === 'op' && v.rev === 2)).toHaveLength(1);
      expect.soft(frames.filter(v => v?.type === 'map-snapshot')).toHaveLength(legacyCount ? 1 : 0);
    } finally {
      stringify.mockRestore();
    }
    for (const [i, peer] of peers.entries()) {
      expect(peer.sent).toMatchObject([i < 2 ? { type: 'op', rev: 2 } : { type: 'map-snapshot', snapshot: { rev: 2 } }]);
    }
  });

  it.each([false, true])('preserves a racing editor binding on fill-only host publish (mirror only=%s)', async mirrorOnly => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const editor = await f.connect(await f.issue(f.editorCookie));
    await f.message(host, { type: 'set-permissions', allowAllEdit: true });
    await f.message(host, f.snapshot('map'));
    const newer = { ...sample, filename: 'X.WAV', sha256: 'b'.repeat(64) };
    const extra = { ...sample, filename: 'new.wav' };
    const op = { kind: 'set-sample-file', key: 'kick', source: { kind: 'embedded', filename: newer.filename }, asset: newer };
    const publish = { type: 'assets-updated', mapId: 'map', fillMissingSamples: true, assets: {
      embeddedSamples: { ...(!mirrorOnly && { 'X.WAV': sample }), 'new.wav': extra },
      mirrorSetId: 42, mirrorHashes: { 'sample:X.WAV': sample.sha256, 'sample:new.wav': extra.sha256, audio: sample.sha256 },
    } };
    await Promise.all([f.message(editor, { ...f.op('map', 1), op }), f.message(host, publish)]);
    const saved = await f.fake.state.storage.get<LiveMapSnapshot>('map');
    expect(saved?.rev).toBe(2);
    expect.soft(saved?.assets.embeddedSamples).toEqual({ 'x.wav': newer, 'new.wav': extra });
    expect.soft(saved?.assets.mirrorHashes).toEqual({ 'sample:new.wav': extra.sha256, audio: sample.sha256 });
    for (const peer of [host, editor]) {
      expect(peer.sent.at(-1)).toEqual({ type: 'assets-updated', mapId: 'map', assets: saved?.assets });
    }
  });

  it('resyncs a legacy editor that sent a pipe key it cannot parse on echo', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl + '&libraryPipe=1');
    const viewer = await f.connect(await f.issue(f.editorCookie));
    await f.message(host, { type: 'set-permissions', allowAllEdit: true });
    await f.message(host, f.snapshot('map'));
    const op = pipeBinding(false);
    await f.message(viewer, { ...f.op('map', 1), op });
    expect(host.sent.at(-1)).toMatchObject({ type: 'op', op, rev: 2 });
    expect(viewer.sent.at(-1)).toMatchObject({ type: 'map-snapshot', snapshot: { rev: 2,
      beatmap: { sampleFiles: { kick: { kind: 'library', entryKey: '/sounds|kick.wav' } } } } });
  });

  it.each([false, true])('rejects pipe edits before commit for a legacy host (nested=%s)', async nested => {
    const f = await openRoom(), host = await f.connect(f.hostUrl + '&fullTiming=1');
    const viewer = await f.connect(await f.issue(f.editorCookie) + '&libraryPipe=1');
    await f.message(host, { type: 'set-permissions', allowAllEdit: true });
    await f.message(host, f.snapshot('map'));
    const count = host.sent.length;
    await f.message(viewer, { ...f.op('map', 1), op: pipeBinding(nested) });
    expect(viewer.sent.at(-1)).toMatchObject({ type: 'error', opId: 'mark',
      message: '主播客户端版本较旧，暂不支持同步该音效库绑定', authoritativeMap: { rev: 1 } });
    expect(host.sent).toHaveLength(count);
    expect((await f.room['loadMap']())?.rev).toBe(1);
  });

  it.each([false, true])('respects host capabilities during reconnect grace after hibernation (modern=%s)', async modern => {
    const f = await openRoom();
    const flags = '&fullTiming=1&libraryPipe=1';
    const host = await f.connect(f.hostUrl + (modern ? flags : ''));
    const editor = await f.connect(await f.issue(f.editorCookie) + flags);
    await f.message(host, { type: 'set-permissions', allowAllEdit: true });
    await f.message(host, f.snapshot('map'));
    host.close();
    await f.room.webSocketClose(host as unknown as WebSocket);
    expect(editor.sent.at(-1)).toMatchObject({ type: 'room-settings', room: { hostConnected: false } });
    const resumed = new LiveRoomDO(f.fake.state, f.env);
    let rev = 1;
    for (const op of [timingOp(5001), pipeBinding(false)]) {
      await f.message(editor, { ...f.op('map', 1), op }, resumed);
      if (modern) expect(editor.sent.at(-1)).toMatchObject({ type: 'op', rev: ++rev });
      else expect.soft(editor.sent.at(-1)).toMatchObject({ type: 'error', opId: 'mark',
        message: expect.stringContaining('主播客户端版本较旧'), authoritativeMap: { rev } });
    }
    await f.message(editor, f.op('map', 3), resumed);
    expect(editor.sent.at(-1)).toMatchObject({ type: 'op', rev: rev + 1 });
  });

  it('broadcasts library bindings to viewers and rejects unsafe keys without advancing the map', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl + '&libraryPipe=1');
    const viewer = await f.connect(await f.issue(f.editorCookie) + '&libraryPipe=1');
    await f.message(host, f.snapshot('map'));
    const change = (key: string) => ({ kind: 'set-sample-file', key: 'kick', source: { kind: 'library', entryKey: key } });
    let rev = 1;
    for (const entry of [
      { path: 'kit/hit.wav' }, { baseUrl: '/community/123', path: 'kit/hit.wav' },
      { baseUrl: '/sounds', path: 'hit.wav' }, { baseUrl: '/samples/pack', path: 'hit.wav' },
      { baseUrl: '/sounds-extra', path: 'snare.wav' },
    ]) {
      const op = change(entryKey(entry));
      await f.message(host, { ...f.op('map', 1), opId: 'bind-' + rev, op });
      rev++;
      expect(host.sent.at(-1)).toMatchObject({ type: 'op', op, rev });
      expect(viewer.sent.at(-1)).toMatchObject({ type: 'op', op, rev });
    }
    for (const key of ['|../hit', '|https://host', '/sounds||hit', '/private|hit']) {
      await f.message(host, { ...f.op('map', 1), op: change(key) });
      expect(host.sent.at(-1)).toMatchObject({ type: 'error', authoritativeMap: { rev } });
      expect(viewer.sent.at(-1)).toMatchObject({ type: 'op', rev });
    }
    expect(host.closed || viewer.closed).toBe(false);
  });

  it('projects nested sample additions without a map clone even on overflow', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const snap = f.snapshot('map');
    snap.snapshot.assets.embeddedSamples = samples(LIVE_MAX_ROOM_BLOBS - 1);
    await f.message(host, snap);
    const map = await f.room['loadMap']();
    const change = (filename: string) => ({ kind: 'set-sample-file', key: 'kick',
      source: { kind: 'embedded', filename }, asset: { ...sample, filename } });
    const clone = vi.spyOn(globalThis, 'structuredClone');
    try {
      await f.message(host, { ...f.op('map', 1), op: { kind: 'batch', ops: [change('a.wav'),
        { kind: 'batch', ops: [change('A.wav'), change('b.wav')] }] } });
      expect(host.sent.at(-1)).toMatchObject({ type: 'error', authoritativeMap: { rev: 1 } });
      expect(clone.mock.calls.some(([value]) => value === map)).toBe(false);
    } finally { clone.mockRestore(); }
    expect(await f.fake.state.storage.get('oplog')).toEqual([]);
  });

  it('rejects the 301st embedded key inside a batch without committing earlier children', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const snap = f.snapshot('map');
    snap.snapshot.assets.embeddedSamples = samples(LIVE_MAX_ROOM_BLOBS);
    await f.message(host, snap);
    const change = (filename: string) => ({ kind: 'set-sample-file', key: 'kick',
      source: { kind: 'embedded', filename }, asset: { ...sample, filename } });
    await f.message(host, { ...f.op('map', 1), op: { kind: 'batch', ops: [f.op('map', 2).op, change('new.wav')] } });
    expect(host.sent.at(-1)).toMatchObject({ type: 'error', opId: 'mark',
      authoritativeMap: { rev: 1, beatmap: { editor: { bookmarks: [] } } } });
    await f.message(host, { ...f.op('map', 1), op: change('0.WAV') });
    expect(host.sent.at(-1)).toMatchObject({ type: 'op', rev: 2 });
  });

  it('checks UTF-8 snapshot bytes before logging even a small non-timing operation', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const snap = f.snapshot('map');
    snap.snapshot.beatmap.metadata.title = '谱'.repeat(Math.floor((LIVE_MAX_SNAPSHOT_BYTES - 5000) / 3));
    await f.message(host, snap);
    const op = { kind: 'patch-bookmarks', add: Array.from({ length: 1000 }, (_, i) => i + 100000) };
    await f.message(host, { ...f.op('map', 1), op });
    expect(host.sent.at(-1)).toMatchObject({ type: 'error', opId: 'mark', authoritativeMap: { rev: 1 } });
    await f.message(host, f.op('map', 2));
    expect(host.sent.at(-1)).toMatchObject({ type: 'op', rev: 2 });
  });

  it('初始快照和增量合并均拒绝超出键数的内嵌音效', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const snap = f.snapshot('map');
    snap.snapshot.assets.embeddedSamples = samples(LIVE_MAX_ROOM_BLOBS + 1);
    await f.message(host, snap);
    expect.soft(host.sent.at(-1)?.type).toBe('error');
    expect.soft(!!await f.fake.state.storage.get('map')).toBe(false);
    snap.snapshot.assets.embeddedSamples = samples(LIVE_MAX_ROOM_BLOBS);
    await f.message(host, snap);
    const update = (key: string) => f.message(host, { type: 'assets-updated', mapId: 'map',
      assets: { embeddedSamples: { [key]: { ...sample, size: 2 } } } });
    await update('0.WAV');
    const before = await f.fake.state.storage.get<LiveMapSnapshot>('map');
    expect(before?.assets.embeddedSamples['0.wav'].size).toBe(2);
    host.sent.length = 0;
    await update('new.wav');
    expect.soft(host.sent).toMatchObject([{ type: 'error', snapshotMapId: 'map' }]);
    await f.message(host, { type: 'assets-updated', mapId: 'map',
      assets: { embeddedSamples: samples(LIVE_MAX_ROOM_BLOBS + 1) } });
    expect(host.sent[1]).toMatchObject({ type: 'error', snapshotMapId: 'map' });
    expect(await f.fake.state.storage.get('map')).toEqual(before);
  });

  it('资产合并按 UTF-8 快照字节拒绝超限，不修改缓存或磁盘', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const snap = f.snapshot('map');
    snap.snapshot.beatmap.metadata.title = '谱'.repeat(Math.floor((LIVE_MAX_SNAPSHOT_BYTES - 5000) / 3));
    await f.message(host, snap);
    const storage = f.fake.state.storage;
    expect((await storage.get<LiveMapSnapshot>('map'))?.mapId).toBe('map');
    const update = (embeddedSamples: object) => f.message(host, { type: 'assets-updated', mapId: 'map', assets: { embeddedSamples } });
    await update(samples(100));
    expect(host.sent.at(-1)).toMatchObject({ type: 'error', snapshotMapId: 'map' });
    const readSamples = async () => (await storage.get<LiveMapSnapshot>('map'))?.assets.embeddedSamples;
    expect(await readSamples()).toEqual({});
    await update(samples(1));
    expect(await readSamples()).toEqual(samples(1));
  });

  it('切谱写入中断后休眠仍保留完整旧谱，重试后只恢复新谱和自己的日志',async()=>{
    const f=await openRoom(), host=await f.connect(f.hostUrl), storage=f.fake.state.storage;
    await f.message(host,f.snapshot('old'));
    await f.message(host,f.op('old',123));
    const original=storage.put.bind(storage);
    const failure=vi.spyOn(storage,'put').mockImplementation(async (key:string|Record<string,unknown>,value?:unknown) => {
      // Interrupt either the atomic checkpoint or the old implementation's second write.
      if ((typeof key!=='string' && 'map' in key) || key==='oplog') throw new Error('checkpoint unavailable');
      if (typeof key==='string') await original(key,value); else await original(key);
    });
    await expect(f.message(host,f.snapshot('new'))).rejects.toThrow('checkpoint unavailable');
    failure.mockRestore();
    const cold=new LiveRoomDO(f.fake.state,f.env);
    const check=async(instance:LiveRoomDO,mapId:string)=>{
      await f.message(host,{type:'assets-updated',mapId,assets:{}},instance);
      return (await storage.get<LiveMapSnapshot>('map'))!;
    };
    const old=await check(cold,'old');
    expect([old.mapId,old.rev,old.beatmap.editor.bookmarks]).toEqual(['old',2,[123]]);
    await f.message(host,f.snapshot('new'),cold);
    expect(await storage.get('oplog')).toEqual([]);
    await f.message(host,f.op('new',456),cold);
    const fresh=await check(new LiveRoomDO(f.fake.state,f.env),'new');
    expect([fresh.mapId,fresh.rev,fresh.beatmap.editor.bookmarks]).toEqual(['new',2,[456]]);
  });

  it('编辑或资产持久化失败后同一个房间继续写入，缓存与冷启动结果均不含失败的改动',async()=>{
    const f=await openRoom(),host=await f.connect(f.hostUrl),storage=f.fake.state.storage;
    await f.message(host,f.snapshot('map'));
    for (const message of [f.op('map',1),{type:'assets-updated',mapId:'map',assets:{mirrorSetId:44}}]) {
      vi.spyOn(storage,'put').mockRejectedValueOnce(new Error('disk busy'));
      await expect(f.message(host,message)).rejects.toThrow('disk busy');
      if (message.type === 'op') expect(host.sent.at(-1)).toMatchObject({ type: 'error', opId: 'mark', authoritativeMap: { rev: 1 } });
    }
    await f.message(host,f.op('map',2));
    expect(await storage.get('oplog')).toEqual([expect.objectContaining({rev:2,op:{kind:'patch-bookmarks', add:[2]}})]);
    await f.message(host,{type:'assets-updated',mapId:'map',assets:{}});
    const saved=await storage.get<LiveMapSnapshot>('map');
    expect(saved?.assets.mirrorSetId).toBeUndefined();
    expect(saved?.beatmap.editor.bookmarks).toEqual([2]);
    const cold=new LiveRoomDO(f.fake.state,f.env);
    await f.message(host,f.op('map',3),cold);
    expect(await storage.get('oplog')).toEqual([expect.objectContaining({rev:3})]);
  });

  it('日志提交成功但确认丢失，同一实例下一笔编辑先读回实际版本',async()=>{
    const f=await openRoom(), host=await f.connect(f.hostUrl), storage=f.fake.state.storage;
    await f.message(host,f.snapshot('map'));
    const put=storage.put.bind(storage);
    vi.spyOn(storage,'put').mockImplementationOnce(async(key:string|Record<string,unknown>,value?:unknown)=>{
      if(typeof key==='string') await put(key,value); else await put(key);
      throw new Error('ack lost');
    });
    await expect(f.message(host,f.op('map',1))).rejects.toThrow('ack lost');
    expect(host.sent.at(-1)).toMatchObject({ type: 'error', opId: 'mark', authoritativeMap: { rev: 2 } });
    await f.message(host,f.op('map',2));
    expect(await storage.get('oplog')).toEqual([
      expect.objectContaining({rev:2,op:{kind:'patch-bookmarks', add:[1]}}),
      expect.objectContaining({rev:3,op:{kind:'patch-bookmarks', add:[2]}}),
    ]);
  });

  it.each(['ban', 'logout', 'expiry', 'ping'])('失效的协作会话不能继续被动接收广播 %s', async reason => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const viewer = await f.connect(await f.issue(f.editorCookie));
    await f.message(host, f.snapshot('song'));
    if (reason === 'logout') f.sqlite.exec('DELETE FROM sessions WHERE user_id=2');
    else if (reason === 'expiry') f.sqlite.exec("UPDATE sessions SET expires_at='2000-01-01' WHERE user_id=2");
    else await setUserStatus(f.db, 2, 'banned', 'test', 1);
    viewer.sent.length = 0;
    if (reason === 'ping') {
      await f.message(viewer, { type: 'ping' });
      expect(viewer.closed).toBe(true);
    }
    await f.message(host, { type: 'chat', text: 'after revoke' });
    await f.message(host, f.op('song', 33));
    expect(viewer.sent).toEqual([{ type: 'room-closed', reason: 'session-revoked' }]);
    expect(viewer.closeCode).toBe(1008);
    expect(host.sent.some(m => m.type === 'chat')).toBe(true);
    expect(host.sent.filter(m => m.type === 'participant-left')).toHaveLength(1);
  });

  it('只读用户仍可心跳与收取消息', async () => {
    const f = await openRoom(), host = await f.connect(f.hostUrl);
    const viewer = await f.connect(await f.issue(f.editorCookie));
    f.sqlite.exec("UPDATE users SET status='suspended' WHERE id=2");
    await f.message(viewer, { type: 'ping', t: 123 });
    await f.message(host, { type: 'chat', text: 'hello' });
    expect(viewer.sent.slice(-2).map(m => m.type)).toEqual(['pong', 'chat']);
  });

  it('封禁前签发的主播或编辑票、连接和上传凭据均失效，解封后只能使用新会话',async()=>{
    const f=await openRoom(), host=await f.connect(f.hostUrl), editor=await f.connect(await f.issue(f.editorCookie));
    const pendingEditor=await f.issue(f.editorCookie), pendingHost=await f.issue(f.hostCookie);
    await f.message(host,f.snapshot('song'));
    await f.message(host,{type:'set-permissions',allowAllEdit:true});
    const token=editor.sent.findLast(m=>m.type==='edit-token');
    if(token?.type!=='edit-token'||!token.editToken) throw new Error('expected editor token');
    expect((await f.verify(token.editToken)).status).toBe(200);
    await f.message(editor,f.op('song',42));
    await setUserStatus(f.db,2,'banned','test',1);
    expect((await f.verify(token.editToken)).status).toBe(403);
    const staleGuest=await apiLiveRoomTicket(new Request('https://example.test/ticket',{method:'POST',headers:{cookie:f.editorCookie}}),f.env,f.code);
    expect(staleGuest.status).toBe(401);
    await f.message(editor,f.op('song',80));
    expect(editor.closed).toBe(true);
    await setUserStatus(f.db,2,'normal','test',1);
    expect((await f.redeem(pendingEditor)).status).toBe(403);
    await f.connect(await f.issue(await f.cookieFor(2)));
    await setUserStatus(f.db,1,'banned','test',1);
    expect((await f.verify(f.editToken)).status).toBe(403);
    expect((await f.redeem(pendingHost)).status).toBe(403);
    await f.message(host,f.snapshot('replacement'));
    expect(host.closed).toBe(true);
    expect((await f.fake.state.storage.get<LiveMapSnapshot>('map'))?.mapId).toBe('song');
    expect(await f.fake.state.storage.get('oplog')).toEqual([expect.objectContaining({mapId:'song',rev:2,op:{kind:'patch-bookmarks', add:[42]}})]);
  });

  it('上传已写入 R2 但尚未提交时封禁主播，清理本次对象并释放配额',async()=>{
    const f=await openRoom();
    const bytes=new Uint8Array([42]);
    const sha=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');
    const put=f.env.SOUNDS.put.bind(f.env.SOUNDS);
    const hook=vi.spyOn(f.env.SOUNDS,'put').mockImplementation(async(...args:Parameters<typeof put>)=>{
      const result=await put(...args);
      await setUserStatus(f.db,1,'banned','test',1);
      return result;
    });
    const response=await apiLiveBlobPut(new Request('https://example.test/blob',{method:'PUT',body:bytes,headers:{cookie:f.hostCookie}}),f.env,f.code,sha);
    expect(response.status).toBe(403);
    expect(hook).toHaveBeenCalledOnce();
    expect(f.objects.size).toBe(0);
    expect(f.sqlite.prepare('SELECT COUNT(*) n FROM live_blob_inventory').get()?.n).toBe(0);
  });

  it('DO 无法向 D1 关房时保留关闭记录，重启并推进闹钟后完成',async()=>{
    const f=await openRoom(), host=await f.connect(f.hostUrl);
    f.sqlite.exec("CREATE TRIGGER fail_close BEFORE UPDATE OF status ON live_rooms WHEN NEW.status='closed' BEGIN SELECT RAISE(FAIL,'D1 temporarily unavailable'); END");
    await f.message(host,{type:'close-room'});
    expect(host.closed).toBe(true);
    expect((await f.fake.state.storage.get<{closed:boolean}>('meta'))?.closed).toBe(true);
    expect(f.sqlite.prepare('SELECT status FROM live_rooms WHERE code=?').get(f.code)?.status).toBe('active');
    const retry=f.fake.getAlarm()!;
    f.sqlite.exec('DROP TRIGGER fail_close');
    const time=vi.spyOn(Date,'now').mockReturnValue(retry+1);
    try { await new LiveRoomDO(f.fake.state,f.env).alarm(); } finally {time.mockRestore();}
    expect(await f.fake.state.storage.get('meta')).toBeUndefined();
    expect(f.sqlite.prepare('SELECT status FROM live_rooms WHERE code=?').get(f.code)?.status).toBe('closed');
  });

  it('D1 关房后 DO 暂时不可达时返回 202，cron 重试后才回收',async()=>{
    const f=await openRoom(), host=await f.connect(f.hostUrl);
    await f.message(host,f.snapshot('current'));
    vi.spyOn(f.env.LIVE_ROOMS!,'get').mockImplementationOnce(()=>({fetch:async()=>new Response(null,{status:503})}) as unknown as DurableObjectStub);
    const response=await apiLiveRoomClose(new Request('https://example.test/close',{method:'DELETE',headers:{cookie:f.hostCookie}}),f.env,f.code);
    expect(response.status).toBe(202);
    expect(f.sqlite.prepare('SELECT status FROM live_rooms WHERE code=?').get(f.code)?.status).toBe('closing');
    expect(host.closed).toBe(false);
    await cleanupExpiredLiveRooms(f.env);
    expect(host.closed).toBe(true);
    expect(f.sqlite.prepare('SELECT status FROM live_rooms WHERE code=?').get(f.code)?.status).toBe('closed');
    expect(await f.fake.state.storage.get('meta')).toBeUndefined();
  });

  it('D1 已受理关房但 DO 还没收到通知时，打开的连接不能再提交编辑',async()=>{
    const f=await openRoom(),host=await f.connect(f.hostUrl);
    await f.message(host,f.snapshot('song'));
    vi.spyOn(f.env.LIVE_ROOMS!,'get').mockImplementationOnce(()=>({fetch:async()=>{throw new Error('interrupted');}}) as unknown as DurableObjectStub);
    const close=await apiLiveRoomClose(new Request('https://example.test/close',{method:'DELETE',headers:{cookie:f.hostCookie}}),f.env,f.code);
    expect(close.status).toBe(202);
    await f.message(host,f.op('song',77));
    expect(host.closed).toBe(true);
    expect(host.sent.some(m=>m.type==='op' && m.opId==='mark')).toBe(false);
    expect(f.sqlite.prepare('SELECT status FROM live_rooms WHERE code=?').get(f.code)?.status).toBe('closed');
  });

  it('旧房状态查询迟到的 404 不会把同短码的新房标成关闭',async()=>{
    const f=await openRoom();
    const generation=Number(f.sqlite.prepare('SELECT created_at FROM live_rooms WHERE code=?').get(f.code)?.created_at);
    vi.spyOn(f.env.LIVE_ROOMS!,'get').mockImplementationOnce(()=>({fetch:async()=>{
      f.sqlite.prepare('UPDATE live_rooms SET created_at=? WHERE code=?').run(generation+1,f.code);
      return new Response(null,{status:404});
    }}) as unknown as DurableObjectStub);
    const res=await apiLiveRoomStatus(new Request('https://example.test/status'),f.env,f.code);
    expect(res.status).toBe(200);
    expect(f.sqlite.prepare('SELECT status FROM live_rooms WHERE code=?').get(f.code)?.status).toBe('active');
  });

  it('状态读取失败返回可重试 503，账本仍为活跃，服务恢复后可再次读取',async()=>{
    const f=await openRoom();
    const read=()=>apiLiveRoomStatus(new Request('https://example.test/status'),f.env,f.code);
    vi.spyOn(f.db,'prepare').mockImplementationOnce(()=>{throw new Error('D1 unavailable');});
    expect((await read()).status).toBe(503);
    for(const result of [async()=>new Response(null,{status:500}),async()=>{throw new Error('unavailable')},async()=>Response.json({})]){
      vi.spyOn(f.env.LIVE_ROOMS!,'get').mockImplementationOnce(()=>({fetch:result}) as unknown as DurableObjectStub);
      const response=await read();
      expect(response.status).toBe(503);
      expect(response.headers.get('Retry-After')).toBeTruthy();
      expect((await response.json()) as object).not.toHaveProperty('status','ended');
    }
    expect(f.sqlite.prepare('SELECT status FROM live_rooms WHERE code=?').get(f.code)?.status).toBe('active');
    expect((await read()).status).toBe(200);
  });

  it('ping 超频限流且离线 set-permissions 不向 editors 写入孤立 clientId', async () => {
    const f = await openRoom();
    const host = await f.connect(f.hostUrl);
    await f.message(host, { type: 'ping', t: 1 });
    await f.message(host, { type: 'ping', t: 2 });
    await f.message(host, { type: 'ping', t: 3 });
    expect(host.sent.filter((m) => m.type === 'pong')).toHaveLength(2);

    await f.message(host, { type: 'set-permissions', targetClientId: 'c_offline_ghost', canEdit: true });
    const editors = (await f.fake.state.storage.get<string[]>('editors')) ?? [];
    expect(editors).not.toContain('c_offline_ghost');
  });

  it('closeRoom 成功后取消重试 alarm，且 /internal/status 优先读取 meta.mapSummary', async () => {
    const f = await openRoom();
    const host = await f.connect(f.hostUrl);
    await f.message(host, f.snapshot('summary-map'));
    const getSpy = vi.spyOn(f.fake.state.storage, 'get');
    const statusRes = await apiLiveRoomStatus(new Request('https://example.test/status'), f.env, f.code);
    expect(statusRes.status).toBe(200);
    expect(getSpy.mock.calls.some(([key]) => key === 'map')).toBe(false);
    getSpy.mockRestore();

    await f.message(host, { type: 'close-room' });
    expect(f.fake.getAlarm()).toBeNull();
  });

  it('set-metadata 同步更新 meta.mapSummary（冷启动仍返回新标题），且主播星型 RTC 突发协商超过 15 条不丢信令', async () => {
    const f = await openRoom();
    const host = await f.connect(f.hostUrl);
    await f.message(host, f.snapshot('meta-map'));
    await f.message(host, {
      type: 'op',
      mapId: 'meta-map',
      opId: 'meta-op',
      op: { kind: 'set-metadata', metadata: { title: 'Updated Title', artist: 'New Artist' } },
    });
    const cold = new LiveRoomDO(f.fake.state, f.env);
    const coldStatus = (await (await cold.fetch(new Request('https://example.test/internal/status'))).json()) as {
      beatmap?: { title: string; artist: string } | null;
      title?: string;
    };
    expect(coldStatus.beatmap?.title).toBe('Updated Title');
    expect(coldStatus.beatmap?.artist).toBe('New Artist');
    expect(coldStatus.title).toContain('Updated Title');

    const viewer = await f.connect(await f.issue(f.editorCookie));
    viewer.sent.length = 0;
    const viewerId = (viewer.attachment as { clientId: string }).clientId;
    for (let i = 0; i < 18; i++) {
      await f.message(host, {
        type: 'rtc-signal',
        to: viewerId,
        signal: {
          kind: 'ice',
          candidate: { candidate: `candidate:${i} 1 udp 1 192.0.2.1 5000 typ host`, sdpMid: '0', sdpMLineIndex: 0 },
        },
      });
    }
    expect(viewer.sent.filter((m) => m.type === 'rtc-signal')).toHaveLength(18);
  });

  it('P0-2/P0-3: batch/嵌套 batch 内的 set-metadata 均同步 meta.mapSummary（opLog 与全量保存双路径），且 difficulty 统一钳制', async () => {
    const readColdStatus = async (state: DurableObjectState, env: Env) => {
      const cold = new LiveRoomDO(state, env);
      const status = (await (await cold.fetch(new Request('https://example.test/internal/status'))).json()) as {
        beatmap?: { title: string; artist: string; version: string; creator: string } | null;
        title?: string;
      };
      const saved = await (cold as unknown as { loadMap(): Promise<LiveMapSnapshot> }).loadMap();
      return { status, saved };
    };

    const f = await openRoom();
    const host = await f.connect(f.hostUrl);
    const snap = f.snapshot('batch-meta-map');
    snap.snapshot.beatmap.difficulty.sliderMultiplier = 9;
    (snap.snapshot.beatmap.difficulty as unknown as Record<string, unknown>).hp = null;
    (snap.snapshot.beatmap.difficulty as unknown as Record<string, unknown>).cs = '99';
    delete (snap.snapshot.beatmap.difficulty as unknown as Record<string, unknown>).od;
    await f.message(host, snap);
    const afterSnap = await readColdStatus(f.fake.state, f.env);
    expect(afterSnap.saved.beatmap.difficulty).toEqual({
      hp: 5,
      cs: 5,
      od: 5,
      ar: 5,
      sliderMultiplier: 3.6,
      sliderTickRate: 1,
    });

    // 1) 单层 batch（opLog 路径）：同时改 metadata 与越界 difficulty
    await f.message(host, {
      type: 'op',
      mapId: 'batch-meta-map',
      opId: 'batch-1',
      op: {
        kind: 'batch',
        ops: [
          {
            kind: 'set-metadata',
            metadata: {
              ...createEmptyBeatmapData().metadata,
              artist: 'Batch Artist',
              title: 'Batch Title',
              version: 'Insane',
              creator: 'MapperA',
            },
          },
          {
            kind: 'set-difficulty',
            difficulty: { ...createEmptyBeatmapData().difficulty, sliderMultiplier: 4 },
          },
        ],
      },
    });
    const afterBatch = await readColdStatus(f.fake.state, f.env);
    expect(afterBatch.status.beatmap).toEqual({
      artist: 'Batch Artist',
      title: 'Batch Title',
      version: 'Insane',
      creator: 'MapperA',
    });
    expect(afterBatch.status.title).toBe('Batch Artist - Batch Title');
    expect(afterBatch.saved.beatmap.metadata.title).toBe('Batch Title');
    expect(afterBatch.saved.beatmap.difficulty.sliderMultiplier).toBe(3.6);

    // 2) 嵌套 batch（opLog 路径）
    await f.message(host, {
      type: 'op',
      mapId: 'batch-meta-map',
      opId: 'batch-nested',
      op: {
        kind: 'batch',
        ops: [
          {
            kind: 'batch',
            ops: [
              {
                kind: 'set-metadata',
                metadata: {
                  ...createEmptyBeatmapData().metadata,
                  artist: 'Nested Artist',
                  title: 'Nested Title',
                  version: 'Extra',
                  creator: 'MapperB',
                },
              },
            ],
          },
        ],
      },
    });
    const afterNested = await readColdStatus(f.fake.state, f.env);
    expect(afterNested.status.beatmap).toEqual({
      artist: 'Nested Artist',
      title: 'Nested Title',
      version: 'Extra',
      creator: 'MapperB',
    });
    expect(afterNested.status.title).toBe('Nested Artist - Nested Title');

    // 2.5) 空 artist/title 不应把房间标题覆盖成 "-"
    await f.message(host, {
      type: 'op',
      mapId: 'batch-meta-map',
      opId: 'batch-empty-title',
      op: {
        kind: 'batch',
        ops: [
          {
            kind: 'set-metadata',
            metadata: { ...createEmptyBeatmapData().metadata, artist: '', title: '' },
          },
        ],
      },
    });
    const afterEmpty = await readColdStatus(f.fake.state, f.env);
    expect(afterEmpty.status.title).toBe('Nested Artist - Nested Title');

    // 3) 全量快照 saveMap 路径（精确填到 MAX_OP_LOG_ENTRIES - 1 = 31，确保下一步触发 saveMap 并清空 oplog）
    const existingLog = (await f.fake.state.storage.get<unknown[]>('oplog')) ?? [];
    const padCount = 31 - existingLog.length;
    expect(padCount).toBeGreaterThan(0);
    for (let i = 0; i < padCount; i += 1) {
      await f.message(host, f.op('batch-meta-map', 100 + i));
    }
    expect((await f.fake.state.storage.get<unknown[]>('oplog'))?.length).toBe(31);
    await f.message(host, {
      type: 'op',
      mapId: 'batch-meta-map',
      opId: 'batch-savemap',
      op: {
        kind: 'batch',
        ops: [
          {
            kind: 'set-metadata',
            metadata: {
              ...createEmptyBeatmapData().metadata,
              artist: 'Saved Artist',
              title: 'Saved Title',
              version: 'Final',
              creator: 'MapperC',
            },
          },
          {
            kind: 'set-difficulty',
            difficulty: { ...createEmptyBeatmapData().difficulty, sliderMultiplier: -2 },
          },
        ],
      },
    });
    expect((await f.fake.state.storage.get<unknown[]>('oplog'))?.length ?? 0).toBe(0);
    const afterSave = await readColdStatus(f.fake.state, f.env);
    expect(afterSave.status.beatmap).toEqual({
      artist: 'Saved Artist',
      title: 'Saved Title',
      version: 'Final',
      creator: 'MapperC',
    });
    expect(afterSave.status.title).toBe('Saved Artist - Saved Title');
    expect(afterSave.saved.beatmap.metadata.title).toBe('Saved Title');
    expect(afterSave.saved.beatmap.difficulty.sliderMultiplier).toBe(0.4);
  });

  it('A09: 无编辑权限与受限只读成员的 op 拒绝只返回轻量错误帧（不含 authoritativeMap），且合法版本漂移仍保留 resync', async () => {
    const f = await openRoom();
    const host = await f.connect(f.hostUrl);
    await f.message(host, f.snapshot('map-a09'));
    const viewer = await f.connect(await f.issue(f.editorCookie));
    viewer.sent.length = 0;

    // 1) 无编辑权限的成员发 op：拒绝响应不能附带 authoritativeMap
    await f.message(viewer, f.op('map-a09', 1));
    const denied = viewer.sent.at(-1);
    expect(denied).toMatchObject({ type: 'error', opId: 'mark', message: '当前没有编辑权限' });
    expect(denied && 'authoritativeMap' in denied ? denied.authoritativeMap : undefined).toBeUndefined();

    // 2) 被暂停（read-only）成员发 op：拒绝响应也不能附带 authoritativeMap
    await setUserStatus(f.db, 2, 'suspended', 'test', 1);
    viewer.sent.length = 0;
    await f.message(viewer, f.op('map-a09', 2));
    const readOnlyDenied = viewer.sent.at(-1);
    expect(readOnlyDenied).toMatchObject({ type: 'error', opId: 'mark', message: '账号当前仅可观看' });
    expect(readOnlyDenied && 'authoritativeMap' in readOnlyDenied ? readOnlyDenied.authoritativeMap : undefined).toBeUndefined();

    // 3) 有编辑权限的成员发错 mapId（合法版本/谱面漂移）：仍返回 authoritativeMap 保持 resync 契约
    await setUserStatus(f.db, 2, 'normal', '', 1);
    await f.message(host, { type: 'set-permissions', allowAllEdit: true });
    viewer.sent.length = 0;
    await f.message(viewer, f.op('stale-map-id', 3));
    expect(viewer.sent.at(-1)).toMatchObject({
      type: 'error',
      opId: 'mark',
      authoritativeMap: { mapId: 'map-a09', rev: 1 },
    });
  });

  it('A09: chat 与 rename 冷却及高频 op/map-snapshot 限流在入队 mutationTail 和 D1 查询之前拦截', async () => {
    const f = await openRoom();
    const host = await f.connect(f.hostUrl);
    await f.message(host, f.snapshot('map-rate'));
    const guestTicketRes = await apiLiveRoomTicket(
      new Request(`https://example.test/api/live/rooms/${f.code}/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestId: 'guest-rate-1' }),
      }),
      f.env,
      f.code,
    );
    expect(guestTicketRes.status).toBe(200);
    const guestUrl = ((await guestTicketRes.json()) as { wsUrl: string }).wsUrl;
    const guest = await f.connect(guestUrl);
    guest.sent.length = 0;
    host.sent.length = 0;

    const prepareSpy = vi.spyOn(f.db, 'prepare');

    // 1) 第一次 chat 允许，紧随其后的连发在入队前按冷却拦截且不触达 D1
    await f.message(guest, { type: 'chat', clientMsgId: 'c1', text: 'hello' });
    const d1AfterFirstChat = prepareSpy.mock.calls.length;
    await f.message(guest, { type: 'chat', clientMsgId: 'c2', text: 'spam-1' });
    await f.message(guest, { type: 'chat', clientMsgId: 'c3', text: 'spam-2' });
    expect(prepareSpy.mock.calls.length).toBe(d1AfterFirstChat);
    expect(guest.sent.filter((m) => m.type === 'error' && m.clientMsgId?.startsWith('c'))).toHaveLength(2);

    // 2) 第一次 rename 允许，紧随其后的 rename 在冷却期被入队前拦截且不广播/不查 D1
    await f.message(guest, { type: 'rename', username: 'RenamedA' });
    const d1AfterFirstRename = prepareSpy.mock.calls.length;
    const hostBroadcastsBefore = host.sent.filter((m) => m.type === 'participant-updated').length;
    await f.message(guest, { type: 'rename', username: 'RenamedB' });
    await f.message(guest, { type: 'rename', username: 'RenamedC' });
    expect(prepareSpy.mock.calls.length).toBe(d1AfterFirstRename);
    expect(host.sent.filter((m) => m.type === 'participant-updated')).toHaveLength(hostBroadcastsBefore);

    // 3) 高频 op 洪泛在超过连接级阈值后直接在入队前拒绝，不查 D1 且不回传 authoritativeMap
    guest.sent.length = 0;
    const d1BeforeOps = prepareSpy.mock.calls.length;
    for (let i = 0; i < 60; i++) {
      await f.message(guest, { ...f.op('map-rate', i), opId: `op-${i}` });
    }
    const d1UsedByOps = prepareSpy.mock.calls.length - d1BeforeOps;
    expect(d1UsedByOps).toBeLessThan(60);
    const rateLimitedOps = guest.sent.filter(
      (m) => m.type === 'error' && m.message.includes('频繁'),
    );
    expect(rateLimitedOps.length).toBeGreaterThan(0);
    for (const msg of rateLimitedOps) {
      expect('authoritativeMap' in msg ? msg.authoritativeMap : undefined).toBeUndefined();
      expect('rateLimited' in msg ? msg.rateLimited : undefined).toBe(true);
    }

    // 4) 高频 map-snapshot 也受入队前连接级限流约束
    const d1BeforeSnaps = prepareSpy.mock.calls.length;
    for (let i = 0; i < 12; i++) {
      await f.message(guest, f.snapshot(`snap-${i}`));
    }
    expect(prepareSpy.mock.calls.length - d1BeforeSnaps).toBeLessThan(12);
    prepareSpy.mockRestore();
  });

  it('A24: 顶号替换连接时同步清理所有按 clientId 索引的限流与冷却 Map', async () => {
    const f = await openRoom();
    await f.connect(f.hostUrl);
    const issueGuest = async (guestId: string) => {
      const res = await apiLiveRoomTicket(
        new Request(`https://example.test/api/live/rooms/${f.code}/ticket`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ guestId }),
        }),
        f.env,
        f.code,
      );
      expect(res.status).toBe(200);
      return ((await res.json()) as { wsUrl: string }).wsUrl;
    };
    const guestA = await f.connect(await issueGuest('guest-same-id'));
    const oldClientId = (guestA.attachment as { clientId: string }).clientId;

    // 触发所有 clientId 限流/冷却 Map 的写入
    await f.message(guestA, { type: 'ephemeral', payload: { kind: 'presence', timeMs: 100, isPlaying: false, rate: 1, followClientId: null } });
    await f.message(guestA, { type: 'ping', t: 1 });
    await f.message(guestA, { type: 'rtc-signal', to: 'non-existent', signal: { kind: 'ice', candidate: { candidate: 'candidate:1 1 udp 1 192.0.2.1 5000 typ host' } } });
    await f.message(guestA, { type: 'chat', clientMsgId: 'k1', text: 'hi' });
    await f.message(guestA, { type: 'rename', username: 'NewGuestName' });
    await f.message(guestA, f.op('m', 1));
    await f.message(guestA, f.snapshot('m'));

    // 同 guestId 重连顶号
    await f.connect(await issueGuest('guest-same-id'));
    expect(guestA.closed).toBe(true);
    expect(guestA.closeCode).toBe(4001);
    const roomInternal = f.room as unknown as Record<string, Map<string, unknown>>;
    for (const mapName of [
      'lastChatByClient',
      'lastRenameByClient',
      'ephemeralRateByClient',
      'pingRateByClient',
      'rtcSignalRateByClient',
      'opRateByClient',
      'controlRateByClient',
    ]) {
      expect(roomInternal[mapName], mapName).toBeInstanceOf(Map);
      expect(roomInternal[mapName].has(oldClientId), `${mapName} should not retain replaced clientId`).toBe(false);
      expect(
        [...roomInternal[mapName].keys()].some((k) => k === oldClientId || k.startsWith(`${oldClientId}:`)),
        `${mapName} should not retain prefixed replaced clientId`,
      ).toBe(false);
    }
  });

  it('R-P1-2: controlRateByClient 按消息类型分桶，连发 4 次 set-permissions 后切图 map-snapshot 仍成功且不踢出主播', async () => {
    const f = await openRoom();
    const host = await f.connect(f.hostUrl);
    host.sent.length = 0;

    for (let i = 0; i < 4; i++) {
      await f.message(host, { type: 'set-permissions', allowViewerDraw: i % 2 === 0 });
    }
    expect(host.sent.filter((m) => m.type === 'error')).toHaveLength(0);

    await f.message(host, f.snapshot('map-after-perms'));
    expect(host.sent.some((m) => m.type === 'map-snapshot-ack' && m.mapId === 'map-after-perms')).toBe(true);
    expect(host.sent.filter((m) => m.type === 'error')).toHaveLength(0);
    expect(host.closed).toBe(false);

    for (let i = 2; i <= 5; i++) {
      await f.message(host, f.snapshot(`map-burst-${i}`));
    }
    expect(host.sent.some((m) => m.type === 'error' && m.snapshotMapId === 'map-burst-5')).toBe(true);
  });

  it.each(['legacy', 'do', 'reused'])('keeps %s DO rooms on the Worker after enabling external live', async mode => {
    const { env, sqlite, code, hostCookie, hostUrl, fake } = await openRoom();
    if (mode === 'legacy') sqlite.prepare('DELETE FROM live_room_backends WHERE code=?').run(code);
    if (mode === 'reused') {
      sqlite.prepare("UPDATE live_room_backends SET backend='external', created_at=created_at-1 WHERE code=?").run(code);
    }
    env.LIVE_SERVER_ORIGIN = 'https://live.example.test';
    env.LIVE_SERVER_SECRET = 'test';
    const external = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', external);
    const url = `https://example.test/api/live/rooms/${code}`;
    const ws = await apiLiveRoomWs(new Request(url + '/ws' + new URL(hostUrl).search, {
      headers: { Upgrade: 'websocket' },
    }), env, code);
    expect(ws.status).toBe(200);
    expect(fake.sockets.size).toBe(1);
    const status = await apiLiveRoomStatus(new Request(url + '/status'), env, code);
    expect(await status.json()).toMatchObject({ status: 'live' });
    const ticket = await apiLiveRoomTicket(new Request(url + '/ticket', { method: 'POST' }), env, code);
    expect(ticket.status).toBe(200);
    const data = await ticket.json() as { wsUrl: string };
    expect(data.wsUrl).toContain(`wss://example.test/api/live/rooms/${code}/ws?ticket=`);
    expect(data).not.toHaveProperty('blobBaseUrl');
    expect(data).not.toHaveProperty('transportMode');
    const headers = { cookie: hostCookie };
    const body = 'sample';
    const sha = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))).toString('hex');
    const put = new Request(url + '/blobs/' + sha, { method: 'PUT', headers, body });
    expect((await apiLiveBlobPut(put, env, code, sha)).status).toBe(201);
    const check = new Request(url + '/blobs/check', { method: 'POST', headers, body: JSON.stringify({ hashes: [sha] }) });
    expect(await (await apiLiveBlobsCheck(check, env, code)).json()).toMatchObject({ existing: [sha] });
    const batch = await encodeLiveBlobBatch([{ sha256: sha, blob: new Blob([body], { type: 'audio/wav' }) }]);
    const upload = new Request(url + '/blobs/batch', { method: 'POST', headers, body: batch });
    expect((await apiLiveBlobsBatchPut(upload, env, code)).status).toBe(200);
    expect(await (await apiLiveBlobGet(new Request(put.url), env, code, sha)).text()).toBe(body);
    expect((await apiLiveRoomClose(new Request(url, { method: 'DELETE', headers }), env, code)).status).toBe(200);
    expect(external).not.toHaveBeenCalled();
    if (mode === 'do') expect(sqlite.prepare('SELECT backend FROM live_room_backends WHERE code=?').get(code)?.backend).toBe('do');
  });

  it('forwards create, ticket, status, and close to external live server when configured', async () => {
    const f = setupEnv();
    f.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,1001,'Alice','user','normal')");
    f.env.LIVE_SERVER_ORIGIN = 'https://live.hitsoundbox.com/';
    f.env.LIVE_SERVER_SECRET = 'secret-xyz';
    await ensureLiveSchema(f.env.DB);
    const token = await createSession(f.db, 1);

    const calls: Array<{ url: string; auth: string | null; method: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        calls.push({ url: req.url, auth: req.headers.get('Authorization'), method: req.method });
        if (req.url.endsWith('/init')) {
          return new Response(
            JSON.stringify({
              ticket: 'ext-ticket-1',
              editToken: 'ext-edit-1',
              expiresAt: Date.now() + LIVE_ROOM_TTL_MS,
              participant: {
                clientId: 'c_host',
                username: 'Alice',
                color: '#ff66ab',
                isHost: true,
                isGuest: false,
                osuId: 1001,
                canEdit: true,
                timeMs: 0,
                isPlaying: false,
                rate: 1,
                followClientId: null,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (req.url.endsWith('/ticket')) {
          return new Response(
            JSON.stringify({
              ticket: 'ext-ticket-2',
              roomTitle: 'Ext Room',
              hostUsername: 'Alice',
              participant: {
                clientId: 'c_viewer',
                username: 'Guest',
                color: '#38bdf8',
                isHost: false,
                isGuest: true,
                osuId: null,
                canEdit: false,
                timeMs: 0,
                isPlaying: false,
                rate: 1,
                followClientId: 'c_host',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (req.url.endsWith('/status')) {
          return new Response(
            JSON.stringify({
              closed: false,
              hostConnected: true,
              title: 'Ext Room',
              participantCount: 2,
              maxParticipants: LIVE_MAX_PARTICIPANTS,
              participants: [],
              roomSettings: { allowAllEdit: false, allowViewerDraw: true, allowViewerChat: true },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (req.url.includes('/close?generation=')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      }),
    );

    const createRes = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Ext Room' }),
      }),
      f.env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      code: string;
      wsUrl: string;
      blobBaseUrl?: string;
      transportMode?: string;
    };
    expect(created.wsUrl).toBe(`wss://live.hitsoundbox.com/api/live/rooms/${created.code}/ws?ticket=ext-ticket-1`);
    expect(created.blobBaseUrl).toBe('https://live.hitsoundbox.com');
    expect(created.transportMode).toBe('server-only');

    const ticketRes = await apiLiveRoomTicket(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestName: 'Guest' }),
      }),
      f.env,
      created.code,
    );
    expect(ticketRes.status).toBe(200);
    const joined = (await ticketRes.json()) as { wsUrl: string; blobBaseUrl?: string; transportMode?: string };
    expect(joined.wsUrl).toBe(`wss://live.hitsoundbox.com/api/live/rooms/${created.code}/ws?ticket=ext-ticket-2`);
    expect(joined.blobBaseUrl).toBe('https://live.hitsoundbox.com');
    expect(joined.transportMode).toBe('server-only');

    const statusRes = await apiLiveRoomStatus(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}/status`),
      f.env,
      created.code,
    );
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { status: string; participantCount: number };
    expect(statusJson.status).toBe('live');
    expect(statusJson.participantCount).toBe(2);

    const closeRes = await apiLiveRoomClose(
      new Request(`https://hitsoundbox.com/api/live/rooms/${created.code}`, {
        method: 'DELETE',
        headers: { Cookie: `osl_session=${token}` },
      }),
      f.env,
      created.code,
    );
    expect(closeRes.status).toBe(200);

    expect(calls).toHaveLength(4);
    for (const c of calls) {
      expect(c.url.startsWith(`https://live.hitsoundbox.com/internal/rooms/${created.code}/`)).toBe(true);
      expect(c.auth).toBe('Bearer secret-xyz');
    }
  });

  it('ignores non-loopback plaintext http LIVE_SERVER_ORIGIN so secret is never sent in cleartext', async () => {
    const f = setupEnv();
    f.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,1001,'Alice','user','normal')");
    f.env.LIVE_SERVER_ORIGIN = 'http://live.hitsoundbox.com';
    f.env.LIVE_SERVER_SECRET = 'secret-xyz';
    await ensureLiveSchema(f.env.DB);
    const token = await createSession(f.db, 1);

    const fetchSpy = vi.fn(async () => new Response('unexpected', { status: 500 }));
    vi.stubGlobal('fetch', fetchSpy);

    const createRes = await apiLiveRoomCreate(
      new Request('https://hitsoundbox.com/api/live/rooms', {
        method: 'POST',
        headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Fallback Room' }),
      }),
      f.env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      wsUrl: string;
      blobBaseUrl?: string;
      transportMode?: string;
    };
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(created.wsUrl.startsWith('wss://hitsoundbox.com/api/live/rooms/')).toBe(true);
    expect(created.blobBaseUrl).toBeUndefined();
    expect(created.transportMode).toBeUndefined();
  });
});
