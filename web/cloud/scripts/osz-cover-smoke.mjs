import './smoke-environment.mjs';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { zipSync, strToU8 } from 'fflate';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { sharedBuildOpts, copyWasmTo } from './build.mjs';

const cloud = path.resolve(import.meta.dirname, '..');
const out = path.join(cloud, '.smoke/osz-cover');
mkdirSync(out, { recursive: true });
await build({
  ...sharedBuildOpts, outfile: path.join(out, 'worker.mjs'),
  stdin: { resolveDir: cloud, contents: `
    import worker from './src/worker';
    import { parseOsuTextMetadata } from './src/modQueues';
    export default { async fetch(req, env, ctx) {
      if (new URL(req.url).pathname === '/parse') return Response.json(parseOsuTextMetadata(await req.text()));
      const bucket = env.SOUNDS;
      const SOUNDS = new Proxy(bucket, { get(target, property) {
        if (property === 'get') return (key, options) => {
          if (key.endsWith('.osz') && !options?.range) throw new Error('Unexpected full archive read');
          return target.get(key, options);
        };
        const value = target[property];
        return typeof value === 'function' ? value.bind(target) : value;
      } });
      return worker.fetch(req, { ...env, SOUNDS }, ctx);
    } };
  ` },
});
copyWasmTo(out);
const mf = new Miniflare(convertV4MiniflareOptions({
  modules: [{ type: 'ESModule', path: path.join(out, 'worker.mjs') },
    ...['unrar', '7zz', 'xz'].map(name => ({ type: 'CompiledWasm', path: path.join(out, 'wasm', name + '.wasm') }))],
  compatibilityDate: '2026-09-20', d1Databases: ['DB'], r2Buckets: ['SOUNDS'],
  bindings: { RATE_LIMITS: 'off', EDGE_CACHE: 'off' },
  outboundService: () => new Response(null, { status: 599 }),
}));
after(() => mf.dispose());
const origin = 'https://cover.test';
const request = (url, opts) => mf.dispatchFetch(origin + url, { redirect: 'manual', ...opts });

for (const [line, expected] of [
  ['0,0,"bg.jpg",0,0', 'bg.jpg'],
  ['0,0,bg.png', 'bg.png'],
  ['0, 0, "bg.png" , 0, 0', 'bg.png'],
  ['0,0,bg.jpg // background', 'bg.jpg'],
  ['0,0,"bg.png" // background', 'bg.png'],
  [' 0, 0, "./Art\\Day, 1.JPEG",0,0', 'Art/Day, 1.JPEG'],
  ['//0,0,skip.jpg\nVideo,0,v.avi\n1,0,v.jpg\n0,0,/dir/bg.bmp', 'dir/bg.bmp'],
  ['0,0,""\n0,0,first.gif\n0,0,second.gif', 'first.gif'],
  ['//0,0,a.jpg\nVideo,0,b.jpg\n1,0,c.jpg\n[Another]\n0,0,d.jpg', null],
]) {
  test('Events ' + JSON.stringify(line), async () => {
    const parsed = await (await request('/parse', { method: 'POST', body: '[Events]\r\n' + line })).json();
    assert.equal(parsed.backgroundFile, expected);
  });
}

let db, bucket;
before(async () => {
  db = await mf.getD1Database('DB');
  bucket = await mf.getR2Bucket('SOUNDS');
  const migration = readFileSync(path.join(cloud, 'migrations/0001_init.sql'), 'utf8').replace(/^\s*--.*$/gm, '');
  for (const stmt of migration.split(/;\s*(?:\n|$)/)) {
    if (stmt.trim()) await db.prepare(stmt).run();
  }
  await db.prepare("INSERT INTO users(osu_id,username) VALUES(111,'Owner'),(222,'Mapper')").run();
  await db.prepare("INSERT INTO sessions(token,user_id,expires_at) SELECT ?,id,datetime('now','+1 day') FROM users WHERE osu_id=222")
    .bind(createHash('sha256').update('mapper').digest('hex')).run();
  for (const url of ['/api/mod-queues', '/api/events/posts']) {
    const res = await request(url);
    assert.equal(res.status, 200, await res.text());
  }
  await db.prepare('INSERT INTO mod_queues(user_id,is_open,created_at,updated_at) SELECT id,1,1,1 FROM users WHERE osu_id=111').run();
  await db.prepare("INSERT INTO event_posts(id,author_id,title,body,category,feature_type,published_at,created_at,updated_at) SELECT 'maps',id,'test','','event','beatmap_review',1,1,1 FROM users WHERE osu_id=111").run();
  await db.prepare("INSERT INTO event_review_configs(post_id,max_per_user,updated_at) VALUES('maps',10,1)").run();
});

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const official = 'https://assets.ppy.sh/beatmaps/123/covers/card.jpg';
const map = (id, name) => strToU8('[Metadata]\nTitle:Test\nBeatmapSetID:' + id + '\n[Events]\n' + (name ? '0,0,"' + name + '",0,0' : ''));
const withBg = zipSync({
  'first.osu': map(123), 'Set/second.OSU': map(-1, './Art\\bG.png'),
  'set/ART/Bg.PNG': png, 'song.mp3': [new Uint8Array(100000), { level: 0 }],
});

async function checkCover(url, status, image, mime = 'image/png') {
  for (const method of ['GET', 'HEAD']) {
    const res = await request(url, { method });
    assert.equal(res.status, status, method + ' ' + url + ' expected ' + status + ' got ' + res.status);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=' + ({ 200: 86400, 302: 3600, 404: 300 })[status]);
    if (status === 200) {
      assert.equal(res.headers.get('content-type'), mime);
      assert.equal(res.headers.get('content-length'), String(image.length));
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    }
    if (status === 302) assert.equal(res.headers.get('location'), official);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), method === 'GET' && image ? image : Buffer.alloc(0));
  }
}

const event = '/api/events/posts/maps/review';
for (const [table, list, base] of [
  ['event_review_submissions', event, event + '/submissions/'],
  ['mod_queue_submissions', '/api/mod-queues/by-user/111', '/api/mod-queues/submissions/'],
]) {
  async function upload(bytes) {
    const form = new FormData();
    form.set('file', new Blob([bytes]), 'test.osz');
    form.set('qqNumber', '1234567');
    const multipart = new Response(form);
    const res = await request(list + '/submissions', {
      method: 'POST', body: await multipart.arrayBuffer(),
      headers: { Cookie: 'osl_session=mapper', Origin: origin, 'Content-Type': multipart.headers.get('content-type') },
    });
    const data = await res.json();
    assert.equal(res.status, 201, JSON.stringify(data));
    const { id } = data.submission;
    const row = await db.prepare('SELECT * FROM ' + table + ' WHERE id=?').bind(id).first();
    const url = base + id + '/cover';
    const update = (sql, ...args) => db.prepare('UPDATE ' + table + ' SET ' + sql + ' WHERE id=?').bind(...args, id).run();
    const current = async () => (await (await request(list)).json()).submissions.find(s => s.id === id);
    return { row, url, update, current, submission: data.submission };
  }

  test(table + ' no set ID and no eligible entry stores null', async () => {
    for (const [name, data] of [['other.svg', png], ['big.png', Buffer.alloc(10 * 1024 * 1024 + 1)], ['missing.png', null]]) {
      const { row, url } = await upload(zipSync({ 'a.osu': map(-1, name), ...(data && { [name]: data }) }));
      await checkCover(url, 404);
      await db.prepare('DELETE FROM ' + table + ' WHERE id=?').bind(row.id).run();
      assert.equal(row.background, null, url);
    }
  });

  test(table + ' upload, nested second difficulty, guest GET/HEAD', async () => {
    const { row, url, submission } = await upload(withBg);
    assert.equal(row.background, url);
    assert.equal(submission.background, url);
    assert.equal(submission.difficultyCount, 2);
    assert.equal(submission.beatmapsetId, 123);
    await checkCover(url, 200, png);
    await bucket.put(row.osz_r2_key, zipSync({
      'a.osu': map(123, 'fake.jpg'), 'fake.jpg': strToU8('<html>'),
      'b.osu': map(123, 'valid.png'), 'valid.png': png,
    }));
    await checkCover(url, 200, png);
  });

  test(table + ' legacy null, expiration, removed R2 object and invalid submissions', async () => {
    const { row, url, current, update } = await upload(withBg);
    await update('background=NULL');
    assert.equal((await current()).background, url);
    await checkCover(url, 200, png);
    await update('background=?,osz_expires_at=1', url);
    assert.equal((await current()).background, official);
    await checkCover(url, 302);
    await update('osz_expires_at=NULL,osz_expired=1,beatmapset_id=NULL');
    assert.equal((await current()).background, null);
    await checkCover(url, 404);
    await update('osz_expired=0,beatmapset_id=123');
    await bucket.delete(row.osz_r2_key);
    await checkCover(url, 302);
    if (list === event) {
      await update('withdrawing=1');
      await checkCover(url, 404);
      await update('withdrawing=0');
    }
    await update("source_type='link',background=NULL");
    assert.equal((await current()).background, null);
    await checkCover(url, 404);
    await checkCover(base + crypto.randomUUID() + '/cover', 404);
  });

  test(table + ' missing, invalid and oversized backgrounds, fallback and signatures', async () => {
    const { row, url, update, current } = await upload(zipSync({ 'map.osu': map(123), 'unrelated.png': png }));
    assert.equal(row.background, official);
    assert.equal((await current()).background, official);
    await checkCover(url, 302);
    await update('beatmapset_id=NULL');
    await checkCover(url, 404);
    await update('beatmapset_id=123');
    await bucket.put(row.osz_r2_key, zipSync({ 'a.osu': map(123, 'missing.jpg') }));
    await checkCover(url, 302);
    await bucket.put(row.osz_r2_key, zipSync({ 'a.osu': map(123, 'bg.png'), 'bg.png': strToU8('<svg/>') }));
    await checkCover(url, 302);
    await bucket.put(row.osz_r2_key, strToU8('broken archive'));
    await checkCover(url, 302);
    await update('beatmapset_id=NULL');
    await checkCover(url, 404);
    const replace = (name, image) => bucket.put(row.osz_r2_key, zipSync({ 'map.osu': map(-1, name), [name]: image }));
    for (const [name, bytes] of [
      ['bg.svg', png], ['bg.jpg', png], ['bg.png', strToU8('<svg/>')], ['bg.jpeg', strToU8('<html>')],
      ['bg.webp', strToU8('RIFF0000WAVE')], ['bg.gif', strToU8('GIF')], ['bg.bmp', strToU8('bad')],
      ['large.png', Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)])],
    ]) {
      await replace(name, bytes);
      await checkCover(url, 404);
    }
    for (const [name, bytes, mime] of [
      ['bg.jpg', 'ffd8ffe0', 'image/jpeg'], ['bg.jpeg', 'ffd8ffdb', 'image/jpeg'],
      ['bg.webp', '524946460000000057454250', 'image/webp'],
      ['bg.gif', '474946383961', 'image/gif'], ['bg.bmp', '424d0000', 'image/bmp'],
    ]) {
      const image = Buffer.from(bytes, 'hex');
      await replace(name, image);
      await checkCover(url, 200, image, mime);
    }
    await bucket.put(row.osz_r2_key, zipSync({
      ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [i + '.osu', map(-1)])),
      'six.osu': map(-1, 'bg.png'), 'bg.png': png,
    }));
    await checkCover(url, 404);
  });
}
