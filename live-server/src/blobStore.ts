import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  isValidLiveRoomCode,
  LIVE_BATCH_ITEM_MAX_BYTES,
  LIVE_BATCH_MAX_BYTES,
  LIVE_BATCH_MAX_ITEMS,
  LIVE_MAX_BLOB_BYTES,
  LIVE_MAX_ROOM_BLOBS,
  LIVE_MAX_ROOM_BYTES,
  LIVE_SHA256_RE,
} from '@shared/editor/live/protocol';

const BATCH_HEADER_MAX_BYTES = 32 * 1024;
const ROOM_DIR_RE = /^room-[23456789abcdefghjkmnpqrstuvwxyz]{4,12}$/;

const ALLOWED_LIVE_CONTENT_TYPES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/ogg',
  'audio/flac',
  'audio/webm',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/bmp',
  'image/gif',
  'application/json',
  'application/octet-stream',
]);

export function sanitizeLiveContentType(raw: unknown): string {
  const base =
    typeof raw === 'string'
      ? raw.split(';')[0]?.trim().toLowerCase() || 'application/octet-stream'
      : 'application/octet-stream';
  return ALLOWED_LIVE_CONTENT_TYPES.has(base) ? base : 'application/octet-stream';
}

export class BlobStoreError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface BlobEntry {
  size: number;
  contentType: string;
  createdAt: number;
}

export type BlobOpenResult =
  | { status: 404 }
  | { status: 416; total: number }
  | {
      status: 200 | 206;
      headers: Record<string, string>;
      stream: fs.ReadStream | null;
      total: number;
    };

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export class BlobStore {
  private readonly rootDir: string;
  private readonly maxTotalBytes: number;
  private readonly rooms = new Map<string, Map<string, BlobEntry>>();
  private readonly roomBytes = new Map<string, number>();
  private totalBytes = 0;

  constructor(rootDir: string, maxTotalBytes: number) {
    this.rootDir = path.resolve(rootDir);
    this.maxTotalBytes = maxTotalBytes;
  }

  get currentTotalBytes(): number {
    return this.totalBytes;
  }

  async init(): Promise<void> {
    await fsp.mkdir(this.rootDir, { recursive: true });
    const entries = await fsp.readdir(this.rootDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && ROOM_DIR_RE.test(entry.name)) {
        const target = path.join(this.rootDir, entry.name);
        if (path.dirname(target) === this.rootDir) {
          await fsp.rm(target, { recursive: true, force: true });
        }
      }
    }
    this.rooms.clear();
    this.roomBytes.clear();
    this.totalBytes = 0;
  }

  private assertValidRoom(code: string): string {
    const normalized = code.toLowerCase();
    if (!isValidLiveRoomCode(normalized)) {
      throw new BlobStoreError(400, '房间号无效');
    }
    return normalized;
  }

  private assertValidSha(sha256: string): string {
    if (!LIVE_SHA256_RE.test(sha256)) {
      throw new BlobStoreError(400, '无效的文件哈希');
    }
    return sha256;
  }

  private roomDirPath(code: string): string {
    const dir = path.resolve(this.rootDir, `room-${code}`);
    if (path.dirname(dir) !== this.rootDir) {
      throw new BlobStoreError(400, '房间路径无效');
    }
    return dir;
  }

  private blobFilePath(code: string, sha256: string): string {
    const dir = this.roomDirPath(code);
    const file = path.resolve(dir, sha256);
    if (path.dirname(file) !== dir) {
      throw new BlobStoreError(400, '文件路径无效');
    }
    return file;
  }

  check(rawCode: string, hashes: readonly string[]): { existing: string[]; missing: string[] } {
    const code = this.assertValidRoom(rawCode);
    const unique = [...new Set(hashes.filter((h) => typeof h === 'string' && LIVE_SHA256_RE.test(h)))];
    const index = this.rooms.get(code);
    const existing: string[] = [];
    const missing: string[] = [];
    for (const h of unique) {
      if (index?.has(h)) existing.push(h);
      else missing.push(h);
    }
    return { existing, missing };
  }

  async putSingle(
    rawCode: string,
    sha256: string,
    bytes: Uint8Array,
    rawContentType?: string,
  ): Promise<{ sha256: string; size: number; deduplicated: boolean }> {
    const code = this.assertValidRoom(rawCode);
    this.assertValidSha(sha256);
    if (bytes.byteLength > LIVE_MAX_BLOB_BYTES) {
      throw new BlobStoreError(413, `单个直播资源不能超过 ${Math.round(LIVE_MAX_BLOB_BYTES / 1048576)} MB`);
    }
    const existing = this.rooms.get(code)?.get(sha256);
    if (existing) {
      return { sha256, size: existing.size, deduplicated: true };
    }
    const actual = sha256Hex(bytes);
    if (actual !== sha256) {
      throw new BlobStoreError(400, '文件校验和不匹配');
    }
    const contentType = sanitizeLiveContentType(rawContentType);
    return this.commitBytes(code, sha256, bytes, contentType);
  }

  async putBatch(
    rawCode: string,
    body: Uint8Array,
  ): Promise<{ uploaded: string[]; deduplicated: string[] }> {
    const code = this.assertValidRoom(rawCode);
    if (body.byteLength < 6) {
      throw new BlobStoreError(400, '批量上传载荷格式错误');
    }
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const headerLen = view.getUint32(0, false);
    if (headerLen < 2 || headerLen > BATCH_HEADER_MAX_BYTES || 4 + headerLen > body.byteLength) {
      throw new BlobStoreError(400, '批量上传头部长度不合法');
    }
    let header: { items?: unknown } | null = null;
    try {
      header = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + headerLen))) as { items?: unknown };
    } catch {
      throw new BlobStoreError(400, '批量上传头部解析失败');
    }
    if (!header || !Array.isArray(header.items) || header.items.length === 0 || header.items.length > LIVE_BATCH_MAX_ITEMS) {
      throw new BlobStoreError(400, `单次批量上传最多支持 ${LIVE_BATCH_MAX_ITEMS} 个文件`);
    }

    const parsed: Array<{ sha256: string; size: number; contentType: string; bytes: Uint8Array }> = [];
    let offset = 4 + headerLen;
    let totalPayloadBytes = 0;
    for (const rawItem of header.items) {
      if (!rawItem || typeof rawItem !== 'object') {
        throw new BlobStoreError(400, '批量上传条目格式错误');
      }
      const it = rawItem as { sha256?: unknown; size?: unknown; contentType?: unknown };
      if (typeof it.sha256 !== 'string' || !LIVE_SHA256_RE.test(it.sha256)) {
        throw new BlobStoreError(400, '无效的文件哈希');
      }
      const size = typeof it.size === 'number' ? it.size : NaN;
      if (!Number.isInteger(size) || size < 0 || size > LIVE_BATCH_ITEM_MAX_BYTES) {
        throw new BlobStoreError(400, '批量上传单文件体积超出限制');
      }
      if (offset + size > body.byteLength) {
        throw new BlobStoreError(400, '批量上传载荷截断');
      }
      totalPayloadBytes += size;
      if (totalPayloadBytes > LIVE_BATCH_MAX_BYTES) {
        throw new BlobStoreError(413, `批量上传单次不能超过 ${Math.round(LIVE_BATCH_MAX_BYTES / 1048576)} MB`);
      }
      parsed.push({
        sha256: it.sha256,
        size,
        contentType: sanitizeLiveContentType(it.contentType),
        bytes: body.subarray(offset, offset + size),
      });
      offset += size;
    }
    if (offset !== body.byteLength) {
      throw new BlobStoreError(400, '批量上传存在多余尾随字节');
    }

    const index = this.rooms.get(code);
    const deduplicated: string[] = [];
    const toInsert: typeof parsed = [];
    const seenInBatch = new Set<string>();
    let newBytes = 0;
    for (const item of parsed) {
      if (index?.has(item.sha256)) {
        if (!deduplicated.includes(item.sha256)) deduplicated.push(item.sha256);
        continue;
      }
      if (seenInBatch.has(item.sha256)) continue;
      seenInBatch.add(item.sha256);
      toInsert.push(item);
      newBytes += item.size;
    }

    if (toInsert.length === 0) {
      return { uploaded: [], deduplicated };
    }

    const currentCount = index?.size ?? 0;
    const currentRoomBytes = this.roomBytes.get(code) ?? 0;
    if (currentCount + toInsert.length > LIVE_MAX_ROOM_BLOBS) {
      throw new BlobStoreError(413, `单场直播临时文件数量已达上限（${LIVE_MAX_ROOM_BLOBS} 个）`);
    }
    if (currentRoomBytes + newBytes > LIVE_MAX_ROOM_BYTES) {
      throw new BlobStoreError(413, `单场直播临时资源总量不能超过 ${Math.round(LIVE_MAX_ROOM_BYTES / 1048576)} MB`);
    }
    if (this.totalBytes + newBytes > this.maxTotalBytes) {
      throw new BlobStoreError(507, '服务器临时存储空间已满');
    }

    for (const item of toInsert) {
      if (sha256Hex(item.bytes) !== item.sha256) {
        throw new BlobStoreError(400, '文件校验和不匹配');
      }
    }

    const uploaded: string[] = [];
    for (const item of toInsert) {
      const result = await this.commitBytes(code, item.sha256, item.bytes, item.contentType);
      if (result.deduplicated) deduplicated.push(item.sha256);
      else uploaded.push(item.sha256);
    }
    return { uploaded, deduplicated };
  }

  private async commitBytes(
    code: string,
    sha256: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<{ sha256: string; size: number; deduplicated: boolean }> {
    let index = this.rooms.get(code);
    const existing = index?.get(sha256);
    if (existing) {
      return { sha256, size: existing.size, deduplicated: true };
    }
    const currentCount = index?.size ?? 0;
    const currentRoomBytes = this.roomBytes.get(code) ?? 0;
    if (currentCount >= LIVE_MAX_ROOM_BLOBS) {
      throw new BlobStoreError(413, `单场直播临时文件数量已达上限（${LIVE_MAX_ROOM_BLOBS} 个）`);
    }
    if (currentRoomBytes + bytes.byteLength > LIVE_MAX_ROOM_BYTES) {
      throw new BlobStoreError(413, `单场直播临时资源总量不能超过 ${Math.round(LIVE_MAX_ROOM_BYTES / 1048576)} MB`);
    }
    if (this.totalBytes + bytes.byteLength > this.maxTotalBytes) {
      throw new BlobStoreError(507, '服务器临时存储空间已满');
    }

    if (!index) {
      index = new Map();
      this.rooms.set(code, index);
    }
    const reserved: BlobEntry = { size: bytes.byteLength, contentType, createdAt: Date.now() };
    index.set(sha256, reserved);
    this.roomBytes.set(code, currentRoomBytes + bytes.byteLength);
    this.totalBytes += bytes.byteLength;

    const dir = this.roomDirPath(code);
    const tmpPath = path.join(dir, `.tmp-${crypto.randomUUID()}`);
    const finalPath = this.blobFilePath(code, sha256);
    try {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(tmpPath, bytes);
      if (this.rooms.get(code)?.get(sha256) !== reserved) {
        await fsp.rm(tmpPath, { force: true }).catch(() => {});
        await fsp.rm(finalPath, { force: true }).catch(() => {});
        throw new BlobStoreError(404, '直播间不存在或已结束');
      }
      await fsp.rename(tmpPath, finalPath);
      if (this.rooms.get(code)?.get(sha256) !== reserved) {
        await fsp.rm(finalPath, { force: true }).catch(() => {});
        throw new BlobStoreError(404, '直播间不存在或已结束');
      }
      return { sha256, size: bytes.byteLength, deduplicated: false };
    } catch (err) {
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
      const curIndex = this.rooms.get(code);
      if (curIndex?.get(sha256) === reserved) {
        curIndex.delete(sha256);
        const nextRoomBytes = Math.max(0, (this.roomBytes.get(code) ?? 0) - reserved.size);
        if (curIndex.size === 0 && nextRoomBytes === 0) {
          this.rooms.delete(code);
          this.roomBytes.delete(code);
        } else {
          this.roomBytes.set(code, nextRoomBytes);
        }
        this.totalBytes = Math.max(0, this.totalBytes - reserved.size);
      }
      throw err;
    }
  }

  openReadStream(
    rawCode: string,
    sha256: string,
    method: 'GET' | 'HEAD',
    rangeHeader?: string,
  ): BlobOpenResult {
    const code = this.assertValidRoom(rawCode);
    this.assertValidSha(sha256);
    const entry = this.rooms.get(code)?.get(sha256);
    if (!entry) return { status: 404 };
    const filePath = this.blobFilePath(code, sha256);
    if (!fs.existsSync(filePath)) return { status: 404 };

    const commonHeaders: Record<string, string> = {
      'Content-Type': sanitizeLiveContentType(entry.contentType),
      'Content-Disposition': 'attachment',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=3600, immutable',
    };

    if (method === 'HEAD') {
      return {
        status: 200,
        headers: { ...commonHeaders, 'Content-Length': String(entry.size) },
        stream: null,
        total: entry.size,
      };
    }

    if (rangeHeader) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (m && (m[1] || m[2])) {
        const total = entry.size;
        const start = m[1] ? Number(m[1]) : Math.max(0, total - Number(m[2]));
        let end = m[2] ? (m[1] ? Number(m[2]) : total - 1) : total - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
          return { status: 416, total };
        }
        end = Math.min(end, total - 1);
        const length = end - start + 1;
        const stream = fs.createReadStream(filePath, { start, end });
        return {
          status: 206,
          headers: {
            ...commonHeaders,
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': String(length),
          },
          stream,
          total,
        };
      }
    }

    return {
      status: 200,
      headers: { ...commonHeaders, 'Content-Length': String(entry.size) },
      stream: fs.createReadStream(filePath),
      total: entry.size,
    };
  }

  async deleteRoom(rawCode: string): Promise<void> {
    if (!isValidLiveRoomCode(rawCode.toLowerCase())) return;
    const code = rawCode.toLowerCase();
    const bytes = this.roomBytes.get(code) ?? 0;
    this.rooms.delete(code);
    this.roomBytes.delete(code);
    this.totalBytes = Math.max(0, this.totalBytes - bytes);
    const dir = this.roomDirPath(code);
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
