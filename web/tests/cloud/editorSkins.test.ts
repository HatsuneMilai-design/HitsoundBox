import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { securityDbFixture } from './securityDbFixture';
import { quotaFixture } from './quotaFixture';
import { createSession } from '../../cloud/src/db';
import { EDITOR_SCHEMA, ensureEditorSchema, apiEditorBlobPut, apiEditorBlobGet, apiEditorSaveDelete } from '../../cloud/src/editorSaves';
import { apiEditorSkinCreate, apiEditorSkinDelete, apiEditorSkinGet, apiEditorSkinsList, apiSkinBlobsCheck, apiSkinBlobGet, apiSkinBlobPut } from '../../cloud/src/editorSkins';
import { apiWorkshopProjectDelete } from '../../cloud/src/workshopProjects';
import { DEFAULT_SKIN_CONFIG, SKIN_LIMITS } from '../../src/editor/skin/types';
import type { CloudSkinManifest } from '../../src/editor/skin/skinCloudPolicy';

const opened: { close(): void }[] = [];
afterEach(() => opened.splice(0).forEach(db => db.close()));
const shaOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const asset = new TextEncoder().encode('immutable local skin sound bytes');
const assetSha = shaOf(asset);
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const id = 'skin-owner-a';

async function fixture(legacy?: 3 | 4) {
  const f = securityDbFixture(), r2 = quotaFixture();
  opened.push(f.sqlite, r2.sqlite);
  f.sqlite.exec(`INSERT INTO users(id,username,role,status) VALUES
    (2,'owner','user','normal'),(3,'other','user','normal'),(4,'admin','superadmin','normal');`);
  if (legacy) {
    for (const sql of EDITOR_SCHEMA.filter(sql => !sql.includes('editor_save_meta') && (legacy === 4 || !sql.includes('editor_skin')))) f.sqlite.exec(sql);
    f.sqlite.exec('CREATE TABLE schema_meta(key TEXT PRIMARY KEY,v INTEGER NOT NULL)');
    f.sqlite.prepare('INSERT INTO schema_meta VALUES(?,?)').run('editor', legacy);
    f.sqlite.prepare('INSERT INTO editor_blobs(user_id,sha256,size,created_at) VALUES(?,?,?,?)').run(2, assetSha, asset.length, Date.now());
  }
  await ensureEditorSchema(f.db);
  const env = { ...f.env, SOUNDS: r2.bucket } as typeof f.env & { SOUNDS: typeof r2.bucket };
  const tokens = new Map<number, string>();
  for (const user of [2, 3, 4]) tokens.set(user, await createSession(f.db, user));
  const request = (method: string, path: string, body?: unknown, user: number | null = 2, raw = false) => new Request(`https://example.test${path}`, {
    method, headers: { ...(user === null ? {} : { Cookie: `osl_session=${tokens.get(user)}` }), ...(raw ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: raw ? body as BodyInit : JSON.stringify(body) }),
  });
  const upload = async (bytes: Uint8Array, user = 2) => {
    const sha = shaOf(bytes), response = await apiEditorBlobPut(request('PUT', `/api/editor/blobs/${sha}`, bytes, user, true), env, sha);
    expect([200, 201]).toContain(response.status);
    return sha;
  };
  const manifest = (): CloudSkinManifest => ({ format: 'hitsoundbox-skin', version: 1, name: '本机皮肤', author: 'Skin Artist',
    config: { ...DEFAULT_SKIN_CONFIG, comboColours: [[12, 120, 240]] }, assets: [{ path: 'normal-hitnormal.wav', sha256: assetSha, size: asset.length }] });
  const prepare = async (value: unknown = manifest(), user = 2, skinId = id) => {
    await upload(asset, user); const bytes = encode(value), sha = await upload(bytes, user);
    return { id: skinId, manifest: sha, blobs: [assetSha, sha] };
  };
  const create = (body: unknown, user: number | null = 2) => apiEditorSkinCreate(request('POST', '/api/editor/skins', body, user), env);
  const remove = (skinId = id, user: number | null = 2) => apiEditorSkinDelete(request('DELETE', `/api/editor/skins/${skinId}`, undefined, user), env, skinId);
  const get = (skinId = id, user: number | null = 2) => apiEditorSkinGet(request('GET', `/api/editor/skins/${skinId}`, undefined, user), env, skinId);
  const list = (user: number | null = 2) => apiEditorSkinsList(request('GET', '/api/editor/skins', undefined, user), env);
  const blobGet = (sha: string, user = 2) => apiEditorBlobGet(request('GET', `/api/editor/blobs/${sha}`, undefined, user), env, sha);
  return { ...f, env, objects: r2.objects, bucket: r2.bucket, request, upload, manifest, prepare, create, remove, get, list, blobGet };
}

describe('private cloud skins authorization and lifetime', () => {
  it('stale account-bound requests reject all skin and blob actions before touching either account', async () => {
    const f = await fixture(), body = await f.prepare();
    expect((await f.create(body)).status).toBe(201);
    const stale = (method: string, url: string, payload?: unknown, raw = false) => {
      const request = f.request(method, url, payload, 2, raw); request.headers.set('X-Skin-Account', '3'); return request;
    };
    const responses = [
      await apiEditorSkinsList(stale('GET', '/api/editor/skins'), f.env),
      await apiEditorSkinGet(stale('GET', `/api/editor/skins/${id}`), f.env, id),
      await apiEditorSkinCreate(stale('POST', '/api/editor/skins', body), f.env),
      await apiEditorSkinDelete(stale('DELETE', `/api/editor/skins/${id}`), f.env, id),
      await apiSkinBlobsCheck(stale('POST', '/api/editor/skins/blobs/check', { shas: [assetSha] }), f.env),
      await apiSkinBlobGet(stale('GET', `/api/editor/skins/blobs/${assetSha}`), f.env, assetSha),
      await apiSkinBlobPut(stale('PUT', `/api/editor/skins/blobs/${assetSha}`, asset, true), f.env, assetSha),
    ];
    expect(responses.map(response => response.status)).toEqual(Array(7).fill(409));
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_skins').get()).toEqual({ n: 1 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_blobs WHERE user_id=3').get()).toEqual({ n: 0 });
    expect((await f.get()).status).toBe(200);
  });

  it('anonymous cannot list/read/create/delete; suspended writers cannot upload/delete but retain reads', async () => {
    const f = await fixture(), body = await f.prepare();
    expect((await f.create(body)).status).toBe(201);
    for (const response of [await f.list(null), await f.get(id, null), await f.create(body, null), await f.remove(id, null)]) expect(response.status).toBe(401);
    f.sqlite.exec("UPDATE users SET status='suspended' WHERE id=2");
    expect((await f.create({ ...body, id: 'new-id' })).status).toBe(403);
    expect((await f.remove()).status).toBe(403);
    expect((await f.list()).status).toBe(200);
    expect((await f.get()).status).toBe(200);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_skins').get()).toEqual({ n: 1 });
  });

  it('other accounts and superadmin cannot read/delete/download owner skin; list is private and no-store', async () => {
    const f = await fixture(), body = await f.prepare();
    expect((await f.create(body)).status).toBe(201);
    for (const user of [3, 4]) {
      expect(await (await f.list(user)).json()).toEqual({ skins: [] });
      expect((await f.get(id, user)).status).toBe(404);
      expect((await f.remove(id, user)).status).toBe(404);
      expect((await f.blobGet(assetSha, user)).status).toBe(404);
    }
    const list = await f.list();
    expect(list.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await list.json()).toMatchObject({ skins: [{ id, name: '本机皮肤', author: 'Skin Artist', fileCount: 1 }] });
    expect(await (await f.get()).json()).toMatchObject({ skin: { id }, manifest: body.manifest, blobs: body.blobs });
  });

  it('one snapshot retry is idempotent; conflicting replacement is rejected; final delete releases objects and shared quota', async () => {
    const f = await fixture(), body = await f.prepare();
    expect((await f.create(body)).status).toBe(201);
    const repeat = await f.create(body);
    expect(repeat.status).toBe(200); expect(await repeat.json()).toMatchObject({ unchanged: true });
    expect((await f.create({ ...body, manifest: assetSha })).status).toBe(409);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_skins').get()).toEqual({ n: 1 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_skin_blobs').get()).toEqual({ n: 2 });
    expect(f.objects.size).toBe(2);
    expect((await f.remove()).status).toBe(200);
    expect(f.objects.size).toBe(0);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_skins').get()).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_skin_blobs').get()).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=2').get()).toEqual({ bytes: 0 });
    expect((await f.remove()).status).toBe(404);
  });

  it('same local skin ID is independently usable by two accounts', async () => {
    const f = await fixture(), a = await f.prepare(), b = await f.prepare(f.manifest(), 3);
    expect((await f.create(a)).status).toBe(201);
    expect((await f.create(b, 3)).status).toBe(201);
    expect((await f.remove(id, 3)).status).toBe(200);
    expect((await f.get()).status).toBe(200);
    expect((await f.blobGet(assetSha)).status).toBe(200);
  });
});

describe('cloud skin validation and resource budgets', () => {
  it('rejects malformed upload body, missing registrations, repeated hashes and unlisted content', async () => {
    const f = await fixture();
    const sha = 'a'.repeat(64);
    for (const body of [null, {}, { id: '../escape', manifest: sha, blobs: [sha, assetSha] }, { id, manifest: sha, blobs: [sha] },
      { id, manifest: sha, blobs: [sha, sha] }, { id, manifest: sha, blobs: [assetSha] }, { id, manifest: sha.toUpperCase(), blobs: [sha, assetSha] },
      { id, manifest: sha, blobs: [sha, assetSha] }]) expect((await f.create(body)).status, JSON.stringify(body)).toBe(400);
    const valid = await f.prepare();
    expect((await f.create({ ...valid, blobs: [valid.manifest, 'b'.repeat(64)] })).status).toBe(400);
    const unrelated = await f.upload(new TextEncoder().encode('unused'));
    expect((await f.create({ ...valid, blobs: [...valid.blobs, unrelated] })).status).toBe(400);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_skins').get()).toEqual({ n: 0 });
  });

  it('validates actual manifest schema, paths, sizes, options and cumulative expansion instead of trusting client summary', async () => {
    const f = await fixture(), good = f.manifest();
    const cases: unknown[] = [
      { ...good, format: 'untrusted' }, { ...good, version: 2 }, { ...good, name: 'bad\u0000name' },
      { ...good, assets: [] }, { ...good, assets: [good.assets[0], good.assets[0]] },
      ...['../escape.wav', '/absolute.wav', 'sub\\file.wav', 'a/./file.wav', 'x//y.wav', 'https://remote.test/a.png', 'X.png', 'file.svg'].map(path => ({ ...good, assets: [{ ...good.assets[0], path }] })),
      { ...good, assets: [{ ...good.assets[0], size: asset.length + 1 }] },
      { ...good, assets: [{ ...good.assets[0], size: SKIN_LIMITS.maxFileBytes + 1 }] },
      { ...good, config: { ...good.config, comboColours: [[256, 0, 0]] } },
      { ...good, config: { ...good.config, hitCirclePrefix: '../bad' } },
      { ...good, config: { ...good.config, hitCircleOverlap: Infinity } },
      { ...good, assets: Array.from({ length: SKIN_LIMITS.maxFiles + 1 }, (_, i) => ({ ...good.assets[0], path: `file-${i}.wav` })) },
      { ...good, assets: Array.from({ length: 5 }, (_, i) => ({ ...good.assets[0], path: `file-${i}.wav`, size: SKIN_LIMITS.maxFileBytes })) },
      { ...good, ignored: JSON.parse('['.repeat(13) + '0' + ']'.repeat(13)) },
    ];
    for (const [index, value] of cases.entries()) {
      const body = await f.prepare(value, 2, `bad-${index}`);
      expect((await f.create(body)).status, `invalid case ${index}`).toBe(400);
    }
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_skins').get()).toEqual({ n: 0 });
  });

  it('blob upload checks real content digest before skin references can be registered', async () => {
    const f = await fixture();
    const response = await apiEditorBlobPut(f.request('PUT', `/api/editor/blobs/${assetSha}`, 'different bytes', 2, true), f.env, assetSha);
    expect(response.status).toBe(400);
    expect(f.objects.size).toBe(0);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_blobs').get()).toEqual({ n: 0 });
  });

  it('supports 256 file aliases sharing one content blob without multiplying physical bytes, and enforces 12 snapshot cap', async () => {
    const f = await fixture(), m = f.manifest();
    m.assets = Array.from({ length: SKIN_LIMITS.maxFiles }, (_, i) => ({ ...m.assets[0], path: `sample-${i}.wav` }));
    const body = await f.prepare(m);
    const first = await f.create(body);
    expect(first.status).toBe(201); expect(await first.json()).toMatchObject({ skin: { fileCount: 256 } });
    for (let n = 1; n < 12; n++) expect((await f.create({ ...body, id: `skin-${n}` })).status).toBe(201);
    expect((await f.create({ ...body, id: 'thirteenth' })).status).toBe(413);
    expect((await f.create(body)).status).toBe(200);
    expect(f.objects.size).toBe(2);
  });

  it('uses the existing editor byte quota across skin and ordinary editor uploads', async () => {
    const f = await fixture();
    f.sqlite.exec("INSERT INTO settings(key,value) VALUES('maxEditorStorageMBPerUser','1') ON CONFLICT(key) DO UPDATE SET value='1'");
    const bytes = new Uint8Array(600 * 1024).fill(1), sha = await f.upload(bytes), m = f.manifest();
    m.assets = [{ path: 'hitcircle.png', sha256: sha, size: bytes.length }];
    const manifest = await f.upload(encode(m));
    expect((await f.create({ id, manifest, blobs: [sha, manifest] })).status).toBe(201);
    const extra = new Uint8Array(500 * 1024).fill(2), extraSha = shaOf(extra);
    expect((await apiEditorBlobPut(f.request('PUT', `/api/editor/blobs/${extraSha}`, extra, 2, true), f.env, extraSha)).status).toBe(413);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_blob_reservations').get()).toEqual({ n: 0 });
    expect((await f.blobGet(sha)).status).toBe(200);
  });
});

describe('cloud skin garbage collection and schema compatibility', () => {
  it('two skins pin shared blobs until the last independent snapshot is deleted', async () => {
    const f = await fixture(), body = await f.prepare();
    expect((await f.create(body)).status).toBe(201);
    expect((await f.create({ ...body, id: 'skin-second' })).status).toBe(201);
    expect((await f.remove()).status).toBe(200);
    expect((await f.blobGet(assetSha)).status).toBe(200);
    expect((await f.get('skin-second')).status).toBe(200);
    expect(f.objects.size).toBe(2);
    expect((await f.remove('skin-second')).status).toBe(200);
    expect(f.objects.size).toBe(0);
  });

  it('deleting ordinary editor/workshop references cannot collect skin assets; deleting skin preserves their references too', async () => {
    const f = await fixture(), body = await f.prepare();
    expect((await f.create(body)).status).toBe(201);
    const editorId = 'a1000000-0000-4000-8000-000000000001', workshopId = 'a1000000-0000-4000-8000-000000000002';
    const insertEditor = () => f.sqlite.prepare('INSERT INTO editor_saves(id,user_id,file_key,name,manifest,blobs,size,created_at) VALUES(?,?,?,?,?,?,?,?)').run(editorId, 2, 'file', 'test', body.manifest, JSON.stringify(body.blobs), asset.length, Date.now());
    const insertWorkshop = () => {
      f.sqlite.prepare('INSERT INTO workshop_projects(id,user_id,name,manifest,blobs,size,created_at) VALUES(?,?,?,?,?,?,?)').run(workshopId, 2, 'test', body.manifest, JSON.stringify(body.blobs), asset.length, Date.now());
      for (const sha of body.blobs) f.sqlite.prepare('INSERT INTO workshop_project_blobs(project_id,user_id,sha256) VALUES(?,?,?)').run(workshopId, 2, sha);
    };
    insertEditor(); insertWorkshop();
    expect((await apiEditorSaveDelete(f.request('DELETE', `/api/editor/saves/${editorId}`), f.env, editorId)).status).toBe(200);
    expect((await apiWorkshopProjectDelete(f.request('DELETE', `/api/workshop/projects/${workshopId}`), f.env, workshopId)).status).toBe(200);
    expect(f.objects.size).toBe(2);
    insertEditor(); insertWorkshop();
    expect((await f.remove()).status).toBe(200);
    expect(f.objects.size).toBe(2);
    expect((await apiEditorSaveDelete(f.request('DELETE', `/api/editor/saves/${editorId}`), f.env, editorId)).status).toBe(200);
    expect(f.objects.size).toBe(2);
    expect((await apiWorkshopProjectDelete(f.request('DELETE', `/api/workshop/projects/${workshopId}`), f.env, workshopId)).status).toBe(200);
    expect(f.objects.size).toBe(0);
    expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=2').get()).toEqual({ bytes: 0 });
  });

  it.each([3, 4] as const)('upgrades an existing schema v%i without replacing old registrations or usage', async version => {
    const f = await fixture(version);
    expect(f.sqlite.prepare("SELECT v FROM schema_meta WHERE key='editor'").get()).toEqual({ v: 5 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_save_meta').get()).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_skins').get()).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_skin_blobs').get()).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=2').get()).toEqual({ bytes: asset.length });
    expect(f.sqlite.prepare('SELECT size FROM editor_blobs WHERE user_id=2 AND sha256=?').get(assetSha)).toEqual({ size: asset.length });
  });
});
