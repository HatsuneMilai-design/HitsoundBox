/** Offline acceptance of public library downloads against the production Worker bundle. */
import assert from 'node:assert/strict';
import { createHash, createCipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { get } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { Unzip, UnzipInflate } from 'fflate';
import { withBackupWorker } from './backup-scale-worker.mjs';

const mode=process.argv[2] ?? '97';
assert.ok(['97','283','public-shapes'].includes(mode),'use 97, 283 or public-shapes');
const MiB=1024*1024, base='http://smoke.local', route='/api/libraries/777/download.zip';
const prefix='community/777/revisions/00000000-0000-0000-0000-000000000777/';
const hash=value=>createHash('sha256').update(value).digest('hex');

function filesForMode() {
  if (mode==='public-shapes') {
    // Only read sizes and formats. Never copy names, accounts, URLs or original audio.
    const source=JSON.parse(readFileSync(new URL('../../ui-audit/2026-10-13/home-redesign/lasse-library-api.json',import.meta.url),'utf8').replace(/^\uFEFF/,''));
    let total=0;
    return source.files.flatMap(({size,format},i)=>{
      assert.ok(Number.isSafeInteger(size) && size>0 && ['wav','mp3','ogg'].includes(format));
      if (total+size>285*MiB) return [];
      total+=size;
      return [{size,format,seed:i}];
    });
  }
  const sizes=(mode==='97'?[4,12,24,48,128,256,5120]:[12,36,72,144,384,768,6144]).map(kib=>kib*1024);
  return Array.from({length:1200},(_,i)=>{
    const seed=i===0?6:i%6;
    return {size:sizes[seed],seed,format:i%7===0?'wav':'ogg'};
  });
}

async function verifyDownload(mf,files,slow) {
  const start=performance.now(), response=await mf.dispatchFetch(base+route);
  assert.equal(response.status,200);
  const seen=new Set();
  const unzip=new Unzip(file=>{
    const expected=files.get(file.name), sha=createHash('sha256');
    assert.ok(expected && !seen.has(file.name),'unexpected or duplicate file '+file.name);
    let n=0;
    file.ondata=(error,bytes,final)=>{
      if (error) throw error;
      sha.update(bytes); n+=bytes.length;
      if (final) {
        assert.equal(n,expected.size);
        assert.equal(sha.digest('hex'),expected.sha);
        seen.add(file.name);
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  const reader=response.body.getReader();
  let bytes=0, firstMs=0, lastPause=0;
  for (;;) {
    const next=await reader.read();
    if (next.done) break;
    if (!bytes) firstMs=performance.now()-start;
    bytes+=next.value.length;
    unzip.push(next.value,false);
    if (slow && bytes-lastPause>=2*MiB) { lastPause=bytes; await delay(5); }
  }
  unzip.push(new Uint8Array(),true);
  assert.equal(seen.size,files.size);
  return {bytes,verifiedFiles:seen.size,firstMs:Math.round(firstMs),elapsedMs:Math.round(performance.now()-start)};
}

await withBackupWorker('library-read-scale',async ({mf,db})=>{
  await (await mf.dispatchFetch(base+'/api/libraries')).arrayBuffer();
  const bucket=await mf.getR2Bucket('SOUNDS');
  await db.prepare("INSERT INTO libraries(id,owner_id,library_name,active_prefix) VALUES(777,1,'fixture',?)").bind(prefix).run();
  const files=new Map(), variants=new Map(), manifest=[];
  const input=filesForMode();
  let audioBytes=0;
  for(let i=0;i<input.length;i+=24) {
    const batch=[];
    for (const [j,{seed,size,format}] of input.slice(i,i+24).entries()) {
      const name='folder-'+String((i+j)%33).padStart(2,'0')+'/sample'+String(i+j).padStart(4,'0')+'.'+format;
      let native=variants.get(seed);
      if (!native) {
        const key=createHash('sha256').update('fixture-'+seed).digest();
        const bytes=createCipheriv('aes-256-ctr',key,Buffer.alloc(16)).update(Buffer.alloc(size));
        const sha=hash(bytes), obj=await bucket.put('shared-sounds/sha256/'+sha,bytes);
        native={sha,size,etag:obj.etag}; variants.set(seed,native);
      }
      audioBytes+=size;
      files.set(name,native);
      batch.push({name,native});
    }
    const refs=await Promise.all(batch.map(({name,native:v})=>bucket.put(prefix+name,'ref',{customMetadata:{
      'osl-shared-sound':'v1','osl-sha256':v.sha,'osl-size':String(v.size),'osl-content-etag':v.etag,
    }})));
    await db.batch(batch.map(({name,native})=>db.prepare('INSERT INTO library_files(library_id,filename,path,size) VALUES(777,?,?,?)')
      .bind(name.split('/')[1],name,native.size)));
    refs.forEach((ref,j)=>manifest.push([batch[j].name,ref.key,ref.version]));
  }
  console.log('sample',{mode,files:files.size,audioBytes,distinctContents:variants.size});
  manifest.sort((a,b)=>a[0]<b[0]?-1:1);
  const cacheKey=base+'/__archive-cache/'+hash(JSON.stringify(manifest));
  const cache=await (await mf.getCaches()).open('hitsoundbox-library-zips-v1');
  const cold=await verifyDownload(mf,files,true);
  console.log('cold',cold);
  let hit;
  for (let attempt=0;attempt<20 && !hit;attempt++) {hit=await cache.match(cacheKey); if(!hit) await delay(125);}
  assert.ok(hit,'complete archive was not published');
  const cached=hit.body.getReader();
  let cachedBytes=0;
  for (;;) {const next=await cached.read(); if(next.done) break; cachedBytes+=next.value.length;}
  assert.equal(cachedBytes,cold.bytes);
  console.log('warm',await verifyDownload(mf,files,false));
  await cache.delete(cacheKey);

  const addr=new URL(route,await mf.ready);
  assert.ok(['localhost','127.0.0.1','[::1]'].includes(addr.hostname));
  const cancelledAt=await new Promise((resolve,reject)=>{
    const req=get(addr,{headers:{host:'smoke.local'}},res=>{
      let n=0;
      res.on('data',bytes=>{ n+=bytes.length; if(n>=2*MiB) {res.destroy();resolve(n);} });
      res.on('end',()=>reject(Error('download completed before disconnect')));
      res.on('error',reject);
    });
    req.on('error',reject);
  });
  await delay(350);
  assert.equal(await cache.match(cacheKey),undefined);
  // Add a single oversized declaration. The gate must reject it before opening audio.
  await db.prepare("INSERT INTO library_files(library_id,filename,path,size) VALUES(777,'oversize.ogg','oversize.ogg',?)")
    .bind(300*MiB-audioBytes+1).run();
  const oversize=await mf.dispatchFetch(base+route);
  assert.equal(oversize.status,413);
  await oversize.arrayBuffer();
  console.log('disconnect and limit',{cancelledAt,partialCache:false,oversizeStatus:oversize.status});
},{libraryZipParts:true});
