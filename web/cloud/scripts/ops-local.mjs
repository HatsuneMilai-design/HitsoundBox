import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { monitor, usage } from './ops-monitor.mjs';

const cloud = fileURLToPath(new URL('../', import.meta.url));
const stateDir = path.join(process.env.LOCALAPPDATA || '.', 'HitsoundBoxOps');
const hour = 3600000;

export function inspectHistory(state, now) {
  const recent = state.runs?.filter(r=>r.at>now-75*60000) ?? [];
  if (!recent.length || !state.backupAt || now-state.backupAt>26*hour) throw Error('Missing backup or maintenance');
  if (recent.some(r=>r.errors.length)) throw Error('Maintenance failed');
}

async function maintenance({account,token}) {
  const url='https://api.cloudflare.com/client/v4/accounts/'+account+'/r2/buckets/osl-sounds/objects/ops/maintenance.json';
  const r=await fetch(url,{redirect:'error',headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(15000)});
  if(!r.ok) throw Error('No maintenance history');
  inspectHistory(await r.json(),Date.now());
}

export function session() {
  function cli(...args) {
    const out = execFileSync(process.execPath, ['wrangler-run.cjs',...args,'--json'], {
      cwd:cloud, windowsHide:true, timeout:45000, stdio:['ignore','pipe','pipe'],
    });
    return JSON.parse(out);
  }
  const {accounts} = cli('whoami');
  if (accounts?.length !== 1 || !/^[a-f0-9]{32}$/.test(accounts[0].id)) throw Error('Account ambiguous');
  const {token} = cli('auth','token');
  if (!token) throw Error('No Cloudflare session');
  return {account:accounts[0].id,token};
}

export async function save(file, value) {
  await mkdir(path.dirname(file),{recursive:true});
  const tmp=file+'.'+process.pid+'.tmp';
  await writeFile(tmp, JSON.stringify(value,null,2));
  await rename(tmp,file);
}

export async function load(file) {
  try {return JSON.parse(await readFile(file,'utf8'));}
  catch(e) {if(e.code==='ENOENT') return {}; throw e;}
}

export function notice(old, failed, at) {
  const attempts = failed ? (old?.attempts || 0)+1 : 0;
  const alert = attempts>=2 && (!old?.sent || at-old.sent>=6*hour);
  const recovered = !failed && !!old?.sent;
  return {attempts, sent:alert ? at : failed ? old?.sent : undefined, alert, recovered,at};
}

function notify(message) {
  // All text is drawn from fixed labels below. No response body or credential is forwarded.
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',
    `$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $icon=New-Object System.Windows.Forms.NotifyIcon; $icon.Icon=[Drawing.SystemIcons]::Information; $icon.Visible=$true; try {$icon.ShowBalloonTip(8000,'HitsoundBox',$env:HSB_NOTICE,[Windows.Forms.ToolTipIcon]::Info); Start-Sleep -Seconds 9} finally {$icon.Dispose()}`],
    {windowsHide:true,timeout:20000,env:{...process.env,HSB_NOTICE:message}});
}

async function check() {
  const file=path.join(stateDir,'monitor.json');
  const state=await load(file);
  const now=Date.now();
  const notices=[];
  async function run(key,title,fn) {
    let failed=false;
    try {await fn();} catch {failed=true;}
    const record=notice(state[key],failed,now);
    if(record.alert) notices.push(title+'异常，请检查');
    if(record.recovered) notices.push(title+'已恢复');
    state[key]=record;
  }
  await run('site','网站或维护心跳',()=>monitor(undefined,false));
  const due = item => !item || now-item.at>=hour-30000 || item.attempts===1;
  if(due(state.media)) {
    await run('media','音效或安装包',()=>monitor('/sounds/__stable__/normal/hitnormal.wav'));
  }
  if(due(state.usage) || due(state.maintenance)) {
    let auth;
    const current = () => auth ??= session();
    if(due(state.usage)) await run('usage','Worker 用量或 Cloudflare 授权',async()=>{
      const {account,token}=current();
      await usage(account,token,100000);
    });
    if(due(state.maintenance)) await run('maintenance','维护任务、备份或读取权限',()=>maintenance(current()));
  }
  if(notices.length) notify(notices.join('。'));
  await save(file,state);
  console.log(JSON.stringify(state));
  if(Object.values(state).some(item=>item.attempts)) process.exitCode=1;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if(process.argv[2]==='test-notice') notify('巡检通知测试，收到此消息无需处理。');
  else check().catch(()=>{console.error('Local operations failed'); process.exitCode=1;});
}
