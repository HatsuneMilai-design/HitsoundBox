/** Metadata replacement must not cascade into tables the operator did not supply. */
const missingChild = `WITH restored(t) AS (SELECT value FROM json_each(?)), edge(parent,child) AS (
  SELECT f."table",m.name FROM sqlite_schema m,pragma_foreign_key_list(m.name) f
    WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '_cf_%'
  UNION ALL SELECT 'libraries',name FROM sqlite_schema WHERE type='table' AND name='library_revisions'
  UNION ALL SELECT 'library_revisions',name FROM sqlite_schema WHERE type='table' AND name='library_revision_files'
) SELECT child FROM edge WHERE parent!='users' AND parent IN restored AND child NOT IN restored LIMIT 1`;
const dependencyMarker = 'restore_missing_child';
const storageMarker = 'restore_library_operation';
const conflict = '目标音效库正在创建、删除、写入或已发生变化，未恢复';
const dependency = '备份缺少将受影响的关联表，未恢复';
const libraryTables = ['libraries','library_files','library_versions','library_revisions','library_revision_files'];
// An invalid JSON path raises a named SQL error, aborting the entire D1 batch.
const assertSql = (condition:string,marker:string) =>
  `SELECT CASE WHEN (${condition}) THEN json_extract('[]','${marker}') ELSE 1 END`;

export function restoreGuardError(error:unknown): {error:string;status:number}|null {
  const message = String(error) + ' ' + String((error as {cause?:unknown})?.cause);
  return message.includes(dependencyMarker) ? {error:dependency,status:422} :
    message.includes(storageMarker) ? {error:conflict,status:409} : null;
}

export async function restoreGuards(db:D1Database,tables:Set<string>) {
  const after:D1PreparedStatement[]=[];
  if (tables.size===1 && tables.has('users')) return {before:[],after}; // UPSERT preserves IDs and never deletes user rows.
  const names=JSON.stringify([...tables]);
  const missing=await db.prepare(missingChild).bind(names).first<{child:string}>();
  if (missing) throw Object.assign(new Error(`${dependency}（${missing.child}）`),{status:422});
  const guards=[db.prepare(assertSql(`EXISTS(${missingChild})`,dependencyMarker)).bind(names)];
  if (!libraryTables.some(t=>tables.has(t))) return {before:guards,after};
  const libraryCols=(await db.prepare('PRAGMA table_info(libraries)').all<{name:string}>()).results;
  const revCols=(await db.prepare('PRAGMA table_info(library_revisions)').all<{name:string}>()).results;
  const coverCols=(await db.prepare('PRAGMA table_info(library_cover_writes)').all<{name:string}>()).results;
  const retired=(await db.prepare('PRAGMA table_info(library_retired_covers)').all<{name:string}>()).results;
  if (retired.length && tables.has('libraries') && libraryCols.some(c=>c.name==='cover_image')) {
    after.push(db.prepare(assertSql('EXISTS(SELECT 1 FROM libraries l JOIN library_retired_covers t ON t.library_id=l.id AND t.filename=l.cover_image)',storageMarker)));
  }
  const busy=[
    ...(!retired.length ? ["EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='library_retired_covers')"] : []),
    ...(coverCols.length ? ['EXISTS(SELECT 1 FROM library_cover_writes)'] : []),
    ...(libraryCols.some(c=>c.name==='initializing') ? ['EXISTS(SELECT 1 FROM libraries WHERE initializing IS NOT 0)'] : []),
    ...(revCols.some(c=>c.name==='state') ? ["EXISTS(SELECT 1 FROM library_revisions WHERE state IN ('staging','maintenance','failed'))"] : []),
    // Newly installed runtime schemas can enable writes after an old-schema preflight.
    ...(!coverCols.length ? ["EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='library_cover_writes')"] : []),
    ...(!libraryCols.some(c=>c.name==='initializing') ? ["EXISTS(SELECT 1 FROM pragma_table_info('libraries') WHERE name='initializing')"] : []),
    ...(!revCols.some(c=>c.name==='state') ? ["EXISTS(SELECT 1 FROM pragma_table_info('library_revisions') WHERE name='state')"] : []),
  ].join(' OR ');
  // Compare the ID set as well: a fast delete can finish and remove its busy marker between the reads.
  const ids=libraryCols.length ? "(SELECT group_concat(id,',') FROM (SELECT id FROM libraries ORDER BY id LIMIT 20001))" : "NULL";
  const current=await db.prepare(`SELECT ${busy} AS busy,${ids} AS ids`).first<{busy:number;ids:string|null}>();
  if (!current || current.busy) throw Object.assign(new Error(conflict),{status:409});
  if (current.ids && current.ids.split(',').length>20000) throw Object.assign(new Error('目标库数量超过网页恢复预算，请使用离线迁移'),{status:413});
  guards.push(db.prepare(assertSql(`${busy} OR ${ids} IS NOT ?`,storageMarker)).bind(current.ids));
  return {before:guards,after};
}
