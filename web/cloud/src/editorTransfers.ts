/** 已云存版本的七天只读快照。只持有发送者 blob 引用，不复制 R2，不自动保存到收件人云端。 */
import type { Env } from './env';
import { json, requireAuth, requireWriter, errorResponse } from './guards';
import { ensureEditorSchema } from './editorSaves';
import {
  withEditorAccountLock, editorBlobObjectKey, editorBlobDeletionStatement,
  finishEditorBlobDeletions, type EditorBlobDeletion,
} from './editorBlobReservations';
import { ensureSchemaOnce } from './schemaOnce';
import { registeredEditorBlobSizes, validateStoredEditorManifest } from './editorManifestValidation';

export const EDITOR_TRANSFER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const EDITOR_TRANSFER_MAX_SENT = 20;
export const EDITOR_TRANSFER_MAX_INBOX = 100;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const active = "status IN ('pending','accepted')";
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const notFound = () => json({ error: '接收记录不存在' }, 404);
type Status = 'pending' | 'accepted' | 'completed' | 'rejected' | 'expired';
interface TransferRow {
  id: string; sender_id: number; recipient_id: number; recipient_osu_id: number; sender_osu_id: number;
  sender_username: string; sender_avatar: string; source_save_id: string; file_key: string;
  name: string; manifest: string; blobs: string; size: number; created_at: number;
  expires_at: number; status: Status; settled_at: number | null;
}
const summary = (r: TransferRow) => ({ id: r.id, name: r.name, size: r.size,
  createdAt: r.created_at, expiresAt: r.expires_at, status: r.status,
  sender: { osuId: r.sender_osu_id, username: r.sender_username, avatar: r.sender_avatar } });
const saveDetail = (r: TransferRow) => ({ id: r.id, fileKey: r.file_key, name: r.name,
  size: r.size, createdAt: r.created_at, manifest: r.manifest, blobs: JSON.parse(r.blobs) as string[] });
const privateJson = (body: unknown, status = 200) => json(body, status, { 'Cache-Control': 'private, no-store' });

async function smallBody(request: Request): Promise<Record<string, unknown> | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 4096) { await reader.cancel(); throw fail(413, '请求内容过大'); }
      parts.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  try { const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

/** GET recipients?q：只查本站注册玩家。数字按 osu ID，名字精确优先、前缀候选。 */
export async function apiEditorRecipients(request: Request, env: Env): Promise<Response> {
  const a = await requireWriter(request, env); if ('res' in a) return a.res;
  const q = (new URL(request.url).searchParams.get('q') ?? '').trim();
  if (!q) return privateJson({ users: [] });
  // eslint-disable-next-line no-control-regex
  if (q.length > 100 || /[\u0000-\u001f\u007f]/.test(q)) return json({ error: '玩家 ID 或名字不合法' }, 400);
  await ensureSchemaOnce(env.DB, 'editor_recipients', 1, ['CREATE INDEX IF NOT EXISTS idx_editor_recipients_name ON users(username COLLATE NOCASE)']);
  const eligible = "osu_id IS NOT NULL AND osu_id > 0 AND id != ? AND COALESCE(is_system_user,0)=0 AND COALESCE(status,'normal') NOT IN ('suspended','banned')";
  let rows;
  if (/^\d+$/.test(q)) {
    const osuId = Number(q); if (!Number.isSafeInteger(osuId) || osuId < 1) return privateJson({ users: [] });
    rows = await env.DB.prepare(`SELECT osu_id,username,avatar FROM users WHERE osu_id=? AND ${eligible} LIMIT 1`).bind(osuId,a.user.id).all<{osu_id:number;username:string;avatar:string|null}>();
  } else {
    const prefix = q.replace(/[\\%_]/g, '\\$&') + '%';
    // Keep the indexed prefix plan where possible. D1 limits LIKE patterns to 50 bytes.
    const short = new TextEncoder().encode(prefix).length <= 50;
    const match = short ? "username LIKE ? ESCAPE '\\' COLLATE NOCASE" : 'instr(lower(username), lower(?)) = 1';
    rows = await env.DB.prepare(`SELECT osu_id,username,avatar FROM users WHERE ${match} AND ${eligible}
      ORDER BY CASE WHEN username=? COLLATE NOCASE THEN 0 ELSE 1 END,username COLLATE NOCASE,osu_id LIMIT 10`)
      .bind(short ? prefix : q,a.user.id,q).all<{osu_id:number;username:string;avatar:string|null}>();
  }
  return privateJson({ users: rows.results.map(r => ({ osuId:r.osu_id,username:r.username,avatar:r.avatar ?? '' })) });
}

/** POST transfers {saveId,recipientOsuId}：快照与 pin 同一事务发布。 */
export async function apiEditorTransferCreate(request: Request, env: Env): Promise<Response> {
  const a = await requireWriter(request, env); if ('res' in a) return a.res;
  try {
    const body = await smallBody(request);
    if (typeof body?.saveId !== 'string' || !ID_RE.test(body.saveId) ||
      typeof body.recipientOsuId !== 'number' || !Number.isSafeInteger(body.recipientOsuId) || body.recipientOsuId < 1) {
      return json({ error: '参数不合法' }, 400);
    }
    await ensureEditorSchema(env.DB);
    return await withTransferLock(env,a.user.id,async(check,token,settle) => {
      const source = await env.DB.prepare('SELECT * FROM editor_saves WHERE id=? AND user_id=?')
        .bind(body.saveId,a.user.id).first<{id:string;file_key:string;name:string;manifest:string;blobs:string;size:number}>();
      if (!source) return json({ error: '云端版本不存在' },404);
      const recipient = await env.DB.prepare("SELECT id FROM users WHERE osu_id=? AND id!=? AND COALESCE(is_system_user,0)=0 AND COALESCE(status,'normal') NOT IN ('suspended','banned')")
        .bind(body.recipientOsuId,a.user.id).first<{id:number}>();
      if (!recipient) return json({ error: '没有找到可接收的本站玩家' },404);
      const blobs: unknown = JSON.parse(source.blobs);
      if (!Array.isArray(blobs) || blobs.length > 1000 || !blobs.every(sha => typeof sha === 'string' && SHA_RE.test(sha)) || !blobs.includes(source.manifest)) {
        return json({ error: '云端版本文件列表不合法，请重新保存' },400);
      }
      const sizes = await registeredEditorBlobSizes(env.DB, a.user.id, blobs);
      if (sizes.size !== new Set(blobs).size) return json({ error: '云端版本文件不完整，请重新保存' },400);
      await validateStoredEditorManifest(env, a.user.id, source.manifest, sizes, 'existing');
      const old = await env.DB.prepare(`SELECT * FROM editor_transfers WHERE sender_id=? AND recipient_id=? AND manifest=? AND ${active}`)
        .bind(a.user.id,recipient.id,source.manifest).first<TransferRow>();
      if (old && old.expires_at > Date.now()) return privateJson({transfer:summary(old),unchanged:true});
      if (old) await settle(old,'expired');
      const now = Date.now(); const id = crypto.randomUUID();
      await check();
      const inserted = await env.DB.batch([
        env.DB.prepare(`INSERT INTO editor_transfers
          (id,sender_id,recipient_id,recipient_osu_id,sender_osu_id,sender_username,sender_avatar,source_save_id,file_key,name,manifest,blobs,size,created_at,expires_at,status)
          SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending' WHERE
          EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)
          AND EXISTS(SELECT 1 FROM users WHERE id=? AND osu_id=? AND COALESCE(is_system_user,0)=0 AND COALESCE(status,'normal') NOT IN ('suspended','banned'))
          AND (SELECT COUNT(*) FROM editor_transfers WHERE sender_id=? AND ${active}) < ?
          AND (SELECT COUNT(*) FROM editor_transfers WHERE recipient_id=? AND ${active}) < ?
          AND NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN editor_blobs b ON b.user_id=? AND b.sha256=j.value
            LEFT JOIN editor_blob_deletions d ON d.user_id=b.user_id AND d.sha256=b.sha256 WHERE b.sha256 IS NULL OR d.sha256 IS NOT NULL)`)
          .bind(id,a.user.id,recipient.id,body.recipientOsuId,a.user.osu_id,a.user.username ?? '玩家',a.user.avatar ?? '',source.id,source.file_key,source.name,
            source.manifest,source.blobs,source.size,now,now+EDITOR_TRANSFER_TTL_MS,
            a.user.id,token,now,recipient.id,body.recipientOsuId,a.user.id,EDITOR_TRANSFER_MAX_SENT,recipient.id,EDITOR_TRANSFER_MAX_INBOX,source.blobs,a.user.id),
        env.DB.prepare(`INSERT INTO editor_transfer_blobs(transfer_id,user_id,sha256)
          SELECT t.id,t.sender_id,j.value FROM editor_transfers t,json_each(t.blobs) j WHERE t.id=?`).bind(id),
      ]);
      if (!inserted[0].meta.changes) throw fail(409,'发送失败：收件箱或待接收数量已满，或文件正在更新，请稍后重试');
      const row = await env.DB.prepare('SELECT * FROM editor_transfers WHERE id=?').bind(id).first<TransferRow>();
      return privateJson({transfer:summary(row!)},201);
    });
  } catch (err) { return errorResponse(err,'editor.transfer.create'); }
}

/** GET transfers：只返回本人未过期的待接收／可重试传输，不读取其他人的云端记录。 */
export async function apiEditorTransfersList(request: Request, env: Env): Promise<Response> {
  const a = await requireAuth(request,env); if ('res' in a) return a.res;
  await ensureEditorSchema(env.DB);
  const rows = await env.DB.prepare(`SELECT id,name,size,created_at,expires_at,status,sender_osu_id,sender_username,sender_avatar
    FROM editor_transfers WHERE recipient_id=? AND recipient_osu_id=? AND ${active} AND expires_at>?
    ORDER BY created_at,id LIMIT ?`).bind(a.user.id,a.user.osu_id,Date.now(),EDITOR_TRANSFER_MAX_INBOX).all<TransferRow>();
  return privateJson({transfers:rows.results.map(summary)});
}

async function ownedTransfer(env: Env,id: string,userId: number,osuId: number): Promise<TransferRow | null> {
  if (!ID_RE.test(id)) return null;
  await ensureEditorSchema(env.DB);
  return env.DB.prepare('SELECT * FROM editor_transfers WHERE id=? AND recipient_id=? AND recipient_osu_id=?').bind(id,userId,osuId).first<TransferRow>();
}

type FinalStatus = 'completed' | 'rejected' | 'expired';
type Settle = (row: TransferRow, status: FinalStatus) => Promise<void>;

async function withTransferLock<T>(env: Env, senderId: number,
  run: (check: () => Promise<void>, token: string, settle: Settle) => Promise<T>): Promise<T> {
  const { result, marked, token } = await withEditorAccountLock(env, senderId, async (check, token) => {
    const marked: EditorBlobDeletion[] = [];
    const settle: Settle = async (row, status) => {
      marked.push(...await settleLocked(env, row, status, check, token));
    };
    const result = await run(check, token, settle);
    return { result, marked, token };
  });
  // 调用方捕获并记录错误，未完成的删除待办由定时任务重试。
  if (marked.length) await finishEditorBlobDeletions(env, senderId, marked, token);
  return result;
}

/** 持有发送者账号锁时只撤授权和 pin，并登记删除待办。 */
async function settleLocked(env: Env,row: TransferRow,status: FinalStatus,check:()=>Promise<void>,token:string): Promise<EditorBlobDeletion[]> {
  await check(); const now = Date.now();
  const changed = await env.DB.batch<EditorBlobDeletion>([
    env.DB.prepare(`UPDATE editor_transfers SET status=?,settled_at=? WHERE id=? AND sender_id=? AND ${active}
      AND EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)`)
      .bind(status,now,row.id,row.sender_id,row.sender_id,token,now),
    env.DB.prepare(`DELETE FROM editor_transfer_blobs WHERE transfer_id=? AND
      EXISTS(SELECT 1 FROM editor_transfers WHERE id=? AND status=? AND settled_at=?)
      AND EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?)`)
      .bind(row.id,row.id,status,now,row.sender_id,token,now),
    // 与撤授权／pin同一事务登记整组待办；后续D1或R2故障不会丢失未删候选。
    editorBlobDeletionStatement(env,row.sender_id,JSON.parse(row.blobs) as string[],token,now),
  ]);
  if (!changed[0].meta.changes) throw fail(409,'接收记录正在更新，请重试');
  return changed[2].results;
}

/** POST accept：允许同一收件人重试，发送时快照保持不变，七天期限不延长。 */
export async function apiEditorTransferAccept(request: Request,env: Env,id: string): Promise<Response> {
  const a = await requireWriter(request,env); if ('res' in a) return a.res;
  try {
    const initial = await ownedTransfer(env,id,a.user.id,a.user.osu_id); if (!initial) return notFound();
    return await withTransferLock(env,initial.sender_id,async(check,token,settle)=>{
      const row = await ownedTransfer(env,id,a.user.id,a.user.osu_id); if (!row) return notFound();
      if (row.status !== 'pending' && row.status !== 'accepted') return json({error:'这张地图已处理或已过期'},410);
      if (row.expires_at <= Date.now()) { await settle(row,'expired'); return json({error:'这张地图已超过七天接收期限'},410); }
      await check(); const now = Date.now();
      const changed = await env.DB.prepare(`UPDATE editor_transfers SET status='accepted' WHERE id=? AND recipient_id=? AND ${active} AND expires_at>?
        AND EXISTS(SELECT 1 FROM editor_account_locks WHERE user_id=? AND token=? AND lease_until>?) RETURNING *`)
        .bind(id,a.user.id,now,row.sender_id,token,now).first<TransferRow>();
      if (!changed) throw fail(409,'接收记录正在更新，请重试');
      return privateJson({transfer:summary(changed),save:saveDetail(changed)});
    });
  } catch (err) { return errorResponse(err,'editor.transfer.accept'); }
}

/** 授权只覆盖该 accepted 快照列出的 SHA，不放开发送者账号的通用 blob 接口。 */
export async function apiEditorTransferBlobGet(request: Request,env: Env,id: string,sha: string): Promise<Response> {
  const a = await requireAuth(request,env); if ('res' in a) return a.res;
  if (!ID_RE.test(id) || !SHA_RE.test(sha)) return notFound();
  await ensureEditorSchema(env.DB);
  const row = await env.DB.prepare(`SELECT t.sender_id FROM editor_transfers t JOIN editor_transfer_blobs r ON r.transfer_id=t.id
    WHERE t.id=? AND t.recipient_id=? AND t.recipient_osu_id=? AND t.status='accepted' AND t.expires_at>? AND r.sha256=? AND r.user_id=t.sender_id`)
    .bind(id,a.user.id,a.user.osu_id,Date.now(),sha).first<{sender_id:number}>();
  if (!row) return notFound();
  const obj = await env.SOUNDS.get(await editorBlobObjectKey(env.DB,row.sender_id,sha)); if (!obj) return notFound();
  return new Response(obj.body,{headers:{'Content-Type':'application/octet-stream','Content-Length':String(obj.size),
    'Content-Disposition':'attachment','Cache-Control':'private, no-store','Content-Security-Policy':"sandbox; default-src 'none'"}});
}

/** complete/reject 幂等；只有开始接收的记录可 complete。失败下载保留 accepted 供重试。 */
export async function apiEditorTransferRespond(request: Request,env: Env,id: string,action: 'complete'|'reject'): Promise<Response> {
  const a = await requireWriter(request,env); if ('res' in a) return a.res;
  try {
    const initial = await ownedTransfer(env,id,a.user.id,a.user.osu_id); if (!initial) return notFound();
    return await withTransferLock(env,initial.sender_id,async(_check,_token,settle)=>{
      const row = await ownedTransfer(env,id,a.user.id,a.user.osu_id); if (!row) return notFound();
      const finalStatus = action === 'complete' ? 'completed' : 'rejected';
      if (row.status === finalStatus) return privateJson({ok:true});
      if (row.status !== 'pending' && row.status !== 'accepted') return json({error:'这张地图已处理或已过期'},410);
      if (action === 'complete' && row.status !== 'accepted') return json({error:'请先接收这张地图'},409);
      await settle(row,finalStatus);
      return privateJson({ok:true});
    });
  } catch (err) { return errorResponse(err,'editor.transfer.respond'); }
}

/** 定时回收每次最多20张。过期立即失去下载权限，pin在账号锁内撤掉后才允许GC。 */
export async function cleanupExpiredEditorTransfers(env: Env,now = Date.now()): Promise<void> {
  await ensureEditorSchema(env.DB);
  const rows = await env.DB.prepare(`SELECT id,sender_id FROM editor_transfers WHERE ${active} AND expires_at<=? ORDER BY expires_at LIMIT 20`)
    .bind(now).all<{id:string;sender_id:number}>();
  for (const item of rows.results) {
    try {
      await withTransferLock(env,item.sender_id,async(_check,_token,settle)=>{
        const row = await env.DB.prepare(`SELECT * FROM editor_transfers WHERE id=? AND ${active} AND expires_at<=?`)
          .bind(item.id,now).first<TransferRow>();
        if (row) await settle(row,'expired');
      });
    } catch (err) { console.error('[editor.transfer] expiry cleanup failed',err); }
  }
  // 已完成、拒绝或过期的短期幂等记录保留七天；仅删除已无pin的元数据。
  await env.DB.prepare(`DELETE FROM editor_transfers WHERE id IN (
    SELECT id FROM editor_transfers WHERE status IN ('completed','rejected','expired') AND settled_at<?
      AND NOT EXISTS(SELECT 1 FROM editor_transfer_blobs r WHERE r.transfer_id=editor_transfers.id)
    ORDER BY settled_at LIMIT 100)`).bind(now-EDITOR_TRANSFER_TTL_MS).run();
}
