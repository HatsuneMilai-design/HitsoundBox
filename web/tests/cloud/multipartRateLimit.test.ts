import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../cloud/src/env';

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  vi.restoreAllMocks();
  vi.resetModules();
});

function environment(overrides: Partial<Env> = {}): Env {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  return {
    DB: {
      prepare(sql: string) {
        let values: Array<string | number> = [];
        const statement = {
          bind(...args: Array<string | number>) { values = args; return statement; },
          async run() { return db.prepare(sql).run(...values); },
          async first() { return db.prepare(sql).get(...values) ?? null; },
        };
        return statement;
      },
    } as unknown as D1Database,
    ...overrides,
  } as Env;
}

describe('分片上传独立限流', () => {
  it('分片桶有默认上限，环境变量只接受正整数', async () => {
    const { limitFor } = await import('../../cloud/src/rateLimit');
    expect(limitFor(environment(), 'multipart')).toBe(300);
    expect(limitFor(environment({ RATE_LIMIT_MULTIPART: '2' }), 'multipart')).toBe(2);
    for (const value of ['0', '-1', '1.5', 'abc']) {
      expect(limitFor(environment({ RATE_LIMIT_MULTIPART: value }), 'multipart')).toBe(300);
    }
  });

  it('超额分片拒绝，各账号与普通写操作分别计数，下一分钟恢复', async () => {
    const { hit } = await import('../../cloud/src/rateLimit');
    const env = environment({ RATE_LIMIT_MULTIPART: '2', RATE_LIMIT_WRITE: '1' });
    const now = 1_800_000;
    expect(await hit(env, 'write', 'u:1', now)).toBe(true);
    expect(await hit(env, 'write', 'u:1', now)).toBe(false);
    expect(await hit(env, 'multipart', 'u:1', now)).toBe(true);
    expect(await hit(env, 'multipart', 'u:1', now)).toBe(true);
    expect(await hit(env, 'multipart', 'u:1', now)).toBe(false);
    expect(await hit(env, 'multipart', 'u:2', now)).toBe(true);
    expect(await hit(env, 'multipart', 'u:1', now + 60_000)).toBe(true);
  });

  it('计数异常或缺少计数时拒绝分片，其他桶保留原有故障策略', async () => {
    const { hit } = await import('../../cloud/src/rateLimit');
    const env = environment();
    const original = env.DB.prepare.bind(env.DB);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(env.DB, 'prepare').mockImplementation((sql) => {
      if (sql.startsWith('INSERT INTO rate_limits')) throw new Error('counter unavailable');
      return original(sql);
    });
    expect(await hit(env, 'multipart', 'u:1')).toBe(false);
    expect(await hit(env, 'write', 'u:1')).toBe(true);
    vi.mocked(env.DB.prepare).mockImplementation((sql) => {
      if (!sql.startsWith('INSERT INTO rate_limits')) return original(sql);
      const statement = { bind() { return statement; }, async first() { return null; } };
      return statement as unknown as D1PreparedStatement;
    });
    expect(await hit(env, 'multipart', 'u:1')).toBe(false);
  });

  it('清理旧计数失败不能让已经超额的请求通过', async () => {
    const { hit } = await import('../../cloud/src/rateLimit');
    const env = environment({ RATE_LIMIT_MULTIPART: '1' });
    const original = env.DB.prepare.bind(env.DB);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(env.DB, 'prepare').mockImplementation((sql) => {
      if (sql.startsWith('DELETE FROM rate_limits')) throw new Error('cleanup unavailable');
      return original(sql);
    });
    expect(await hit(env, 'multipart', 'u:1', 1_800_000)).toBe(true);
    expect(await hit(env, 'multipart', 'u:1', 1_800_000)).toBe(false);
  });
});
