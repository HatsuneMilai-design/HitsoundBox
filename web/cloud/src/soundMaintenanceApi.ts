import type { Env } from './env';
import { requireRole, json, errorResponse } from './guards';
import { libraryLivePrefix, isLibraryInternalPath, type LibraryStorage } from './libraryStorage';
import { rawSharedSoundBucket } from './sharedSoundStorage';
import { recordSoundLocation, ensureSoundContentSchema } from './soundContents';
import { runSoundContentBackfill, soundContentBackfillStatus, ensureSoundContentBackfillSchema } from './soundContentBackfill';
import { runSharedSoundMaintenance, sharedSoundMaintenanceProgress, sharedSoundMaintenanceStatus, startSharedSoundMaintenance } from './sharedSoundMaintenance';
import { readBoundedBody } from './bodyLimit';

/** A historical copy is storage, not a new claim to the live file's attribution. */
export async function currentSoundRecorder(env:Env) {
  await ensureSoundContentSchema(env.DB);
  await ensureSoundContentBackfillSchema(env.DB);
  const libraries=(await env.DB.prepare('SELECT id,is_system,sound_storage,active_prefix FROM libraries WHERE initializing=0').all<LibraryStorage>()).results;
  return async (file:{key:string;sha256:string;size:number;migrated:boolean})=>{
    for(const lib of libraries) {
      const prefix=libraryLivePrefix(lib);
      let path=file.key.startsWith(prefix)?file.key.slice(prefix.length):null;
      if(file.key.startsWith('extra/') && (lib.is_system || (lib.sound_storage==='sounds' && !lib.active_prefix))) path='__extra__/'+file.key.slice(6);
      if(!path || isLibraryInternalPath(path)) continue;
      const current=await env.DB.prepare(`SELECT f.id FROM library_files f JOIN libraries l ON l.id=f.library_id
        WHERE f.library_id=? AND f.path=? AND f.size=? AND l.initializing=0 AND l.active_prefix IS ?`)
        .bind(lib.id,path,file.size,lib.active_prefix??null).first<{id:number}>();
      if(!current) continue;
      await recordSoundLocation(env.DB,{key:file.key,sha256:file.sha256,size:file.size,libraryId:lib.id,path,
        ...(file.migrated?{fileId:current.id}:{})});
      const head=await env.SOUNDS.head(file.key);
      if(head) await env.DB.prepare(`INSERT INTO sound_content_backfill_files
        (file_id,object_key,sha256,next_attempt_at,failure_count,last_error,updated_at,raw_etag) VALUES(?,?,?,0,0,NULL,?,?)
        ON CONFLICT(file_id) DO UPDATE SET object_key=excluded.object_key,sha256=excluded.sha256,next_attempt_at=0,
          failure_count=0,last_error=NULL,updated_at=excluded.updated_at,raw_etag=excluded.raw_etag`)
        .bind(current.id,file.key,file.sha256,Date.now(),head.etag).run();
      break;
    }
  };
}

export async function runSoundMaintenanceAction(env:Env,action:string,limit=16,options:{summaries?:boolean}={}) {
  const rawEnv={...env,SOUNDS:rawSharedSoundBucket(env.SOUNDS)};
  if(action==='status') return options.summaries===false
    ? {physical:await sharedSoundMaintenanceProgress(env.DB)}
    : {physical:await sharedSoundMaintenanceStatus(env.DB),fingerprints:await soundContentBackfillStatus(env.DB)};
  if(action==='start') return startSharedSoundMaintenance(rawEnv);
  if(action==='step') return runSharedSoundMaintenance(rawEnv,{limit,maxMs:20_000,onIndexed:await currentSoundRecorder(rawEnv),summaries:options.summaries});
  if(action==='index') {
    await ensureSoundContentBackfillSchema(env.DB);
    if(options.summaries!==false) {
      const first=await env.DB.prepare(`SELECT MIN(f.id) AS id FROM library_files f JOIN libraries l ON l.id=f.library_id
        LEFT JOIN sound_content_backfill_files s ON s.file_id=f.id WHERE l.initializing=0 AND s.sha256 IS NULL`).first<{id:number|null}>();
      if(first?.id) await env.DB.prepare("UPDATE sound_content_backfill_job SET cursor_id=? WHERE job_key='live' AND lease_until<=?")
        .bind(first.id-1,Date.now()).run();
    }
    return runSoundContentBackfill(rawEnv,{onIndexed:file=>recordSoundLocation(env.DB,{
      key:file.key,sha256:file.sha256,size:file.size,libraryId:file.libraryId,path:file.path,...(file.legacy?{fileId:file.fileId}:{}),
    }),includeStatus:options.summaries===false?false:undefined});
  }
  throw Object.assign(new Error('维护操作不合法'),{status:422});
}

export async function apiSoundMaintenance(request:Request,env:Env):Promise<Response> {
  const auth=await requireRole(request,env,'superadmin');
  if('res' in auth) return auth.res;
  try {
    if(request.method==='GET' || request.method==='HEAD') {
      const result=await runSoundMaintenanceAction(env,'status',16,{summaries:new URL(request.url).searchParams.get('summaries')==='false'?false:undefined});
      return request.method==='HEAD'?new Response(null,{headers:{'Cache-Control':'private, no-store'}}):json(result,200,{'Cache-Control':'private, no-store'});
    }
    const body=JSON.parse(new TextDecoder().decode(await readBoundedBody(request,4096)));
    const result=await runSoundMaintenanceAction(env,body.action,Math.min(40,Math.max(1,Number(body.limit)||16)),{summaries:body.summaries===false?false:undefined});
    return json(result,200,{'Cache-Control':'private, no-store'});
  } catch(error) { return errorResponse(error,'sound content maintenance'); }
}
