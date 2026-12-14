import { afterEach, expect, it, vi } from 'vitest';
import { edgeMatch, edgePut, purgeEdge } from '../../cloud/src/edgeCache';

afterEach(()=>{ vi.useRealTimers(); vi.unstubAllGlobals(); });

it('an unresponsive default cache cannot block public settings, release manifests or a completed mutation', async () => {
  vi.useFakeTimers();
  const request=new Request('https://local.test/api/settings');
  let finish!: (hit:Response)=>void;
  const never=()=>new Promise<void>(()=>{});
  const cache={match:()=>new Promise<Response>(r=>{finish=r;}),put:never,delete:never};
  vi.stubGlobal('caches',{default:cache});
  const response=new Response('current',{headers:{'Cache-Control':'public'}});
  let stored!:Promise<void>;
  const hit=edgeMatch(request), purge=purgeEdge('https://local.test',['/api/settings']);
  edgePut({waitUntil(p:Promise<void>){stored=p;}} as ExecutionContext,request,response);
  expect(await response.text()).toBe('current');
  await vi.advanceTimersByTimeAsync(1501);
  await expect(hit).resolves.toBeNull();
  await Promise.all([purge,stored]);
  const cancel=vi.fn();
  finish(new Response(new ReadableStream({cancel})));
  await vi.advanceTimersByTimeAsync(0);
  expect(cancel).toHaveBeenCalledOnce();
});
