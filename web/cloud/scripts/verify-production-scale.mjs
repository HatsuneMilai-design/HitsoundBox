/** Replays only row counts, row sizes, and anonymous pagination-group sizes in isolated workerd. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tracingChannel } from 'node:diagnostics_channel';
import { readFileSync, writeFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { BACKUP_TABLES } from '../src/backupTables.ts';
import { BACKUP_MAX_ROW_BYTES, BACKUP_MAX_USER_BYTES } from '../src/backupSnapshot.ts';
import { withBackupWorker } from './backup-scale-worker.mjs';

const [profileFile, reportFile] = process.argv.slice(2);
if (!profileFile || !reportFile) throw new Error('Usage: node scripts/verify-production-scale.mjs <profile.json> <report.json>');
const profile = JSON.parse(readFileSync(profileFile, 'utf8'));
assert.equal(profile.version, 1);
assert.deepEqual(profile.backupTables, BACKUP_TABLES);
assert.equal(profile.libraryState.transitioning, 0, 'collect a sample when library writes have finished');
const count = (table) => profile.rows.filter(b => b.tbl === table).reduce((n, b) => n + b.rows, 0);
const admin = 3, post = i => 'post-' + i, token = 'isolated-scale', host = 'https://test.local';
const headers = { Cookie: 'osl_session=' + token, Origin: host };
const backupUrl = host + '/api/admin/backup';
const report = { source: 'production D1 aggregates', sampleAt: profile.collectedAt, startedAt: new Date().toISOString() };

// The native OS high-water mark includes workerd, its SQLite/R2 emulation, and its loaded modules.
// Capture the PID from this Miniflare instance only. It is independent of the Node harness heap.
let workerd;
const childSpawn = tracingChannel('child_process.spawn');
const trace = { end({ process: child }) {
  if (/(^|[/\\])workerd(?:\.exe)?$/i.test(child.spawnfile)) workerd = child;
} };
function peakWorkingSet() {
  assert.ok(Number.isInteger(workerd?.pid), 'missing local workerd child');
  if (process.platform === 'win32') {
    return Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '(Get-Process -Id ' + workerd.pid + ' -ErrorAction Stop).PeakWorkingSet64'], { encoding: 'utf8' }).trim());
  }
  if (process.platform === 'linux') {
    return Number(readFileSync('/proc/' + workerd.pid + '/status', 'utf8').match(/^VmHWM:\s+(\d+) kB/m)[1]) * 1024;
  }
  return null;
}

const groupsFor = table => profile.groups.filter(g => g.tbl === table)
  .flatMap(g => Array.from({ length: g.parents }, () => g.rowsPerParent));
const idsFor = table => groupsFor(table).flatMap((n, index) => Array(n).fill(index + 1));
const commentGroups = idsFor('event_post_comments'), reviewGroups = idsFor('event_review_submissions');
const queues = idsFor('mod_queue_submissions');
// Every identifier and every free-text value below is local. Keep the public system seed from
// migrations so the production post-restore classification routine runs normally.
const seed = {
  users: i => ({id:i, osu_id:9000000+i, username:'u'+i, role:i === admin?'superadmin':'user'}),
  libraries: i => ({id:i, owner_id:admin, library_name:'lib'+i}),
  library_files: i => ({library_id:1, path:'sound/'+i, filename:i+'.wav', format:'wav', size:1024}),
  library_versions: i => ({library_id:1, version:String(i)}),
  event_posts: i => ({id:post(i), author_id:admin, title:'event', body:'', category:'event', feature_type:'beatmap_review', published_at:1, created_at:1, updated_at:1}),
  event_post_comments: i => ({id:'c'+i, post_id:post(commentGroups[i-1]), author_id:admin, body:'', created_at:i}),
  event_media: i => ({id:'m'+i, r2_key:'media/'+i, content_type:'image/webp', size:60, uploaded_by:admin, created_at:1}),
  event_review_configs: i => ({post_id:post(i), updated_at:1}),
  event_review_reviewers: i => ({post_id:post(1), osu_id:i, created_at:1}),
  event_review_submissions: i => ({id:'r'+i, post_id:post(reviewGroups[i-1] ?? 1), withdrawing:reviewGroups[i-1] ? 0 : 1, submitter_id:admin,
    qq_number:'', source_type:'link', created_at:i, updated_at:i}),
  event_review_submission_notes: i => ({submission_id:'r'+i, reviewer_id:admin, note:'', updated_at:1}),
  mod_queue_submissions: i => ({id:'q'+i, queue_user_id:admin+queues[i-1]-1, submitter_id:admin, source_type:'link', created_at:i, updated_at:i}),
  admin_actions: i => ({id:i, actor_id:admin, action:'fixture'}),
  beatmap_recommendations: i => ({id:i, beatmapset_id:i, user_id:admin}),
  editor_bookmark_shares: i => ({id:'s'+i, owner_id:admin, owner_osu_id:9000000+admin, file_key:'f'+i, created_at:1}),
  editor_discussion_beatmap_sets: i => ({beatmap_id:10000000+i, beatmapset_id:10000000+i}),
  editor_discussion_identities: i => ({share_id:'s'+i, beatmapset_id:i, beatmap_id:i, verified_at:1}),
  editor_discussion_policies: i => ({beatmapset_id:i, uploader_osu_id:9000000+admin, beatmap_ids:'[]', verified_at:1, updated_at:1}),
  file_stats: i => ({library_id:1, path:'f'+i, plays:1, downloads:0}),
  follows: i => ({id:i, follower_id:admin, followee_id:(i % count('users'))+1}),
  notifications: i => ({id:i, user_id:admin, type:'fixture', payload:'{}'}),
  settings: i => ({key:'k'+i, value:''}),
};
const pad = { users:'bio', libraries:'license_info', library_files:'category', library_versions:'notes',
  event_posts:'body', event_post_comments:'body', event_media:'content_type', event_review_configs:'description',
  event_review_submissions:'note', event_review_submission_notes:'note', mod_queue_submissions:'note',
  admin_actions:'detail', beatmap_recommendations:'title', editor_bookmark_shares:'file_key',
  editor_discussion_identities:'share_id', file_stats:'path', notifications:'payload', settings:'value' };
const sqlName = name => {
  assert.match(name, /^[a-z_][a-z_0-9]*$/);
  return '"' + name + '"';
};
function targetSizes(table) {
  return profile.rows.filter(b => b.tbl === table).flatMap(b => {
    assert.ok(b.rows > 0 && Number.isSafeInteger(b.rows));
    if (BACKUP_TABLES.includes(table)) assert.ok(b.largestBytes + 1 <= BACKUP_MAX_ROW_BYTES);
    if (b.rows === 1) return [b.largestBytes];
    // Preserve the largest row and the exact byte total in each observed size bucket.
    const rest = b.totalBytes - b.largestBytes, avg = Math.floor(rest/(b.rows-1)), rem = rest%(b.rows-1);
    return [...Array.from({ length:b.rows-1 }, (_,i) => avg + (i < rem ? 1 : 0)), b.largestBytes];
  });
}
async function populate(db, table) {
  const t = sqlName(table), sizes = targetSizes(table);
  const n = (await db.prepare('SELECT count(*) AS n FROM '+t).first()).n;
  assert.ok(n <= sizes.length, 'migration seed exceeds sampled count for '+table);
  if (sizes.length > n) assert.ok(seed[table], 'add relational sample data for '+table);
  const records = Array.from({length:sizes.length-n}, (_,i) => seed[table](n+i+1));
  if (records.length) {
    const columns = Object.keys(records[0]);
    const insert = 'INSERT INTO '+t+' ('+columns.map(sqlName)+') SELECT '+
      columns.map(c => "json_extract(value,'$."+c+"')").join(',')+' FROM json_each(?)';
    for (let i=0; i<records.length; i+=200) await db.prepare(insert).bind(JSON.stringify(records.slice(i,i+200))).run();
  }
  if (!sizes.length || !pad[table]) return;
  const cols = (await db.prepare('PRAGMA table_info('+t+')').all()).results.map(c => c.name);
  const json = 'json_object('+cols.map(c => "'"+c+"',"+sqlName(c)).join(',')+')';
  const field = sqlName(pad[table]);
  const base = (await db.prepare(`SELECT rowid AS k,length(CAST(${json} AS BLOB)) AS bytes,
    ${field} IS NULL AS nullField FROM ${t} ORDER BY rowid`).all()).results;
  const patches = base.map((r,i) => {
    const bytes = Math.max(0,sizes[i]-r.bytes + (r.nullField ? 2 : 0));
    // Each row has different, reproducible padding. JSON null takes two more bytes than "".
    const text = bytes ? createHash('shake256',{outputLength:Math.ceil(bytes*3/4)})
      .update(table+'#'+i).digest('base64url').slice(0,bytes) : '';
    return [r.k, text];
  }).filter(([,s]) => s.length);
  for (let i=0; i<patches.length; i+=100) {
    await db.prepare(`UPDATE ${t} SET ${field}=coalesce(${t}.${field},'')||json_extract(j.value,'$[1]')
      FROM json_each(?) j WHERE ${t}.rowid=json_extract(j.value,'$[0]')`)
      .bind(JSON.stringify(patches.slice(i,i+100))).run();
  }
}

async function walk(mf, path, result, cursorKey, param, expected) {
  const ids = new Set();
  let cursor, pages = 0, largestPageBytes = 0;
  do {
    const url = new URL(path,host);
    if (cursor) url.searchParams.set(param,cursor);
    const response = await mf.dispatchFetch(url.href,{headers});
    assert.equal(response.status,200,path);
    const body = await response.text(), data = JSON.parse(body);
    largestPageBytes = Math.max(largestPageBytes,Buffer.byteLength(body));
    assert.ok(Array.isArray(data[result]) && data[result].length <= 50);
    for (const row of data[result]) {
      assert.ok(!ids.has(row.id),'duplicate cursor row');
      ids.add(row.id);
    }
    cursor = data[cursorKey];
    assert.ok(++pages <= Math.max(1,Math.ceil(expected/50)));
  } while (cursor);
  assert.equal(ids.size,expected,path);
  return {pages,rows:ids.size,largestPageBytes};
}

childSpawn.subscribe(trace);
try {
  await withBackupWorker('production-scale', async ({mf,db}) => {
    for (const table of BACKUP_TABLES) await populate(db,table);
    const queueGroups = groupsFor('mod_queue_submissions');
    for (let i=0; i<queueGroups.length; i++) {
      await db.prepare('INSERT INTO mod_queues(user_id,created_at,updated_at) VALUES(?,1,1)').bind(admin+i).run();
    }
    await populate(db,'mod_queue_submissions');
    await db.prepare("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,datetime('now','+1 day'))")
      .bind(createHash('sha256').update(token).digest('hex'),admin).run();
    report.pagination = [];
    const eventCount = count('event_posts');
    for (let i=0; i<eventCount; i++) {
      const path = '/api/events/posts/'+post(i+1);
      report.pagination.push({table:'event_post_comments',...await walk(mf,path+'/comments','comments','commentsNextCursor','commentsCursor',groupsFor('event_post_comments')[i] ?? 0)});
      if (i<count('event_review_configs')) report.pagination.push({table:'event_review_submissions',...await walk(mf,path+'/review','submissions','nextCursor','reviewCursor',groupsFor('event_review_submissions')[i] ?? 0)});
    }
    for (let i=0;i<queueGroups.length;i++) report.pagination.push({table:'mod_queue_submissions',...await walk(mf,'/api/mod-queues/by-user/'+(9000000+admin+i),'submissions','nextCursor','cursor',queueGroups[i])});

    report.workerdPeakBytesBeforeExport = peakWorkingSet();
    const start = performance.now(), backup = await mf.dispatchFetch(backupUrl,{method:'POST',headers});
    assert.equal(backup.status,200,backup.status === 200 ? '' : await backup.text());
    const archive = new Uint8Array(await backup.arrayBuffer());
    report.exportMs = Math.round(performance.now()-start);
    report.workerdPeakBytesAfterExport = peakWorkingSet();
    const files = unzipSync(archive), manifest = JSON.parse(Buffer.from(files['manifest.json']));
    const totals = profile.rows.filter(b => BACKUP_TABLES.includes(b.tbl));
    report.productionRows = totals.reduce((n,b) => n+b.rows,0);
    report.productionMaxRowBytes = Math.max(...totals.map(b=>b.largestBytes));
    const arrayBytes = (n, sum) => n ? sum+n+1 : 2;
    const fileSizes = Object.fromEntries(BACKUP_TABLES.map(t=>['meta/'+t+'.json',
      arrayBytes(count(t),totals.filter(b=>b.tbl===t).reduce((sum,b)=>sum+b.totalBytes,0))]));
    fileSizes['manifest.json'] = files['manifest.json'].length;
    report.productionProjectedExpandedBytes = Object.values(fileSizes).reduce((sum,bytes)=>sum+bytes,0);
    // fflate's level-6 raw deflater allocates at most n+5*(1+ceil(n/7000)) output bytes per
    // entry. zipSync adds 76 + two filenames per entry and 22 bytes for the central directory end.
    report.productionZipUpperBoundBytes = 22 + Object.entries(fileSizes).reduce((sum,[name,n]) =>
      sum+n+5*(1+Math.ceil(n/7000))+76+2*Buffer.byteLength(name),0);
    const users = totals.filter(b=>b.tbl==='users');
    report.productionUserPayloadBytes = arrayBytes(count('users'),users.reduce((n,b)=>n+b.totalBytes,0))
      +arrayBytes(count('users'),users.reduce((n,b)=>n+b.userIdentityBytes,0));
    for (const table of BACKUP_TABLES) assert.equal(manifest.tables[table],count(table),table);
    report.tables = Object.keys(manifest.tables).length;
    report.archiveBytes = archive.length;
    report.expandedBytes = Object.values(files).reduce((n,b)=>n+b.length,0);
    report.fixtureExpandedMinusProductionBytes = report.expandedBytes - report.productionProjectedExpandedBytes;
    assert.ok(report.productionUserPayloadBytes<=BACKUP_MAX_USER_BYTES && report.productionMaxRowBytes+1<=BACKUP_MAX_ROW_BYTES);
    assert.ok(report.productionProjectedExpandedBytes<=32*1024*1024 && report.productionZipUpperBoundBytes<=8*1024*1024);
    assert.ok(report.archiveBytes<=8*1024*1024);
    // Remove real rows from the local fixture so passing the restore requires re-insertion.
    const removed = await db.prepare('DELETE FROM library_files WHERE library_id=1').run();
    assert.ok(removed.meta.changes>0);
    const form = new FormData();
    form.append('file',new Blob([archive]),'backup.zip');
    const request = new Request(backupUrl+'/restore',{method:'POST',headers,body:form});
    const body = await request.arrayBuffer(), restoring = performance.now();
    const restored = await mf.dispatchFetch(request.url,{method:'POST',headers:Object.fromEntries(request.headers),body});
    assert.equal(restored.status,200,await restored.text());
    report.restoreMs = Math.round(performance.now()-restoring);
    report.workerdPeakBytesAfterRestore = peakWorkingSet();
    // Compare complete row contents from the fixture backup for every table. A successful restore
    // appends one admin audit event. Its ID was absent from the backup.
    for (const table of BACKUP_TABLES) {
      const rows = JSON.parse(Buffer.from(files['meta/'+table+'.json']));
      const current = (await db.prepare('SELECT * FROM '+sqlName(table)).all()).results;
      const savedIds = new Set(rows.map(r=>r.id));
      const businessRows = table==='admin_actions' ? current.filter(r=>savedIds.has(r.id)) : current;
      const canonical = r => JSON.stringify(Object.entries(r).sort(([a],[b])=>a.localeCompare(b)));
      assert.deepEqual(businessRows.map(canonical).sort(),rows.map(canonical).sort(),table+' round trip');
    }
    report.completedAt = new Date().toISOString();
    writeFileSync(reportFile,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify(report));
  });
} finally { childSpawn.unsubscribe(trace); }
