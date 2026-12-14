/* eslint-disable @typescript-eslint/no-explicit-any -- 模拟 Cloudflare Workers 跨请求取消与永不结算 Promise 的隔离回归 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getClientToken } from '../../cloud/src/beatmapInfo';
import { ensureRecommendationComment } from '../../cloud/src/db';
import { ensureLibraryClassification } from '../../cloud/src/libraryClassification';
import { ensureRevisionSchema } from '../../cloud/src/libraryRevisions';
import { apiOfficialBeatmapSearch } from '../../cloud/src/officialBeatmapSearch';
import { invalidateUserStorage, userStorageBytes } from '../../cloud/src/quota';
import { hit } from '../../cloud/src/rateLimit';
import { ensureSchemaOnce } from '../../cloud/src/schemaOnce';
import { searchAll } from '../../cloud/src/search';
import { ensureSoundContentBackfillSchema } from '../../cloud/src/soundContentBackfill';
import { cleanTmp } from '../../cloud/src/tmpCleanup';

const openDbs: DatabaseSync[] = [];

function createDb(initSql = '') {
  const sqlite = new DatabaseSync(':memory:');
  openDbs.push(sqlite);
  if (initSql) sqlite.exec(initSql);
  let hangNext = false;
  let hangNextBatch = false;
  let calls = 0;
  let tx = Promise.resolve();
  const db: any = {
    prepare(sql: string) {
      calls++;
      let args: any[] = [];
      const maybeHang = () => {
        if (!hangNext) return null;
        hangNext = false;
        return new Promise<never>(() => {});
      };
      const stmt = {
        bind(...values: any[]) { args = values; return stmt; },
        async run() {
          const hung = maybeHang();
          if (hung) return hung;
          const r = sqlite.prepare(sql).run(...args);
          return { meta: { changes: Number(r.changes) } };
        },
        async first() {
          const hung = maybeHang();
          if (hung) return hung;
          return sqlite.prepare(sql).get(...args) ?? null;
        },
        async all() {
          const hung = maybeHang();
          if (hung) return hung;
          return { results: sqlite.prepare(sql).all(...args) };
        },
      };
      return stmt;
    },
    batch(stmts: any[]) {
      if (hangNextBatch) {
        hangNextBatch = false;
        return new Promise<never>(() => {});
      }
      const run = async () => {
        sqlite.exec('BEGIN');
        try {
          const out = [];
          for (const s of stmts) out.push(await s.run());
          sqlite.exec('COMMIT');
          return out;
        } catch (err) {
          sqlite.exec('ROLLBACK');
          throw err;
        }
      };
      const p = tx.then(run, run);
      tx = p.then(() => {}, () => {});
      return p;
    },
  };
  return {
    sqlite,
    db: db as D1Database,
    hangNextCall() { hangNext = true; },
    hangNextBatchCall() { hangNextBatch = true; },
    getCalls() { return calls; },
  };
}

afterEach(() => {
  openDbs.splice(0).forEach((db) => db.close());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Cloudflare Workers 跨请求 Promise 隔离回归（防 handle_cross_request_promise_resolution 中毒）', () => {
  it('cloud/src 源码禁止存在模块级跨请求 Promise 缓存', () => {
    const cloudSrc = path.resolve(process.cwd(), 'cloud', 'src');
    const files = readdirSync(cloudSrc).filter((f) => f.endsWith('.ts'));
    const forbidden: RegExp[] = [
      /new\s+WeakMap<[^>]*Promise</,
      /\bpending\??:\s*Promise</,
      /\binvalidating(?:All)?\??:\s*Promise</,
      /\b(?:rarQueue|backupJobs)\b.*Promise</,
      /\bmanifestIndexes\b.*Promise</,
      /\binitializingScopes\b/,
    ];
    const violations: string[] = [];
    for (const file of files) {
      const content = readFileSync(path.join(cloudSrc, file), 'utf8');
      for (const pattern of forbidden) {
        if (pattern.test(content)) violations.push(`${file} matched ${pattern}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('ensureRevisionSchema 首个请求中途挂起/被取消后不污染后续请求，成功后命中本实例缓存', async () => {
    const { db, hangNextCall, getCalls } = createDb(`
      CREATE TABLE libraries(id INTEGER PRIMARY KEY, owner_id INTEGER, is_system INTEGER DEFAULT 0, sound_storage TEXT DEFAULT '', created_at TEXT DEFAULT '');
      CREATE TABLE library_versions(id INTEGER PRIMARY KEY, library_id INTEGER, version TEXT);
    `);
    hangNextCall();
    void ensureRevisionSchema(db); // 模拟请求 A 中途断连、Promise 永不 settle

    await ensureRevisionSchema(db);
    const afterReady = getCalls();
    await ensureRevisionSchema(db);
    expect(getCalls()).toBe(afterReady);
  });

  it('ensureLibraryClassification 首个请求永不 settle 后不污染后续请求，成功后命中本实例缓存', async () => {
    const { db, hangNextCall, getCalls } = createDb(`
      CREATE TABLE schema_meta(key TEXT PRIMARY KEY, v INTEGER NOT NULL);
      INSERT INTO schema_meta(key, v) VALUES('library-classification', 3);
    `);
    hangNextCall();
    void ensureLibraryClassification(db);

    await ensureLibraryClassification(db);
    const afterReady = getCalls();
    await ensureLibraryClassification(db);
    expect(getCalls()).toBe(afterReady);
  });

  it('ensureSchemaOnce 首个请求永不 settle 后不污染后续请求，成功后命中本实例缓存', async () => {
    const { db, sqlite, hangNextCall, getCalls } = createDb();
    hangNextCall();
    void ensureSchemaOnce(db, 'poison-test', 1, ['CREATE TABLE poison_ok(id INTEGER PRIMARY KEY)']);

    await ensureSchemaOnce(db, 'poison-test', 1, ['CREATE TABLE poison_ok(id INTEGER PRIMARY KEY)']);
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name='poison_ok'").get()).toBeTruthy();
    const afterReady = getCalls();
    await ensureSchemaOnce(db, 'poison-test', 1, ['CREATE TABLE poison_ok(id INTEGER PRIMARY KEY)']);
    expect(getCalls()).toBe(afterReady);
  });

  it('ensureRecommendationComment / ensureSoundContentBackfillSchema / rateLimit 首个请求挂起均不中毒', async () => {
    const rec = createDb('CREATE TABLE beatmap_recommendations(id INTEGER PRIMARY KEY);');
    rec.hangNextCall();
    void ensureRecommendationComment(rec.db);
    await ensureRecommendationComment(rec.db);
    const recCalls = rec.getCalls();
    await ensureRecommendationComment(rec.db);
    expect(rec.getCalls()).toBe(recCalls);

    const bf = createDb();
    bf.hangNextCall();
    void ensureSoundContentBackfillSchema(bf.db);
    await ensureSoundContentBackfillSchema(bf.db);
    const bfCalls = bf.getCalls();
    await ensureSoundContentBackfillSchema(bf.db);
    expect(bf.getCalls()).toBe(bfCalls);

    const rl = createDb();
    rl.hangNextCall();
    const env = { DB: rl.db } as any;
    void hit(env, 'write', 'u:1');
    expect(await hit(env, 'write', 'u:1')).toBe(true);
  });

  it('getClientToken / searchAll 首个请求永不 settle 后不阻塞后续请求', async () => {
    let firstToken = true;
    const fetcher = vi.fn<typeof fetch>(async () => {
      if (firstToken) {
        firstToken = false;
        return new Promise<Response>(() => {});
      }
      return Response.json({ access_token: 'fresh-token', expires_in: 3600 });
    });
    const cfg = { clientId: 'cid', clientSecret: 'csec' };
    void getClientToken(fetcher, cfg);
    expect(await getClientToken(fetcher, cfg)).toBe('fresh-token');
    expect(await getClientToken(fetcher, cfg)).toBe('fresh-token');
    expect(fetcher).toHaveBeenCalledTimes(2);

    const s = createDb(`
      CREATE TABLE users(id INTEGER PRIMARY KEY, osu_id INTEGER, username TEXT, avatar TEXT, is_system_user INTEGER DEFAULT 0);
      CREATE TABLE libraries(id INTEGER PRIMARY KEY, owner_id INTEGER, library_name TEXT, visibility TEXT, is_system INTEGER DEFAULT 0, verification_status TEXT DEFAULT 'verified', status TEXT DEFAULT 'visible', tags TEXT DEFAULT '', cover_image TEXT DEFAULT '', created_at TEXT DEFAULT '');
      CREATE TABLE library_files(id INTEGER PRIMARY KEY, library_id INTEGER, filename TEXT, path TEXT, category TEXT, format TEXT, size INTEGER, duration REAL);
      CREATE TABLE file_tags(library_id INTEGER, path TEXT, tag TEXT);
      CREATE TABLE file_stats(library_id INTEGER, path TEXT, plays INTEGER DEFAULT 0, downloads INTEGER DEFAULT 0);
      CREATE TABLE library_file_counts(library_id INTEGER PRIMARY KEY, n INTEGER);
      INSERT INTO users VALUES(1, 100, 'Alice', '', 0);
      INSERT INTO libraries VALUES(1, 1, 'Lib', 'public', 0, 'verified', 'visible', '', '', '');
      INSERT INTO library_files VALUES(1, 1, 'kick.wav', 'kick.wav', '', 'wav', 100, 0.2);
      INSERT INTO library_file_counts VALUES(1, 1);
    `);
    s.hangNextCall();
    void searchAll(s.db, 'kick', null, {}, 'files');
    const result = await searchAll(s.db, 'kick', null, {}, 'files');
    expect(result.files).toHaveLength(1);
  });

  it('quota userStorageBytes / invalidateUserStorage 首个请求挂起不留下永久 barrier', async () => {
    const f = createDb(`
      CREATE TABLE libraries(id INTEGER PRIMARY KEY, owner_id INTEGER, is_system INTEGER, sound_storage TEXT);
      INSERT INTO libraries VALUES(1, 1, 0, NULL);
    `);
    let hangList = true;
    const bucket = {
      list: vi.fn(async () => {
        if (hangList) { hangList = false; return new Promise<any>(() => {}); }
        return { objects: [{ key: 'a.wav', size: 42 }], truncated: false };
      }),
    };
    const env = { DB: f.db, SOUNDS: bucket } as any;
    void userStorageBytes(env, 1);
    expect(await userStorageBytes(env, 1)).toBe(42);

    f.hangNextBatchCall();
    void invalidateUserStorage(env, 1);
    expect(await userStorageBytes(env, 1)).toBe(42);
  });

  it('officialBeatmapSearch 与 cleanTmp 在首个请求永不 settle 时不阻塞且租约到期后自愈', async () => {
    vi.useFakeTimers();
    const f = createDb();
    let hangSearch = true;
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith('/oauth/token')) {
        return Response.json({ access_token: 'tok', expires_in: 3600 });
      }
      if (hangSearch) return new Promise<Response>(() => {});
      return Response.json({ beatmapsets: [], cursor_string: null });
    });
    const env = { DB: f.db, RATE_LIMITS: 'off', OSU_CLIENT_ID: '1', OSU_CLIENT_SECRET: 's', OSU_REDIRECT_URI: 'https://hitsoundbox.com/cb' } as any;
    void apiOfficialBeatmapSearch(new Request('https://hitsoundbox.com/api/beatmaps/search?q=a'), env, fetcher);
    void apiOfficialBeatmapSearch(new Request('https://hitsoundbox.com/api/beatmaps/search?q=b'), env, fetcher);
    await vi.advanceTimersByTimeAsync(1);
    hangSearch = false;
    await vi.advanceTimersByTimeAsync(13_500);
    const res = await apiOfficialBeatmapSearch(new Request('https://hitsoundbox.com/api/beatmaps/search?q=c'), env, fetcher);
    expect(res.status).toBe(200);

    const tDb = createDb();
    let hangTmp = true;
    const tBucket = {
      list: vi.fn(async () => {
        if (hangTmp) { hangTmp = false; return new Promise<any>(() => {}); }
        return { objects: [], truncated: false };
      }),
      head: vi.fn(async () => null),
      get: vi.fn(async () => null),
      delete: vi.fn(async () => {}),
    };
    const tEnv = { DB: tDb.db, SOUNDS: tBucket } as any;
    void cleanTmp(tEnv);
    await vi.advanceTimersByTimeAsync(1);
    expect(await cleanTmp(tEnv)).toEqual({ done: false, scanned: 0, deleted: 0, errors: 0 });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await cleanTmp(tEnv)).toEqual({ done: true, scanned: 0, deleted: 0, errors: 0 });
  });
});
