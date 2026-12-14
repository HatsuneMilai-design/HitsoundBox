import type { Env } from './env';
import { hashSessionToken } from './db';
import { parseCookies, SESSION_COOKIE } from './guards';

// Guest edit rights are checked by the room. For signed-in users the original session
// must still exist, including after a ban has been lifted and a new login succeeds.
export type LiveWriter = { userId: number; sessionHash: string } | null;
export function liveSessionHash(request: Request) {
  return hashSessionToken(parseCookies(request.headers.get('Cookie'))[SESSION_COOKIE] || '');
}
export const LIVE_SESSION_SQL = `SELECT COALESCE(u.status,'normal') AS status FROM sessions s
  JOIN users u ON u.id=s.user_id WHERE s.user_id=? AND s.token=? AND s.expires_at>datetime('now')`;
export async function liveSessionStatus(db: Env['DB'], writer: NonNullable<LiveWriter>) {
  return (await db.prepare(LIVE_SESSION_SQL).bind(writer.userId, writer.sessionHash).first<{status:string}>())?.status ?? null;
}
export const LIVE_WRITER_SQL = `(? IS NULL OR EXISTS (SELECT 1 FROM (${LIVE_SESSION_SQL}) WHERE status NOT IN ('banned','suspended')))`;
export function writerBindings(writer: LiveWriter) {
  return [writer?.userId ?? null, writer?.userId ?? null, writer?.sessionHash ?? null];
}

// Read the room lease and the capability in one D1 statement. A delayed DO close
// cannot leave an existing participant able to edit a room already closed in D1.
export async function liveRoomAccess(db: Env['DB'], code: string, generation: number | undefined, writer: LiveWriter) {
  const sql = `SELECT ${writer ? '(' + LIVE_SESSION_SQL + ')' : "'normal'"} AS account_status
    FROM live_rooms WHERE code=? AND status='active' AND expires_at>? AND (? IS NULL OR created_at=?)`;
  const row = await db.prepare(sql).bind(...(writer ? [writer.userId, writer.sessionHash] : []), code, Date.now(), generation??null, generation??null)
    .first<{account_status:string|null}>();
  if (!row) return 'closed';
  if (!row.account_status || row.account_status === 'banned') return 'revoked';
  return row.account_status === 'suspended' ? 'read' : 'write';
}
