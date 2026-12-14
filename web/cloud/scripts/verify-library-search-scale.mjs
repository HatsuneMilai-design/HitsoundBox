/** Match correctness and five-sample median latency on 50,000 SQLite file rows. */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundle=await build({entryPoints:[fileURLToPath(new URL('../src/search.ts',import.meta.url))],
  bundle:true,format:'esm',platform:'node',write:false});
const {buildSearchQueries,searchAll}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const sqlite=new DatabaseSync(':memory:');
const migration=name=>readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8');
const db={prepare(sql){
  let args=[];
  const stmt={
    bind(...data){args=data;return stmt;},
    first(){return sqlite.prepare(sql).get(...args);},
    all(){return {results:sqlite.prepare(sql).all(...args)};},
  };
  return stmt;
}};

async function measure(work) {
  await work();
  const times=[];let result;
  for(let i=0;i<5;i++){
    const start=performance.now(); result=await work(); times.push(performance.now()-start);
  }
  return {ms:Number(times.sort((a,b)=>a-b)[2].toFixed(2)), result};
}

try {
  sqlite.exec(migration('0001_init.sql'));
  sqlite.exec(`INSERT INTO users(id,osu_id,username) VALUES(101,8101,'synthetic');
    WITH RECURSIVE n(i) AS(VALUES(101) UNION ALL SELECT i+1 FROM n WHERE i<110)
    INSERT INTO libraries(id,owner_id,library_name,visibility,verification_status,status)
    SELECT i,101,'collection-'||i,'public','verified','visible' FROM n;
    WITH RECURSIVE n(i) AS(VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<49999)
    INSERT INTO library_files(library_id,path,filename,format,size)
    SELECT 101+i/5000,'drums/'||printf('percussion-%05d.wav',i),printf('percussion-%05d.wav',i),'wav',16384 FROM n;`);
  sqlite.exec(migration('0031_sound_search_trigrams.sql'));
  for(const query of ['percussion 745','percussion 00745','percussion','74']){
    const base=buildSearchQueries(query,null,{},false).files;
    const legacy=await measure(()=>sqlite.prepare(base.sql).all(...base.args));
    const current=await measure(()=>searchAll(db,query,null,{},'files'));
    assert.deepEqual(legacy.result.map(row=>row.path),current.result.files.map(row=>row.path));
    console.log({rows:50_000,query,baselineMs:legacy.ms,currentMs:current.ms,count:current.result.files.length});
  }
} finally {sqlite.close();}
