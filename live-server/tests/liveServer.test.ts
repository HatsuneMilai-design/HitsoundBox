import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createEmptyBeatmapData } from '@shared/editor/beatmap/types';
import { createCircle } from '@shared/editor/objects/hitObject';
import {
  LIVE_PROTOCOL_VERSION,
  type LiveClientToServerMessage,
  type LiveServerToClientMessage,
} from '@shared/editor/live/protocol';
import { createLiveServer, type LiveServerInstance } from '../src/server';
import { BlobStore } from '../src/blobStore';
import { LIVE_ROOM_TTL_MS } from '@shared/editor/live/protocol';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import { vi } from 'vitest';

const SECRET = 'test-live-server-secret-0123456789abcdef';

function sha256(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function encodeBatch(items: Array<{ sha256: string; bytes: Uint8Array; contentType?: string }>): Buffer {
  const header = Buffer.from(
    JSON.stringify({
      items: items.map((it) => ({
        sha256: it.sha256,
        size: it.bytes.byteLength,
        contentType: it.contentType ?? 'application/octet-stream',
      })),
    }),
    'utf8',
  );
  const len = Buffer.alloc(4);
  len.writeUInt32BE(header.byteLength, 0);
  return Buffer.concat([len, header, ...items.map((it) => Buffer.from(it.bytes))]);
}

function createWsClient(url: string, origin?: string) {
  const ws = new WebSocket(url, origin ? { headers: { Origin: origin } } : undefined);
  const queue: LiveServerToClientMessage[] = [];
  const waiters: Array<(msg: LiveServerToClientMessage) => void> = [];
  ws.on('message', (raw) => {
    const parsed = JSON.parse(raw.toString('utf8')) as LiveServerToClientMessage;
    const waiter = waiters.shift();
    if (waiter) waiter(parsed);
    else queue.push(parsed);
  });
  const nextMessage = (timeoutMs = 3000): Promise<LiveServerToClientMessage> => {
    if (queue.length > 0) return Promise.resolve(queue.shift()!);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS message timeout')), timeoutMs);
      waiters.push((msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
    });
  };
  const waitFor = async (
    predicate: (msg: LiveServerToClientMessage) => boolean,
    timeoutMs = 3000,
  ): Promise<LiveServerToClientMessage> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const msg = await nextMessage(Math.max(100, deadline - Date.now()));
      if (predicate(msg)) return msg;
    }
    throw new Error('Timed out waiting for matching WS message');
  };
  const open = () =>
    new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
  const send = (msg: LiveClientToServerMessage) => {
    ws.send(JSON.stringify(msg));
  };
  return { ws, open, send, nextMessage, waitFor };
}

describe('independent live-server', () => {
  let tmpDir = '';
  let server: LiveServerInstance;
  let baseUrl = '';
  let wsBase = '';

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hsb-live-server-'));
    server = createLiveServer({
      port: 0,
      host: '127.0.0.1',
      secret: SECRET,
      corsOrigins: ['https://hitsoundbox.com'],
      allowLoopbackCors: true,
      blobDir: tmpDir,
      maxTotalBlobBytes: 64 * 1024 * 1024,
      roomSweepIntervalMs: 60_000,
      trustProxy: false,
    });
    const addr = await server.start();
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBase = `ws://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await server.stop();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  it('rejects internal endpoints without valid bearer secret', async () => {
    const noAuth = await fetch(`${baseUrl}/internal/rooms/k7m3x9/status`);
    expect(noAuth.status).toBe(401);

    const wrongAuth = await fetch(`${baseUrl}/internal/rooms/k7m3x9/status`, {
      headers: { Authorization: 'Bearer wrong' },
    });
    expect(wrongAuth.status).toBe(401);
  });

  it('supports full room lifecycle, op sync, ephemeral relay, chat, and cleanup on close', async () => {
    const initRes = await fetch(`${baseUrl}/internal/rooms/k7m3x9/init`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${SECRET}`,
      },
      body: JSON.stringify({
        code: 'k7m3x9',
        generation: 1000,
        sessionHash: 'a'.repeat(64),
        hostUserId: 1,
        hostOsuId: 3045895,
        hostUsername: 'HostUser',
        title: 'Test Live',
      }),
    });
    expect(initRes.status).toBe(200);
    const initData = (await initRes.json()) as {
      ticket: string;
      editToken: string;
      participant: { clientId: string };
    };

    const query = `fullTiming=1&libraryPipe=1&proto=${LIVE_PROTOCOL_VERSION}&patchOps=1`;
    const host = createWsClient(`${wsBase}/api/live/rooms/k7m3x9/ws?ticket=${initData.ticket}&${query}`, 'https://hitsoundbox.com');
    await host.open();
    const hostWelcome = await host.waitFor((m) => m.type === 'welcome');
    expect(hostWelcome.type === 'welcome' && hostWelcome.editToken).toBe(initData.editToken);

    const bm = createEmptyBeatmapData();
    bm.metadata.artist = 'Artist';
    bm.metadata.title = 'Song';
    bm.metadata.version = 'Insane';
    host.send({
      type: 'map-snapshot',
      snapshot: {
        mapId: 'map-1',
        rev: 1,
        beatmap: bm,
        formatVersion: 14,
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
    });
    const ack = await host.waitFor((m) => m.type === 'map-snapshot-ack');
    expect(ack.type === 'map-snapshot-ack' && ack.rev).toBe(1);

    const ticketRes = await fetch(`${baseUrl}/internal/rooms/k7m3x9/ticket`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${SECRET}`,
      },
      body: JSON.stringify({
        userId: null,
        osuId: null,
        guestName: 'Viewer1',
        guestId: 'guest-id-1234567890',
      }),
    });
    expect(ticketRes.status).toBe(200);
    const ticketData = (await ticketRes.json()) as { ticket: string };

    const viewer = createWsClient(`${wsBase}/api/live/rooms/k7m3x9/ws?ticket=${ticketData.ticket}&${query}`, 'http://127.0.0.1:5173');
    await viewer.open();
    const viewerWelcome = await viewer.waitFor((m) => m.type === 'welcome');
    expect(viewerWelcome.type === 'welcome' && viewerWelcome.map?.mapId).toBe('map-1');

    const circle = createCircle({ id: 'obj-1', x: 100, y: 120, time: 500 });
    host.send({
      type: 'op',
      mapId: 'map-1',
      opId: 'op-1',
      op: { kind: 'add-objects', objects: [circle] },
    });
    const viewerOp = await viewer.waitFor((m) => m.type === 'op');
    expect(viewerOp.type === 'op' && viewerOp.rev).toBe(2);

    host.send({
      type: 'ephemeral',
      payload: {
        kind: 'presence',
        from: initData.participant.clientId,
        timeMs: 1234,
        isPlaying: true,
        rate: 1,
        followClientId: null,
        area: 'playfield',
        cursor: { x: 256, y: 192 },
        selectedIds: ['obj-1'],
      },
    });
    const viewerEphemeral = await viewer.waitFor((m) => m.type === 'ephemeral');
    expect(viewerEphemeral.type === 'ephemeral' && viewerEphemeral.payload.kind).toBe('presence');

    viewer.send({ type: 'chat', text: 'hello cloud', clientMsgId: 'c1' });
    const hostChat = await host.waitFor((m) => m.type === 'chat');
    expect(hostChat.type === 'chat' && hostChat.message.text).toBe('hello cloud');

    const blobData = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const blobSha = sha256(blobData);
    const putNoAuth = await fetch(`${baseUrl}/api/live/rooms/k7m3x9/blobs/${blobSha}`, {
      method: 'PUT',
      body: blobData,
    });
    expect(putNoAuth.status).toBe(403);

    const putRes = await fetch(`${baseUrl}/api/live/rooms/k7m3x9/blobs/${blobSha}`, {
      method: 'PUT',
      headers: {
        'X-Live-Token': initData.editToken,
        'Content-Type': 'audio/mpeg',
        Origin: 'https://hitsoundbox.com',
      },
      body: blobData,
    });
    expect(putRes.status).toBe(201);
    expect(putRes.headers.get('access-control-allow-origin')).toBe('https://hitsoundbox.com');

    const rangeRes = await fetch(`${baseUrl}/api/live/rooms/k7m3x9/blobs/${blobSha}`, {
      headers: { Range: 'bytes=2-5' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(new Uint8Array(await rangeRes.arrayBuffer())).toEqual(new Uint8Array([2, 3, 4, 5]));

    const statusRes = await fetch(`${baseUrl}/internal/rooms/k7m3x9/status`, {
      headers: { Authorization: `Bearer ${SECRET}` },
    });
    expect(statusRes.status).toBe(200);
    const statusData = (await statusRes.json()) as { participantCount: number; hostConnected: boolean };
    expect(statusData.participantCount).toBe(2);
    expect(statusData.hostConnected).toBe(true);

    const closeRes = await fetch(`${baseUrl}/internal/rooms/k7m3x9/close?generation=1000`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SECRET}` },
    });
    expect(closeRes.status).toBe(200);

    const closedMsg = await viewer.waitFor((m) => m.type === 'room-closed');
    expect(closedMsg.type === 'room-closed' && closedMsg.reason).toBe('host-closed');

    const afterCloseBlob = await fetch(`${baseUrl}/api/live/rooms/k7m3x9/blobs/${blobSha}`);
    expect(afterCloseBlob.status).toBe(404);

    host.ws.close();
    viewer.ws.close();
  });

  it('supports check, batch upload, mismatch rejection, Range 416, and CORS allowlist', async () => {
    const initRes = await fetch(`${baseUrl}/internal/rooms/a2b3c4/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
      body: JSON.stringify({
        code: 'a2b3c4',
        generation: 2000,
        sessionHash: 'b'.repeat(64),
        hostUserId: 2,
        hostOsuId: 12345,
        hostUsername: 'Host2',
      }),
    });
    const { editToken } = (await initRes.json()) as { editToken: string };

    const a = new Uint8Array([10, 20, 30]);
    const b = new Uint8Array([40, 50, 60, 70]);
    const shaA = sha256(a);
    const shaB = sha256(b);

    const badPut = await fetch(`${baseUrl}/api/live/rooms/a2b3c4/blobs/${shaA}`, {
      method: 'PUT',
      headers: { 'X-Live-Token': editToken },
      body: b,
    });
    expect(badPut.status).toBe(400);

    const checkRes = await fetch(`${baseUrl}/api/live/rooms/a2b3c4/blobs/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Live-Token': editToken },
      body: JSON.stringify({ hashes: [shaA, shaB] }),
    });
    expect(await checkRes.json()).toEqual({ existing: [], missing: [shaA, shaB] });

    const batchRes = await fetch(`${baseUrl}/api/live/rooms/a2b3c4/blobs/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Live-Token': editToken },
      body: encodeBatch([
        { sha256: shaA, bytes: a, contentType: 'audio/wav' },
        { sha256: shaB, bytes: b, contentType: 'audio/wav' },
      ]),
    });
    expect(batchRes.status).toBe(201);
    expect(await batchRes.json()).toEqual({ uploaded: [shaA, shaB], deduplicated: [] });

    const checkAfter = await fetch(`${baseUrl}/api/live/rooms/a2b3c4/blobs/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Live-Token': editToken },
      body: JSON.stringify({ hashes: [shaA, shaB] }),
    });
    expect(await checkAfter.json()).toEqual({ existing: [shaA, shaB], missing: [] });

    const outOfRange = await fetch(`${baseUrl}/api/live/rooms/a2b3c4/blobs/${shaA}`, {
      headers: { Range: 'bytes=10-20' },
    });
    expect(outOfRange.status).toBe(416);

    const evilCors = await fetch(`${baseUrl}/api/live/rooms/a2b3c4/blobs/${shaA}`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(evilCors.headers.get('access-control-allow-origin')).toBeNull();

    const traversal = await fetch(`${baseUrl}/internal/rooms/..%2Fetc/status`, {
      headers: { Authorization: `Bearer ${SECRET}` },
    });
    expect([400, 404]).toContain(traversal.status);
  });

  it('rejects WebSocket upgrade from disallowed origin', async () => {
    const initRes = await fetch(`${baseUrl}/internal/rooms/m7n8p9/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
      body: JSON.stringify({
        code: 'm7n8p9',
        generation: 3000,
        sessionHash: 'c'.repeat(64),
        hostUserId: 3,
        hostOsuId: 54321,
        hostUsername: 'Host3',
      }),
    });
    const { ticket } = (await initRes.json()) as { ticket: string };
    const ws = new WebSocket(`${wsBase}/api/live/rooms/m7n8p9/ws?ticket=${ticket}`, {
      headers: { Origin: 'https://evil.example' },
    });
    const status = await new Promise<number>((resolve) => {
      ws.on('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
    });
    expect(status).toBe(403);
  });

  it('rejects malformed percent-encoded WebSocket upgrade path without crashing', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: Number(new URL(baseUrl).port),
        path: '/api/live/rooms/%/ws',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
        },
      });
      req.on('response', (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(400);
    const health = await fetch(`${baseUrl}/healthz`);
    expect(health.status).toBe(200);
  });

  it('handles non-coercible snapshot metadata without crashing the room', async () => {
    const initRes = await fetch(`${baseUrl}/internal/rooms/p2q3r4/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
      body: JSON.stringify({
        code: 'p2q3r4',
        generation: 4000,
        sessionHash: 'd'.repeat(64),
        hostUserId: 4,
        hostOsuId: 4444,
        hostUsername: 'Host4',
      }),
    });
    const { ticket } = (await initRes.json()) as { ticket: string };
    const host = createWsClient(`${wsBase}/api/live/rooms/p2q3r4/ws?ticket=${ticket}&proto=${LIVE_PROTOCOL_VERSION}&patchOps=1`);
    await host.open();
    await host.waitFor((m) => m.type === 'welcome');

    const bm = createEmptyBeatmapData() as unknown as Record<string, unknown>;
    bm.metadata = { artist: { toString: 'bad' }, title: { toString: 'bad' }, version: 'Normal', creator: 'Host4' };
    host.send({
      type: 'map-snapshot',
      snapshot: {
        mapId: 'map-meta',
        rev: 1,
        beatmap: bm as never,
        formatVersion: 14,
        sampleMap: {},
        assets: { audio: null, background: null, embeddedSamples: {} },
      },
    });
    const ack = await host.waitFor((m) => m.type === 'map-snapshot-ack' || m.type === 'error');
    expect(ack.type).toBe('map-snapshot-ack');
    const health = await fetch(`${baseUrl}/healthz`);
    expect(health.status).toBe(200);
    host.ws.close();
  });

  it('preserves unrelated directories under BLOB_DIR on init and enforces concurrent global quota', async () => {
    const storeRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'hsb-blob-quota-'));
    try {
      const keepDir = path.join(storeRoot, 'unrelated-backup');
      const orphanRoomDir = path.join(storeRoot, 'room-abcd23');
      await fsp.mkdir(keepDir, { recursive: true });
      await fsp.mkdir(orphanRoomDir, { recursive: true });
      await fsp.writeFile(path.join(keepDir, 'keep.txt'), 'ok');

      const store = new BlobStore(storeRoot, 1);
      await store.init();
      expect(await fsp.readFile(path.join(keepDir, 'keep.txt'), 'utf8')).toBe('ok');
      await expect(fsp.access(orphanRoomDir)).rejects.toThrow();

      const a = new Uint8Array([1]);
      const b = new Uint8Array([2]);
      const results = await Promise.allSettled([
        store.putSingle('abcd23', sha256(a), a),
        store.putSingle('abcd23', sha256(b), b),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      expect(store.currentTotalBytes).toBe(1);
    } finally {
      await fsp.rm(storeRoot, { recursive: true, force: true });
    }
  });

  it('rejects blob upload when room closes mid-body and leaves zero bytes', async () => {
    const init = server.roomManager.initRoom({
      code: 'c3d4e5',
      generation: 5000,
      sessionHash: 'e'.repeat(64),
      hostUserId: 5,
      hostOsuId: 5555,
      hostUsername: 'Host5',
    });
    const room = server.roomManager.getRoom('c3d4e5')!;
    const bytes = Buffer.from('x');
    const sha = sha256(bytes);

    const req = Object.assign(new PassThrough(), {
      method: 'PUT',
      url: `/api/live/rooms/c3d4e5/blobs/${sha}`,
      headers: { 'x-live-token': init.editToken, 'content-length': '1', host: '127.0.0.1' },
    }) as unknown as http.IncomingMessage;
    let statusCode = 0;
    const done = new Promise<void>((resolve) => {
      const res = {
        headersSent: false,
        setHeader() {},
        writeHead(status: number) {
          statusCode = status;
          res.headersSent = true;
        },
        end() {
          resolve();
        },
      };
      server.httpServer.emit('request', req, res as unknown as http.ServerResponse);
    });
    await new Promise((r) => setImmediate(r));
    room.close('host-closed', 5000);
    (req as unknown as PassThrough).end(bytes);
    await done;
    expect(statusCode).toBe(404);
    expect(server.blobStore.currentTotalBytes).toBe(0);
  });

  it('invalidates unused initial host edit token after host replacement and rejects expired rooms immediately', async () => {
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 1_700_000_000_000;
    nowSpy.mockImplementation(() => now);
    try {
      const init = server.roomManager.initRoom({
        code: 'f4g5h6',
        generation: 6000,
        sessionHash: 'f'.repeat(64),
        hostUserId: 6,
        hostOsuId: 6666,
        hostUsername: 'Host6',
      });
      const room = server.roomManager.getRoom('f4g5h6')!;
      const second = room.issueTicket({ userId: 6, osuId: 6666, sessionHash: '1'.repeat(64) });
      expect(second.ok).toBe(true);
      if (!second.ok) return;

      const host2 = createWsClient(`${wsBase}/api/live/rooms/f4g5h6/ws?ticket=${second.data.ticket}`);
      await host2.open();
      await host2.waitFor((m) => m.type === 'welcome');

      expect(room.verifyEditToken(init.editToken).ok).toBe(false);

      now += LIVE_ROOM_TTL_MS + 1;
      expect(server.roomManager.getRoom('f4g5h6')).toBeNull();
      host2.ws.close();
    } finally {
      nowSpy.mockRestore();
    }
  });
});
