import { afterEach, describe, expect, it, vi } from 'vitest';
import { zipSync } from 'fflate';
import { createSession, listNotifications } from '../../cloud/src/db';
import { safeNextPath } from '../../cloud/src/auth';
import {
  MOD_QUEUE_OSZ_MAX_BYTES,
  MOD_QUEUE_OSZ_READ_TTL_MS,
  apiModQueueByUser,
  apiModQueueMeGet,
  apiModQueueMePut,
  apiModQueueSubmissionDelete,
  apiModQueueSubmissionOszGet,
  apiModQueueSubmissionPatch,
  apiModQueueSubmit,
  apiModQueuesList,
  cleanupExpiredModQueueOsz,
  ensureModQueueSchema,
} from '../../cloud/src/modQueues';
import { securityDbFixture } from './securityDbFixture';
import type { Env } from '../../cloud/src/env';

const fixtures: ReturnType<typeof securityDbFixture>[] = [];
function makeFixture() {
  const f = securityDbFixture();
  fixtures.push(f);
  return f;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (fixtures.length) fixtures.pop()!.sqlite.close();
});

function makeStoredZip(files: Array<{ name: string; content: string }>): Uint8Array {
  return zipSync(Object.fromEntries(files.map(f=>[f.name,new TextEncoder().encode(f.content)])), {level:0});
}

function makeMemoryR2() {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    bucket: {
      async list({prefix,cursor,limit}: {prefix:string;cursor?:string;limit:number}) {
        const keys = [...store.keys()].filter(k => k.startsWith(prefix) && (!cursor || k>cursor)).sort();
        return {objects:keys.slice(0,limit).map(key=>({key,uploaded:new Date(0)})),truncated:keys.length>limit,cursor:keys[limit-1]};
      },
      async put(key: string, value: ArrayBuffer | Uint8Array) {
        store.set(key, value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value));
      },
      async head(key: string) {
        const v = store.get(key);
        return v ? { size: v.byteLength } : null;
      },
      async get(key: string, opts?: { range?: { offset: number; length: number } }) {
        const v = store.get(key);
        if (!v) return null;
        const slice = opts?.range
          ? v.subarray(opts.range.offset, opts.range.offset + opts.range.length)
          : v;
        return {
          size: slice.byteLength,
          body: new ReadableStream({
            start(ctrl) {
              ctrl.enqueue(slice);
              ctrl.close();
            },
          }),
          async arrayBuffer() {
            return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
          },
        };
      },
      async delete(key: string) {
        store.delete(key);
      },
    } as unknown as R2Bucket,
  };
}

function seedUser(f: ReturnType<typeof securityDbFixture>, id: number, osuId: number, username: string) {
  f.sqlite
    .prepare(
      `INSERT INTO users (id, osu_id, username, avatar, profile_url, country, role, status)
       VALUES (?, ?, ?, '', '', 'CN', 'user', 'normal')`,
    )
    .run(id, osuId, username);
}

async function openArchiveQueue() {
  const f = makeFixture();
  const r2 = makeMemoryR2();
  const env = { ...f.env, SOUNDS: r2.bucket, RATE_LIMITS: 'off' };
  seedUser(f, 1, 101, 'owner');
  seedUser(f, 2, 102, 'mapper');
  await ensureModQueueSchema(f.db);
  f.sqlite.exec('INSERT INTO mod_queues(user_id,is_open,is_listed,max_pending,created_at,updated_at) VALUES(1,1,1,5,1,1)');
  const token = await createSession(f.db, 2);
  const post = () => {
    const form = new FormData();
    form.set('file',new File([new Uint8Array(makeStoredZip([{name:'map.osu',content:'[Metadata]\nTitle:Test'}]))],'sample.osz'));
    return apiModQueueSubmit(new Request('https://local.test',{method:'POST',headers:{Cookie:'osl_session='+token},body:form}),env,'101');
  };
  return { ...f, r2, env, post };
}

it('retains an uncertain PUT for scheduled recovery and leaves fresh reservations alone', async () => {
  const f = await openArchiveQueue();
  const put = f.r2.bucket.put.bind(f.r2.bucket);
  vi.spyOn(f.r2.bucket,'put').mockImplementationOnce(async (key,bytes,opts) => {
    expect(f.sqlite.prepare('SELECT submitter_id FROM mod_queue_osz_uploads WHERE object_key=?').get(key)).toEqual({submitter_id:2});
    await put(key,bytes,opts);
    throw Error('storage acknowledgement lost');
  });
  expect((await f.post()).status).toBe(500);
  expect(f.r2.store.size).toBe(1);
  expect(await cleanupExpiredModQueueOsz(f.env)).toBe(0);
  const future = Date.now()+86_400_001;
  vi.spyOn(f.r2.bucket,'delete').mockRejectedValueOnce(Error('temporary outage'));
  expect(await cleanupExpiredModQueueOsz(f.env,future)).toBe(0);
  expect(f.sqlite.prepare('SELECT object_key FROM mod_queue_osz_deletions').get()).toBeDefined();
  expect(await cleanupExpiredModQueueOsz(f.env,future+1)).toBe(1);
  expect(f.r2.store.size).toBe(0);
});

it('finds a late PUT after its reservation was reaped, without touching a committed archive', async () => {
  const f = await openArchiveQueue();
  expect((await f.post()).status).toBe(201);
  const committed = [...f.r2.store.keys()][0];
  const key = 'mod-queue/osz/'+crypto.randomUUID()+'.osz';
  f.sqlite.prepare('INSERT INTO mod_queue_osz_uploads VALUES(?,2,1,0)').run(key);
  await cleanupExpiredModQueueOsz(f.env);
  f.r2.store.set(key,new Uint8Array([1]));
  expect(await cleanupExpiredModQueueOsz(f.env,Date.now()+86_400_001)).toBe(1);
  expect([...f.r2.store.keys()]).toEqual([committed]);
});

it.each([true,false])('preserves a committed archive after a lost ACK (confirmation read available: %s)', async canRead => {
  const f = await openArchiveQueue();
  const prepare = f.db.prepare.bind(f.db);
  vi.spyOn(f.db,'prepare').mockImplementation(sql => {
    const stmt = prepare(sql);
    if (sql.startsWith('INSERT INTO mod_queue_submissions (')) {
      const run = stmt.run.bind(stmt);
      vi.spyOn(stmt,'run').mockImplementationOnce(async () => { await run(); throw Error('commit acknowledgement lost'); });
    }
    if (!canRead && sql === 'SELECT 1 FROM mod_queue_submissions WHERE id=?') {
      vi.spyOn(stmt,'first').mockRejectedValueOnce(Error('temporarily unavailable'));
    }
    return stmt;
  });
  expect((await f.post()).status).toBe(canRead ? 201 : 500);
  const key = String(f.sqlite.prepare('SELECT osz_r2_key FROM mod_queue_submissions').get()!.osz_r2_key);
  expect(f.sqlite.prepare('SELECT * FROM mod_queue_osz_uploads').all()).toEqual([]);
  expect(await cleanupExpiredModQueueOsz(f.env,Date.now()+86_400_001)).toBe(0);
  expect(f.r2.store.get(key)?.length).toBeGreaterThan(0);
});

it.each([
  ["UPDATE users SET status='suspended' WHERE id=2",403],
  ["UPDATE users SET status='banned' WHERE id=1",409],
  ['UPDATE mod_queues SET max_pending=1',409],
] as const)('rechecks the current writer, owner and queue limit after the upload (%s)', async (sql,expected) => {
  const f = await openArchiveQueue();
  expect((await f.post()).status).toBe(201);
  const put = f.r2.bucket.put.bind(f.r2.bucket);
  vi.spyOn(f.r2.bucket,'put').mockImplementationOnce(async (key,body,opts) => {
    const obj = await put(key,body,opts);
    f.sqlite.exec(sql);
    return obj;
  });
  expect((await f.post()).status).toBe(expected);
  expect(f.sqlite.prepare('SELECT COUNT(*) n FROM mod_queue_submissions').get()).toEqual({n:1});
  expect(f.r2.store.size).toBe(1);
  expect(f.sqlite.prepare('SELECT * FROM mod_queue_osz_uploads').all()).toEqual([]);
});

it.each(['2.5','Infinity','1e40','NaN'])('normalizes invalid directory pagination %s before SQLite', async value => {
  const f = await openArchiveQueue();
  const r = await apiModQueuesList(new Request('https://local.test/?limit='+value+'&offset='+value),f.env);
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({limit:40,offset:0,total:1,queues:[{owner:{osuId:101}}]});
});

describe('Mod Queue 云端 API', () => {
  it('safeNextPath 放行 /mod-queue 与 /mod-queue/:osuId', () => {
    expect(safeNextPath('/mod-queue')).toBe('/mod-queue');
    expect(safeNextPath('/mod-queue/123456')).toBe('/mod-queue/123456');
    expect(safeNextPath('/mod-queue/abc')).toBe('/');
  });

  it('匿名 GET 和 HEAD 按 IP 共用配额，限流时不访问 R2', async () => {
    const f = await openArchiveQueue();
    const { submission } = await (await f.post()).json();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    Object.assign(f.env, { RATE_LIMITS: 'on', RATE_LIMIT_DOWNLOAD: '1' });
    const download = (method: string, ip: string) => apiModQueueSubmissionOszGet(
      new Request('https://local.test', { method, headers: { 'CF-Connecting-IP': ip } }), f.env, submission.id,
    );
    const head = await download('HEAD', '192.0.2.1');
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
    expect(head.headers.get('Content-Length')).toBe(String(submission.oszSize));
    expect(head.headers.get('Cache-Control')).toBe('private, no-store');
    const get = vi.spyOn(f.r2.bucket, 'get');
    const stat = vi.spyOn(f.r2.bucket, 'head');
    for (const method of ['GET', 'HEAD']) {
      const limited = await download(method, '192.0.2.1');
      expect(limited.status).toBe(429);
      expect(limited.headers.get('Retry-After')).toBe('60');
      expect(limited.headers.get('Cache-Control')).toBe('private, no-store');
    }
    expect(get).not.toHaveBeenCalled();
    expect(stat).not.toHaveBeenCalled();
    const res = await download('GET', '192.0.2.2');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await res.arrayBuffer()).byteLength).toBe(submission.oszSize);
    expect((await download('HEAD', '192.0.2.2')).status).toBe(429);
  });

  it.each(['GET', 'HEAD'])('匿名 %s 遇到 R2 缺失时标记过期，不公开隐藏列表', async method => {
    const f = await openArchiveQueue();
    const { submission } = await (await f.post()).json();
    f.sqlite.exec('UPDATE mod_queues SET submissions_public=0');
    const detail = await apiModQueueByUser(new Request('https://local.test'), f.env, '101');
    expect(await detail.json()).toMatchObject({ listHidden: true, submissions: [] });
    f.r2.store.clear();
    const res = await apiModQueueSubmissionOszGet(new Request('https://local.test', { method }), f.env, submission.id);
    expect(res.status).toBe(410);
    expect(f.sqlite.prepare('SELECT osz_r2_key, osz_expired FROM mod_queue_submissions WHERE id=?').get(submission.id))
      .toEqual({ osz_r2_key: null, osz_expired: 1 });
  });

  it('完整流程：配置队列、隐藏大厅但直达可访、链接与 .osz 投稿、已阅流转、权限与过期清理', async () => {
    const f = makeFixture();
    const r2 = makeMemoryR2();
    const env = { DB: f.db, SOUNDS: r2.bucket, RATE_LIMITS: 'off' } as unknown as Env;

    seedUser(f, 1, 10001, 'QueueOwner');
    seedUser(f, 2, 20002, 'MapperBob');
    seedUser(f, 3, 30003, 'OtherPlayer');

    const ownerTok = await createSession(f.db, 1);
    const bobTok = await createSession(f.db, 2);
    const otherTok = await createSession(f.db, 3);
    const cookie = (t: string) => ({ Cookie: `osl_session=${t}` });

    // 1. 初始未开通
    const meEmpty = await apiModQueueMeGet(new Request('https://x.test/api/mod-queues/me', { headers: cookie(ownerTok) }), env);
    expect((await meEmpty.json() as { queue: unknown }).queue).toBeNull();

    // 2. 队列主开通并隐藏于大厅（isListed=false, isOpen=true）
    const putRes = await apiModQueueMePut(
      new Request('https://x.test/api/mod-queues/me', {
        method: 'PUT',
        headers: { ...cookie(ownerTok), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Hitsound 精修队列',
          description: '只收 osu! standard，欢迎发 WIP .osz',
          isOpen: true,
          isListed: false,
          submissionsPublic: true,
          maxPending: 10,
        }),
      }),
      env,
    );
    expect(putRes.status).toBe(200);

    // 大厅列表不包含 isListed=false 的队列
    const listHiddenRes = await apiModQueuesList(new Request('https://x.test/api/mod-queues'), env);
    const listHidden = (await listHiddenRes.json()) as { queues: unknown[]; total: number };
    expect(listHidden.total).toBe(0);

    // 但直达链接依然可访问
    const directRes = await apiModQueueByUser(new Request('https://x.test/api/mod-queues/by-user/10001'), env, '10001');
    expect(directRes.status).toBe(200);

    // 改为 isListed=true 后大厅可见
    await apiModQueueMePut(
      new Request('https://x.test/api/mod-queues/me', {
        method: 'PUT',
        headers: { ...cookie(ownerTok), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Hitsound 精修队列',
          description: '只收 osu! standard',
          isOpen: true,
          isListed: true,
          submissionsPublic: true,
          maxPending: 10,
        }),
      }),
      env,
    );
    const listVisible = (await (await apiModQueuesList(new Request('https://x.test/api/mod-queues'), env)).json()) as {
      queues: Array<{ name: string; owner: { osuId: number } }>;
      total: number;
    };
    expect(listVisible.total).toBe(1);
    expect(listVisible.queues[0].owner.osuId).toBe(10001);

    // 3. 未登录禁止投稿
    const guestSub = await apiModQueueSubmit(
      new Request('https://x.test/api/mod-queues/by-user/10001/submissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://osu.ppy.sh/beatmapsets/123456' }),
      }),
      env,
      '10001',
    );
    expect(guestSub.status).toBe(401);

    // 4. 拒绝单独 .osu 文件
    const osuForm = new FormData();
    osuForm.append('file', new File(['osu file format v14'], 'test.osu'));
    const osuReject = await apiModQueueSubmit(
      new Request('https://x.test/api/mod-queues/by-user/10001/submissions', {
        method: 'POST',
        headers: cookie(bobTok),
        body: osuForm,
      }),
      env,
      '10001',
    );
    expect(osuReject.status).toBe(422);

    // 5. Bob 上传合法 .osz
    const oszBytes = makeStoredZip([
      {
        name: 'Artist - Song (MapperBob) [Hard].osu',
        content: [
          'osu file format v14',
          '[Metadata]',
          'Title:Test Song',
          'Artist:Test Artist',
          'Creator:MapperBob',
          'Version:Hard',
          '[TimingPoints]',
          '0,333.333333,4,2,1,100,1,0',
        ].join('\r\n'),
      },
    ]);
    const oszForm = new FormData();
    oszForm.append('file', new File([oszBytes], 'my_wip_map.osz'));
    oszForm.append('note', '请帮看副歌鼓点');
    const oszSubRes = await apiModQueueSubmit(
      new Request('https://x.test/api/mod-queues/by-user/10001/submissions', {
        method: 'POST',
        headers: cookie(bobTok),
        body: oszForm,
      }),
      env,
      '10001',
    );
    expect(oszSubRes.status).toBe(201);
    const oszSub = ((await oszSubRes.json()) as { submission: { id: string; title: string; artist: string; bpm: number; status: string } }).submission;
    expect(oszSub.title).toBe('Test Song');
    expect(oszSub.artist).toBe('Test Artist');
    expect(oszSub.bpm).toBe(180);
    expect(oszSub.status).toBe('unread');

    // 队列主收到新投稿通知
    const ownerNotifs = await listNotifications(f.db, 1);
    expect(ownerNotifs.items.some((n: { type: string }) => n.type === 'mod_queue_submission')).toBe(true);

    // 6. 有效附件公开，访客没有管理或撤回权限
    const guest = await apiModQueueByUser(new Request('https://x.test/api/mod-queues/by-user/10001'), env, '10001');
    expect(await guest.json()).toMatchObject({
      submissions: [{ id: oszSub.id, canAccessOsz: true, canManage: false, canWithdraw: false }],
    });
    const headOwner = await apiModQueueSubmissionOszGet(
      new Request(`https://x.test/api/mod-queues/submissions/${oszSub.id}/osz`, {
        method: 'HEAD',
        headers: cookie(ownerTok),
      }),
      env,
      oszSub.id,
    );
    expect(headOwner.status).toBe(200);
    expect(Number(headOwner.headers.get('Content-Length'))).toBe(oszBytes.byteLength);
    expect(headOwner.body).toBeNull();
    const dlOwner = await apiModQueueSubmissionOszGet(
      new Request(`https://x.test/api/mod-queues/submissions/${oszSub.id}/osz`, { headers: cookie(ownerTok) }),
      env,
      oszSub.id,
    );
    expect(dlOwner.status).toBe(200);
    const dlOther = await apiModQueueSubmissionOszGet(
      new Request(`https://x.test/api/mod-queues/submissions/${oszSub.id}/osz`, { headers: cookie(otherTok) }),
      env,
      oszSub.id,
    );
    expect(dlOther.status).toBe(200);
    for (const method of ['PATCH', 'DELETE']) {
      const write = method === 'PATCH' ? apiModQueueSubmissionPatch : apiModQueueSubmissionDelete;
      expect((await write(new Request('https://x.test', { method, headers: cookie(otherTok) }), env, oszSub.id)).status).toBe(403);
    }

    // 7. 队列主在编辑器打开 → 标为已阅 + 留备注，缩短 .osz TTL 至 14 天，通知 Bob
    const patchRes = await apiModQueueSubmissionPatch(
      new Request(`https://x.test/api/mod-queues/submissions/${oszSub.id}`, {
        method: 'PATCH',
        headers: { ...cookie(ownerTok), 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'read', viaEditor: true, ownerNote: '副歌底鼓不错，尾杀可以加镲片' }),
      }),
      env,
      oszSub.id,
    );
    expect(patchRes.status).toBe(200);
    const patched = ((await patchRes.json()) as { submission: { status: string; ownerNote: string; oszExpiresAt: number } }).submission;
    expect(patched.status).toBe('read');
    expect(patched.ownerNote).toBe('副歌底鼓不错，尾杀可以加镲片');

    const saveNote = (ownerNote: unknown) => apiModQueueSubmissionPatch(new Request('https://x.test', {
      method: 'PATCH', headers: cookie(ownerTok), body: JSON.stringify({ownerNote}),
    }), env, oszSub.id);
    const note = 'a'.repeat(4996) + '\r\n\tbc';
    expect((await (await saveNote(note)).json()).submission.ownerNote).toBe(note.replace('\r\n', '\n'));
    for (const value of [12, 'x'.repeat(5001)]) expect((await saveNote(value)).status).toBe(422);
    let resume!: () => void, started!: () => void;
    const release = new Promise<void>(resolve => {resume=resolve;});
    const reading = new Promise<void>(resolve => {started=resolve;});
    const noteBody = new ReadableStream<Uint8Array>({
      async pull(controller) {
        started(); await release;
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ownerNote:'parallel note'})));
        controller.close();
      },
    }, {highWaterMark:0});
    const slowNote = apiModQueueSubmissionPatch(new Request('https://x.test', {
      method:'PATCH', headers:cookie(ownerTok), body:noteBody, duplex:'half',
    } as RequestInit), env, oszSub.id);
    await reading;
    const setStatus = (status: string) => apiModQueueSubmissionPatch(new Request('https://x.test', {
      method:'PATCH', headers:cookie(ownerTok), body:JSON.stringify({status}),
    }), env, oszSub.id);
    expect((await setStatus('unread')).status).toBe(200);
    resume();
    const concurrent = await (await slowNote).json();
    expect(concurrent.submission).toMatchObject({status:'unread', ownerNote:'parallel note', readAt:null});
    expect((await setStatus('read')).status).toBe(200);
    const bobNotifs = await listNotifications(f.db, 2);
    expect(bobNotifs.items.some((n: { type: string }) => n.type === 'mod_queue_read')).toBe(true);

    // 已阅后投稿人无法撤回
    const withdrawAfterRead = await apiModQueueSubmissionDelete(
      new Request(`https://x.test/api/mod-queues/submissions/${oszSub.id}`, {
        method: 'DELETE',
        headers: cookie(bobTok),
      }),
      env,
      oszSub.id,
    );
    expect(withdrawAfterRead.status).toBe(403);

    // 8. 模拟 15 天后定时清理 R2 文件，保留元数据
    const cleaned = await cleanupExpiredModQueueOsz(env, Date.now() + MOD_QUEUE_OSZ_READ_TTL_MS + 1000);
    expect(cleaned).toBe(1);
    expect(r2.store.size).toBe(0);

    const dlExpired = await apiModQueueSubmissionOszGet(
      new Request(`https://x.test/api/mod-queues/submissions/${oszSub.id}/osz`, { headers: cookie(ownerTok) }),
      env,
      oszSub.id,
    );
    expect(dlExpired.status).toBe(410);
    // A transient R2 outage after a withdrawal must not lose the only key needed for cleanup.
    const key = 'mod-queue/osz/'+oszSub.id+'.osz';
    r2.store.set(key, new Uint8Array([1]));
    f.sqlite.prepare("UPDATE mod_queue_submissions SET osz_r2_key=?, osz_expired=0, status='unread' WHERE id=?").run(key,oszSub.id);
    vi.spyOn(r2.bucket, 'delete').mockRejectedValueOnce(new Error('temporary storage outage'));
    const removed = await apiModQueueSubmissionDelete(new Request('https://x.test', {method:'DELETE',headers:cookie(bobTok)}), env, oszSub.id);
    expect(removed.status).toBe(200);
    expect(r2.store.has(key)).toBe(true);
    expect(f.sqlite.prepare('SELECT object_key FROM mod_queue_osz_deletions').get()).toMatchObject({object_key:key});
    expect(await cleanupExpiredModQueueOsz(env)).toBe(1);
    expect(r2.store.has(key)).toBe(false);
    expect(f.sqlite.prepare('SELECT object_key FROM mod_queue_osz_deletions').get()).toBeUndefined();

  });

  it('无 Content-Length 的分块超大 multipart 上传返回 413；并发投稿原子配额超限返回 409 并清理 R2', async () => {
    const f = makeFixture();
    const r2 = makeMemoryR2();
    const env = { DB: f.db, SOUNDS: r2.bucket, RATE_LIMITS: 'off' } as unknown as Env;

    seedUser(f, 1, 10001, 'Owner');
    seedUser(f, 2, 20002, 'Submitter');
    const ownerTok = await createSession(f.db, 1);
    const subTok = await createSession(f.db, 2);
    const cookie = (t: string) => ({ Cookie: `osl_session=${t}` });

    await apiModQueueMePut(
      new Request('https://x.test/api/mod-queues/me', {
        method: 'PUT',
        headers: { ...cookie(ownerTok), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'CapTest', isOpen: true, isListed: true, maxPending: 1 }),
      }),
      env,
    );

    // 1. 构造无 Content-Length 的 chunked multipart 流，总字节超过 MOD_QUEUE_OSZ_MAX_BYTES + 1MB
    const boundary = '----hsbTestBoundary';
    const chunk = new Uint8Array(4 * 1024 * 1024).fill(65);
    let sent = 0;
    const limit = MOD_QUEUE_OSZ_MAX_BYTES + 2 * 1024 * 1024;
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new TextEncoder().encode(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.osz"\r\n\r\n`));
      },
      pull(ctrl) {
        if (sent >= limit) {
          ctrl.enqueue(new TextEncoder().encode(`\r\n--${boundary}--\r\n`));
          ctrl.close();
          return;
        }
        sent += chunk.byteLength;
        ctrl.enqueue(chunk);
      },
    });
    const oversizedReq = new Request('https://x.test/api/mod-queues/by-user/10001/submissions', {
      method: 'POST',
      headers: {
        ...cookie(subTok),
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    const oversizedRes = await apiModQueueSubmit(oversizedReq, env, '10001');
    expect(oversizedRes.status).toBe(413);
    expect(r2.store.size).toBe(0);

    // 2. 并发提交 2 个合法 .osz 到 maxPending=1 的队列：仅 1 个成功，另一个 409 且 R2 不留孤儿文件
    const oszBytes = makeStoredZip([
      {
        name: 'map.osu',
        content: 'osu file format v14\n[Metadata]\nTitle:Concurrent\nArtist:A\nCreator:B\nVersion:Normal\n',
      },
    ]);
    const makeUploadReq = () => {
      const fd = new FormData();
      fd.append('file', new File([oszBytes], 'map.osz'));
      return new Request('https://x.test/api/mod-queues/by-user/10001/submissions', {
        method: 'POST',
        headers: cookie(subTok),
        body: fd,
      });
    };
    const [rA, rB] = await Promise.all([
      apiModQueueSubmit(makeUploadReq(), env, '10001'),
      apiModQueueSubmit(makeUploadReq(), env, '10001'),
    ]);
    const statuses = [rA.status, rB.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(r2.store.size).toBe(1);
  });

  it('禁止向自己的 Mod Queue 投稿，且标记已阅后仍受总活跃 .osz 数量上限约束', async () => {
    const f = makeFixture();
    const r2 = makeMemoryR2();
    const env = { DB: f.db, SOUNDS: r2.bucket, RATE_LIMITS: 'off' } as unknown as Env;

    seedUser(f, 1, 10001, 'Owner');
    seedUser(f, 2, 20002, 'Spammer');
    const ownerTok = await createSession(f.db, 1);
    const spamTok = await createSession(f.db, 2);
    const cookie = (t: string) => ({ Cookie: `osl_session=${t}` });

    await apiModQueueMePut(
      new Request('https://x.test/api/mod-queues/me', {
        method: 'PUT',
        headers: { ...cookie(ownerTok), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'AntiAbuse', isOpen: true, isListed: false, maxPending: 50 }),
      }),
      env,
    );

    const oszBytes = makeStoredZip([
      {
        name: 'map.osu',
        content: 'osu file format v14\n[Metadata]\nTitle:Test\nArtist:A\nCreator:B\nVersion:Normal\n',
      },
    ]);

    // 1. 不能向自己投稿
    const selfFd = new FormData();
    selfFd.append('file', new File([oszBytes], 'self.osz'));
    const selfRes = await apiModQueueSubmit(
      new Request('https://x.test/api/mod-queues/by-user/10001/submissions', {
        method: 'POST',
        headers: cookie(ownerTok),
        body: selfFd,
      }),
      env,
      '10001',
    );
    expect(selfRes.status).toBe(400);
    expect(r2.store.size).toBe(0);

    // 2. 即使队列主不断把待阅标为已阅，同一投稿人活跃 .osz 总数达到 5 个后依然被拒
    for (let i = 0; i < 5; i++) {
      const fd = new FormData();
      fd.append('file', new File([oszBytes], `m${i}.osz`));
      const res = await apiModQueueSubmit(
        new Request('https://x.test/api/mod-queues/by-user/10001/submissions', {
          method: 'POST',
          headers: cookie(spamTok),
          body: fd,
        }),
        env,
        '10001',
      );
      expect(res.status).toBe(201);
      const { submission } = (await res.json()) as { submission: { id: string } };
      const readRes = await apiModQueueSubmissionPatch(
        new Request(`https://x.test/api/mod-queues/submissions/${submission.id}`, {
          method: 'PATCH',
          headers: { ...cookie(ownerTok), 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'read' }),
        }),
        env,
        submission.id,
      );
      expect(readRes.status).toBe(200);
    }

    const overCapFd = new FormData();
    overCapFd.append('file', new File([oszBytes], 'm5.osz'));
    const overCapRes = await apiModQueueSubmit(
      new Request('https://x.test/api/mod-queues/by-user/10001/submissions', {
        method: 'POST',
        headers: cookie(spamTok),
        body: overCapFd,
      }),
      env,
      '10001',
    );
    expect(overCapRes.status).toBe(409);
    expect(r2.store.size).toBe(5);
  });
});
