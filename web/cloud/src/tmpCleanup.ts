import type { Env } from './env';
import { queryOne } from './db';
import { cleanupExpiredMultipartSessions } from './multipartUploadSessions';
import { MaintenanceState } from './maintenanceCache';
import { cleanupExpiredScanSessions, cleanupExpiredPersistentWrites } from './scanUploadSessions';
import { cleanupCoverTrash } from './coverCleanup';

export const TMP_TTL_MS = 60 * 60 * 1000;
const PREFIXES = ['tmp-meta/', 'tmp-zip/', 'tmp-mp/'] as const;
const PAGE_SIZE = 100;
const MAX_PAGES = 3;
const COOLDOWN_MS = 60_000;
export interface TmpCleanupResult { done: boolean; scanned: number; deleted: number; errors: number }
interface Sweep {
  cutoff: number; phase: number; cursor?: string; queue: R2Object[]; nextCursor?: string; truncated: boolean;
  directory?: { key: string; prefix: string; etag: string; cursor?: string; freshChildren: boolean };
}
const RUN_LEASE_MS = 60_000;
const sweeps = new MaintenanceState(() => ({
  sweep: undefined as Sweep | undefined,
  runningUntil: 0,
  finishedAt: 0,
}));

/** 每次最多三页；未完成扫描在同一环境接续，失败保留位置与清单。冷启动可安全从头扫，不跨请求共享在途 Promise。 */
export async function cleanTmp(env: Env, maxAgeMs = TMP_TTL_MS, options: { force?: boolean } = {}): Promise<TmpCleanupResult> {
  const state = sweeps.get(env);
  const now = Date.now();
  if (state.runningUntil > now) {
    return { done: false, scanned: 0, deleted: 0, errors: 0 };
  }
  if (!state.sweep && !options.force && state.finishedAt && now - state.finishedAt < COOLDOWN_MS) {
    return { done: true, scanned: 0, deleted: 0, errors: 0 };
  }
  state.sweep ??= { cutoff: now - maxAgeMs, phase: 0, queue: [], truncated: true };
  state.runningUntil = now + RUN_LEASE_MS;
  try {
    const result = await runSweep(env, state.sweep);
    if (result.done) { state.sweep = undefined; state.finishedAt = Date.now(); }
    return result;
  } finally {
    state.runningUntil = 0;
  }
}

async function runSweep(env: Env, sweep: Sweep): Promise<TmpCleanupResult> {
  const result: TmpCleanupResult = { done: false, scanned: 0, deleted: 0, errors: 0 };
  let pages = MAX_PAGES;
  try {
    // 此 helper 已按20个任务封顶；R2失败会保留原预留，不由下面的对象清理代替它。
    await cleanupExpiredMultipartSessions(env);
    await cleanupExpiredScanSessions(env);
    await cleanupExpiredPersistentWrites(env);
    try {
      const covers = await cleanupCoverTrash(env);
      result.deleted += covers.deleted;
      result.errors += covers.errors;
    } catch (err) {
      // 封面重试账本是旁路清理，任何失败都不能中断 tmp 主流程。
      result.errors++;
      console.error('[cover] bounded cover trash cleanup failed', err);
    }
    while (sweep.phase < PREFIXES.length) {
      const directory = sweep.directory;
      if (directory) {
        if (!pages) break;
        pages--;
        const page = await env.SOUNDS.list({ prefix: directory.prefix, cursor: directory.cursor, limit: PAGE_SIZE });
        result.scanned += page.objects.length;
        const current = await env.SOUNDS.head(directory.key);
        if (!current || current.httpEtag !== directory.etag) { sweep.directory = undefined; continue; }
        const stale = page.objects.filter(o => o.uploaded.getTime() < sweep.cutoff).map(o => o.key);
        directory.freshChildren ||= stale.length !== page.objects.length;
        if (stale.length) { await env.SOUNDS.delete(stale); result.deleted += stale.length; }
        if (page.truncated) { directory.cursor = page.cursor; continue; }
        if (!directory.freshChildren) { await env.SOUNDS.delete(directory.key); result.deleted++; }
        sweep.directory = undefined;
        sweep.queue.shift();
        if (!sweep.queue.length) sweep.cursor = sweep.nextCursor;
        continue;
      }
      if (!sweep.queue.length) {
        if (!sweep.truncated) {
          sweep.phase++; sweep.cursor = undefined; sweep.truncated = true;
          continue;
        }
        if (!pages) break;
        pages--;
        const page = await env.SOUNDS.list({ prefix: PREFIXES[sweep.phase], cursor: sweep.cursor, limit: PAGE_SIZE });
        sweep.queue = page.objects;
        sweep.nextCursor = page.truncated ? page.cursor : undefined;
        sweep.truncated = page.truncated;
        result.scanned += page.objects.length;
        if (!sweep.queue.length) { sweep.cursor = sweep.nextCursor; continue; }
      }
      const object = sweep.queue[0];
      if (object.uploaded.getTime() >= sweep.cutoff) { sweep.queue.shift(); }
      else if (sweep.phase === 0) {
        const id = object.key.slice('tmp-meta/'.length, -'.json'.length);
        const scan = await queryOne(env.DB,'SELECT upload_id FROM scan_upload_sessions WHERE upload_id=?',[id]);
        if (scan) { sweep.queue.shift(); if (!sweep.queue.length) sweep.cursor=sweep.nextCursor; continue; }
        const manifest = await env.SOUNDS.get(object.key);
        if (!manifest || manifest.uploaded.getTime() >= sweep.cutoff) { sweep.queue.shift(); }
        else {
          let createdAt = manifest.uploaded.getTime();
          try { const value = Number((await manifest.json<{ createdAt?: number }>())?.createdAt); if (Number.isFinite(value) && value > 0) createdAt = value; }
          catch { /* 损坏的清单也必须已存满一小时，才能进入回收。 */ }
          if (createdAt >= sweep.cutoff) sweep.queue.shift();
          else {
            const id = object.key.slice('tmp-meta/'.length, -'.json'.length);
            if (/^[0-9a-f-]{36}$/i.test(id)) {
              sweep.directory = { key: object.key, prefix: `tmp/${id}/`, etag: manifest.httpEtag, freshChildren: false };
            } else { await env.SOUNDS.delete(object.key); result.deleted++; sweep.queue.shift(); }
          }
        }
      } else {
        // 尚有分片账本记录的对象，无论年龄都只能由带CAS与预留释放的helper回收。
        const reserved = sweep.phase === 2
          ? await queryOne(env.DB, 'SELECT key FROM multipart_upload_sessions WHERE key = ?', [object.key])
          : await queryOne(env.DB,'SELECT upload_id FROM scan_upload_sessions WHERE raw_key=?',[object.key]);
        if (!reserved) { await env.SOUNDS.delete(object.key); result.deleted++; }
        sweep.queue.shift();
      }
      if (!sweep.queue.length && !sweep.directory) sweep.cursor = sweep.nextCursor;
    }
  } catch (err) {
    result.errors++;
    console.error('[uploads] bounded tmp cleanup failed', err);
  }
  result.done = sweep.phase >= PREFIXES.length;
  return result;
}
