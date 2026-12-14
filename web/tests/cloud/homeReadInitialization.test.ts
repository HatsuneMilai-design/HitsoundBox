import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../cloud/src/env';
import { SECURITY_HEADERS } from '../../cloud/src/securityHeaders';
import { ensureFileCounts } from '../../cloud/src/fileCounts';
import { ensureLibraryClassification } from '../../cloud/src/libraryClassification';
import { ensureRevisionSchema } from '../../cloud/src/libraryRevisions';
import { ensureRecommendationComment } from '../../cloud/src/db';
import * as rateLimit from '../../cloud/src/rateLimit';
import { securityDbFixture } from './securityDbFixture';

// Archive decompression is outside these request paths and requires Worker WASM.
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import worker from '../../cloud/src/worker';

let fixture: ReturnType<typeof securityDbFixture>;
const ctx = { waitUntil() {} } as unknown as ExecutionContext;
const request = (path: string, method = 'GET', headers?: HeadersInit) =>
  new Request(`https://example.test${path}`, { method, headers });
const env = () => ({ ...fixture.env, RATE_LIMITS: 'off', EDGE_CACHE: 'off' } as Env);
const fetchWorker = (path: string, method = 'GET', headers?: HeadersInit) =>
  worker.fetch(request(path, method, headers), env(), ctx);

function unrelatedSchema(mode: 'fail' | 'pending' = 'fail') {
  const calls: string[] = [];
  const prepare = fixture.db.prepare.bind(fixture.db);
  const pending = new Promise<never>(() => {});
  vi.spyOn(fixture.db, 'prepare').mockImplementation((sql: string) => {
    calls.push(sql);
    if (sql.includes('schema_meta')) {
      if (mode === 'fail') throw new Error('unrelated library schema unavailable');
      return { run: () => pending } as ReturnType<Env['DB']['prepare']>;
    }
    return prepare(sql);
  });
  return calls;
}

function expectSecurityHeaders(response: Response) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    expect(response.headers.get(name), name).toBe(value);
  }
}

beforeEach(() => {
  fixture = securityDbFixture();
  fixture.sqlite.exec(`INSERT INTO users(id,osu_id,username) VALUES(1,101,'owner'),(2,102,'other');
    INSERT INTO beatmap_recommendations(id,user_id,beatmapset_id,title) VALUES
      (1,1,39804,'public recommendation'),(2,2,39805,'another owner');`);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  fixture.sqlite.close();
});

describe('Independent public reads do not wait for unrelated library migrations', () => {
  it.each(['GET', 'HEAD'])('%s health does not access D1 even when it is unavailable', async method => {
    const prepare = vi.spyOn(fixture.db, 'prepare').mockImplementation(() => { throw new Error('D1 unavailable'); });
    const response = await fetchWorker('/api/health', method);
    expect(response.status).toBe(200);
    if (method === 'GET') expect(await response.json()).toEqual({ ok: true });
    expect(prepare).not.toHaveBeenCalled();
    expectSecurityHeaders(response);
  });

  it.each(['fail', 'pending'] as const)('official search HEAD does not wait for unrelated %s schemas or contact osu!', async mode => {
    const calls = unrelatedSchema(mode);
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected upstream request'));
    const response = await fetchWorker('/api/beatmaps/search?q=freedom', 'HEAD');
    expect(response.status).toBe(200);
    expect(calls).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expectSecurityHeaders(response);
  });

  it.each([
    ['GET', 'fail'], ['HEAD', 'fail'], ['GET', 'pending'], ['HEAD', 'pending'],
  ] as const)('%s recommendations ignore unrelated schema that is %s, retaining legacy comment compatibility', async (method, mode) => {
    const calls = unrelatedSchema(mode);
    const response = await fetchWorker('/api/recommendations?user_id=1', method);
    expect(response.status).toBe(200);
    if (method === 'GET') {
      expect(await response.json()).toMatchObject({ recommendations: [
        { id: 1, title: 'public recommendation', comment: null, owner_username: 'owner', owner_osu_id: 101 },
      ] });
    }
    expect(fixture.sqlite.prepare('PRAGMA table_info(beatmap_recommendations)').all().some(column => column.name === 'comment')).toBe(true);
    expect(calls.some(sql => sql.includes('schema_meta'))).toBe(false);
    expect(calls.some(sql => sql.includes('FROM beatmap_recommendations r JOIN users'))).toBe(true);
    expectSecurityHeaders(response);
  });

  it('recommendations still fail safely if their own required comment migration fails', async () => {
    const prepare = fixture.db.prepare.bind(fixture.db);
    vi.spyOn(fixture.db, 'prepare').mockImplementation(sql => {
      if (sql.startsWith('ALTER TABLE beatmap_recommendations')) throw new Error('required comment schema unavailable');
      return prepare(sql);
    });
    const response = await fetchWorker('/api/recommendations');
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: '服务器内部错误' });
    expectSecurityHeaders(response);
  });

  it.each(['/api/libraries', '/api/recommendations/1'])('%s retains its original library schema gate', async path => {
    const calls = unrelatedSchema();
    const response = await fetchWorker(path);
    expect(response.status).toBe(500);
    expect(calls.some(sql => sql.includes('schema_meta'))).toBe(true);
    expect(await response.json()).toEqual({ error: '服务器内部错误' });
  });

  it('POST recommendations retains its original library schema gate', async () => {
    const calls = unrelatedSchema();
    expect((await fetchWorker('/api/recommendations', 'POST')).status).toBe(500);
    expect(calls.some(sql => sql.includes('schema_meta'))).toBe(true);
  });

  it('cross-origin writes are still rejected before D1 or initialization', async () => {
    const prepare = vi.spyOn(fixture.db, 'prepare');
    const response = await fetchWorker('/api/recommendations', 'POST', { Origin: 'https://foreign.test' });
    expect(response.status).toBe(403);
    expect(prepare).not.toHaveBeenCalled();
    expectSecurityHeaders(response);
  });

  it('write rate limits still reject before unrelated initialization', async () => {
    const hit = vi.spyOn(rateLimit, 'hit').mockResolvedValue(false);
    const prepare = vi.spyOn(fixture.db, 'prepare');
    const response = await worker.fetch(request('/api/recommendations', 'POST'), { ...env(), RATE_LIMITS: 'on' }, ctx);
    expect(response.status).toBe(429);
    expect(hit).toHaveBeenCalledOnce();
    expect(prepare).not.toHaveBeenCalled();
    expectSecurityHeaders(response);
  });

  it('unauthenticated recommendation writes still require login after valid initialization', async () => {
    await ensureFileCounts(fixture.db);
    await ensureLibraryClassification(fixture.db);
    await ensureRevisionSchema(fixture.db);
    await ensureRecommendationComment(fixture.db);
    const response = await fetchWorker('/api/recommendations', 'POST');
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: '请先登录' });
    expectSecurityHeaders(response);
  });
});
