import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monitor, usage } from './ops-monitor.mjs';
import { notice, inspectHistory } from './ops-local.mjs';

test('maintenance alerts on missing or stale backups and recent failures',()=>{
  const now=Date.now();
  const runs=[{at:now,errors:[]}];
  inspectHistory({runs,backupAt:now},now);
  assert.throws(()=>inspectHistory({runs},now));
  assert.throws(()=>inspectHistory({runs,backupAt:now-27*3600000},now));
  runs[0].errors.push('audio');
  assert.throws(()=>inspectHistory({runs,backupAt:now},now));
});

test('only repeated failures notify, then one recovery',()=>{
  const first=notice(undefined,true,1000);
  assert.equal(first.alert,false);
  const second=notice(first,true,301000);
  assert.equal(second.alert,true);
  const third=notice(second,true,601000);
  assert.equal(third.alert,false);
  const healthy=notice(third,false,901000);
  assert.equal(healthy.recovered,true);
  assert.equal(notice(healthy,false,1201000).recovered,false);
});

test('public probes require actual audio and installer bytes',async t=>{
  let bad = false;
  const mock = t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url.origin,'https://hitsoundbox.com');
    if(url.pathname==='/') return new Response('<div id="root"></div>');
    if(url.pathname.startsWith('/api/health')) return Response.json({ok:true});
    if(url.pathname==='/api/desktop/latest') return Response.json({downloadUrl:'/api/desktop/download/v1/setup.exe'});
    assert.equal(options.headers.Range,'bytes=0-31');
    return new Response('bytes',{status:206,headers:{'Content-Type':bad?'text/html':'application/octet-stream'}});
  });
  await monitor('/sounds/test.wav');
  assert.equal(mock.mock.callCount(),6);
  await monitor(undefined,false);
  assert.equal(mock.mock.callCount(),9);
  bad=true;
  await assert.rejects(monitor('/sounds/test.wav'));
  await assert.rejects(monitor('https://elsewhere.invalid'));
});

test('worker budget and error alerts fail on missing data',async t=>{
  let sum={requests:79,errors:0};
  t.mock.method(globalThis,'fetch',async()=>Response.json({
    data:{viewer:{accounts:[{workersInvocationsAdaptive:[{sum}]}]}},
  }));
  const run=()=>usage('account','token',100);
  await run();
  sum.requests=80;
  await assert.rejects(run(),/budget/);
  sum={requests:50,errors:5};
  await assert.rejects(run(),/errors/);
  sum=null;
  await assert.rejects(run(),/Missing metrics/);
});
