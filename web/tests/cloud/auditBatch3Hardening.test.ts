import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import worker from '../../cloud/src/worker';
import { apiAuthOsu, apiAuthOsuCallback } from '../../cloud/src/auth';
import { apiAdminUserRole, apiAdminUserStatus } from '../../cloud/src/admin';
import { apiAdminFileReplace, apiAdminReports } from '../../cloud/src/adminOps';
import { apiOwnerFileAdd } from '../../cloud/src/ownerFiles';
import { cleanupOrphanEventMedia } from '../../cloud/src/eventPosts';
import { ensureEventPostsSchema } from '../../cloud/src/eventPostSchema';
import { ensureModQueueSchema } from '../../cloud/src/modQueues';
import { createSession } from '../../cloud/src/db';
import { SESSION_COOKIE } from '../../cloud/src/guards';
import { setSetting } from '../../cloud/src/settings';
import { ensureLibraryClassification } from '../../cloud/src/libraryClassification';
import { ensureRevisionSchema } from '../../cloud/src/libraryRevisions';
import type { Env } from '../../cloud/src/env';
import { securityDbFixture } from './securityDbFixture';

const fixtures: ReturnType<typeof securityDbFixture>[] = [];

function validWavBytes(samples = 8): Uint8Array {
  const dataSize = samples * 2;
  const buf = new Uint8Array(44 + dataSize);
  const view = new DataView(buf.buffer);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 36 + dataSize, true);
  buf.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  buf.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt 
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 44100, true);
  view.setUint32(28, 88200, true); // byteRate
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  buf.set([0x64, 0x61, 0x74, 0x61], 36); // data
  view.setUint32(40, dataSize, true);
  return buf;
}

function validMp3Bytes(): Uint8Array {
  // MPEG1 Layer III, 128kbps, 44.1kHz, 417-byte frame
  const buf = new Uint8Array(417);
  buf[0] = 0xff;
  buf[1] = 0xfb;
  buf[2] = 0x90;
  buf[3] = 0x00;
  return buf;
}

function makeMemoryR2(objects = new Map<string, Uint8Array>()): R2Bucket {
  return {
    async head(key: string) {
      const hit = objects.get(key);
      return hit ? { size: hit.byteLength } : null;
    },
    async get(key: string, opts?: { range?: { offset: number; length: number } }) {
      const hit = objects.get(key);
      if (!hit) return null;
      const part = opts?.range ? hit.subarray(opts.range.offset, opts.range.offset + opts.range.length) : hit;
      return {
        size: part.byteLength,
        body: new Response(part).body,
        arrayBuffer: async () => part.slice().buffer,
      };
    },
    async put(key: string, value: BodyInit) {
      objects.set(key, new Uint8Array(await new Response(value).arrayBuffer()));
      return {};
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
    },
    async list({ prefix = '' }: { prefix?: string } = {}) {
      return {
        objects: [...objects.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(([key, bytes]) => ({ key, size: bytes.byteLength })),
        truncated: false,
      };
    },
  } as unknown as R2Bucket;
}

const dummyCtx = { waitUntil() {} } as unknown as ExecutionContext;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  while (fixtures.length) fixtures.pop()!.sqlite.close();
});

describe('A21: OAuth callback IP 限流与服务端签名 state 绑定', () => {
  const oauthEnv = (f: ReturnType<typeof securityDbFixture>, extra: Partial<Env> = {}): Env => ({
    ...f.env,
    OSU_CLIENT_ID: 'client-123',
    OSU_CLIENT_SECRET: 'super-secret-oauth-key',
    OSU_REDIRECT_URI: 'https://hitsoundbox.com/api/auth/osu/callback',
    RATE_LIMITS: 'on',
    RATE_LIMIT_AUTH: '2',
    ...extra,
  });

  it('GET /api/auth/osu/callback 具备独立的按 IP 限流并返回 429 + Retry-After', async () => {
    const f = securityDbFixture();
    fixtures.push(f);
    const env = oauthEnv(f);

    const callFrom = (ip: string) =>
      worker.fetch(
        new Request('https://hitsoundbox.com/api/auth/osu/callback', {
          headers: { 'CF-Connecting-IP': ip },
        }),
        env,
        dummyCtx,
      );

    expect((await callFrom('203.0.113.10')).status).toBe(302);
    expect((await callFrom('203.0.113.10')).status).toBe(302);
    const limited = await callFrom('203.0.113.10');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('60');
    expect(limited.headers.get('Cache-Control')).toBe('private, no-store');

    // 其他 IP 不受影响
    expect((await callFrom('203.0.113.11')).status).toBe(302);
  });

  it('伪造未签名双提交 state Cookie、篡改签名或过期签名均被拦截且不触发上游 OAuth/Relay 请求', async () => {
    const f = securityDbFixture();
    fixtures.push(f);
    const env = oauthEnv(f, { RATE_LIMITS: 'off' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('upstream fetch must not be called for invalid state');
    });

    // 1) 未签名双提交 Cookie
    const unsignedReq = new Request('https://hitsoundbox.com/api/auth/osu/callback?code=fake&state=0123456789abcdef0123456789abcdef', {
      headers: { Cookie: 'osu_oauth_state=0123456789abcdef0123456789abcdef' },
    });
    const unsignedRes = await apiAuthOsuCallback(unsignedReq, env, new URL(unsignedReq.url));
    expect(unsignedRes.status).toBe(302);
    expect(unsignedRes.headers.get('Location')).toContain('login_error=state_mismatch');
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2) 合法签发后篡改签名 Cookie
    const startRes = await apiAuthOsu(new Request('https://hitsoundbox.com/api/auth/osu'), env);
    expect(startRes.status).toBe(302);
    const state = new URL(startRes.headers.get('Location')!).searchParams.get('state')!;
    const setCookies = startRes.headers.getSetCookie();
    const sigCookie = setCookies.find((c) => c.startsWith('osu_oauth_state_sig='));
    expect(sigCookie).toBeTruthy();
    const sigVal = sigCookie!.split(';')[0].slice('osu_oauth_state_sig='.length);
    const tamperedSig = sigVal.slice(0, -1) + (sigVal.endsWith('0') ? '1' : '0');

    const tamperedReq = new Request(`https://hitsoundbox.com/api/auth/osu/callback?code=fake&state=${state}`, {
      headers: { Cookie: `osu_oauth_state=${state}; osu_oauth_state_sig=${tamperedSig}` },
    });
    const tamperedRes = await apiAuthOsuCallback(tamperedReq, env, new URL(tamperedReq.url));
    expect(tamperedRes.status).toBe(302);
    expect(tamperedRes.headers.get('Location')).toContain('login_error=state_mismatch');
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3) 过期 state 签名（> 10 分钟）被拒绝
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    const expiredReq = new Request(`https://hitsoundbox.com/api/auth/osu/callback?code=fake&state=${state}`, {
      headers: { Cookie: `osu_oauth_state=${state}; osu_oauth_state_sig=${sigVal}` },
    });
    const expiredRes = await apiAuthOsuCallback(expiredReq, env, new URL(expiredReq.url));
    expect(expiredRes.status).toBe(302);
    expect(expiredRes.headers.get('Location')).toContain('login_error=state_mismatch');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('合法签发的 state + 签名 Cookie 通过校验并进入上游 OAuth 兑换流程', async () => {
    const f = securityDbFixture();
    fixtures.push(f);
    const env = oauthEnv(f, { RATE_LIMITS: 'off' });

    const startRes = await apiAuthOsu(new Request('https://hitsoundbox.com/api/auth/osu'), env);
    const state = new URL(startRes.headers.get('Location')!).searchParams.get('state')!;
    const cookieHeader = startRes.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .filter((kv) => !kv.endsWith('='))
      .join('; ');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/oauth/token')) {
        return Response.json({ access_token: 'tok' });
      }
      if (url.includes('/api/v2/me')) {
        return Response.json({ id: 50001, username: 'OAuthTester', avatar_url: 'https://a.ppy.sh/50001', country_code: 'CN' });
      }
      return new Response('unexpected', { status: 404 });
    });

    const cbReq = new Request(`https://hitsoundbox.com/api/auth/osu/callback?code=valid-code&state=${state}`, {
      headers: { Cookie: cookieHeader },
    });
    const cbRes = await apiAuthOsuCallback(cbReq, env, new URL(cbReq.url));
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get('Location')).toBe('/');
    expect(fetchSpy).toHaveBeenCalled();
    expect(cbRes.headers.getSetCookie().some((c) => c.startsWith('osu_oauth_state_sig=;'))).toBe(true);
  });
});

describe('A22: 文件格式/音频内容校验、event_media 门槛与未提权超管保护', () => {
  it('apiOwnerFileAdd 遵循动态设置 allowedFormats，拒绝未允许的音频扩展名', async () => {
    const f = securityDbFixture();
    fixtures.push(f);
    await ensureLibraryClassification(f.db);
    await ensureRevisionSchema(f.db);
    const wav = validWavBytes();
    const objects = new Map<string, Uint8Array>([
      ['community/10/revisions/11111111-1111-4111-8111-111111111111/init.wav', wav],
    ]);
    const env: Env = { ...f.env, SOUNDS: makeMemoryR2(objects) };
    f.sqlite.exec(`
      INSERT INTO users (id, osu_id, username, role) VALUES (10, 1001, 'Owner', 'user');
      INSERT INTO libraries (id, owner_id, library_name, visibility, verification_status, source_type, is_system, active_prefix, version)
      VALUES (10, 10, 'MyPack', 'public', 'approved', 'original', 0, 'community/10/revisions/11111111-1111-4111-8111-111111111111/', '1.0');
      INSERT INTO library_revisions (id, library_id, version, notes, prefix, state, created_by, base_version, file_count, total_size)
      VALUES ('11111111-1111-4111-8111-111111111111', 10, '1.0', '', 'community/10/revisions/11111111-1111-4111-8111-111111111111/', 'approved', 10, '1.0', 1, ${wav.byteLength});
      INSERT INTO library_revision_files (revision_id, path, filename, category, format, size, duration)
      VALUES ('11111111-1111-4111-8111-111111111111', 'init.wav', 'init.wav', '', 'wav', ${wav.byteLength}, 0.001);
      INSERT INTO library_files (library_id, path, filename, category, format, size, duration)
      VALUES (10, 'init.wav', 'init.wav', '', 'wav', ${wav.byteLength}, 0.001);
    `);
    await setSetting(f.db, 'allowedFormats', 'wav');
    const token = await createSession(f.db, 10);

    const mp3Form = new FormData();
    mp3Form.set('file', new File([validMp3Bytes()], 'extra.mp3'));
    const mp3Res = await apiOwnerFileAdd(
      new Request('https://example.test/api/libraries/10/file/add', {
        method: 'POST',
        headers: { Cookie: `${SESSION_COOKIE}=${token}` },
        body: mp3Form,
      }),
      env,
      '10',
    );
    expect(mp3Res.status).toBe(422);

    const wavForm = new FormData();
    wavForm.set('file', new File([wav], 'extra.wav'));
    const wavRes = await apiOwnerFileAdd(
      new Request('https://example.test/api/libraries/10/file/add', {
        method: 'POST',
        headers: { Cookie: `${SESSION_COOKIE}=${token}` },
        body: wavForm,
      }),
      env,
      '10',
    );
    expect(wavRes.status).toBe(200);
  });

  it('apiAdminFileReplace 校验 audioFileProblem()，拒绝损坏/非音频内容', async () => {
    const f = securityDbFixture();
    fixtures.push(f);
    await ensureLibraryClassification(f.db);
    await ensureRevisionSchema(f.db);
    const wav = validWavBytes();
    const objects = new Map<string, Uint8Array>([
      ['community/10/revisions/11111111-1111-4111-8111-111111111111/a.wav', wav],
    ]);
    const env: Env = { ...f.env, SOUNDS: makeMemoryR2(objects) };
    f.sqlite.exec(`
      INSERT INTO users (id, osu_id, username, role) VALUES (10, 1001, 'Owner', 'user'), (11, 1002, 'Admin', 'admin');
      INSERT INTO libraries (id, owner_id, library_name, visibility, verification_status, source_type, is_system, active_prefix, version)
      VALUES (10, 10, 'Pack', 'public', 'approved', 'original', 0, 'community/10/revisions/11111111-1111-4111-8111-111111111111/', '1.0');
      INSERT INTO library_revisions (id, library_id, version, notes, prefix, state, created_by, base_version, file_count, total_size)
      VALUES ('11111111-1111-4111-8111-111111111111', 10, '1.0', '', 'community/10/revisions/11111111-1111-4111-8111-111111111111/', 'approved', 10, '1.0', 1, ${wav.byteLength});
      INSERT INTO library_revision_files (revision_id, path, filename, category, format, size, duration)
      VALUES ('11111111-1111-4111-8111-111111111111', 'a.wav', 'a.wav', '', 'wav', ${wav.byteLength}, 0.001);
      INSERT INTO library_files (library_id, path, filename, category, format, size, duration)
      VALUES (10, 'a.wav', 'a.wav', '', 'wav', ${wav.byteLength}, 0.001);
    `);
    const adminToken = await createSession(f.db, 11);

    const badForm = new FormData();
    badForm.set('libraryId', '10');
    badForm.set('path', 'a.wav');
    badForm.set('file', new File([new Uint8Array([9, 9, 9, 9])], 'a.wav'));
    const badRes = await apiAdminFileReplace(
      new Request('https://example.test/api/admin/files/replace', {
        method: 'POST',
        headers: { Cookie: `${SESSION_COOKIE}=${adminToken}` },
        body: badForm,
      }),
      env,
    );
    expect(badRes.status).toBe(422);

    const okForm = new FormData();
    okForm.set('libraryId', '10');
    okForm.set('path', 'a.wav');
    okForm.set('file', new File([validWavBytes(16)], 'a.wav'));
    const okRes = await apiAdminFileReplace(
      new Request('https://example.test/api/admin/files/replace', {
        method: 'POST',
        headers: { Cookie: `${SESSION_COOKIE}=${adminToken}` },
        body: okForm,
      }),
      env,
    );
    expect(okRes.status).toBe(200);
  });

  it('event_media 拒绝仅自建空 mod_queues 或自投稿用户的上传，且普通评论引用不能豁免孤儿清理', async () => {
    const f = securityDbFixture();
    fixtures.push(f);
    const objects = new Map<string, Uint8Array>();
    const env: Env = { ...f.env, RATE_LIMITS: 'off', SOUNDS: makeMemoryR2(objects) };
    await ensureEventPostsSchema(f.db);
    await ensureModQueueSchema(f.db);
    f.sqlite.exec(`
      INSERT INTO users (id, osu_id, username, role) VALUES
        (1, 2001, 'Admin', 'admin'),
        (2, 2002, 'QueueOwner', 'user'),
        (3, 2003, 'Submitter', 'user'),
        (4, 2004, 'PostAuthor', 'user');
    `);
    const tokens = {
      admin: await createSession(f.db, 1),
      owner: await createSession(f.db, 2),
      submitter: await createSession(f.db, 3),
      author: await createSession(f.db, 4),
    };
    const uploadAs = (token: string) => {
      const form = new FormData();
      form.set('file', new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], 'a.png', { type: 'image/png' }));
      return worker.fetch(
        new Request('https://example.test/api/events/media', {
          method: 'POST',
          headers: { Cookie: `${SESSION_COOKIE}=${token}` },
          body: form,
        }),
        env,
        dummyCtx,
      );
    };

    // 1) 普通用户自建空 mod_queues 不能解锁 event_media 上传
    f.sqlite.exec('INSERT INTO mod_queues(user_id,created_at,updated_at) VALUES(2,1,1)');
    expect((await uploadAs(tokens.owner)).status).toBe(403);

    // 2) 自投稿给自己队列也不能解锁上传
    f.sqlite.exec("INSERT INTO mod_queue_submissions(id,queue_user_id,submitter_id,source_type,created_at,updated_at) VALUES('self-sub',2,2,'link',1,1)");
    expect((await uploadAs(tokens.owner)).status).toBe(403);

    // 3) 收到其他用户投稿的审图队列负责人可上传
    f.sqlite.exec("INSERT INTO mod_queue_submissions(id,queue_user_id,submitter_id,source_type,created_at,updated_at) VALUES('real-sub',2,3,'link',1,1)");
    expect((await uploadAs(tokens.owner)).status).toBe(201);

    // 4) 活动作者（非管理员）保留合法上传权限
    f.sqlite.exec("INSERT INTO event_posts(id,author_id,title,body,category,feature_type,published_at,created_at,updated_at) VALUES('post-1',4,'T','body','event','none',1,1,1)");
    expect((await uploadAs(tokens.author)).status).toBe(201);

    // 5) 孤儿清理：普通用户在评论区粘贴图片 URL 不能豁免清理；管理员/作者评论仍保留
    f.sqlite.exec(`
      INSERT INTO event_media(id,r2_key,content_type,size,uploaded_by,created_at) VALUES
        ('user-comment-ref.png','event-posts/media/user-comment-ref.png','image/png',8,2,0),
        ('admin-comment-ref.png','event-posts/media/admin-comment-ref.png','image/png',8,1,0);
      INSERT INTO event_post_comments(id,post_id,author_id,body,created_at) VALUES
        ('c-user','post-1',3,'![](/api/events/media/user-comment-ref.png)',1),
        ('c-admin','post-1',1,'![](/api/events/media/admin-comment-ref.png)',1);
    `);
    const cleaned = await cleanupOrphanEventMedia(env);
    expect(cleaned.deleted).toBe(1);
    expect(f.sqlite.prepare("SELECT id FROM event_media WHERE id='user-comment-ref.png'").get()).toBeUndefined();
    expect(f.sqlite.prepare("SELECT id FROM event_media WHERE id='admin-comment-ref.png'").get()).toBeDefined();
  });

  it('apiAdminUserStatus 与 apiAdminUserRole 保护尚未首次登录提权的 OSU_SUPER_ADMINS 账号', async () => {
    const f = securityDbFixture();
    fixtures.push(f);
    f.sqlite.exec(`
      INSERT INTO users (id, osu_id, username, role) VALUES
        (1, 3001, 'NormalAdmin', 'admin'),
        (2, 3002, 'ActiveSuper', 'superadmin'),
        (3, 777777, 'PendingSuper', 'user');
    `);
    const env: Env = { ...f.env, OSU_SUPER_ADMINS: '777777' };
    const adminToken = await createSession(f.db, 1);
    const superToken = await createSession(f.db, 2);

    const banRes = await apiAdminUserStatus(
      new Request('https://example.test/api/admin/users/3/status', {
        method: 'POST',
        headers: { Cookie: `${SESSION_COOKIE}=${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'banned', reason: 'trying to ban unpromoted superadmin' }),
      }),
      env,
      '3',
    );
    expect(banRes.status).toBe(403);

    const demoteRes = await apiAdminUserRole(
      new Request('https://example.test/api/admin/users/3/role', {
        method: 'POST',
        headers: { Cookie: `${SESSION_COOKIE}=${superToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'user' }),
      }),
      env,
      '3',
    );
    expect(demoteRes.status).toBe(403);
  });
});

describe('A24: 用户主页 LIMIT、举报列表批量查询（消除 N+1）与 0012 迁移幂等核验', () => {
  it('GET /api/users/:osuId 对 libraries 查询施加合理 LIMIT 同时保留完整 libraries_total', async () => {
    const f = securityDbFixture();
    fixtures.push(f);
    f.sqlite.exec(`INSERT INTO users (id, osu_id, username, role) VALUES (20, 202020, 'Prolific', 'user');`);
    const ins = f.sqlite.prepare(
      `INSERT INTO libraries (owner_id, library_name, visibility, verification_status, status, is_system)
       VALUES (20, ?, 'public', 'approved', 'visible', 0)`,
    );
    for (let i = 1; i <= 210; i++) ins.run(`Pack-${i}`);

    const env: Env = { ...f.env, RATE_LIMITS: 'off', EDGE_CACHE: 'off', SOUNDS: makeMemoryR2() };
    const res = await worker.fetch(new Request('https://example.test/api/users/202020'), env, dummyCtx);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      libraries: Array<{ id: number }>;
      libraries_total: number;
      libraries_has_more?: boolean;
    };
    expect(data.libraries_total).toBe(210);
    expect(data.libraries.length).toBeLessThanOrEqual(200);
    expect(data.libraries.length).toBe(200);
    expect(data.libraries_has_more).toBe(true);

    // R-P1-7: 分页读取第 2 页（#201..#210），保持确定性排序且无遗漏/重复
    const page2Res = await worker.fetch(
      new Request('https://example.test/api/users/202020?libraries_offset=200&libraries_limit=200'),
      env,
      dummyCtx,
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      libraries: Array<{ id: number }>;
      libraries_total: number;
      libraries_has_more?: boolean;
    };
    expect(page2.libraries_total).toBe(210);
    expect(page2.libraries).toHaveLength(10);
    expect(page2.libraries_has_more).toBe(false);
    const allIds = new Set([...data.libraries.map((l) => l.id), ...page2.libraries.map((l) => l.id)]);
    expect(allIds.size).toBe(210);
  });

  it('R-P1-6: apiAdminReports 对超过 100 个不同 library/comment ID 的 IN 查询按 <=90 分块，不突破 D1 100 参数上限', async () => {
    const f = securityDbFixture();
    fixtures.push(f);
    f.sqlite.exec(`
      INSERT INTO users (id, osu_id, username, role) VALUES
        (1, 9101, 'Admin', 'admin'),
        (2, 9102, 'Reporter', 'user');
    `);
    for (let i = 1; i <= 105; i++) {
      f.sqlite.prepare(
        `INSERT INTO libraries (id, owner_id, library_name, visibility, verification_status, status, is_system)
         VALUES (?, 2, ?, 'public', 'approved', 'visible', 0)`,
      ).run(1000 + i, `ChunkLib-${i}`);
      f.sqlite.prepare(
        `INSERT INTO comments (id, library_id, user_id, content, status)
         VALUES (?, 1001, 2, ?, 'visible')`,
      ).run(2000 + i, `ChunkComment-${i}`);
      f.sqlite.prepare(
        `INSERT INTO reports (target_type, target_id, reporter_id, kind, description, status)
         VALUES ('library', ?, 2, 'spam', 'lib', 'open')`,
      ).run(String(1000 + i));
      f.sqlite.prepare(
        `INSERT INTO reports (target_type, target_id, reporter_id, kind, description, status)
         VALUES ('comment', ?, 2, 'spam', 'comment', 'resolved')`,
      ).run(String(2000 + i));
    }

    const bindLengths: number[] = [];
    const origPrepare = f.db.prepare.bind(f.db);
    vi.spyOn(f.db, 'prepare').mockImplementation(((sql: string) => {
      const stmt = origPrepare(sql);
      const origBind = stmt.bind.bind(stmt);
      stmt.bind = ((...args: unknown[]) => {
        bindLengths.push(args.length);
        return origBind(...args);
      }) as typeof stmt.bind;
      return stmt;
    }) as typeof f.db.prepare);

    const adminToken = await createSession(f.db, 1);

    // 105 条不同 library 举报（status=open）
    const openUrl = new URL('https://example.test/api/admin/reports?status=open');
    const openRes = await apiAdminReports(
      new Request(openUrl, { headers: { Cookie: `${SESSION_COOKIE}=${adminToken}` } }),
      f.env,
      openUrl,
    );
    expect(openRes.status).toBe(200);
    const openBody = (await openRes.json()) as {
      reports: Array<{ target_type: string; target_id: string; target_label: string | null }>;
    };
    expect(openBody.reports).toHaveLength(105);
    expect(openBody.reports.find((r) => r.target_id === '1001')?.target_label).toBe('ChunkLib-1');
    expect(openBody.reports.find((r) => r.target_id === '1105')?.target_label).toBe('ChunkLib-105');

    // 105 条不同 comment 举报（status=resolved）
    const resolvedUrl = new URL('https://example.test/api/admin/reports?status=resolved');
    const resolvedRes = await apiAdminReports(
      new Request(resolvedUrl, { headers: { Cookie: `${SESSION_COOKIE}=${adminToken}` } }),
      f.env,
      resolvedUrl,
    );
    expect(resolvedRes.status).toBe(200);
    const resolvedBody = (await resolvedRes.json()) as {
      reports: Array<{ target_type: string; target_id: string; target_label: string | null }>;
    };
    expect(resolvedBody.reports).toHaveLength(105);
    expect(resolvedBody.reports.find((r) => r.target_id === '2001')?.target_label).toBe('ChunkComment-1');
    expect(resolvedBody.reports.find((r) => r.target_id === '2105')?.target_label).toBe('ChunkComment-105');

    expect(bindLengths.length).toBeGreaterThan(0);
    expect(Math.max(...bindLengths)).toBeLessThanOrEqual(100);
  });

  it('apiAdminReports 使用批量 IN 查询解析库名与评论摘要，消除 N+1 逐条查 D1', async () => {
    const f = securityDbFixture();
    fixtures.push(f);
    f.sqlite.exec(`
      INSERT INTO users (id, osu_id, username, role) VALUES
        (1, 9001, 'Admin', 'admin'),
        (2, 9002, 'Reporter', 'user');
    `);
    for (let i = 1; i <= 8; i++) {
      f.sqlite.prepare(
        `INSERT INTO libraries (id, owner_id, library_name, visibility, verification_status, status, is_system)
         VALUES (?, 2, ?, 'public', 'approved', 'visible', 0)`,
      ).run(100 + i, `LibName-${i}`);
      f.sqlite.prepare(
        `INSERT INTO comments (id, library_id, user_id, content, status)
         VALUES (?, 101, 2, ?, 'visible')`,
      ).run(200 + i, `CommentContent-${i}-` + 'x'.repeat(60));
      f.sqlite.prepare(
        `INSERT INTO reports (target_type, target_id, reporter_id, kind, description, status)
         VALUES ('library', ?, 2, 'spam', 'd', 'open')`,
      ).run(String(100 + i));
      f.sqlite.prepare(
        `INSERT INTO reports (target_type, target_id, reporter_id, kind, description, status)
         VALUES ('comment', ?, 2, 'spam', 'd', 'open')`,
      ).run(String(200 + i));
    }
    // 增加已删除目标边界用例
    f.sqlite.exec(`
      INSERT INTO reports (target_type, target_id, reporter_id, kind, description, status)
      VALUES ('library', '999999', 2, 'other', 'gone', 'open'),
             ('comment', '888888', 2, 'other', 'gone', 'open');
    `);
    const adminToken = await createSession(f.db, 1);

    const prepareSpy = vi.spyOn(f.db, 'prepare');
    const url = new URL('https://example.test/api/admin/reports?status=open');
    const res = await apiAdminReports(
      new Request(url, { headers: { Cookie: `${SESSION_COOKIE}=${adminToken}` } }),
      f.env,
      url,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reports: Array<{ target_type: string; target_id: string; target_label: string | null }> };
    expect(body.reports).toHaveLength(18);
    expect(body.reports.find((r) => r.target_type === 'library' && r.target_id === '101')?.target_label).toBe('LibName-1');
    expect(body.reports.find((r) => r.target_type === 'comment' && r.target_id === '201')?.target_label).toBe(
      (`CommentContent-1-` + 'x'.repeat(60)).slice(0, 50),
    );
    expect(body.reports.find((r) => r.target_type === 'library' && r.target_id === '999999')?.target_label).toBe('(已删除)');
    expect(body.reports.find((r) => r.target_type === 'comment' && r.target_id === '888888')?.target_label).toBe('(已删除)');

    // 鉴权 + reports 列表 + 批量 libraries + 批量 comments：常数次查询（远小于 18 次 N+1）
    expect(prepareSpy.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it('两个 0012_*.sql 迁移文件按文件名排序执行且完全幂等（不破坏远端 d1_migrations 历史）', () => {
    const f = securityDbFixture();
    fixtures.push(f);
    const migrationsDir = resolve(process.cwd(), 'cloud/migrations');
    const files = readdirSync(migrationsDir)
      .filter((name) => name.startsWith('0012_') && name.endsWith('.sql'))
      .sort();
    expect(files).toEqual(['0012_editor_transfers.sql', '0012_workshop_projects.sql']);
    for (let pass = 0; pass < 2; pass++) {
      for (const file of files) {
        const sql = readFileSync(resolve(migrationsDir, file), 'utf8');
        f.sqlite.exec(sql);
      }
    }
    const tables = f.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('editor_transfers','workshop_projects') ORDER BY name")
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual(['editor_transfers', 'workshop_projects']);
  });
});
