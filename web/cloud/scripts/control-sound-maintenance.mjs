/** Private loopback operator. Batch responses never require global COUNT/JOIN summaries. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {Agent,fetch} from 'undici';

export function parseArgs(argv) {
  const args={};
  const known=new Set(['control','output','mode','require-job','step-limit','stop-file','max-files','max-bytes','max-full-checks','full-check-state']);
  for(let i=0;i<argv.length;i++) {
    const flag=argv[i];
    if(!flag.startsWith('--')||!known.has(flag.slice(2))||!argv[i+1]||argv[i+1].startsWith('--')) throw Error('Invalid maintenance argument');
    args[flag.slice(2)]=argv[++i];
  }
  args.mode??='all';
  if(!['all','inventory','index','progress','status'].includes(args.mode)) throw Error('Invalid maintenance mode');
  args.stepLimit=Number(args['step-limit']??16);
  args.maxFiles=Number(args['max-files']??0);args.maxBytes=Number(args['max-bytes']??0);
  args.maxFullChecks=args['max-full-checks']===undefined?null:Number(args['max-full-checks']);
  if(!Number.isInteger(args.stepLimit)||args.stepLimit<1||args.stepLimit>16) throw Error('Invalid bounded maintenance step limit');
  if(!Number.isSafeInteger(args.maxFiles)||args.maxFiles<0||!Number.isSafeInteger(args.maxBytes)||args.maxBytes<0) throw Error('Invalid intentional rotation budget');
  if(args.maxFullChecks!==null&&(!Number.isSafeInteger(args.maxFullChecks)||args.maxFullChecks<0)) throw Error('Invalid full-status request budget');
  if(args['full-check-state']&&(args.maxFullChecks===null||!args['require-job'])) throw Error('Persistent full-status budget requires an explicit cap and job guard');
  return args;
}

const integer=value=>Number.isSafeInteger(value)&&value>=0;
const phases=new Set(['idle','new','before','migrate','retry','after','complete']);
const fullResult=value=>value&&typeof value==='object'&&value.physical&&value.fingerprints;
function physicalProgress(value) {
  const result=value?.physical?.phase?value.physical:value;
  if(!result||typeof result!=='object'||result.summaries!==false||'totals' in result||'gc' in result||!phases.has(result.phase)||typeof result.complete!=='boolean'
    ||!(result.jobId===null||typeof result.jobId==='string'&&result.jobId.length>0)||!integer(result.leaseUntil)
    ||!integer(result.prefixPosition)||typeof result.objectCursor!=='string'
    ||result.complete!==(result.phase==='complete')) throw Error('Invalid lightweight physical progress response');
  return result;
}
function fullStatus(value) {
  if(!fullResult(value)||!value.physical.totals||!value.physical.physical
    ||typeof value.physical.complete!=='boolean'||!phases.has(value.physical.phase)||value.physical.complete!==(value.physical.phase==='complete')||typeof value.fingerprints.complete!=='boolean'
    ||!['recorded','migrated','alreadyShared','missing','pending','failed'].every(k=>integer(value.physical.totals[k]))
    ||!['registered','indexed','pending'].every(k=>integer(value.fingerprints[k]))
    ||value.fingerprints.registered!==value.fingerprints.indexed+value.fingerprints.pending
    ||value.fingerprints.complete!==(value.fingerprints.pending===0)
    ||!integer(value.physical.physical.beforeBytes)||!integer(value.physical.physical.replacedOriginalBytes)
    ||value.physical.complete&&(!integer(value.physical.physical.afterBytes)||!Number.isSafeInteger(value.physical.physical.netBytesFreed))) throw Error('Invalid complete maintenance status response');
  return value;
}
function indexProgress(value) {
  const index=value?.index;
  if(!index||!integer(index.cursor)||!integer(index.leaseUntil)||typeof index.passComplete!=='boolean'
    ||!['attempted','succeeded','failed'].every(k=>integer(index[k]))) throw Error('Invalid lightweight index response');
  return index;
}
const boundedWork=(value,key)=>integer(value?.[key])?value[key]:0;

/** Transport/runtime injection keeps all sequence tests local, without reading secrets or opening sockets. */
export async function runMaintenanceController(options,call,runtime={}) {
  const now=runtime.now??Date.now,sleep=runtime.sleep??delay,stopping=runtime.stopping??(async()=>false),log=runtime.log??(()=>{});
  const stamp=()=>new Date(now()).toISOString();
  const report={startedAt:stamp(),mode:options.mode,success:false,events:[],checks:[],requests:{progress:0,status:0,start:0,step:0,index:0},
    budget:{maxFiles:options.maxFiles??0,maxBytes:options.maxBytes??0,maxFullChecks:options.maxFullChecks??null,fullChecksUsed:0,
      physicalAttempts:0,byteSampling:'verified-full-checks-only'}};
  let light,lastFull,lastCheckAt=now(),workSinceCheck=0,actionsSinceCheck=0,initialBytes=0,indexLeaseUntil=0,indexCursor,idleBatches=0;
  const invoke=async(action,limit=16,summaries=false)=>{
    report.requests[action]++;return call(action,limit,{summaries});
  };
  function guard(value) {
    if(options['require-job']&&value.jobId!==options['require-job']) throw Error('Maintenance job changed or is missing; refusing to start a new job');
    if(light?.jobId&&value.jobId!==light.jobId) throw Error('Maintenance job changed during this run');
  }
  function emit(value) {
    if(value.verified===false&&lastFull)value.lastVerified={time:report.checks.at(-1)?.time,totals:lastFull.physical.totals,fingerprints:lastFull.fingerprints};
    report.events.push(value);log(value);
  }
  async function readProgress() {
    const previous=light?.phase,next=physicalProgress(await invoke('progress'));guard(next);light=next;report.progress=next;
    if(lastFull&&previous!==next.phase)await check('phase-transition');
    return next;
  }
  async function check(reason) {
    await reserveFullCheck('status',reason);
    const status=fullStatus(await invoke('status',16,true));guard(status.physical);
    if(light?.jobId&&status.physical.jobId!==light.jobId) throw Error('Maintenance status job changed');
    lastFull=status;lastCheckAt=now();workSinceCheck=0;actionsSinceCheck=0;report.lastVerified=status;
    report.checks.push({time:stamp(),reason,status});
    emit({time:stamp(),verified:true,phase:status.physical.phase,prefixPosition:status.physical.prefixPosition,
      totals:status.physical.totals,fingerprints:status.fingerprints,...(status.physical.complete?{physical:status.physical.physical}:{})});
    return status;
  }
  async function reserveFullCheck(kind,reason) {
    let blocked=report.budget.maxFullChecks!==null&&report.budget.fullChecksUsed>=report.budget.maxFullChecks;
    if(!blocked&&runtime.reserveFullCheck) {
      const state=await runtime.reserveFullCheck({kind,reason});report.budget.state=state;blocked=!state.allowed;
    }
    if(blocked) {
      report.fullCheckBudgetStop={time:stamp(),blockedReason:reason,priorPauseReason:report.pauseReason??null};
      emit({time:stamp(),verified:false,summaries:false,phase:light?.phase,paused:true,pauseReason:'full-check-budget',
        maxFullChecks:report.budget.maxFullChecks,fullChecksUsed:report.budget.fullChecksUsed,blockedReason:reason});
      throw Object.assign(Error('Full-status request budget exhausted'),{fullCheckBudget:true});
    }
    report.budget.fullChecksUsed++;
  }
  async function pause(reason) {
    report.paused=true;report.pauseReason=reason;
    if(lastFull&&actionsSinceCheck) await check('termination');
  }
  async function waitUntil(until) {
    if(now()<until)emit({time:stamp(),verified:false,summaries:false,phase:light.phase,waitingUntil:until});
    while(now()<until) {
      if(await stopping()) {await pause('stop-requested');return false;}
      await sleep(Math.min(5000,until-now()+1));
    }
    return true;
  }
  const completed=status=>options.mode==='inventory'?status.physical.phase==='migrate'
    :options.mode==='index'?status.fingerprints.complete
      :status.physical.complete&&status.fingerprints.complete&&status.physical.totals.pending===0&&status.physical.totals.failed===0&&status.physical.totals.missing===0;
  try {
    await readProgress();
    if(options.mode==='progress') {report.actionOnly=true;report.success=true;return report;}
    if(await stopping()) {await pause('stop-requested');return report;}
    while(light.leaseUntil>now()) {if(!await waitUntil(light.leaseUntil))return report;await readProgress();}
    if(!light.jobId) {
      if(options.mode!=='all'&&options.mode!=='inventory') throw Error('Maintenance job is missing');
      await reserveFullCheck('start','new-job-start');
      await invoke('start');await readProgress();
      if(!light.jobId) throw Error('Maintenance start did not establish a job');
    }
    await check('startup');initialBytes=lastFull.physical.physical.replacedOriginalBytes;
    if(options.mode==='status') {report.actionOnly=true;report.success=true;return report;}
    for(let attempt=0;attempt<3000;attempt++) {
      if(await stopping()) {await pause('stop-requested');break;}
      if((options.maxFiles&&report.budget.physicalAttempts>=options.maxFiles)
        ||(options.maxBytes&&lastFull.physical.physical.replacedOriginalBytes-initialBytes>=options.maxBytes)) {
        await pause('intentional-preview-rotation-budget');break;
      }
      if(completed(lastFull)&&(lastFull.physical.phase===light.phase)) break;
      if(options.mode==='inventory'&&light.phase!=='before') break;
      if(light.leaseUntil>now()) {if(!await waitUntil(light.leaseUntil))break;await readProgress();continue;}
      if(light.phase==='retry'&&lastFull.physical.totals.nextAttemptAt>now()) {
        if(!await waitUntil(lastFull.physical.totals.nextAttemptAt))break;
        await readProgress();continue;
      }
      const action=options.mode==='index'||light.complete?'index':'step';
      if(action==='index'&&indexLeaseUntil>now()&&!await waitUntil(indexLeaseUntil))break;
      const phaseBefore=light.phase,positionBefore=light.prefixPosition,cursorBefore=light.objectCursor;
      const value=await invoke(action,action==='step'&&(light.phase==='before'||light.phase==='after')?200:options.stepLimit??16);
      const next=physicalProgress(value);guard(next);light=next;report.progress=next;
      actionsSinceCheck++;
      const index=action==='index'?indexProgress(value):null;
      if(action==='step'&&!['attempted','migrated','failed','scanned'].every(k=>integer(value[k]))) throw Error('Invalid lightweight batch counters');
      const work=index??value;const attempted=boundedWork(work,'attempted'),scanned=boundedWork(work,'scanned');
      if(action==='step'&&(phaseBefore==='migrate'||phaseBefore==='retry')) report.budget.physicalAttempts+=attempted;
      workSinceCheck+=Math.max(attempted,scanned);
      if(index) indexLeaseUntil=index.leaseUntil;
      const idle=action==='index'?indexCursor===index.cursor&&!index.passComplete&&!attempted
        :!attempted&&!scanned&&phaseBefore===light.phase&&positionBefore===light.prefixPosition&&cursorBefore===light.objectCursor;
      idleBatches=idle?idleBatches+1:0;
      if(index)indexCursor=index.cursor;
      emit({time:stamp(),verified:false,summaries:false,phase:light.phase,prefixPosition:light.prefixPosition,
        objectCursor:light.objectCursor,leaseUntil:light.leaseUntil,action,batch:work,
        ...(index?{indexCursor:index.cursor,indexPassComplete:index.passComplete}:{}),
        sinceVerified:{work:workSinceCheck},physicalAttemptsSinceStart:report.budget.physicalAttempts,lastVerifiedAt:report.checks.at(-1)?.time});
      const reason=phaseBefore!==light.phase?'phase-transition':index?.passComplete?'index-pass-end'
        :workSinceCheck>=100?'100-items':now()-lastCheckAt>=120_000?'120-seconds':null;
      if(reason) {
        await check(reason);
        if(index?.passComplete&&!lastFull.fingerprints.complete) {
          report.paused=true;report.pauseReason='index-pass-incomplete';break;
        }
      }
      if(action==='step'&&idle&&!work.skipped&&light.phase==='retry') {
        await check('retry-idle');
        if(lastFull.physical.totals.pending&&lastFull.physical.totals.nextAttemptAt>now()) {
          if(!await waitUntil(lastFull.physical.totals.nextAttemptAt))break;
          await readProgress();continue;
        }
      }
      if(idle&&(!work.skipped||idleBatches>=2)&&!(index?.leaseUntil>now())&&!(light.leaseUntil>now())) {
        await pause('no-batch-progress');break;
      }
      if(attempt===2999) {report.attemptLimitReached=true;await check('attempt-limit');}
    }
    report.final=lastFull;
    report.success=!report.paused&&completed(lastFull)&&lastFull.physical.phase===light.phase;
    return report;
  } catch(error) {
    if(error.fullCheckBudget) {
      report.paused=true;report.pauseReason='full-check-budget';report.final=lastFull;report.success=false;return report;
    }
    if(error.transportError) (report.transportErrors??=[]).push(error.transportError);
    report.error=String(error.message);
    // A failed request is never replayed. One PK-only read records the outstanding lease.
    if(error.transportError?.status===503) {
      try {const recovery=physicalProgress(await invoke('progress'));guard(recovery);report.recoveryProgress=recovery;}
      catch(recoveryError) {report.recoveryError=String(recoveryError.message);}
    }
    report.success=false;return report;
  } finally {report.finishedAt=stamp();}
}

export function redactDiagnostic(value,key) {
  return (key?String(value).split(key).join('[redacted]'):String(value)).replace(/Bearer\s+\S+|\b(?:token|authorization|cookie|secret)\s*[:=]\s*\S+/gi,'[redacted]')
    .replace(/[A-Za-z0-9+_/-]{48,}/g,'[redacted-long-value]').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').slice(0,1024);
}

export function createTransport(control,key,dispatcher,fetcher=fetch) {
  return async(action,limit,{summaries=false}={})=>{
    const status=action==='status';
    let response;
    try {
      response=await fetcher(control.base+(status?'/status':'/run'),{dispatcher,method:status?'GET':'POST',
        headers:{'X-Sound-Control-Key':key,'Content-Type':'application/json'},
        ...(status?{}:{body:JSON.stringify({action,limit,summaries})}),redirect:'manual',signal:AbortSignal.timeout(90_000)});
    } catch(error) {throw Error(`Maintenance ${action}: request failed: ${redactDiagnostic(error.message,key)}`);}
    if(!response.ok) {
      const summary=redactDiagnostic(await response.text(),key);
      throw Object.assign(Error(`Maintenance ${action}: HTTP ${response.status}`),{transportError:{time:new Date().toISOString(),action,status:response.status,summary}});
    }
    const text=await response.text();
    try {const value=JSON.parse(text);if(!value||typeof value!=='object')throw Error();return value;}
    catch {throw Error(`Maintenance ${action}: invalid or empty JSON response`);}
  };
}

export function privateControlKey(control,envText,now=Date.now()) {
  const key=/^SOUND_CONTROL_KEY=(.+)$/m.exec(envText)?.[1]?.trim();
  const expires=Number(/^SOUND_CONTROL_EXPIRES=(.+)$/m.exec(envText)?.[1]?.trim());
  if(!key||key.length<64||!Number.isFinite(expires)||expires<=now||!/^https?:\/\/127\.0\.0\.1:\d+$/.test(control.base)) throw Error('Invalid or expired private loopback control configuration');
  return key;
}

/** Local, atomic, conservative reservations shared by separate operator processes. */
export function createFullCheckState({file,cap,jobId,utcDay=new Date().toISOString().slice(0,10),now=Date.now}) {
  if(!Number.isSafeInteger(cap)||cap<0||!jobId||!/^\d{4}-\d{2}-\d{2}$/.test(utcDay)) throw Error('Invalid persistent full-check scope');
  file=path.resolve(file);const lock=file+'.lock';
  return async({kind,reason})=>{
    if(new Date(now()).toISOString().slice(0,10)!==utcDay)throw Error('Full-check UTC day changed; no full request sent');
    let handle,temp,tempCreated=false;
    try {
      try {handle=await fs.open(lock,'wx',0o600);}
      catch {throw Error('Full-check state locked or unavailable; no full request sent');}
      let state,entry;
      try {
        entry=await fs.lstat(file);
      } catch(error) {
        if(error.code!=='ENOENT')throw Error('Full-check state unreadable; no full request sent');
      }
      if(!entry)state={version:1,utcDay,jobId,cap,used:0,reservations:[]};
      else {
        if(!entry.isFile()||entry.isSymbolicLink())throw Error('Invalid full-check state file');
        try {state=JSON.parse(await fs.readFile(file,'utf8'));}
        catch {throw Error('Full-check state unreadable or corrupt; no full request sent');}
      }
      if(!state||state.version!==1||state.utcDay!==utcDay||state.jobId!==jobId||state.cap!==cap||!integer(state.used)||state.used>cap
        ||!Array.isArray(state.reservations)||state.reservations.length!==state.used
        ||state.reservations.some(r=>!r||typeof r.time!=='string'||r.time.slice(0,10)!==utcDay||!Number.isFinite(Date.parse(r.time))
          ||!['status','start'].includes(r.kind)||typeof r.reason!=='string')) throw Error('Full-check state scope or counter mismatch; no full request sent');
      const result=allowed=>({allowed,stateFile:file,utcDay,jobId,cap,used:state.used});
      if(state.used>=cap)return result(false);
      state.used++;state.reservations.push({time:new Date(now()).toISOString(),kind,reason});
      temp=file+'.'+randomUUID()+'.tmp';
      const pending=await fs.open(temp,'wx',0o600);
      tempCreated=true;
      try {await pending.writeFile(JSON.stringify(state,null,2)+'\n','utf8');await pending.sync();}
      finally {await pending.close();}
      await fs.rename(temp,file);temp=undefined;tempCreated=false;
      return result(true);
    } finally {
      try {if(tempCreated&&temp)await fs.unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}
      finally {if(handle) {try {await handle.close();}finally {await fs.unlink(lock);}}}
    }
  };
}

export async function main(argv=process.argv.slice(2)) {
  const args=parseArgs(argv);
  if(!args.control) throw Error('A private control configuration path is required');
  const control=JSON.parse(await fs.readFile(args.control,'utf8'));
  const envText=await fs.readFile(control.secretsFile,'utf8');
  const key=privateControlKey(control,envText);
  const output=path.resolve(args.output??'sound-maintenance-result.json'),agent=new Agent();let stopRequested=false;
  const signal=()=>{stopRequested=true;};for(const name of ['SIGINT','SIGTERM'])process.on(name,signal);
  const stopping=async()=>{
    if(stopRequested)return true;if(!args['stop-file'])return false;
    try {await fs.access(args['stop-file']);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}
  };
  try {
    const reserveFullCheck=args['full-check-state']?createFullCheckState({file:args['full-check-state'],cap:args.maxFullChecks,jobId:args['require-job']}):undefined;
    const report=await runMaintenanceController(args,createTransport(control,key,agent),{stopping,reserveFullCheck,log:value=>console.log(JSON.stringify(value))});
    await fs.writeFile(output,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({success:report.success,complete:!report.actionOnly&&report.success,...(report.paused?{paused:true,pauseReason:report.pauseReason}:{}),
      ...(report.actionOnly?{actionOnly:true,progress:report.progress}:{}),physical:report.final?.physical.physical,fingerprints:report.final?.fingerprints,requests:report.requests,output}));
    if(report.error)console.error(report.error);if(!report.success&&!report.paused)process.exitCode=1;
  } finally {for(const name of ['SIGINT','SIGTERM'])process.off(name,signal);await agent.close();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main().catch(error=>{console.error(String(error.message));process.exitCode=1;});
}
