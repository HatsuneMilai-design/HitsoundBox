import {beforeEach,describe,expect,it,vi} from 'vitest';
const invoke=vi.hoisted(()=>vi.fn());
vi.mock('../../cloud/src/soundMaintenanceApi',()=>({runSoundMaintenanceAction:invoke}));
import preview from '../../cloud/tools/sound-maintenance-worker';
const key='local-only-test-key-'.repeat(4);
const physical={summaries:false,jobId:'existing-job',phase:'complete',complete:true,prefixPosition:5,objectCursor:'',leaseUntil:0};
const index={attempted:8,succeeded:8,migrated:0,failed:0,changed:8,unchanged:0,skipped:false,cursor:8,leaseUntil:0,passComplete:false};
const env=()=>({SOUND_CONTROL_KEY:key,SOUND_CONTROL_EXPIRES:String(Date.now()+60_000)}) as Parameters<typeof preview.fetch>[1];
const post=(body:string,headers:Record<string,string>={})=>new Request('http://127.0.0.1:8793/run',{
  method:'POST',headers:{'X-Sound-Control-Key':key,...headers},body,
});
beforeEach(()=>{invoke.mockReset();invoke.mockImplementation(async(_env,action)=>action==='index'?index:{physical});});
describe('private operator lightweight protocol',()=>{
  it('keeps unauthorized and expired requests outside all database actions',async()=>{
    expect((await preview.fetch(new Request('http://127.0.0.1:8793/status'),env())).status).toBe(404);
    expect((await preview.fetch(post('{"action":"progress"}'),{...env(),SOUND_CONTROL_EXPIRES:'1'})).status).toBe(404);
    expect(invoke).not.toHaveBeenCalled();
  });
  it('keeps same-origin protection for lightweight actions',async()=>{
    expect((await preview.fetch(post('{"action":"progress"}',{Origin:'https://other.invalid'}),env())).status).toBe(403);
    expect(invoke).not.toHaveBeenCalled();
  });
  it('tunnels progress through the existing loopback route and forces summaries false',async()=>{
    const response=await preview.fetch(post('{"action":"progress","summaries":true}'),env());
    expect(response.status).toBe(200);expect(await response.json()).toEqual({physical});
    expect(invoke).toHaveBeenCalledOnce();expect(invoke.mock.calls[0].slice(1)).toEqual(['status',16,{summaries:false}]);
  });
  it('forwards bounded lightweight physical batches without an additional full status',async()=>{
    await preview.fetch(post('{"action":"step","limit":4,"summaries":false}'),env());
    expect(invoke).toHaveBeenCalledOnce();expect(invoke.mock.calls[0].slice(1)).toEqual(['step',4,{summaries:false}]);
  });
  it('wraps index work with exactly one PK-only physical guard lookup',async()=>{
    const response=await preview.fetch(post('{"action":"index","summaries":false}'),env());
    expect(await response.json()).toEqual({physical,index});
    expect(invoke.mock.calls.map(c=>c.slice(1))).toEqual([['index',16,{summaries:false}],['status',16,{summaries:false}]]);
  });
  it('keeps full default status and explicit lightweight GET separate',async()=>{
    await preview.fetch(new Request('http://127.0.0.1:8793/status',{headers:{'X-Sound-Control-Key':key}}),env());
    expect(invoke.mock.calls[0].slice(1)).toEqual(['status',16,{summaries:undefined}]);
    await preview.fetch(new Request('http://127.0.0.1:8793/status?summaries=false',{headers:{'X-Sound-Control-Key':key}}),env());
    expect(invoke.mock.calls[1].slice(1)).toEqual(['status',16,{summaries:false}]);
  });
  it('rejects empty or unknown operation bodies without starting any job',async()=>{
    expect((await preview.fetch(post(''),env())).status).toBe(400);
    expect((await preview.fetch(post('{}'),env())).status).toBe(422);
    expect((await preview.fetch(post('null'),env())).status).toBe(422);
    expect(invoke).not.toHaveBeenCalled();
  });
  it('does not log or return raw private-key-bearing errors',async()=>{
    const logged=vi.spyOn(console,'error').mockImplementation(()=>{});
    try {
      invoke.mockRejectedValueOnce(new Error(key));
      const response=await preview.fetch(post('{"action":"progress"}'),env());
      expect(response.status).toBe(500);expect(await response.text()).not.toContain(key);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(key);
    } finally {logged.mockRestore();}
  });
});
