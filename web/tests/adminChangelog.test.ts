import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { safeNextPath } from '../cloud/src/auth';
import {
  ADMIN_BUILTIN_CHANGELOG,
  ALL_BUILTIN_CHANGELOG,
  apiAdminChangelogCreate,
  apiAdminChangelogDelete,
  apiAdminChangelogList,
  apiAdminChangelogRestore,
  apiAdminChangelogUpdate,
  apiChangelog,
} from '../cloud/src/changelogNotifications';
import type { Env } from '../cloud/src/env';
import { CHANGELOG } from '../src/data/changelog';
import { mergeChangelogEntries } from '../src/lib/changelog';

interface OverrideRecord {
  entry_id: string;
  deleted: number;
  entry_json: string | null;
  updated_by: number | null;
  updated_at: string;
}

class MemoryChangelogD1 {
  overrides = new Map<string, OverrideRecord>();
  broadcasts = new Map<string, { entry_id: string; title: string; kind: string; entry_date: string | null; seeded: number }>();
  notifications: { user_id: number; type: string; payload: string }[] = [];
  adminLogs: { actor_id: number; action: string; target: string; detail: string }[] = [];
  schemaMeta = new Map<string, number>();
  sessions = new Map<string, { id: number; osu_id: number; username: string; role: string; status: string }>();

  constructor() {
    const hash = (t: string) => createHash('sha256').update(t).digest('hex');
    this.sessions.set(hash('admin-token'), {
      id: 1,
      osu_id: 3045895,
      username: 'AdminUser',
      role: 'admin',
      status: 'normal',
    });
    this.sessions.set(hash('user-token'), {
      id: 2,
      osu_id: 999999,
      username: 'NormalUser',
      role: 'user',
      status: 'normal',
    });
  }

  private get users() {
    return [
      { id: 1, osu_id: 3045895, role: 'admin', is_system_user: 0 },
      { id: 2, osu_id: 999999, role: 'user', is_system_user: 0 },
    ];
  }

  prepare(sql: string) {
    let params: unknown[] = [];
    const stmt = {
      bind: (...args: unknown[]) => {
        params = args;
        return stmt;
      },
      first: async <T = Record<string, unknown>>() => {
        const res = await stmt.all<T>();
        return (res.results?.[0] ?? null) as T | null;
      },
      all: async <T = Record<string, unknown>>() => {
        const s = sql.replace(/\s+/g, ' ').trim();
        if (s.includes('FROM schema_meta WHERE key = ?')) {
          const v = this.schemaMeta.get(String(params[0]));
          return { results: (v === undefined ? [] : [{ v }]) as T[] };
        }
        if (s.includes('FROM sessions')) {
          const user = this.sessions.get(String(params[0]));
          return { results: (user ? [user] : []) as T[] };
        }
        if (s.startsWith('SELECT entry_id, deleted, entry_json, updated_at FROM changelog_overrides')) {
          return { results: [...this.overrides.values()] as unknown as T[] };
        }
        if (s.startsWith('SELECT entry_id FROM changelog_overrides WHERE entry_id = ?')) {
          const row = this.overrides.get(String(params[0]));
          return { results: (row ? [{ entry_id: row.entry_id }] : []) as T[] };
        }
        if (s.startsWith('SELECT entry_id, deleted FROM changelog_overrides WHERE entry_id = ?')) {
          const row = this.overrides.get(String(params[0]));
          return { results: (row ? [{ entry_id: row.entry_id, deleted: row.deleted }] : []) as T[] };
        }
        if (s.startsWith('SELECT entry_id, deleted, entry_json FROM changelog_overrides WHERE entry_id = ?')) {
          const row = this.overrides.get(String(params[0]));
          return {
            results: (row ? [{ entry_id: row.entry_id, deleted: row.deleted, entry_json: row.entry_json }] : []) as T[],
          };
        }
        if (s.startsWith('SELECT updated_at FROM changelog_overrides WHERE entry_id = ?')) {
          const row = this.overrides.get(String(params[0]));
          return { results: (row ? [{ updated_at: row.updated_at }] : []) as T[] };
        }
        if (s.startsWith('SELECT entry_id FROM changelog_broadcasts')) {
          return {
            results: [...this.broadcasts.values()].map((b) => ({ entry_id: b.entry_id })) as unknown as T[],
          };
        }
        return { results: [] as T[] };
      },
      run: async () => {
        const s = sql.replace(/\s+/g, ' ').trim();
        if (s.startsWith('INSERT INTO schema_meta')) {
          this.schemaMeta.set(String(params[0]), Number(params[1] ?? 1));
          return { meta: { changes: 1 } };
        }
        if (s.startsWith('INSERT INTO changelog_overrides')) {
          const entryId = String(params[0]);
          const isDelete = s.includes('VALUES (?, 1, NULL');
          const deleted = isDelete ? 1 : 0;
          const entryJson = isDelete ? null : String(params[1]);
          const updatedBy = Number(isDelete ? params[1] : params[2]);
          this.overrides.set(entryId, {
            entry_id: entryId,
            deleted,
            entry_json: entryJson,
            updated_by: updatedBy,
            updated_at: '2026-11-28 02:15:00',
          });
          return { meta: { changes: 1 } };
        }
        if (s.startsWith('DELETE FROM changelog_overrides WHERE entry_id = ?')) {
          const existed = this.overrides.delete(String(params[0]));
          return { meta: { changes: existed ? 1 : 0 } };
        }
        if (s.startsWith('INSERT OR IGNORE INTO changelog_broadcasts')) {
          const id = String(params[0]);
          if (!this.broadcasts.has(id)) {
            this.broadcasts.set(id, {
              entry_id: id,
              title: String(params[1] ?? ''),
              kind: String(params[2] ?? ''),
              entry_date: params[3] ? String(params[3]) : null,
              seeded: s.includes(', 0)') ? 0 : 1,
            });
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        }
        if (s.startsWith('UPDATE changelog_broadcasts SET')) {
          const row = this.broadcasts.get(String(params[3]));
          if (row) {
            row.title = String(params[0]);
            row.kind = String(params[1]);
            row.entry_date = params[2] ? String(params[2]) : null;
          }
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (s.startsWith('INSERT INTO notifications (user_id, type, payload)')) {
          const payload = String(params[0]);
          const entryId = String(params[1]);
          if (!this.broadcasts.has(entryId)) {
            const adminOnly = s.includes("u.role IN ('admin', 'superadmin')");
            const recipients = adminOnly
              ? this.users.filter((u) => u.role === 'admin' || u.role === 'superadmin')
              : this.users;
            for (const u of recipients) {
              this.notifications.push({ user_id: u.id, type: 'changelog', payload });
            }
            return { meta: { changes: recipients.length } };
          }
          return { meta: { changes: 0 } };
        }
        if (s.startsWith("DELETE FROM notifications WHERE type = 'changelog'")) {
          const targetId = String(params[0]);
          const before = this.notifications.length;
          const nonAdminOnly = s.includes("NOT IN ('admin', 'superadmin')");
          const adminIds = new Set(this.users.filter((u) => u.role === 'admin' || u.role === 'superadmin').map((u) => u.id));
          this.notifications = this.notifications.filter((n) => {
            if (!n.payload.includes(`"${targetId}"`)) return true;
            if (nonAdminOnly && adminIds.has(n.user_id)) return true;
            return false;
          });
          return { meta: { changes: before - this.notifications.length } };
        }
        if (s.startsWith('INSERT INTO admin_logs')) {
          this.adminLogs.push({
            actor_id: Number(params[0]),
            action: String(params[2]),
            target: String(params[3]),
            detail: String(params[4] ?? ''),
          });
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      },
    };
    return stmt;
  }

  async batch(stmts: { run: () => Promise<unknown> }[]) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  }
}

function makeEnv(db: MemoryChangelogD1): Env {
  return {
    DB: db as unknown as D1Database,
    ADMIN_OSU_IDS: '',
    OSU_SUPER_ADMINS: '3045895',
  } as unknown as Env;
}

function req(url: string, init: RequestInit = {}, token?: string) {
  const headers = new Headers(init.headers);
  if (token) headers.set('Cookie', `osl_session=${token}`);
  return new Request(url, { ...init, headers });
}

describe('admin changelog CRUD & merge', () => {
  it('rejects anonymous and non-admin requests and allows /admin/changelog in safeNextPath', async () => {
    const env = makeEnv(new MemoryChangelogD1());
    const unauth = await apiAdminChangelogList(req('https://hitsoundbox.com/api/admin/changelog'), env);
    expect(unauth.status).toBe(401);

    const nonAdmin = await apiAdminChangelogList(
      req('https://hitsoundbox.com/api/admin/changelog', {}, 'user-token'),
      env,
    );
    expect(nonAdmin.status).toBe(403);
    expect(safeNextPath('/admin/changelog')).toBe('/admin/changelog');
  });

  it('creates, updates, deletes, and restores built-in and custom changelog entries', async () => {
    const db = new MemoryChangelogD1();
    const env = makeEnv(db);

    // Create custom entry with notify=true
    const createRes = await apiAdminChangelogCreate(
      req(
        'https://hitsoundbox.com/api/admin/changelog',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: 'custom-admin-note',
            title: '新增后台自定义更新日志',
            kind: 'feature',
            areas: ['管理后台'],
            items: ['支持管理员在线增删改更新日志。'],
            date: '2026-11-28',
            time: '02:15:00',
            timeSource: 'record',
            notify: true,
          }),
        },
        'admin-token',
      ),
      env,
    );
    expect(createRes.status).toBe(201);
    // visibility=admin because area is 管理后台 -> only admin (user_id=1) receives notification
    expect(db.notifications).toHaveLength(1);
    expect(db.notifications[0].user_id).toBe(1);

    // Public API hides admin-only entry from anonymous/non-admin and returns it to admin
    const anonRes = await apiChangelog(req('https://hitsoundbox.com/api/changelog'), env);
    expect(anonRes.headers.get('Cache-Control')).toContain('private');
    expect(anonRes.headers.get('Vary')).toBe('Cookie');
    const pubAnon = (await anonRes.json()) as {
      changelog: { id: string; title: string }[];
      deletedIds: string[];
    };
    expect(pubAnon.changelog.some((e) => e.id === 'custom-admin-note')).toBe(false);
    expect(pubAnon.deletedIds).not.toContain('custom-admin-note');
    expect(pubAnon.changelog.some((e) => e.id === 'admin-page-addresses' || e.id === 'maintenance-restore-account-check')).toBe(false);
    expect(pubAnon.deletedIds).not.toContain('admin-page-addresses');
    expect(pubAnon.deletedIds).not.toContain('maintenance-restore-account-check');

    const pubAdmin = (await (
      await apiChangelog(req('https://hitsoundbox.com/api/changelog', {}, 'admin-token'), env)
    ).json()) as {
      changelog: { id: string; title: string }[];
      deletedIds: string[];
    };
    expect(pubAdmin.changelog.some((e) => e.id === 'custom-admin-note')).toBe(true);
    expect(pubAdmin.changelog.some((e) => e.id === 'admin-page-addresses')).toBe(true);
    expect(pubAdmin.changelog.some((e) => e.id === 'maintenance-restore-account-check')).toBe(true);

    // Edit built-in entry
    const targetBuiltin = CHANGELOG[0];
    const updateRes = await apiAdminChangelogUpdate(
      req(
        `https://hitsoundbox.com/api/admin/changelog/${targetBuiltin.id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '已编辑的内置更新标题',
            kind: targetBuiltin.kind,
            areas: [...targetBuiltin.areas],
            items: [...targetBuiltin.items],
            date: targetBuiltin.date,
            time: targetBuiltin.time,
            timeSource: targetBuiltin.timeSource,
          }),
        },
        'admin-token',
      ),
      env,
      targetBuiltin.id,
    );
    expect(updateRes.status).toBe(200);
    const listAfterEdit = (await (
      await apiAdminChangelogList(req('https://hitsoundbox.com/api/admin/changelog', {}, 'admin-token'), env)
    ).json()) as { entries: { id: string; title: string; source: string }[] };
    expect(listAfterEdit.entries.find((e) => e.id === targetBuiltin.id)).toMatchObject({
      title: '已编辑的内置更新标题',
      source: 'edited',
    });

    // Soft-delete built-in entry and verify mergeChangelogEntries excludes it
    const delBuiltinRes = await apiAdminChangelogDelete(
      req(`https://hitsoundbox.com/api/admin/changelog/${targetBuiltin.id}`, { method: 'DELETE' }, 'admin-token'),
      env,
      targetBuiltin.id,
    );
    expect(delBuiltinRes.status).toBe(200);
    const pub2 = (await (
      await apiChangelog(req('https://hitsoundbox.com/api/changelog', {}, 'admin-token'), env)
    ).json()) as {
      changelog: { id: string }[];
      deletedIds: string[];
    };
    expect(pub2.deletedIds).toContain(targetBuiltin.id);
    expect(pub2.changelog.some((e) => e.id === targetBuiltin.id)).toBe(false);
    const merged = mergeChangelogEntries(pub2.changelog, CHANGELOG, pub2.deletedIds);
    expect(merged.some((e) => e.id === targetBuiltin.id)).toBe(false);

    // Restore built-in entry
    const restoreRes = await apiAdminChangelogRestore(
      req(
        `https://hitsoundbox.com/api/admin/changelog/${targetBuiltin.id}/restore`,
        { method: 'POST' },
        'admin-token',
      ),
      env,
      targetBuiltin.id,
    );
    expect(restoreRes.status).toBe(200);

    // Delete custom entry permanently & clean up its notification
    const delCustomRes = await apiAdminChangelogDelete(
      req('https://hitsoundbox.com/api/admin/changelog/custom-admin-note', { method: 'DELETE' }, 'admin-token'),
      env,
      'custom-admin-note',
    );
    expect(delCustomRes.status).toBe(200);
    expect(db.notifications).toHaveLength(0);
    const pub3 = (await (
      await apiChangelog(req('https://hitsoundbox.com/api/changelog', {}, 'admin-token'), env)
    ).json()) as { changelog: { id: string }[] };
    expect(pub3.changelog.length).toBe(ALL_BUILTIN_CHANGELOG.length);
    expect(ADMIN_BUILTIN_CHANGELOG).toHaveLength(2);
  });

  it('removes non-admin notifications when an entry is switched to admin visibility', async () => {
    const db = new MemoryChangelogD1();
    const env = makeEnv(db);

    const createRes = await apiAdminChangelogCreate(
      req(
        'https://hitsoundbox.com/api/admin/changelog',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: 'public-then-admin',
            title: '公开转仅管理员',
            kind: 'improvement',
            areas: ['编辑器'],
            items: ['测试公开转管理员可见。'],
            date: '2026-11-28',
            time: '02:30:00',
            timeSource: 'record',
            visibility: 'public',
            notify: true,
          }),
        },
        'admin-token',
      ),
      env,
    );
    expect(createRes.status).toBe(201);
    expect(db.notifications.map((n) => n.user_id).sort()).toEqual([1, 2]);

    const updateRes = await apiAdminChangelogUpdate(
      req(
        'https://hitsoundbox.com/api/admin/changelog/public-then-admin',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '公开转仅管理员',
            kind: 'improvement',
            areas: ['编辑器'],
            items: ['测试公开转管理员可见。'],
            date: '2026-11-28',
            time: '02:30:00',
            timeSource: 'record',
            visibility: 'admin',
          }),
        },
        'admin-token',
      ),
      env,
      'public-then-admin',
    );
    expect(updateRes.status).toBe(200);
    expect(db.notifications.map((n) => n.user_id)).toEqual([1]);
  });
});
