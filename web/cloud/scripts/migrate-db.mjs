/**
 * migrate-db.mjs — 把旧版 node:sqlite 的 data/app.db 导出成 D1 可执行的 SQL 文件。
 *
 * 用法（在 cloud/ 目录下，node ≥ 22.5 带 node:sqlite）：
 *   node scripts/migrate-db.mjs [--db ../data/app.db] [--out migrate-out]
 *
 * 产物：migrate-out/NN-<table>.sql（每表一个文件，NN 为执行顺序号）。
 *   - 每张表按 PRAGMA table_info 的列序生成带显式列名的多行 INSERT（100 行一批）；
 *   - 空表跳过；sessions 也导出（登录态随迁，不需要可删对应文件）；
 *   - 字符串单引号 doubling 转义；Buffer/blob → X'hex'；boolean→1/0；null→NULL。
 *
 * 导入（wrangler 自带迁移解析器，能吃多语句文件）：
 *   npx wrangler d1 execute osl-db --remote --file migrate-out/01-users.sql
 *   ...逐表执行（外键顺序无关紧要——D1 默认不强制 FK，与原 node:sqlite 一致）
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLOUD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const DB_PATH = path.resolve(CLOUD_DIR, opt('db', '../data/app.db'));
const OUT_DIR = path.resolve(CLOUD_DIR, opt('out', 'migrate-out'));

/** 值 → SQL 字面量。 */
function literal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof Uint8Array || Buffer.isBuffer(v)) {
    return `X'${Buffer.from(v).toString('hex')}'`;
  }
  return `'${String(v).replaceAll("'", "''")}'`;
}

const db = new DatabaseSync(DB_PATH, { readOnly: true });
// 依赖序：被引用的表（users、libraries）排前面，其余按字母（D1 默认不强制 FK，双保险）
const all = db
  .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
  .all()
  .map((r) => r.name);
const tables = [
  ...['users', 'libraries'].filter((t) => all.includes(t)),
  ...all.filter((t) => t !== 'users' && t !== 'libraries').sort(),
];

mkdirSync(OUT_DIR, { recursive: true });
console.log(`源库：${DB_PATH}`);
console.log(`输出：${OUT_DIR}\n`);

let fileNo = 0;
let totalRows = 0;
for (const table of tables) {
  const cols = db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
  const rows = db.prepare(`SELECT * FROM "${table}"`).all();
  if (rows.length === 0) {
    console.log(`  跳过 ${table}（空表）`);
    continue;
  }
  fileNo++;
  const colList = cols.map((c) => `"${c}"`).join(', ');
  const lines = [
    `-- ${table}：${rows.length} 行（migrate-db.mjs 生成于 ${new Date().toISOString()}）`,
    `-- 先清表：migrations apply 后的种子行（Lasse/官方库）以旧库为准覆盖；`,
    `-- 同时保证重复执行幂等。`,
    `DELETE FROM "${table}";`,
  ];
  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i, i + 100);
    const values = batch.map((row) => `(${cols.map((c) => literal(row[c])).join(', ')})`);
    lines.push(`INSERT INTO "${table}" (${colList}) VALUES\n${values.join(',\n')};`);
  }
  const file = path.join(OUT_DIR, `${String(fileNo).padStart(2, '0')}-${table}.sql`);
  writeFileSync(file, lines.join('\n') + '\n');
  totalRows += rows.length;
  console.log(`  ${table.padEnd(26)} ${rows.length} 行 → ${path.basename(file)}`);
}
db.close();
console.log(`\n完成：${fileNo} 个文件，共 ${totalRows} 行。`);
console.log('下一步：对每个文件执行 npx wrangler d1 execute osl-db --remote --file <文件>');
