/** Ephemeral Wrangler remote-dev entry only. Never imported by the public Worker.
 * Uses an expiring, single-purpose control key in addition to Cloudflare's preview authentication.
 */
import { runSoundMaintenanceAction } from '../src/soundMaintenanceApi';
import { json } from '../src/guards';
import type { Env } from '../src/env';
import { readBoundedBody } from '../src/bodyLimit';

type MaintenanceEnv=Env & { SOUND_CONTROL_KEY?:string;SOUND_CONTROL_EXPIRES?:string };
function authorized(request:Request,env:MaintenanceEnv) {
  const expected=env.SOUND_CONTROL_KEY??'',actual=request.headers.get('X-Sound-Control-Key')??'';
  const expires=Number(env.SOUND_CONTROL_EXPIRES??0);
  if(expected.length<64 || expected.length!==actual.length || !Number.isFinite(expires) || Date.now()>expires) return false;
  let difference=0;for(let i=0;i<expected.length;i++) difference|=expected.charCodeAt(i)^actual.charCodeAt(i);
  return difference===0;
}
export default {async fetch(request:Request,env:MaintenanceEnv):Promise<Response> {
  if(!authorized(request,env)) return json({error:'not found'},404);
  const origin=request.headers.get('Origin');
  if(origin && origin!==new URL(request.url).origin) return json({error:'cross origin rejected'},403);
  // Static assets are only hashed from this exact project's public official manifest.
  const operationEnv={...env,ASSETS:{fetch:(asset:Request)=>{
    const pathname=new URL(asset.url).pathname;
    if(!/^\/samples\/official\/v2\/[a-z]+\/[a-z0-9-]+\.(wav|mp3)$/.test(pathname)) return Promise.resolve(new Response(null,{status:404}));
    return fetch('https://hitsoundbox.com'+pathname,{method:asset.method});
  }} as Fetcher};
  try {
    if(request.method==='GET' && new URL(request.url).pathname==='/status') return json(await runSoundMaintenanceAction(operationEnv,'status',16,
      {summaries:new URL(request.url).searchParams.get('summaries')==='false'?false:undefined}),200,{'Cache-Control':'no-store'});
    if(request.method!=='POST' || new URL(request.url).pathname!=='/run') return json({error:'not found'},404);
    const bytes=await readBoundedBody(request,4096);
    if(!bytes.byteLength) return json({error:'empty maintenance request'},400);
    const body=JSON.parse(new TextDecoder().decode(bytes));
    if(!body||typeof body!=='object'||!['status','progress','start','step','index'].includes(body.action)) return json({error:'invalid maintenance action'},422);
    const action=body.action==='progress'?'status':body.action;
    const summaries=body.action==='progress'||body.summaries===false?false:undefined;
    const result=await runSoundMaintenanceAction(operationEnv,action,Math.min(200,Math.max(1,Number(body.limit)||16)),{summaries});
    // Include the physical pass identity in every index response with one PK-only lookup.
    const response=action==='index'&&summaries===false
      ? {...await runSoundMaintenanceAction(operationEnv,'status',16,{summaries:false}),index:result}:result;
    return json(response,200,{'Cache-Control':'no-store'});
  } catch {
    console.error('[sound-maintenance-preview] action failed');
    return json({error:'maintenance failed'},500);
  }
}};
