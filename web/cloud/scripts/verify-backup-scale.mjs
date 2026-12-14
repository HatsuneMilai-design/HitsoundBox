/** Local workerd round trip using anonymized public library metadata and synthetic comments. */
import { withBackupWorker } from './backup-scale-worker.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';

await withBackupWorker('backup-scale', async ({ mf, db, cloud }) => {
  const token='isolated-backup-scale-token',prefix='https://test.local/api/admin/backup';
  const headers={Cookie:'osl_session='+token,Origin:'https://test.local'};
  await db.prepare("INSERT INTO users(id,osu_id,username,role,status) VALUES(991,999991,'fixture','superadmin','normal')").run();
  await db.prepare("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,991,datetime('now','+1 day'))").bind(createHash('sha256').update(token).digest('hex')).run();
  // Only sizes, formats and field lengths survive this projection. Never copy public account IDs,
  // names, filenames, URLs, audio or unstructured text into the benchmark database.
  const publicFiles=JSON.parse(readFileSync(path.join(cloud,'../ui-audit/2026-10-13/home-redesign/lasse-library-api.json'),'utf8').replace(/^\uFEFF/,'')).files;
  const redacted=publicFiles.map((f,i)=>{
    assert.ok(Number.isSafeInteger(f.size)&&f.size>=0&&['wav','mp3','ogg'].includes(f.format));
    const token=createHash('sha256').update('local-fixture-'+i).digest('hex');
    const name=token.repeat(4).slice(0,Math.max(1,f.filename.length-4))+'.'+f.format;
    const dir=token.repeat(4).slice(0,Math.max(0,f.path.length-name.length-1));
    return [name,dir?dir+'/'+name:name,dir,f.format,f.size];
  });
  await db.prepare("INSERT INTO libraries(id,owner_id,library_name) VALUES(991,991,'fixture-library')").run();
  for(let i=0;i<redacted.length;i+=200){
    await db.prepare(`INSERT INTO library_files(library_id,filename,path,category,format,size)
      SELECT 991,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]'),json_extract(value,'$[4]') FROM json_each(?)`)
      .bind(JSON.stringify(redacted.slice(i,i+200))).run();
  }
  await db.prepare("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20000) INSERT INTO comments(user_id,content) SELECT 991,'synthetic-'||i FROM n").run();
  const start=performance.now();
  const backup=await mf.dispatchFetch(prefix,{method:'POST',headers});
  assert.equal(backup.status,200,`generate: ${backup.status===200?'':await backup.text()}`);
  const bytes=new Uint8Array(await backup.arrayBuffer()),exportMs=Math.round(performance.now()-start);
  const files=unzipSync(bytes),manifest=JSON.parse(new TextDecoder().decode(files['manifest.json']));
  assert.equal(manifest.tables.comments,20000);
  await db.prepare('DELETE FROM comments').run();
  const form=new FormData();form.append('file',new Blob([bytes]),'backup.zip');
  const part=new Request(prefix+'/restore',{method:'POST',headers,body:form});
  const body=await part.arrayBuffer(),restoring=performance.now();
  const restore=await mf.dispatchFetch(part.url,{method:'POST',headers:Object.fromEntries(part.headers),body});
  assert.equal(restore.status,200,`restore: ${await restore.text()}`);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM comments').first()).n,20000);
  const checked=await db.prepare('SELECT COUNT(*) AS n,SUM(size) AS bytes FROM library_files WHERE library_id=991').first();
  assert.equal(checked.n,redacted.length);
  assert.equal(checked.bytes,redacted.reduce((sum,row)=>sum+row[4],0));
  const restoreMs=Math.round(performance.now()-restoring);
  await db.prepare("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<2000) INSERT INTO users(osu_id,username) SELECT 12000000+i,printf('%.*c',700,'s') FROM n").run();
  const over=await mf.dispatchFetch(prefix,{method:'POST',headers});
  assert.equal(over.status,413,await over.text());
  const bucket=await mf.getR2Bucket('SOUNDS');
  assert.equal((await bucket.list({prefix:'backup/'})).objects.length,1);
  console.log(JSON.stringify({mode:'isolated-workerd',source:'anonymized public audio metadata and synthetic comments',libraryFiles:checked.n,cataloguedAudioBytes:checked.bytes,tables:Object.keys(manifest.tables).length,comments:20000,
    archiveBytes:bytes.length,expandedBytes:Object.values(files).reduce((n,f)=>n+f.length,0),exportMs,restoreMs,oversizeUsersStatus:over.status}));
});
