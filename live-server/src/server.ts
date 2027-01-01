import http from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import {
  isValidLiveRoomCode,
  LIVE_BATCH_MAX_BYTES,
  LIVE_MAX_BLOB_BYTES,
  LIVE_MAX_SNAPSHOT_BYTES,
  LIVE_PROTOCOL_VERSION,
  LIVE_SHA256_RE,
} from '@shared/editor/live/protocol';
import { applyCorsHeaders, resolveCorsOrigin, verifyInternalSecret } from './auth';
import { BlobStore, BlobStoreError } from './blobStore';
import type { LiveServerConfig } from './config';
import { createMirrorRelay } from './mirrorRelay';
import type { InitRoomInput, IssueTicketInput } from './room';
import { RoomManager } from './roomManager';

const BATCH_BODY_LIMIT = LIVE_BATCH_MAX_BYTES + 32 * 1024 + 4;
const JSON_BODY_LIMIT = 256 * 1024;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(payload)),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

async function readBodyBounded(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    req.resume();
    throw new HttpError(413, '请求体过大');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new HttpError(413, '请求体过大');
    }
    chunks.push(buf);
  }
  return total === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, total);
}

function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  const body = JSON.stringify({ error: message });
  socket.write(
    `HTTP/1.1 ${status} Error\r\n` +
      `Content-Type: application/json; charset=utf-8\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      `Connection: close\r\n\r\n${body}`,
  );
  socket.destroy();
}

export interface LiveServerInstance {
  httpServer: http.Server;
  wss: WebSocketServer;
  roomManager: RoomManager;
  blobStore: BlobStore;
  start: () => Promise<{ host: string; port: number }>;
  stop: () => Promise<void>;
}

export function createLiveServer(config: LiveServerConfig, options?: { mirrorFetch?: typeof fetch }): LiveServerInstance {
  const blobStore = new BlobStore(config.blobDir, config.maxTotalBlobBytes);
  const mirrorRelay = createMirrorRelay(config, { fetchImpl: options?.mirrorFetch });
  const roomManager = new RoomManager((code) => {
    void blobStore.deleteRoom(code);
  });
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: LIVE_MAX_SNAPSHOT_BYTES + 32_768,
  });

  const handleInternal = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> => {
    if (!verifyInternalSecret(req.headers.authorization, config.secret)) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }
    const m = /^\/internal\/rooms\/([^/]+)\/(init|ticket|status|close|verify-edit-token|sync-lease)$/.exec(url.pathname);
    if (!m) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    const code = decodeURIComponent(m[1]).toLowerCase();
    const action = m[2];
    if (!isValidLiveRoomCode(code)) {
      sendJson(res, 400, { error: '房间号无效' });
      return;
    }

    if (action === 'init' && req.method === 'POST') {
      const raw = await readBodyBounded(req, JSON_BODY_LIMIT);
      const body = JSON.parse(raw.toString('utf8')) as InitRoomInput;
      if (
        !body ||
        typeof body.hostUserId !== 'number' ||
        typeof body.hostOsuId !== 'number' ||
        typeof body.sessionHash !== 'string' ||
        typeof body.generation !== 'number'
      ) {
        sendJson(res, 400, { error: '参数不合法' });
        return;
      }
      await blobStore.deleteRoom(code);
      const result = roomManager.initRoom({ ...body, code });
      sendJson(res, 200, result);
      return;
    }

    if (action === 'status' && req.method === 'GET') {
      const room = roomManager.getRoom(code);
      if (!room) {
        sendJson(res, 404, { error: '直播间不存在' });
        return;
      }
      sendJson(res, 200, room.getStatus());
      return;
    }

    if (action === 'ticket' && req.method === 'POST') {
      const room = roomManager.getRoom(code);
      if (!room) {
        sendJson(res, 404, { error: '直播间不存在或已结束' });
        return;
      }
      const raw = await readBodyBounded(req, JSON_BODY_LIMIT);
      const body = JSON.parse(raw.toString('utf8')) as IssueTicketInput;
      const result = room.issueTicket(body);
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error });
        return;
      }
      sendJson(res, 200, result.data);
      return;
    }

    if (action === 'close' && req.method === 'POST') {
      const room = roomManager.getRoom(code);
      if (!room) {
        await blobStore.deleteRoom(code);
        sendJson(res, 200, { ok: true });
        return;
      }
      const genRaw = url.searchParams.get('generation');
      const expectedGen = genRaw !== null && Number.isFinite(Number(genRaw)) ? Number(genRaw) : undefined;
      room.close('host-closed', expectedGen);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (action === 'verify-edit-token' && req.method === 'POST') {
      const room = roomManager.getRoom(code);
      if (!room) {
        sendJson(res, 404, { ok: false });
        return;
      }
      const raw = await readBodyBounded(req, JSON_BODY_LIMIT);
      const body = JSON.parse(raw.toString('utf8')) as { token?: string };
      const verified = room.verifyEditToken(body?.token);
      if (!verified.ok) {
        sendJson(res, verified.status, { ok: false });
        return;
      }
      sendJson(res, 200, { ok: true, clientId: verified.clientId });
      return;
    }

    if (action === 'sync-lease' && req.method === 'POST') {
      const room = roomManager.getRoom(code);
      if (!room) {
        sendJson(res, 404, { error: '直播间已结束' });
        return;
      }
      room.touchLease();
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 405, { error: 'Method Not Allowed' });
  };

  const handlePublicBlob = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> => {
    const corsOrigin = resolveCorsOrigin(req.headers.origin, config);
    applyCorsHeaders(res, corsOrigin);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const checkMatch = /^\/api\/live\/rooms\/([^/]+)\/blobs\/check$/.exec(url.pathname);
    if (checkMatch && req.method === 'POST') {
      const code = decodeURIComponent(checkMatch[1]).toLowerCase();
      const room = roomManager.getRoom(code);
      if (!room) {
        sendJson(res, 404, { error: '直播间不存在或已结束' });
        return;
      }
      const token = typeof req.headers['x-live-token'] === 'string' ? req.headers['x-live-token'].trim() : '';
      if (!room.verifyEditToken(token).ok) {
        sendJson(res, 403, { error: '无权上传直播资源' });
        return;
      }
      const raw = await readBodyBounded(req, JSON_BODY_LIMIT);
      const body = JSON.parse(raw.toString('utf8')) as { hashes?: unknown };
      if (!body || !Array.isArray(body.hashes) || body.hashes.length > 300) {
        sendJson(res, 400, { error: '参数不合法' });
        return;
      }
      const result = blobStore.check(code, body.hashes as string[]);
      sendJson(res, 200, result);
      return;
    }

    const batchMatch = /^\/api\/live\/rooms\/([^/]+)\/blobs\/batch$/.exec(url.pathname);
    if (batchMatch && req.method === 'POST') {
      const code = decodeURIComponent(batchMatch[1]).toLowerCase();
      const room = roomManager.getRoom(code);
      if (!room) {
        sendJson(res, 404, { error: '直播间不存在或已结束' });
        return;
      }
      const token = typeof req.headers['x-live-token'] === 'string' ? req.headers['x-live-token'].trim() : '';
      if (!room.verifyEditToken(token).ok) {
        sendJson(res, 403, { error: '无权上传直播资源' });
        return;
      }
      const body = await readBodyBounded(req, BATCH_BODY_LIMIT);
      if (roomManager.getRoom(code) !== room) {
        sendJson(res, 404, { error: '直播间不存在或已结束' });
        return;
      }
      if (!room.verifyEditToken(token).ok) {
        sendJson(res, 403, { error: '无权上传直播资源' });
        return;
      }
      const result = await blobStore.putBatch(code, body);
      if (roomManager.getRoom(code) !== room) {
        await blobStore.deleteRoom(code);
        sendJson(res, 404, { error: '直播间不存在或已结束' });
        return;
      }
      room.touchLease();
      sendJson(res, result.uploaded.length > 0 ? 201 : 200, result);
      return;
    }

    const singleMatch = /^\/api\/live\/rooms\/([^/]+)\/blobs\/([^/]+)$/.exec(url.pathname);
    if (singleMatch) {
      const code = decodeURIComponent(singleMatch[1]).toLowerCase();
      const sha256 = decodeURIComponent(singleMatch[2]).toLowerCase();
      if (!LIVE_SHA256_RE.test(sha256)) {
        sendJson(res, 400, { error: '无效的文件哈希' });
        return;
      }
      const room = roomManager.getRoom(code);
      if (!room) {
        sendJson(res, 404, { error: '直播间不存在或已结束' });
        return;
      }
      if (req.method === 'PUT') {
        const token = typeof req.headers['x-live-token'] === 'string' ? req.headers['x-live-token'].trim() : '';
        if (!room.verifyEditToken(token).ok) {
          sendJson(res, 403, { error: '无权上传直播资源' });
          return;
        }
        const body = await readBodyBounded(req, LIVE_MAX_BLOB_BYTES);
        if (roomManager.getRoom(code) !== room) {
          sendJson(res, 404, { error: '直播间不存在或已结束' });
          return;
        }
        if (!room.verifyEditToken(token).ok) {
          sendJson(res, 403, { error: '无权上传直播资源' });
          return;
        }
        const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined;
        const result = await blobStore.putSingle(code, sha256, body, contentType);
        if (roomManager.getRoom(code) !== room) {
          await blobStore.deleteRoom(code);
          sendJson(res, 404, { error: '直播间不存在或已结束' });
          return;
        }
        room.touchLease();
        sendJson(res, result.deduplicated ? 200 : 201, result);
        return;
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        const opened = blobStore.openReadStream(code, sha256, req.method, req.headers.range);
        if (opened.status === 404) {
          sendJson(res, 404, { error: '直播资源不存在或直播间已结束' });
          return;
        }
        if (opened.status === 416) {
          res.writeHead(416, { 'Content-Range': `bytes */${opened.total}` });
          res.end();
          return;
        }
        res.writeHead(opened.status, opened.headers);
        if (!opened.stream) {
          res.end();
          return;
        }
        opened.stream.on('error', () => {
          if (!res.headersSent) {
            sendJson(res, 500, { error: '读取资源失败' });
          } else {
            res.destroy();
          }
        });
        req.on('close', () => opened.stream?.destroy());
        opened.stream.pipe(res);
        return;
      }
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return;
    }

    sendJson(res, 404, { error: 'not found' });
  };

  const httpServer = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
        sendJson(res, 200, {
          ok: true,
          rooms: roomManager.roomCount,
          connections: roomManager.totalConnections,
          blobBytes: blobStore.currentTotalBytes,
        });
        return;
      }
      if (url.pathname.startsWith('/internal/')) {
        await handleInternal(req, res, url);
        return;
      }
      if (url.pathname.startsWith('/api/mirror/')) {
        await mirrorRelay.handleRequest(req, res, url);
        return;
      }
      if (url.pathname.startsWith('/api/live/')) {
        await handlePublicBlob(req, res, url);
        return;
      }
      sendJson(res, 404, { error: 'not found' });
    })().catch((err: unknown) => {
      if (err instanceof BlobStoreError || err instanceof HttpError) {
        if (!res.headersSent) sendJson(res, err.status, { error: err.message });
        return;
      }
      if (err instanceof SyntaxError) {
        if (!res.headersSent) sendJson(res, 400, { error: 'JSON 解析失败' });
        return;
      }
      console.error('[live-server] request error', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal Server Error' });
    });
  });

  httpServer.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const m = /^\/api\/live\/rooms\/([^/]+)\/ws$/.exec(url.pathname);
      if (!m) {
        rejectUpgrade(socket, 404, 'not found');
        return;
      }
      const origin = req.headers.origin;
      if (origin && !resolveCorsOrigin(origin, config)) {
        rejectUpgrade(socket, 403, 'Origin not allowed');
        return;
      }
      const code = decodeURIComponent(m[1]).toLowerCase();
      const room = roomManager.getRoom(code);
      if (!room) {
        rejectUpgrade(socket, 404, '直播间不存在或已结束');
        return;
      }
      const ticket = url.searchParams.get('ticket') ?? '';
      const check = room.canAcceptTicket(ticket);
      if (!check.ok) {
        rejectUpgrade(socket, check.status, check.error);
        return;
      }
      const caps = {
        fullTiming: url.searchParams.get('fullTiming') === '1',
        libraryPipe: url.searchParams.get('libraryPipe') === '1',
        patchOps:
          url.searchParams.get('proto') === String(LIVE_PROTOCOL_VERSION) &&
          url.searchParams.get('patchOps') === '1',
      };
      wss.handleUpgrade(req, socket, head, (ws) => {
        room.attachSocket(ws, check.pending, caps);
      });
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
    }
  });

  return {
    httpServer,
    wss,
    roomManager,
    blobStore,
    async start() {
      await blobStore.init();
      roomManager.startSweep(config.roomSweepIntervalMs);
      await new Promise<void>((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(config.port, config.host, () => {
          httpServer.off('error', reject);
          resolve();
        });
      });
      const addr = httpServer.address();
      if (addr && typeof addr === 'object') {
        return { host: addr.address, port: addr.port };
      }
      return { host: config.host, port: config.port };
    },
    async stop() {
      roomManager.stopSweep();
      roomManager.closeAll('server-shutdown');
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
