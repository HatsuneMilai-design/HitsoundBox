import { ensureSchemaOnce } from './schemaOnce';

const schema = [
  'CREATE TABLE IF NOT EXISTS event_media_gc(id TEXT PRIMARY KEY,r2_key TEXT NOT NULL UNIQUE)',
  'CREATE TABLE IF NOT EXISTS event_media_write_guard(ok INTEGER CONSTRAINT event_media_available CHECK(ok=1))',
];
export function ensureEventMediaGc(db: D1Database) {
  return ensureSchemaOnce(db, 'event_media_gc', 1, schema);
}

function referencedMedia(texts: Iterable<unknown>) {
  const ids = new Set<string>();
  for (const text of texts) if (typeof text === 'string') {
    for (const m of text.matchAll(/\/api\/events\/media\/([0-9a-f-]{36}\.(?:jpg|png|webp|gif))/gi)) ids.add(m[1]);
  }
  return [...ids];
}

/** The guard inserts no rows on success. A failed CHECK rolls back the entire reference write. */
function guardReferences(db: D1Database, ids: string[]) {
  return db.prepare(`INSERT INTO event_media_write_guard(ok)
    SELECT 0 FROM json_each(?) ref WHERE NOT EXISTS
    (SELECT 1 FROM event_media m WHERE m.id=ref.value AND NOT EXISTS
     (SELECT 1 FROM event_media_gc gc WHERE gc.id=m.id)) LIMIT 1`).bind(JSON.stringify(ids));
}

/** A metadata restore cannot recreate images that GC claimed or already removed.
 * Check the image-to-key mapping before replacement and all references after it,
 * inside the same transaction as the restore (including partial post imports).
 */
export async function guardRestoredEventMedia(db: D1Database,
  plan: {table:string; rows:Record<string,unknown>[]}[], before:D1PreparedStatement[], after:D1PreparedStatement[]) {
  const media = plan.find(item=>item.table==='event_media');
  const fields:Record<string,string[]> = {
    event_posts:['body','cover_image'], event_post_comments:['body'],
    event_review_submissions:['review_note'], event_review_submission_notes:['note'], mod_queue_submissions:['owner_note'],
  };
  function* texts() {
    for (const {table,rows} of plan) if (fields[table]) {
      for (const row of rows) for (const key of Object.keys(row)) if (fields[table].includes(key.toLowerCase())) yield row[key];
    }
  }
  const ids = referencedMedia(texts());
  if (!media && !ids.length) return;
  await ensureEventMediaGc(db);
  if (media) {
    // Dropping newer rows would also orphan their R2 objects and any unrelated references.
    before.unshift(db.prepare('INSERT INTO event_media_write_guard(ok) SELECT 0 WHERE (SELECT COUNT(*) FROM event_media)<>?').bind(media.rows.length));
    for (let i=0; i<media.rows.length; i+=400) {
      const pairs = media.rows.slice(i,i+400).map(row=>[row.id,row.r2_key]);
      before.unshift(db.prepare(`INSERT INTO event_media_write_guard(ok) SELECT 0 FROM json_each(?) ref WHERE NOT EXISTS
        (SELECT 1 FROM event_media m WHERE m.id=json_extract(ref.value,'$[0]') AND m.r2_key=json_extract(ref.value,'$[1]')
         AND NOT EXISTS (SELECT 1 FROM event_media_gc gc WHERE gc.id=m.id OR gc.r2_key=m.r2_key)) LIMIT 1`).bind(JSON.stringify(pairs)));
    }
  }
  for (let i=0; i<ids.length; i+=400) after.push(guardReferences(db,ids.slice(i,i+400)));
}

export async function withEventMediaReferences(db: D1Database, writes: D1PreparedStatement[], ...texts: unknown[]) {
  const ids = referencedMedia(texts);
  if (!ids.length) return db.batch(writes);
  await ensureEventMediaGc(db);
  const guard = guardReferences(db,ids);
  try { return await db.batch([...writes, guard]); }
  catch (error) {
    if (String(error).includes('event_media_available') || /no such table: (?:main\.)?event_media\b/i.test(String(error))) {
      throw Object.assign(new Error('图片已失效，请重新上传'), { status: 409 });
    }
    throw error;
  }
}
