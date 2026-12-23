import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { Env } from '../../cloud/src/env';

/** 内存 SQLite 执行真实业务 SQL，包括摘要查会话和 D1 batch 的原子语义。 */
export function securityDbFixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../../cloud/migrations/0001_init.sql', import.meta.url), 'utf8'));
  sqlite.exec('DELETE FROM libraries; DELETE FROM users;');
  let batchTail = Promise.resolve();
  const db = {
    prepare(sql: string) {
      let args: SQLInputValue[] = [];
      const statement = {
        bind(...values: SQLInputValue[]) { args = values; return statement; },
        async first() { return sqlite.prepare(sql).get(...args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...args) }; },
        async run() {
          const stmt = sqlite.prepare(sql);
          // A SELECT in a D1 batch returns its rows without changing the database.
          if (/^\s*SELECT\b/i.test(sql)) {
            return { success: true, results: stmt.all(...args), meta: { changes: 0, last_row_id: 0 } };
          }
          if (stmt.columns().length && /\bRETURNING\b/i.test(sql)) {
            const results = stmt.all(...args);
            const info = sqlite.prepare('SELECT changes() AS changes,last_insert_rowid() AS last_row_id').get()!;
            return {success:true, results, meta:{changes:Number(info.changes),last_row_id:Number(info.last_row_id)}};
          }
          const result = stmt.run(...args);
          return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
        },
      };
      return statement;
    },
    batch(statements: { run(): Promise<unknown> }[]) {
      // D1 serializes transactions on this binding. Keep statement.run observable by race tests.
      const batch = batchTail.then(async () => {
        sqlite.exec('BEGIN');
        try {
          const results = [];
          for (const statement of statements) results.push(await statement.run());
          sqlite.exec('COMMIT');
          return results;
        } catch (error) {
          sqlite.exec('ROLLBACK');
          throw error;
        }
      });
      batchTail = batch.then(() => {}, () => {});
      return batch;
    },
  } as unknown as Env['DB'];
  return { sqlite, db, env: { DB: db, ADMIN_OSU_IDS: '' } as Env };
}
