/* eslint-disable @typescript-eslint/no-explicit-any -- D1 adapter backed by real SQLite */
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { knownVisibleSoundHashes, recordSoundLocation, recordStoredSound, soundMetadata, withSearchSoundMetadata, withSoundMetadata } from '../../cloud/src/soundContents';
import { LibraryZipPartDO } from '../../cloud/src/libraryZipParts';

const databases:DatabaseSync[]=[];
afterEach(()=>{for(const db of databases.splice(0))db.close();});
const hash='a'.repeat(64), other='b'.repeat(64);
function fixture() {
  const sql=new DatabaseSync(':memory:'); databases.push(sql);
  sql.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,osu_id INTEGER);
    CREATE TABLE libraries(id INTEGER PRIMARY KEY,owner_id INTEGER,library_name TEXT,visibility TEXT DEFAULT 'public',status TEXT DEFAULT 'normal',
      verification_status TEXT DEFAULT 'approved',is_system INTEGER DEFAULT 0,sound_storage TEXT DEFAULT '',active_prefix TEXT,initializing INTEGER DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE library_files(id INTEGER PRIMARY KEY,library_id INTEGER,path TEXT,size INTEGER);
    INSERT INTO users VALUES(1,'Alice',123),(2,'Bob',456);
    INSERT INTO libraries(id,owner_id,library_name) VALUES(1,1,'Original'),(2,2,'Personal');
    INSERT INTO library_files VALUES(1,1,'a.wav',4),(2,2,'renamed.wav',4);`);
  const db={prepare(query:string){let args:any[]=[];const s={bind(...a:any[]){args=a;return s;},async run(){const r=sql.prepare(query).run(...args);return{meta:{changes:Number(r.changes)}};},async first(){return sql.prepare(query).get(...args)??null;},async all(){return{results:sql.prepare(query).all(...args)};}};return s;},async batch(stmts:any[]){sql.exec('BEGIN');try{const r=[];for(const s of stmts)r.push(await s.run());sql.exec('COMMIT');return r;}catch(e){sql.exec('ROLLBACK');throw e;}}};
  const env={DB:db,SOUNDS:{head:async(key:string)=>{
    const row=sql.prepare('SELECT sha256,size FROM sound_content_locations WHERE object_key=?').get(key) as any;
    return row?{size:row.size,customMetadata:{'osl-shared-sound':'v1','osl-sha256':row.sha256,'osl-size':String(row.size)}}:null;
  }}} as any;
  const record=(libraryId:number,path:string,sha256=hash,key=`community/${libraryId}/${path}`)=>recordSoundLocation(db as any,{key,sha256,size:4,libraryId,path});
  const seed=async()=>{await record(1,'a.wav');await record(2,'renamed.wav');};
  return{sql,db,env,record,seed};
}
describe('shared sound identity and visible attribution',()=>{
  it('稀疏来源分散在130个库时仍全部验证，并在有界的独立调用中精确查询',async()=>{
    const f=fixture(), keys:string[]=[];
    for(let i=0;i<130;i++) {
      const origin=10+i, path='x'+String(i).padStart(3,'0')+'.wav', sha=i.toString(16).padStart(64,'0');
      f.sql.prepare('INSERT INTO libraries(id,owner_id,library_name) VALUES(?,1,?)').run(origin,'Source '+i);
      for(const id of [origin,2]) {
        f.sql.prepare('INSERT INTO library_files(library_id,path,size) VALUES(?,?,4)').run(id,path);
        await f.record(id,path,sha);
      }
      keys.push('community/2/'+path);
    }
    const rawHead=async(key:string)=>{
      if(key.startsWith('shared-sounds/sha256/')) return {size:4,etag:'canonical'};
      return f.env.SOUNDS.head(key);
    };
    const part=new LibraryZipPartDO({} as DurableObjectState,{SOUNDS:{head:rawHead}} as any);
    const fetchPart=vi.fn((url:string,init:RequestInit)=>part.fetch(new Request(url,init)));
    f.env.LIBRARY_ZIP_PARTS={idFromName:(id:string)=>id,get:()=>({fetch:fetchPart})};
    f.env.SOUNDS.list=vi.fn(async({prefix,startAfter,limit}:{prefix:string;startAfter:string;limit:number})=>{
      const found=keys.filter(key=>key.startsWith(prefix)&&key>startAfter).slice(0,limit);
      return {objects:await Promise.all(found.map(async key=>({key,...await f.env.SOUNDS.head(key)})))};
    });
    const matches=await soundMetadata(f.env,keys,null);
    expect(keys.map(key=>matches.get(key)?.source?.libraryId)).toEqual(Array.from({length:130},(_,i)=>10+i));
    expect(fetchPart).toHaveBeenCalledTimes(2);
    expect(f.env.SOUNDS.list).toHaveBeenCalledTimes(1);
  });
  it('five results from two large namespaces verify ten exact keys without listing unrelated history',async()=>{
    const f=fixture(); const keys:string[]=[];
    for(let i=0;i<5;i++) {
      const sha=String(i+1).padStart(64,'0'), path='z'+i+'.wav';
      for(const id of [1,2]) {
        f.sql.prepare('INSERT INTO library_files(library_id,path,size) VALUES(?,?,4)').run(id,path);
        await f.record(id,path,sha);
      }
      keys.push('community/2/'+path);
    }
    f.env.SOUNDS.list=vi.fn();
    const head=vi.spyOn(f.env.SOUNDS,'head');
    const result=await soundMetadata(f.env,keys,null);
    expect([...result.values()].map(row=>row.source?.libraryId)).toEqual([1,1,1,1,1]);
    expect(head).toHaveBeenCalledTimes(10);
    expect(f.env.SOUNDS.list).not.toHaveBeenCalled();
  });
  it('renamed copies have one content identity and keep independent library references',async()=>{
    const f=fixture();await f.seed();
    expect(f.sql.prepare('SELECT * FROM sound_contents').all()).toHaveLength(1);
    expect(f.sql.prepare('SELECT * FROM sound_content_locations').all()).toHaveLength(2);
    const rows=await withSoundMetadata(f.env,{id:2},[{path:'renamed.wav'}],null);
    expect(rows[0]).toMatchObject({sha256:hash,source:{libraryId:1,libraryName:'Original',ownerName:'Alice',ownerOsuId:123,path:'a.wav'}});
  });
  it('the source library does not attribute its own sound to a later copy',async()=>{
    const f=fixture();await f.seed();
    expect((await soundMetadata(f.env,['community/1/a.wav'],null)).get('community/1/a.wav')).toEqual({sha256:hash});
  });
  it.each([['visibility','private'],['status','hidden'],['verification_status','pending']])('does not disclose inaccessible source %s',async(column,value)=>{
    const f=fixture();await f.seed();f.sql.prepare(`UPDATE libraries SET ${column}=? WHERE id=1`).run(value);
    expect((await soundMetadata(f.env,['community/2/renamed.wav'],null)).get('community/2/renamed.wav')).toEqual({sha256:hash});
  });
  it('source owners can see their own private source while other uploaders cannot',async()=>{
    const f=fixture();await f.seed();f.sql.exec("UPDATE libraries SET visibility='private' WHERE id=1");
    expect((await soundMetadata(f.env,['community/2/renamed.wav'],{id:1})).get('community/2/renamed.wav')?.source?.ownerName).toBe('Alice');
    expect(await knownVisibleSoundHashes(f.env,[hash],{id:2})).toEqual(new Set([hash]));
    f.sql.exec('DELETE FROM library_files WHERE library_id=2');
    expect(await knownVisibleSoundHashes(f.env,[hash],{id:2})).toEqual(new Set());
  });
  it('stale revisions and deleted source files do not become public attribution',async()=>{
    const f=fixture();await f.seed();f.sql.exec("UPDATE libraries SET active_prefix='community/1/revisions/00000000-0000-0000-0000-000000000001/' WHERE id=1");
    expect((await soundMetadata(f.env,['community/2/renamed.wav'],null)).get('community/2/renamed.wav')?.source).toBeUndefined();
    f.sql.exec('UPDATE libraries SET active_prefix=NULL WHERE id=1; DELETE FROM library_files WHERE library_id=1');
    expect((await soundMetadata(f.env,['community/2/renamed.wav'],null)).get('community/2/renamed.wav')?.source).toBeUndefined();
  });
  it('changing bytes updates the logical identity without changing any other reference',async()=>{
    const f=fixture();await f.seed();await f.record(1,'a.wav',other);
    expect((await soundMetadata(f.env,['community/2/renamed.wav'],null)).get('community/2/renamed.wav')).toEqual({sha256:hash});
    expect(f.sql.prepare('SELECT * FROM sound_contents').all()).toHaveLength(2);
  });
  it('temporary uploads cannot claim source ownership',async()=>{
    const f=fixture();await recordStoredSound(f.env,'tmp/upload/a.wav',hash,4);
    expect(f.sql.prepare("SELECT name FROM sqlite_master WHERE name='sound_content_locations'").get()).toBeUndefined();
    await recordStoredSound(f.env,'community/1/a.wav',hash,4);
    expect(f.sql.prepare('SELECT library_id FROM sound_content_locations').get()).toMatchObject({library_id:1});
  });
  it('search enrichment retains each library identity while supplying the shared source',async()=>{
    const f=fixture();await f.seed();
    const rows=await withSearchSoundMetadata(f.env,[{libraryId:2,path:'renamed.wav',filename:'renamed.wav'}],null);
    expect(rows[0]).toMatchObject({libraryId:2,filename:'renamed.wav',sha256:hash,source:{libraryId:1}});
  });
  it('reindexing retains content identity because fingerprints use storage keys, not file row ids',async()=>{
    const f=fixture();await f.seed();f.sql.exec("DELETE FROM library_files;INSERT INTO library_files VALUES(100,1,'a.wav',4),(101,2,'renamed.wav',4)");
    expect((await withSoundMetadata(f.env,{id:2},[{path:'renamed.wav'}],null))[0]).toMatchObject({source:{libraryId:1}});
  });
  it('source attribution survives a new revision or rename instead of reversing toward a later copy',async()=>{
    const f=fixture();await f.seed();
    const prefix='community/1/revisions/00000000-0000-0000-0000-000000000001/';
    f.sql.prepare('UPDATE libraries SET active_prefix=? WHERE id=1').run(prefix);
    f.sql.exec("UPDATE library_files SET path='renamed-source.wav' WHERE library_id=1");
    await f.record(1,'renamed-source.wav',hash,prefix+'renamed-source.wav');
    expect((await withSoundMetadata(f.env,{id:2},[{path:'renamed.wav'}],null))[0]).toMatchObject({source:{libraryId:1,path:'renamed-source.wav'}});
    expect((await soundMetadata(f.env,[prefix+'renamed-source.wav'],null)).get(prefix+'renamed-source.wav')?.source).toBeUndefined();
  });
  it('late indexing of a pre-existing file cannot turn its newer copy into the original source',async()=>{
    const f=fixture();await f.record(2,'renamed.wav');
    await recordSoundLocation(f.db as any,{key:'community/1/a.wav',sha256:hash,size:4,libraryId:1,path:'a.wav',fileId:1});
    expect((await withSoundMetadata(f.env,{id:2},[{path:'renamed.wav'}],null))[0]).toMatchObject({source:{libraryId:1}});
  });
  it('unindexed old files remain readable rows without an invented hash or attribution',async()=>{
    const f=fixture();expect(await withSoundMetadata(f.env,{id:2},[{path:'renamed.wav'}],null)).toEqual([{path:'renamed.wav'}]);
  });
  it('a reused library id cannot inherit the deleted library source identity',async()=>{
    const f=fixture();await f.seed();f.sql.exec("DELETE FROM libraries WHERE id=1;DELETE FROM library_files WHERE library_id=1;INSERT INTO libraries(id,owner_id,library_name) VALUES(1,2,'New unrelated library');INSERT INTO library_files VALUES(3,1,'a.wav',4)");
    expect(f.sql.prepare('SELECT * FROM sound_content_origins WHERE library_id=1').all()).toHaveLength(0);
    expect(f.sql.prepare('SELECT * FROM sound_content_locations WHERE library_id=1').all()).toHaveLength(0);
    expect((await withSoundMetadata(f.env,{id:2},[{path:'renamed.wav'}],null))[0]).toEqual({path:'renamed.wav',sha256:hash});
  });
  it('a failed mutable source update cannot display a stale source claim',async()=>{
    const f=fixture();await f.seed();
    f.env.SOUNDS.head=async()=>({size:4,customMetadata:{'osl-shared-sound':'v1','osl-sha256':other,'osl-size':'4'}});
    expect((await withSoundMetadata(f.env,{id:2},[{path:'renamed.wav'}],null))[0]).toEqual({path:'renamed.wav'});
  });
  it('replacing a legacy path with another library sound does not inherit the old file age',async()=>{
    const f=fixture();await f.record(2,'renamed.wav');
    await recordStoredSound(f.env,'community/1/a.wav',hash,4);
    expect((await withSoundMetadata(f.env,{id:1},[{path:'a.wav'}],null))[0]).toMatchObject({source:{libraryId:2}});
  });
});
