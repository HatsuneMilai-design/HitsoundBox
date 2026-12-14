import { createBackup } from './adminOps';
import type { Env } from './env';
import { json, requireRole } from './guards';
import { libraryFileKey } from './libraryStorage';

const STATE = 'ops/maintenance.json';
const HOUR = 3600000;
const noCache = { 'Cache-Control': 'private, no-store' };
type Sample = { checked: number; invalid: number[]; cursor: number };
type Run = { at: number; errors: string[]; sample: Sample; sessions: number };
type History = {
  runs: Run[];
  backupAt?: number;
  report?: { at: number; runs: number; failed: number; checked: number; invalid: number; sessions: number };
  notifiedAt?: number;
};

export function localTime(ms: number) {
  const iso = new Date(ms + 8 * HOUR).toISOString();
  return { day: iso.slice(0,10), hour: Number(iso.slice(11,13)) };
}

async function history(env: Env): Promise<History> {
  const obj = await env.SOUNDS.get(STATE);
  return obj ? obj.json<History>() : { runs: [] };
}

// Walk the primary key without OFFSET or a random full table sort.
export async function inspectAudio(env: Env, cursor: number, limit = 6): Promise<Sample> {
  const { results } = await env.DB.prepare(
    'SELECT f.id fileId,f.path,f.size,l.id,l.sound_storage,l.active_prefix,l.is_system FROM library_files f JOIN libraries l ON f.library_id=l.id WHERE f.id>? ORDER BY f.id LIMIT ?'
  ).bind(cursor, limit).all<{fileId:number; path:string; size:number|null; id:number}>();
  const invalid: number[] = [];
  for (const row of results) {
    try {
      const file = await env.SOUNDS.head(libraryFileKey(row,row.path));
      if (!file || !file.size || (row.size != null && row.size > 0 && row.size !== file.size)) invalid.push(row.fileId);
    } catch { invalid.push(row.fileId); }
  }
  return { checked: results.length, invalid, cursor: results.length < limit ? 0 : results[results.length-1].fileId };
}

export async function readiness(env: Env) {
  try {
    const [row, obj] = await Promise.all([
      env.DB.prepare('SELECT id FROM library_files LIMIT 1').first(),
      env.SOUNDS.head(STATE),
    ]);
    const ok = !!row && !!obj && Date.now() - obj.uploaded.getTime() < 45 * 60000;
    return json({ ok }, ok ? 200 : 503, noCache);
  } catch { return json({ ok:false },503,noCache); }
}

export function summarize(runs: Run[], at: number) {
  const recent = runs.filter(r => r.at > at - 24*HOUR && r.at <= at);
  return {
    at, runs: recent.length, failed: recent.filter(r => r.errors.length).length,
    checked: recent.reduce((s,r) => s+r.sample.checked,0),
    invalid: recent.reduce((s,r) => s+r.sample.invalid.length,0),
    sessions: recent.reduce((s,r) => s+r.sessions,0),
  };
}

export async function recordMaintenance(env: Env, at: number, errors: string[], sessions: number) {
  const state = await history(env);
  if (state.runs[0]?.at >= at) return;
  const { day, hour } = localTime(at);
  const today = (time?:number) => time && localTime(time).day === day;
  if (hour >= 3 && !today(state.backupAt)) {
    try {
      await createBackup(env);
      state.backupAt = at;
    } catch (err) {
      errors.push('backup');
      console.error('[scheduled] metadata backup failed', err);
    }
  }
  let sample:Sample = { cursor:state.runs[0]?.sample.cursor ?? 0, checked:0, invalid:[] };
  try {
    sample = await inspectAudio(env, sample.cursor);
    if (sample.invalid.length) errors.push('audio');
  } catch { errors.push('inspection'); }
  state.runs = [{ at, errors, sample, sessions }, ...state.runs].slice(0, 100);
  const daily = hour >= 9 && !today(state.report?.at);
  if (daily) state.report = summarize(state.runs, at);
  if (env.OPS_WEBHOOK && (daily || (errors.length && at-(state.notifiedAt ?? 0) >= HOUR))) {
    try {
      if (new URL(env.OPS_WEBHOOK).protocol !== 'https:') throw Error();
      const res = await fetch(env.OPS_WEBHOOK, {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(5000),
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ service:'HitsoundBox', at, errors, report:daily ? state.report : undefined }),
      });
      if (!res.ok) throw Error();
      state.notifiedAt = at;
    } catch { errors.push('webhook'); }
  }
  await env.SOUNDS.put(STATE, JSON.stringify(state));
}

export async function apiOperations(request: Request, env: Env) {
  const auth = await requireRole(request,env,'superadmin');
  if ('res' in auth) return auth.res;
  const state = await history(env);
  if (request.method === 'POST') {
    return json(await inspectAudio(env,state.runs[0]?.sample.cursor ?? 0),200,noCache);
  }
  const archive = env.OPS_VAULT ? await env.OPS_VAULT.get('reports/latest.json') : null;
  return json({
    ...state, runs:state.runs.slice(0,12), webhook:!!env.OPS_WEBHOOK,
    vault:!!env.OPS_VAULT, archive:archive ? await archive.json() : null,
  },200,noCache);
}
