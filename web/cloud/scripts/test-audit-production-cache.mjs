import assert from 'node:assert/strict';
import test from 'node:test';
import { auditZoneRules, checkResponse, rulesForReview } from './audit-production-cache.mjs';

test('private revalidation and private missing objects pass without shared-cache hits', () => {
  for (const [status, policy] of [[200, 'private, no-cache'], [206, 'private, no-cache'], [304, 'private, no-cache'], [404, 'no-store']]) {
    checkResponse(new Response(null, { status, headers: { 'cache-control': policy, 'cf-cache-status': 'DYNAMIC' } }), status);
  }
});
test('stale hits, cache eligibility, positive age, unsafe policy and wrong status fail', () => {
  for (const headers of [{ 'cf-cache-status': 'HIT' }, { 'cf-cache-status': 'MISS' }, { age: '20' },
    { 'cache-control': 'private' }, { 'cache-control': 'public, no-store' }, { 'cache-control': 'no-cache, s-maxage=30' }]) {
    assert.throws(() => checkResponse(new Response(null, { headers: { 'cache-control': 'private, no-cache', ...headers } }), 200));
  }
  assert.throws(() => checkResponse(new Response(null, { status: 200 }), 404));
  assert.throws(() => checkResponse(new Response(null, { status: 404, headers: { 'cache-control': 'private, no-cache' } }), 404));
  assert.throws(() => checkResponse(new Response(null, { headers: { 'cache-control': 'no-store', 'cdn-cache-control': 'public' } }), 200));
});

const zone = 'abc';
const requestPath = 'zones/abc/rulesets/phases/http_request_cache_settings/entrypoint';
const responsePath = 'zones/abc/rulesets/phases/http_response_cache_settings/entrypoint';
const pagePath = 'zones/abc/pagerules?status=active';
const entry = (phase,rules) => ({result:{kind:'zone',phase,rules}});
function reader(replies) {
  return async path => {
    assert.ok(Object.hasOwn(replies,path), 'unexpected request '+path);
    if (replies[path] instanceof Error) throw replies[path];
    return replies[path];
  };
}

test('reads both phase entrypoints and one complete list of active legacy rules even above 50 entries', async () => {
  const rules = Array.from({length:55}, (_,i)=>({id:'r'+i,status:'active',actions:[{id:'cache_level',value:'bypass'}]}));
  const replies = {
    [requestPath]: entry('http_request_cache_settings',[]),
    [responsePath]: entry('http_response_cache_settings',[{id:'disabled',enabled:false}]),
    [pagePath]: {result:rules},
  };
  assert.match(await auditZoneRules(reader(replies),zone),/Cache Response Rules/);
  replies[responsePath].result.rules.push({id:'remove-private', action:'set_cache_control', action_parameters:{private:{operation:'remove'}}});
  rules[52].actions.push({id:'future_action'});
  await assert.rejects(auditZoneRules(reader(replies),zone),/Cache Response Rule remove-private.*Page Rule r52/);
});

test('confirms absent phases using successful empty version lists and surfaces each permission failure', async () => {
  const missing = Object.assign(new Error('not found'),{status:404});
  const denied = Object.assign(new Error('HTTP 403'),{status:403});
  const replies = {
    [requestPath]:missing, [requestPath+'/versions']:{result:[]},
    [responsePath]:missing, [responsePath+'/versions']:{result:[]}, [pagePath]:{result:[]},
  };
  assert.match(await auditZoneRules(reader(replies),zone),/Reviewed/);
  replies[requestPath+'/versions'] = {result:[{version:'1'}]};
  replies[responsePath] = denied;
  replies[pagePath] = denied;
  await assert.rejects(auditZoneRules(reader(replies),zone),/Cache Rules: Could not confirm.*Cache Response Rules: HTTP 403.*Page Rules: HTTP 403/);
});

test('rejects incomplete API results and unexpected entrypoint scope', async () => {
  const replies = {
    [requestPath]: entry('http_request_cache_settings',[]),
    [responsePath]: entry('http_request_cache_settings',[]),
    [pagePath]: {result:[],result_info:{total_count:17}},
  };
  await assert.rejects(auditZoneRules(reader(replies),zone),/Invalid phase entrypoint.*Incomplete active Page Rules/);
});
test('unrecognized cache settings and cache TTLs stay visible for human review', () => {
  assert.deepEqual(rulesForReview([
    { id: 'safe', action: 'set_cache_settings', action_parameters: { cache: false } },
    { id: 'disabled', enabled: false }, { id: 'mixed', action: 'set_cache_settings', action_parameters: { cache: false, browser_ttl: {} } },
    { id: 'custom', action: 'execute' },
  ], [{ id: 'ttl', status: 'active', actions: [{ id: 'edge_cache_ttl', value: 300 }] },
    { id: 'safe2', status: 'active', actions: [{ id: 'cache_level', value: 'bypass' }] }]).map(r => r.id), ['mixed', 'custom', 'ttl']);
});
