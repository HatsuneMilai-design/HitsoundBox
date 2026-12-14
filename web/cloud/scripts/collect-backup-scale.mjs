/** Run from web/cloud with Node 24+. Reads aggregates only. The JSON output can be kept outside Git. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BACKUP_TABLES } from '../src/backupTables.ts';

const output = process.argv[2];
if (!output || process.argv.length !== 3) throw new Error('Usage: node scripts/collect-backup-scale.mjs <profile.json>');
const cloud = fileURLToPath(new URL('../', import.meta.url));
function readOnly(sql) {
  const stdout = execFileSync(process.execPath, [
    'wrangler-run.cjs', 'd1', 'execute', 'osl-db', '--remote', '--config', 'wrangler.toml',
    '--json', '--command', sql,
  ], { cwd: cloud, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const results = JSON.parse(stdout);
  assert.equal(results.length, sql.split(';').length, 'incomplete D1 aggregate response');
  return results.flatMap(result => {
    assert.ok(result.success && result.meta.changed_db === false && result.meta.rows_written === 0);
    return result.results;
  });
}

const groupKeys = {
  event_post_comments: 'post_id',
  event_review_submissions: 'post_id',
  mod_queue_submissions: 'queue_user_id',
};
const names = [...new Set([...BACKUP_TABLES, ...Object.keys(groupKeys)])];
const quote = (name) => {
  assert.match(name, /^[a-z_][a-z0-9_]*$/);
  return '"' + name + '"';
};
const columns = readOnly(`SELECT m.name AS tbl,p.name AS col
  FROM sqlite_schema m JOIN pragma_table_info(m.name) p WHERE m.type='table'
  AND m.name IN (${names.map(n => "'" + n + "'").join(',')}) ORDER BY m.name,p.cid`);
const size = expr => `length(CAST(${expr} AS BLOB))`;
const sources = names.map(n => {
  const cols = columns.filter(c => c.tbl === n).map(c => c.col);
  assert.ok(cols.length, 'missing production table ' + n);
  const object = 'json_object(' + cols.map(c => "'" + c + "'," + quote(c)).join(',') + ')';
  const extra = n === 'users' ? size("json_object('id',id,'osu_id',osu_id)") : '0';
  return `SELECT '${n}' AS t,${size(object)} AS bytes,${extra} AS identityBytes FROM ${quote(n)}`;
});
// NULLs, JSON escaping and multi-byte text use the same JSON1 operation as the production backup.
const bands = [128, 256, 512, 1024, 2048, 4096, 16384, 65536, 524288];
const bucket = 'CASE ' + bands.map(b => `WHEN bytes <= ${b} THEN ${b}`).join(' ') + ' ELSE -1 END';
// Keep compound SELECTs below D1's per-statement limit. Grouped tables are sampled over this run.
const chunks = [];
for (let i = 0; i < sources.length; i += 4) chunks.push(sources.slice(i, i + 4));
const startedAt = new Date().toISOString();
const rows = readOnly(chunks.map(chunk => `WITH sizes AS (${chunk.join(' UNION ALL ')})
  SELECT t AS tbl, ${bucket} AS band, count(*) AS rows, sum(bytes) AS totalBytes,
  max(bytes) AS largestBytes, sum(identityBytes) AS userIdentityBytes
  FROM sizes GROUP BY t,band ORDER BY t,band`).join(';\n'));
// Collapse parent IDs inside D1. Only anonymous group cardinalities leave the database.
const groups = readOnly(Object.entries(groupKeys).map(([table,key]) => {
  const filter = table === 'event_review_submissions' ? 'WHERE withdrawing=0' : '';
  return `SELECT '${table}' AS tbl, n AS rowsPerParent, count(*) AS parents FROM
    (SELECT count(*) AS n FROM ${quote(table)} ${filter} GROUP BY ${quote(key)}) GROUP BY n`;
}).join(' UNION ALL '));
const [libraryState] = readOnly('SELECT count(*) AS transitioning FROM libraries WHERE initializing IS NOT 0');
writeFileSync(output, JSON.stringify({
  version: 1, startedAt, collectedAt: new Date().toISOString(), backupTables: BACKUP_TABLES,
  rows, groups, libraryState,
}, null, 2) + '\n');
