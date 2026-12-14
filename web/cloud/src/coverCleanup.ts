/**
 * coverCleanup.ts — 封面旧对象的 R2 内重试账本。
 *
 * 删除旧封面/回滚候选封面失败时，把目标 key 写成 `cover-trash/<uuid>.json` 小对象；
 * 定时 sweep 再重试。marker 不在 `community/` 前缀下，因此不会计入用户配额。
 */
import type { Env } from './env';
import { reapCoverWrites, retireCover } from './coverWrites';
import { queryOne } from './db';
import { invalidateUserStorage } from './quota';

const COVER_KEY_RE =
  /^community\/(\d+)\/cover(?:-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?\.(?:jpg|jpeg|png)$/i;
const TRASH_PREFIX = 'cover-trash/';
const MAX_MARKERS = 100;

interface CoverTrashMarker {
  key: string;
  createdAt: number;
}

export interface CoverCleanupResult {
  scanned: number;
  deleted: number;
  errors: number;
}

function coverUuid(key: string): string | null {
  return COVER_KEY_RE.exec(key)?.[2]?.toLowerCase() ?? null;
}

/**
 * 记录一个待删除封面。key 不符合本次发布生成的不可变封面格式时拒绝写入；
 * 任何写入失败只记录日志，不能反向影响已经完成的封面发布/回滚。
 */
export async function enqueueCoverDeletion(env: Env, key: string): Promise<boolean> {
  if (!COVER_KEY_RE.test(key)) {
    console.error('[cover] refusing to enqueue invalid cover key', key);
    return false;
  }
  const marker: CoverTrashMarker = { key, createdAt: Date.now() };
  const markerId = coverUuid(key) ?? crypto.randomUUID();
  try {
    await env.SOUNDS.put(`${TRASH_PREFIX}${markerId}.json`, JSON.stringify(marker));
    return true;
  } catch (error) {
    console.error('[cover] cover trash enqueue failed', error);
    return false;
  }
}

/**
 * 有界重试封面垃圾。单个坏 marker/删除失败只影响自己：
 * 目标删除成功后才删 marker，失败则保留 marker 供下一轮继续。
 */
export async function cleanupCoverTrash(env: Env): Promise<CoverCleanupResult> {
  const result: CoverCleanupResult = { scanned: 0, deleted: 0, errors: 0 };
  try { Object.assign(result,await reapCoverWrites(env)); }
  catch(error){ result.errors++; console.error('[cover] write ledger unavailable',error); }
  let listed: R2Objects;
  try {
    listed = await env.SOUNDS.list({ prefix: TRASH_PREFIX, limit: MAX_MARKERS });
  } catch (error) {
    result.errors++;
    console.error('[cover] cover trash list failed', error);
    return result;
  }
  for (const object of listed.objects) {
    result.scanned++;
    try {
      const raw = await env.SOUNDS.get(object.key);
      if (!raw) continue;
      const marker = await raw.json<Partial<CoverTrashMarker>>();
      if (!marker || typeof marker.key !== 'string' || !COVER_KEY_RE.test(marker.key)) {
        result.errors++;
        console.error('[cover] invalid cover trash marker', object.key);
        continue;
      }
      const libraryId = Number(/^community\/(\d+)\//.exec(marker.key)?.[1]);
      if (Number.isSafeInteger(libraryId) && libraryId > 0) {
        const columns = await env.DB.prepare('PRAGMA table_info(libraries)').all<{ name: string }>();
        const hasCover = columns.results.some((column) => column.name === 'cover_image');
        // D1 临时读失败必须抛出保留 marker；只有确认旧 schema 缺列时才走只读 owner 回退。
        const owner: { owner_id: number | null; cover_image?: string | null } | null = hasCover
          ? await queryOne<{ owner_id: number | null; cover_image: string | null }>(env.DB, 'SELECT owner_id, cover_image FROM libraries WHERE id = ?', [libraryId])
          : await queryOne<{ owner_id: number | null }>(env.DB, 'SELECT owner_id FROM libraries WHERE id = ?', [libraryId]);
        // 备份恢复可能把旧封面重新设为当前封面；tombstone 不能删现行指针。
        if ((owner?.cover_image && `community/${libraryId}/${owner.cover_image}` === marker.key) ||
            !await retireCover(env.DB,libraryId,marker.key.slice(marker.key.lastIndexOf('/')+1),hasCover)) {
          await env.SOUNDS.delete(object.key);
          result.deleted++;
          continue;
        }
        await env.SOUNDS.delete(marker.key);
        if (Number.isInteger(owner?.owner_id)) await invalidateUserStorage(env, owner!.owner_id);
      } else {
        await env.SOUNDS.delete(marker.key);
      }
      await env.SOUNDS.delete(object.key);
      result.deleted++;
    } catch (error) {
      result.errors++;
      console.error('[cover] cover trash cleanup deferred', object.key, error);
    }
  }
  return result;
}
