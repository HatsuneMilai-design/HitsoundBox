import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const origin = 'https://hitsoundbox.com';
async function probe(path, range=false) {
  const url = new URL(path, origin);
  assert.equal(url.origin, origin);
  const res = await fetch(url, { signal:AbortSignal.timeout(12000), redirect:'error',
    headers:range ? {Range:'bytes=0-31'} : {} });
  assert.ok(res.ok, 'HTTP '+res.status);
  return res;
}

export async function monitor(audioPath, deep=true) {
  const home = await probe('/');
  assert.match(await home.text(), /id=["']root["']/);
  for (const path of ['/api/health','/api/health/ready']) {
    assert.equal((await (await probe(path)).json()).ok, true);
  }
  if (!deep) return;
  const release = await (await probe('/api/desktop/latest')).json();
  assert.match(release.downloadUrl, /^\/api\/desktop\//);
  assert.match(audioPath, /^\/(sounds|sounds-extra|community)\//);
  for (const path of [audioPath,release.downloadUrl]) {
    const res = await probe(path,true);
    const reader = res.body.getReader();
    try {
      assert.doesNotMatch(res.headers.get('content-type') || '', /html|json/i);
      assert.ok((await reader.read()).value?.length);
    } finally { await reader.cancel(); }
  }
}

export async function usage(account, token, budget, now=new Date()) {
  assert.ok(account && token && Number(budget)>0,'Missing analytics configuration');
  const since = now.toISOString().slice(0,10)+'T00:00:00Z';
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({
      query:`query($account:String!, $since:Time!, $until:Time!) {
        viewer { accounts(filter:{accountTag:$account}) {
          workersInvocationsAdaptive(limit:1, filter:{scriptName:"osu-sound-library", datetime_geq:$since, datetime_leq:$until}) {
            sum { requests errors }
          }
        }}
      }`, variables:{account,since,until:now.toISOString()},
    }),
  });
  const result = await res.json();
  assert.ok(res.ok && !result.errors?.length,'Cloudflare analytics unavailable');
  const sum = result.data.viewer.accounts[0].workersInvocationsAdaptive[0]?.sum;
  assert.ok(Number.isFinite(sum?.requests) && Number.isFinite(sum?.errors),'Missing metrics');
  console.log('UTC day requests:',sum.requests,'errors:',sum.errors);
  assert.ok(sum.requests < Number(budget)*.8,'Worker request budget >= 80%');
  assert.ok(sum.errors < 5 || sum.errors < sum.requests*.01,'Worker errors >= 1%');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  if (process.argv[2] === 'usage') await usage(env.CLOUDFLARE_ACCOUNT_ID,env.ANALYTICS_TOKEN,env.WORKER_BUDGET);
  else await monitor(env.OPS_AUDIO_PATH ?? '/sounds/__stable__/normal/hitnormal.wav', process.argv[2] !== 'quick');
}
