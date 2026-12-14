/** Content identity is global; library ownership and visibility remain per library. */
import { ensureSchemaOnce } from './schemaOnce';
import { canSeeLibrary } from './guards';
import { libraryFileKey, type LibraryStorage } from './libraryStorage';
import { STABLE_BASE_URL, STABLE_INDEX_PREFIX } from '../../src/lib/officialStable';
import type { Env } from './env';
import { readSharedSoundRefMetadata } from './sharedSoundStorage';
import { verifySoundReferences } from './libraryZipParts';

export const SOUND_CONTENT_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS sound_contents (
    sha256 TEXT PRIMARY KEY CHECK(length(sha256)=64), size INTEGER NOT NULL CHECK(size>0),
    created_at INTEGER NOT NULL DEFAULT (unixepoch()))`,
  `CREATE TABLE IF NOT EXISTS sound_content_locations (
    object_key TEXT PRIMARY KEY, sha256 TEXT NOT NULL, size INTEGER NOT NULL,
    library_id INTEGER NOT NULL, path TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()))`,
  'CREATE INDEX IF NOT EXISTS idx_sound_content_locations_sha ON sound_content_locations(sha256,created_at,library_id)',
  'CREATE INDEX IF NOT EXISTS idx_sound_content_locations_library ON sound_content_locations(library_id,path)',
  `CREATE TABLE IF NOT EXISTS sound_content_origins (
    sha256 TEXT NOT NULL,library_id INTEGER NOT NULL,first_seen INTEGER NOT NULL,
    PRIMARY KEY(sha256,library_id))`,
  'CREATE INDEX IF NOT EXISTS idx_sound_content_origins_order ON sound_content_origins(sha256,first_seen,library_id)',
  'CREATE TABLE IF NOT EXISTS sound_content_index_state(key TEXT PRIMARY KEY,value INTEGER NOT NULL)',
  `INSERT OR IGNORE INTO sound_content_index_state(key,value) SELECT 'legacy-max-file-id',COALESCE(MAX(id),0) FROM library_files`,
  `CREATE TRIGGER IF NOT EXISTS sound_content_library_deleted AFTER DELETE ON libraries BEGIN
    DELETE FROM sound_content_locations WHERE library_id=OLD.id;
    DELETE FROM sound_content_origins WHERE library_id=OLD.id;
  END`,
] as const;

export const ensureSoundContentSchema = (db: D1Database) => ensureSchemaOnce(db, 'sound-contents', 1, SOUND_CONTENT_SCHEMA);
const SHA_RE = /^[a-f0-9]{64}$/;

/** Mutable legacy writes fail closed if their derived metadata cannot be replaced. */
export async function invalidateMutableSoundMetadata(db:D1Database,key:string):Promise<void> {
  if (!/^(sounds|extra)\//.test(key) && !/^community\/\d+\/(?!revisions\/|versions\/)/.test(key)) return;
  await ensureSoundContentSchema(db);
  await db.prepare('DELETE FROM sound_content_locations WHERE object_key=?').bind(key).run();
}

export function soundLibraryObjectKey(lib: LibraryStorage, path: string): string {
  if (lib.is_system && path.startsWith(STABLE_INDEX_PREFIX)) return `asset:${STABLE_BASE_URL}/${path.slice(STABLE_INDEX_PREFIX.length)}`;
  return libraryFileKey(lib, path);
}

export async function recordSoundLocation(db: D1Database, record: {
  key: string; sha256: string; size: number; libraryId: number; path: string; fileId?:number;
}): Promise<void> {
  if (!SHA_RE.test(record.sha256) || !Number.isSafeInteger(record.size) || record.size < 1) throw new Error('Invalid sound content identity');
  await ensureSoundContentSchema(db);
  const legacy=record.fileId ? await db.prepare("SELECT value FROM sound_content_index_state WHERE key='legacy-max-file-id'").first<{value:number}>() : null;
  const firstSeen=record.fileId && record.fileId<=(legacy?.value??0)?record.fileId:Date.now();
  await db.batch([
    db.prepare('INSERT OR IGNORE INTO sound_contents(sha256,size) VALUES(?,?)').bind(record.sha256,record.size),
    db.prepare(`INSERT INTO sound_content_origins(sha256,library_id,first_seen) VALUES(?,?,?)
      ON CONFLICT(sha256,library_id) DO UPDATE SET first_seen=MIN(sound_content_origins.first_seen,excluded.first_seen)`)
      .bind(record.sha256,record.libraryId,firstSeen),
    db.prepare(`INSERT INTO sound_content_locations(object_key,sha256,size,library_id,path,created_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(object_key) DO UPDATE SET sha256=excluded.sha256,size=excluded.size,library_id=excluded.library_id,path=excluded.path,
        created_at=CASE WHEN sound_content_locations.sha256=excluded.sha256 THEN sound_content_locations.created_at ELSE excluded.created_at END`)
      .bind(record.key,record.sha256,record.size,record.libraryId,record.path,Date.now()),
  ]);
}

/** Only registered library namespaces can supply attribution; temporary uploads cannot. */
export async function recordStoredSound(env: Env, key: string, sha256: string, size: number): Promise<void> {
  let libraryId: number | undefined, path: string | undefined;
  const community = /^community\/(\d+)\/(?:revisions\/[0-9a-f-]{36}\/|versions\/[^/]+\/)?(.+)$/i.exec(key);
  if (community) { libraryId=Number(community[1]); path=community[2]; }
  else if (key.startsWith('sounds/')) {
    const lib=await env.DB.prepare("SELECT id FROM libraries WHERE sound_storage='sounds' ORDER BY id LIMIT 1").first<{id:number}>();
    libraryId=lib?.id; path=key.slice(7);
  } else if (key.startsWith('extra/')) {
    const lib=await env.DB.prepare('SELECT id FROM libraries WHERE is_system=1 ORDER BY id LIMIT 1').first<{id:number}>();
    libraryId=lib?.id; path=`__extra__/${key.slice(6)}`;
  }
  if (!libraryId || !path) return;
  await recordSoundLocation(env.DB,{key,sha256,size,libraryId,path});
}

export interface SoundSource {
  libraryId: number; libraryName: string; ownerId: number; ownerName: string;
  ownerOsuId?: number; isSystem?: boolean; path: string;
}
interface Location { object_key:string;sha256:string;size:number;library_id:number;path:string }
interface SourceRow extends Location {
  id:number;owner_id:number;library_name:string;visibility:string;status:string;verification_status:string;
  is_system:number;sound_storage:string;active_prefix:string|null;initializing:number;
  ownerName:string;ownerOsuId:number|null;
}

/** Batch queries, then apply the same access guard as audio reads. Never reveal private matches. */
export async function soundMetadata(env: Env, keys: readonly string[], viewer: unknown): Promise<Map<string,{sha256:string;source?:SoundSource}>> {
  const result=new Map<string,{sha256:string;source?:SoundSource}>();
  if (!keys.length) return result;
  await ensureSoundContentSchema(env.DB);
  const locations=(await env.DB.prepare(`SELECT object_key,sha256,size,library_id,path FROM sound_content_locations
    WHERE object_key IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(keys)).all<Location>()).results;
  if (!locations.length) return result;
  const sources=(await env.DB.prepare(`SELECT x.*,l.*,u.username AS ownerName,u.osu_id AS ownerOsuId FROM sound_content_locations x
    JOIN libraries l ON l.id=x.library_id JOIN users u ON u.id=l.owner_id
    JOIN library_files f ON f.library_id=x.library_id AND f.path=x.path AND f.size=x.size
    JOIN sound_content_origins origin ON origin.sha256=x.sha256 AND origin.library_id=x.library_id
    WHERE x.sha256 IN (SELECT value FROM json_each(?)) AND l.initializing=0
    ORDER BY origin.first_seen,origin.rowid,x.created_at,x.rowid`).bind(JSON.stringify([...new Set(locations.map(x=>x.sha256))])).all<SourceRow>()).results;
  const visibleSources=new Map<string,SourceRow[]>();
  for (const s of sources) {
    if (soundLibraryObjectKey(s,s.path)!==s.object_key || !canSeeLibrary(env,s,viewer)) continue;
    const group=visibleSources.get(s.sha256) ?? []; group.push(s); visibleSources.set(s.sha256,group);
  }
  const chosen=new Map<string,SourceRow>();
  const checkKeys=new Set<string>();
  for (const location of locations) {
    const first=visibleSources.get(location.sha256)?.find(s=>s.size===location.size);
    if (!first || first.library_id===location.library_id) continue;
    chosen.set(location.object_key,first);
    for(const key of [location.object_key,first.object_key]) if(!key.startsWith('asset:')) checkKeys.add(key);
  }
  const verified=new Map<string,string>();
  const prefixes=new Map<string,Set<string>>();
  for(const key of checkKeys) {
    const prefix=/^community\/\d+\/revisions\/[0-9a-f-]{36}\//i.exec(key)?.[0]
      ?? /^community\/\d+\//.exec(key)?.[0] ?? key.split('/')[0]+'/';
    const keys=prefixes.get(prefix)??new Set<string>(); keys.add(key); prefixes.set(prefix,keys);
  }
  const exact = new Set<string>();
  let pagesLeft = 16;
  for(const [prefix,remaining] of prefixes) {
    const ordered=[...remaining].sort();
    for(const key of ordered) {
      if(!remaining.has(key)) continue;
      if(remaining.size<=8 || pagesLeft===0) {
        for (const member of remaining) exact.add(member);
        break;
      }
      // Seek directly to known keys in this namespace. Never walk unrelated pages
      // or history to find the next match, including when its object was deleted.
      remaining.delete(key);
      exact.add(key);
      pagesLeft--;
      const page=await env.SOUNDS.list({prefix,startAfter:key,limit:Math.min(1000,remaining.size),include:['customMetadata']}).catch(()=>null);
      if (!page) {
        for (const member of remaining) exact.add(member);
        break;
      }
      for(const object of page.objects) if(remaining.delete(object.key)) {
        const ref=readSharedSoundRefMetadata(object.customMetadata); if(ref) verified.set(object.key,ref.sha256);
      }
    }
  }
  for(const [key,digest] of await verifySoundReferences(env,[...exact])) verified.set(key,digest);
  for (const location of locations) {
    const source=chosen.get(location.object_key);
    if (source) {
      // A source label is a claim about current bytes, including legacy mutable paths.
      // Verify only the displayed matches, rather than HEAD-ing the entire original catalogue.
      const keys=[location.object_key,source.object_key].filter(key=>!key.startsWith('asset:'));
      if (keys.some(key=>verified.get(key)!==location.sha256)) continue;
    }
    result.set(location.object_key,{sha256:location.sha256,...(source ? {source:{
      libraryId:source.library_id,libraryName:source.library_name,ownerId:source.owner_id,ownerName:source.ownerName,
      ...(source.ownerOsuId ? {ownerOsuId:source.ownerOsuId} : {}),isSystem:!!source.is_system,path:source.path,
    }} : {})});
  }
  return result;
}

export async function withSoundMetadata<T extends {path:string}>(env:Env, lib:LibraryStorage, files:T[], viewer:unknown):Promise<T[]> {
  const meta=await soundMetadata(env,files.map(f=>soundLibraryObjectKey(lib,f.path)),viewer);
  return files.map(f=>({...f,...meta.get(soundLibraryObjectKey(lib,f.path))}));
}

export async function withSearchSoundMetadata<T extends {path:string;libraryId:number}>(env:Env,files:T[],viewer:unknown):Promise<T[]> {
  if (!files.length) return files;
  const ids=[...new Set(files.map(f=>f.libraryId))];
  const libraries=(await env.DB.prepare('SELECT * FROM libraries WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all<LibraryStorage>()).results;
  const byId=new Map(libraries.map(l=>[l.id,l]));
  const keyOf=(f:T)=>{const lib=byId.get(f.libraryId);return lib?soundLibraryObjectKey(lib,f.path):'';};
  const meta=await soundMetadata(env,files.map(keyOf).filter(Boolean),viewer);
  return files.map(f=>({...f,...meta.get(keyOf(f))}));
}

/** Used only for the uploader's summary; inaccessible matches never become an existence oracle. */
export async function knownVisibleSoundHashes(env:Env,hashes:string[],viewer:unknown):Promise<Set<string>> {
  if (!hashes.length) return new Set();
  await ensureSoundContentSchema(env.DB);
  const rows=(await env.DB.prepare(`SELECT x.*,l.* FROM sound_content_locations x JOIN libraries l ON l.id=x.library_id
    JOIN library_files f ON f.library_id=x.library_id AND f.path=x.path AND f.size=x.size
    WHERE x.sha256 IN (SELECT value FROM json_each(?)) AND l.initializing=0`).bind(JSON.stringify([...new Set(hashes)])).all<SourceRow>()).results;
  return new Set(rows.filter(r=>soundLibraryObjectKey(r,r.path)===r.object_key && canSeeLibrary(env,r,viewer)).map(r=>r.sha256));
}
