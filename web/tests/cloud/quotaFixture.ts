/* eslint-disable @typescript-eslint/no-explicit-any -- 真实 SQLite 与可控 R2 故障／并发适配器 */
import { DatabaseSync } from 'node:sqlite';
import { vi } from 'vitest';

export function quotaFixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE libraries(id INTEGER PRIMARY KEY, owner_id INTEGER, is_system INTEGER, sound_storage TEXT);
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO settings VALUES('maxStorageMBPerUser','1');`);
  let tx = Promise.resolve();
  const db = {
    prepare(sql: string) {
      let args: any[] = [];
      const stmt = {
        bind(...values: any[]) { args = values; return stmt; },
        async run() {
          const query = sqlite.prepare(sql);
          if (query.columns().length) {
            const results = query.all(...args);
            const changes = sqlite.prepare('SELECT changes() AS n').get()?.n;
            return { results, meta: { changes: Number(changes) } };
          }
          const result = query.run(...args);
          return { results: [], meta: { changes: Number(result.changes) } };
        },
        async first() { return sqlite.prepare(sql).get(...args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...args) }; },
      };
      return stmt;
    },
    batch(stmts: any[]) {
      const execBatch = async () => {
        sqlite.exec('BEGIN');
        try { const result = []; for (const stmt of stmts) result.push(await stmt.run()); sqlite.exec('COMMIT'); return result; }
        catch (err) { sqlite.exec('ROLLBACK'); throw err; }
      };
      const result = tx.then(execBatch, execBatch);
      tx = result.then(() => {}, () => {});
      return result;
    },
  };
  const objects = new Map<string, Uint8Array>();
  let failDelete = false;
  const bucket = {
    put: vi.fn(async (key: string, value: Uint8Array | ArrayBuffer | ReadableStream<Uint8Array> | string) => {
      const bytes = value instanceof ReadableStream ? new Uint8Array(await new Response(value).arrayBuffer()) : typeof value === 'string' ? new TextEncoder().encode(value) : value instanceof Uint8Array ? value : new Uint8Array(value);
      objects.set(key, bytes);
      return { key, size: bytes.byteLength };
    }),
    get: vi.fn(async (key: string) => {
      const data = objects.get(key);
      return data ? { size: data.length, body: new ReadableStream<Uint8Array>({start(controller) { controller.enqueue(data); controller.close(); }}), async arrayBuffer() { return data.slice().buffer; }, async text() { return new TextDecoder().decode(data); }, async json() { return JSON.parse(new TextDecoder().decode(data)); } } : null;
    }),
    head: vi.fn(async (key: string) => objects.has(key) ? { size: objects.get(key)!.length } : null),
    list: vi.fn(async ({ prefix, limit = 1000 }: { prefix: string; limit?: number }) => {
      const keys = [...objects.keys()].filter(key => key.startsWith(prefix)).sort();
      return { objects: keys.slice(0, limit).map(key => ({ key, size: objects.get(key)!.length })), truncated: keys.length > limit };
    }),
    delete: vi.fn(async (keys: string | string[]) => {
      if (failDelete) throw new Error('R2 delete unavailable');
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    }),
  };
  return { sqlite, db, bucket, objects, env: { DB: db, SOUNDS: bucket } as any, failDelete: (value: boolean) => { failDelete = value; } };
}
