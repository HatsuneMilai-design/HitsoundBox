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

// One room lease check and one indexed lookup per signed-in socket in a single
// D1 round trip. Never treat a malformed signed-in attachment as a guest.
export async function liveRoomAccesses(db: Env['DB'], code: string, generation: number | undefined,
  peers: readonly { userId: number | null; sessionHash?: string | null; isHost: boolean; isGuest: boolean }[]) {
  const ids = peers.map(p => p.isGuest && p.userId === null && !p.isHost ? null : [p.userId, p.sessionHash]);
  const { results } = await db.prepare(`SELECT p.key AS idx,
    CASE WHEN p.type='null' THEN 'normal' ELSE (
      SELECT COALESCE(u.status,'normal') FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.user_id=json_extract(p.value,'$[0]') AND s.token=json_extract(p.value,'$[1]')
        AND s.expires_at>datetime('now')
    ) END AS account_status
    FROM live_rooms CROSS JOIN json_each(?) p
    WHERE code=? AND status='active' AND expires_at>? AND (? IS NULL OR created_at=?)`)
    .bind(JSON.stringify(ids), code, Date.now(), generation ?? null, generation ?? null)
    .all<{ idx: number; account_status: string | null }>();
  if (!results.length) return null;
  const statuses = new Map(results.map(row => [row.idx, row.account_status]));
  return peers.map((peer, i) => {
    const status = statuses.get(i);
    if (!status || status === 'banned' || (peer.isHost && status === 'suspended')) return 'revoked';
    return status === 'suspended' ? 'read' : 'write';
  });
}
