import { afterEach, expect, it, vi } from 'vitest';
import type { Env } from '../../cloud/src/env';
import { apiOperations, inspectAudio, localTime, readiness, recordMaintenance } from '../../cloud/src/operations';
import { createBackup } from '../../cloud/src/adminOps';
import { requireRole } from '../../cloud/src/guards';
vi.mock('../../cloud/src/adminOps',()=>({createBackup:vi.fn()}));
vi.mock('../../cloud/src/guards',()=>({
  requireRole:vi.fn(),
  json:(value:unknown,status:number,headers:HeadersInit)=>Response.json(value,{status,headers}),
}));
const start = Date.parse('2026-12-12T19:00:00Z');
function fixture() {
  let saved = '';
  const rows = [
    {id:1,fileId:7,sound_storage:'sounds',path:'__extra__/a.wav',size:3},
    {id:2,fileId:9,path:'b.wav',size:4},
  ];
  const head = vi.fn(async (key:string)=>key.startsWith('extra/') ? {size:3} : null);
  const env = {
    SOUNDS:{
      head,get:async()=>saved ? {json:async()=>JSON.parse(saved)} : null,
      put:async (_:string,value:string)=>{saved=value;},
    },
    DB:{prepare:()=>({first:async()=>({id:1}),bind:()=>({all:async()=>({results:rows})})})},
  } as unknown as Env;
  return {env,head,read:()=>JSON.parse(saved)};
}

afterEach(()=>{vi.resetAllMocks();vi.unstubAllGlobals();});

it('uses Beijing dates, skips duplicate ticks and retries failed backups',async()=>{
  const {env,read}=fixture();
  expect(localTime(start)).toEqual({day:'2026-12-13',hour:3});
  vi.spyOn(console,'error').mockImplementation(()=>{});
  vi.mocked(createBackup).mockRejectedValueOnce(new Error('busy'));
  for (const offset of [-1,0,0,1,2]) await recordMaintenance(env,start+offset*900000,[],1);
  expect(createBackup).toHaveBeenCalledTimes(2);
  expect(read().runs).toHaveLength(4);
  expect(read().backupAt).toBe(start+900000);
  expect(read().runs[2].errors).toContain('backup');
  vi.restoreAllMocks();
});

it('checks logical library paths and advances the cursor', async()=>{
  const {env,head}=fixture();
  expect(await inspectAudio(env,0,2)).toEqual({checked:2,invalid:[9],cursor:9});
  expect(head.mock.calls).toEqual([['extra/a.wav'],['community/2/b.wav']]);
  expect((await inspectAudio(env,9)).cursor).toBe(0);
});

it('reports a 24h window, limits alerts and does not expose callback URLs',async()=>{
  const {env,read}=fixture();
  env.OPS_WEBHOOK='https://example.test/private';
  const fetcher=vi.fn(async()=>new Response('ok'));
  vi.stubGlobal('fetch',fetcher);
  for(const offset of [0,1,24,25]) await recordMaintenance(env,start+offset*900000,[],2);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(read().report).toMatchObject({runs:3,failed:3,checked:6,invalid:3,sessions:6});
  expect(JSON.stringify(read())).not.toContain('private');
});

it('denies inspection and history before reading storage',async()=>{
  const {env,head}=fixture();
  for(const method of ['GET','POST']){
    vi.mocked(requireRole).mockResolvedValueOnce({res:new Response('',{status:403})});
    const req=new Request('https://example.test/api/admin/operations',{method});
    expect((await apiOperations(req,env)).status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith(req,env,'superadmin');
  }
  expect(head).not.toHaveBeenCalled();
});

it('fails closed on stale heartbeat or storage failure',async()=>{
  const {env}=fixture();
  for(const [age,status] of [[0,200],[46,503]]){
    env.SOUNDS.head=vi.fn(async()=>({uploaded:new Date(Date.now()-age*60000)})) as unknown as R2Bucket['head'];
    expect((await readiness(env)).status).toBe(status);
  }
  env.SOUNDS.head=vi.fn().mockRejectedValue(new Error('private'));
  const res=await readiness(env);
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ok:false});
});
