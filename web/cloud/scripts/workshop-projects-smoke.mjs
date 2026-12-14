/** Dedicated private projects against actual isolated workerd/D1/R2; no production or OAuth. */
import './smoke-environment.mjs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sharedBuildOpts, copyWasmTo } from './build.mjs';
const cloud = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), root = path.resolve(cloud, '..'), out = path.join(cloud, '.smoke/workshop-projects');
mkdirSync(out, { recursive: true });
await esbuild.build({ ...sharedBuildOpts, entryPoints: [path.join(cloud, 'src/worker.ts')], outfile: path.join(out, 'worker.mjs'), logLevel: 'silent' }); copyWasmTo(out);
// Bundle shared validation defaults so fixtures follow the same schema without executing browser code.
await esbuild.build({ entryPoints: [path.join(root, 'src/workshop/model.ts')], outfile: path.join(out, 'model.mjs'), bundle: true, platform: 'node', format: 'esm' });
const { DEFAULT_PATCH } = await import(new URL('../.smoke/workshop-projects/model.mjs', import.meta.url));
let outbound = 0;
const mf = new Miniflare(convertV4MiniflareOptions({ modules: [{ type: 'ESModule', path: path.join(out, 'worker.mjs') }, ...['unrar.wasm', '7zz.wasm', 'xz.wasm'].map(name => ({ type: 'CompiledWasm', path: path.join(out, 'wasm', name) }))], compatibilityDate: '2026-09-20', d1Databases: { DB: 'workshop-projects-local' }, r2Buckets: { SOUNDS: 'workshop-projects-local' }, bindings: { RATE_LIMITS: 'off', EDGE_CACHE: 'off' }, outboundService: () => { outbound++; return new Response('blocked', { status: 599 }); }, serviceBindings: { ASSETS: () => new Response('not found', { status: 404 }) } }));
const base = 'https://workshop-projects.test', results = [], startedAt = new Date().toISOString(), hash = value => createHash('sha256').update(value).digest('hex');
const assert = (value, reason) => { if (!value) throw new Error(reason); };
const equal = (a, b, reason) => assert(JSON.stringify(a) === JSON.stringify(b), `${reason}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const check = async (name, fn) => { try { await fn(); results.push({ name, passed: true }); console.log('PASS ' + name); } catch (e) { results.push({ name, passed: false, error: e.stack || String(e) }); console.log('FAIL ' + name + ': ' + e.message); } };
try {
  const db = await mf.getD1Database('DB'), bucket = await mf.getR2Bucket('SOUNDS');
  for (const filename of readdirSync(path.join(cloud, 'migrations')).filter(name => /^\d+.*\.sql$/.test(name)).sort()) {
    let statement = '', trigger = false;
    for (const line of readFileSync(path.join(cloud, 'migrations', filename), 'utf8').split('\n')) {
      if (!line.trim() || line.trim().startsWith('--')) continue; statement += line + '\n'; if (/^\s*CREATE\s+TRIGGER\b/i.test(statement)) trigger = true;
      if (!/;\s*$/.test(line) || trigger && !/^\s*END;\s*$/i.test(line)) continue; await db.prepare(statement.trim()).run(); statement = ''; trigger = false;
    }
    assert(!statement.trim(), 'complete migration ' + filename);
  }
  await db.prepare("INSERT INTO users(osu_id,username,role) VALUES(773001,'ProjectOwner','user'),(773002,'ProjectOther','user'),(773003,'ProjectAdmin','superadmin')").run();
  const users = (await db.prepare('SELECT id FROM users WHERE osu_id BETWEEN 773001 AND 773003 ORDER BY osu_id').all()).results;
  for (const [i, token] of ['project-owner', 'project-other', 'project-admin'].entries()) await db.prepare("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,datetime('now','+1 day'))").bind(hash(token), users[i].id).run();
  const request = async (url, method = 'GET', body, token = 'project-owner', origin = base, raw = false) => {
    const response = await mf.dispatchFetch(base + url, { method, headers: { ...(token ? { Cookie: `osl_session=${token}` } : {}), ...(origin ? { Origin: origin } : {}), ...(body && !raw ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: raw ? body : JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const put = async (bytes, prefix = '/api/workshop/blobs/') => { const sha = hash(bytes), result = await request(prefix + sha, 'PUT', bytes, 'project-owner', base, true); equal(result.status, 201, JSON.stringify(result)); return sha; };
  const audio = Buffer.from('immutable original WAV fixture bytes'), audioSha = hash(audio), id = 'a1000000-0000-4000-8000-000000000001', secondId = 'a1000000-0000-4000-8000-000000000002';
  const manifest = { kind: 'osl-workshop-project', version: 1, name: '完整私人工程', activeId: 'track-b', tracks: [
    { id: 'track-a', patch: { ...DEFAULT_PATCH, gain: .3, offset: .25, pan: -.5 }, note: 72, included: false, sample: { sha256: audioSha, name: 'snare.wav', origin: { kind: 'drum', packId: 'black-pearl', file: 'snare.wav' } } },
    { id: 'track-b', patch: { ...DEFAULT_PATCH, gain: 1.2, offset: .5, pan: .6 }, note: 48, included: true, sample: { sha256: audioSha, name: 'copy.wav' } },
  ], assets: [{ sha256: audioSha, size: audio.length }] };
  let manifestSha, body;
  await check('anonymous and cross-origin writes rejected; no project created', async () => {
    equal((await request('/api/workshop/projects', 'GET', undefined, null)).status, 401, 'anonymous list');
    equal((await request('/api/workshop/projects', 'POST', {}, null)).status, 401, 'anonymous create');
    equal((await request('/api/workshop/projects', 'POST', {}, 'project-owner', 'https://evil.test')).status, 403, 'CSRF');
  });
  await check('raw originals and project manifest use shared registered blobs; dedicated project created private', async () => {
    equal(await put(audio), audioSha, 'audio SHA'); manifestSha = await put(Buffer.from(JSON.stringify(manifest))); body = { id, manifest: manifestSha, blobs: [audioSha, manifestSha] };
    const created = await request('/api/workshop/projects', 'POST', body); equal(created.status, 201, JSON.stringify(created)); equal(created.body.project.id, id, 'project ID');
    equal((await db.prepare('SELECT COUNT(*) AS n FROM editor_saves').first()).n, 0, 'not a fake beatmap');
    equal((await db.prepare('SELECT COUNT(*) AS n FROM workshop_project_blobs WHERE project_id=?').bind(id).first()).n, 2, 'dedup two references');
    equal((await db.prepare('SELECT bytes FROM editor_usage WHERE user_id=?').bind(users[0].id).first()).bytes, audio.length + Buffer.byteLength(JSON.stringify(manifest)), 'same quota ledger');
  });
  await check('same fixed ID/content retry returns original, different content cannot overwrite', async () => {
    const retried = await request('/api/workshop/projects', 'POST', body); equal(retried.status, 200, 'idempotent'); equal(retried.body.unchanged, true, 'unchanged');
    equal((await request('/api/workshop/projects', 'POST', { ...body, manifest: audioSha })).status, 409, 'no overwrite');
    equal((await db.prepare('SELECT COUNT(*) AS n FROM workshop_projects').first()).n, 1, 'one snapshot');
  });
  await check('only owner can list/open/delete/download; admin has no private override', async () => {
    equal((await request('/api/workshop/projects')).body.projects.length, 1, 'owner list');
    for (const token of ['project-other', 'project-admin']) {
      equal((await request('/api/workshop/projects', 'GET', undefined, token)).body.projects.length, 0, 'other list');
      equal((await request('/api/workshop/projects/' + id, 'GET', undefined, token)).status, 404, 'other open');
      equal((await request('/api/workshop/projects/' + id, 'DELETE', undefined, token)).status, 404, 'other delete');
      equal((await request('/api/workshop/blobs/' + audioSha, 'GET', undefined, token)).status, 404, 'other audio');
    }
    const fetched = await mf.dispatchFetch(base + '/api/workshop/blobs/' + manifestSha, { headers: { Cookie: 'osl_session=project-owner' } });
    equal(fetched.headers.get('Content-Type'), 'application/octet-stream', 'sandbox attachment'); equal(JSON.parse(await fetched.text()), manifest, 'all parameters and origins');
  });
  await check('bad manifest refs/provenance and hash mismatch never create a project', async () => {
    const invalid = { ...manifest, tracks: [{ ...manifest.tracks[0], sample: { ...manifest.tracks[0].sample, origin: { kind: 'drum', packId: 'unknown', file: '../escape.wav' } } }] }, sha = await put(Buffer.from(JSON.stringify(invalid)));
    equal((await request('/api/workshop/projects', 'POST', { id: crypto.randomUUID(), manifest: sha, blobs: [audioSha, sha] })).status, 400, 'bad provenance');
    equal((await request('/api/workshop/projects', 'POST', { id: crypto.randomUUID(), manifest: manifestSha, blobs: [manifestSha] })).status, 400, 'unlisted source');
    equal((await request('/api/workshop/blobs/' + audioSha, 'PUT', Buffer.from('different'), 'project-owner', base, true)).status, 400, 'hash mismatch');
  });
  await check('editor GC cannot remove source referenced by a dedicated workshop project', async () => {
    const fake = crypto.randomUUID();
    await db.prepare('INSERT INTO editor_saves(id,user_id,file_key,name,manifest,blobs,size,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(fake,users[0].id,'gc-fixture','fixture',manifestSha,JSON.stringify([audioSha,manifestSha]),audio.length,Date.now()).run();
    equal((await request('/api/editor/saves/' + fake, 'DELETE')).status, 200, 'delete editor reference');
    const key = (await db.prepare('SELECT object_key FROM editor_blob_objects WHERE user_id=? AND sha256=?').bind(users[0].id,audioSha).first()).object_key;
    assert(await bucket.get(key), 'protected R2 original'); equal((await request('/api/workshop/projects/' + id)).status, 200, 'project still opens');
  });
  await check('independent project copies share original bytes; deleting first preserves second, final deletion releases quota', async () => {
    equal((await request('/api/workshop/projects', 'POST', { ...body, id: secondId })).status, 201, 'second snapshot');
    equal((await request('/api/workshop/projects/' + id, 'DELETE')).status, 200, 'delete first');
    equal((await request('/api/workshop/blobs/' + audioSha)).status, 200, 'second pins original');
    equal((await request('/api/workshop/projects/' + secondId, 'DELETE')).status, 200, 'delete second');
    equal((await request('/api/workshop/blobs/' + audioSha)).status, 404, 'last source reclaimed');
  });
  await check('workshop and editor uploads share the configured atomic byte cap, no independent quota bypass', async () => {
    await db.prepare("INSERT INTO settings(key,value) VALUES('maxEditorStorageMBPerUser','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
    await put(Buffer.alloc(600 * 1024, 1), '/api/editor/blobs/');
    const bytes = Buffer.alloc(500 * 1024, 2); equal((await request('/api/workshop/blobs/' + hash(bytes), 'PUT', bytes, 'project-owner', base, true)).status, 413, 'combined limit');
    equal((await db.prepare('SELECT COUNT(*) AS n FROM editor_blob_reservations').first()).n, 0, 'no leaked failed reservation');
  });
  await check('suspended writers rejected and all network stays isolated', async () => {
    await db.prepare("UPDATE users SET status='suspended' WHERE id=?").bind(users[0].id).run();
    equal((await request('/api/workshop/projects', 'POST', body)).status, 403, 'suspended'); equal(outbound, 0, 'outbound');
  });
} catch (error) { results.push({ name: 'setup/runtime', passed: false, error: error.stack || String(error) }); }
finally {
  await mf.dispose(); const report = { startedAt, finishedAt: new Date().toISOString(), engine: 'isolated production workerd/D1/R2', outbound, results, passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed).length };
  const output = path.join(out, 'report.json'); mkdirSync(path.dirname(output), { recursive: true }); writeFileSync(output, JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify({ passed: report.passed, failed: report.failed, output })); if (report.failed) process.exitCode = 1;
}
