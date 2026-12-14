/* eslint-disable @typescript-eslint/no-explicit-any -- minimal native D1/R2 adapters */
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {securityDbFixture} from './securityDbFixture';
const auth=vi.hoisted(()=>({user:null as null|{id:number;role:string}}));
vi.mock('../../cloud/src/guards',async original=>({...await original<typeof import('../../cloud/src/guards')>(),
  requireRole:async(_request:Request,_env:unknown,role:string)=>!auth.user?{res:new Response(null,{status:401})}
    :auth.user.role!==role?{res:new Response(null,{status:403})}:{user:auth.user},
}));
import {apiSoundMaintenance,currentSoundRecorder} from '../../cloud/src/soundMaintenanceApi';
import {startSharedSoundMaintenance} from '../../cloud/src/sharedSoundMaintenance';
import {ensureSoundContentBackfillSchema} from '../../cloud/src/soundContentBackfill';
import preview from '../../cloud/tools/sound-maintenance-worker';
let fixture:ReturnType<typeof securityDbFixture>;
beforeEach(()=>{fixture=securityDbFixture();auth.user=null;
  fixture.sqlite.exec(`ALTER TABLE libraries ADD COLUMN initializing INTEGER DEFAULT 0;
    CREATE INDEX IF NOT EXISTS idx_library_files_lib_path ON library_files(library_id,path);
    ALTER TABLE libraries ADD COLUMN active_prefix TEXT;ALTER TABLE libraries ADD COLUMN sound_storage TEXT;
    INSERT INTO users(id,username) VALUES(1,'owner');INSERT INTO libraries(id,owner_id,library_name) VALUES(1,1,'pack');
    INSERT INTO library_files(id,library_id,filename,path,size) VALUES(1,1,'a.wav','a.wav',4);`);
});
afterEach(()=>fixture.sqlite.close());
describe('physical storage maintenance access and registration',()=>{
  it.each([null,{id:1,role:'admin'},{id:1,role:'user'}])('keeps lightweight maintenance behind the same superadmin gate (%j)',async user=>{
    auth.user=user;
    for(const request of [
      new Request('https://local.test/api/admin/sound-contents/maintenance?summaries=false'),
      new Request('https://local.test/api/admin/sound-contents/maintenance',{method:'POST',body:JSON.stringify({action:'step',summaries:false})}),
    ]) expect((await apiSoundMaintenance(request,fixture.env)).status).toBe(user?403:401);
    expect(fixture.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='shared_sound_maintenance_job'").get()).toBeUndefined();
  });

  it('explicitly omits batch/status aggregates for superadmins while default status retains complete real counts',async()=>{
    auth.user={id:1,role:'superadmin'};
    const env={...fixture.env,SOUNDS:{list:vi.fn(async()=>({objects:[],truncated:false,delimitedPrefixes:[]}))}} as any;
    await currentSoundRecorder(env);
    const started=await startSharedSoundMaintenance(env);
    const ledger=fixture.sqlite.prepare(`INSERT INTO shared_sound_maintenance_files
      (pass_id,object_key,state,prior_physical_bytes,prior_etag,was_raw,updated_at) VALUES(?,?,'complete',4,'etag',1,0)`);
    const registered=fixture.sqlite.prepare('INSERT INTO library_files(library_id,filename,path,size) VALUES(1,?,?,4)');
    for(let index=0;index<2000;index++) {ledger.run(started.jobId,`community/1/history/${index}.wav`);registered.run(`${index}.wav`,`history/${index}.wav`);}
    const prepared=vi.spyOn(env.DB,'prepare');
    const step=await apiSoundMaintenance(new Request('https://local.test/api/admin/sound-contents/maintenance',{
      method:'POST',body:JSON.stringify({action:'step',limit:1,summaries:false}),
    }),env);
    expect(step.status).toBe(200);
    const batch=await step.json();
    expect(batch).toMatchObject({summaries:false,jobId:started.jobId,phase:'migrate',complete:false,attempted:0,scanned:0,leaseUntil:0});
    for(const field of ['totals','physical','gc','prefixCount']) expect(batch).not.toHaveProperty(field);
    expect(prepared.mock.calls.some(([sql])=>/^SELECT\b[\s\S]*\b(?:COUNT|SUM|MIN|MAX)\s*\(/i.test(String(sql)))).toBe(false);
    expect(prepared.mock.calls.some(([sql])=>/FROM library_files|maintenance_(?:canonical|references)/i.test(String(sql)))).toBe(false);
    prepared.mockClear();
    const lite=await apiSoundMaintenance(new Request('https://local.test/api/admin/sound-contents/maintenance?summaries=false'),env);
    expect(await lite.json()).toMatchObject({physical:{summaries:false,jobId:started.jobId,phase:'migrate',complete:false}});
    const selects=prepared.mock.calls.map(([sql])=>String(sql)).filter(sql=>/^SELECT\b/i.test(sql));
    expect(selects).toHaveLength(1);
    expect(selects[0]).toMatch(/FROM shared_sound_maintenance_job WHERE job_key=\?/);
    prepared.mockClear();
    const full=await apiSoundMaintenance(new Request('https://local.test/api/admin/sound-contents/maintenance'),env);
    expect(await full.json()).toMatchObject({physical:{totals:{recorded:2000}},fingerprints:{registered:2001,indexed:0,pending:2001}});
    expect(prepared.mock.calls.some(([sql])=>/\bCOUNT\s*\(/i.test(String(sql)))).toBe(true);
  });

  it('keeps lightweight index on its persisted keyset cursor without MIN/JOIN rewind or global registered totals',async()=>{
    auth.user={id:1,role:'superadmin'};
    await ensureSoundContentBackfillSchema(fixture.env.DB);
    const registered=fixture.sqlite.prepare('INSERT INTO library_files(library_id,filename,path,size) VALUES(1,?,?,4)');
    for(let index=0;index<2000;index++) registered.run(`${index}.wav`,`history/${index}.wav`);
    fixture.sqlite.exec("INSERT INTO sound_content_backfill_job(job_key,cursor_id) VALUES('live',100000)");
    const prepared=vi.spyOn(fixture.env.DB,'prepare');
    const response=await apiSoundMaintenance(new Request('https://local.test/api/admin/sound-contents/maintenance',{
      method:'POST',body:JSON.stringify({action:'index',summaries:false}),
    }),fixture.env);
    expect(response.status).toBe(200);
    const result=await response.json();
    expect(result).toMatchObject({attempted:0,passComplete:true,cursor:0,leaseUntil:0});
    for(const field of ['registered','indexed','pending','complete']) expect(result).not.toHaveProperty(field);
    expect(prepared.mock.calls.some(([sql])=>/^SELECT\b[\s\S]*\b(?:COUNT|SUM|MIN|MAX)\s*\(/i.test(sql))).toBe(false);
    expect(prepared.mock.calls.some(([sql])=>/LEFT JOIN sound_content_backfill_files/i.test(sql))).toBe(false);
  });

  it.each([null,{id:1,role:'admin'},{id:1,role:'user'}])('does not allow general read/write credentials to run production maintenance (%j)',async user=>{
    auth.user=user;const response=await apiSoundMaintenance(new Request('https://local.test/api/admin/sound-contents/maintenance',{method:'POST',body:JSON.stringify({action:'start'})}),fixture.env);
    expect(response.status).toBe(user?403:401);
    expect(fixture.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='shared_sound_maintenance_job'").get()).toBeUndefined();
  });
  it('registers only an exact current live object, not a historical copy with the same path',async()=>{
    const env={...fixture.env,SOUNDS:{head:async()=>({etag:'raw-pointer'})}} as any;
    const record=await currentSoundRecorder(env),sha256='a'.repeat(64);
    await record({key:'community/1/versions/1.0/a.wav',sha256,size:4,migrated:true});
    expect(fixture.sqlite.prepare('SELECT * FROM sound_content_locations').all()).toHaveLength(0);
    await record({key:'community/1/a.wav',sha256,size:4,migrated:true});
    expect(fixture.sqlite.prepare('SELECT object_key FROM sound_content_locations').all()).toEqual([{object_key:'community/1/a.wav'}]);
    expect(fixture.sqlite.prepare('SELECT raw_etag FROM sound_content_backfill_files').get()).toMatchObject({raw_etag:'raw-pointer'});
  });
  it('temporary remote worker cannot be enabled with a guessed header or an expired key',async()=>{
    const key='a'.repeat(64),request=new Request('http://127.0.0.1/status',{headers:{'X-Sound-Control-Key':key}});
    for(const control of [{},{SOUND_CONTROL_KEY:key,SOUND_CONTROL_EXPIRES:'0'},{SOUND_CONTROL_KEY:key,SOUND_CONTROL_EXPIRES:'invalid'}]) {
      expect((await preview.fetch(request,{...control} as any)).status).toBe(404);
    }
  });
});
