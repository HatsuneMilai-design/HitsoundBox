import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const host = 'hitsoundbox.com';
const phases = {
  'Cache Rules': 'http_request_cache_settings',
  'Cache Response Rules': 'http_response_cache_settings',
};
const unrelatedPageActions = new Set(['always_use_https', 'automatic_https_rewrites', 'email_obfuscation',
  'browser_check', 'security_level', 'waf']);

// Only classify configurations we can prove. Never try to interpret custom Rules expressions.
export function rulesForReview(cacheRules, pageRules, responseRules = []) {
  const review = [];
  for (const r of cacheRules) {
    if (r.enabled === false) continue;
    if (r.action === 'set_cache_settings' && r.action_parameters?.cache === false &&
        Object.keys(r.action_parameters).length === 1) continue;
    review.push({ type: 'Cache Rule', id: r.id });
  }
  for (const r of responseRules) {
    if (r.enabled !== false) review.push({ type: 'Cache Response Rule', id: r.id });
  }
  for (const r of pageRules) {
    if (r.status === 'disabled') continue;
    if (!r.actions?.length || !Array.isArray(r.actions) || r.actions.some(a =>
      !unrelatedPageActions.has(a?.id) && !(a?.id === 'cache_level' && a.value === 'bypass'))) {
      review.push({ type: 'Page Rule', id: r.id });
    }
  }
  return review;
}

export function checkResponse(res, status) {
  if (res.status !== status) throw new Error(`Expected HTTP ${status}, got ${res.status}`);
  for (const name of ['cache-control', 'cdn-cache-control', 'cloudflare-cdn-cache-control']) {
    if (name !== 'cache-control' && !res.headers.has(name)) continue;
    const cc = (res.headers.get(name) || '').toLowerCase().split(',').map(s => s.trim());
    if (cc.includes('public') || cc.some(t => /^s-maxage\s*=/.test(t)) ||
        !(cc.includes('no-store') || (status !== 404 && cc.includes('private') && cc.includes('no-cache')))) {
      throw new Error('Unsafe ' + name + ' on media response');
    }
  }
  const cache = (res.headers.get('cf-cache-status') || '').toUpperCase();
  if (!['', 'BYPASS', 'DYNAMIC', 'NONE'].includes(cache) ||
      (res.headers.has('age') && !/^0+$/.test(res.headers.get('age')))) {
    throw new Error(`Unexpected shared-cache status: ${cache}`);
  }
}

async function request(url, headers = {}) {
  return fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(25000) });
}
async function probe() {
  const read = async (path, status, headers = {}) => {
    const res = await request(`https://${host}${path}`, headers);
    try {
      checkResponse(res, status);
      if (status === 206) {
        let bytes = 0;
        for await (const chunk of res.body) {
          bytes += chunk.byteLength;
          if (bytes > 1) throw new Error('Range returned more than one byte');
        }
        if (bytes !== 1) throw new Error('Range did not return one byte');
      }
      return res.headers;
    }
    finally { await res.body?.cancel(); }
  };
  const audio = '/sounds/hitsounding_starter_pack/kick_b.wav';
  const etag = (await read(audio, 200)).get('etag');
  if (!etag) throw new Error('Reference audio lacks ETag');
  await read(audio, 304, { 'If-None-Match': etag });
  const range = await read(audio, 206, { Range: 'bytes=0-0' });
  if (!/^bytes 0-0\/[1-9]\d*$/.test(range.get('content-range') || '')) throw new Error('Invalid Content-Range');
  const missing = '/sounds-extra/__release_cache_probe_unregistered__.wav';
  await read(missing, 404);
  await read(missing, 404, { 'If-None-Match': etag });
  return '5 public, conditional, range and missing-object requests passed';
}

export async function auditZoneRules(get, zoneId) {
  const base = 'zones/' + zoneId + '/';
  async function forPhase(phase) {
    const path = base + 'rulesets/phases/' + phase + '/entrypoint';
    try {
      const entry = (await get(path)).result;
      if (entry?.phase !== phase || entry.kind !== 'zone' || !Array.isArray(entry.rules)) {
        throw new Error('Invalid phase entrypoint');
      }
      return entry.rules;
    } catch (error) {
      if (error.status !== 404) throw error;
      // A missing phase is documented to return a successful, empty versions list. A failed
      // lookup alone cannot distinguish a missing entrypoint from insufficient visibility.
      const versions = await get(path + '/versions');
      if (!Array.isArray(versions.result) || versions.result.length || versions.result_info?.cursors?.after) {
        throw new Error('Could not confirm the missing phase entrypoint');
      }
      return [];
    }
  }
  async function pageRules() {
    // The Page Rules API returns the entire list. Only status, match, order and direction
    // are supported query parameters. The rulesets cursor API does not apply here.
    const data = await get(base + 'pagerules?status=active');
    if (!Array.isArray(data.result) || data.result_info?.cursors?.after || data.result_info?.total_pages > 1 ||
        data.result_info?.total_count > data.result.length) throw new Error('Incomplete active Page Rules list');
    return data.result;
  }
  const checks = Object.entries(phases).map(([label, phase]) => [label, forPhase(phase)]);
  checks.push(['Page Rules', pageRules()]);
  const lists = await Promise.allSettled(checks.map(([, run]) => run));
  const errors = lists.flatMap((r, i) => r.status === 'rejected' ? [checks[i][0] + ': ' + r.reason.message] : []);
  if (errors.length) throw new Error(errors.join(', '));
  const [requests, responses, legacy] = lists.map(r => r.value);
  const review = rulesForReview(requests, legacy, responses);
  if (review.length) throw new Error('Review scope and order of ' + review.map(r => r.type + ' ' + r.id).join(', '));
  return 'Reviewed zone Cache Rules, Cache Response Rules and active Page Rules';
}

async function rules() {
  const runner = fileURLToPath(new URL('../wrangler-run.cjs', import.meta.url));
  const token = process.env.CLOUDFLARE_API_TOKEN || JSON.parse(execFileSync(process.execPath,
    [runner, 'auth', 'token', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).token;
  if (!token) throw new Error('A scoped read-only token is required');
  async function get(path) {
    const res = await request('https://api.cloudflare.com/client/v4/' + path, { Authorization: 'Bearer ' + token });
    if (!res.ok) {
      await res.body?.cancel();
      throw Object.assign(new Error(`Cloudflare API HTTP ${res.status}`), {status: res.status});
    }
    const data = await res.json();
    if (data.success !== true) throw new Error('Cloudflare did not confirm success');
    return data;
  }
  const zones = (await get('zones?name=' + host)).result;
  if (zones?.length !== 1 || zones[0].name !== host || !/^[0-9a-f]{32}$/.test(zones[0].id)) throw new Error('Could not identify the exact zone');
  return auditZoneRules(get, zones[0].id);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = {};
  const checks = process.argv.includes('--probe-only') ? { probe } : { probe, rules };
  for (const [name, run] of Object.entries(checks)) {
    try { report[name] = { ok: true, result: await run() }; }
    catch (err) { report[name] = { ok: false, error: err.message }; process.exitCode = 1; }
  }
  console.log(JSON.stringify(report, null, 2));
}
