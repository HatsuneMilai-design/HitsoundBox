/** 隔离真实workerd/D1/R2：工坊扫描、新私人库与只追加保存，不连接生产/OAuth。 */
import './smoke-environment.mjs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import * as esbuild from 'esbuild';
import { zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sharedBuildOpts, copyWasmTo } from './build.mjs';

const cloud = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(cloud, '.smoke/workshop-save'); mkdirSync(out, { recursive: true });
await esbuild.build({ ...sharedBuildOpts, entryPoints: [path.join(cloud, 'src/worker.ts')], outfile: path.join(out, 'worker.mjs'), logLevel: 'silent' });
copyWasmTo(out);
let outbound = 0;
const mf = new Miniflare(convertV4MiniflareOptions({
  modules: [{ type: 'ESModule', path: path.join(out, 'worker.mjs') }, ...['unrar.wasm', '7zz.wasm', 'xz.wasm'].map(name => ({ type: 'CompiledWasm', path: path.join(out, 'wasm', name) }))],
  compatibilityDate: '2026-09-20', d1Databases: { DB: 'workshop-isolated-db' }, r2Buckets: { SOUNDS: 'workshop-isolated-sounds' },
  bindings: { RATE_LIMITS: 'off', EDGE_CACHE: 'off' },
  outboundService: () => { outbound++; return new Response('outbound blocked', { status: 599 }); },
  serviceBindings: { ASSETS: () => new Response('not found', { status: 404 }) },
}));
const results = [], startedAt = new Date().toISOString(), base = 'https://workshop-save.test';
const assert = (value, message) => { if (!value) throw new Error(message); };
const same = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const check = async (name, fn) => { try { await fn(); results.push({ name, passed: true }); console.log(`PASS ${name}`); } catch (error) { results.push({ name, passed: false, error: error.message }); console.log(`FAIL ${name}: ${error.message}`); } };
try {
  const db = await mf.getD1Database('DB');
  for (const filename of readdirSync(path.join(cloud, 'migrations')).filter(name => /^\d+.*\.sql$/.test(name)).sort()) {
    let statement = '', trigger = false;
    for (const line of readFileSync(path.join(cloud, 'migrations', filename), 'utf8').split('\n')) {
      if (!line.trim() || line.trim().startsWith('--')) continue;
      statement += line + '\n'; if (/^\s*CREATE\s+TRIGGER\b/i.test(statement)) trigger = true;
      if (!/;\s*$/.test(line) || trigger && !/^\s*END;\s*$/i.test(line)) continue;
      await db.prepare(statement.trim()).run(); statement = ''; trigger = false;
    }
    assert(!statement.trim(), `incomplete migration ${filename}`);
  }
  await db.prepare("INSERT INTO users(osu_id,username,role) VALUES(772001,'WorkshopOwner','user'),(772002,'WorkshopOther','user'),(772003,'WorkshopSuper','superadmin')").run();
  const users = (await db.prepare("SELECT id,username FROM users WHERE osu_id>=772001 AND osu_id<=772003 ORDER BY osu_id").all()).results;
  const owner = users[0].id;
  for (const [index, token] of ['workshop-owner', 'workshop-other', 'workshop-super'].entries()) await db.prepare("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,datetime('now','+1 day'))").bind(createHash('sha256').update(token).digest('hex'), users[index].id).run();
  const request = async (url, body, token = 'workshop-owner', method = 'POST') => {
    const headers = { Origin: base, ...(token ? { Cookie: `osl_session=${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
    const response = await mf.dispatchFetch(base + url, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const wav = (seconds = .05, credited = false) => {
    const frames = Math.round(seconds * 8000), buffer = Buffer.alloc(44 + frames * 2);
    buffer.write('RIFF'); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write('WAVE', 8); buffer.write('fmt ', 12); buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22); buffer.writeUInt32LE(8000, 24); buffer.writeUInt32LE(16000, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34); buffer.write('data', 36); buffer.writeUInt32LE(frames * 2, 40);
    for (let i = 0; i < frames; i++) buffer.writeInt16LE(Math.round(Math.sin(i / 5) * 8000), 44 + i * 2);
    if (!credited) return buffer;
    const fields = [['IART', 'Glen MacArthur / AVL Drumkits'], ['ICOP', 'CC-BY-SA-3.0'], ['ICMT', 'Source: https://www.bandshed.net/avldrumkits/; Modified with osu! Sound Library audio workshop.']];
    const entries = fields.map(([key, value]) => { const text = Buffer.from(value + '\0'), chunk = Buffer.alloc(8 + text.length + text.length % 2); chunk.write(key); chunk.writeUInt32LE(text.length, 4); text.copy(chunk, 8); return chunk; });
    const info = Buffer.concat([Buffer.from('INFO'), ...entries]), header = Buffer.alloc(8); header.write('LIST'); header.writeUInt32LE(info.length, 4);
    const result = Buffer.concat([buffer, header, info]); result.writeUInt32LE(result.length - 8, 4); return result;
  };
  const scan = async (filename, audio = wav(), token = 'workshop-owner') => {
    const boundary = 'workshop-boundary';
    const body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="workshop.zip"\r\nContent-Type: application/zip\r\n\r\n`), Buffer.from(zipSync({ [filename]: audio }, { level: 0 })), Buffer.from(`\r\n--${boundary}--\r\n`)]);
    const response = await mf.dispatchFetch(base + '/api/uploads/scan', { method: 'POST', headers: { Origin: base, ...(token ? { Cookie: `osl_session=${token}` } : {}), 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body });
    return { status: response.status, body: await response.json() };
  };
  const newLibrary = async (filename, audio = wav(), source = { sourceType: 'original' }) => {
    const staged = await scan(filename, audio); same(staged.status, 200, 'scan status');
    return request('/api/libraries', { uploadId: staged.body.uploadId, name: '工坊私藏', visibility: 'private', tags: '音效工坊', ...source });
  };
  const append = async (id, filename, audio = wav(), source = { sourceType: 'original' }, token = 'workshop-owner') => {
    const staged = await scan(filename, audio, token); same(staged.status, 200, 'append scan');
    return { staged, result: await request(`/api/libraries/${id}/versions`, { uploadId: staged.body.uploadId, append: true, ...source }, token) };
  };
  const audioBytes = async (libraryId, filename) => {
    const response = await mf.dispatchFetch(base + '/community/' + libraryId + '/' + filename, { headers: { Cookie: 'osl_session=workshop-owner' } });
    same(response.status, 200, 'authenticated audio download');
    return Buffer.from(await response.arrayBuffer());
  };
  const files = async id => (await db.prepare('SELECT path FROM library_files WHERE library_id=? ORDER BY path').bind(id).all()).results.map(file => file.path);
  let id, derivedId;
  const originalAudio = wav(.1), derivedAudio = wav(.1, true), derived = { sourceType: 'derived', originalCreator: 'Glen MacArthur / AVL Drumkits', sourceUrl: 'https://www.bandshed.net/avldrumkits/', licenseInfo: 'CC-BY-SA-3.0 https://creativecommons.org/licenses/by-sa/3.0/' };
  await check('anonymous scan/create rejected without writing a library', async () => {
    same((await scan('anonymous.wav', wav(), null)).status, 401, 'anonymous scan');
    same((await request('/api/libraries', { name: 'anonymous' }, null)).status, 401, 'anonymous create');
  });
  await check('scan→new private library stores actual rendered WAV and no public visibility', async () => {
    const result = await newLibrary('original.wav', originalAudio); same(result.status, 200, JSON.stringify(result.body));
    id = result.body.library.id; same(result.body.library.visibility, 'private', 'private'); same(result.body.library.owner_id, owner, 'owner');
    same((await audioBytes(id, 'original.wav')).toString('hex'), originalAudio.toString('hex'), 'audio bytes');
    same((await request(`/api/libraries/${id}`, null, null, 'GET')).status, 404, 'anonymous private');
  });
  await check('append retains existing bytes and registered files in immutable revision', async () => {
    const { result } = await append(id, 'processed.wav'); same(result.status, 200, JSON.stringify(result.body));
    same(await files(id), ['original.wav', 'processed.wav'], 'old plus new'); same(result.body.library.version, '1.1', 'version');
    same((await audioBytes(id, 'original.wav')).toString('hex'), originalAudio.toString('hex'), 'preserved PCM');
  });
  await check('duplicate name refused safely; original and successful revision remain intact', async () => {
    const { staged, result } = await append(id, 'ORIGINAL.wav'); same(result.status, 409, JSON.stringify(result.body));
    same(await files(id), ['original.wav', 'processed.wav'], 'collision no replacement');
    same((await request(`/api/uploads/${staged.body.uploadId}`, null, 'workshop-owner', 'DELETE')).status, 200, 'cleanup rejected save');
  });
  await check('other user and superadmin cannot append to another owner through workshop', async () => {
    for (const token of ['workshop-other', 'workshop-super']) { const { staged, result } = await append(id, token + '.wav', wav(), { sourceType: 'original' }, token); same(result.status, 403, token); await request(`/api/uploads/${staged.body.uploadId}`, null, token, 'DELETE'); }
  });
  await check('derived private creation retains real external author/license without fake osu ID', async () => {
    const result = await newLibrary('licensed.wav', derivedAudio, derived); same(result.status, 200, JSON.stringify(result.body));
    derivedId = result.body.library.id; same(result.body.library.original_creator_id, null, 'no invented osu id'); same(result.body.library.verification_status, 'pending', 'review'); same(result.body.library.source_type, 'reupload', 'truthful source');
    const audio = await audioBytes(derivedId, 'licensed.wav'); same(audio.toString('hex'), derivedAudio.toString('hex'), 'WAV RIFF bytes'); assert(audio.toString().includes('Modified with'), 'modification metadata');
  });
  await check('derived append stages complete candidate for review without changing current version', async () => {
    const { result } = await append(derivedId, 'licensed-next.wav', derivedAudio, derived); same(result.status, 200, JSON.stringify(result.body)); same(result.body.pending, true, 'pending');
    same(await files(derivedId), ['licensed.wav'], 'approved pointer unchanged');
    const rows = (await db.prepare('SELECT path FROM library_revision_files WHERE revision_id=? ORDER BY path').bind(result.body.revisionId).all()).results.map(file => file.path);
    same(rows, ['licensed-next.wav', 'licensed.wav'], 'review snapshot keeps old audio');
  });
  await check('mixed source rejected before consuming upload; original library never relabelled', async () => {
    const { staged, result } = await append(id, 'wrong-source.wav', derivedAudio, derived); same(result.status, 422, 'source mismatch');
    await request(`/api/uploads/${staged.body.uploadId}`, null, 'workshop-owner', 'DELETE');
    same((await db.prepare('SELECT source_type FROM libraries WHERE id=?').bind(id).first()).source_type, 'original', 'source unchanged');
  });
  await check('concurrent appends keep every successful addition; stale base fails rather than losing files', async () => {
    const outputs = await Promise.all([append(id, 'parallel-a.wav'), append(id, 'parallel-b.wav')]);
    assert(outputs.some(output => output.result.status === 200), 'one append succeeds');
    const current = await files(id);
    for (const [index, output] of outputs.entries()) {
      assert([200, 409].includes(output.result.status), JSON.stringify(output.result));
      if (output.result.status === 200) assert(current.includes(index ? 'parallel-b.wav' : 'parallel-a.wav'), 'successful content retained');
      else await request(`/api/uploads/${output.staged.body.uploadId}`, null, 'workshop-owner', 'DELETE');
    }
    assert(current.includes('original.wav') && current.includes('processed.wav'), 'original content retained');
  });
  await check('quota admission counts complete new revision, refuses without changing current files', async () => {
    const large = await newLibrary('large.wav', wav(24)); same(large.status, 200, JSON.stringify(large.body));
    await db.prepare("INSERT INTO settings(key,value) VALUES('maxStorageMBPerUser','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
    const { staged, result } = await append(large.body.library.id, 'quota-test.wav'); same(result.status, 413, JSON.stringify(result.body));
    same(await files(large.body.library.id), ['large.wav'], 'quota no mutation');
    await request(`/api/uploads/${staged.body.uploadId}`, null, 'workshop-owner', 'DELETE');
  });
  await check('all workerd traffic remains local and no production/OAuth outbound occurred', async () => { same(outbound, 0, 'outbound'); });
} catch (error) {
  results.push({ name: 'workerd setup/runtime', passed: false, error: error.stack ?? String(error) }); process.exitCode = 1;
} finally {
  await mf.dispose();
  const report = { startedAt, finishedAt: new Date().toISOString(), engine: 'Miniflare workerd; real D1 SQLite and R2; production worker bundle', outbound, results, passed: results.filter(row => row.passed).length, failed: results.filter(row => !row.passed).length };
  const filename = path.join(out, 'report.json'); mkdirSync(path.dirname(filename), { recursive: true }); writeFileSync(filename, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: report.passed, failed: report.failed, report: filename })); if (report.failed) process.exitCode = 1;
}
