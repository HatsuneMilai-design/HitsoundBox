/* eslint-disable @typescript-eslint/no-explicit-any -- 隔离 D1/R2 接口适配器 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MULTIPART_SCHEMA, MULTIPART_PART_BYTES, MULTIPART_TTL_MS,
  createMultipartSession, storeMultipartPart, completeMultipartSession,
  abortMultipartSession, cleanupExpiredMultipartSessions,
  reservedMultipartBytes,
} from '../../cloud/src/multipartUploadSessions';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const sql of MULTIPART_SCHEMA) sqlite.exec(sql);
  let failPartWrite = false;
  const db = {
    prepare(sql: string) {
      let args: any[] = [];
      const stmt: any = {
        bind(...values: any[]) { args = values; return stmt; },
        async run() { if (failPartWrite && sql.startsWith('INSERT INTO multipart_upload_parts')) throw new Error('D1 temporarily unavailable'); const r = sqlite.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
        async first() { return sqlite.prepare(sql).get(...args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...args) }; },
      };
      return stmt;
    },
    async batch(stmts: any[]) { sqlite.exec('BEGIN'); try { const r = []; for (const s of stmts) r.push(await s.run()); sqlite.exec('COMMIT'); return r; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } },
  };
  let failAbort = false;
  let failDelete = false;
  let missingUploadMessage = 'NoSuchUpload';
  const uploads = new Map<string, Map<number, { bytes: Uint8Array; etag: string }>>();
  const objects = new Map<string, number>();
  const uploadPart = vi.fn(async (key: string, n: number, bytes: Uint8Array) => { if (!uploads.has(key)) throw new Error('NoSuchUpload'); const etag = crypto.randomUUID(); uploads.get(key)!.set(n, { bytes, etag }); return { partNumber: n, etag }; });
  const bucket = {
    createMultipartUpload: vi.fn(async (key: string) => { uploads.set(key, new Map()); return { uploadId: crypto.randomUUID() }; }),
    resumeMultipartUpload(key: string) {
      return {
        uploadPart: (n: number, bytes: Uint8Array) => uploadPart(key, n, bytes),
        async complete(parts: any[]) { if (!uploads.has(key)) throw new Error('NoSuchUpload'); objects.set(key, parts.reduce((a, p) => a + uploads.get(key)!.get(p.partNumber)!.bytes.length, 0)); uploads.delete(key); },
        async abort() { if (failAbort) throw new Error('temporary R2 failure'); if (!uploads.delete(key)) throw new Error(missingUploadMessage); },
      };
    },
    async head(key: string) { return objects.has(key) ? { size: objects.get(key) } : null; },
    async delete(key: string) { if (failDelete) throw new Error('temporary delete failure'); objects.delete(key); },
  };
  const env = { DB: db, SOUNDS: bucket } as any;
  const sessions = () => sqlite.prepare('SELECT * FROM multipart_upload_sessions').all() as any[];
  const parts = () => sqlite.prepare('SELECT * FROM multipart_upload_parts').all() as any[];
  return { env, sqlite, bucket, uploadPart, sessions, parts, uploads, objects,
    setFailAbort: (v: boolean) => { failAbort = v; }, setFailDelete: (v: boolean) => { failDelete = v; },
    setFailPartWrite: (v: boolean) => { failPartWrite = v; }, setMissingUploadMessage: (v: string) => { missingUploadMessage = v; } };
}

describe('账号绑定的分片任务与配额预留', () => {
  let f: ReturnType<typeof fixture>;
  beforeEach(() => { f = fixture(); });
  afterEach(() => { vi.restoreAllMocks(); f.sqlite.close(); });
  const create = (f: ReturnType<typeof fixture>, size = 5, user = 1, cap: number | null = 100, used = 0, now = Date.now()) => createMultipartSession(f.env, user, size, used, cap, now);
  const put = (f: ReturnType<typeof fixture>, s: any, bytes: Uint8Array, n = 1, user = 1) => storeMultipartPart(f.env, user, s.key, s.uploadId, n, new Request('https://local.test', { method: 'POST', body: bytes }));

  it('并发 create 以单条条件写入原子预留，不突破总字节', async () => {
    const r = await Promise.allSettled([create(f, 6, 1, 10), create(f, 6, 1, 10)]);
    expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(1);
    expect(f.sessions()).toHaveLength(1);
    expect(f.uploads.size).toBe(1);
  });
  it('持久库用量与所有活跃任务预留一起参与配额', async () => {
    await expect(create(f, 6, 1, 10, 5)).rejects.toMatchObject({ status: 413 });
    expect(f.sessions()).toHaveLength(0);
    expect(f.uploads.size).toBe(0);
  });
  it('每账号最多三个活动任务，其他账号独立', async () => {
    await create(f); await create(f); await create(f);
    await expect(create(f)).rejects.toMatchObject({ status: 429 });
    await expect(create(f, 5, 2)).resolves.toBeTruthy();
  });
  it('已知 key/uploadId 的另一用户不能写片、完成或取消', async () => {
    const s = await create(f);
    await expect(put(f, s, new Uint8Array(5), 1, 2)).rejects.toMatchObject({ status: 404 });
    await expect(abortMultipartSession(f.env, 2, s.key, s.uploadId)).rejects.toMatchObject({ status: 404 });
    await expect(completeMultipartSession(f.env, 2, s.key, s.uploadId, [], async () => ({}))).rejects.toMatchObject({ status: 404 });
    expect(f.sessions()).toHaveLength(1);
  });
  it('超长流读取立即取消，不写入 R2，并清理任务', async () => {
    const s = await create(f);
    const cancel = vi.fn();
    const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(6)); }, cancel });
    await expect(storeMultipartPart(f.env, 1, s.key, s.uploadId, 1, new Request('https://local.test', { method: 'POST', body: stream, duplex: 'half' } as any))).rejects.toMatchObject({ status: 413 });
    expect(cancel).toHaveBeenCalledOnce();
    expect(f.parts()).toHaveLength(0);
    expect(f.uploads.size).toBe(0);
    expect(f.sessions()).toHaveLength(0);
  });
  it('短片失败不占用 R2，未声明的序号拒绝', async () => {
    const s = await create(f);
    await expect(put(f, s, new Uint8Array(4))).rejects.toMatchObject({ status: 422 });
    const t = await create(f);
    await expect(put(f, t, new Uint8Array(5), 2)).rejects.toMatchObject({ status: 422 });
  });
  it('同一成功片重试返回原 etag，不再读取字节或写入 R2', async () => {
    const s = await create(f);
    const a = await put(f, s, new Uint8Array(5));
    const b = await put(f, s, new Uint8Array(5));
    expect(a.etag).toBe(b.etag);
    expect(f.uploadPart).toHaveBeenCalledOnce();
    expect(f.parts()).toHaveLength(1);
    expect(f.parts()[0].size).toBe(5);
    expect(f.sessions()[0].declared_size).toBe(5);
  });
  it('完整片表及真实总长通过后才处理归档，成功删除 R2 再释放', async () => {
    const s = await create(f);
    const p = await put(f, s, new Uint8Array(5));
    const process = vi.fn(async () => ({ ok: true }));
    await expect(completeMultipartSession(f.env, 1, s.key, s.uploadId, [p], process)).resolves.toEqual({ ok: true });
    expect(process).toHaveBeenCalledOnce();
    expect(f.sessions()).toHaveLength(0);
    expect(f.objects.size).toBe(0);
  });
  it('拒绝漏片和伪造 etag，不调用归档处理', async () => {
    const s = await create(f);
    await put(f, s, new Uint8Array(5));
    const process = vi.fn();
    await expect(completeMultipartSession(f.env, 1, s.key, s.uploadId, [{ partNumber: 1, etag: 'fake' }], process)).rejects.toMatchObject({ status: 422 });
    expect(process).not.toHaveBeenCalled();
    expect(f.sessions()).toHaveLength(0);
  });
  it('abort 失败保留待清理任务和预留，后续清理成功才释放', async () => {
    const s = await create(f, 6, 1, 10);
    f.setFailAbort(true);
    await expect(abortMultipartSession(f.env, 1, s.key, s.uploadId)).rejects.toMatchObject({ status: 503 });
    expect(f.sessions()[0].state).toBe('cleanup');
    await expect(create(f, 5, 1, 10)).rejects.toMatchObject({ status: 503 });
    f.setFailAbort(false);
    await cleanupExpiredMultipartSessions(f.env);
    expect(f.sessions()).toHaveLength(0);
  });
  it('已完成对象 delete 失败仍保留清理记录及配额', async () => {
    const s = await create(f);
    const p = await put(f, s, new Uint8Array(5));
    f.setFailDelete(true);
    await expect(completeMultipartSession(f.env, 1, s.key, s.uploadId, [p], async () => ({}))).rejects.toMatchObject({ status: 503 });
    expect(f.sessions()[0].state).toBe('cleanup');
    expect(f.objects.size).toBe(1);
    f.setFailDelete(false);
    await cleanupExpiredMultipartSessions(f.env);
    expect(f.sessions()).toHaveLength(0);
  });
  it('过期清理从 D1 找到未完成任务，不依赖 R2 list', async () => {
    const now = Date.now();
    await create(f, 5, 1, 100, 0, now - MULTIPART_TTL_MS - 1);
    await cleanupExpiredMultipartSessions(f.env, now);
    expect(f.sessions()).toHaveLength(0);
    expect(f.uploads.size).toBe(0);
  });
  it('同任务片锁阻止并发 part/abort，锁过期只允许清理', async () => {
    const s = await create(f);
    f.sqlite.prepare("UPDATE multipart_upload_sessions SET state='busy',lock_token='held',lease_until=? WHERE key=?").run(Date.now() + 60_000, s.key);
    await expect(put(f, s, new Uint8Array(5))).rejects.toMatchObject({ status: 409 });
    await expect(abortMultipartSession(f.env, 1, s.key, s.uploadId)).rejects.toMatchObject({ status: 409 });
    f.sqlite.prepare('UPDATE multipart_upload_sessions SET lease_until=0 WHERE key=?').run(s.key);
    await cleanupExpiredMultipartSessions(f.env);
    expect(f.sessions()).toHaveLength(0);
  });
  it('前一片固定10MiB，末片等于剩余声明长度', async () => {
    const s = await create(f, MULTIPART_PART_BYTES + 3, 1, null);
    await put(f, s, new Uint8Array(MULTIPART_PART_BYTES));
    await put(f, s, new Uint8Array(3), 2);
    expect(f.parts().map(p => p.size)).toEqual([MULTIPART_PART_BYTES, 3]);
  });
  it('主动取消已过期任务也清理 R2 和预算', async () => {
    const s = await create(f, 5, 1, 100, 0, Date.now() - MULTIPART_TTL_MS - 1);
    await expect(abortMultipartSession(f.env, 1, s.key, s.uploadId)).resolves.toBeUndefined();
    expect(f.uploads.size).toBe(0);
    expect(f.sessions()).toHaveLength(0);
  });
  it.each([[], null, {}])('空或非法 complete 清单会清理已绑定任务：%j', async raw => {
    const s = await create(f);
    await expect(completeMultipartSession(f.env, 1, s.key, s.uploadId, raw, vi.fn())).rejects.toMatchObject({ status: 422 });
    expect(f.uploads.size).toBe(0);
    expect(f.sessions()).toHaveLength(0);
  });
  it('R2 的实际不存在错误文本可确认清理，其他异常保留预算', async () => {
    const s = await create(f);
    f.uploads.delete(s.key);
    f.setMissingUploadMessage('R2 abortMultipartUpload: The specified multipart upload does not exist. (10024)');
    await expect(abortMultipartSession(f.env, 1, s.key, s.uploadId)).resolves.toBeUndefined();
    expect(f.sessions()).toHaveLength(0);
  });
  it('真实悬停中的 uploadPart 阻止并发取消或另一片', async () => {
    const s = await create(f);
    let resume!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>(r => { resume = r; });
    const started = new Promise<void>(r => { entered = r; });
    const write = f.uploadPart.getMockImplementation()!;
    f.uploadPart.mockImplementationOnce(async (...args) => { entered(); await blocked; return write(...args); });
    const first = put(f, s, new Uint8Array(5));
    await started;
    await expect(abortMultipartSession(f.env, 1, s.key, s.uploadId)).rejects.toMatchObject({ status: 409 });
    await expect(put(f, s, new Uint8Array(5))).rejects.toMatchObject({ status: 409 });
    resume();
    await expect(first).resolves.toMatchObject({ partNumber: 1 });
    expect(f.uploadPart).toHaveBeenCalledOnce();
  });
  it('R2 已写成功但 D1 登记失败会中止任务，不留下免费分片', async () => {
    const s = await create(f);
    f.setFailPartWrite(true);
    await expect(put(f, s, new Uint8Array(5))).rejects.toThrow('D1 temporarily unavailable');
    expect(f.uploadPart).toHaveBeenCalledOnce();
    expect(f.uploads.size).toBe(0);
    expect(f.sessions()).toHaveLength(0);
  });
  it('真实悬停 complete 的归档处理期间，取消和逐片写入均互斥', async () => {
    const s = await create(f);
    const p = await put(f, s, new Uint8Array(5));
    let resume!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>(r => { resume = r; });
    const started = new Promise<void>(r => { entered = r; });
    const completing = completeMultipartSession(f.env, 1, s.key, s.uploadId, [p], async () => { entered(); await blocked; return { ok: true }; });
    await started;
    await expect(abortMultipartSession(f.env, 1, s.key, s.uploadId)).rejects.toMatchObject({ status: 409 });
    await expect(put(f, s, new Uint8Array(5))).rejects.toMatchObject({ status: 409 });
    resume();
    await expect(completing).resolves.toEqual({ ok: true });
    expect(f.sessions()).toHaveLength(0);
  });
  it('归档处理失败包括 503 时仍回收原包和预留', async () => {
    const s = await create(f);
    const p = await put(f, s, new Uint8Array(5));
    const error = Object.assign(new Error('scan temporarily unavailable'), { status: 503 });
    await expect(completeMultipartSession(f.env, 1, s.key, s.uploadId, [p], async () => { throw error; })).rejects.toBe(error);
    expect(f.sessions()).toHaveLength(0);
    expect(f.objects.size).toBe(0);
  });
  it('R2 complete 后 head 异常会回收已完成原包和预留', async () => {
    const s = await create(f);
    const p = await put(f, s, new Uint8Array(5));
    vi.spyOn(f.bucket, 'head').mockRejectedValueOnce(new Error('head temporarily unavailable'));
    const process = vi.fn();
    await expect(completeMultipartSession(f.env, 1, s.key, s.uploadId, [p], process)).rejects.toThrow('head temporarily unavailable');
    expect(process).not.toHaveBeenCalled();
    expect(f.sessions()).toHaveLength(0);
    expect(f.objects.size).toBe(0);
  });
  it('超过两分钟的扫描仍持有保守租约，未被 janitor 删除', async () => {
    const started = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(started);
    const s = await create(f);
    const p = await put(f, s, new Uint8Array(5));
    await expect(completeMultipartSession(f.env, 1, s.key, s.uploadId, [p], async () => {
      now.mockReturnValue(started + 3 * 60_000);
      await cleanupExpiredMultipartSessions(f.env);
      expect(f.objects.has(s.key)).toBe(true);
      return { ok: true };
    })).resolves.toEqual({ ok: true });
  });
  it('处理途中租约过期被清理接管，旧请求不能交付成功结果或恢复任务', async () => {
    const started = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(started);
    const s = await create(f);
    const p = await put(f, s, new Uint8Array(5));
    await expect(completeMultipartSession(f.env, 1, s.key, s.uploadId, [p], async () => {
      now.mockReturnValue(started + 31 * 60_000);
      await cleanupExpiredMultipartSessions(f.env);
      return { ok: true };
    })).rejects.toMatchObject({ status: 409 });
    expect(f.objects.size).toBe(0);
    expect(f.sessions()).toHaveLength(0);
  });
  it('到期清理走状态和期限复合索引，不扫描全部任务', () => {
    const rows = f.sqlite.prepare(`EXPLAIN QUERY PLAN SELECT * FROM multipart_upload_sessions
      WHERE (state = 'active' AND expires_at <= ?) OR (state IN ('busy', 'cleanup') AND lease_until <= ?)
      ORDER BY expires_at LIMIT 20`).all(Date.now(), Date.now()) as { detail: string }[];
    const plan = rows.map(r => r.detail).join('\n');
    expect(plan).not.toMatch(/SCAN multipart_upload_sessions/);
    expect(plan).toContain('idx_multipart_state_expiry');
    expect(plan).toContain('idx_multipart_state_lease');
  });
  it('恢复删除 users 不丢分片账本或预留，过期后仍能回收 R2', async () => {
    f.sqlite.exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1)');
    const s = await create(f);
    await put(f, s, new Uint8Array(5));
    f.sqlite.exec('DELETE FROM users');
    expect(await reservedMultipartBytes(f.env, 1)).toBe(5);
    expect(f.parts()).toHaveLength(1);
    await cleanupExpiredMultipartSessions(f.env, Date.now() + MULTIPART_TTL_MS + 1);
    expect(f.sessions()).toHaveLength(0);
    expect(f.parts()).toHaveLength(0);
    expect(f.uploads.size).toBe(0);
  });
  it('0007 连续应用幂等且与运行时表列、外键和索引一致', () => {
    const migrated = new DatabaseSync(':memory:');
    try {
      const migration = readFileSync(new URL('../../cloud/migrations/0007_multipart_upload_sessions.sql', import.meta.url), 'utf8');
      migrated.exec(migration); migrated.exec(migration);
      const structure = (db: DatabaseSync) => ['multipart_upload_sessions', 'multipart_upload_parts'].map(table => ({
        table,
        columns: db.prepare(`PRAGMA table_info(${table})`).all(),
        foreignKeys: db.prepare(`PRAGMA foreign_key_list(${table})`).all(),
        indexes: (db.prepare(`PRAGMA index_list(${table})`).all() as { name: string }[])
          .sort((a, b) => a.name.localeCompare(b.name))
          .map(row => ({ name: row.name, columns: db.prepare(`PRAGMA index_info(${row.name})`).all() })),
      }));
      expect(structure(migrated)).toEqual(structure(f.sqlite));
    } finally { migrated.close(); }
  });
});
