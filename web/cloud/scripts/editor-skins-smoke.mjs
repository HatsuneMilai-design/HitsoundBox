/** Private skins against isolated production workerd/D1/R2. Never contacts production. */
import './smoke-environment.mjs';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cloud = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(cloud, '.smoke/editor-skins');
// Isolated source snapshots reuse installed dependencies; no install or remote calls.
const dependencyCloud = [cloud, path.resolve(cloud, '../../../cloud')].find(p => existsSync(path.join(p, 'node_modules/miniflare')));
if (!dependencyCloud) throw new Error('Existing cloud/node_modules/miniflare is required');
const require = createRequire(path.join(dependencyCloud, 'package.json'));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare'), esbuild = require('esbuild');
const helperText = directory => readFileSync(path.join(directory, 'scripts/build.mjs'), 'utf8').replace(/\r\n/g, '\n');
if (helperText(cloud) !== helperText(dependencyCloud)) throw new Error('Build helper differs from exact source');
const { sharedBuildOpts, copyWasmTo } = await import(pathToFileURL(path.join(dependencyCloud, 'scripts/build.mjs')).href);
mkdirSync(out, { recursive: true });
await esbuild.build({ ...sharedBuildOpts, nodePaths: [path.join(dependencyCloud, 'node_modules')], entryPoints: [path.join(cloud, 'src/worker.ts')], outfile: path.join(out, 'worker.mjs'), logLevel: 'silent' });
copyWasmTo(out);
const stateParent = process.platform === 'win32' && out.length > 90 && process.env.TEMP ? process.env.TEMP : out;
const ownedState = process.env.OSL_SKIN_SMOKE_STATE ? null : mkdtempSync(path.join(stateParent, 'es-'));
const runtimeState = ownedState ?? path.resolve(process.env.OSL_SKIN_SMOKE_STATE);
mkdirSync(runtimeState, { recursive: true });
let outbound = 0;
const mf = new Miniflare(convertV4MiniflareOptions({
  modules: [{ type: 'ESModule', path: path.join(out, 'worker.mjs') }, ...['unrar.wasm', '7zz.wasm', 'xz.wasm'].map(name => ({ type: 'CompiledWasm', path: path.join(out, 'wasm', name) }))],
  compatibilityDate: '2026-09-20', d1Databases: { DB: 'editor-skins-isolated' }, r2Buckets: { SOUNDS: 'editor-skins-isolated' },
  resourcePersistencePath: runtimeState, resourceTmpPath: path.join(runtimeState, 'tmp'), unsafeDevRegistryPath: path.join(runtimeState, 'registry'),
  bindings: { RATE_LIMITS: 'off', EDGE_CACHE: 'off' },
  outboundService: () => { outbound++; return new Response('External access blocked', { status: 599 }); },
  serviceBindings: { ASSETS: () => new Response('not found', { status: 404 }) },
}));
const base = 'https://editor-skins.test', startedAt = new Date().toISOString(), results = [];
const hash = value => createHash('sha256').update(value).digest('hex');
const assert = (value, reason) => { if (!value) throw new Error(reason); };
const equal = (a, b, reason) => assert(JSON.stringify(a) === JSON.stringify(b), `${reason}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const check = async (name, fn) => {
  try { await fn(); results.push({ name, passed: true }); console.log('PASS ' + name); }
  catch (error) { results.push({ name, passed: false, error: error.stack || String(error) }); console.log('FAIL ' + name + ': ' + error.message); }
};

try {
  const db = await mf.getD1Database('DB'), bucket = await mf.getR2Bucket('SOUNDS');
  for (const filename of readdirSync(path.join(cloud, 'migrations')).filter(name => /^\d+.*\.sql$/.test(name)).sort()) {
    let statement = '', trigger = false;
    for (const line of readFileSync(path.join(cloud, 'migrations', filename), 'utf8').split('\n')) {
      if (!line.trim() || line.trim().startsWith('--')) continue;
      statement += line + '\n'; if (/^\s*CREATE\s+TRIGGER\b/i.test(statement)) trigger = true;
      if (!/;\s*$/.test(line) || trigger && !/^\s*END;\s*$/i.test(line)) continue;
      await db.prepare(statement.trim()).run(); statement = ''; trigger = false;
    }
    assert(!statement.trim(), 'Complete migration ' + filename);
  }
  await db.prepare("INSERT INTO users(osu_id,username,role) VALUES(774001,'SkinOwner','user'),(774002,'SkinOther','user'),(774003,'SkinAdmin','superadmin')").run();
  const users = (await db.prepare('SELECT id FROM users WHERE osu_id BETWEEN 774001 AND 774003 ORDER BY osu_id').all()).results;
  const userOf = {};
  for (const [i, token] of ['skin-owner', 'skin-other', 'skin-admin'].entries()) {
    userOf[token] = users[i].id;
    await db.prepare("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,datetime('now','+1 day'))").bind(hash(token), users[i].id).run();
  }
  const request = async (url, method = 'GET', body, token = 'skin-owner', origin = base, raw = false, account = userOf[token]) => {
    const response = await mf.dispatchFetch(base + url, { method,
      headers: { ...(token ? { Cookie: `osl_session=${token}` } : {}), ...(origin ? { Origin: origin } : {}),
        ...(account === undefined ? {} : { 'X-Skin-Account': String(account) }), ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: raw ? body : JSON.stringify(body) } : {}),
    });
    return { status: response.status, headers: Object.fromEntries(response.headers), body: await response.json().catch(() => null) };
  };
  const endpoint = '/api/editor/skins';
  const put = async (bytes, token = 'skin-owner') => {
    const sha = hash(bytes), result = await request(`${endpoint}/blobs/${sha}`, 'PUT', bytes, token, base, true);
    assert([200, 201].includes(result.status), `Blob put: ${JSON.stringify(result)}`); return sha;
  };
  const audio = Buffer.from('immutable private skin WAV fixture'), audioSha = hash(audio), id = 'skin-local-first', second = 'skin-local-second';
  const config = { hitCirclePrefix: 'default', hitCircleOverlap: -2, overlayAboveNumber: true, comboColours: [[230, 70, 150]], sliderBallTint: false };
  const manifest = { format: 'hitsoundbox-skin', version: 1, name: '自定义测试皮肤', author: 'Skin Artist', config, assets: [{ path: 'normal-hitnormal.wav', sha256: audioSha, size: audio.length }] };
  let manifestSha, body;

  // Simulate a pre-skin editor installation before the first editor request.
  await db.prepare('CREATE TABLE IF NOT EXISTS schema_meta(key TEXT PRIMARY KEY,v INTEGER NOT NULL)').run();
  await db.prepare("INSERT INTO schema_meta VALUES('editor',3) ON CONFLICT(key) DO UPDATE SET v=3").run();
  await db.prepare('CREATE TABLE IF NOT EXISTS editor_blobs(user_id INTEGER NOT NULL,sha256 TEXT NOT NULL,size INTEGER NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(user_id,sha256))').run();
  await db.prepare('CREATE TABLE IF NOT EXISTS editor_usage(user_id INTEGER PRIMARY KEY,bytes INTEGER NOT NULL DEFAULT 0)').run();
  const oldSha = hash('legacy registration');
  await db.prepare('INSERT INTO editor_blobs(user_id,sha256,size,created_at) VALUES(?,?,?,?)').bind(users[0].id, oldSha, 19, Date.now()).run();
  await db.prepare('INSERT INTO editor_usage(user_id,bytes) VALUES(?,19) ON CONFLICT(user_id) DO UPDATE SET bytes=19').bind(users[0].id).run();

  await check('schema v3 upgrades lazily to v5 and preserves existing quota registration', async () => {
    equal((await request(endpoint)).status, 200, 'first skin list');
    equal((await db.prepare("SELECT v FROM schema_meta WHERE key='editor'").first()).v, 5, 'editor schema');
    equal((await db.prepare('SELECT bytes FROM editor_usage WHERE user_id=?').bind(users[0].id).first()).bytes, 19, 'legacy quota');
    equal((await db.prepare('SELECT COUNT(*) AS n FROM editor_blobs WHERE sha256=?').bind(oldSha).first()).n, 1, 'legacy file');
    await db.prepare('DELETE FROM editor_blobs WHERE user_id=? AND sha256=?').bind(users[0].id, oldSha).run();
  });
  await check('anonymous list/open/create/delete and cross-origin write denied', async () => {
    for (const [url, method, payload] of [[endpoint, 'GET'], [`${endpoint}/${id}`, 'GET'], [endpoint, 'POST', {}], [`${endpoint}/${id}`, 'DELETE']]) equal((await request(url, method, payload, null)).status, 401, 'anonymous ' + method);
    equal((await request(endpoint, 'POST', {}, 'skin-owner', 'https://evil.test')).status, 403, 'CSRF');
  });
  await check('account-bound skin and blob routes reject stale header before any registration', async () => {
    equal((await request(endpoint, 'GET', undefined, 'skin-owner', base, false, users[1].id)).status, 409, 'wrong list account');
    equal((await request(`${endpoint}/blobs/check`, 'POST', { shas: [audioSha] }, 'skin-owner', base, false, users[1].id)).status, 409, 'wrong check account');
    equal((await request(`${endpoint}/blobs/${audioSha}`, 'PUT', audio, 'skin-owner', base, true, users[1].id)).status, 409, 'wrong put account');
    equal((await db.prepare('SELECT COUNT(*) AS n FROM editor_blobs').first()).n, 0, 'no stale upload');
  });
  await check('private manifest and assets use verified shared blobs and shared editor quota', async () => {
    equal((await request(`${endpoint}/blobs/check`, 'POST', { shas: [audioSha] })).body.missing, [audioSha], 'missing own asset');
    equal(await put(audio), audioSha, 'audio digest'); manifestSha = await put(Buffer.from(JSON.stringify(manifest)));
    body = { id, manifest: manifestSha, blobs: [audioSha, manifestSha] };
    const saved = await request(endpoint, 'POST', body); equal(saved.status, 201, JSON.stringify(saved)); equal(saved.body.skin.id, id, 'skin id');
    equal(saved.body.skin.fileCount, 1, 'asset count');
    equal((await db.prepare('SELECT COUNT(*) AS n FROM editor_saves').first()).n, 0, 'not a fake beatmap');
    equal((await db.prepare('SELECT bytes FROM editor_usage WHERE user_id=?').bind(users[0].id).first()).bytes, audio.length + Buffer.byteLength(JSON.stringify(manifest)), 'one shared byte ledger');
    equal((await request(endpoint)).headers['cache-control'], 'private, no-store', 'private list');
  });
  await check('idempotent snapshot retry works and different immutable content cannot overwrite', async () => {
    const repeat = await request(endpoint, 'POST', body); equal(repeat.status, 200, 'retry'); equal(repeat.body.unchanged, true, 'unchanged');
    equal((await request(endpoint, 'POST', { ...body, manifest: audioSha })).status, 409, 'conflicting overwrite');
  });
  await check('only owner can list/read/delete/blob-download; superadmin cannot override private scope', async () => {
    for (const token of ['skin-other', 'skin-admin']) {
      equal((await request(endpoint, 'GET', undefined, token)).body.skins, [], 'other list');
      for (const method of ['GET', 'DELETE']) equal((await request(`${endpoint}/${id}`, method, undefined, token)).status, 404, 'other ' + method);
      equal((await request(`${endpoint}/blobs/${audioSha}`, 'GET', undefined, token)).status, 404, 'other blob');
    }
    const fetched = await mf.dispatchFetch(base + `${endpoint}/blobs/${audioSha}`, { headers: { Cookie: 'osl_session=skin-owner', 'X-Skin-Account': String(users[0].id) } });
    equal(fetched.status, 200, 'owner asset'); equal(hash(Buffer.from(await fetched.arrayBuffer())), audioSha, 'download SHA');
    equal(fetched.headers.get('Content-Type'), 'application/octet-stream', 'attachment type');
  });
  await check('account IDs may reuse a local skin ID without leaking or conflicting', async () => {
    await put(audio, 'skin-other'); await put(Buffer.from(JSON.stringify(manifest)), 'skin-other');
    equal((await request(endpoint, 'POST', body, 'skin-other')).status, 201, 'same ID second account');
    equal((await request(`${endpoint}/${id}`, 'DELETE', undefined, 'skin-other')).status, 200, 'second deletes own');
    equal((await request(`${endpoint}/${id}`)).status, 200, 'first intact');
  });
  await check('manifest path/schema/expanded bytes and payload references validated; incorrect blob SHA rejected', async () => {
    const cases = [
      { ...manifest, version: 2 }, { ...manifest, assets: [{ ...manifest.assets[0], path: '../escape.wav' }] },
      { ...manifest, assets: [{ ...manifest.assets[0], size: audio.length + 1 }] },
      { ...manifest, config: { ...config, comboColours: [[999, 0, 0]] } },
      { ...manifest, assets: Array.from({ length: 5 }, (_, i) => ({ ...manifest.assets[0], path: `file-${i}.wav`, size: 16 * 1024 * 1024 })) },
    ];
    for (const [i, value] of cases.entries()) { const sha = await put(Buffer.from(JSON.stringify(value))); equal((await request(endpoint, 'POST', { id: `invalid-${i}`, manifest: sha, blobs: [audioSha, sha] })).status, 400, 'invalid ' + i); }
    equal((await request(endpoint, 'POST', { id: 'missing-ref', manifest: manifestSha, blobs: [manifestSha, 'f'.repeat(64)] })).status, 400, 'missing ref');
    equal((await request(`${endpoint}/blobs/${audioSha}`, 'PUT', Buffer.from('different'), 'skin-owner', base, true)).status, 200, 'registered immutable retry skips body');
    const unchanged = await mf.dispatchFetch(base + `${endpoint}/blobs/${audioSha}`, { headers: { Cookie: 'osl_session=skin-owner' } });
    equal(hash(Buffer.from(await unchanged.arrayBuffer())), audioSha, 'registered content remains original');
    const freshSha = hash('new expected content');
    equal((await request(`${endpoint}/blobs/${freshSha}`, 'PUT', Buffer.from('different'), 'skin-owner', base, true)).status, 400, 'new content digest mismatch');
    equal((await db.prepare('SELECT COUNT(*) AS n FROM editor_blobs WHERE user_id=? AND sha256=?').bind(users[0].id, freshSha).first()).n, 0, 'bad new hash not registered');
  });
  await check('editor and workshop garbage collection preserve skin-pinned blobs', async () => {
    const editorId = crypto.randomUUID(), workshopId = crypto.randomUUID();
    await db.prepare('INSERT INTO editor_saves(id,user_id,file_key,name,manifest,blobs,size,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(editorId, users[0].id, 'gc-test', 'test', manifestSha, JSON.stringify(body.blobs), audio.length, Date.now()).run();
    await db.prepare('INSERT INTO workshop_projects(id,user_id,name,manifest,blobs,size,created_at) VALUES(?,?,?,?,?,?,?)').bind(workshopId, users[0].id, 'test', manifestSha, JSON.stringify(body.blobs), audio.length, Date.now()).run();
    for (const sha of body.blobs) await db.prepare('INSERT INTO workshop_project_blobs(project_id,user_id,sha256) VALUES(?,?,?)').bind(workshopId, users[0].id, sha).run();
    equal((await request('/api/editor/saves/' + editorId, 'DELETE')).status, 200, 'editor delete');
    equal((await request('/api/workshop/projects/' + workshopId, 'DELETE')).status, 200, 'workshop delete');
    equal((await request(`${endpoint}/blobs/${audioSha}`)).status, 200, 'skin original protected');
  });
  await check('two independent skin copies share content; deletion preserves the remaining copy', async () => {
    equal((await request(endpoint, 'POST', { ...body, id: second })).status, 201, 'second snapshot');
    equal((await request(`${endpoint}/${id}`, 'DELETE')).status, 200, 'delete first');
    equal((await request(`${endpoint}/blobs/${audioSha}`)).status, 200, 'second protects asset');
    equal((await request(`${endpoint}/${second}`)).status, 200, 'second metadata');
  });
  await check('skin deletion preserves editor and workshop pins; final existing-reference deletion reclaims assets', async () => {
    const editorId = crypto.randomUUID(), workshopId = crypto.randomUUID();
    await db.prepare('INSERT INTO editor_saves(id,user_id,file_key,name,manifest,blobs,size,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(editorId, users[0].id, 'reverse-gc', 'test', manifestSha, JSON.stringify(body.blobs), audio.length, Date.now()).run();
    await db.prepare('INSERT INTO workshop_projects(id,user_id,name,manifest,blobs,size,created_at) VALUES(?,?,?,?,?,?,?)').bind(workshopId, users[0].id, 'test', manifestSha, JSON.stringify(body.blobs), audio.length, Date.now()).run();
    for (const sha of body.blobs) await db.prepare('INSERT INTO workshop_project_blobs(project_id,user_id,sha256) VALUES(?,?,?)').bind(workshopId, users[0].id, sha).run();
    equal((await request(`${endpoint}/${second}`, 'DELETE')).status, 200, 'delete skin');
    equal((await request(`${endpoint}/blobs/${audioSha}`)).status, 200, 'old apps pin asset');
    equal((await request('/api/editor/saves/' + editorId, 'DELETE')).status, 200, 'delete editor');
    equal((await request(`${endpoint}/blobs/${audioSha}`)).status, 200, 'workshop pins asset');
    equal((await request('/api/workshop/projects/' + workshopId, 'DELETE')).status, 200, 'delete workshop');
    equal((await request(`${endpoint}/blobs/${audioSha}`)).status, 404, 'last reference collects');
  });
  await check('12-snapshot limit preserves existing immutable retries and deletion releases only registered bytes', async () => {
    await put(audio); await put(Buffer.from(JSON.stringify(manifest)));
    for (let i = 0; i < 12; i++) equal((await request(endpoint, 'POST', { ...body, id: `cap-${i}` })).status, 201, 'save ' + i);
    equal((await request(endpoint, 'POST', { ...body, id: 'cap-overflow' })).status, 413, '12 limit');
    equal((await request(endpoint, 'POST', { ...body, id: 'cap-0' })).status, 200, 'retry at cap');
    for (let i = 0; i < 12; i++) equal((await request(`${endpoint}/cap-${i}`, 'DELETE')).status, 200, 'delete ' + i);
    equal((await db.prepare('SELECT COUNT(*) AS n FROM editor_skin_blobs').first()).n, 0, 'no dangling pins');
    equal((await request(`${endpoint}/blobs/${audioSha}`)).status, 404, 'released original');
  });
  await check('skin uploads share the existing atomic editor quota; no independent cap bypass', async () => {
    await db.prepare("INSERT INTO settings(key,value) VALUES('maxEditorStorageMBPerUser','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
    await put(Buffer.alloc(600 * 1024, 1));
    const extra = Buffer.alloc(500 * 1024, 2);
    equal((await request('/api/editor/blobs/' + hash(extra), 'PUT', extra, 'skin-owner', base, true)).status, 413, 'combined quota');
    equal((await db.prepare('SELECT COUNT(*) AS n FROM editor_blob_reservations').first()).n, 0, 'no leaked reservation');
  });
  await check('suspended account cannot write skin or upload new bytes; no external requests occurred', async () => {
    await db.prepare("UPDATE users SET status='suspended' WHERE id=?").bind(users[0].id).run();
    equal((await request(endpoint, 'POST', body)).status, 403, 'suspended create');
    equal((await request(`${endpoint}/${id}`, 'DELETE')).status, 403, 'suspended delete');
    const bytes = Buffer.from('suspended-upload');
    equal((await request(`${endpoint}/blobs/${hash(bytes)}`, 'PUT', bytes, 'skin-owner', base, true)).status, 403, 'suspended upload');
    equal(outbound, 0, 'outbound requests');
    const objects = await bucket.list(); assert(objects.objects.every(o => o.key.startsWith('editor/')), 'isolated account blob keys only');
  });
} catch (error) { results.push({ name: 'setup/runtime', passed: false, error: error.stack || String(error), cause: error.cause?.stack || String(error.cause || '') }); }
finally {
  await mf.dispose();
  if (ownedState) rmSync(ownedState, {recursive:true, force:true});
  const report = { startedAt, finishedAt: new Date().toISOString(), engine: 'isolated production workerd/D1/R2', outbound, results,
    passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed).length };
  const output = path.join(out, 'report.json');
  mkdirSync(path.dirname(output), { recursive: true }); writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: report.passed, failed: report.failed, output })); if (report.failed) process.exitCode = 1;
}
