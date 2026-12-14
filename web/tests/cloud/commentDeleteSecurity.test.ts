import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession } from '../../cloud/src/db';
import type { Env } from '../../cloud/src/env';
import { apiCommentDelete } from '../../cloud/src/social';

/** 执行真实 SQL，保留会话摘要查询与评论删除的数据效果。 */
function d1Adapter(sqlite: DatabaseSync): Env['DB'] {
  return {
    prepare(sql: string) {
      let args: SQLInputValue[] = [];
      const statement = {
        bind(...values: SQLInputValue[]) {
          args = values;
          return statement;
        },
        async first() {
          return sqlite.prepare(sql).get(...args) ?? null;
        },
        async run() {
          const result = sqlite.prepare(sql).run(...args);
          return {
            success: true,
            meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) },
          };
        },
      };
      return statement;
    },
  } as unknown as Env['DB'];
}

const authorizedActors = [
  { label: '评论作者', id: 101 },
  { label: '管理员', id: 102 },
  { label: '超级管理员', id: 103 },
  { label: '配置名单管理员', id: 104 },
];

describe('删除评论的账号状态与权限门禁', () => {
  let sqlite: DatabaseSync;
  let env: Env;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(readFileSync('cloud/migrations/0001_init.sql', 'utf8'));
    sqlite.exec(`
      INSERT INTO users (id, osu_id, username, role) VALUES
        (101, 7101, 'author', 'user'),
        (102, 7102, 'admin', 'admin'),
        (103, 7103, 'superadmin', 'superadmin'),
        (104, 7104, 'configured-admin', 'user'),
        (105, 7105, 'other-user', 'user');
      INSERT INTO libraries (id, owner_id, library_name) VALUES (101, 101, '评论测试库');
      INSERT INTO comments (id, user_id, library_id, content) VALUES (201, 101, 101, '保留原评论');
    `);
    env = { DB: d1Adapter(sqlite), ADMIN_OSU_IDS: '7104' } as Env;
  });

  afterEach(() => sqlite.close());

  async function deleteAs(id: number, status: string, commentId = '201') {
    const token = await createSession(env.DB, id);
    sqlite.prepare('UPDATE users SET status = ?, status_reason = ? WHERE id = ?').run(status, '测试状态原因', id);
    const request = new Request(`https://example.test/api/comments/${commentId}`, {
      method: 'DELETE',
      headers: { Cookie: `osl_session=${token}` },
    });
    return apiCommentDelete(request, env, commentId);
  }

  function comment() {
    return sqlite.prepare('SELECT content FROM comments WHERE id = 201').get();
  }

  for (const actor of authorizedActors) {
    for (const status of ['suspended', 'banned']) {
      it(`${status} 的${actor.label}不能删除，数据库保留评论`, async () => {
        const response = await deleteAs(actor.id, status);
        const body = await response.json();
        expect({ status: response.status, comment: comment() }).toEqual({
          status: 403,
          comment: { content: '保留原评论' },
        });
        expect(body).toMatchObject({ status, reason: '测试状态原因' });
      });
    }

    for (const status of ['normal', 'warning']) {
      it(`${status} 的${actor.label}仍能删除评论`, async () => {
        const response = await deleteAs(actor.id, status);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true });
        expect(comment()).toBeUndefined();
      });
    }
  }

  for (const status of ['normal', 'warning']) {
    it(`${status} 的其他普通用户不能删除他人评论`, async () => {
      const response = await deleteAs(105, status);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: '只有评论作者或管理员可以删除' });
      expect(comment()).toEqual({ content: '保留原评论' });
    });
  }

  it('未登录返回 401，数据库保留评论', async () => {
    const request = new Request('https://example.test/api/comments/201', { method: 'DELETE' });
    const response = await apiCommentDelete(request, env, '201');
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: '请先登录' });
    expect(comment()).toEqual({ content: '保留原评论' });
  });

  for (const commentId of ['999', 'invalid']) {
    it(`正常管理员删除不存在或非法评论 ${commentId} 返回 404`, async () => {
      const response = await deleteAs(102, 'normal', commentId);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: '评论不存在' });
      expect(comment()).toEqual({ content: '保留原评论' });
    });
  }
});
