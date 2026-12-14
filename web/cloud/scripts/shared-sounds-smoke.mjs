/** Isolated real-workerd/D1/R2 verification. No production credentials or writes. */
import './smoke-environment.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import * as esbuild from 'esbuild';
import { zipSync, unzipSync } from 'fflate';
import { sharedBuildOpts, copyWasmTo } from './build.mjs';

const cloud = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const project = path.dirname(cloud);
const output = path.join(cloud, '.smoke/shared-sounds');
const serve = process.argv.includes('--serve');
mkdirSync(output, { recursive: true });
const report = { startedAt: new Date().toISOString(), checks: [], result: 'running' };
const check = (label, actual, expected = true) => { assert.deepEqual(actual, expected, label); report.checks.push(label); };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const base = 'http://shared-sounds.local';
const token = owner => `shared-sounds-${owner}-fixture-token`;
const cookie = owner => ({ Cookie: `osl_session=${token(owner)}` });
let instance;

function wav(variant = 0) {
  const dataSize = 4 * 1024 * 1024;
  const bytes = Buffer.alloc(44 + dataSize);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(44_100, 24); bytes.writeUInt32LE(88_200, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(dataSize, 40);
  let seed = 0x12345678;
  for (let i = 44; i < bytes.length; i += 2) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; bytes.writeUInt16LE(seed >>> 16, i); }
  bytes[44] ^= variant;
  return bytes;
}

async function migrations(db) {
  for (const name of readdirSync(path.join(cloud, 'migrations')).filter(name => /^\d+.*\.sql$/.test(name)).sort()) {
    let sql = '', trigger = false;
    for (const line of readFileSync(path.join(cloud, 'migrations', name), 'utf8').split('\n')) {
      if (!line.trim() || line.trim().startsWith('--')) continue;
      sql += line + '\n';
      if (/^\s*CREATE\s+TRIGGER\b/i.test(sql)) trigger = true;
      if (!/;\s*$/.test(line) || (trigger && !/^\s*END;\s*$/i.test(line))) continue;
      await db.prepare(sql.trim()).run(); sql = ''; trigger = false;
    }
    if (sql.trim()) await db.prepare(sql.trim()).run();
  }
}

async function json(route, init, status = 200) {
  const response = await instance.dispatchFetch(base + route, init);
  const text = await response.text();
  assert.equal(response.status, status, `${init?.method ?? 'GET'} ${route}: ${text.slice(0, 400)}`);
  report.checks.push(`${init?.method ?? 'GET'} ${route} HTTP ${status}`);
  return JSON.parse(text);
}
const jsonBody = (owner, body, method = 'POST') => ({ method, headers: { ...cookie(owner), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
function fileBody(owner, name, bytes, fields = {}) {
  // dispatchFetch crosses the Miniflare host boundary: pass explicit multipart
  // bytes instead of depending on a host FormData implementation's serialization.
  const boundary = '----sharedsoundssmokeboundary42';
  const escaped = value => String(value).replace(/["\r\n]/g, '_');
  const parts = [Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${escaped(name)}"\r\nContent-Type: application/octet-stream\r\n\r\n`), Buffer.from(bytes), Buffer.from('\r\n')];
  for (const [key, value] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${escaped(key)}"\r\n\r\n${String(value)}\r\n`));
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { method: 'POST', headers: { ...cookie(owner), 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body: Buffer.concat(parts) };
}
async function scan(owner, files) {
  return json('/api/uploads/scan', fileBody(owner, 'sounds.zip', zipSync(files, { level: 0 })));
}
async function create(owner, name, files, visibility = 'public') {
  const scanned = await scan(owner, files);
  const created = await json('/api/libraries', jsonBody(owner, { uploadId: scanned.uploadId, name, visibility, sourceType: 'original' }));
  return { id: created.library.id, scanned };
}

try {
  await esbuild.build({ entryPoints: [path.join(cloud, 'src/worker.ts')], outfile: path.join(output, 'worker.mjs'), ...sharedBuildOpts, logLevel: 'silent' });
  copyWasmTo(output);
  instance = new Miniflare(convertV4MiniflareOptions({
    modules: [
      { type: 'ESModule', path: path.join(output, 'worker.mjs') },
      ...['unrar', '7zz', 'xz'].map(name => ({ type: 'CompiledWasm', path: path.join(output, 'wasm', `${name}.wasm`) })),
    ],
    compatibilityDate: '2026-09-20',
    d1Databases: { DB: 'shared-sounds-smoke-db' }, r2Buckets: { SOUNDS: 'shared-sounds-smoke-r2' },
    bindings: { RATE_LIMITS: 'off', EDGE_CACHE: 'off', OSU_MOCK_AUTH: '0' },
    outboundService: () => new Response('External access disabled in isolated test', { status: 404 }),
    serviceBindings: { ASSETS: async request => {
      const pathname = new URL(request.url).pathname;
      if (serve) {
        const dist = path.join(project, 'dist');
        let filename = path.resolve(dist, '.' + decodeURIComponent(pathname));
        if (!filename.startsWith(dist + path.sep) && filename !== dist) return new Response('not found', { status: 404 });
        if (!path.extname(filename)) filename = path.join(dist, 'index.html');
        const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
          '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
          '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.txt': 'text/plain' };
        try {
          const bytes = readFileSync(filename);
          return new Response(request.method === 'HEAD' ? null : bytes, { headers: { 'Content-Type': types[path.extname(filename)] ?? 'application/octet-stream', 'Content-Length': String(bytes.length) } });
        } catch { return new Response('not found', { status: 404 }); }
      }
      if (/^\/samples\/official\/v2\/[a-z]+\/[a-z0-9-]+\.(wav|mp3)$/.test(pathname)) {
        const bytes = readFileSync(path.join(project, 'public', pathname));
        return new Response(request.method === 'HEAD' ? null : bytes, { headers: { 'Content-Length': String(bytes.length), 'Content-Type': 'audio/wav' } });
      }
      return new Response('not found', { status: 404 });
    } },
  }));
  const db = await instance.getD1Database('DB');
  const raw = await instance.getR2Bucket('SOUNDS');
  await migrations(db);
  for (const [id, name] of [[101, 'Alice Source'], [102, 'Bob Reuser'], [103, 'Carol Concurrent']]) {
    await db.prepare('INSERT INTO users(id,osu_id,username,role,status) VALUES(?,?,?,\'user\',\'normal\')').bind(id, 800000 + id, name).run();
    await db.prepare("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,datetime('now','+1 day'))").bind(digest(token(id)), id).run();
  }
  await db.prepare("INSERT INTO settings(key,value) VALUES('maxStorageMBPerUser','512') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  await db.prepare("INSERT INTO settings(key,value) VALUES('reviewMode','reupload') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  const sharedObjects = async () => (await raw.list({ prefix: 'shared-sounds/sha256/' })).objects;
  const same = wav(0), unique = wav(1);
  const source = await create(101, 'Alice original pack', { 'hits/original.wav': same, 'same-renamed.wav': same });
  check('within one archive two logical names share one 4MiB audio object', (await sharedObjects()).length, 1);
  const reused = await create(102, 'Bob personal pack', { 'renamed.wav': same, 'unique.wav': unique });
  check('cross-library identical content adds no second audio object', (await sharedObjects()).length, 2);
  const detail = await json(`/api/libraries/${reused.id}`);
  const duplicate = detail.files.find(file => file.path === 'renamed.wav');
  check('exact SHA-256 is attached to the reused personal file', duplicate.sha256, digest(same));
  check('reused file names the source library', duplicate.source?.libraryId, source.id);
  check('reused file names the source uploader', duplicate.source?.ownerName, 'Alice Source');
  check('personal filename remains independent', duplicate.filename, 'renamed.wav');
  const audioUrl = `/community/${reused.id}/renamed.wav`;
  const audio = await instance.dispatchFetch(base + audioUrl);
  check('HTTP GET returns full original bytes', digest(Buffer.from(await audio.arrayBuffer())), digest(same));
  const etag = audio.headers.get('ETag');
  const head = await instance.dispatchFetch(base + audioUrl, { method: 'HEAD' });
  check('HTTP HEAD retains real audio size', Number(head.headers.get('Content-Length')), same.length);
  check('HTTP HEAD has no body', (await head.arrayBuffer()).byteLength, 0);
  const range = await instance.dispatchFetch(base + audioUrl, { headers: { Range: 'bytes=0-43' } });
  check('HTTP Range status', range.status, 206);
  check('HTTP Range returns audio header bytes', Buffer.from(await range.arrayBuffer()).equals(same.subarray(0, 44)));
  check('HTTP ETag validation still works', (await instance.dispatchFetch(base + audioUrl, { headers: { 'If-None-Match': etag } })).status, 304);
  const zipped = await instance.dispatchFetch(`${base}/api/libraries/${reused.id}/download.zip`);
  check('library archive download succeeds', zipped.status, 200);
  const archive = unzipSync(new Uint8Array(await zipped.arrayBuffer()));
  check('library archive dereferences shared sound', digest(archive['renamed.wav']), digest(same));
  await json(`/api/libraries/${reused.id}/file/add`, fileBody(102, 'owner-alias.wav', same));
  check('owner add reuses one immutable content object', (await sharedObjects()).length, 2);
  check('owner add keeps existing shared audio readable', digest(Buffer.from(await (await instance.dispatchFetch(base + audioUrl)).arrayBuffer())), digest(same));
  const concurrentBytes = wav(2);
  const concurrent = await Promise.all([
    create(102, 'Bob concurrent pack', { 'parallel-a.wav': concurrentBytes }),
    create(103, 'Carol concurrent pack', { 'parallel-b.wav': concurrentBytes }),
  ]);
  check('concurrent cross-library uploads create one shared blob per hash', (await sharedObjects()).length, 3);
  check('both concurrent personal libraries retain their own file', concurrent.length, 2);
  const privateBytes = wav(3);
  const secret = await create(101, 'PRIVATE provenance secret', { 'secret.wav': privateBytes }, 'private');
  const publicCopy = await create(102, 'Public same bytes', { 'public.wav': privateBytes });
  const publicDetail = await json(`/api/libraries/${publicCopy.id}`);
  check('private source name does not leak into anonymous metadata', !JSON.stringify(publicDetail).includes('PRIVATE provenance secret'));
  check('private source id is not exposed', publicDetail.files[0].source?.libraryId !== secret.id);
  const ownDetail = await json(`/api/libraries/${publicCopy.id}`, { headers: cookie(102) });
  check('private source also stays hidden from unrelated authenticated owner', !JSON.stringify(ownDetail).includes('PRIVATE provenance secret'));
  check('direct private sound remains inaccessible', (await instance.dispatchFetch(`${base}/community/${secret.id}/secret.wav`)).status, 404);
  await json(`/api/libraries/${source.id}`, jsonBody(101, { visibility: 'private' }, 'PATCH'));
  const hiddenSource = await json(`/api/libraries/${reused.id}`);
  check('source visibility changes immediately hide its attribution', hiddenSource.files.every(file => file.source?.libraryId !== source.id));
  check('changing source visibility does not revoke personal content reference', digest(Buffer.from(await (await instance.dispatchFetch(base + audioUrl)).arrayBuffer())), digest(same));
  await json(`/api/libraries/${source.id}`, { method: 'DELETE', headers: cookie(101) });
  check('deleting the source library leaves referenced bytes intact', digest(Buffer.from(await (await instance.dispatchFetch(base + audioUrl)).arrayBuffer())), digest(same));
  check('deletion does not collect shared content used by another library', (await raw.head(`shared-sounds/sha256/${digest(same)}`))?.size, same.length);
  const version = await scan(102, { 'version-renamed.wav': same, 'version-unique.wav': unique });
  await json(`/api/libraries/${reused.id}/versions`, jsonBody(102, { version: '1.1', uploadId: version.uploadId, notes: 'Shared byte reuse regression' }));
  check('publishing a new version preserves shared blob count', (await sharedObjects()).length, 4);
  check('published version resolves shared audio via normal route', digest(Buffer.from(await (await instance.dispatchFetch(`${base}/community/${reused.id}/version-renamed.wav`)).arrayBuffer())), digest(same));
  const internalPath = await instance.dispatchFetch(`${base}/shared-sounds/sha256/${digest(same)}`);
  check('shared physical namespace returns no audio resource', internalPath.status === 404 || (internalPath.headers.get('Content-Type') ?? '').includes('text/html'));
  check('shared physical namespace never returns stored audio bytes', digest(Buffer.from(await internalPath.arrayBuffer())) !== digest(same));
  report.result = 'passed';
  report.sharedObjects = (await sharedObjects()).map(object => ({ key: object.key, size: object.size }));
  report.fixtureAudioBytes = same.length;
  if (serve) {
    const demonstration = wav(4);
    const previewSource = await create(101, '共享引用演示 · Alice 的音效库', { '原始铃声.wav': demonstration });
    const previewCopy = await create(102, '共享引用演示 · Bob 的个人库', { '引用的铃声.wav': demonstration });
    const url = new URL(await instance.ready);
    url.hostname = '127.0.0.1';
    report.preview = { base: url.origin, sourceLibraryId: previewSource.id, personalLibraryId: previewCopy.id,
      personalLibraryUrl: `${url.origin}/?library=${previewCopy.id}`, sourceLibraryUrl: `${url.origin}/?library=${previewSource.id}` };
  }
} catch (error) {
  report.result = 'failed'; report.error = { name: error.name, message: error.message, stack: error.stack,
    ...(error.cause ? { cause: { message: error.cause.message, code: error.cause.code, address: error.cause.address, port: error.cause.port } } : {}) };
  process.exitCode = 1;
} finally {
  if (instance && !(serve && report.result === 'passed')) await instance.dispose();
  if (instance && serve && report.result === 'passed') {
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await instance.dispose(); process.exit(0); });
  }
  report.finishedAt = new Date().toISOString(); report.checkCount = report.checks.length;
  writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ result: report.result, checks: report.checkCount, report: path.join(output, 'report.json'),
    ...(report.preview ? { preview: report.preview } : {}), ...(report.error ? { error: report.error.message } : {}) }));
}
