import { ensureSchemaOnce } from './schemaOnce';

const schema = [
  'CREATE TABLE IF NOT EXISTS event_media_gc(id TEXT PRIMARY KEY,r2_key TEXT NOT NULL UNIQUE)',
  'CREATE TABLE IF NOT EXISTS event_media_write_guard(ok INTEGER CONSTRAINT event_media_available CHECK(ok=1))',
];
export function ensureEventMediaGc(db: D1Database) {
  return ensureSchemaOnce(db, 'event_media_gc', 1, schema);
}

/** The guard inserts no rows on success. A failed CHECK rolls back the entire reference write. */
export async function withEventMediaReferences(db: D1Database, writes: D1PreparedStatement[], ...texts: unknown[]) {
  const ids = new Set<string>();
  for (const text of texts) if (typeof text === 'string') {
    for (const m of text.matchAll(/\/api\/events\/media\/([0-9a-f-]{36}\.(?:jpg|png|webp|gif))/gi)) ids.add(m[1]);
  }
  if (!ids.size) return db.batch(writes);
  await ensureEventMediaGc(db);
  const guard = db.prepare(`INSERT INTO event_media_write_guard(ok)
    SELECT 0 FROM json_each(?) ref WHERE NOT EXISTS
    (SELECT 1 FROM event_media m WHERE m.id=ref.value AND NOT EXISTS
     (SELECT 1 FROM event_media_gc gc WHERE gc.id=m.id)) LIMIT 1`).bind(JSON.stringify([...ids]));
  try { return await db.batch([...writes, guard]); }
  catch (error) {
    if (String(error).includes('event_media_available') || /no such table: (?:main\.)?event_media\b/i.test(String(error))) {
      throw Object.assign(new Error('图片已失效，请重新上传'), { status: 409 });
    }
    throw error;
  }
}
