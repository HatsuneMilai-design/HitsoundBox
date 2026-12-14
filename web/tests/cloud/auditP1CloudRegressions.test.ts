import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import { parseTarEntries } from '../../cloud/src/tarReader';
import { apiAuthOsu, safeNextPath } from '../../cloud/src/auth';
import { parseCookies } from '../../cloud/src/guards';
import { createSession } from '../../cloud/src/db';
import { apiAdminFileDelete, apiReportCreate } from '../../cloud/src/adminOps';
import { apiFileTagAdd } from '../../cloud/src/social';
import { apiOwnerFileRename } from '../../cloud/src/ownerFiles';
import { ensureRevisionSchema } from '../../cloud/src/libraryRevisions';
import { securityDbFixture } from './securityDbFixture';
import type { Env } from '../../cloud/src/env';

const fixtures: ReturnType<typeof securityDbFixture>[] = [];
function makeFixture() {
  const f = securityDbFixture();
  fixtures.push(f);
  return f;
}

afterEach(() => {
  while (fixtures.length) fixtures.pop()!.sqlite.close();
  vi.restoreAllMocks();
});

function buildTarBlock(name: string, typeflag: string, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(512);
  const enc = new TextEncoder();
  header.set(enc.encode(name).subarray(0, 100), 0);
  header.set(enc.encode(payload.length.toString(8).padStart(11, '0') + '\0'), 124);
  header[156] = typeflag.charCodeAt(0);
  header.set(enc.encode('ustar\0'), 257);
  const paddedLen = Math.ceil(payload.length / 512) * 512;
  const out = new Uint8Array(512 + paddedLen);
  out.set(header, 0);
  out.set(payload, 512);
  return out;
}

function buildPaxRecord(key: string, value: string): Uint8Array {
  const enc = new TextEncoder();
  const body = ` ${key}=${value}\n`;
  const bodyLen = enc.encode(body).length;
  let total = bodyLen + String(bodyLen).length;
  while (enc.encode(`${total}${body}`).length !== total) {
    total = bodyLen + String(total).length;
  }
  return enc.encode(`${total}${body}`);
}

describe('P1 云端后端审计回归测试', () => {
  it('parseTarEntries 按 UTF-8 字节长度解析 PAX 扩展头，支持中文长文件名', () => {
    const longCjkPath = '中文鼓组目录/自定义_打击音效_测试文件.wav';
    const paxPayload = buildPaxRecord('path', longCjkPath);
    const paxBlock = buildTarBlock('PaxHeader', 'x', paxPayload);
    const filePayload = new Uint8Array([1, 2, 3, 4]);
    const fileBlock = buildTarBlock('fallback.wav', '0', filePayload);
    const tar = new Uint8Array(paxBlock.length + fileBlock.length + 1024);
    tar.set(paxBlock, 0);
    tar.set(fileBlock, paxBlock.length);

    const entries = parseTarEntries(tar);
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe(longCjkPath);
    expect(entries[0].size).toBe(4);
  });

  it('OAuth next Cookie 转义 % 避免双重解码，同时保持常规路径原样兼容', async () => {
    const env = {
      OSU_CLIENT_ID: '70202',
      OSU_CLIENT_SECRET: 'secret',
      OSU_REDIRECT_URI: 'https://hitsoundbox.com/api/auth/osu/callback',
    } as unknown as Env;
    const rawNext = '/?q=a%26b%3Dc&filter=featured';
    const res = await apiAuthOsu(new Request(`https://hitsoundbox.com/api/auth/osu?next=${encodeURIComponent(rawNext)}`), env);
    expect(res.status).toBe(302);
    const cookies = res.headers.getSetCookie?.() ?? [res.headers.get('Set-Cookie') ?? ''];
    const nextCookie = cookies.find((c) => c.startsWith('osu_oauth_next='));
    expect(nextCookie).toBeTruthy();
    const parsed = parseCookies(nextCookie!.split(';')[0]);
    expect(safeNextPath(parsed.osu_oauth_next)).toBe('/?q=a%26b%3Dc&filter=featured');

    const plainRes = await apiAuthOsu(new Request('https://hitsoundbox.com/api/auth/osu?next=/editor'), env);
    const plainCookies = plainRes.headers.getSetCookie?.() ?? [plainRes.headers.get('Set-Cookie') ?? ''];
    expect(plainCookies.some((c) => c.startsWith('osu_oauth_next=/editor;'))).toBe(true);
  });

  it('非数字 libraryId 在管理/标签端点返回 404 而非 D1 NaN 500', async () => {
    const f = makeFixture();
    f.sqlite.exec("INSERT INTO users(id,osu_id,username,role,status) VALUES(1,1001,'admin','admin','normal')");
    const token = await createSession(f.db, 1);

    const delRes = await apiAdminFileDelete(new Request('https://local.test/api/admin/files', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Cookie: `osl_session=${token}` },
      body: JSON.stringify({ libraryId: 'not-a-number', path: 'a.wav' }),
    }), f.env);
    expect(delRes.status).toBe(404);

    const tagRes = await apiFileTagAdd(new Request('https://local.test/api/files/tag', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `osl_session=${token}` },
      body: JSON.stringify({ libraryId: 'abc', path: 'a.wav', tag: 'kick' }),
    }), f.env);
    expect(tagRes.status).toBe(404);
  });

  it('举报评论会校验所属库可见性与评论状态，防止探测私密库评论', async () => {
    const f = makeFixture();
    f.sqlite.exec(`
      INSERT INTO users(id,osu_id,username,role,status) VALUES(1,1001,'owner','user','normal'),(2,1002,'outsider','user','normal');
      INSERT INTO libraries(id,owner_id,library_name,visibility,verification_status,status) VALUES(10,1,'Private Pack','private','approved','visible');
      INSERT INTO comments(id,user_id,library_id,content,status) VALUES(100,1,10,'secret note','visible');
    `);
    const outsiderToken = await createSession(f.db, 2);
    const res = await apiReportCreate(new Request('https://local.test/api/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `osl_session=${outsiderToken}` },
      body: JSON.stringify({ targetType: 'comment', targetId: '100', kind: 'spam', description: 'probe' }),
    }), f.env);
    expect(res.status).toBe(404);
  });

  it('COW 单文件重命名遇到目标路径残留 file_stats / file_tags 孤儿行时不触发主键冲突', async () => {
    const f = makeFixture();
    f.sqlite.exec(`ALTER TABLE libraries ADD COLUMN sound_storage TEXT;
      INSERT INTO users(id,osu_id,username,role,status) VALUES(1,1001,'owner','user','normal');`);
    await ensureRevisionSchema(f.db);
    const prefix = 'community/1/revisions/11111111-1111-4111-8111-111111111111/';
    f.sqlite.prepare("INSERT INTO libraries(id,owner_id,library_name,version,verification_status,active_prefix) VALUES(1,1,'Pack','1.0','approved',?)").run(prefix);
    f.sqlite.exec(`
      INSERT INTO library_files(id,library_id,filename,path,category,format,size,duration) VALUES(1,1,'old.wav','old.wav','','wav',4,NULL);
      INSERT INTO file_stats(library_id,path,plays,downloads) VALUES(1,'old.wav',5,2),(1,'new.wav',9,9);
      INSERT INTO file_tags(library_id,path,tag) VALUES(1,'old.wav','kick'),(1,'new.wav','kick');
    `);
    const objects = new Map<string, Uint8Array>([[`${prefix}old.wav`, new Uint8Array([1, 2, 3, 4])]]);
    const bucket = {
      async head(key: string) { const b = objects.get(key); return b ? { key, size: b.byteLength, etag: key, httpMetadata: {} } : null; },
      async get(key: string) { const b = objects.get(key); return b ? { key, size: b.byteLength, httpMetadata: {}, body: new Response(b.slice()).body } : null; },
      async put(key: string, v: BodyInit) { objects.set(key, new Uint8Array(await new Response(v).arrayBuffer())); return {}; },
      async delete(keys: string | string[]) { for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k); },
      async list({ prefix: p = '' }: { prefix?: string }) {
        return { objects: [...objects].filter(([k]) => k.startsWith(p)).map(([k, b]) => ({ key: k, size: b.byteLength })), truncated: false };
      },
    } as unknown as Env['SOUNDS'];
    const env = { ...f.env, SOUNDS: bucket };
    const token = await createSession(f.db, 1);

    const res = await apiOwnerFileRename(new Request('https://local.test/api/libraries/1/files/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `osl_session=${token}` },
      body: JSON.stringify({ path: 'old.wav', newPath: 'new.wav' }),
    }), env, '1');
    expect(res.status).toBe(200);
    expect(f.sqlite.prepare('SELECT plays,downloads FROM file_stats WHERE library_id=1 AND path=?').get('new.wav')).toEqual({ plays: 5, downloads: 2 });
  });

  it('0017_perf_indexes.sql 在新库幂等执行两次且创建全部预期索引', () => {
    const f = makeFixture();
    f.sqlite.exec(readFileSync('cloud/migrations/0003_rate_limits.sql', 'utf8'));
    const sql = readFileSync('cloud/migrations/0017_perf_indexes.sql', 'utf8');
    f.sqlite.exec(sql);
    f.sqlite.exec(sql);
    const indexes = (f.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as { name: string }[]).map((r) => r.name);
    expect(indexes).toEqual(expect.arrayContaining([
      'idx_sessions_user',
      'idx_sessions_expiry',
      'idx_libraries_owner',
      'idx_rate_limits_window',
      'idx_reports_status',
      'idx_comments_lib_visible',
      'idx_ratings_lib_score',
    ]));
  });
});
