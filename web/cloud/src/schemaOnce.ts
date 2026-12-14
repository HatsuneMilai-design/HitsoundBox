/**
 * schemaOnce.ts — Worker 自建表 / 索引 / 触发器的「只跑一次」（2026-10-09 省额度）。
 *
 * 本机 wrangler 令牌没有远端迁移权限，fileCounts / editorSaves / quota 的表都由 Worker 首次处理请求时自建。
 * 原先每个 Worker 实例启动都把整批 IF NOT EXISTS 语句跑一遍（含文件数回填的 INSERT…SELECT 扫表），
 * 实例回收频繁时这些读行数白白计入 D1 每日额度。现改为：先读 schema_meta 里的版本号（1 行），
 * 版本已是最新就什么都不跑；否则跑整批并写版本号。同一实例内结果缓存（失败下次再试）。
 */

const databases = new WeakMap<D1Database, Set<string>>();

/** 读取 schema_meta 版本号；表尚未创建时惰性建表再读，避免热库每次冷启动都执行 DDL 写操作。 */
export async function readSchemaVersion(db: D1Database, key: string): Promise<number | null> {
  try {
    const row = await db.prepare('SELECT v FROM schema_meta WHERE key = ?').bind(key).first<{ v: number }>();
    return row ? row.v : null;
  } catch (err) {
    if (!/no such table/i.test(String((err as Error)?.message ?? err))) throw err;
    await db.prepare('CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, v INTEGER NOT NULL)').run();
    const row = await db.prepare('SELECT v FROM schema_meta WHERE key = ?').bind(key).first<{ v: number }>();
    return row ? row.v : null;
  }
}

export async function ensureSchemaOnce(db: D1Database, key: string, version: number, statements: readonly string[]): Promise<void> {
  let done = databases.get(db);
  if (!done) databases.set(db, done = new Set());
  const cacheKey = `${key}:${version}`;
  if (done.has(cacheKey)) return;
  const existing = await readSchemaVersion(db, key);
  if (existing !== null && existing >= version) {
    done.add(cacheKey);
    return;
  }
  try {
    await db.batch([
      ...statements.map((sql) => db.prepare(sql)),
      db.prepare('INSERT INTO schema_meta (key, v) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET v = MAX(schema_meta.v, excluded.v)').bind(key, version),
    ]);
  } catch (err) {
    // 另一实例或并发请求可能已完成同一升级（如 ADD COLUMN）；只有版本已确认足够高才视作成功。
    const current = await readSchemaVersion(db, key);
    if (current === null || current < version) throw err;
  }
  done.add(cacheKey);
}
