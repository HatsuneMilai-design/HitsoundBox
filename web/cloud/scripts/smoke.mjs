/**
 * smoke.mjs — 阶段 1+2 本地模拟验证（不起 wrangler/端口，直接用 miniflare 内存实例）。
 *
 * 流程：
 *   1. esbuild 把 src/worker.ts 与 src/guards.ts 打成 .smoke/*.mjs（ESM）
 *   2. Miniflare 起内存 D1 / R2 / ASSETS stub（主实例配 OAuth 打桩；第二实例开 OSU_MOCK_AUTH）
 *   3. D1 执行 migrations/0001_init.sql + 插入测试夹具（用户/库/文件/评论/版本/评分/收藏/会话/角色）
 *   4. R2 放入 data/audio.json、data/tree.json、音频、封面与版本快照夹具
 *   5. 逐端点 dispatchFetch 断言（阶段 1 只读 + 阶段 2 auth/社交/库管理），全过才 exit 0
 *
 * 运行：npm run smoke（在 cloud/ 目录下）
 */
import './smoke-environment.mjs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { runDesktopAuthSmoke } from './desktop-auth-smoke.mjs';
import * as esbuild from 'esbuild';
import { zipSync, unzipSync } from 'fflate';
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash as smokeSha, randomUUID } from 'node:crypto';
import { sharedBuildOpts, localBuildOpts, copyWasmTo } from './build.mjs';

const sha256hex = (s) => smokeSha('sha256').update(s).digest('hex');

const CLOUD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_ROOT = path.resolve(CLOUD_DIR, '..');

// ── 1. 打包 worker（与生产同一套 esbuild 配置：embind/xz/7z 补丁 + wasm external）
const SMOKE_DIR = path.join(CLOUD_DIR, '.smoke');
mkdirSync(SMOKE_DIR, { recursive: true });
await esbuild.build({
  entryPoints: [path.join(CLOUD_DIR, 'src/worker.ts')],
  outfile: path.join(SMOKE_DIR, 'worker.mjs'),
  ...sharedBuildOpts,
  logLevel: 'silent',
});
copyWasmTo(SMOKE_DIR); // → .smoke/wasm/*.wasm（CompiledWasm 模块）
// 仅本机 mock 实例使用独立开发 bundle，正式实例即使误配变量也不存在该路由。
await esbuild.build({
  entryPoints: [path.join(CLOUD_DIR, 'src/worker.ts')],
  outfile: path.join(SMOKE_DIR, 'worker-local.mjs'),
  ...localBuildOpts,
  logLevel: 'silent',
});
// guards.ts 单独打包：smoke 里直接 import 做 requireAuth/requireRole 单元级断言
await esbuild.build({
  entryPoints: [path.join(CLOUD_DIR, 'src/guards.ts')],
  outfile: path.join(SMOKE_DIR, 'guards.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  logLevel: 'silent',
});

// hotQueries.ts 单独打包：热点 SQL 的 EXPLAIN QUERY PLAN 守卫（2026-10-09 省额度）
await esbuild.build({
  entryPoints: [path.join(CLOUD_DIR, 'src/hotQueries.ts')],
  outfile: path.join(SMOKE_DIR, 'hotQueries.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  logLevel: 'silent',
});

// worker 模块清单：bundle + CompiledWasm（archiveReader 的解压内核）
const workerModules = (entry = 'worker.mjs') => [
  { type: 'ESModule', path: path.join(SMOKE_DIR, entry) },
  { type: 'CompiledWasm', path: path.join(SMOKE_DIR, 'wasm/unrar.wasm') },
  { type: 'CompiledWasm', path: path.join(SMOKE_DIR, 'wasm/7zz.wasm') },
  { type: 'CompiledWasm', path: path.join(SMOKE_DIR, 'wasm/xz.wasm') },
];

// archiveReader 单元探针（阶段 4：格式识别矩阵 + 各格式解压正确性硬断言）
await esbuild.build({
  entryPoints: [path.join(CLOUD_DIR, 'scripts/probe-reader.mjs')],
  outfile: path.join(SMOKE_DIR, 'probe-reader.bundle.mjs'),
  ...sharedBuildOpts,
  loader: {
    '.rar': 'binary',
    '.7z': 'binary',
    '.xz': 'binary',
    '.bz2': 'binary',
    '.tar': 'binary',
    '.gz': 'binary',
  },
  logLevel: 'silent',
});
const mfProbe = new Miniflare(
  convertV4MiniflareOptions({
    modules: [
      { type: 'ESModule', path: path.join(SMOKE_DIR, 'probe-reader.bundle.mjs') },
      { type: 'CompiledWasm', path: path.join(SMOKE_DIR, 'wasm/unrar.wasm') },
      { type: 'CompiledWasm', path: path.join(SMOKE_DIR, 'wasm/7zz.wasm') },
      { type: 'CompiledWasm', path: path.join(SMOKE_DIR, 'wasm/xz.wasm') },
    ],
    compatibilityDate: '2026-09-20',
  }),
);

// ── 2. miniflare 实例（v5 构造器改为 workers+config 形态；这里沿用 v4 式选项
//        经 convertV4MiniflareOptions 转换，D1/R2 内存模拟 + ASSETS stub）───────

// 静态资产 stub：/index.html 与 /assets/app.js 命中，其余 404（用于验证 SPA fallback）
const assetsStub = async (request) => {
  const p = new URL(request.url).pathname;
  if (p === '/index.html') {
    return new Response('<!doctype html>spa-index', { headers: { 'Content-Type': 'text/html' } });
  }
  if (p === '/assets/app.js') {
    return new Response('console.log(1)', { headers: { 'Content-Type': 'text/javascript' } });
  }
  if (/^\/samples\/official\/v2\/(normal|soft|drum|taiko|spinner|ui|countdown|other)\/[a-z0-9-]+\.(wav|mp3)$/.test(p)) {
    try {
      const bytes = readFileSync(path.join(PROJECT_ROOT, 'public', p));
      return new Response(request.method === 'HEAD' ? null : bytes, {
        headers: { 'Content-Type': p.endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav', 'Content-Length': String(bytes.length) },
      });
    } catch {
      return new Response('not found', { status: 404 });
    }
  }
  return new Response('not found', { status: 404 });
};

// osu! 外发请求打桩（OAuth token/me + 谱面元数据），worker 内全部 fetch 都经这里。
// 注意：主实例配了 OSU_CLIENT_ID/SECRET → fetchBeatmapInfo 走 API 路径
// （/api/v2/beatmapsets/<id> 返回 JSON）；/beatmapsets/<id> 的 HTML og: 分支留作对照。
const osuStub = async (request) => {
  const u = new URL(request.url);
  if (u.hostname === 'osu.ppy.sh' && u.pathname === '/api/v2/beatmapsets/search') {
    const setId = u.searchParams.has('cursor_string') ? 39806 : 39804;
    return Response.json({ beatmapsets: [{
      id: setId, user_id: 12345, title: `Official search ${setId}`, artist: 'Camellia', creator: 'LasseMapper',
      tags: 'instrumental speedcore rhythm game', genre_id: 10, language_id: 5, status: 'ranked', bpm: 220,
      beatmaps: [{ id: setId + 400000, beatmapset_id: setId, mode: 'osu', difficulty_rating: 5.4, version: 'Insane' }],
    }], cursor_string: setId === 39804 ? 'bmV4dA' : null, total: 2 });
  }
  if (u.hostname !== 'osu.ppy.sh') return new Response('not found', { status: 404 });
  if (u.pathname === '/oauth/token') {
    return Response.json({ access_token: 'stub-token', expires_in: 3600 });
  }
  if (u.pathname === '/api/v2/me') {
    return Response.json({
      id: 424242,
      username: 'OAuthUser',
      avatar_url: 'https://a.ppy.sh/424242',
      country: { code: 'CN' },
      statistics: { pp: 1234.5, accuracy: 0.987, global_rank: 5678 },
    });
  }
  if (u.pathname === '/api/v2/beatmapsets/39804') {
    return Response.json({
      id: 39804, user_id: 12345, title: 'Ghost',
      artist: 'Camellia',
      creator: 'LasseMapper',
      tags: 'instrumental speedcore rhythm game',
      genre: { id: 10, name: 'Electronic' },
      language: { id: 5, name: 'Instrumental' },
      bpm: 220,
      covers: { card: 'https://img/card.jpg' },
      beatmaps: [{ id: 777001, beatmapset_id: 39804, mode: 'osu', difficulty_rating: 5.4, version: 'Insane' }],
    });
  }
  if (u.pathname === '/api/v2/beatmapsets/39805') {
    // 多难度谱面集（2026-10-12 推荐时选难度）：故意乱序 + 混入 taiko，检查排序与严格取难度。
    return Response.json({
      id: 39805,
      title: 'Multi',
      artist: 'Various',
      creator: 'SetMapper',
      bpm: 180,
      covers: { card: 'https://img/multi.jpg' },
      beatmaps: [
        { id: 880003, mode: 'osu', difficulty_rating: 6.1, version: 'Extra' },
        { id: 880004, mode: 'taiko', difficulty_rating: 3.0, version: 'Oni' },
        { id: 880001, mode: 'osu', difficulty_rating: 2.2, version: 'Normal' },
      ],
    });
  }
  if (u.pathname === '/beatmapsets/39804') {
    return new Response(
      '<html><head><meta property="og:title" content="Camellia - Ghost">' +
        '<meta property="og:image" content="https://img/card.jpg"></head><body></body></html>',
      { headers: { 'Content-Type': 'text/html' } },
    );
  }
  return new Response('not found', { status: 404 });
};

const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: workerModules(),
    compatibilityDate: '2026-09-20',
    d1Databases: { DB: 'smoke-db' },
    r2Buckets: { SOUNDS: 'smoke-sounds' },
    bindings: {
      // OAuth 已配置（测试真实回调链）；正式 bundle 即使误配 mock 变量也必须关闭。
      OSU_MOCK_AUTH: '1',
      OSU_CLIENT_ID: 'stub-client-id',
      OSU_CLIENT_SECRET: 'stub-client-secret',
      OSU_REDIRECT_URI: 'http://smoke.local/api/auth/osu/callback',
      // 限流（D1 计数）在主实例关闭：smoke 同一用户一分钟内有上百次写操作；限流本身由 mfRate 实例单独断言
      RATE_LIMITS: 'off',
      // 边缘缓存在主实例关闭：各断言之间直接改 D1 / R2，不能有缓存；缓存本身由 mfEdge 实例单独断言（2026-10-09）
      EDGE_CACHE: 'off',
      // 注意：ADMIN_OSU_IDS 别名只在 guards 单元断言里覆盖（自建 env），
      // 主实例故意不配 —— 否则 Other(555) 会变 admin，「他人 403」断言全失效
    },
    outboundService: osuStub,
    serviceBindings: { ASSETS: assetsStub },
  }),
);

// 第二个实例：仅用于验证 OSU_MOCK_AUTH=1 时的假登录链（与主实例完全隔离）
const mfMock = new Miniflare(
  convertV4MiniflareOptions({
    modules: workerModules('worker-local.mjs'),
    compatibilityDate: '2026-09-20',
    d1Databases: { DB: 'smoke-db-mock' },
    r2Buckets: { SOUNDS: 'smoke-sounds-mock' },
    bindings: { OSU_MOCK_AUTH: '1', RATE_LIMITS: 'off' },
    serviceBindings: { ASSETS: assetsStub },
  }),
);

const BASE = 'http://smoke.local';
const MOCK_BASE = 'http://127.0.0.1:8787';
const d1 = await mf.getD1Database('DB');
const r2 = await mf.getR2Bucket('SOUNDS');
// Physical audio objects may now be content references; byte assertions inspect the referenced immutable bytes.
async function readStoredAudio(bucket,key) {
  const object=await bucket.get(key);
  if(object?.customMetadata?.['osl-shared-sound']!=='v1') return object;
  const sha=object.customMetadata['osl-sha256'];
  if(!/^[a-f0-9]{64}$/.test(sha??'')) throw new Error('Invalid shared sound pointer in smoke');
  await object.body.cancel();
  return bucket.get('shared-sounds/sha256/'+sha);
}

// ── 3. D1 种子：schema + 夹具 ────────────────────────────────────────────────
// 注：miniflare v5 alpha 的 D1 exec 对多语句/注释的切分有 bug，这里手工按
// 「行尾分号」切成单条语句逐条 prepare().run()；迁移文件本身保持标准 SQL，
// 由 wrangler d1 migrations apply 消费（其自带迁移解析器支持注释与多语句）。
const migrationSql = readFileSync(path.join(CLOUD_DIR, 'migrations/0001_init.sql'), 'utf8')
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n');
const migrationStmts = migrationSql
  .split(/;\s*(?:\n|$)/)
  .map((s) => s.trim())
  .filter(Boolean);
const applyBaseMigration = async (db) => {
  for (const s of migrationStmts) await db.prepare(s).run();
};
// 既有路由矩阵保留单一泛型官方库及原 library id，分类迁移由独立实例验证。
// 此夹具明确不是 Lasse 官方库：真实 Lasse 另建为普通用户。
const applyMigration = async (db) => {
  await applyBaseMigration(db);
  const columns = (await db.prepare('PRAGMA table_info(libraries)').all()).results;
  if (!columns.some((c) => c.name === 'sound_storage')) {
    await db.prepare("ALTER TABLE libraries ADD COLUMN sound_storage TEXT NOT NULL DEFAULT ''").run();
  }
  await db.batch([
    db.prepare("UPDATE users SET osu_id = 900896613, username = 'osu!', profile_url = '', avatar = '', is_system_user = 1 WHERE osu_id = 896613"),
    db.prepare("INSERT INTO users (osu_id, username, avatar, profile_url, is_system_user) VALUES (896613, 'Lasse', 'https://a.ppy.sh/896613', 'https://osu.ppy.sh/users/896613', 0)"),
    db.prepare("UPDATE libraries SET sound_storage = 'sounds' WHERE is_system = 1"),
    db.prepare('CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, v INTEGER NOT NULL)'),
    db.prepare("INSERT INTO schema_meta (key, v) VALUES ('library-classification', 1) ON CONFLICT(key) DO UPDATE SET v = 1"),
  ]);
};

// 新建环境应用完整迁移链；CREATE TRIGGER 的内层分号不能切成独立语句。
const applyAllMigrations = async (db) => {
  const names = readdirSync(path.join(CLOUD_DIR, 'migrations')).filter((n) => /^\d+.*\.sql$/.test(n)).sort();
  for (const name of names) {
    let statement = '';
    let trigger = false;
    for (const line of readFileSync(path.join(CLOUD_DIR, 'migrations', name), 'utf8').split('\n')) {
      if (!line.trim() || line.trim().startsWith('--')) continue;
      statement += line + '\n';
      if (/^\s*CREATE\s+TRIGGER\b/i.test(statement)) trigger = true;
      if (!/;\s*$/.test(line) || (trigger && !/^\s*END;\s*$/i.test(line))) continue;
      await db.prepare(statement.trim()).run();
      statement = '';
      trigger = false;
    }
    if (statement.trim()) throw new Error(`迁移 ${name} 存在未结束的语句`);
  }
};
await applyMigration(d1);

// 用户：Lasse(id=1) 已由迁移种子插入；再加两个普通用户
await d1.exec(`
INSERT INTO users (osu_id, username, avatar) VALUES (12345, 'Tester', 'https://a.ppy.sh/12345');
INSERT INTO users (osu_id, username, avatar) VALUES (555, 'Other', 'https://a.ppy.sh/555');
`);
const testerId = (await d1.prepare(`SELECT id FROM users WHERE osu_id = 12345`).first()).id;
const otherId = (await d1.prepare(`SELECT id FROM users WHERE osu_id = 555`).first()).id;
const officialId = (await d1.prepare(`SELECT id FROM libraries WHERE is_system = 1`).first()).id;

// 库：2=公开已审 3=私有 4=待审 5=管理员隐藏（owner 均为 Tester）
await d1
  .prepare(
    `INSERT INTO libraries (owner_id, library_name, visibility, verification_status, version)
     VALUES (?, 'TestLib', 'public', 'verified', '1.0')`,
  )
  .bind(testerId)
  .run();
const testLibId = Number(
  (await d1.prepare(`SELECT id FROM libraries WHERE library_name = 'TestLib'`).first()).id,
);
await d1
  .prepare(`INSERT INTO libraries (owner_id, library_name, visibility) VALUES (?, 'PrivateLib', 'private')`)
  .bind(testerId)
  .run();
await d1
  .prepare(
    `INSERT INTO libraries (owner_id, library_name, visibility, verification_status)
     VALUES (?, 'PendingLib', 'public', 'pending')`,
  )
  .bind(testerId)
  .run();
await d1
  .prepare(
    `INSERT INTO libraries (owner_id, library_name, visibility, status) VALUES (?, 'HiddenLib', 'public', 'hidden')`,
  )
  .bind(testerId)
  .run();
const hiddenLibId = Number(
  (await d1.prepare(`SELECT id FROM libraries WHERE library_name = 'HiddenLib'`).first()).id,
);

// 阶段 2 角色用户：admin / superadmin / suspended / banned
await d1.batch([
  d1.prepare(`INSERT INTO users (osu_id, username, role) VALUES (999, 'Admin', 'admin')`),
  d1.prepare(`INSERT INTO users (osu_id, username, role) VALUES (998, 'SuperAdmin', 'superadmin')`),
  d1.prepare(
    `INSERT INTO users (osu_id, username, status, status_reason) VALUES (997, 'Susp', 'suspended', 'test')`,
  ),
  d1.prepare(
    `INSERT INTO users (osu_id, username, status, status_reason) VALUES (996, 'Banned', 'banned', '违规')`,
  ),
]);
const adminId = (await d1.prepare(`SELECT id FROM users WHERE osu_id = 999`).first()).id;
const superId = (await d1.prepare(`SELECT id FROM users WHERE osu_id = 998`).first()).id;
const suspId = (await d1.prepare(`SELECT id FROM users WHERE osu_id = 997`).first()).id;
const bannedId = (await d1.prepare(`SELECT id FROM users WHERE osu_id = 996`).first()).id;

// HiddenLib 的级联删除夹具：每个声明了 ON DELETE CASCADE 的子表各一行
// （favorites 按 target_id 文本引用、原实现就不级联，不在此夹具内——见 DESIGN.md）
await d1.batch([
  d1.prepare(
    `INSERT INTO library_files (library_id, filename, path, category, format, size, duration)
     VALUES (?, 'dead.wav', 'dead.wav', '', 'wav', 5, 0.1)`,
  ).bind(hiddenLibId),
  d1.prepare(`INSERT INTO comments (user_id, library_id, content) VALUES (?, ?, 'bye')`).bind(
    otherId,
    hiddenLibId,
  ),
  d1.prepare(`INSERT INTO ratings (user_id, library_id, score) VALUES (?, ?, 4)`).bind(
    otherId,
    hiddenLibId,
  ),
  d1.prepare(
    `INSERT INTO library_versions (library_id, version, notes, file_changes)
     VALUES (?, '1.0', 'init', '[{"path":"dead.wav","size":5}]')`,
  ).bind(hiddenLibId),
  d1.prepare(`INSERT INTO library_tags (library_id, tag) VALUES (?, 'old')`).bind(hiddenLibId),
]);

// 文件 / 评论 / 版本 / 评分 / 收藏 / 统计 / 标签 / 关注
await d1
  .prepare(
    `INSERT INTO library_files (library_id, filename, path, category, format, size, duration)
     VALUES (?, 'cursor-click.wav', 'Cursor/cursor-click.wav', 'Cursor', 'wav', 100, 0.1),
            (?, 'cursor-hover.wav', 'Cursor/cursor-hover.wav', 'Cursor', 'wav', 100, 0.2),
            (?, 'kick.wav', 'kick.wav', 'Drums', 'wav', 10, 0.5)`,
  )
  .bind(officialId, officialId, testLibId)
  .run();
await d1
  .prepare(`INSERT INTO comments (user_id, library_id, content) VALUES (?, ?, 'nice pack')`)
  .bind(otherId, testLibId)
  .run();
await d1
  .prepare(
    `INSERT INTO library_versions (library_id, version, notes, file_changes)
     VALUES (?, '1.0', 'init', '[{"path":"kick.wav","size":10}]')`,
  )
  .bind(testLibId)
  .run();
await d1.prepare(`INSERT INTO ratings (user_id, library_id, score) VALUES (?, ?, 5)`).bind(otherId, testLibId).run();
await d1
  .prepare(`INSERT INTO favorites (user_id, target_type, target_id) VALUES (?, 'library', ?)`)
  .bind(otherId, String(testLibId))
  .run();
await d1.prepare(`INSERT INTO library_stats (library_id, downloads) VALUES (?, 3)`).bind(testLibId).run();
await d1.prepare(`INSERT INTO file_tags (library_id, path, tag) VALUES (?, 'kick.wav', 'kick')`).bind(testLibId).run();
await d1.prepare(`INSERT INTO library_tags (library_id, tag) VALUES (?, 'drums')`).bind(testLibId).run();
await d1.prepare(`INSERT INTO follows (follower_id, followee_id) VALUES (?, ?)`).bind(testerId, otherId).run();
// 会话：有效 + 已过期 + 阶段 2 各角色
await d1.batch([
  d1.prepare(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`,
  ).bind(sha256hex('test-token'), testerId),
  d1.prepare(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '-1 day'))`,
  ).bind(sha256hex('expired-token'), testerId),
  d1.prepare(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`,
  ).bind(sha256hex('other-token'), otherId),
  d1.prepare(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`,
  ).bind(sha256hex('admin-token'), adminId),
  d1.prepare(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`,
  ).bind(sha256hex('super-token'), superId),
  d1.prepare(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`,
  ).bind(sha256hex('susp-token'), suspId),
  d1.prepare(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`,
  ).bind(sha256hex('banned-token'), bannedId),
]);

// ── 4. R2 种子 ───────────────────────────────────────────────────────────────
const synthSmokeWav = (freq, sec = 0.1, rate = 16000) => {
  const n = Math.max(1, Math.round(sec * rate));
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * 10000), 44 + i * 2);
  }
  return b;
};
const clickWav = synthSmokeWav(960, 0.1);
const hoverWav = synthSmokeWav(720, 0.2);
const fakeWav = (label) =>
  Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.from(label)]);

await r2.put('sounds/Cursor/cursor-click.wav', clickWav);
await r2.put('sounds/Cursor/cursor-hover.wav', hoverWav);
await r2.put('sounds/test #dir/with space&x.wav', fakeWav('special-chars'));
await r2.put('extra/extra-hit.wav', fakeWav('overlay'));
await r2.put(`community/${testLibId}/kick.wav`, fakeWav('kick'));
// 阶段 2 夹具：TestLib 的 v9.9 版本快照（供 restore）；HiddenLib 的音频（供删除级联）
const oldKick = fakeWav('old-kick');
const oldSha = smokeSha('sha256').update(oldKick).digest('hex');
const canonicalKick = await r2.put('shared-sounds/sha256/'+oldSha,oldKick,{sha256:oldSha});
await r2.put(`community/${testLibId}/versions/9.9/kick.wav`,
  JSON.stringify({kind:'osl-shared-sound',version:1,sha256:oldSha,size:oldKick.length}),
  {customMetadata:{'osl-shared-sound':'v1','osl-sha256':oldSha,'osl-size':String(oldKick.length),'osl-content-etag':canonicalKick.etag}});
await r2.put(`community/${hiddenLibId}/dead.wav`, fakeWav('dead'));
await r2.put(
  'data/audio.json',
  JSON.stringify({
    sounds: [
      { path: 'Cursor/cursor-click.wav', name: 'cursor-click', category: 'Cursor', format: 'wav', size: clickWav.length, duration: 0.1 },
      { path: 'Cursor/cursor-hover.wav', name: 'cursor-hover', category: 'Cursor', format: 'wav', size: hoverWav.length, duration: 0.2 },
    ],
  }),
);
await r2.put('data/tree.json', JSON.stringify({ name: 'Sounds', children: [{ name: 'Cursor', children: [] }] }));

// ── 5. 断言框架 ──────────────────────────────────────────────────────────────
let pass = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures.push(`${name}: ${err.message}`);
    console.log(`  FAIL ${name}: ${err.message}`);
  }
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg ?? 'assertion failed');
}
function eq(got, want, msg) {
  if (got !== want) throw new Error(`${msg ?? 'eq'} — expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}
const fetchJson = async (p, init) => {
  const r = await mf.dispatchFetch(BASE + p, init);
  let body = null;
  try {
    body = await r.json();
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body, headers: r.headers };
};
// 指定 miniflare 实例的版本（mfMock 用）
const fetchJsonOn = async (instance, p, init) => {
  const r = await instance.dispatchFetch(MOCK_BASE + p, init);
  let body = null;
  try {
    body = await r.json();
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body, headers: r.headers };
};
const AUTH = { headers: { Cookie: 'osl_session=test-token' } };
const OTHER = { headers: { Cookie: 'osl_session=other-token' } };
const ADMIN = { headers: { Cookie: 'osl_session=admin-token' } };
const SUPER = { headers: { Cookie: 'osl_session=super-token' } };
const SUSP = { headers: { Cookie: 'osl_session=susp-token' } };
const BANNED = { headers: { Cookie: 'osl_session=banned-token' } };
const jsonPost = (body, init = {}) => ({
  method: 'POST',
  ...init,
  headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  body: JSON.stringify(body),
});
const cancelScanned = async (uploadId, auth = AUTH, instance = mf) => {
  eq((await fetchJsonOn(instance, `/api/uploads/${uploadId}`, { method: 'DELETE', headers: auth.headers })).status, 200, '经账号取消扫描并回收预留');
};
const liveFileKey = (lib, relativePath) => `${lib.active_prefix || (lib.sound_storage === 'sounds' ? 'sounds/' : `community/${lib.id}/`)}${relativePath}`;

// ── 6. 逐端点断言 ────────────────────────────────────────────────────────────
console.log('smoke（阶段 1+2）：逐端点断言开始\n');

await check('GET /api/health → {ok:true}', async () => {
  const r = await fetchJson('/api/health');
  eq(r.status, 200, 'status');
  eq(r.body.ok, true, 'body.ok');
});

// 编辑器变速不变调 = signalsmith-stretch：blob: URL 加载 AudioWorklet 模块 + 编译内嵌 WASM。
// script-src 必须放行这两项（否则静默回退变调），但仍不许 JS eval / 内联脚本。
await check('CSP：script-src 放行 wasm-unsafe-eval + blob:（time-stretch），不放 unsafe-eval/inline', async () => {
  const r = await fetchJson('/api/health');
  const csp = r.headers.get('Content-Security-Policy') ?? '';
  const scriptSrc = (/(?:^|;\s*)script-src ([^;]*)/.exec(csp)?.[1] ?? '').split(/\s+/);
  ok(scriptSrc.includes("'self'"), "script-src 含 'self'");
  ok(scriptSrc.includes("'wasm-unsafe-eval'"), "script-src 含 'wasm-unsafe-eval'");
  ok(scriptSrc.includes('blob:'), 'script-src 含 blob:');
  ok(!scriptSrc.includes("'unsafe-eval'"), "script-src 不含 'unsafe-eval'");
  ok(!scriptSrc.includes("'unsafe-inline'"), "script-src 不含 'unsafe-inline'");
  ok(csp.includes("object-src 'none'") && csp.includes("frame-ancestors 'none'"), '其余指令不变');
});

// 编辑器内嵌音效（.osz 自带的自定义音效等）以 blob: ObjectURL 经 fetch 取字节解码：
// connect-src 必须放行 blob:，否则线上这些音效全部取不到、静默回退默认（2026-10-08）。
await check('CSP：保留内嵌音效并仅放行选定谱面镜像', async () => {
  const r = await fetchJson('/api/health');
  const csp = r.headers.get('Content-Security-Policy') ?? '';
  const connectSrc = (/(?:^|;\s*)connect-src ([^;]*)/.exec(csp)?.[1] ?? '').split(/\s+/);
  ok(connectSrc.includes("'self'"), "connect-src 含 'self'");
  ok(connectSrc.includes('blob:'), 'connect-src 含 blob:');
  eq(connectSrc.join(' '), "'self' blob: https://api.sayobot.cn https://txy1.sayobot.cn https://*.sayobot.cn:25225 https://osu.direct https://storage.osu.direct https://live.hitsoundbox.com wss://live.hitsoundbox.com", '镜像来源精确限制');
});

// 谱面推荐卡片直连 ppy 官方外站：封面 assets.ppy.sh、试听 b.ppy.sh/preview。缺任一项线上卡片无背景 /
// 试听无声（2026-10-09 线上控制台两者均报 CSP 拦截）。只放行确切域名。
await check('CSP：img-src 放行 assets.ppy.sh（谱面封面）、media-src 放行 b.ppy.sh（谱面试听），不放通配', async () => {
  const r = await fetchJson('/api/health');
  const csp = r.headers.get('Content-Security-Policy') ?? '';
  const imgSrc = (/(?:^|;\s*)img-src ([^;]*)/.exec(csp)?.[1] ?? '').split(/\s+/);
  const mediaSrc = (/(?:^|;\s*)media-src ([^;]*)/.exec(csp)?.[1] ?? '').split(/\s+/);
  ok(imgSrc.includes('https://a.ppy.sh'), 'img-src 含 a.ppy.sh（头像）');
  ok(imgSrc.includes('https://assets.ppy.sh'), 'img-src 含 assets.ppy.sh（谱面封面）');
  ok(mediaSrc.includes('https://b.ppy.sh'), 'media-src 含 b.ppy.sh（谱面试听）');
  ok(![...imgSrc, ...mediaSrc].some((s) => s === '*' || s === 'https:' || s.includes('*.')), '不放通配');
});

await check('GET /api/sounds → audio.json 透传', async () => {
  const r = await fetchJson('/api/sounds');
  eq(r.status, 200, 'status');
  eq(r.body.sounds.length, 2, 'sounds.length');
  eq(r.body.sounds[0].path, 'Cursor/cursor-click.wav');
});

await check('GET /api/tree → tree.json 透传', async () => {
  const r = await fetchJson('/api/tree');
  eq(r.status, 200, 'status');
  eq(r.body.name, 'Sounds');
});

await check('GET /api/settings → 默认值（上传 200MB、三种格式、开关全开）', async () => {
  const r = await fetchJson('/api/settings');
  eq(r.status, 200, 'status');
  eq(r.body.uploadMaxMB, 200);
  eq(r.body.allowedFormats.join(','), 'wav,ogg,mp3');
  eq(r.body.commentsEnabled, true);
  eq(r.body.reviewMode, 'reupload');
});

await check('GET /api/libraries → 公开列表（官方在前；pending/hidden/private 不出现）', async () => {
  const r = await fetchJson('/api/libraries');
  eq(r.status, 200, 'status');
  const ids = r.body.libraries.map((l) => l.id);
  eq(ids[0], officialId, '官方库排第一（is_system DESC）');
  ok(ids.includes(testLibId), '含公开已审库');
  ok(!ids.includes(3) && !ids.includes(4) && !ids.includes(5), '私有/待审/隐藏库不可见');
  const t = r.body.libraries.find((l) => l.id === testLibId);
  eq(t.owner_username, 'Tester', 'owner_username');
  eq(t.avg_rating, 5, 'avg_rating');
  eq(t.downloads, 3, 'downloads');
  eq(t.favorite_count, 1, 'favorite_count');
  eq(t.file_count, 1, 'file_count');
});

await check('GET /api/libraries?query=testlib → 名称过滤', async () => {
  const r = await fetchJson('/api/libraries?query=testlib');
  eq(r.body.libraries.length, 1, 'length');
  eq(r.body.libraries[0].id, testLibId);
});

await check('取消社区热榜接口 → 404', async () => {
  eq((await fetchJson('/api/libraries/popular')).status, 404);
});

await check('GET /api/libraries/<官方> → is_system + owner osu! + files 带 tags 数组', async () => {
  const r = await fetchJson(`/api/libraries/${officialId}`);
  eq(r.status, 200, 'status');
  eq(r.body.library.is_system, 1);
  eq(r.body.library.favorite_count, 0);
  eq(r.body.library.downloads, 0);
  eq(r.body.owner.username, 'osu!');
  eq(r.body.owner.osu_id, 900896613);
  eq(r.body.files.length, 2);
  ok(Array.isArray(r.body.files[0].tags), 'files[].tags 是数组');
});

await check('GET /api/libraries/<社区> → 社交统计 + 文件标签', async () => {
  const r = await fetchJson(`/api/libraries/${testLibId}`);
  eq(r.body.library.avg_rating, 5);
  eq(r.body.library.rating_count, 1);
  eq(r.body.library.favorite_count, 1);
  eq(r.body.library.downloads, 3);
  eq(r.body.files[0].tags[0], 'kick');
});

await check('GET /api/libraries/abc 与 /999 → 404 音效库不存在', async () => {
  eq((await fetchJson('/api/libraries/abc')).status, 404);
  const r = await fetchJson('/api/libraries/999');
  eq(r.status, 404);
  eq(r.body.error, '音效库不存在');
});

await check('私有库：匿名 404 / 库主会话 200', async () => {
  eq((await fetchJson('/api/libraries/3')).status, 404, '匿名 404');
  const r = await fetchJson('/api/libraries/3', AUTH);
  eq(r.status, 200, '库主可见');
  eq(r.body.library.library_name, 'PrivateLib');
});

await check('待审库：匿名 404 / 库主 200；隐藏库：匿名 404 / 库主 200', async () => {
  eq((await fetchJson('/api/libraries/4')).status, 404, 'pending 匿名 404');
  eq((await fetchJson('/api/libraries/4', AUTH)).status, 200, 'pending 库主可见');
  eq((await fetchJson('/api/libraries/5')).status, 404, 'hidden 匿名 404');
  eq((await fetchJson('/api/libraries/5', AUTH)).status, 200, 'hidden 库主可见');
});

await check('GET /api/libraries/mine：匿名 401 / 会话 200 且含私有待审隐藏', async () => {
  const r401 = await fetchJson('/api/libraries/mine');
  eq(r401.status, 401);
  eq(r401.body.error, '请先登录');
  const r = await fetchJson('/api/libraries/mine', AUTH);
  eq(r.status, 200);
  const names = r.body.libraries.map((l) => l.library_name).sort();
  eq(names.join(','), 'HiddenLib,PendingLib,PrivateLib,TestLib');
});

await check('过期会话：返回 401 且服务端顺手删除该行', async () => {
  const r = await fetchJson('/api/libraries/mine', { headers: { Cookie: 'osl_session=expired-token' } });
  eq(r.status, 401);
  const row = await d1.prepare(`SELECT token FROM sessions WHERE token = ?`).bind(sha256hex('expired-token')).first();
  eq(row, null, '过期会话已删除');
});

await check('GET /api/libraries/<id>/comments → 评论 + user 对象；待审库匿名 404', async () => {
  const r = await fetchJson(`/api/libraries/${testLibId}/comments`);
  eq(r.status, 200);
  eq(r.body.comments.length, 1);
  eq(r.body.comments[0].content, 'nice pack');
  eq(r.body.comments[0].user.username, 'Other');
  eq(r.body.comments[0].user.osu_id, 555);
  eq((await fetchJson('/api/libraries/4/comments')).status, 404, '待审库评论匿名 404');
});

await check('GET /api/libraries/<id>/versions → file_count 从 file_changes 数组推导', async () => {
  const r = await fetchJson(`/api/libraries/${testLibId}/versions`);
  eq(r.status, 200);
  eq(r.body.current, '1.0');
  eq(r.body.versions.length, 1);
  eq(r.body.versions[0].file_count, 1, 'file_changes 数组 → length');
  ok(Array.isArray(r.body.versions[0].file_changes), 'file_changes 已解析');
  eq((await fetchJson('/api/libraries/4/versions')).status, 404, '待审库版本匿名 404');
});

await check('D1 搜索长词和通配字符不超过 LIKE 模式限制', async () => {
  for (const term of ['鼓'.repeat(17), 'a'.repeat(49), '_%'.repeat(20)]) {
    const response = await fetchJson('/api/search?q=' + encodeURIComponent(term));
    eq(response.status, 200);
    eq(response.body.files.length, 0);
  }
});

await check('GET /api/search?q=cursor → 命中官方文件（official:true）', async () => {
  const r = await fetchJson('/api/search?q=cursor');
  eq(r.status, 200);
  eq(r.body.files.length, 2, '两个 cursor 文件');
  eq(r.body.files[0].official, true);
  eq(r.body.files[0].libraryName, 'Official Default Library');
});

await check('GET /api/search 多种：库名/标签过滤/数字 osu_id/空 q', async () => {
  const byName = await fetchJson('/api/search?q=testlib');
  eq(byName.body.libraries.length, 1);
  eq(byName.body.libraries[0].name, 'TestLib');
  eq(byName.body.libraries[0].is_system, false);
  eq(byName.body.libraries[0].owner.username, 'Tester');
  const byTag = await fetchJson('/api/search?q=testlib&tag=drums');
  eq(byTag.body.libraries.length, 1, 'tag=drums 命中');
  const noTag = await fetchJson('/api/search?q=testlib&tag=nope');
  eq(noTag.body.libraries.length, 0, 'tag=nope 不命中');
  const byOsu = await fetchJson('/api/search?q=12345');
  ok(byOsu.body.users.some((u) => u.username === 'Tester'), '数字 q 命中 osu_id');
  const empty = await fetchJson('/api/search?q=');
  eq(empty.body.files.length + empty.body.libraries.length + empty.body.users.length, 0, '空 q 全空');
});

await check('额度：文件scope保留音效结果、跳过库和用户结果，搜索HEAD无正文', async () => {
  const all = await fetchJson('/api/search?q=cursor');
  const scoped = await fetchJson('/api/search?q=cursor&scope=files');
  eq(scoped.status, 200);
  eq(JSON.stringify(scoped.body.files), JSON.stringify(all.body.files), '同样的音效结果');
  eq(scoped.body.libraries.length + scoped.body.users.length, 0, '不查询其他结果');
  const unknown = await fetchJson('/api/search?q=testlib&scope=unknown');
  eq(unknown.body.libraries.length, 1, '未知scope兼容默认全部');
  const head = await mf.dispatchFetch(`${BASE}/api/search?q=cursor`, { method: 'HEAD' });
  eq(head.status, 200);
  eq((await head.arrayBuffer()).byteLength, 0, 'HEAD无正文');
});

await check('GET /api/users/<osuId> → 用户主页（匿名只看公开库）', async () => {
  const r = await fetchJson('/api/users/12345');
  eq(r.status, 200);
  eq(r.body.user.username, 'Tester');
  eq(r.body.user.is_system_user, false);
  eq(r.body.user.following_count, 1, 'Tester 关注了 Other');
  eq(r.body.user.follower_count, 0);
  eq(r.body.user.is_following, false);
  eq(r.body.libraries.length, 1, '匿名只见 TestLib');
  eq(r.body.libraries[0].library_name, 'TestLib');
  ok(Array.isArray(r.body.recommendations), 'recommendations 数组');
});

await check('GET /api/users：库主视角看到全部 4 库；系统用户标记布尔化；404 分支', async () => {
  const self = await fetchJson('/api/users/12345', AUTH);
  eq(self.body.libraries.length, 4, '库主见全部');
  const lasse = await fetchJson('/api/users/896613');
  eq(lasse.body.user.is_system_user, false);
  eq(lasse.body.user.username, 'Lasse');
  eq((await fetchJson('/api/users/999999')).status, 404);
  const abc = await fetchJson('/api/users/abc');
  eq(abc.status, 404);
  eq(abc.body.error, '用户不存在');
});

await check('GET /sounds/Cursor/cursor-click.wav → 200 audio/wav 字节一致', async () => {
  const r = await mf.dispatchFetch(`${BASE}/sounds/Cursor/cursor-click.wav`);
  eq(r.status, 200);
  eq(r.headers.get('Content-Type'), 'audio/wav');
  // 1 天强缓存 + 7 天 SWR，过期靠 ETag/Last-Modified 304（worker.ts baseHeaders）
  eq(r.headers.get('Cache-Control'), 'private, no-cache, must-revalidate');
  ok(r.headers.get('ETag'), 'ETag');
  eq(r.headers.get('Accept-Ranges'), 'bytes');
  const buf = Buffer.from(await r.arrayBuffer());
  ok(buf.equals(clickWav), '字节与源文件一致');
});

await check('Range：bytes=0-9 → 206 + Content-Range；bytes=-8 后缀；越界 416', async () => {
  const r1 = await mf.dispatchFetch(`${BASE}/sounds/Cursor/cursor-click.wav`, {
    headers: { Range: 'bytes=0-9' },
  });
  eq(r1.status, 206);
  eq(r1.headers.get('Content-Range'), `bytes 0-9/${clickWav.length}`);
  eq((await r1.arrayBuffer()).byteLength, 10);
  const r2 = await mf.dispatchFetch(`${BASE}/sounds/Cursor/cursor-click.wav`, {
    headers: { Range: 'bytes=-8' },
  });
  eq(r2.status, 206);
  const tail = Buffer.from(await r2.arrayBuffer());
  ok(tail.equals(clickWav.subarray(-8)), '后缀范围 = 文件末尾 8 字节');
  const r3 = await mf.dispatchFetch(`${BASE}/sounds/Cursor/cursor-click.wav`, {
    headers: { Range: 'bytes=999999999-' },
  });
  eq(r3.status, 416);
});

await check('URL 编码特殊字符 key：/sounds/test%20%23dir/with%20space%26x.wav → 200', async () => {
  await d1.prepare("INSERT INTO library_files (library_id, filename, path, category, format, size) VALUES (?, 'with space&x.wav', 'test #dir/with space&x.wav', 'test #dir', 'wav', ?)").bind(officialId, fakeWav('special-chars').length).run();
  try {
    const r = await mf.dispatchFetch(`${BASE}/sounds/test%20%23dir/with%20space%26x.wav`);
    eq(r.status, 200);
    const buf = Buffer.from(await r.arrayBuffer());
    ok(buf.includes(Buffer.from('special-chars')), '内容正确');
  } finally {
    await d1.prepare("DELETE FROM library_files WHERE library_id = ? AND path = 'test #dir/with space&x.wav'").bind(officialId).run();
  }
});

await check('遍历防护：NUL / %2E%2E%2F / 反斜杠 → 404，不越权', async () => {
  eq((await mf.dispatchFetch(`${BASE}/sounds/a%00b.wav`)).status, 404, 'NUL 拒绝');
  eq((await mf.dispatchFetch(`${BASE}/sounds/%2E%2E%2Fsecret.wav`)).status, 404, '编码遍历拒绝');
  eq((await mf.dispatchFetch(`${BASE}/sounds/missing.wav`)).status, 404, '不存在 404');
  const r = await fetchJson('/sounds/missing.wav');
  eq(r.body.error, 'sound not found');
});

await check('HEAD /sounds/... → 200 无 body 带长度', async () => {
  const r = await mf.dispatchFetch(`${BASE}/sounds/Cursor/cursor-click.wav`, { method: 'HEAD' });
  eq(r.status, 200);
  eq(Number(r.headers.get('Content-Length')), clickWav.length);
  eq((await r.arrayBuffer()).byteLength, 0);
});

await check('/sounds-extra/* → R2 extra/（官方 overlay）', async () => {
  await d1.prepare("INSERT INTO library_files(library_id,filename,path,category,format,size) SELECT id,'extra-hit.wav','__extra__/extra-hit.wav','','wav',? FROM libraries WHERE is_system=1").bind(fakeWav('overlay').length).run();
  const r = await mf.dispatchFetch(`${BASE}/sounds-extra/extra-hit.wav`);
  eq(r.status, 200);
  eq(r.headers.get('Cache-Control'), 'private, no-cache, must-revalidate');
  await d1.prepare("DELETE FROM library_files WHERE path='__extra__/extra-hit.wav' AND library_id IN (SELECT id FROM libraries WHERE is_system=1)").run();
  eq((await fetchJson('/sounds-extra/extra-hit.wav')).status, 404);
  eq((await fetchJson('/sounds-extra/missing.wav')).status, 404);
});

await check('/community/<id>/* → 社区库音频流；abc/不存在库 → 404 library not found', async () => {
  const r = await mf.dispatchFetch(`${BASE}/community/${testLibId}/kick.wav`);
  eq(r.status, 200);
  const buf = Buffer.from(await r.arrayBuffer());
  ok(buf.includes(Buffer.from('kick')), '内容正确');
  eq((await mf.dispatchFetch(`${BASE}/community/abc/kick.wav`)).status, 404);
  eq((await mf.dispatchFetch(`${BASE}/community/999/kick.wav`)).status, 404);
  eq((await mf.dispatchFetch(`${BASE}/community/${testLibId}/missing.wav`)).status, 404);
});

await check('GET /api/download?path= → 附件下载 + file_stats.downloads 计数', async () => {
  const r = await mf.dispatchFetch(`${BASE}/api/download?path=${encodeURIComponent('Cursor/cursor-click.wav')}`);
  eq(r.status, 200);
  ok((r.headers.get('Content-Disposition') ?? '').includes('attachment'), '附件头');
  const row = await d1
    .prepare(`SELECT downloads FROM file_stats WHERE library_id = ? AND path = 'Cursor/cursor-click.wav'`)
    .bind(officialId)
    .first();
  eq(row.downloads, 1, '官方库下载计数 +1');
  eq((await mf.dispatchFetch(`${BASE}/api/download?path=${encodeURIComponent('../secret')}`)).status, 404, '遍历拒绝');
});

await check('GET /api/libraries/<id>/file/download → 附件 + 计数；官方库 404', async () => {
  const r = await mf.dispatchFetch(`${BASE}/api/libraries/${testLibId}/file/download?path=kick.wav`);
  eq(r.status, 200);
  const row = await d1
    .prepare(`SELECT downloads FROM file_stats WHERE library_id = ? AND path = 'kick.wav'`)
    .bind(testLibId)
    .first();
  eq(row.downloads, 1);
  eq((await mf.dispatchFetch(`${BASE}/api/libraries/${officialId}/file/download?path=kick.wav`)).status, 404, '官方库不走此端点');
});

await check('POST /api/stats/play → {ok:true} + plays 计数；非法参数 422', async () => {
  const r = await fetchJson('/api/stats/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ libraryId: testLibId, path: 'kick.wav' }),
  });
  eq(r.status, 200);
  eq(r.body.ok, true);
  const row = await d1
    .prepare(`SELECT plays FROM file_stats WHERE library_id = ? AND path = 'kick.wav'`)
    .bind(testLibId)
    .first();
  eq(row.plays, 1);
  const bad = await fetchJson('/api/stats/play', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ libraryId: testLibId, path: '../x' }),
  });
  eq(bad.status, 422);
});

await check('阶段 1 的 501 占位在阶段 2+3 的变化：/api/me 与 rating 已迁移（未登录 401）', async () => {
  const me = await fetchJson('/api/me');
  eq(me.status, 200, '/api/me 已迁移');
  eq(me.body.user, null, '匿名 user:null');
  const r1 = await fetchJson('/api/libraries', { method: 'POST' });
  eq(r1.status, 401, '建库需登录');
  eq(r1.body.error, '请先登录');
  eq((await fetchJson(`/api/libraries/${testLibId}/rating`, { method: 'POST' })).status, 401);
  // 阶段 3：download.zip 已迁移（TestLib 公开库匿名可打包 → 200 zip 流）
  const dl = await mf.dispatchFetch(`${BASE}/api/libraries/${testLibId}/download.zip`);
  eq(dl.status, 200, 'download.zip 已迁移');
  eq(dl.headers.get('Content-Type'), 'application/zip');
  // 阶段 3：uploads/scan 已迁移（匿名 401）
  eq((await fetchJson('/api/uploads/scan', { method: 'POST' })).status, 401);
  eq((await fetchJson('/api/auth/me')).status, 404, '原版无此路由，返回 404');
});

await check('SPA：未知前端路由 → index.html；静态文件直出；未知 API → 404', async () => {
  const spa = await mf.dispatchFetch(`${BASE}/library/123`);
  eq(spa.status, 200);
  ok((await spa.text()).includes('spa-index'), 'SPA fallback 命中 index.html');
  const js = await mf.dispatchFetch(`${BASE}/assets/app.js`);
  eq(js.status, 200);
  ok((await js.text()).includes('console.log'), '静态资产直出');
  eq((await fetchJson('/api/not-a-route')).status, 404, '未知 API 走 404');
});

// ── 6b. 阶段 2：auth / 守卫 / 社交 / 库管理 ─────────────────────────────────
console.log('\n阶段 2 smoke：auth + 社交 + 库管理断言开始\n');

// ── OAuth 授权码全链（主实例已配 OSU_CLIENT_ID/SECRET，外发走 osuStub）──────
let oauthState = '';
let oauthStateSig = '';
let oauthToken = '';
await check('GET /api/auth/osu → 302 authorize + state cookie（http 不加 Secure）', async () => {
  const r = await mf.dispatchFetch(`${BASE}/api/auth/osu`, { redirect: 'manual' });
  eq(r.status, 302);
  const loc = r.headers.get('location') ?? '';
  ok(loc.startsWith('https://osu.ppy.sh/oauth/authorize?'), 'Location 指向 osu authorize');
  ok(loc.includes('client_id=stub-client-id'), '带 client_id');
  ok(loc.includes('redirect_uri=http%3A%2F%2Fsmoke.local%2Fapi%2Fauth%2Fosu%2Fcallback'), '带 redirect_uri');
  ok(loc.includes('scope=public+identify'), 'scope=public identify');
  const sc = (r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie') ?? '']).join('\n');
  ok(sc.includes('osu_oauth_state='), 'Set-Cookie 带 state');
  ok(sc.includes('osu_oauth_state_sig='), 'Set-Cookie 带服务端签名 state_sig');
  ok(sc.includes('Max-Age=600'), 'state cookie 10 分钟');
  ok(!sc.includes('; Secure'), 'http 请求不加 Secure');
  oauthState = /osu_oauth_state=([0-9a-f]{32})/.exec(sc)?.[1] ?? '';
  oauthStateSig = /osu_oauth_state_sig=([^;\s]+)/.exec(sc)?.[1] ?? '';
  ok(oauthState.length === 32, 'state 是 16 字节 hex');
  ok(oauthStateSig.length > 0, 'state_sig 非空');
});

// 登录失败统一 302 回首页 ?login_error=（auth.ts loginFail：回调地址上渲染错误页会让
// 刷新重放一次性授权码、加重 osu! 429），不回 400 JSON。
await check('callback：缺 code / state 不符 → 302 /?login_error=', async () => {
  const loginError = async (p, init = {}) => {
    const r = await mf.dispatchFetch(BASE + p, { ...init, redirect: 'manual' });
    eq(r.status, 302);
    const loc = new URL(r.headers.get('location') ?? '', BASE);
    eq(loc.pathname, '/', '跳回首页');
    ok(!(r.headers.get('set-cookie') ?? '').includes('osl_session='), '失败不发会话');
    return loc.searchParams.get('login_error') ?? '';
  };
  eq(await loginError('/api/auth/osu/callback'), 'missing_code');
  const stateMsg = 'state_mismatch';
  eq(await loginError(`/api/auth/osu/callback?code=abc&state=${oauthState}`), stateMsg, '无 state cookie');
  eq(
    await loginError('/api/auth/osu/callback?code=abc&state=wrong', {
      headers: { Cookie: `osu_oauth_state=${oauthState}` },
    }),
    stateMsg,
    'state 不一致',
  );
});

await check('callback 正确 state+code → 302 / + 会话 cookie → /api/me 拿到 osu! 用户', async () => {
  const r = await mf.dispatchFetch(
    `${BASE}/api/auth/osu/callback?code=good-code&state=${oauthState}`,
    {
      headers: { Cookie: `osu_oauth_state=${oauthState}; osu_oauth_state_sig=${oauthStateSig}` },
      redirect: 'manual',
    },
  );
  eq(r.status, 302);
  eq(r.headers.get('location'), '/');
  const sc = r.headers.get('set-cookie') ?? '';
  ok(sc.includes('osl_session='), '发会话 cookie');
  ok(sc.includes('HttpOnly') && sc.includes('SameSite=Lax'), 'cookie 属性');
  oauthToken = /osl_session=([^;]+)/.exec(sc)?.[1] ?? '';
  ok(oauthToken.length > 10, 'token 非空');
  const me = await fetchJson('/api/me', { headers: { Cookie: `osl_session=${oauthToken}` } });
  eq(me.status, 200);
  eq(me.body.user.username, 'OAuthUser');
  eq(me.body.user.osu_id, 424242);
  eq(me.body.user.role, 'user', '默认角色');
  eq(me.body.user.pp, 1234.5, 'pp 透传');
  eq(me.body.user.accuracy, 0.987, '准确率按 osu! 原始 0～1 比率透传');
  eq(me.body.user.country, 'CN');
});

await check('/api/me：banned 会话 → {user:null,banned:true,reason}', async () => {
  const r = await fetchJson('/api/me', BANNED);
  eq(r.status, 200);
  eq(r.body.user, null);
  eq(r.body.banned, true);
  eq(r.body.reason, '违规');
});

await check('PATCH /api/me：匿名 401', async () => {
  const r = await fetchJson('/api/me', jsonPost({ bio: 'x' }, { method: 'PATCH' }));
  eq(r.status, 401);
});

// ── mock 登录：主实例默认关闭（404）；mfMock 实例完整链路 ───────────────────
await check('GET /api/auth/mock：正式 bundle 误配 OSU_MOCK_AUTH=1 仍 → 404', async () => {
  const r = await mf.dispatchFetch(`${MOCK_BASE}/api/auth/mock?username=X`, { redirect: 'manual' });
  eq(r.status, 404);
});

{
  const d1m = await mfMock.getD1Database('DB');
  await applyMigration(d1m);
  await d1m
    .prepare(
      `INSERT INTO users (osu_id, username, status, status_reason) VALUES (888, 'MockBanned', 'banned', '测试封禁')`,
    )
    .run();

  await check('mock 实例：假登录 → /api/me → PATCH bio → logout 全链', async () => {
    const r = await mfMock.dispatchFetch(`${MOCK_BASE}/api/auth/mock?username=MockUser&osu_id=777`, {
      redirect: 'manual',
    });
    eq(r.status, 302);
    eq(r.headers.get('location'), '/');
    const tok = /osl_session=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1] ?? '';
    ok(tok.length > 10, 'mock 发会话');
    const auth = { headers: { Cookie: `osl_session=${tok}` } };
    const me = await fetchJsonOn(mfMock, '/api/me', auth);
    eq(me.body.user.username, 'MockUser');
    eq(me.body.user.role, 'user');
    const patched = await fetchJsonOn(
      mfMock,
      '/api/me',
      jsonPost({ bio: 'hello bio' }, { method: 'PATCH', headers: auth.headers }),
    );
    eq(patched.status, 200);
    eq(patched.body.user.bio, 'hello bio');
    const out = await fetchJsonOn(mfMock, '/api/auth/logout', { method: 'POST', ...auth });
    eq(out.body.ok, true);
    ok((out.headers.get('set-cookie') ?? '').includes('Max-Age=0'), 'logout 清 cookie');
    const after = await fetchJsonOn(mfMock, '/api/me', auth);
    eq(after.body.user, null, '会话已删除');
  });

  await check('mock 实例：role=admin 覆盖生效（dev-only）', async () => {
    const r = await mfMock.dispatchFetch(`${MOCK_BASE}/api/auth/mock?username=M&osu_id=779&role=admin`, {
      redirect: 'manual',
    });
    const tok = /osl_session=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1] ?? '';
    const me = await fetchJsonOn(mfMock, '/api/me', { headers: { Cookie: `osl_session=${tok}` } });
    eq(me.body.user.role, 'admin');
  });

  await check('mock 实例：banned 用户登录 → 403 封禁页（不发会话）', async () => {
    const r = await mfMock.dispatchFetch(`${MOCK_BASE}/api/auth/mock?username=B&osu_id=888`, {
      redirect: 'manual',
    });
    eq(r.status, 403);
    const html = await r.text();
    ok(html.includes('账号已被封禁'), '封禁页标题');
    ok(html.includes('测试封禁'), '封禁原因');
    ok(!(r.headers.get('set-cookie') ?? '').includes('osl_session='), '不发会话 cookie');
  });

  await check('本地 bundle：公网域名或 HTTPS loopback 不能假登录', async () => {
    const before = Number((await d1m.prepare('SELECT COUNT(*) AS n FROM users').first()).n);
    for (const origin of ['https://osu-sound-library.ppysb.workers.dev', 'http://localhost.example.com', 'https://127.0.0.1:8787']) {
      const r = await mfMock.dispatchFetch(`${origin}/api/auth/mock?username=Forbidden&osu_id=999999`, { redirect: 'manual' });
      eq(r.status, 404, origin);
      ok(!r.headers.has('Set-Cookie'), '不发会话');
    }
    eq(Number((await d1m.prepare('SELECT COUNT(*) AS n FROM users').first()).n), before, '不创建用户');
  });

  await check('本地 bundle：未开运行时 OSU_MOCK_AUTH 仍关闭假登录', async () => {
    const closed = new Miniflare(convertV4MiniflareOptions({
      modules: workerModules('worker-local.mjs'),
      compatibilityDate: '2026-09-20',
      d1Databases: { DB: 'smoke-local-auth-closed' },
      r2Buckets: { SOUNDS: 'smoke-local-auth-closed' },
      bindings: { RATE_LIMITS: 'off' },
      serviceBindings: { ASSETS: assetsStub },
    }));
    try {
      await applyAllMigrations(await closed.getD1Database('DB'));
      const r = await closed.dispatchFetch(`${MOCK_BASE}/api/auth/mock?username=Closed`, { redirect: 'manual' });
      eq(r.status, 404);
      ok(!r.headers.has('Set-Cookie'), '不发会话');
    } finally {
      await closed.dispose();
    }
  });
}

// ── guards.ts 单元级断言（requireAuth / requireRole / statusGuard）──────────
await check('guards：requireAuth 401 / requireRole 403 / ADMIN_OSU_IDS 别名 / statusGuard', async () => {
  const guards = await import(pathToFileURL(path.join(CLOUD_DIR, '.smoke/guards.mjs')).href);
  const genv = { DB: d1, ADMIN_OSU_IDS: '555' };
  const req = (cookie) =>
    new Request(`${BASE}/`, cookie ? { headers: { Cookie: cookie } } : undefined);

  const anon = await guards.requireAuth(req(null), genv);
  ok('res' in anon && anon.res.status === 401, '无 cookie → 401');
  eq((await anon.res.json()).error, '请先登录');

  const noPerm = await guards.requireRole(req('osl_session=test-token'), genv, 'admin');
  ok('res' in noPerm && noPerm.res.status === 403, '普通用户 → 403');
  eq((await noPerm.res.json()).error, '需要管理员权限');

  const alias = await guards.requireRole(req('osl_session=other-token'), genv, 'admin');
  ok('user' in alias && alias.user.username === 'Other', '555 经 ADMIN_OSU_IDS 别名成 admin');

  const notSuper = await guards.requireRole(req('osl_session=admin-token'), genv, 'superadmin');
  ok('res' in notSuper && notSuper.res.status === 403, 'admin ≠ superadmin');
  eq((await notSuper.res.json()).error, '需要超级管理员权限');

  const sup = await guards.requireRole(req('osl_session=super-token'), genv, 'superadmin');
  ok('user' in sup && sup.user.username === 'SuperAdmin', 'superadmin 放行');

  const deny = guards.statusGuard({ status: 'banned', status_reason: 'x' });
  ok(deny instanceof Response && deny.status === 403, 'banned → 403');
  eq((await deny.json()).error, '账号已被封禁');
  eq(guards.statusGuard({ status: 'normal' }), null, '正常账号放行');
  eq(guards.statusGuard({ status: 'warning' }), null, 'warning 放行');
});

// ── 收藏 ────────────────────────────────────────────────────────────────────
await check('favorites/mine 默认响应保持旧版三组结构', async () => {
  const mine = await fetchJson('/api/favorites/mine', AUTH);
  eq(Object.keys(mine.body).sort().join(','), 'beatmap,file,library');
});

await check('favorites/mine 多库 500+ 文件不遮蔽谱面，按需统计并合并官方别名', async () => {
  const insert = d1.prepare('INSERT INTO favorites(user_id,target_type,target_id) VALUES(?,?,?)');
  try {
    await d1.batch([
      insert.bind(testerId, 'beatmap', '987654321'),
      insert.bind(testerId, 'library', String(testLibId)),
      insert.bind(testerId, 'file', officialId + ':sample.wav'),
      insert.bind(testerId, 'file', officialId + ':__stable__/sample.wav'),
      d1.prepare(`WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<510)
        INSERT INTO favorites(user_id,target_type,target_id)
        SELECT ?, 'file', (100000+n) || ':sample.wav' FROM ids`).bind(testerId),
    ]);
    const mine = await fetchJson('/api/favorites/mine?include_counts=1', AUTH);
    eq(mine.status, 200);
    eq(mine.body.counts.file, 511);
    eq(mine.body.counts.beatmap, 1);
    eq(mine.body.counts.library, 1);
    eq(mine.body.file.length, 25);
    eq(mine.body.beatmap[0]?.target_id, '987654321');
    eq(mine.body.library[0]?.target_id, String(testLibId));
  } finally {
    await d1.prepare('DELETE FROM favorites WHERE user_id = ?').bind(testerId).run();
  }
});

await check('favorites toggle：library 往返 + 计数；favorites/mine 分组', async () => {
  const on = await fetchJson(
    '/api/favorites/toggle',
    jsonPost({ targetType: 'library', targetId: String(testLibId) }, AUTH),
  );
  eq(on.status, 200);
  eq(on.body.favorited, true);
  eq(on.body.count, 2, 'Other 已收藏 + Tester = 2');

  const mine = await fetchJson('/api/favorites/mine', AUTH);
  eq(mine.body.library.length, 1, 'library 组');
  eq(mine.body.library[0].name, 'TestLib');
  eq(mine.body.library[0].owner_id, testerId);

  const off = await fetchJson(
    '/api/favorites/toggle',
    jsonPost({ targetType: 'library', targetId: String(testLibId) }, AUTH),
  );
  eq(off.body.favorited, false);
  eq(off.body.count, 1);

  const bogus = await fetchJson(
    '/api/favorites/toggle',
    jsonPost({ targetType: 'bogus', targetId: '1' }, AUTH),
  );
  eq(bogus.status, 422);
  eq(bogus.body.error, 'targetType 只能是 library / file / beatmap');
  const missing = await fetchJson(
    '/api/favorites/toggle',
    jsonPost({ targetType: 'library', targetId: '999' }, AUTH),
  );
  eq(missing.status, 404);

  const file = await fetchJson(
    '/api/favorites/toggle',
    jsonPost({ targetType: 'file', targetId: `${testLibId}:kick.wav` }, AUTH),
  );
  eq(file.body.favorited, true);
  eq(file.body.count, 1);
  const mineFile = await fetchJson('/api/favorites/mine?type=file', AUTH);
  eq(Object.keys(mineFile.body).join(','), 'file', '?type=file 只回一组');
  eq(mineFile.body.file[0].path, 'kick.wav');
  eq(mineFile.body.file[0].filename, 'kick.wav');
  eq(mineFile.body.file[0].libraryName, 'TestLib');
});

// ── 评分 ────────────────────────────────────────────────────────────────────
await check('rating：upsert 改分 / 自评 403 / 非法分 422 / 匿名 401 / suspended·banned 403', async () => {
  const r = await fetchJson(
    `/api/libraries/${testLibId}/rating`,
    jsonPost({ score: 4 }, OTHER),
  );
  eq(r.status, 200);
  eq(r.body.avg, 4, 'Other 把 5 分改成 4 分');
  eq(r.body.count, 1);

  const self = await fetchJson(`/api/libraries/${testLibId}/rating`, jsonPost({ score: 5 }, AUTH));
  eq(self.status, 403);
  eq(self.body.error, '不能给自己的音效库评分');

  const bad = await fetchJson(`/api/libraries/${testLibId}/rating`, jsonPost({ score: 7 }, OTHER));
  eq(bad.status, 422);
  eq(bad.body.error, '评分需为 1–5 的整数');

  eq((await fetchJson(`/api/libraries/${testLibId}/rating`, jsonPost({ score: 3 }))).status, 401);

  const susp = await fetchJson(`/api/libraries/${testLibId}/rating`, jsonPost({ score: 3 }, SUSP));
  eq(susp.status, 403);
  eq(susp.body.error, '账号处于 Suspended 状态');
  eq(susp.body.status, 'suspended');
  const ban = await fetchJson(`/api/libraries/${testLibId}/rating`, jsonPost({ score: 3 }, BANNED));
  eq(ban.status, 403);
  eq(ban.body.error, '账号已被封禁');
});

// ── 评论 + 通知 ─────────────────────────────────────────────────────────────
let commentId = 0;
let replyId = 0;
await check('comments：发评论 / 回复触发 comment_reply 通知 / 删除权限', async () => {
  const c = await fetchJson(
    `/api/libraries/${testLibId}/comments`,
    jsonPost({ content: 'hello' }, AUTH),
  );
  eq(c.status, 200);
  eq(c.body.comment.content, 'hello');
  commentId = c.body.comment.id;

  const re = await fetchJson(
    `/api/libraries/${testLibId}/comments`,
    jsonPost({ content: 're', parentId: commentId }, OTHER),
  );
  eq(re.status, 200);
  eq(re.body.comment.parent_id, commentId);
  replyId = re.body.comment.id;

  const empty = await fetchJson(
    `/api/libraries/${testLibId}/comments`,
    jsonPost({ content: '   ' }, AUTH),
  );
  eq(empty.status, 422);
  eq(empty.body.error, '评论内容需为 1–1000 个字符');

  const badParent = await fetchJson(
    `/api/libraries/${testLibId}/comments`,
    jsonPost({ content: 'x', parentId: 99999 }, OTHER),
  );
  eq(badParent.status, 422);
  eq(badParent.body.error, '父评论不存在或不属于该音效库');

  const deny = await fetchJson(`/api/comments/${commentId}`, { method: 'DELETE', ...OTHER });
  eq(deny.status, 403);
  eq(deny.body.error, '只有评论作者或管理员可以删除');
  const byAdmin = await fetchJson(`/api/comments/${replyId}`, { method: 'DELETE', ...ADMIN });
  eq(byAdmin.status, 200, 'admin 可删他人评论');
  eq(byAdmin.body.ok, true);
});

await check('notifications：comment_reply 送达库主（Map 覆盖语义）+ read {all:true}', async () => {
  const r = await fetchJson('/api/notifications', AUTH);
  eq(r.status, 200);
  eq(r.body.unreadCount, 1, '库主=父评论作者，只收一条（comment_reply 覆盖 comment）');
  eq(r.body.notifications[0].type, 'comment_reply');
  eq(typeof r.body.notifications[0].payload, 'object', 'payload 已解析');
  eq(r.body.notifications[0].payload.from.username, 'Other');
  eq(r.body.notifications[0].payload.libraryId, testLibId);

  const read = await fetchJson('/api/notifications/read', jsonPost({ all: true }, AUTH));
  eq(read.body.ok, true);
  eq(read.body.unreadCount, 0);
});

// ── 关注 ────────────────────────────────────────────────────────────────────
await check('follows toggle：翻转 / 自关注 422 / 未知用户 404 / mine 列表', async () => {
  const off = await fetchJson('/api/follows/toggle', jsonPost({ osuId: 555 }, AUTH));
  eq(off.body.following, false, '种子已关注 → 取消');
  eq(off.body.followerCount, 0);
  const on = await fetchJson('/api/follows/toggle', jsonPost({ osuId: 555 }, AUTH));
  eq(on.body.following, true);
  eq(on.body.followerCount, 1);

  const self = await fetchJson('/api/follows/toggle', jsonPost({ osuId: 12345 }, AUTH));
  eq(self.status, 422);
  eq(self.body.error, '不能关注自己');
  eq((await fetchJson('/api/follows/toggle', jsonPost({ osuId: 999999 }, AUTH))).status, 404);
  eq((await fetchJson('/api/follows/toggle', jsonPost({ osuId: 'x' }, AUTH))).status, 422);

  const mine = await fetchJson('/api/follows/mine', AUTH);
  eq(mine.body.following.length, 1);
  eq(mine.body.following[0].username, 'Other');
  eq(mine.body.following[0].library_count, 0);
});

// ── 文件标签 ────────────────────────────────────────────────────────────────
await check('file tag：加（去空白转小写）/ 长度 422 / 他人 403 / 删', async () => {
  const add = await fetchJson(
    '/api/files/tag',
    jsonPost({ libraryId: testLibId, path: 'kick.wav', tag: 'Bass ' }, AUTH),
  );
  eq(add.status, 200);
  eq(add.body.ok, true);
  eq(add.body.tags.join(','), 'bass,kick', 'trim+小写后入库');

  const long = await fetchJson(
    '/api/files/tag',
    jsonPost({ libraryId: testLibId, path: 'kick.wav', tag: 'x'.repeat(25) }, AUTH),
  );
  eq(long.status, 422);
  eq(long.body.error, '标签需为 1–24 个字符');

  const deny = await fetchJson(
    '/api/files/tag',
    jsonPost({ libraryId: testLibId, path: 'kick.wav', tag: 'x' }, OTHER),
  );
  eq(deny.status, 403);
  eq(deny.body.error, '只有库主或管理员可以打标签');

  const del = await fetchJson('/api/files/tag', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: 'osl_session=test-token' },
    body: JSON.stringify({ libraryId: testLibId, path: 'kick.wav', tag: 'bass' }),
  });
  eq(del.status, 200);
  eq(del.body.tags.join(','), 'kick');
});

// ── 试听板 ──────────────────────────────────────────────────────────────────
await check('boards：建 / mine / 非法键 422 / 他人删 403 / 本人删 200', async () => {
  const c = await fetchJson(
    '/api/boards',
    jsonPost(
      { name: 'My Board', mapping: { don: { source: 'official', path: 'Cursor/cursor-click.wav' } } },
      AUTH,
    ),
  );
  eq(c.status, 200);
  eq(c.body.board.name, 'My Board');
  eq(c.body.board.mapping.don.source, 'official', 'mapping 已解析');
  const boardId = c.body.board.id;

  const mine = await fetchJson('/api/boards/mine', AUTH);
  eq(mine.body.boards.length, 1);
  eq(mine.body.boards[0].id, boardId);

  const bad = await fetchJson(
    '/api/boards',
    jsonPost({ name: 'B', mapping: { BAD: { source: 'official', path: 'x' } } }, AUTH),
  );
  eq(bad.status, 422);
  ok(bad.body.error.includes('按键名'), '键名校验');

  const deny = await fetchJson(`/api/boards/${boardId}`, { method: 'DELETE', ...OTHER });
  eq(deny.status, 403);
  eq(deny.body.error, '只有创建者可以删除');
  eq((await fetchJson(`/api/boards/${boardId}`, { method: 'DELETE', ...AUTH })).status, 200);
});

// ── 谱面推荐（外发打桩：client_credentials → /api/v2/beatmapsets/39804）─────
await check('官网搜索：匿名真实路由、官网标签、独立游标和HEAD无请求体', async () => {
  const first = await fetchJson('/api/beatmaps/search?q=' + encodeURIComponent('电子 speedcore'));
  eq(first.status, 200);
  eq(first.body.beatmaps[0].beatmapset_id, 39804);
  eq(first.body.beatmaps[0].search_source, 'official');
  eq(first.body.beatmaps[0].genre, 'Electronic');
  eq(first.body.beatmaps[0].owner_osu_id, undefined, '不伪造本站推荐人');
  eq(first.body.nextCursor, 'bmV4dA');
  const next = await fetchJson('/api/beatmaps/search?q=' + encodeURIComponent('电子 speedcore') + '&cursor=bmV4dA');
  eq(next.status, 200);
  eq(next.body.beatmaps[0].beatmapset_id, 39806);
  eq(next.body.nextCursor, null);
  eq((await fetchJson('/api/beatmaps/search?q=')).status, 422);
  const head = await mf.dispatchFetch('http://local/api/beatmaps/search?q=test', { method: 'HEAD' });
  eq(head.status, 200); eq(await head.text(), '');
});

let recId = 0;
await check('recommendations：POST 全链 201 / 重复 409 / 坏链 422 / 匿名 401 / 列表过滤', async () => {
  eq(
    (
      await fetchJson(
        '/api/recommendations',
        jsonPost({ url: 'https://osu.ppy.sh/beatmapsets/39804' }),
      )
    ).status,
    401,
    '匿名 401',
  );

  const c = await fetchJson(
    '/api/recommendations',
    jsonPost({ url: 'https://osu.ppy.sh/beatmapsets/39804' }, AUTH),
  );
  eq(c.status, 201);
  eq(c.body.partial, false);
  eq(c.body.recommendation.title, 'Ghost');
  eq(c.body.recommendation.artist, 'Camellia');
  eq(c.body.recommendation.difficulty, 'Insane');
  eq(c.body.recommendation.stars, 5.4);
  eq(c.body.recommendation.beatmapset_id, 39804);
  eq(c.body.recommendation.owner_osu_id, 12345);
  recId = c.body.recommendation.id;

  const style = await fetchJson('/api/search?q=' + encodeURIComponent('电子 speedcore'));
  eq(style.status, 200);
  const styleHit = style.body.beatmaps.find((map) => map.beatmapset_id === 39804);
  ok(styleHit, '官网曲风中文别名 + tag AND 命中谱面');
  eq(styleHit.genre_id, 10);
  eq(styleHit.genre, 'Electronic');
  eq(styleHit.tags, 'instrumental speedcore rhythm game');
  const pagedStyle = await fetchJson('/api/search?scope=beatmaps&beatmapOffset=20&q=speedcore');
  eq(pagedStyle.status, 200);
  eq(pagedStyle.body.beatmaps.length, 0, '谱面分页独立生效');
  eq(pagedStyle.body.files.length + pagedStyle.body.libraries.length + pagedStyle.body.users.length, 0, '谱面scope跳过其他组');
  const scopedFiles = await fetchJson('/api/search?scope=files&q=speedcore');
  eq(scopedFiles.body.beatmaps?.length ?? 0, 0, '文件分页不返回谱面');

  const dup = await fetchJson(
    '/api/recommendations',
    jsonPost({ url: 'https://osu.ppy.sh/beatmapsets/39804#osu/777001' }, AUTH),
  );
  eq(dup.status, 409);
  eq(dup.body.error, '已推荐过该谱面');

  const bad = await fetchJson(
    '/api/recommendations',
    jsonPost({ url: 'https://example.com/x' }, AUTH),
  );
  eq(bad.status, 422);
  ok(bad.body.error.includes('链接无法识别'), '坏链文案');

  const list = await fetchJson(`/api/recommendations?user_id=${testerId}`);
  eq(list.body.recommendations.length, 1);
  eq(list.body.recommendations[0].owner_username, 'Tester');
  eq(list.body.recommendations[0].owner_osu_id, 12345);
  const publicProfile = await fetchJson('/api/users/12345');
  eq(publicProfile.status, 200);
  eq(publicProfile.body.user.username, 'Tester');
  eq(publicProfile.body.recommendations.find((rec) => rec.id === recId).owner_osu_id, 12345);
  const badQ = await fetchJson('/api/recommendations?user_id=abc');
  eq(badQ.status, 400);
  eq(badQ.body.error, 'user_id 非法');
});

await check('recommendations DELETE：他人 403 / 本人 200', async () => {
  const deny = await fetchJson(`/api/recommendations/${recId}`, { method: 'DELETE', ...OTHER });
  eq(deny.status, 403);
  eq(deny.body.error, '只能删除自己的推荐');
  eq((await fetchJson(`/api/recommendations/${recId}`, { method: 'DELETE', ...AUTH })).status, 200);
  eq((await fetchJson(`/api/recommendations/${recId}`, { method: 'DELETE', ...AUTH })).status, 404);
});

// ── 推荐时选难度 + 推荐语（2026-10-12）──────────────────────────────────────
await check('推荐选难度：难度列表排序 / 选中难度入库 / 不属于该谱面集 422 / 不选 = 原样式最高星', async () => {
  const diffs = await fetchJson('/api/beatmapset/39805/difficulties');
  eq(diffs.status, 200);
  eq(diffs.body.title, 'Multi');
  eq(diffs.body.difficulties.map((d) => d.id).join(','), '880001,880003,880004', 'osu 按星级升序，taiko 在后');
  eq((await fetchJson('/api/beatmapset/0/difficulties')).status, 400);

  const wrong = await fetchJson(
    '/api/recommendations',
    jsonPost({ url: 'https://osu.ppy.sh/beatmapsets/39805', beatmap_id: 777001 }, AUTH),
  );
  eq(wrong.status, 422, '别的谱面集的难度');
  eq(wrong.body.error, '所选难度不属于这个谱面集');
  eq((await fetchJson('/api/recommendations', jsonPost({ url: 'https://osu.ppy.sh/beatmapsets/39805', beatmap_id: 'x' }, AUTH))).status, 422);

  const picked = await fetchJson(
    '/api/recommendations',
    jsonPost({ url: 'https://osu.ppy.sh/beatmapsets/39805', beatmap_id: 880001, comment: '  打击音效很干净\r\n适合练习  ' }, AUTH),
  );
  eq(picked.status, 201);
  eq(picked.body.recommendation.beatmap_id, 880001);
  eq(picked.body.recommendation.difficulty, 'Normal');
  eq(picked.body.recommendation.stars, 2.2);
  eq(picked.body.recommendation.comment, '打击音效很干净\n适合练习', '去首尾空白、统一换行');
  eq((await fetchJson(`/api/recommendations/${picked.body.recommendation.id}`, { method: 'DELETE', ...AUTH })).status, 200);

  const auto = await fetchJson('/api/recommendations', jsonPost({ url: 'https://osu.ppy.sh/beatmapsets/39805' }, AUTH));
  eq(auto.status, 201);
  eq(auto.body.recommendation.difficulty, 'Extra', '不选难度 = 最高星 osu! 难度');
  eq(auto.body.recommendation.comment ?? null, null);
  recId = auto.body.recommendation.id;
});

await check('推荐语 PATCH：本人改 / 清空 / 超长 422 / 他人 403 / 匿名 401 / 列表带推荐语', async () => {
  const patch = (body, who) => fetchJson(`/api/recommendations/${recId}`, jsonPost(body, { method: 'PATCH', headers: who.headers }));
  eq((await fetchJson(`/api/recommendations/${recId}`, jsonPost({ comment: 'x' }, { method: 'PATCH' }))).status, 401);
  const deny = await patch({ comment: 'hack' }, OTHER);
  eq(deny.status, 403);
  eq(deny.body.error, '只能修改自己的推荐');
  const set = await patch({ comment: '推荐理由' }, AUTH);
  eq(set.status, 200);
  eq(set.body.recommendation.comment, '推荐理由');
  const list = await fetchJson(`/api/recommendations?user_id=${testerId}`);
  eq(list.body.recommendations.find((r) => r.id === recId).comment, '推荐理由');
  const long = await patch({ comment: '字'.repeat(201) }, AUTH);
  eq(long.status, 422);
  ok(long.body.error.includes('200'), '超长文案');
  eq((await patch({ comment: 123 }, AUTH)).status, 422);
  eq((await patch({ comment: '😀'.repeat(200) }, AUTH)).status, 200, 'emoji 按字符计');
  const clear = await patch({ comment: '   ' }, AUTH);
  eq(clear.status, 200);
  eq(clear.body.recommendation.comment, null, '空白 = 删掉推荐语');
  eq((await fetchJson('/api/recommendations/999999', jsonPost({ comment: 'x' }, { method: 'PATCH', headers: AUTH.headers }))).status, 404);
  eq((await fetchJson(`/api/recommendations/${recId}`, { method: 'DELETE', ...AUTH })).status, 200);
});

// ── PATCH /api/libraries/:id ────────────────────────────────────────────────
await check('PATCH 库：改名+标签同步 library_tags / visibility 422 / 官方库与他人 403', async () => {
  const r = await fetchJson(
    `/api/libraries/${testLibId}`,
    jsonPost({ name: 'TestLib2', tags: 'drums, melodic' }, { method: 'PATCH', headers: AUTH.headers }),
  );
  eq(r.status, 200);
  eq(r.body.library.library_name, 'TestLib2');
  eq(r.body.library.tags, 'drums, melodic');
  const tags = await d1
    .prepare(`SELECT tag FROM library_tags WHERE library_id = ? ORDER BY tag`)
    .bind(testLibId)
    .all();
  eq(tags.results.map((t) => t.tag).join(','), 'drums,melodic', 'library_tags 已同步');

  const badVis = await fetchJson(
    `/api/libraries/${testLibId}`,
    jsonPost({ visibility: 'x' }, { method: 'PATCH', headers: AUTH.headers }),
  );
  eq(badVis.status, 422);
  eq(badVis.body.error, 'visibility 只能是 public 或 private');

  const sys = await fetchJson(
    `/api/libraries/${officialId}`,
    jsonPost({ name: 'X' }, { method: 'PATCH', headers: AUTH.headers }),
  );
  eq(sys.status, 403);
  eq(sys.body.error, '官方默认音效库不可编辑');

  const other = await fetchJson(
    `/api/libraries/${testLibId}`,
    jsonPost({ name: 'Y' }, { method: 'PATCH', headers: OTHER.headers }),
  );
  eq(other.status, 403);
  eq(other.body.error, '只有库主或管理员可以编辑');
});

// ── 封面 ────────────────────────────────────────────────────────────────────
const pngBytes = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('fake-png-data'),
]);
// 手工拼 multipart（比 FormData 更确定：boundary 固定，dispatchFetch 直透字节）
const coverForm = (buf, name, headers = AUTH.headers) => {
  const boundary = '----smokeboundary42';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="cover"; filename="${name}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    method: 'POST',
    headers: { ...headers, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat([head, buf, tail]),
  };
};
await check('cover：POST png → R2；GET 字节一致；魔数/扩展名/大小/权限校验', async () => {
  const up = await mf.dispatchFetch(
    `${BASE}/api/libraries/${testLibId}/cover`,
    coverForm(pngBytes, 'cover.png'),
  );
  eq(up.status, 200);
  const upBody = await up.json();
  eq(upBody.ok, true);
  eq(upBody.cover, `/api/libraries/${testLibId}/cover`);

  const got = await mf.dispatchFetch(`${BASE}/api/libraries/${testLibId}/cover`);
  eq(got.status, 200);
  eq(got.headers.get('Content-Type'), 'image/png');
  eq(got.headers.get('Cache-Control'), 'private, no-cache, must-revalidate');
  ok(Buffer.from(await got.arrayBuffer()).equals(pngBytes), '封面字节一致');

  const badMagic = await fetchJson(
    `/api/libraries/${testLibId}/cover`,
    coverForm(Buffer.from('NOTPNG'), 'cover.png'),
  );
  eq(badMagic.status, 422);
  eq(badMagic.body.error, '封面只支持 jpg / png（内容与扩展名需一致）');
  const badExt = await fetchJson(
    `/api/libraries/${testLibId}/cover`,
    coverForm(pngBytes, 'cover.gif'),
  );
  eq(badExt.status, 422);

  const other = await fetchJson(
    `/api/libraries/${testLibId}/cover`,
    coverForm(pngBytes, 'cover.png', OTHER.headers),
  );
  eq(other.status, 403);
  eq(other.body.error, '只有库主或超级管理员可以设置封面');

  const big = await fetchJson(
    `/api/libraries/${testLibId}/cover`,
    coverForm(Buffer.alloc(5 * 1024 * 1024 + 1), 'big.png'),
  );
  eq(big.status, 413);
  eq(big.body.error, '封面超过 5MB');

  eq((await fetchJson('/api/libraries/3/cover')).status, 404, '无封面 404');
});

// ── 版本发布（官方库元数据分支；社区分支在阶段 3 段落测全链）─────────────────
await check('versions POST：社区库无 uploadId 422 / 官方库全链 / 同号 422 / 格式 422 / 权限 403', async () => {
  const community = await fetchJson(
    `/api/libraries/${testLibId}/versions`,
    jsonPost({ version: '2.0' }, AUTH),
  );
  eq(community.status, 422);
  eq(community.body.error, '上传已过期或不存在，请重新上传');

  const badFmt = await fetchJson(
    `/api/libraries/${officialId}/versions`,
    jsonPost({ version: 'x.y' }, SUPER),
  );
  eq(badFmt.status, 422);
  eq(badFmt.body.error, '版本号格式需为 x.y 或 x.y.z（如 1.1）');

  const deny = await fetchJson(
    `/api/libraries/${officialId}/versions`,
    jsonPost({ version: '9.9' }, OTHER),
  );
  eq(deny.status, 403);
  eq(deny.body.error, '只有库主可以发布新版本');

  const ok1 = await fetchJson(
    `/api/libraries/${officialId}/versions`,
    jsonPost({ version: '1.1', notes: '第二代' }, SUPER),
  );
  eq(ok1.status, 200);
  eq(ok1.body.library.version, '1.1');
  eq(ok1.body.diff.total, 2, '官方库 2 个文件行');
  eq(ok1.body.diff.added.length, 0);
  eq(ok1.body.versions.length, 1);
  eq(ok1.body.versions[0].file_count, 2);

  const same = await fetchJson(
    `/api/libraries/${officialId}/versions`,
    jsonPost({ version: '1.1' }, SUPER),
  );
  eq(same.status, 422);
  ok(same.body.error.includes('新版本号不能与当前版本相同'), '同版本号拒绝');
});

// ── 版本恢复（复制历史到不可变版本，并原子切换正式文件表与指针）───────────
await check('restore：拒绝没有独立声明的旧目录并保留现场，通过核对后才切换指针', async () => {
  const deny = await fetchJson(
    `/api/libraries/${testLibId}/versions/9.9/restore`,
    jsonPost({}, OTHER),
  );
  eq(deny.status, 403);
  eq(deny.body.error, '只有库主可以恢复版本');

  const missing = await fetchJson(
    `/api/libraries/${testLibId}/versions/8.8/restore`,
    jsonPost({}, AUTH),
  );
  eq(missing.status, 404);
  eq(missing.body.error, '版本 v8.8 的快照不存在');

  const sys = await fetchJson(
    `/api/libraries/${officialId}/versions/1.0/restore`,
    jsonPost({}, SUPER),
  );
  eq(sys.status, 422);
  eq(sys.body.error, '官方库不支持版本恢复');

  const readState = async () => JSON.stringify(await Promise.all([
    d1.prepare('SELECT version,active_prefix,cover_image FROM libraries WHERE id=?').bind(testLibId).first(),
    ...[
      'SELECT * FROM library_files WHERE library_id=? ORDER BY id',
      'SELECT * FROM library_versions WHERE library_id=? ORDER BY id',
      'SELECT * FROM library_revisions WHERE library_id=? ORDER BY id',
      'SELECT f.* FROM library_revision_files f JOIN library_revisions r ON r.id=f.revision_id WHERE r.library_id=? ORDER BY f.revision_id,f.path',
    ].map(query => d1.prepare(query).bind(testLibId).all().then(rows => rows.results)),
  ]));
  const before = await readState();
  const unregistered = await fetchJson(`/api/libraries/${testLibId}/versions/9.9/restore`, jsonPost({}, AUTH));
  eq(unregistered.status, 422);
  ok(unregistered.body.error.includes('快照清单'), '说明旧对象无法独立验证');
  eq(await readState(), before, '拒绝时当前库、文件、版本记录和历史声明均不变');
  const oldBytes = fakeWav('old-kick');
  const legacy = await readStoredAudio(r2,`community/${testLibId}/versions/9.9/kick.wav`);
  ok(legacy && Buffer.from(await legacy.arrayBuffer()).equals(oldBytes), '保留未经核验的旧快照');

  await d1.prepare(`INSERT INTO library_versions(library_id,version,notes,file_changes,review_status)
    VALUES(?,'9.9','首次发布完整清单',?,'approved')`)
    .bind(testLibId,JSON.stringify([{path:'kick.wav',size:oldBytes.length}])).run();
  const r = await fetchJson(
    `/api/libraries/${testLibId}/versions/9.9/restore`,
    jsonPost({}, AUTH),
  );
  eq(r.status, 200);
  eq(r.body.fileCount, 1);
  eq(r.body.library.version, '9.9');
  ok(
    r.body.versions.some((v) => v.version === '9.9' && v.notes === '恢复自 v9.9'),
    '版本行带恢复备注',
  );

  eq(r.body.pending, false, '原创库恢复直接生效');
  const live = await readStoredAudio(r2,liveFileKey(r.body.library, 'kick.wav'));
  ok(live, 'live kick.wav 存在');
  ok(Buffer.from(await live.arrayBuffer()).equals(fakeWav('old-kick')), '内容 = 快照');
  const currentCover = (await d1.prepare('SELECT cover_image FROM libraries WHERE id=?').bind(testLibId).first()).cover_image;
  ok(await r2.head(`community/${testLibId}/${currentCover}`), '版本切换保留独立封面');
  const files = await d1
    .prepare(`SELECT path, size, format FROM library_files WHERE library_id = ?`)
    .bind(testLibId)
    .all();
  eq(files.results.length, 1, '文件行重建为 1 行');
  eq(files.results[0].path, 'kick.wav');
  eq(files.results[0].size, fakeWav('old-kick').length);
  eq(files.results[0].format, 'wav');
});

// ── DELETE /api/libraries/:id（显式级联 + R2 前缀清理 + 审计）───────────────
await check('DELETE 库：级联子表清空 + R2 前缀清空 + admin_actions 审计 + 权限矩阵', async () => {
  eq((await fetchJson(`/api/libraries/${hiddenLibId}`, { method: 'DELETE' })).status, 401, '匿名 401');
  const other = await fetchJson(`/api/libraries/${testLibId}`, { method: 'DELETE', ...OTHER });
  eq(other.status, 403);
  eq(other.body.error, '只有库主或管理员可以删除');
  const sys = await fetchJson(`/api/libraries/${officialId}`, { method: 'DELETE', ...AUTH });
  eq(sys.status, 403);
  eq(sys.body.error, '官方默认音效库不可删除');

  const r = await fetchJson(`/api/libraries/${hiddenLibId}`, { method: 'DELETE', ...AUTH });
  eq(r.status, 200);
  eq(r.body.ok, true);

  eq(await d1.prepare(`SELECT id FROM libraries WHERE id = ?`).bind(hiddenLibId).first(), null, '库行已删');
  for (const [table, col] of [
    ['library_files', 'library_id'],
    ['library_versions', 'library_id'],
    ['ratings', 'library_id'],
    ['comments', 'library_id'],
    ['library_tags', 'library_id'],
    ['file_tags', 'library_id'],
  ]) {
    const row = await d1
      .prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${col} = ?`)
      .bind(hiddenLibId)
      .first();
    eq(row.c, 0, `${table} 已级联清空`);
  }
  const audit = await d1
    .prepare(`SELECT actor_name, target FROM admin_actions WHERE action = 'library.delete' AND target = ?`)
    .bind(`library:${hiddenLibId}`)
    .first();
  ok(audit, '审计行存在');
  eq(audit.actor_name, 'Tester');
  eq((await r2.list({ prefix: `community/${hiddenLibId}/` })).objects.length, 0, 'R2 前缀已清空');
});

// ── POST /api/libraries（元数据校验矩阵；zip 全链在阶段 3 段落）──────────────
await check('建库校验：空名 422 / 缺来源 422+fields / reupload 缺字段 422 / 无 uploadId 422 / suspended 403', async () => {
  const noName = await fetchJson('/api/libraries', jsonPost({}, AUTH));
  eq(noName.status, 422);
  eq(noName.body.error, '音效库名称需为 1–60 个字符');

  const noSource = await fetchJson('/api/libraries', jsonPost({ name: 'X' }, AUTH));
  eq(noSource.status, 422);
  eq(noSource.body.error, '来源声明不完整');
  ok(noSource.body.fields.sourceType, 'fields.sourceType');

  const reup = await fetchJson(
    '/api/libraries',
    jsonPost({ name: 'X', sourceType: 'reupload' }, AUTH),
  );
  eq(reup.status, 422);
  for (const f of ['originalCreator', 'originalCreatorId', 'sourceUrl', 'licenseInfo']) {
    ok(reup.body.fields[f], `fields.${f}`);
  }

  const susp = await fetchJson(
    '/api/libraries',
    jsonPost({ name: 'X', sourceType: 'original' }, SUSP),
  );
  eq(susp.status, 403, 'suspended 禁止建库');

  const valid = await fetchJson(
    '/api/libraries',
    jsonPost({ name: 'NewLib', sourceType: 'original' }, AUTH),
  );
  eq(valid.status, 422);
  eq(valid.body.error, '上传已过期或不存在，请重新上传');
});

// ── 6c. 阶段 3：上传管线 / download.zip / 管理后台 / 备份恢复 ────────────────
console.log('\n阶段 3 smoke：上传 + 下载 + admin + 备份断言开始\n');

// 真实 WAV（PCM8 mono 8kHz，0.5s = 4000 样本字节）——供时长探测断言
const realWav = (seconds = 0.5, rate = 8000) => {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate, 28); // byteRate = rate * 1 * 1
  b.writeUInt16LE(1, 32); // blockAlign
  b.writeUInt16LE(8, 34); // bits
  b.write('data', 36);
  b.writeUInt32LE(n, 40);
  return b;
};
// 手工拼 multipart：字段名/文件名可配（上传 zip 用 file，overlay 用 files[]+relativePaths）
const fileForm = (field, filename, buf, headers = AUTH.headers, extraFields = []) => {
  const boundary = '----smokeboundary42';
  const parts = [];
  for (const [k, v] of extraFields) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n`,
    ),
    buf,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return {
    method: 'POST',
    headers: { ...headers, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat(parts),
  };
};
// overlay 多文件形态：files[] × N + relativePaths × N
const overlayForm = (rel, buf, headers = SUPER.headers) => {
  const boundary = '----smokeboundary42';
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${rel.split('/').pop()}"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n`,
    ),
    buf,
    Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="relativePaths"\r\n\r\n${rel}\r\n--${boundary}--\r\n`),
  ]);
  return {
    method: 'POST',
    headers: { ...headers, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body,
  };
};

// ── 上传 e2e（直传 ≤80MB 路径）───────────────────────────────────────────────
const wavA = realWav(0.5);
const packZip = zipSync({
  'kick.wav': wavA,
  'Drums/snare.wav': wavA,
  'readme.txt': Buffer.from('hello'),
});
let upLibId = 0;
let uploadId1 = '';
await check('上传 e2e：scan → 建库 → D1 行 + R2 对象 + v1.0 快照 + 时长 0.5', async () => {
  const scan = await fetchJson('/api/uploads/scan', fileForm('file', 'pack.zip', packZip));
  eq(scan.status, 200, `scan 200（got ${scan.status}: ${JSON.stringify(scan.body)}）`);
  ok(scan.body.uploadId, 'uploadId');
  uploadId1 = scan.body.uploadId;
  eq(scan.body.totalFiles, 2, 'totalFiles');
  ok(scan.body.skipped.includes('readme.txt'), 'skipped 含 readme.txt');
  eq(scan.body.formats.wav, 2, 'formats.wav');

  const create = await fetchJson(
    '/api/libraries',
    jsonPost({ uploadId: uploadId1, name: 'UpLib', sourceType: 'original' }, AUTH),
  );
  eq(create.status, 200, `建库 200（got ${create.status}: ${JSON.stringify(create.body)}）`);
  upLibId = create.body.library.id;
  eq(create.body.library.file_count, 2, 'file_count');
  eq(create.body.library.version, '1.0');

  const rows = await d1
    .prepare(`SELECT path, duration FROM library_files WHERE library_id = ? ORDER BY path`)
    .bind(upLibId)
    .all();
  eq(rows.results.length, 2, 'D1 文件行 2');
  eq(rows.results[0].path, 'Drums/snare.wav');
  ok(Math.abs(rows.results[0].duration - 0.5) < 0.01, `duration≈0.5（got ${rows.results[0].duration}）`);

  ok(await r2.head(`community/${upLibId}/kick.wav`), 'live kick.wav');
  ok(await r2.head(`community/${upLibId}/Drums/snare.wav`), 'live snare.wav');
  ok(await r2.head(`community/${upLibId}/versions/1.0/kick.wav`), 'v1.0 快照 kick.wav');
  eq(await r2.head(`tmp-meta/${uploadId1}.json`), null, '清单已清');

  const detail = await fetchJson(`/api/libraries/${upLibId}`);
  eq(detail.status, 200);
  eq(detail.body.files.length, 2, '详情 files 2');
  const pub = await fetchJson('/api/libraries');
  ok(pub.body.libraries.some((l) => l.id === upLibId), '公开列表可见（original=verified）');

  // uploadId 一次性：重复使用 → 422
  const reuse = await fetchJson(
    '/api/libraries',
    jsonPost({ uploadId: uploadId1, name: 'UpLib2', sourceType: 'original' }, AUTH),
  );
  eq(reuse.status, 422, 'uploadId 一次性');
});

// ── zipGuard 攻击向量 ────────────────────────────────────────────────────────
await check('zipGuard：..穿越 / 可执行 / 纯txt / %2e%2e 各 422 + reasons 文案', async () => {
  const cases = [
    [zipSync({ '../evil.wav': wavA, 'ok.wav': wavA }), '路径穿越'],
    [zipSync({ 'x.exe': Buffer.from('MZ'), 'ok.wav': wavA }), '可执行文件'],
    [zipSync({ 'a.txt': Buffer.from('x') }), '没有音频文件'],
    [zipSync({ '%2e%2e/x.wav': wavA }), '路径穿越'],
    [zipSync({ './a.wav': wavA }), '空段或点段'],
    [zipSync({ 'a//b.wav': wavA }), '空段或点段'],
    [zipSync({ 'C:a.wav': wavA }), '盘符'],
    [zipSync({ 'dir/C:a.wav': wavA }), '盘符'],
  ];
  for (const [zip, expect] of cases) {
    const r = await fetchJson('/api/uploads/scan', fileForm('file', 'p.zip', zip));
    eq(r.status, 422, `422（${expect}）`);
    ok(
      (r.body.reasons ?? []).some((s) => s.includes(expect)),
      `reasons 含「${expect}」（got ${JSON.stringify(r.body)}）`,
    );
  }
});

// 2026-10-11 用户定：音效库上传不再支持 .osz 谱面包——文件名 .osz 拒收；包内含 .osu（改名成 .zip）也拒收。
await check('上传：.osz 谱面包（按文件名）与含 .osu 的 .zip（按内容）都 422；普通音效 zip 不受影响', async () => {
  const osz = await fetchJson('/api/uploads/scan', fileForm('file', 'map.osz', zipSync({ 'normal-hitclap.wav': wavA })));
  eq(osz.status, 422, '.osz 文件名 422');
  ok((osz.body.reasons ?? []).some((s) => s.includes('.osz')), `.osz 提示（got ${JSON.stringify(osz.body)}）`);
  const renamed = await fetchJson('/api/uploads/scan', fileForm('file', 'renamed.zip',
    zipSync({ 'Artist - Title (m) [Hard].osu': Buffer.from('osu file format v14'), 'normal-hitclap.wav': wavA })));
  eq(renamed.status, 422, '含 .osu 的 zip 422');
  ok((renamed.body.reasons ?? []).some((s) => s.includes('.osu')), `.osu 提示（got ${JSON.stringify(renamed.body)}）`);
  const plain = await fetchJson('/api/uploads/scan', fileForm('file', 'sounds.zip', zipSync({ 'normal-hitclap.wav': wavA })));
  eq(plain.status, 200, '普通音效 zip 200');
  if (plain.body?.uploadId) await fetchJson(`/api/uploads/${plain.body.uploadId}`, { method: 'DELETE', headers: AUTH.headers }).catch(() => {});
});

// ── 6d. 阶段 4：多格式压缩包（zip/rar/7z/tar/tar.gz/tar.bz2/tar.xz）──────────
console.log('\n阶段 4 smoke：多格式压缩包断言开始\n');

const FIXTURE_DIR = path.join(CLOUD_DIR, '.fixtures');
const fixtureBytes = (name) => new Uint8Array(readFileSync(path.join(FIXTURE_DIR, name)));
const probeJson = async (p) => {
  const r = await mfProbe.dispatchFetch(BASE + p);
  return r.json();
};

// ── 格式识别矩阵（魔数优先、扩展名兜底、冲突以内容为准）──────────────────────
await check('格式识别矩阵：七种魔数 + 扩展名兜底 + 伪造冲突 + 未知 null', async () => {
  const M = {
    zip: '504b0304',
    'zip-empty': '504b0506',
    rar4: '526172211a0700',
    rar5: '526172211a070100',
    '7z': '377abcaf271c',
    gz: '1f8b',
    bz2: '425a68',
    xz: 'fd377a585a00',
  };
  const cases = [
    [M.zip, '', 'zip'],
    [M['zip-empty'], '', 'zip'],
    [M.rar4, '', 'rar'],
    [M.rar5, '', 'rar'],
    [M['7z'], '', '7z'],
    [M.gz, '', 'tar.gz'],
    [M.bz2, '', 'tar.bz2'],
    [M.xz, '', 'tar.xz'],
    // tar：ustar 魔数在偏移 257
    ['00'.repeat(257) + '7573746172', '', 'tar'],
    // 扩展名兜底（魔数不命中时）
    ['00', 'a.zip', 'zip'],
    ['00', 'a.osz', null], // 2026-10-11：.osz 不再按 zip 识别（上传在 scanZipObject 按文件名与 .osu 内容拒收）
    ['00', 'a.rar', 'rar'],
    ['00', 'a.7z', '7z'],
    ['00', 'a.tar', 'tar'],
    ['00', 'a.tar.gz', 'tar.gz'],
    ['00', 'a.tgz', 'tar.gz'],
    ['00', 'a.tar.bz2', 'tar.bz2'],
    ['00', 'a.tar.xz', 'tar.xz'],
    ['00', 'a.txz', 'tar.xz'],
    ['00', 'A.TAR.GZ', 'tar.gz'], // 大小写不敏感
    // 冲突以魔数为准：rar 内容起个 .zip 名 → rar
    [M.rar5, 'fake.zip', 'rar'],
    [M.gz, 'fake.zip', 'tar.gz'],
    // 未知 → null
    ['00', '', null],
    ['00', 'a.exe', null],
    ['89504e47', 'a.png', null], // png 魔数不是归档
  ];
  for (const [hexStr, name, want] of cases) {
    const r = await probeJson(`/detect?hex=${hexStr}&name=${encodeURIComponent(name)}`);
    eq(r.format, want, `detect(${hexStr.slice(0, 12)}…, ${name || '(无名)'})`);
  }
  const r = await probeJson('/detect?hex=00');
  ok(r.label.includes('rar') && r.label.includes('7z'), '报错文案列出支持格式');
});

// ── 各格式解压正确性（真实 fixture，字节级硬断言）────────────────────────────
await check('archiveReader：tar/tar.gz/tar.bz2/tar.xz/7z 清单一致 + kick.wav 字节一致', async () => {
  const wantNames = ['Drums/snare.wav', 'kick.wav', 'readme.txt'];
  for (const fmt of ['tar', 'tar.gz', 'tar.bz2', 'tar.xz', '7z']) {
    const r = await probeJson(`/open/${fmt}`);
    ok(!r.error, `${fmt} 无错误（got ${r.error}）`);
    eq(r.format, fmt === '7z' ? '7z' : fmt, `${fmt} 格式识别`);
    const names = r.entries.filter((e) => !e.dir).map((e) => e.name).sort();
    eq(names.join(','), wantNames.join(','), `${fmt} 条目名`);
    eq(r.extracted.len, wavA.length, `${fmt} kick.wav 长度`);
    eq(r.extracted.head64, Buffer.from(wavA.subarray(0, 64)).toString('hex'), `${fmt} kick.wav 头部字节`);
  }
});

await check('archiveReader：rar 真实包（FolderTest.rar）清单 + 解压字节数正确', async () => {
  const r = await probeJson('/open/rar');
  ok(!r.error, `rar 无错误（got ${r.error}）`);
  const files = r.entries.filter((e) => !e.dir);
  eq(files.length, 2, 'rar 两个文件条目（另含 3 个目录条目）');
  ok(
    files.some((e) => e.name === 'Folder1/Folder Space/long.txt') &&
      files.some((e) => e.name === 'Folder1/Folder 中文/2中文.txt'),
    'rar 条目名含空格与中文',
  );
  const long = files.find((e) => e.name.endsWith('long.txt'));
  eq(r.extracted.len, long.size, 'long.txt 解压长度 = 清单 unpSize');
  ok(long.size > 1000000, 'long.txt 是大文件（真实解压，非空头）');
});

// ── e2e：各格式走 /api/uploads/scan 全链 ─────────────────────────────────────
await check('e2e 直传：tar/tar.gz/tar.bz2/tar.xz/7z 各 scan → 2 音频 + readme skipped', async () => {
  const fixtures = [
    ['pack.tar', 'pack.tar'],
    ['pack.tgz', 'pack.tar.gz'],
    ['pack.tar.bz2', 'pack.tar.bz2'],
    ['pack.txz', 'pack.tar.xz'],
    ['pack.7z', 'pack.7z'],
  ];
  for (const [uploadName, fixture] of fixtures) {
    const r = await fetchJson('/api/uploads/scan', fileForm('file', uploadName, fixtureBytes(fixture)));
    eq(r.status, 200, `${uploadName} scan 200（got ${r.status}: ${JSON.stringify(r.body)}）`);
    eq(r.body.totalFiles, 2, `${uploadName} totalFiles`);
    eq(r.body.formats.wav, 2, `${uploadName} formats.wav`);
    ok(r.body.skipped.includes('readme.txt'), `${uploadName} skipped readme.txt`);
    eq(r.body.totalSize, wavA.length * 2, `${uploadName} totalSize`);
    await cancelScanned(r.body.uploadId);
  }
});

await check('e2e multipart：tar.gz 分片 complete（带 filename）→ 扫描结果 200', async () => {
  const pack = fixtureBytes('pack.tar.gz');
  const create = await fetchJson(
    '/api/uploads/multipart/create',
    jsonPost({ size: pack.length }, AUTH),
  );
  eq(create.status, 200);
  const part = await fetchJson(
    `/api/uploads/multipart/part?key=${encodeURIComponent(create.body.key)}&uploadId=${encodeURIComponent(create.body.uploadId)}&partNumber=1`,
    { method: 'POST', headers: AUTH.headers, body: pack },
  );
  eq(part.status, 200);
  const done = await fetchJson(
    '/api/uploads/multipart/complete',
    jsonPost(
      {
        key: create.body.key,
        uploadId: create.body.uploadId,
        parts: [{ partNumber: 1, etag: part.body.etag }],
        filename: 'pack.tar.gz',
      },
      AUTH,
    ),
  );
  eq(done.status, 200, `complete 200（got ${done.status}: ${JSON.stringify(done.body)}）`);
  eq(done.body.totalFiles, 2, 'multipart tar.gz totalFiles');
  await cancelScanned(done.body.uploadId);
});

await check('e2e rar：FolderTest.rar 全 txt → 422「没有音频文件」（rar 链路真实工作）', async () => {
  const r = await fetchJson(
    '/api/uploads/scan',
    fileForm('file', 'FolderTest.rar', fixtureBytes('FolderTest.rar')),
  );
  eq(r.status, 422, `rar 422（got ${r.status}: ${JSON.stringify(r.body)}）`);
  ok(
    (r.body.reasons ?? []).some((s) => s.includes('没有音频文件')),
    'reasons 含「没有音频文件」——说明 rar 解压链路走到了 zipGuard',
  );
});

// ── 安全用例：手工构造 tar（../ 穿越、符号链接）；伪装包 ─────────────────────
const tarEntry = (name, data, typeflag = '0', linkname = '') => {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100);
  h.write('0000644\0', 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136);
  h.write('        ', 148); // chksum 先填空格（参与求和）
  h.write(typeflag, 156);
  if (linkname) h.write(linkname, 157, 100);
  h.write('ustar\0', 257);
  h.write('00', 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([h, data, pad]);
};
const makeTar = (...entries) => Buffer.concat([...entries, Buffer.alloc(1024)]);

await check('tar 安全：../ 穿越 422 + 符号链接 422 + 硬链接 422（zipGuard 平移）', async () => {
  const traversal = makeTar(tarEntry('../evil.wav', wavA), tarEntry('ok.wav', wavA));
  const r1 = await fetchJson('/api/uploads/scan', fileForm('file', 'evil.tar', traversal));
  eq(r1.status, 422, 'tar 穿越 422');
  ok((r1.body.reasons ?? []).some((s) => s.includes('路径穿越')), 'reasons 含路径穿越');

  const symlink = makeTar(tarEntry('link.wav', Buffer.alloc(0), '2', '/etc/passwd'), tarEntry('ok.wav', wavA));
  const r2res = await fetchJson('/api/uploads/scan', fileForm('file', 'link.tar', symlink));
  eq(r2res.status, 422, '符号链接 422');
  ok(
    (r2res.body.reasons ?? []).some((s) => s.includes('链接')),
    `reasons 含链接拒绝（got ${JSON.stringify(r2res.body)}）`,
  );

  const hardlink = makeTar(tarEntry('hard.wav', Buffer.alloc(0), '1', 'ok.wav'), tarEntry('ok.wav', wavA));
  const r3 = await fetchJson('/api/uploads/scan', fileForm('file', 'hard.tar', hardlink));
  eq(r3.status, 422, '硬链接 422');
});

await check('伪装与未知格式：txt 伪装 .zip → 422 zip 文案；随机字节无扩展名 → 422 支持清单', async () => {
  const fake = await fetchJson(
    '/api/uploads/scan',
    fileForm('file', 'fake.zip', Buffer.from('hello, not an archive')),
  );
  eq(fake.status, 422, '伪装 zip 422');
  ok(
    (fake.body.reasons ?? []).some((s) => s.includes('zip')),
    `按扩展名兜底走 zip 解析并报 zip 文案（got ${JSON.stringify(fake.body)}）`,
  );

  const unknown = await fetchJson(
    '/api/uploads/scan',
    fileForm('file', 'noext', Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])),
  );
  eq(unknown.status, 422, '未知格式 422');
  ok(
    (unknown.body.reasons ?? []).some((s) => s.includes('不支持的压缩包格式')),
    `reasons 含支持清单（got ${JSON.stringify(unknown.body)}）`,
  );
});

// ── multipart 三件套（>80MB 路径；smoke 用小 zip 单分片验证链路）─────────────
let mpLibId = 0;
await check('multipart：create → part → complete → 扫描结果 → 建库 200；abort ok', async () => {
  const create = await fetchJson(
    '/api/uploads/multipart/create',
    jsonPost({ size: packZip.length }, AUTH),
  );
  eq(create.status, 200, `create（got ${create.status}: ${JSON.stringify(create.body)}）`);
  ok(/^tmp-mp\/[0-9a-f-]{36}\.zip$/i.test(create.body.key), 'key 形态');
  eq(create.body.partSize, 10 * 1024 * 1024, 'partSize 10MB');

  const part = await fetchJson(
    `/api/uploads/multipart/part?key=${encodeURIComponent(create.body.key)}&uploadId=${encodeURIComponent(create.body.uploadId)}&partNumber=1`,
    { method: 'POST', headers: AUTH.headers, body: packZip },
  );
  eq(part.status, 200, `part（got ${part.status}: ${JSON.stringify(part.body)}）`);
  ok(part.body.etag, 'etag');

  const done = await fetchJson(
    '/api/uploads/multipart/complete',
    jsonPost(
      { key: create.body.key, uploadId: create.body.uploadId, parts: [{ partNumber: 1, etag: part.body.etag }] },
      AUTH,
    ),
  );
  eq(done.status, 200, `complete（got ${done.status}: ${JSON.stringify(done.body)}）`);
  eq(done.body.totalFiles, 2, 'complete 自带扫描结果');

  const lib = await fetchJson(
    '/api/libraries',
    jsonPost({ uploadId: done.body.uploadId, name: 'MpLib', sourceType: 'original', visibility: 'private' }, AUTH),
  );
  eq(lib.status, 200, `multipart 建库（got ${lib.status}: ${JSON.stringify(lib.body)}）`);
  mpLibId = lib.body.library.id;
  eq(lib.body.library.visibility, 'private');

  // key 形态校验 + abort
  const badKey = await fetchJson(
    '/api/uploads/multipart/complete',
    jsonPost({ key: 'tmp-zip/evil.zip', uploadId: 'x', parts: [{ partNumber: 1, etag: 'e' }] }, AUTH),
  );
  eq(badKey.status, 422, 'key 非法 422');
  const c2 = await fetchJson('/api/uploads/multipart/create', jsonPost({ size: 1 }, AUTH)); // 2026-10-08：size 必填
  const ab = await fetchJson(
    '/api/uploads/multipart/abort',
    jsonPost({ key: c2.body.key, uploadId: c2.body.uploadId }, AUTH),
  );
  eq(ab.status, 200);
  eq(ab.body.ok, true);
});

// ── 社区库版本发布（publishCommunityVersion 全链）────────────────────────────
await check('社区库发版：快照旧版 + 搬入新扫描 + diff + live/快照/版本号断言', async () => {
  const pack2 = zipSync({ 'kick.wav': realWav(0.25), 'New/hat.wav': wavA });
  const scan = await fetchJson('/api/uploads/scan', fileForm('file', 'p2.zip', pack2));
  eq(scan.status, 200);
  const r = await fetchJson(
    `/api/libraries/${upLibId}/versions`,
    jsonPost({ version: '1.1', notes: '第二季', uploadId: scan.body.uploadId }, AUTH),
  );
  eq(r.status, 200, `发版 200（got ${r.status}: ${JSON.stringify(r.body)}）`);
  eq(r.body.library.version, '1.1');
  eq(r.body.diff.added.join(','), 'New/hat.wav', 'diff.added');
  eq(r.body.diff.removed.length, 1, 'diff.removed snare');
  eq(r.body.diff.changed.join(','), 'kick.wav', 'diff.changed（size 变了）');
  ok(r.body.versions.some((v) => v.version === '1.1'), '版本行');

  eq(r.body.pending, false, '原创库发版直接生效');
  // 旧快照保留，公开指针切换到已批准不可变版本。
  ok(await r2.head(`community/${upLibId}/versions/1.0/Drums/snare.wav`), 'v1.0 快照保留 snare');
  ok(await r2.head(liveFileKey(r.body.library, 'New/hat.wav')), '当前不可变版本 hat');
  eq((await mf.dispatchFetch(`${BASE}/community/${upLibId}/Drums/snare.wav`)).status, 404, '旧内容不在公开索引');
  const kick = await readStoredAudio(r2,liveFileKey(r.body.library, 'kick.wav'));
  eq((await kick.arrayBuffer()).byteLength, realWav(0.25).length, 'live kick 是新字节');
});

// ── download.zip ─────────────────────────────────────────────────────────────
await check('download.zip：流式打包字节一致 / 官方库 403 / 私有库匿名 404', async () => {
  const r = await mf.dispatchFetch(`${BASE}/api/libraries/${upLibId}/download.zip`);
  eq(r.status, 200);
  eq(r.headers.get('Content-Type'), 'application/zip');
  ok(r.headers.get('Content-Disposition').includes('filename*='), 'Content-Disposition');
  const files = unzipSync(new Uint8Array(await r.arrayBuffer()));
  ok(files['kick.wav'], '含 kick.wav');
  ok(files['New/hat.wav'], '含 New/hat.wav');
  ok(!Object.keys(files).some((k) => k.startsWith('versions/')), '不含 versions/ 快照');
  ok(Buffer.from(files['kick.wav']).equals(realWav(0.25)), 'kick.wav 字节一致');

  eq((await fetchJson(`/api/libraries/${officialId}/download.zip`)).status, 403, '官方库 403');
  eq((await fetchJson(`/api/libraries/${mpLibId}/download.zip`)).status, 404, '私有库匿名 404');
});

// ── admin.mjs：角色矩阵 + 用户管理 ───────────────────────────────────────────
await check('admin 角色矩阵：dashboard 匿名 401 / user 403 / admin 200 / super 200', async () => {
  eq((await fetchJson('/api/admin/dashboard')).status, 401, '匿名 401');
  eq((await fetchJson('/api/admin/dashboard', AUTH)).status, 403, '普通用户 403');
  eq((await fetchJson('/api/admin/dashboard', ADMIN)).status, 200, 'admin 200');
  const sup = await fetchJson('/api/admin/dashboard', SUPER);
  eq(sup.status, 200, 'super 200');
  ok(sup.body.totals.users >= 6, 'totals.users');
  eq(sup.body.trends.users.length, 14, '14 天趋势');
  eq((await fetchJson('/api/admin/logs', ADMIN)).status, 200, 'logs admin 200');
  const users = await fetchJson('/api/admin/users?q=tester', ADMIN);
  eq(users.status, 200);
  ok(users.body.users.some((u) => u.username === 'Tester'), 'users 搜索');
});

await check('user role：super 升降 Other / admin 试改 403 / 自改 403 / 非法 422', async () => {
  const up = await fetchJson(
    `/api/admin/users/${otherId}/role`,
    jsonPost({ role: 'admin' }, SUPER),
  );
  eq(up.status, 200);
  eq(up.body.user.role, 'admin');
  const down = await fetchJson(
    `/api/admin/users/${otherId}/role`,
    jsonPost({ role: 'user' }, SUPER),
  );
  eq(down.body.user.role, 'user');
  eq(
    (await fetchJson(`/api/admin/users/${otherId}/role`, jsonPost({ role: 'admin' }, ADMIN))).status,
    403,
    'admin 无权改角色',
  );
  const self = await fetchJson(`/api/admin/users/${superId}/role`, jsonPost({ role: 'admin' }, SUPER));
  eq(self.status, 403);
  eq(self.body.error, '不能修改自己的角色');
  eq(
    (await fetchJson(`/api/admin/users/${otherId}/role`, jsonPost({ role: 'root' }, SUPER))).status,
    422,
    '非法角色 422',
  );
});

await check('user status：无原因 422 / 封禁 OAuth 用户 → 其会话失效', async () => {
  const noReason = await fetchJson(
    `/api/admin/users/${otherId}/status`,
    jsonPost({ status: 'banned' }, ADMIN),
  );
  eq(noReason.status, 422);
  eq(noReason.body.error, '封禁 / 暂停必须填写原因');

  const oauthRow = await d1.prepare(`SELECT id FROM users WHERE osu_id = 424242`).first();
  ok(oauthRow, 'OAuth 用户存在（阶段 2 回调链创建）');
  // 封禁前会话可用（favorites/mine 需登录）
  eq(
    (await fetchJson('/api/favorites/mine', { headers: { Cookie: `osl_session=${oauthToken}` } }))
      .status,
    200,
  );
  const ban = await fetchJson(
    `/api/admin/users/${oauthRow.id}/status`,
    jsonPost({ status: 'banned', reason: 'smoke 测试' }, ADMIN),
  );
  eq(ban.status, 200);
  eq(ban.body.user.status, 'banned');
  eq(
    (await fetchJson('/api/favorites/mine', { headers: { Cookie: `osl_session=${oauthToken}` } }))
      .status,
    401,
    '封禁杀会话 → 需登录端点 401',
  );
  const meAfter = await fetchJson('/api/me', { headers: { Cookie: `osl_session=${oauthToken}` } });
  eq(meAfter.status, 200, '/api/me 匿名语义 200');
  eq(meAfter.body.user, null, '会话已删 → user null');
  // 恢复（不还原会话，仅状态）——以免影响后续断言的语义
  await fetchJson(
    `/api/admin/users/${oauthRow.id}/status`,
    jsonPost({ status: 'normal' }, ADMIN),
  );
});

// ── adminOps：settings ───────────────────────────────────────────────────────
await check('settings：super 关评论 → POST 403 → 恢复；admin 403；坏 key 422', async () => {
  const off = await fetchJson(
    '/api/admin/settings',
    { ...jsonPost({ key: 'commentsEnabled', value: '0' }, SUPER), method: 'PUT' },
  );
  eq(off.status, 200);
  eq(off.body.settings.commentsEnabled, '0');
  const blocked = await fetchJson(
    `/api/libraries/${testLibId}/comments`,
    jsonPost({ content: 'x' }, OTHER),
  );
  eq(blocked.status, 403);
  eq(blocked.body.error, '评论功能已暂时关闭');
  const on = await fetchJson(
    '/api/admin/settings',
    { ...jsonPost({ key: 'commentsEnabled', value: '1' }, SUPER), method: 'PUT' },
  );
  eq(on.body.settings.commentsEnabled, '1');
  eq(
    (
      await fetchJson('/api/admin/settings', {
        ...jsonPost({ key: 'commentsEnabled', value: '0' }, ADMIN),
        method: 'PUT',
      })
    ).status,
    403,
    'admin 无权改设置',
  );
  const bad = await fetchJson(
    '/api/admin/settings',
    { ...jsonPost({ key: 'nope', value: '1' }, SUPER), method: 'PUT' },
  );
  eq(bad.status, 422);
  ok(bad.body.fields.nope.includes('未知设置项'), 'fields.nope');
  eq((await fetchJson('/api/admin/settings', ADMIN)).status, 200, 'GET settings admin 200');
});

// ── adminOps：review 队列 ────────────────────────────────────────────────────
await check('review：队列含 PendingLib → approve → 匿名可见；重复操作 422；reject 需原因', async () => {
  const pendingLibId = Number(
    (await d1.prepare(`SELECT id FROM libraries WHERE library_name = 'PendingLib'`).first()).id,
  );
  eq((await fetchJson(`/api/libraries/${pendingLibId}`)).status, 404, '待审库匿名 404');
  const list = await fetchJson('/api/admin/review', ADMIN);
  eq(list.status, 200);
  ok(list.body.libraries.some((l) => l.id === pendingLibId), '队列含 PendingLib');

  const noReason = await fetchJson(
    `/api/admin/review/${pendingLibId}`,
    jsonPost({ action: 'reject' }, ADMIN),
  );
  eq(noReason.status, 422, 'reject 需原因');

  const ap = await fetchJson(
    `/api/admin/review/${pendingLibId}`,
    jsonPost({ action: 'approve' }, ADMIN),
  );
  eq(ap.status, 200);
  eq(ap.body.library.verification_status, 'approved');
  eq((await fetchJson(`/api/libraries/${pendingLibId}`)).status, 200, '过审后匿名可见');
  const again = await fetchJson(
    `/api/admin/review/${pendingLibId}`,
    jsonPost({ action: 'approve' }, ADMIN),
  );
  eq(again.status, 422, '非待审重复操作 422');
});

// ── adminOps：reports ────────────────────────────────────────────────────────
await check('安全：首页公开列表排除隐藏库，举报隐藏官方库仅超级管理员可处理', async () => {
  await d1.prepare("UPDATE libraries SET status='hidden' WHERE id IN (?,?)").bind(testLibId, officialId).run();
  try {
    const lists = await fetchJson('/api/libraries');
    eq(lists.status, 200);
    for (const items of [lists.body.libraries]) {
      ok(items.every((l) => l.id !== testLibId && l.id !== officialId), '隐藏库不出现在首页列表');
    }
  } finally {
    await d1.prepare("UPDATE libraries SET status='visible' WHERE id IN (?,?)").bind(testLibId, officialId).run();
  }
  const report = await fetchJson('/api/reports', jsonPost({ targetType: 'library', targetId: String(officialId), kind: 'other', description: 'official privilege control' }, AUTH));
  eq(report.status, 200, JSON.stringify(report.body));
  const reportId = report.body.report.id;
  try {
    eq((await fetchJson(`/api/admin/reports/${reportId}`, jsonPost({ action: 'hide' }, ADMIN))).status, 403, '普通管理员拒绝');
    eq((await d1.prepare('SELECT status FROM reports WHERE id=?').bind(reportId).first()).status, 'open', '拒绝不消耗举报');
    eq((await d1.prepare('SELECT status FROM libraries WHERE id=?').bind(officialId).first()).status, 'visible', '拒绝不隐藏官方库');
    eq((await fetchJson(`/api/admin/reports/${reportId}`, jsonPost({ action: 'hide' }, SUPER))).status, 200, '超管允许');
    eq((await d1.prepare('SELECT status FROM reports WHERE id=?').bind(reportId).first()).status, 'resolved');
    eq((await d1.prepare('SELECT status FROM libraries WHERE id=?').bind(officialId).first()).status, 'hidden');
  } finally {
    await d1.prepare("UPDATE libraries SET status='visible' WHERE id=?").bind(officialId).run();
  }
});

await check('reports：举报 200 → dup 409 → admin 列表带 target_label → resolve → 再操作 422', async () => {
  const r = await fetchJson(
    '/api/reports',
    jsonPost({ targetType: 'library', targetId: String(testLibId), kind: 'spam', description: 'test' }, AUTH),
  );
  eq(r.status, 200);
  const reportId = r.body.report.id;
  eq(
    (
      await fetchJson(
        '/api/reports',
        jsonPost({ targetType: 'library', targetId: String(testLibId), kind: 'spam' }, AUTH),
      )
    ).status,
    409,
    '重复举报 409',
  );
  const bad = await fetchJson(
    '/api/reports',
    jsonPost({ targetType: 'library', targetId: String(testLibId), kind: 'nope' }, OTHER),
  );
  eq(bad.status, 422, '非法 kind 422');

  const list = await fetchJson('/api/admin/reports?status=open', ADMIN);
  eq(list.status, 200);
  const row = list.body.reports.find((x) => x.id === reportId);
  ok(row, '列表含该举报');
  eq(row.target_label, 'TestLib2', 'target_label（PATCH 段落已改名）');
  eq(row.reporter_username, 'Tester');

  const res = await fetchJson(`/api/admin/reports/${reportId}`, jsonPost({ action: 'resolve' }, ADMIN));
  eq(res.status, 200);
  eq(res.body.report.status, 'resolved');
  eq(
    (await fetchJson(`/api/admin/reports/${reportId}`, jsonPost({ action: 'dismiss' }, ADMIN))).status,
    422,
    '已处理再操作 422',
  );
});

// ── adminOps：comments 管理 ──────────────────────────────────────────────────
await check('comments 管理：admin 隐藏 → 公开列表消失 → DELETE', async () => {
  const c = await d1
    .prepare(`SELECT id FROM comments WHERE library_id = ? AND content = 'nice pack'`)
    .bind(testLibId)
    .first();
  ok(c, '夹具评论存在');
  const hide = await fetchJson(
    `/api/admin/comments/${c.id}/status`,
    jsonPost({ status: 'hidden' }, ADMIN),
  );
  eq(hide.status, 200);
  eq(hide.body.comment.status, 'hidden');
  const pub = await fetchJson(`/api/libraries/${testLibId}/comments`);
  ok(!pub.body.comments.some((x) => x.id === c.id), '公开列表已消失');
  const adminList = await fetchJson('/api/admin/comments?q=nice', ADMIN);
  ok(adminList.body.comments.some((x) => x.id === c.id), 'admin 列表仍可见');
  const del = await fetchJson(`/api/admin/comments/${c.id}`, { method: 'DELETE', ...ADMIN });
  eq(del.status, 200);
  eq(await d1.prepare(`SELECT id FROM comments WHERE id = ?`).bind(c.id).first(), null, '行已删');
});

// ── adminOps：官方 overlay（superadmin）──────────────────────────────────────
await check('overlay：super 上传 __extra__ → /sounds-extra 200 → admin 403 → DELETE → 404', async () => {
  const up = await mf.dispatchFetch(
    `${BASE}/api/admin/official/files`,
    overlayForm('Extra/hit.wav', wavA),
  );
  eq(up.status, 200, `overlay 上传（got ${up.status}）`);
  const upBody = await up.json();
  eq(upBody.files.join(','), '__extra__/Extra/hit.wav');
  const row = await d1
    .prepare(`SELECT path, duration FROM library_files WHERE library_id = ? AND path = '__extra__/Extra/hit.wav'`)
    .bind(officialId)
    .first();
  ok(row, 'DB 行注册');
  ok(Math.abs(row.duration - 0.5) < 0.01, 'overlay 时长重探');

  const audio = await mf.dispatchFetch(`${BASE}/sounds-extra/Extra/hit.wav`);
  eq(audio.status, 200, 'sounds-extra 流 200');

  const deny = await fetchJson(
    '/api/admin/official/files',
    overlayForm('Extra/x.wav', wavA, ADMIN.headers),
  );
  eq(deny.status, 403, 'admin 无 overlay 权限');
  eq((await fetchJson('/api/admin/files', { ...jsonPost({libraryId:officialId,path:'__extra__/Extra/hit.wav'},ADMIN),method:'DELETE' })).status,403,'通用删除也拒绝admin');
  eq((await fetchJson('/api/admin/files/replace',fileForm('file','hit.wav',wavA,ADMIN.headers,[['libraryId',String(officialId)],['path','__extra__/Extra/hit.wav']]))).status,403,'通用替换也拒绝admin');
  eq((await mf.dispatchFetch(`${BASE}/sounds-extra/Extra/hit.wav`)).status,200,'越权尝试后原音频保留');

  const del = await fetchJson('/api/admin/official/files', {
    ...jsonPost({ path: '__extra__/Extra/hit.wav' }, SUPER),
    method: 'DELETE',
  });
  eq(del.status, 200);
  eq((await mf.dispatchFetch(`${BASE}/sounds-extra/Extra/hit.wav`)).status, 404, '删除后 404');
  eq(
    await d1
      .prepare(`SELECT id FROM library_files WHERE library_id = ? AND path = '__extra__/Extra/hit.wav'`)
      .bind(officialId)
      .first(),
    null,
    'DB 行已删',
  );
});

// ── adminOps：file 管理（删/换/重探 + 官方只读）──────────────────────────────
// 注意：此刻 UpLib 已发版 1.1（live = kick.wav + New/hat.wav），删 New/hat.wav
await check('file 管理：删 hat → 换 kick（size/duration 更新）→ regen → 官方非 extra 403', async () => {
  const del = await fetchJson('/api/admin/files', {
    ...jsonPost({ libraryId: upLibId, path: 'New/hat.wav' }, ADMIN),
    method: 'DELETE',
  });
  eq(del.status, 200, `删文件（got ${del.status}: ${JSON.stringify(del.body)}）`);
  eq(await r2.head(`community/${upLibId}/New/hat.wav`), null, 'R2 对象已删');
  eq(
    await d1
      .prepare(`SELECT id FROM library_files WHERE library_id = ? AND path = 'New/hat.wav'`)
      .bind(upLibId)
      .first(),
    null,
    '文件行已删',
  );

  const newKick = realWav(1); // 1s，字节数与时长都变
  const rep = await fetchJson(
    '/api/admin/files/replace',
    fileForm('file', 'kick.wav', newKick, ADMIN.headers, [
      ['libraryId', String(upLibId)],
      ['path', 'kick.wav'],
    ]),
  );
  eq(rep.status, 200, `替换（got ${rep.status}: ${JSON.stringify(rep.body)}）`);
  eq(rep.body.file.size, newKick.length, 'size 更新');
  ok(Math.abs(rep.body.file.duration - 1) < 0.01, 'duration 重探 1s');

  const regen = await fetchJson(
    '/api/admin/files/regen',
    jsonPost({ libraryId: upLibId, path: 'kick.wav' }, ADMIN),
  );
  eq(regen.status, 200);
  ok(regen.body.duration != null, 'regen duration 非 null');

  const ro = await fetchJson('/api/admin/files', {
    ...jsonPost({ libraryId: officialId, path: 'Cursor/cursor-click.wav' }, SUPER),
    method: 'DELETE',
  });
  eq(ro.status, 403, '官方非 extra 文件只读');
  eq((await fetchJson('/api/admin/files?q=kick', ADMIN)).status, 200, 'files 列表 200');
});

// ── adminOps：libraries 列表 / status ─────────────────────────────
await check('安全：管理员删除及替换活跃文件不修改批准历史，恢复历史仍得到原始字节', async () => {
  let id;
  const scan = async (files) => {
    const r = await fetchJson('/api/uploads/scan', fileForm('file', 'immutable.zip', zipSync(files)));
    eq(r.status, 200, JSON.stringify(r.body));
    return r.body.uploadId;
  };
  try {
    const created = await fetchJson('/api/libraries', jsonPost({ uploadId: await scan({ 'kick.wav': realWav(0.1) }), name: 'AdminImmutable', sourceType: 'original' }, AUTH));
    eq(created.status, 200, JSON.stringify(created.body));
    id = created.body.library.id;
    const originalKick = realWav(0.2), originalHat = realWav(0.3);
    const published = await fetchJson(`/api/libraries/${id}/versions`, jsonPost({ version: '1.1', uploadId: await scan({ 'kick.wav': originalKick, 'hat.wav': originalHat }) }, AUTH));
    eq(published.status, 200, JSON.stringify(published.body));
    const historicalPrefix = published.body.library.active_prefix;
    ok(historicalPrefix);
    eq((await fetchJson('/api/admin/files', { ...jsonPost({ libraryId: id, path: 'hat.wav' }, ADMIN), method: 'DELETE' })).status, 200);
    const replaced = await fetchJson('/api/admin/files/replace', fileForm('file', 'kick.wav', realWav(0.4), ADMIN.headers, [['libraryId', String(id)], ['path', 'kick.wav']]));
    eq(replaced.status, 200, JSON.stringify(replaced.body));
    const current = await mf.dispatchFetch(`${BASE}/community/${id}/kick.wav`);
    eq(current.status, 200);
    ok(Buffer.from(await current.arrayBuffer()).equals(realWav(0.4)), '当前正式文件确已替换');
    eq((await mf.dispatchFetch(`${BASE}/community/${id}/hat.wav`)).status, 404, '当前正式文件确已删除');
    for (const [name, bytes] of [['kick.wav', originalKick], ['hat.wav', originalHat]]) {
      const old = await readStoredAudio(r2,`${historicalPrefix}${name}`);
      ok(old, '批准历史对象仍存在');
      ok(Buffer.from(await old.arrayBuffer()).equals(bytes), '批准历史字节没有被管理员维护改变');
    }
    const restored = await fetchJson(`/api/libraries/${id}/versions/1.1/restore`, jsonPost({}, AUTH));
    eq(restored.status, 200, JSON.stringify(restored.body));
    for (const [name, bytes] of [['kick.wav', originalKick], ['hat.wav', originalHat]]) {
      const actual = await mf.dispatchFetch(`${BASE}/community/${id}/${name}`);
      eq(actual.status, 200);
      ok(Buffer.from(await actual.arrayBuffer()).equals(bytes), '历史恢复精确字节');
    }
  } finally {
    if (id) eq((await fetchJson(`/api/libraries/${id}`, { method: 'DELETE', headers: AUTH.headers })).status, 200);
  }
});

await check('admin libraries：列表 200 / 隐藏 UpLib → 公开列表消失 → 恢复 / 精选接口退役', async () => {
  const list = await fetchJson('/api/admin/libraries?q=up', ADMIN);
  eq(list.status, 200);
  ok(list.body.libraries.some((l) => l.id === upLibId), '列表含 UpLib');

  const hide = await fetchJson(
    `/api/admin/libraries/${upLibId}/status`,
    jsonPost({ status: 'hidden' }, ADMIN),
  );
  eq(hide.status, 200);
  eq(hide.body.library.status, 'hidden');
  const pub = await fetchJson('/api/libraries');
  ok(!pub.body.libraries.some((l) => l.id === upLibId), '隐藏后公开列表消失');
  const show = await fetchJson(
    `/api/admin/libraries/${upLibId}/status`,
    jsonPost({ status: 'visible' }, ADMIN),
  );
  eq(show.body.library.status, 'visible');
  const bad = await fetchJson(
    `/api/admin/libraries/${upLibId}/status`,
    jsonPost({ status: 'nope' }, ADMIN),
  );
  eq(bad.status, 422);

  eq((await fetchJson(`/api/admin/libraries/${upLibId}/featured`, jsonPost({ featured: 1 }, ADMIN))).status, 404, '精选接口已删除');
  // 官方库隐藏需 superadmin
  eq(
    (
      await fetchJson(
        `/api/admin/libraries/${officialId}/status`,
        jsonPost({ status: 'hidden' }, ADMIN),
      )
    ).status,
    403,
    'admin 不能动官方库',
  );
});

// ── adminOps：storage + clean-tmp ────────────────────────────────────────────
await check('storage：dirs/counts 形状 + dbBytes 0；clean-tmp 200', async () => {
  const s = await fetchJson('/api/admin/storage', ADMIN);
  eq(s.status, 200);
  eq(s.body.dbBytes, 0, 'D1 不暴露文件大小');
  ok(Array.isArray(s.body.dirs) && s.body.dirs.length === 6, 'dirs 6 项（含共享音频）');
  ok(s.body.dirs.some((d) => d.name === 'community'), '含 community');
  ok(s.body.dirs.some((d) => d.name === 'library-sounds' && d.path === 'r2:sounds/'), '含旧 Lasse 音频存储');
  ok(typeof s.body.counts.users === 'number', 'counts.users');
  const clean = await fetchJson('/api/admin/storage/clean-tmp', jsonPost({}, ADMIN));
  eq(clean.status, 200);
  eq(clean.body.ok, true);
});

// ── adminOps：reindex（覆盖 data/audio.json —— 必须排在阶段 1 sounds 断言之后）─
await check('reindex：重扫 R2 sounds/ → officialFiles 3 → /api/sounds 变 3 条', async () => {
  const current = await fetchJson(`/api/libraries/${upLibId}`);
  const beforePaths = current.body.files.map(f => f.path).sort().join(',');
  const beforeAudio = Buffer.from(await (await mf.dispatchFetch(`${BASE}/community/${upLibId}/kick.wav`)).arrayBuffer());
  ok(current.body.library.active_prefix, '普通库已采用活跃不可变版本');
  const r = await fetchJson('/api/admin/reindex', jsonPost({}, ADMIN));
  eq(r.status, 200, `reindex（got ${r.status}: ${JSON.stringify(r.body)}）`);
  eq(r.body.officialFiles, 3, '官方库 3 行（2 cursor + 1 special-chars）');
  const sounds = await fetchJson('/api/sounds');
  eq(sounds.body.sounds.length, 3, 'audio.json 重建为 3 条');
  ok(
    sounds.body.sounds.some((s) => s.path === 'test #dir/with space&x.wav'),
    'special-chars 进索引',
  );
  const after = await fetchJson(`/api/libraries/${upLibId}`);
  eq(after.body.library.active_prefix, current.body.library.active_prefix, '重建不能改变正式版本指针');
  eq(after.body.files.map(f => f.path).sort().join(','), beforePaths, '重建读取活跃版本且不混入旧快照');
  const kick = await mf.dispatchFetch(`${BASE}/community/${upLibId}/kick.wav`);
  eq(kick.status, 200);
  ok(Buffer.from(await kick.arrayBuffer()).equals(beforeAudio), '重建后活跃音频字节不变');
  eq((await mf.dispatchFetch(`${BASE}/community/${upLibId}/Drums/snare.wav`)).status, 404, '旧版本文件不能重新进入公开索引');
});

// ── 安全自检（2026-10-08，SECURITY_SELF_AUDIT.md）──────────────────────────
// 独立夹具（原 HiddenLib 已被前面的级联删除断言删掉）：库主均为 Tester。
const secLib = async (name, cols, vals) => {
  await d1
    .prepare(`INSERT INTO libraries (owner_id, library_name, ${cols}) VALUES (?, ?, ${vals})`)
    .bind(testerId, name)
    .run();
  return Number((await d1.prepare(`SELECT id FROM libraries WHERE library_name = ?`).bind(name).first()).id);
};
const secPriv = await secLib('SecPriv', 'visibility', `'private'`);
const secPend = await secLib('SecPend', 'visibility, verification_status', `'public', 'pending'`);
const secHidden = await secLib('SecHidden', 'visibility, verification_status, status', `'public', 'verified', 'hidden'`);
for (const [id, f] of [[secPriv, 'p.wav'], [secPend, 'q.wav'], [secHidden, 'h.wav']]) {
  await r2.put(`community/${id}/${f}`, fakeWav(`sec-${f}`));
  await d1
    .prepare(
      `INSERT INTO library_files (library_id, filename, path, category, format, size, duration)
       VALUES (?, ?, ?, '', 'wav', ?, 0.1)`,
    )
    .bind(id, f, f, fakeWav(`sec-${f}`).length)
    .run();
}
const statusOf = async (p, init) => (await mf.dispatchFetch(BASE + p, init)).status;

await check('安全 H1：/community/:id/* 私有 / 待审 / 下架库对无权者 404，库主与管理员照常', async () => {
  eq(await statusOf(`/community/${testLibId}/kick.wav`), 200, '公开库匿名 200（回归）');
  eq(await statusOf(`/community/${secPriv}/p.wav`), 404, '私有库匿名 404');
  eq(await statusOf(`/community/${secPriv}/p.wav`, OTHER), 404, '私有库他人 404');
  eq(await statusOf(`/community/${secPriv}/p.wav`, AUTH), 200, '私有库库主 200');
  eq(await statusOf(`/community/${secPend}/q.wav`), 404, '待审库匿名 404');
  eq(await statusOf(`/community/${secPend}/q.wav`, ADMIN), 200, '待审库管理员 200');
  eq(await statusOf(`/community/${secHidden}/h.wav`, OTHER), 404, '下架库他人 404');
  eq(await statusOf(`/community/${secHidden}/h.wav`, ADMIN), 200, '下架库管理员 200');
});

await check('安全 H1：非公开库音频 Cache-Control 为 private；可下架的公开库每次验证', async () => {
  const priv = await mf.dispatchFetch(`${BASE}/community/${secPriv}/p.wav`, AUTH);
  ok((priv.headers.get('Cache-Control') ?? '').startsWith('private'), `私有库 private（got ${priv.headers.get('Cache-Control')}）`);
  const pub = await mf.dispatchFetch(`${BASE}/community/${testLibId}/kick.wav`);
  eq(pub.headers.get('Cache-Control'), 'private, no-cache, must-revalidate');
  await d1.prepare("UPDATE libraries SET visibility='private' WHERE id=?").bind(testLibId).run();
  try {
    for (const init of [{method:'GET'}, {method:'HEAD'}, {headers:{Range:'bytes=0-3'}}, {headers:{'If-None-Match':pub.headers.get('ETag')}}]) {
      eq((await mf.dispatchFetch(`${BASE}/community/${testLibId}/kick.wav`,init)).status,404,'转私有后禁止重用录音');
    }
  } finally {
    await d1.prepare("UPDATE libraries SET visibility='public' WHERE id=?").bind(testLibId).run();
  }
});

await check('安全 H1：单文件下载 /api/libraries/:id/file/download 同样门禁', async () => {
  const q = (id, f) => `/api/libraries/${id}/file/download?path=${encodeURIComponent(f)}`;
  eq(await statusOf(q(secPriv, 'p.wav')), 404, '私有库匿名 404');
  eq(await statusOf(q(secPriv, 'p.wav'), AUTH), 200, '私有库库主 200');
  eq(await statusOf(q(secHidden, 'h.wav'), OTHER), 404, '下架库他人 404');
  eq(await statusOf(q(secPend, 'q.wav')), 404, '待审库匿名 404');
});

await check('安全 M4：版本列表 / 封面读取对私有、下架库同样门禁', async () => {
  eq((await fetchJson(`/api/libraries/${secPriv}/versions`)).status, 404, '私有库版本匿名 404');
  eq((await fetchJson(`/api/libraries/${secPriv}/versions`, AUTH)).status, 200, '私有库版本库主 200');
  eq((await fetchJson(`/api/libraries/${secHidden}/versions`, OTHER)).status, 404, '下架库版本他人 404');
  await d1.prepare(`UPDATE libraries SET cover_image = 'cover.png' WHERE id = ?`).bind(secPriv).run();
  await r2.put(`community/${secPriv}/cover.png`, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
  eq(await statusOf(`/api/libraries/${secPriv}/cover`), 404, '私有库封面匿名 404');
  eq(await statusOf(`/api/libraries/${secPriv}/cover`, AUTH), 200, '私有库封面库主 200');
});

await check('安全 M4：收藏 / 评分 / 评论看不到的库一律 404（不泄露存在）；库主可评论自己的待审库', async () => {
  const fav = (targetType, targetId) =>
    fetchJson('/api/favorites/toggle', jsonPost({ targetType, targetId }, OTHER));
  eq((await fav('library', String(secPriv))).status, 404, '收藏私有库 404');
  eq((await fav('file', `${secPriv}:p.wav`)).status, 404, '收藏私有库文件 404');
  eq((await fav('library', String(secPend))).status, 404, '收藏待审库 404');
  eq((await fetchJson(`/api/libraries/${secPriv}/rating`, jsonPost({ score: 5 }, OTHER))).status, 404, '评分私有库 404');
  eq((await fetchJson(`/api/libraries/${secPend}/rating`, jsonPost({ score: 5 }, OTHER))).status, 404, '评分待审库 404');
  eq((await fetchJson(`/api/libraries/${secPriv}/comments`, jsonPost({ content: 'hi' }, OTHER))).status, 404, '评论私有库 404');
  eq((await fetchJson(`/api/libraries/${secPend}/comments`, jsonPost({ content: 'hi' }, OTHER))).status, 404, '评论待审库 404');
  eq((await fetchJson(`/api/libraries/${secPend}/comments`, jsonPost({ content: '自查' }, AUTH))).status, 200, '库主评论自己的待审库 200');
});

await check('安全 M4：「我的收藏」不回显已看不到的库名 / 封面 / 库主', async () => {
  // 模拟「收藏后库被设为私有」：直接插收藏行
  await d1
    .prepare(`INSERT OR IGNORE INTO favorites (user_id, target_type, target_id) VALUES (?, 'library', ?)`)
    .bind(otherId, String(secPriv))
    .run();
  await d1
    .prepare(`INSERT OR IGNORE INTO favorites (user_id, target_type, target_id) VALUES (?, 'file', ?)`)
    .bind(otherId, `${secPriv}:p.wav`)
    .run();
  await d1
    .prepare(`INSERT OR IGNORE INTO favorites (user_id, target_type, target_id) VALUES (?, 'library', ?)`)
    .bind(otherId, String(testLibId))
    .run();
  const r = await fetchJson('/api/favorites/mine', OTHER);
  eq(r.status, 200);
  const lib = r.body.library.find((f) => f.target_id === String(secPriv));
  ok(lib, '收藏行仍在（可取消）');
  eq(lib.name, null, '库名不回显');
  eq(lib.cover_image, null, '封面不回显');
  eq(lib.owner_id, null, '库主不回显');
  const file = r.body.file.find((f) => f.target_id === `${secPriv}:p.wav`);
  eq(file.libraryName, null, '文件收藏不回显库名');
  // 公开库照常回显
  const pub = r.body.library.find((f) => f.target_id === String(testLibId));
  ok(pub && typeof pub.name === 'string' && pub.name.length > 0, '公开库照常回显库名');
});

// —— H2：内容变更后按审核规则打回待审 ——
const secReup = await secLib(
  'SecReup',
  'visibility, verification_status, source_type, version',
  `'public', 'verified', 'reupload', '1.0'`,
);
const secOrig = await secLib(
  'SecOrig',
  'visibility, verification_status, source_type, version',
  `'public', 'verified', 'original', '1.0'`,
);
for (const id of [secReup, secOrig]) {
  await r2.put(`community/${id}/a.wav`, realWav(0.2));
  await r2.put(`community/${id}/versions/1.0/a.wav`, realWav(0.2));
  await d1
    .prepare(
      `INSERT INTO library_files (library_id, filename, path, category, format, size, duration)
       VALUES (?, 'a.wav', 'a.wav', '', 'wav', ?, 0.2)`,
    )
    .bind(id, realWav(0.2).length)
    .run();
}
// Other 关注 Tester：用来断言「打回待审的库不给粉丝发版本通知」
await d1.prepare(`INSERT OR IGNORE INTO follows (follower_id, followee_id) VALUES (?, ?)`).bind(otherId, testerId).run();
const scanPack = async (name) => {
  const scan = await fetchJson('/api/uploads/scan', fileForm('file', name, zipSync({ 'a.wav': realWav(0.3), 'b.wav': realWav(0.1) })));
  eq(scan.status, 200, `scan 200（got ${scan.status}）`);
  return scan.body.uploadId;
};
const verificationOf = async (id) =>
  (await d1.prepare(`SELECT verification_status AS v FROM libraries WHERE id = ?`).bind(id).first()).v;

const revisionNotifications = async (id, type = 'library_version', userId = otherId) =>
  (await d1.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND type=? AND payload LIKE ?')
    .bind(userId, type, `%"libraryId":${id}%`).first()).n;
const verifyIsolatedRevision = async (id, response, oldVersion, nextVersion, nextPath = 'b.wav') => {
  eq(response.body.pending, true, '新内容独立候审');
  eq(response.body.library.version, oldVersion, '响应保持旧公开版本');
  ok(response.body.revisionId, '提交含明确 UUID');
  ok(['verified', 'approved'].includes(response.body.library.verification_status), '正式库仍已审核');
  eq(await verificationOf(id), response.body.library.verification_status, '正式库审核状态不被候审修改');
  const publicDetail = await fetchJson(`/api/libraries/${id}`);
  eq(publicDetail.status, 200, '旧正式库继续公开');
  eq(publicDetail.body.library.version, oldVersion);
  eq((await mf.dispatchFetch(`${BASE}/community/${id}/a.wav`)).status, 200, '旧文件仍公开');
  if (nextPath === 'b.wav') eq((await mf.dispatchFetch(`${BASE}/community/${id}/b.wav`)).status, 404, '新文件未进入正式索引');
  const preview = `/api/libraries/${id}/revisions/${response.body.revisionId}`;
  for (const p of [preview, `${preview}/file?path=${nextPath}`]) {
    eq((await mf.dispatchFetch(BASE + p)).status, 404, '候审预览匿名 404');
    eq((await mf.dispatchFetch(BASE + p, OTHER)).status, 404, '其他用户不能预览');
    for (const auth of [AUTH, ADMIN]) {
      const r = await mf.dispatchFetch(BASE + p, auth);
      eq(r.status, 200, '库主及管理员能预览');
      eq(r.headers.get('Cache-Control'), 'private, no-store', '候审预览不缓存');
      await r.arrayBuffer();
    }
  }
  const ownerPreview = await fetchJson(preview, AUTH);
  eq(ownerPreview.body.revision.version, nextVersion);
  const raw = await d1.prepare('SELECT prefix FROM library_revisions WHERE id=?').bind(response.body.revisionId).first();
  eq((await mf.dispatchFetch(`${BASE}/${raw.prefix}${nextPath}`)).status, 404, '候审物理路径不能绕过公开路由');
};
const approveRevisionOnce = async (id, revisionId, nextVersion) => {
  const versionsBefore = (await d1.prepare('SELECT COUNT(*) AS n FROM library_versions WHERE library_id=?').bind(id).first()).n;
  const notifyBefore = await revisionNotifications(id);
  const reviewBefore = await revisionNotifications(id, 'review_approved', testerId);
  eq((await fetchJson(`/api/admin/review/${id}`, jsonPost({ action: 'approve' }, ADMIN))).status, 409, '缺少明确提交 UUID 拒绝');
  for (let attempt = 0; attempt < 2; attempt++) {
    const approved = await fetchJson(`/api/admin/review/${id}`, jsonPost({ action: 'approve', revisionId }, ADMIN));
    eq(approved.status, 200, `批准及安全重试 ${JSON.stringify(approved.body)}`);
    eq(approved.body.library.version, nextVersion);
  }
  eq((await d1.prepare('SELECT COUNT(*) AS n FROM library_versions WHERE library_id=?').bind(id).first()).n, versionsBefore + 1, '审核重试只有一条版本');
  eq(await revisionNotifications(id), notifyBefore + 1, '粉丝只收到一次版本通知');
  eq(await revisionNotifications(id, 'review_approved', testerId), reviewBefore + 1, '库主只收到一次审核通知');
  const active = await d1.prepare('SELECT active_prefix FROM libraries WHERE id=?').bind(id).first();
  const candidate = await d1.prepare('SELECT prefix FROM library_revisions WHERE id=?').bind(revisionId).first();
  eq(active.active_prefix, candidate.prefix, '正式指针只在批准后切换');
};

await check('安全 H2：转载库候审内容隔离，旧版持续公开；明确审核批准原子切换，重试幂等', async () => {
  const before = await revisionNotifications(secReup);
  const r = await fetchJson(`/api/libraries/${secReup}/versions`,
    jsonPost({ version: '1.1', notes: 'swap', uploadId: await scanPack('reup.zip') }, AUTH));
  eq(r.status, 200, `发版 ${JSON.stringify(r.body)}`);
  await verifyIsolatedRevision(secReup, r, '1.0', '1.1');
  const reindex = await fetchJson('/api/admin/reindex', jsonPost({}, ADMIN));
  eq(reindex.status, 200, '候审期间可重建索引');
  eq((await mf.dispatchFetch(`${BASE}/community/${secReup}/b.wav`)).status, 404, '重建也不能把候审内容提前公开');
  const prior = await mf.dispatchFetch(`${BASE}/community/${secReup}/a.wav`);
  eq(prior.status, 200);
  ok(Buffer.from(await prior.arrayBuffer()).equals(realWav(0.2)), '候审期间重建仍是旧批准文件');
  eq(await revisionNotifications(secReup), before, '候审不发粉丝通知');
  await approveRevisionOnce(secReup, r.body.revisionId, '1.1');
  const published = await mf.dispatchFetch(`${BASE}/community/${secReup}/b.wav`);
  eq(published.status, 200);
  ok(Buffer.from(await published.arrayBuffer()).equals(realWav(0.1)), '批准后新文件字节一致');
});

await check('安全 H2：恢复同样隔离，旧正式版本继续服务，审核通过后恢复精确字节', async () => {
  const before = await revisionNotifications(secReup);
  const r = await fetchJson(`/api/libraries/${secReup}/versions/1.0/restore`, jsonPost({}, AUTH));
  eq(r.status, 200, `恢复 ${JSON.stringify(r.body)}`);
  await verifyIsolatedRevision(secReup, r, '1.1', '1.0', 'a.wav');
  const oldRevision = await d1.prepare("SELECT id FROM library_revisions WHERE library_id=? AND version='1.1' AND state='approved'").bind(secReup).first();
  eq((await fetchJson(`/api/admin/review/${secReup}`, jsonPost({ action: 'approve', revisionId: oldRevision.id }, ADMIN))).status, 409, '旧提交 UUID 不能批准当前恢复');
  eq((await mf.dispatchFetch(`${BASE}/community/${secReup}/b.wav`)).status, 200, '候审恢复仍保留正式新版');
  eq(await revisionNotifications(secReup), before, '候审恢复不发粉丝通知');
  await approveRevisionOnce(secReup, r.body.revisionId, '1.0');
  const restored = await mf.dispatchFetch(`${BASE}/community/${secReup}/a.wav`);
  eq(restored.status, 200);
  ok(Buffer.from(await restored.arrayBuffer()).equals(realWav(0.2)), '批准后恢复原字节');
  eq((await mf.dispatchFetch(`${BASE}/community/${secReup}/b.wav`)).status, 404, '恢复后新版文件不公开');
});

await check('安全 H2：原创库只审转载时直接发布，reviewMode=all 时采用独立候审版本', async () => {
  const r1 = await fetchJson(`/api/libraries/${secOrig}/versions`,
    jsonPost({ version: '1.1', uploadId: await scanPack('orig1.zip') }, AUTH));
  eq(r1.status, 200, `发版 ${JSON.stringify(r1.body)}`);
  eq(r1.body.pending, false);
  eq(await verificationOf(secOrig), 'verified', '原审核状态保持');
  await d1.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('reviewMode', 'all')").run();
  try {
    const before = await revisionNotifications(secOrig);
    const r2res = await fetchJson(`/api/libraries/${secOrig}/versions`,
      jsonPost({ version: '1.2', uploadId: await scanPack('orig2.zip') }, AUTH));
    eq(r2res.status, 200, `发版 ${JSON.stringify(r2res.body)}`);
    await verifyIsolatedRevision(secOrig, r2res, '1.1', '1.2', 'a.wav');
    eq(await revisionNotifications(secOrig), before, '全量审核候审不发通知');
    await approveRevisionOnce(secOrig, r2res.body.revisionId, '1.2');
  } finally {
    await d1.prepare("DELETE FROM settings WHERE key='reviewMode'").run();
  }
});

await check('安全：取消指定候审清理自身对象，普通管理员不能取消，批准版本与历史不受影响', async () => {
  await d1.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('reviewMode', 'all')").run();
  try {
    const before = await d1.prepare('SELECT version,active_prefix FROM libraries WHERE id=?').bind(secOrig).first();
    const approvedBefore = (await d1.prepare("SELECT COUNT(*) AS n FROM library_revisions WHERE library_id=? AND state='approved'").bind(secOrig).first()).n;
    const oldAudio = Buffer.from(await (await mf.dispatchFetch(`${BASE}/community/${secOrig}/a.wav`)).arrayBuffer());
    const candidate = await fetchJson(`/api/libraries/${secOrig}/versions`,
      jsonPost({ version: '1.3', uploadId: await scanPack('cancel.zip') }, AUTH));
    eq(candidate.status, 200); eq(candidate.body.pending, true);
    const revisionId = candidate.body.revisionId;
    const prefix = (await d1.prepare('SELECT prefix FROM library_revisions WHERE id=?').bind(revisionId).first()).prefix;
    const endpoint = `/api/libraries/${secOrig}/revisions/${revisionId}`;
    eq((await fetchJson(endpoint, { method: 'DELETE' })).status, 401, '匿名不能取消');
    for (const auth of [OTHER, ADMIN]) {
      eq((await fetchJson(endpoint, { method: 'DELETE', headers: auth.headers })).status, 404, '他人和普通管理员不能取消');
    }
    eq((await fetchJson(endpoint, { method: 'DELETE', headers: AUTH.headers })).status, 200, '库主可取消');
    eq((await fetchJson(endpoint, AUTH)).status, 404, '取消后预览不可用');
    eq((await fetchJson(endpoint, { method: 'DELETE', headers: AUTH.headers })).status, 409, '重复取消明确返回已处理');
    eq(await d1.prepare('SELECT id FROM library_revisions WHERE id=?').bind(revisionId).first(), null, '确认删除后清理候审头');
    eq((await d1.prepare('SELECT COUNT(*) AS n FROM library_revision_files WHERE revision_id=?').bind(revisionId).first()).n, 0);
    eq((await r2.list({ prefix, limit: 1 })).objects.length, 0, '取消对象确已删除');
    const after = await d1.prepare('SELECT version,active_prefix FROM libraries WHERE id=?').bind(secOrig).first();
    eq(after.version, before.version); eq(after.active_prefix, before.active_prefix);
    eq((await d1.prepare("SELECT COUNT(*) AS n FROM library_revisions WHERE library_id=? AND state='approved'").bind(secOrig).first()).n, approvedBefore, '批准历史保持');
    const oldAfter = await mf.dispatchFetch(`${BASE}/community/${secOrig}/a.wav`);
    eq(oldAfter.status, 200); ok(Buffer.from(await oldAfter.arrayBuffer()).equals(oldAudio), '旧公开字节保持');
  } finally {
    await d1.prepare("DELETE FROM settings WHERE key='reviewMode'").run();
  }
});

await check('安全：首次候审内容管理员维护后批准的实际字节被保存，后续维护不污染恢复历史', async () => {
  let id, uploadId;
  try {
    const scanned = await fetchJson('/api/uploads/scan', fileForm('file', 'initial-managed.zip', zipSync({ 'a.wav': realWav(0.1) })));
    eq(scanned.status, 200);
    uploadId = scanned.body.uploadId;
    const created = await fetchJson('/api/libraries', jsonPost({ uploadId, name: 'InitialManaged', sourceType: 'reupload',
      originalCreator: 'FixtureOwner', originalCreatorId: 111, sourceUrl: 'https://osu.ppy.sh/users/111', licenseInfo: 'authorized smoke fixture',
    }, AUTH));
    eq(created.status, 200, JSON.stringify(created.body));
    id = created.body.library.id;
    eq(created.body.library.verification_status, 'pending');
    const replace = (bytes) => fetchJson('/api/admin/files/replace', fileForm('file', 'a.wav', bytes, ADMIN.headers, [['libraryId', String(id)], ['path', 'a.wav']]));
    eq((await replace(realWav(0.2))).status, 200, '首次审核前管理员维护候审内容');
    eq((await mf.dispatchFetch(`${BASE}/community/${id}/a.wav`)).status, 404, '维护也不能把首次候审公开');
    eq((await fetchJson(`/api/admin/review/${id}`, jsonPost({ action: 'approve' }, ADMIN))).status, 200, '首次批准当前实际内容');
    const first = await mf.dispatchFetch(`${BASE}/community/${id}/a.wav`);
    eq(first.status, 200);
    ok(Buffer.from(await first.arrayBuffer()).equals(realWav(0.2)), '首次批准的是维护后的内容');
    eq((await replace(realWav(0.3))).status, 200, '批准后管理员继续维护');
    const current = await mf.dispatchFetch(`${BASE}/community/${id}/a.wav`);
    eq(current.status, 200);
    ok(Buffer.from(await current.arrayBuffer()).equals(realWav(0.3)), '当前维护生效');
    const restore = await fetchJson(`/api/libraries/${id}/versions/1.0/restore`, jsonPost({}, AUTH));
    eq(restore.status, 200, JSON.stringify(restore.body));
    eq(restore.body.pending, true, '转载历史恢复仍须候审');
    const p = `/api/libraries/${id}/revisions/${restore.body.revisionId}/file?path=a.wav`;
    const preview = await mf.dispatchFetch(BASE + p, ADMIN);
    eq(preview.status, 200);
    ok(Buffer.from(await preview.arrayBuffer()).equals(realWav(0.2)), '恢复取的是实际首次批准内容，不是上传时未批准的 0.1s 或后续 0.3s');
    eq((await fetchJson(`/api/admin/review/${id}`, jsonPost({ action: 'approve', revisionId: restore.body.revisionId }, ADMIN))).status, 200);
    const restored = await mf.dispatchFetch(`${BASE}/community/${id}/a.wav`);
    eq(restored.status, 200);
    ok(Buffer.from(await restored.arrayBuffer()).equals(realWav(0.2)), '批准恢复后历史字节一致');
  } finally {
    if (id) eq((await fetchJson(`/api/libraries/${id}`, { method: 'DELETE', headers: AUTH.headers })).status, 200);
    if (uploadId && await d1.prepare("SELECT upload_id FROM scan_upload_sessions WHERE upload_id=? AND state='ready'").bind(uploadId).first()) await cancelScanned(uploadId);
  }
});

await check('安全：真实 scheduled 回收失败版本与首次失败建库，批准正式版本及待审提交保持', async () => {
  const insertLib = async (name, initializing = 0) => {
    const row = await d1.prepare("INSERT INTO libraries(owner_id,library_name,visibility,verification_status,version,initializing) VALUES(?,?,'public','verified','1.0',?) RETURNING id")
      .bind(testerId, name, initializing).first();
    return row.id;
  };
  const good = await insertLib('ScheduledGood');
  const failed = await insertLib('ScheduledFailed');
  const initial = await insertLib('ScheduledInitial', 2);
  const approvedId = randomUUID(), pendingId = randomUUID(), stagingId = randomUUID(), failedId = randomUUID();
  const prefix = (id, revisionId) => `community/${id}/revisions/${revisionId}/`;
  const approvedPrefix = prefix(good, approvedId), pendingPrefix = prefix(good, pendingId);
  const stagingPrefix = prefix(failed, stagingId), failedPrefix = prefix(failed, failedId);
  const keep = realWav(0.1), pending = realWav(0.2);
  const seedRevision = async (id, revisionId, state, bytes, path = 'a.wav') => {
    await d1.prepare("INSERT INTO library_revisions(id,library_id,version,notes,prefix,state,created_by,created_at,base_version,file_count,total_size) VALUES(?,?,?,'scheduled fixture',?,?,?,'2000-01-01 00:00:00','1.0',1,?)")
      .bind(revisionId, id, state === 'pending' ? '1.1' : '1.0', prefix(id, revisionId), state, testerId, bytes.length).run();
    await d1.prepare("INSERT INTO library_revision_files(revision_id,filename,path,category,format,size,duration) VALUES(?,?,?,'','wav',?,0.1)")
      .bind(revisionId, path, path, bytes.length).run();
    await r2.put(prefix(id, revisionId) + path, bytes);
  };
  try {
    await seedRevision(good, approvedId, 'approved', keep);
    await seedRevision(good, pendingId, 'pending', pending);
    await d1.prepare('UPDATE libraries SET active_prefix=? WHERE id=?').bind(approvedPrefix, good).run();
    await d1.prepare("INSERT INTO library_files(library_id,filename,path,category,format,size,duration) VALUES(?,'a.wav','a.wav','','wav',?,0.1)").bind(good, keep.length).run();
    await seedRevision(failed, stagingId, 'staging', keep, 'partial.wav');
    await seedRevision(failed, failedId, 'failed', keep, 'partial.wav');
    await r2.put(`${stagingPrefix}_index/header.json`, '{}');
    await r2.put(`${failedPrefix}_index/header.json`, '{}');
    await r2.put(`community/${initial}/partial.wav`, keep);
    await r2.put(`community/${initial}/header.json`, '{}');
    await r2.put(`community/${failed}/live.wav`, keep);
    await d1.prepare("INSERT INTO library_files(library_id,filename,path,category,format,size,duration) VALUES(?,'live.wav','live.wav','','wav',?,0.1)").bind(failed, keep.length).run();
    const worker = await mf.getWorker();
    const result = await worker.scheduled({ cron: '0 * * * *', scheduledTime: new Date() });
    eq(result.outcome, 'ok', '触发真实 Worker scheduled handler');
    for (const [revisionId, dir] of [[stagingId, stagingPrefix], [failedId, failedPrefix]]) {
      eq(await d1.prepare('SELECT id FROM library_revisions WHERE id=?').bind(revisionId).first(), null, '失败版本账本已实际回收');
      eq((await d1.prepare('SELECT COUNT(*) AS n FROM library_revision_files WHERE revision_id=?').bind(revisionId).first()).n, 0);
      eq((await r2.list({ prefix: dir })).objects.length, 0, '部分音频及头文件一起回收');
    }
    eq(await d1.prepare('SELECT id FROM libraries WHERE id=?').bind(initial).first(), null, '首次失败建库行已回收');
    eq((await r2.list({ prefix: `community/${initial}/` })).objects.length, 0);
    eq((await d1.prepare('SELECT active_prefix FROM libraries WHERE id=?').bind(good).first()).active_prefix, approvedPrefix);
    eq((await d1.prepare('SELECT state FROM library_revisions WHERE id=?').bind(approvedId).first()).state, 'approved');
    eq((await d1.prepare('SELECT state FROM library_revisions WHERE id=?').bind(pendingId).first()).state, 'pending', '候审不受过期 staging 回收影响');
    ok(Buffer.from(await (await readStoredAudio(r2,`${approvedPrefix}a.wav`)).arrayBuffer()).equals(keep));
    ok(Buffer.from(await (await readStoredAudio(r2,`${pendingPrefix}a.wav`)).arrayBuffer()).equals(pending));
    eq((await mf.dispatchFetch(`${BASE}/community/${good}/a.wav`)).status, 200, '批准正式内容继续公开');
    eq((await mf.dispatchFetch(`${BASE}/community/${failed}/live.wav`)).status, 200, '回收失败候选不伤当前正式内容');
    eq((await fetchJson(`/api/libraries/${good}/revisions/${pendingId}`)).status, 404, '候审内容仍隔离');
    eq((await fetchJson(`/api/libraries/${good}/revisions/${pendingId}`, AUTH)).status, 200, '候审仍能由库主处理');
    eq((await worker.scheduled({ cron: '0 * * * *', scheduledTime: new Date() })).outcome, 'ok', '重复定时回收幂等');
  } finally {
    if (await d1.prepare('SELECT id FROM library_revisions WHERE id=?').bind(pendingId).first()) {
      await fetchJson(`/api/libraries/${good}/revisions/${pendingId}`, { method: 'DELETE', headers: AUTH.headers });
    }
    for (const id of [good, failed, initial]) {
      if (await d1.prepare('SELECT id FROM libraries WHERE id=?').bind(id).first()) {
        eq((await fetchJson(`/api/libraries/${id}`, { method: 'DELETE', headers: AUTH.headers })).status, 200, '清理隔离 scheduled 夹具');
      }
    }
  }
});

// —— H3：被暂停账号的写操作一律 403 ——
const secSusp = await (async () => {
  await d1
    .prepare(
      `INSERT INTO libraries (owner_id, library_name, visibility, verification_status, version) VALUES (?, 'SecSusp', 'public', 'verified', '1.0')`,
    )
    .bind(suspId)
    .run();
  return Number((await d1.prepare(`SELECT id FROM libraries WHERE library_name = 'SecSusp'`).first()).id);
})();
await r2.put(`community/${secSusp}/versions/1.0/a.wav`, realWav(0.2));
await d1
  .prepare(`INSERT INTO beatmap_recommendations (user_id, beatmapset_id, title, artist, osu_url) VALUES (?, 1, 't', 'a', 'https://osu.ppy.sh/beatmapsets/1')`)
  .bind(suspId)
  .run();
const suspRecId = Number(
  (await d1.prepare(`SELECT id FROM beatmap_recommendations WHERE user_id = ?`).bind(suspId).first()).id,
);

await check('安全 H3：被暂停账号改库 / 删库 / 换封面 / 发版本 / 恢复版本 / 改简介 / 中止分片 / 删推荐 → 403', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const cases = [
    ['PATCH 库', `/api/libraries/${secSusp}`, jsonPost({ name: 'x' }, { method: 'PATCH', headers: SUSP.headers })],
    ['DELETE 库', `/api/libraries/${secSusp}`, { method: 'DELETE', headers: SUSP.headers }],
    ['换封面', `/api/libraries/${secSusp}/cover`, fileForm('cover', 'c.png', png, SUSP.headers)],
    ['发版本', `/api/libraries/${secSusp}/versions`, jsonPost({ version: '1.1', uploadId: 'x' }, SUSP)],
    ['恢复版本', `/api/libraries/${secSusp}/versions/1.0/restore`, jsonPost({}, SUSP)],
    ['改简介', '/api/me', jsonPost({ bio: 'spam' }, { method: 'PATCH', headers: SUSP.headers })],
    ['中止分片', '/api/uploads/multipart/abort', jsonPost({ key: 'tmp/mp/x.zip', uploadId: 'x' }, SUSP)],
    ['删推荐', `/api/recommendations/${suspRecId}`, { method: 'DELETE', headers: SUSP.headers }],
  ];
  for (const [label, p, init] of cases) {
    eq((await fetchJson(p, init)).status, 403, label);
  }
  ok(await d1.prepare(`SELECT id FROM libraries WHERE id = ?`).bind(secSusp).first(), '库还在');
});

await check('安全 L6：被暂停的管理员也不能用后台（requireRole 带 statusGuard）', async () => {
  await d1
    .prepare(`INSERT INTO users (osu_id, username, role, status, status_reason) VALUES (994, 'SuspAdmin', 'admin', 'suspended', 'test')`)
    .run();
  const id = (await d1.prepare(`SELECT id FROM users WHERE osu_id = 994`).first()).id;
  await d1
    .prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`)
    .bind(sha256hex('susp-admin-token'), id)
    .run();
  eq((await fetchJson('/api/admin/dashboard', { headers: { Cookie: 'osl_session=susp-admin-token' } })).status, 403);
});

await check('安全：暂停及封禁管理员删他人评论均拒绝，评论保留，正常管理员仍可删除', async () => {
  const comment = await d1.prepare(`INSERT INTO comments (user_id, library_id, content) VALUES (?, ?, 'security-status-comment') RETURNING id`)
    .bind(otherId, testLibId).first();
  const suspendedAdmin = { method: 'DELETE', headers: { Cookie: 'osl_session=susp-admin-token' } };
  try {
    for (const status of ['suspended', 'banned']) {
      await d1.prepare('UPDATE users SET status = ? WHERE osu_id = 994').bind(status).run();
      eq((await fetchJson(`/api/comments/${comment.id}`, suspendedAdmin)).status, 403, status);
      ok(await d1.prepare('SELECT id FROM comments WHERE id = ?').bind(comment.id).first(), '评论没有被删除');
    }
    eq((await fetchJson(`/api/comments/${comment.id}`, { method: 'DELETE', headers: ADMIN.headers })).status, 200);
    eq(await d1.prepare('SELECT id FROM comments WHERE id = ?').bind(comment.id).first(), null, '正常管理员删除成功');
  } finally {
    await d1.prepare("UPDATE users SET status = 'suspended' WHERE osu_id = 994").run();
    await d1.prepare('DELETE FROM comments WHERE id = ?').bind(comment.id).run();
  }
});

// —— M5 / L1：错误出口不泄露内部细节 ——
await check('安全 L1：排序参数是原型链键名（constructor / __proto__）→ 回落默认排序，不 500', async () => {
  for (const qs of ['sort=constructor', 'libSort=__proto__', 'sort=toString', 'libSort=hasOwnProperty']) {
    const r = await fetchJson(`/api/search?q=kick&${qs}`);
    eq(r.status, 200, qs);
  }
});

await check('安全 M5：数据库内部错误 → 500 只回「服务器内部错误」，不带 D1 / SQL 细节（全局兜底与业务处理器两条路径）', async () => {
  await d1.prepare('ALTER TABLE ratings RENAME TO ratings_sec_tmp').run();
  try {
    const r = await fetchJson('/api/libraries');
    eq(r.status, 500, '全局兜底 500');
    eq(r.body.error, '服务器内部错误', '全局兜底文案');
    ok(!JSON.stringify(r.body).includes('D1'), '不含 D1 细节');
  } finally {
    await d1.prepare('ALTER TABLE ratings_sec_tmp RENAME TO ratings').run();
  }
  await d1.prepare('ALTER TABLE file_tags RENAME TO file_tags_sec_tmp').run();
  try {
    const r = await fetchJson('/api/files/tag', jsonPost({ libraryId: testLibId, path: 'kick.wav', tag: 'boom' }, AUTH));
    eq(r.status, 500, '处理器内部错误 500');
    eq(r.body.error, '服务器内部错误', '处理器文案');
    ok(!JSON.stringify(r.body).includes('file_tags'), '不含表名');
  } finally {
    await d1.prepare('ALTER TABLE file_tags_sec_tmp RENAME TO file_tags').run();
  }
  // 业务错误照常回文案
  const bad = await fetchJson('/api/files/tag', jsonPost({ libraryId: testLibId, path: 'kick.wav', tag: '' }, AUTH));
  eq(bad.status, 422);
  ok(bad.body.error.includes('标签'), '业务文案保留');
});

// —— M2：播放 / 下载计数不可被刷 ——
const statOf = async (libId, p, col) =>
  (await d1.prepare(`SELECT ${col} AS n FROM file_stats WHERE library_id = ? AND path = ?`).bind(libId, p).first())?.n ?? 0;

await check('安全 M2：/api/stats/play 只给真实存在且可见的文件计数（不存在 / 私有 → 404 且不写行）', async () => {
  const play = (libraryId, p, init = {}) => fetchJson('/api/stats/play', jsonPost({ libraryId, path: p }, init));
  const before = await statOf(testLibId, 'kick.wav', 'plays');
  eq((await play(testLibId, 'kick.wav')).status, 200, '真实文件 200');
  eq(await statOf(testLibId, 'kick.wav', 'plays'), before + 1, 'plays +1');
  eq((await play(testLibId, 'no-such-file.wav')).status, 404, '不存在的文件 404');
  const ghost = await d1
    .prepare(`SELECT COUNT(*) AS c FROM file_stats WHERE library_id = ? AND path = 'no-such-file.wav'`)
    .bind(testLibId)
    .first();
  eq(ghost.c, 0, '不写幽灵行');
  eq((await play(secPriv, 'p.wav')).status, 404, '私有库匿名 404');
  eq((await play(secPriv, 'p.wav', AUTH)).status, 200, '私有库库主 200');
  eq((await play(officialId, 'Cursor/cursor-click.wav')).status, 200, '官方库文件 200');
});

await check('安全 M2：单文件下载只在首段（无 Range 或 bytes=0-）计数，分片续传不重复计', async () => {
  const url = `${BASE}/api/libraries/${testLibId}/file/download?path=kick.wav`;
  const d0 = await statOf(testLibId, 'kick.wav', 'downloads');
  eq((await mf.dispatchFetch(url, { headers: { Range: 'bytes=4-' } })).status, 206);
  eq(await statOf(testLibId, 'kick.wav', 'downloads'), d0, '续传分片不计');
  eq((await mf.dispatchFetch(url, { headers: { Range: 'bytes=0-3' } })).status, 206);
  eq(await statOf(testLibId, 'kick.wav', 'downloads'), d0 + 1, '首段计 1');
  eq((await mf.dispatchFetch(url)).status, 200);
  eq(await statOf(testLibId, 'kick.wav', 'downloads'), d0 + 2, '整包下载计 1');
});

// —— M3：上传大小按真实字节核对 ——
await check('安全 M3：multipart create 必须报 size（缺失 / 非正数 → 422）', async () => {
  eq((await fetchJson('/api/uploads/multipart/create', jsonPost({}, AUTH))).status, 422, '缺 size');
  eq((await fetchJson('/api/uploads/multipart/create', jsonPost({ size: 0 }, AUTH))).status, 422, 'size=0');
  eq((await fetchJson('/api/uploads/multipart/create', jsonPost({ size: 'abc' }, AUTH))).status, 422, 'size 非数');
});

await check('安全：谎报 size 的超大分片在写入 R2 前拒绝，并收束上传会话', async () => {
  await d1.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('uploadMaxMB', '1')`).run();
  try {
    const big = Buffer.alloc(1024 * 1024 + 4096, 7);
    const create = await fetchJson('/api/uploads/multipart/create', jsonPost({ size: 100 }, AUTH));
    eq(create.status, 200, 'create（谎报 100 字节）');
    const part = await fetchJson(
      `/api/uploads/multipart/part?key=${encodeURIComponent(create.body.key)}&uploadId=${encodeURIComponent(create.body.uploadId)}&partNumber=1`,
      { method: 'POST', headers: AUTH.headers, body: big },
    );
    eq(part.status, 413, `逐片超限 413（got ${part.status}: ${JSON.stringify(part.body)}）`);
    eq(await r2.head(create.body.key), null, '暂存已删除');
  } finally {
    await d1.prepare(`DELETE FROM settings WHERE key = 'uploadMaxMB'`).run();
  }
});

await check('安全：上传后降低单包上限，complete 仍按 R2 真实大小拒绝并清理', async () => {
  const big = Buffer.alloc(1024 * 1024 + 4096, 7);
  const create = await fetchJson('/api/uploads/multipart/create', jsonPost({ size: big.length }, AUTH));
  eq(create.status, 200);
  const part = await fetchJson(
    `/api/uploads/multipart/part?key=${encodeURIComponent(create.body.key)}&uploadId=${encodeURIComponent(create.body.uploadId)}&partNumber=1`,
    { method: 'POST', headers: AUTH.headers, body: big },
  );
  eq(part.status, 200);
  await d1.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('uploadMaxMB', '1')`).run();
  try {
    const done = await fetchJson('/api/uploads/multipart/complete', jsonPost({
      key: create.body.key, uploadId: create.body.uploadId, parts: [{ partNumber: 1, etag: part.body.etag }],
    }, AUTH));
    eq(done.status, 413, '最新单包上限仍有效');
    eq(await r2.head(create.body.key), null, '超限成品已清理');
  } finally {
    await d1.prepare(`DELETE FROM settings WHERE key = 'uploadMaxMB'`).run();
  }
});

// 独立普通用户，避免已建库夹具的用量影响上传预留的边界断言。
await d1.prepare("INSERT INTO users (osu_id, username) VALUES (39001, 'MultipartSecurity')").run();
const multipartSecurityUser = (await d1.prepare('SELECT id FROM users WHERE osu_id = 39001').first()).id;
await d1.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))")
  .bind(sha256hex('multipart-security-token'), multipartSecurityUser).run();
const MULTIPART_SECURITY = { headers: { Cookie: 'osl_session=multipart-security-token' } };
const securityCreate = (size) => fetchJson('/api/uploads/multipart/create', jsonPost({ size }, MULTIPART_SECURITY));
const securityPart = (upload, partNumber, bytes, auth = MULTIPART_SECURITY) => fetchJson(
  `/api/uploads/multipart/part?key=${encodeURIComponent(upload.key)}&uploadId=${encodeURIComponent(upload.uploadId)}&partNumber=${partNumber}`,
  { method: 'POST', headers: auth.headers, body: bytes },
);
const securityAbort = (upload, auth = MULTIPART_SECURITY) => fetchJson('/api/uploads/multipart/abort', jsonPost(upload, auth));
const securitySessions = async () => (await d1.prepare('SELECT * FROM multipart_upload_sessions WHERE user_id = ?')
  .bind(multipartSecurityUser).all()).results;
const clearSecurityUploads = async () => {
  for (const session of await securitySessions()) {
    await securityAbort({ key: session.key, uploadId: session.upload_id });
  }
};

await check('安全：分片配额原子预留，并发 create 不能各自占满剩余额度，取消释放', async () => {
  await d1.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('maxStorageMBPerUser', '1')").run();
  try {
    const attempts = await Promise.all([securityCreate(700 * 1024), securityCreate(700 * 1024)]);
    eq(attempts.filter((r) => r.status === 200).length, 1, '并行只准一份');
    eq(attempts.filter((r) => r.status === 413).length, 1, '另一份超个人配额');
    const rows = await securitySessions();
    eq(rows.length, 1);
    eq(rows[0].declared_size, 700 * 1024, '真实预留声明容量');
    eq((await securityAbort(attempts.find((r) => r.status === 200).body)).status, 200);
    eq((await securitySessions()).length, 0, '取消释放');
    const full = await securityCreate(1024 * 1024);
    eq(full.status, 200, '预留释放后能用完整容量');
    eq((await fetchJson('/api/uploads/scan', fileForm('file', 'quota.zip', packZip, MULTIPART_SECURITY.headers))).status, 413,
      '普通扫描也检查活动分片预留');
    eq((await securityAbort(full.body)).status, 200);
  } finally {
    await clearSecurityUploads();
    await d1.prepare("DELETE FROM settings WHERE key = 'maxStorageMBPerUser'").run();
  }
});

await check('安全：每账号最多三个活动分片任务，取消后可再创建', async () => {
  try {
    for (let i = 0; i < 3; i++) eq((await securityCreate(100)).status, 200);
    eq((await securityCreate(100)).status, 429, '第四个任务被拒绝');
    const rows = await securitySessions();
    eq(rows.length, 3);
    eq((await securityAbort({ key: rows[0].key, uploadId: rows[0].upload_id })).status, 200);
    eq((await securityCreate(100)).status, 200, '取消腾出任务名额');
  } finally { await clearSecurityUploads(); }
});

await check('安全：分片任务绑定账号，其他账号不能传片、完成或中止', async () => {
  const created = await securityCreate(100);
  eq(created.status, 200);
  try {
    eq((await securityPart(created.body, 1, Buffer.alloc(100), OTHER)).status, 404);
    eq((await fetchJson('/api/uploads/multipart/complete', jsonPost({ ...created.body, parts: [{ partNumber: 1, etag: 'fake' }] }, OTHER))).status, 404);
    eq((await securityAbort(created.body, OTHER)).status, 404);
    eq((await securitySessions()).length, 1, '他人请求不清掉库主预留');
    eq((await securityPart(created.body, 1, Buffer.alloc(100))).status, 200, '库主仍可上传');
  } finally { await clearSecurityUploads(); }
});

await check('安全：片号范围及末片真实大小受声明约束，失败收束且成功片重试幂等', async () => {
  try {
    eq((await securityCreate(0.5)).status, 422, '字节数必须为整数');
    const outOfRange = await securityCreate(100);
    eq(outOfRange.status, 200);
    ok([413, 422].includes((await securityPart(outOfRange.body, 2, Buffer.alloc(100))).status), '不能超声明追加新片');
    eq((await securitySessions()).length, 0, '非法片号任务已收束');
    const short = await securityCreate(100);
    eq(short.status, 200);
    ok([413, 422].includes((await securityPart(short.body, 1, Buffer.alloc(99))).status), '缺一个字节也拒绝');
    eq((await securitySessions()).length, 0, '短片失败释放预留');
    const correct = await securityCreate(100);
    const first = await securityPart(correct.body, 1, Buffer.alloc(100, 1));
    eq(first.status, 200);
    const retry = await securityPart(correct.body, 1, Buffer.alloc(100, 2));
    eq(retry.status, 200);
    eq(retry.body.etag, first.body.etag, '已成功片重试返回原结果，不覆盖内容');
  } finally { await clearSecurityUploads(); }
});

await check('安全：complete 不能伪造重复片表或 etag，失败后预留收束', async () => {
  try {
    for (const kind of ['duplicate', 'etag']) {
      const created = await securityCreate(100);
      eq(created.status, 200);
      const part = await securityPart(created.body, 1, Buffer.alloc(100));
      eq(part.status, 200);
      const item = { partNumber: 1, etag: part.body.etag };
      const done = await fetchJson('/api/uploads/multipart/complete', jsonPost({ ...created.body,
        parts: kind === 'duplicate' ? [item, item] : [{ ...item, etag: 'wrong-etag' }],
      }, MULTIPART_SECURITY));
      ok([400, 422].includes(done.status), kind);
      eq((await securitySessions()).length, 0, '合并失败清理任务');
      eq(await r2.head(created.body.key), null);
    }
  } finally { await clearSecurityUploads(); }
});

await check('安全：过期未完成分片从 D1 任务驱动中止，下一次 create 回收预留', async () => {
  try {
    const expired = await securityCreate(100);
    eq(expired.status, 200);
    eq((await securityPart(expired.body, 1, Buffer.alloc(100))).status, 200);
    await d1.prepare('UPDATE multipart_upload_sessions SET expires_at = ? WHERE key = ?').bind(Date.now() - 1000, expired.body.key).run();
    eq((await securityCreate(100)).status, 200);
    eq(await d1.prepare('SELECT key FROM multipart_upload_sessions WHERE key = ?').bind(expired.body.key).first(), null, '过期记录回收');
    eq((await securityPart(expired.body, 1, Buffer.alloc(100))).status, 404, '旧任务不能恢复上传');
    let aborted = false;
    try { await r2.resumeMultipartUpload(expired.body.key, expired.body.uploadId).uploadPart(1, Buffer.alloc(100)); }
    catch { aborted = true; }
    ok(aborted, 'R2 未完成分片确实中止');
  } finally { await clearSecurityUploads(); }
});

await check('安全：真实两片大包允许乱序提交清单，按服务端片表合并，完成释放预留', async () => {
  const bytes = zipSync({ 'large.wav': realWav(240, 48000) }, { level: 0 });
  const created = await securityCreate(bytes.length);
  eq(created.status, 200);
  let scannedId;
  try {
    ok(bytes.length > created.body.partSize, '夹具确实超过一片');
    const first = await securityPart(created.body, 1, bytes.slice(0, created.body.partSize));
    const last = await securityPart(created.body, 2, bytes.slice(created.body.partSize));
    eq(first.status, 200);
    eq(last.status, 200);
    const done = await fetchJson('/api/uploads/multipart/complete', jsonPost({ ...created.body, filename: 'large.zip',
      parts: [last.body, first.body],
    }, MULTIPART_SECURITY));
    eq(done.status, 200, `合法两片完整扫描（${JSON.stringify(done.body)}）`);
    eq(done.body.totalFiles, 1);
    scannedId = done.body.uploadId;
    eq((await securitySessions()).length, 0, '成功释放压缩包预留');
    eq(await r2.head(created.body.key), null, '原压缩包已清理');
  } finally {
    await clearSecurityUploads();
    if (scannedId) await cancelScanned(scannedId, MULTIPART_SECURITY);
  }
});

const securityScanRows = async () => (await d1.prepare('SELECT * FROM scan_upload_sessions WHERE user_id=?').bind(multipartSecurityUser).all()).results;
const clearSecurityScans = async () => {
  for (const row of await securityScanRows()) await cancelScanned(row.upload_id, MULTIPART_SECURITY);
};
await check('安全：并发扫描按真实解压文件及清单预留，放弃建库仍计账，取消才释放', async () => {
  await d1.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('maxStorageMBPerUser','1')").run();
  const audio = realWav(83); // 约 648 KiB，两个扫描的实际输出不能同时塞入 1 MiB。
  const pack = zipSync({ 'pending.wav': audio });
  try {
    const attempts = await Promise.all([0, 1].map(() => fetchJson('/api/uploads/scan', fileForm('file', 'pending.zip', pack, MULTIPART_SECURITY.headers))));
    eq(attempts.filter(r => r.status === 200).length, 1, JSON.stringify(attempts.map(r => ({ status: r.status, body: r.body }))));
    eq(attempts.filter(r => r.status === 413).length, 1, '另一扫描不能超配额');
    const ready = attempts.find(r => r.status === 200).body;
    const rows = await securityScanRows();
    eq(rows.length, 1, '失败任务不残留账本');
    eq(rows[0].state, 'ready');
    const meta = await r2.head(`tmp-meta/${ready.uploadId}.json`);
    eq(rows[0].reserved_bytes, audio.length + meta.size, '真实音频与 UTF-8 清单均计账');
    eq(rows[0].raw_bytes, 0, '原压缩包已回收才释放输入预留');
    ok(await r2.head(`tmp/${ready.uploadId}/pending.wav`), '放弃建库时文件仍由账号账本持有');
    await cancelScanned(ready.uploadId, MULTIPART_SECURITY);
    eq((await securityScanRows()).length, 0);
    eq(await r2.head(`tmp/${ready.uploadId}/pending.wav`), null);
    eq(await r2.head(`tmp-meta/${ready.uploadId}.json`), null);
    const again = await fetchJson('/api/uploads/scan', fileForm('file', 'pending.zip', pack, MULTIPART_SECURITY.headers));
    eq(again.status, 200, '真实回收后容量可再次使用');
  } finally {
    await clearSecurityScans();
    await d1.prepare("DELETE FROM settings WHERE key='maxStorageMBPerUser'").run();
  }
});

await check('安全：扫描与未完成分片共享三个任务上限，取消后名额才释放', async () => {
  try {
    const scan = () => fetchJson('/api/uploads/scan', fileForm('file', 'task.zip', packZip, MULTIPART_SECURITY.headers));
    const first = await scan();
    const second = await scan();
    eq(first.status, 200);
    eq(second.status, 200);
    eq((await securityCreate(100)).status, 200, '扫描两份与分片一份合计三任务');
    eq((await scan()).status, 429, '不能绕另一上传接口创建第四个任务');
    await cancelScanned(first.body.uploadId, MULTIPART_SECURITY);
    eq((await scan()).status, 200, '取消真正回收后名额恢复');
  } finally {
    await clearSecurityScans();
    await clearSecurityUploads();
  }
});

await check('安全：扫描暂存绑定账号，过期实际清理后释放，建库完成转成正式容量', async () => {
  const scan = () => fetchJson('/api/uploads/scan', fileForm('file', 'owned.zip', packZip, MULTIPART_SECURITY.headers));
  let createdId;
  try {
    const first = await scan();
    eq(first.status, 200);
    const id = first.body.uploadId;
    eq((await fetchJson(`/api/uploads/${id}`, { method: 'DELETE', headers: OTHER.headers })).status, 404, '他人不能取消扫描');
    eq((await fetchJson('/api/libraries', jsonPost({ uploadId: id, name: 'StolenScan', sourceType: 'original' }, OTHER))).status, 422, '他人不能用扫描建库');
    ok(await r2.head(`tmp/${id}/kick.wav`), '他人失败不清掉账号文件');
    await d1.prepare('UPDATE scan_upload_sessions SET expires_at=? WHERE upload_id=?').bind(Date.now() - 1000, id).run();
    eq((await (await mf.getWorker()).scheduled({ cron: '0 * * * *', scheduledTime: new Date() })).outcome, 'ok', '定时回收不受上传清理冷却时间影响');
    const second = await scan();
    eq(second.status, 200);
    eq(await d1.prepare('SELECT upload_id FROM scan_upload_sessions WHERE upload_id=?').bind(id).first(), null, '到期记录随真正清理回收');
    eq(await r2.head(`tmp/${id}/kick.wav`), null);
    const built = await fetchJson('/api/libraries', jsonPost({ uploadId: second.body.uploadId, name: 'OwnedLedgerLib', sourceType: 'original', visibility: 'private' }, MULTIPART_SECURITY));
    eq(built.status, 200, JSON.stringify(built.body));
    createdId = built.body.library.id;
    eq((await securityScanRows()).length, 0, '建库后暂存预留结束');
    eq(await r2.head(`tmp-meta/${second.body.uploadId}.json`), null);
    ok(await r2.head(liveFileKey(built.body.library, 'kick.wav')), '正式库保留真实内容');
  } finally {
    await clearSecurityScans();
    if (createdId) eq((await fetchJson(`/api/libraries/${createdId}`, { method: 'DELETE', headers: MULTIPART_SECURITY.headers })).status, 200);
  }
});

// —— M1：限流（独立小配额实例；主实例 RATE_LIMITS=off，其余断言不受影响）——
const mfRate = new Miniflare(
  convertV4MiniflareOptions({
    modules: workerModules(),
    compatibilityDate: '2026-09-20',
    d1Databases: { DB: 'smoke-db-rate' },
    r2Buckets: { SOUNDS: 'smoke-sounds-rate' },
    serviceBindings: { ASSETS: assetsStub },
    // D1 固定窗口限流（2026-10-08 修订：Workers Rate Limiting 绑定线上实测不生效）：小配额覆盖默认值
    bindings: { RATE_LIMIT_WRITE: '4', RATE_LIMIT_CONTENT: '2', RATE_LIMIT_PLAY: '3', RATE_LIMIT_EDITOR: '6', RATE_LIMIT_MULTIPART: '2', RATE_LIMIT_SEARCH: '2', RATE_LIMIT_DOWNLOAD: '1', RATE_LIMIT_DISCUSSION_READ: '2', RATE_LIMIT_DISCUSSION_BLOB: '3' },
  }),
);
const rateDb = await mfRate.getD1Database('DB');
await applyMigration(rateDb);
await rateDb.exec(`INSERT INTO users (osu_id, username) VALUES (31001, 'RateA');`);
await rateDb.exec(`INSERT INTO users (osu_id, username) VALUES (31002, 'RateB');`);
for (const [osu, tok] of [[31001, 'rate-a'], [31002, 'rate-b']]) {
  const uid = (await rateDb.prepare(`SELECT id FROM users WHERE osu_id = ?`).bind(osu).first()).id;
  await rateDb
    .prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`)
    .bind(sha256hex(tok), uid)
    .run();
}
const onRate = (p, init) => fetchJsonOn(mfRate, p, init);
const RA = { headers: { Cookie: 'osl_session=rate-a' } };
const RB = { headers: { Cookie: 'osl_session=rate-b' } };

await check('安全 M1：写操作按用户限流（超额 429 + Retry-After），各用户独立计数，GET 不限', async () => {
  const read = () => onRate('/api/notifications/read', jsonPost({ all: true }, RA));
  for (let i = 0; i < 4; i++) eq((await read()).status, 200, `第 ${i + 1} 次 200`);
  const over = await read();
  eq(over.status, 429, '超额 429');
  ok(over.headers.get('Retry-After'), 'Retry-After');
  eq((await onRate('/api/notifications/read', jsonPost({ all: true }, RB))).status, 200, '另一用户不受影响');
  for (let i = 0; i < 8; i++) eq((await onRate('/api/me', RA)).status, 200, 'GET 不限流');
});

await check('额度：搜索独立限流，账号/IP隔离，HEAD和空词不占搜索配额', async () => {
  for (let i = 0; i < 2; i++) eq((await onRate('/api/search?q=rate&scope=files', RA)).status, 200, '普通写桶耗尽不影响搜索');
  const over = await onRate('/api/search?q=rate', RA);
  eq(over.status, 429);
  eq(over.headers.get('Retry-After'), '60');
  eq((await onRate('/api/search?q=rate', RB)).status, 200, '另一账号可搜索');
  const anon = { headers: { 'CF-Connecting-IP': '203.0.113.101' } };
  for (let i = 0; i < 3; i++) {
    const head = await mfRate.dispatchFetch(`${BASE}/api/search?q=rate`, { ...anon, method: 'HEAD' });
    eq(head.status, 200);
    eq((await head.arrayBuffer()).byteLength, 0);
    eq((await onRate('/api/search?q=%20', anon)).status, 200, '空词不计数');
  }
  for (let i = 0; i < 2; i++) eq((await onRate('/api/search?q=rate', anon)).status, 200);
  eq((await onRate('/api/search?q=rate', anon)).status, 429);
  eq((await onRate('/api/search?q=rate', { headers: { 'CF-Connecting-IP': '203.0.113.102' } })).status, 200);
});

await check('已下线的书签讨论和资源端点持续返回 404，不再占用活动讨论限额', async () => {
  const visitor = { headers: { 'CF-Connecting-IP': '203.0.113.120' } };
  const share = '/api/editor/bookmarks/shared/00000000-0000-0000-0000-000000000000';
  for (const method of ['GET','HEAD','GET','GET']) {
    eq((await mfRate.dispatchFetch(BASE+share,{...visitor, method})).status,404);
    eq((await mfRate.dispatchFetch(BASE+share+'/blobs/'+'a'.repeat(64),{...visitor,method})).status,404);
  }
});

await check('额度：整库下载独立限流，HEAD不计下载、不占配额', async () => {
  const owner = (await rateDb.prepare('SELECT id FROM users WHERE osu_id = 31001').first()).id;
  await rateDb.prepare("INSERT INTO libraries (id, owner_id, library_name, visibility, verification_status) VALUES (9901, ?, 'QuotaZip', 'public', 'verified')").bind(owner).run();
  await rateDb.prepare("INSERT INTO library_files (library_id, path, filename, format, size) VALUES (9901, 'quota.wav', 'quota.wav', 'wav', 4)").run();
  const bucket = await mfRate.getR2Bucket('SOUNDS');
  await bucket.put('community/9901/quota.wav', new Uint8Array([1, 2, 3, 4]));
  for (let i = 0; i < 3; i++) {
    const head = await mfRate.dispatchFetch(`${BASE}/api/libraries/9901/download.zip`, { ...RA, method: 'HEAD' });
    eq(head.status, 200);
    eq((await head.arrayBuffer()).byteLength, 0);
  }
  eq((await rateDb.prepare('SELECT downloads FROM library_stats WHERE library_id = 9901').first())?.downloads ?? 0, 0, 'HEAD不记下载');
  const first = await mfRate.dispatchFetch(`${BASE}/api/libraries/9901/download.zip`, RA);
  eq(first.status, 200);
  const contents = unzipSync(new Uint8Array(await first.arrayBuffer()));
  eq(Array.from(contents['quota.wav']).join(','), '1,2,3,4');
  eq((await onRate('/api/libraries/9901/download.zip', RA)).status, 429, '已耗尽整库配额');
  eq((await rateDb.prepare('SELECT downloads FROM library_stats WHERE library_id = 9901').first()).downloads, 1, '拒绝时不记下载');
  const other = await mfRate.dispatchFetch(`${BASE}/api/libraries/9901/download.zip`, RB);
  eq(other.status, 200, '另一账号独立');
  await other.arrayBuffer();
});

await check('安全 M1：内容创建（试听板 / 评论 / 举报 / 推荐 / 建库 / 发版本）有更严的独立配额', async () => {
  const board = (n) => onRate('/api/boards', jsonPost({ name: `b${n}`, mapping: {} }, RB));
  eq((await board(1)).status, 200);
  eq((await board(2)).status, 200);
  eq((await board(3)).status, 429, '第 3 次内容创建 429');
});

await check('库文件添加、替换、改名均消耗内容配额', async () => {
  for (const [i, action] of ['add', 'replace', 'rename'].entries()) {
    const post = () => onRate('/api/libraries/1/file/' + action, jsonPost({}, { headers: { 'CF-Connecting-IP': '203.0.113.' + (70 + i) } }));
    for (let j = 0; j < 2; j++) ok((await post()).status !== 429, action);
    eq((await post()).status, 429, action);
  }
});

await check('安全 M1：未登录的播放计数按 IP 限流', async () => {
  const play = (ip) =>
    onRate('/api/stats/play', jsonPost({ libraryId: 1, path: 'x.wav' }, { headers: { 'CF-Connecting-IP': ip } }));
  for (let i = 0; i < 3; i++) ok((await play('203.0.113.7')).status !== 429, `第 ${i + 1} 次不限`);
  eq((await play('203.0.113.7')).status, 429, '同 IP 超额 429');
  ok((await play('203.0.113.8')).status !== 429, '其他 IP 不受影响');
});

await check('编辑器云端：上传文件走独立限流桶（一次保存可能有上百个音效文件，不占普通写操作配额），超额照样 429', async () => {
  const { createHash } = await import('node:crypto');
  const put = (i) => {
    const body = Buffer.from(`rate-blob-${i}`);
    const hash = createHash('sha256').update(body).digest('hex');
    return mfRate.dispatchFetch(`${BASE}/api/editor/blobs/${hash}`, { method: 'PUT', headers: { ...RA.headers }, body });
  };
  // RA 的普通写操作配额在上面已经用完；上传文件仍放行，直到编辑器桶自己的 6 次
  for (let i = 0; i < 6; i++) eq((await put(i)).status, 201, `第 ${i + 1} 个文件`);
  eq((await put(6)).status, 429, '编辑器桶超额 429');
});

await check('安全：逐片路由真实计入独立限流桶，账号和匿名 IP 分开计数', async () => {
  const part = (headers) => onRate('/api/uploads/multipart/part', { method: 'POST', headers, body: 'x' });
  // RA 的普通写操作已用完；逐片先走自己的桶，再交由参数检查拒绝无效任务。
  for (let i = 0; i < 2; i++) ok((await part(RA.headers)).status !== 429, '逐片与普通写操作独立');
  const denied = await part(RA.headers);
  eq(denied.status, 429, '第三个逐片请求限流');
  ok(denied.headers.get('Retry-After'), '带重试时间');
  ok((await part(RB.headers)).status !== 429, '另一账号独立');
  for (let i = 0; i < 2; i++) eq((await part({ 'CF-Connecting-IP': '203.0.113.70' })).status, 401);
  eq((await part({ 'CF-Connecting-IP': '203.0.113.70' })).status, 429, '匿名请求也限流');
  eq((await part({ 'CF-Connecting-IP': '203.0.113.71' })).status, 401, '其他 IP 独立');
});
await mfRate.dispose();

// —— M6：会话令牌只存 SHA-256 摘要 ——
await check('安全 M6：新会话在库里只存令牌摘要（cookie 是原文，库里查不到原文）', async () => {
  const r = await mfMock.dispatchFetch(`${MOCK_BASE}/api/auth/mock?username=HashUser&osu_id=778`, { redirect: 'manual' });
  const tok = /osl_session=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1] ?? '';
  ok(tok.length > 10, '发了会话');
  const mockDb = await mfMock.getD1Database('DB');
  eq((await mockDb.prepare(`SELECT COUNT(*) AS c FROM sessions WHERE token = ?`).bind(tok).first()).c, 0, '库里没有原文');
  eq((await mockDb.prepare(`SELECT COUNT(*) AS c FROM sessions WHERE token = ?`).bind(sha256hex(tok)).first()).c, 1, '库里是摘要');
  const me = await fetchJsonOn(mfMock, '/api/me', { headers: { Cookie: `osl_session=${tok}` } });
  eq(me.body.user?.username, 'HashUser', '原文 cookie 照常登录');
});

await check('安全 M6：旧明文及数据库摘要均不能登录，摘要重放退出也不能删除正常会话', async () => {
  await d1.prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`)
    .bind('legacy-plaintext-cookie', testerId).run();
  const digest = sha256hex('test-token');
  for (const token of ['legacy-plaintext-cookie', digest]) {
    eq((await fetchJson('/api/me', { headers: { Cookie: `osl_session=${token}` } })).body.user, null, '旧凭据及摘要重放拒绝');
  }
  eq((await fetchJson('/api/me', AUTH)).body.user?.username, 'Tester', 'raw cookie 正常摘要认证');
  eq((await fetchJson('/api/auth/logout', jsonPost({}, { headers: { Cookie: `osl_session=${digest}` } }))).status, 200);
  eq((await d1.prepare(`SELECT COUNT(*) AS c FROM sessions WHERE token = ?`).bind(digest).first()).c, 1, '摘要重放退出不删原会话');
  eq((await fetchJson('/api/me', AUTH)).body.user?.username, 'Tester', '正常会话仍可用');
  await d1.prepare('DELETE FROM sessions WHERE token = ?').bind('legacy-plaintext-cookie').run();
});

// —— L2：写操作校验 Origin（CSRF 纵深防御）——
await check('安全 L2：写操作带外站 Origin → 403；同源 / 无 Origin（脚本、命令行）照常', async () => {
  const post = (origin) =>
    fetchJson('/api/notifications/read', jsonPost({ all: true }, { headers: { ...AUTH.headers, ...(origin ? { Origin: origin } : {}) } }));
  eq((await post('https://evil.example')).status, 403, '外站 Origin 403');
  eq((await post('null')).status, 403, 'Origin: null 403');
  eq((await post(BASE)).status, 200, '同源 200');
  eq((await post(null)).status, 200, '无 Origin 200');
  const get = await fetchJson('/api/me', { headers: { ...AUTH.headers, Origin: 'https://evil.example' } });
  eq(get.status, 200, 'GET 不受影响');
});

// —— L3：OAuth 回调用后即清 state cookie ——
await check('安全 L3：OAuth 回调（成功 / 失败）都清掉 osu_oauth_state', async () => {
  const cookiesOf = (r) => (r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie') ?? '']).join('\n');
  const startRes = await mf.dispatchFetch(`${BASE}/api/auth/osu`, { redirect: 'manual' });
  const startCookies = cookiesOf(startRes);
  const s1 = /osu_oauth_state=([0-9a-f]{32})/.exec(startCookies)?.[1] ?? '';
  const sig1 = /osu_oauth_state_sig=([^;\s]+)/.exec(startCookies)?.[1] ?? '';
  const okRes = await mf.dispatchFetch(`${BASE}/api/auth/osu/callback?code=good-code&state=${s1}`, {
    headers: { Cookie: `osu_oauth_state=${s1}; osu_oauth_state_sig=${sig1}` },
    redirect: 'manual',
  });
  eq(okRes.status, 302);
  const okCookies = cookiesOf(okRes);
  ok(okCookies.includes('osl_session='), '成功：发会话');
  ok(/osu_oauth_state=;[^\n]*Max-Age=0/.test(okCookies), `成功：清 state（got ${okCookies}）`);
  ok(/osu_oauth_state_sig=;[^\n]*Max-Age=0/.test(okCookies), `成功：清 state_sig（got ${okCookies}）`);
  const badRes = await mf.dispatchFetch(`${BASE}/api/auth/osu/callback?code=x&state=s2`, {
    headers: { Cookie: 'osu_oauth_state=other' },
    redirect: 'manual',
  });
  eq(badRes.status, 302);
  ok(/osu_oauth_state=;[^\n]*Max-Age=0/.test(cookiesOf(badRes)), '失败：同样清 state');
  ok(/osu_oauth_state_sig=;[^\n]*Max-Age=0/.test(cookiesOf(badRes)), '失败：同样清 state_sig');
});

// —— 登录后回到原页面（2026-10-08）：next 只认本站页面地址（防开放跳转），回调成功 / 失败都回该页并清 cookie ——
await check('登录回原页：next 白名单、回调成功 / 失败跳回原页、用后即清、篡改的 cookie 回首页', async () => {
  const cookiesOf = (r) => (r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie') ?? '']).join('\n');
  const start = async (next) => {
    const r = await mf.dispatchFetch(`${BASE}/api/auth/osu?next=${encodeURIComponent(next)}`, { redirect: 'manual' });
    eq(r.status, 302, `start ${next}`);
    return cookiesOf(r);
  };
  const c1 = await start('/editor');
  ok(/osu_oauth_next=\/editor;[^\n]*HttpOnly[^\n]*SameSite=Lax[^\n]*Max-Age=600/.test(c1), `记下 /editor（got ${c1}）`);
  ok(/osu_oauth_state=[0-9a-f]{32}/.test(c1), '仍发 state');
  ok(/osu_oauth_next=\/user\/123;/.test(await start('/user/123')), '他人主页可回');
  ok(/osu_oauth_next=\/admin\/reports;/.test(await start('/admin/reports')), '后台分页可回');
  for (const bad of ['//evil.example', 'https://evil.example/x', '/\\evil.example', '/api/me', '/editor?x=1', 'javascript:alert(1)', '/foo', '/', '/admin/nope', '/community']) {
    const c = await start(bad);
    ok(!/osu_oauth_next=[^;\s]/.test(c), `不记 ${bad}（got ${c}）`);
  }
  const noNext = await mf.dispatchFetch(`${BASE}/api/auth/osu`, { redirect: 'manual' });
  ok(/osu_oauth_next=;[^\n]*Max-Age=0/.test(cookiesOf(noNext)), '不带 next：清掉上次残留');

  const s3 = /osu_oauth_state=([0-9a-f]{32})/.exec(c1)?.[1] ?? '';
  const sig3 = /osu_oauth_state_sig=([^;\s]+)/.exec(c1)?.[1] ?? '';
  const okRes = await mf.dispatchFetch(`${BASE}/api/auth/osu/callback?code=good-code&state=${s3}`, {
    headers: { Cookie: `osu_oauth_state=${s3}; osu_oauth_state_sig=${sig3}; osu_oauth_next=/editor` },
    redirect: 'manual',
  });
  eq(okRes.status, 302);
  eq(okRes.headers.get('location'), '/editor', '成功：回到 /editor');
  ok(cookiesOf(okRes).includes('osl_session='), '成功：发会话');
  ok(/osu_oauth_next=;[^\n]*Max-Age=0/.test(cookiesOf(okRes)), '成功：清 next');

  const badRes = await mf.dispatchFetch(`${BASE}/api/auth/osu/callback?code=x&state=s4`, {
    headers: { Cookie: 'osu_oauth_state=other; osu_oauth_next=/community' },
    redirect: 'manual',
  });
  const loc = new URL(badRes.headers.get('location') ?? '', BASE);
  eq(loc.pathname, '/', '退役的社区 next 回首页');
  ok((loc.searchParams.get('login_error') ?? '').length > 0, '失败：带错误提示');
  ok(/osu_oauth_next=;[^\n]*Max-Age=0/.test(cookiesOf(badRes)), '失败：清 next');

  const c5 = await start('/editor');
  const s5 = /osu_oauth_state=([0-9a-f]{32})/.exec(c5)?.[1] ?? '';
  const sig5 = /osu_oauth_state_sig=([^;\s]+)/.exec(c5)?.[1] ?? '';
  const evil = await mf.dispatchFetch(`${BASE}/api/auth/osu/callback?code=good-code&state=${s5}`, {
    headers: { Cookie: `osu_oauth_state=${s5}; osu_oauth_state_sig=${sig5}; osu_oauth_next=//evil.example` },
    redirect: 'manual',
  });
  eq(evil.headers.get('location'), '/', '篡改成外站的 next cookie → 回首页');
});

// —— L5：试听板内容与数量上限 ——
await check('安全：试听板仅保存白名单字段，完整 UTF-8 正文设限，非法键及数组拒绝', async () => {
  async function step(label, run) {
    try { return await run(); }
    catch (err) {
      const reasons = [];
      for (let cause = err; cause instanceof Error; cause = cause.cause) {
        reasons.push([cause.code, cause.message].filter(Boolean).join(' '));
      }
      throw new Error(label + ': ' + (reasons.join(' / ') || String(err)), { cause: err });
    }
  }
  const boardRequest = (label, init, route = '/api/boards') => step(label + ' [' + init.method + ' ' + route + ']', async () => {
    const res = await mf.dispatchFetch(BASE + route, init);
    return { status: res.status, body: await res.json() };
  });
  const c = await boardRequest('创建并规范化试听板', jsonPost({ name: 'normalized', extra: 'unused', mapping: {
    don: { source: 'official', path: 'Cursor/cursor-click.wav', ignored: 'x'.repeat(2048), nested: { raw: 'unused' } },
  } }, AUTH));
  eq(c.status, 200, '创建并规范化试听板');
  eq(Object.keys(c.body.board.mapping.don).sort().join(','), 'path,source', '响应去掉多余字段');
  const stored = await step('D1 核对白名单字段', () => d1.prepare('SELECT mapping FROM sound_boards WHERE id=?').bind(c.body.board.id).first());
  eq(Object.keys(JSON.parse(stored.mapping).don).sort().join(','), 'path,source', '数据库只保存白名单');
  eq((await boardRequest('删除测试试听板', { method: 'DELETE', headers: AUTH.headers }, `/api/boards/${c.body.board.id}`)).status, 200, '删除测试试听板');
  const count = label => step(label, async () => (await d1.prepare('SELECT COUNT(*) AS n FROM sound_boards').first()).n);
  const before = await count('D1 读取拒绝请求前的行数');
  const limit = 128 * 1024;
  const payload = { name: 'utf8-limit', mapping: {}, ignored: '' };
  const fill = limit + 1 - Buffer.byteLength(JSON.stringify(payload));
  payload.ignored = '中'.repeat(Math.floor(fill / 3)) + 'x'.repeat(fill % 3);
  const oversized = JSON.stringify(payload);
  const bytes = Buffer.from(oversized);
  ok(oversized.length < limit && bytes.length === limit + 1, 'UTF-8 字节数恰好超过上限一字节');
  // An unknown-length request exercises workerd's stream limit. Only the final byte crosses
  // the limit, so the server can reject it after the client has supplied the entire payload.
  let offset = 0;
  const body = new ReadableStream({ pull(controller) {
    const end = Math.min(bytes.length, offset + 16 * 1024);
    controller.enqueue(bytes.subarray(offset, end));
    offset = end;
    if (offset === bytes.length) controller.close();
  } });
  const large = await boardRequest('完整 UTF-8 分块正文超过上限', {
    method: 'POST', headers: { ...AUTH.headers, 'Content-Type': 'application/json' }, body, duplex: 'half',
  });
  eq(large.status, 413, '完整正文限制包含多余字段');
  eq(offset, bytes.length, '已发送触发字节上限的最终分块');
  for (const [label, mapping] of [
    ['映射为数组', []], ['槽位为数组', { don: [] }], ['槽位名超长', { ['a'.repeat(65)]: { source: 'official', path: 'x' } }],
    ['原型保留键', { ['__proto__']: { source: 'official', path: 'x' } }],
  ]) {
    eq((await boardRequest(label, jsonPost({ name: 'invalid', mapping }, AUTH))).status, 422, label);
  }
  const mapping = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [
    `${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + i % 26)}`,
    { source: 'official', path: '中'.repeat(500) },
  ]));
  eq((await boardRequest('整体映射 UTF-8 超限', jsonPost({ name: 'mapping-bytes', mapping }, AUTH))).status, 422, '单字段合法但整体映射 UTF-8 超限');
  eq(await count('D1 读取拒绝请求后的行数'), before, '拒绝请求不持久化');
});

await check('安全 L5：试听板 path / url ≤500 字符、每人 ≤100 个', async () => {
  const long = 'x'.repeat(501);
  const r1 = await fetchJson('/api/boards', jsonPost({ name: 'long', mapping: { a: { source: 'official', path: long } } }, ADMIN));
  eq(r1.status, 422, 'path 过长 422');
  const r2 = await fetchJson('/api/boards', jsonPost({ name: 'long', mapping: { a: { source: 'official', url: long } } }, ADMIN));
  eq(r2.status, 422, 'url 过长 422');
  const stmts = [];
  for (let i = 0; i < 100; i++) {
    stmts.push(d1.prepare(`INSERT INTO sound_boards (user_id, name, mapping) VALUES (?, ?, '{}')`).bind(adminId, `fill${i}`));
  }
  await d1.batch(stmts);
  const r3 = await fetchJson('/api/boards', jsonPost({ name: 'one-more', mapping: {} }, ADMIN));
  eq(r3.status, 422, `第 101 个 422（got ${r3.status}）`);
});

// —— L8：Permissions-Policy ——
await check('安全 L8：响应带 Permissions-Policy（禁摄像头 / 麦克风 / 定位 / 支付 / USB）', async () => {
  const pp = (await fetchJson('/api/health')).headers.get('Permissions-Policy') ?? '';
  for (const f of ['camera=()', 'microphone=()', 'geolocation=()', 'payment=()', 'usb=()']) ok(pp.includes(f), f);
});

// —— M10：备份恢复先全量校验、再动数据 ——
await check('安全 M10：恢复包里任何一张表不合法 → 422，且所有表都不被清空', async () => {
  const before = {
    settings: (await d1.prepare(`SELECT COUNT(*) AS c FROM settings`).first()).c,
    comments: (await d1.prepare(`SELECT COUNT(*) AS c FROM comments`).first()).c,
  };
  ok(before.comments > 0, '夹具里有评论');
  const pack = zipSync({
    'meta/settings.json': Buffer.from(JSON.stringify([{ key: 'commentsEnabled', value: '0' }])),
    'meta/comments.json': Buffer.from(JSON.stringify([{ 'bad-col': 1 }])),
  });
  const r = await fetchJson('/api/admin/backup/restore', fileForm('file', 'bad.zip', pack, SUPER.headers));
  eq(r.status, 422, `非法列 422（got ${r.status}: ${JSON.stringify(r.body)}）`);
  eq((await d1.prepare(`SELECT COUNT(*) AS c FROM comments`).first()).c, before.comments, 'comments 未被清空');
  eq((await d1.prepare(`SELECT COUNT(*) AS c FROM settings`).first()).c, before.settings, 'settings 未被改写');
  const ragged = zipSync({
    'meta/library_tags.json': Buffer.from(JSON.stringify([{ library_id: 1, tag: 'a' }, { library_id: 1 }])),
  });
  const tagsBefore = (await d1.prepare(`SELECT COUNT(*) AS c FROM library_tags`).first()).c;
  const r2res = await fetchJson('/api/admin/backup/restore', fileForm('file', 'ragged.zip', ragged, SUPER.headers));
  eq(r2res.status, 422, '行结构不一致 422');
  eq((await d1.prepare(`SELECT COUNT(*) AS c FROM library_tags`).first()).c, tagsBefore, 'library_tags 未被清空');
});

await check('维护恢复：第1001行重复主键时全部回滚，原设置不丢失', async () => {
  const before = (await d1.prepare('SELECT * FROM settings ORDER BY key').all()).results;
  const rows = Array.from({length:1100},(_,i)=>({key:`restore-${i}`,value:'candidate'})); rows[1000].key='restore-0';
  const pack = zipSync({'meta/settings.json':Buffer.from(JSON.stringify(rows))});
  const response = await fetchJson('/api/admin/backup/restore', fileForm('file','duplicate.zip',pack,SUPER.headers));
  eq(response.status,500,'唯一键错误拒绝提交');
  eq(JSON.stringify((await d1.prepare('SELECT * FROM settings ORDER BY key').all()).results),JSON.stringify(before),'所有原设置与内容保持');
});

// —— Q：每人配额（库数 / 存储，含版本快照；管理员不受限）——
await d1.exec(`INSERT INTO users (osu_id, username) VALUES (32001, 'QuotaUser');`);
const quotaUid = (await d1.prepare(`SELECT id FROM users WHERE osu_id = 32001`).first()).id;
await d1
  .prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`)
  .bind(sha256hex('quota-token'), quotaUid)
  .run();
const QUOTA = { headers: { Cookie: 'osl_session=quota-token' } };
const setSettingRaw = (k, v) => d1.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`).bind(k, v).run();
const clearSetting = (k) => d1.prepare(`DELETE FROM settings WHERE key = ?`).bind(k).run();
const quotaScan = async (init, name) =>
  fetchJson('/api/uploads/scan', fileForm('file', name, zipSync({ 'q.wav': realWav(0.1) }), init.headers));
const createLib = (uploadId, name, init) =>
  fetchJson('/api/libraries', jsonPost({ uploadId, name, sourceType: 'original' }, init));

await check('配额：设置项 maxLibrariesPerUser / maxStorageMBPerUser / maxEditorStorageMBPerUser 有默认值（20 / 50 / 100）且校验范围', async () => {
  const g = await fetchJson('/api/admin/settings', SUPER);
  eq(g.body.settings.maxLibrariesPerUser, '20');
  eq(g.body.settings.maxStorageMBPerUser, '50');
  eq(g.body.settings.maxEditorStorageMBPerUser, '100');
  const put = (settings) =>
    fetchJson('/api/admin/settings', jsonPost({ settings }, { method: 'PUT', headers: SUPER.headers }));
  eq((await put({ maxLibrariesPerUser: '0' })).status, 422, '库数 0 非法');
  eq((await put({ maxStorageMBPerUser: 'abc' })).status, 422, '存储非数非法');
  eq((await put({ maxEditorStorageMBPerUser: '10241' })).status, 422, '编辑器云端超范围非法');
  eq((await put({ maxLibrariesPerUser: '20', maxStorageMBPerUser: '50', maxEditorStorageMBPerUser: '100' })).status, 200, '合法值 200');
});

await check('配额：库数达上限 → 建库 422（原本无上限）', async () => {
  await setSettingRaw('maxLibrariesPerUser', '2');
  try {
    const a = await quotaScan(QUOTA, 'qa.zip');
    eq(a.status, 200, `scan（got ${a.status}）`);
    eq((await createLib(a.body.uploadId, 'Q1', QUOTA)).status, 200, '第 1 个');
    const b = await quotaScan(QUOTA, 'qb.zip');
    eq((await createLib(b.body.uploadId, 'Q2', QUOTA)).status, 200, '第 2 个');
    const c = await quotaScan(QUOTA, 'qc.zip');
    const third = await createLib(c.body.uploadId, 'Q3', QUOTA);
    eq(third.status, 422, `第 3 个 422（got ${third.status}）`);
    ok(third.body.error.includes('上限'), '提示上限');
    await cancelScanned(c.body.uploadId, QUOTA);
  } finally {
    await clearSetting('maxLibrariesPerUser');
  }
});

await check('配额：存储（含版本快照）达上限 → 扫描 / 分片 / 建库 / 发版本都 413；管理员不受限', async () => {
  const q1 = Number((await d1.prepare(`SELECT id FROM libraries WHERE library_name = 'Q1'`).first()).id);
  const early = await quotaScan(QUOTA, 'early.zip'); // 设上限前拿到的 uploadId
  eq(early.status, 200);
  await r2.put(`community/${q1}/versions/9.9/big.wav`, Buffer.alloc(1024 * 1024 + 1, 1)); // 快照也算
  // 直接往 R2 塞对象绕过了会清用量缓存的写路径（2026-10-09 缓存 10 分钟），这里手动清掉让配额现算
  await d1.prepare('DELETE FROM user_storage_cache_v2').run();
  await setSettingRaw('maxStorageMBPerUser', '1');
  try {
    const s = await quotaScan(QUOTA, 'over.zip');
    eq(s.status, 413, `扫描 413（got ${s.status}）`);
    eq((await fetchJson(`/api/libraries/${q1}/cover`,coverForm(pngBytes,'cover.png',QUOTA.headers))).status,413,'超额时封面同样拒绝');
    eq(await r2.head(`community/${q1}/cover.png`),null,'拒绝封面没有写入对象');
    eq((await fetchJson('/api/uploads/multipart/create', jsonPost({ size: 10 }, QUOTA))).status, 413, '分片 create 413');
    eq((await createLib(early.body.uploadId, 'Q-over', QUOTA)).status, 413, '建库 413');
    const v = await fetchJson(`/api/libraries/${q1}/versions`, jsonPost({ version: '2.0', uploadId: early.body.uploadId }, QUOTA));
    eq(v.status, 413, `发版本 413（got ${v.status}）`);
    // 管理员不受限
    await d1
      .prepare(`INSERT INTO libraries (owner_id, library_name, visibility) VALUES (?, 'AdminBig', 'private')`)
      .bind(adminId)
      .run();
    const adminLib = Number((await d1.prepare(`SELECT id FROM libraries WHERE library_name = 'AdminBig'`).first()).id);
    await r2.put(`community/${adminLib}/big.wav`, Buffer.alloc(1024 * 1024 + 1, 1));
    const adminScan = await quotaScan(ADMIN, 'admin.zip');
    eq(adminScan.status, 200, '管理员扫描 200');
    await cancelScanned(adminScan.body.uploadId, ADMIN);
  } finally {
    await clearSetting('maxStorageMBPerUser');
    await cancelScanned(early.body.uploadId, QUOTA);
  }
});

await check('配额：上传扫描计入「内容创建」限流档（原先只算普通写操作）', async () => {
  const mfQ = new Miniflare(
    convertV4MiniflareOptions({
      modules: workerModules(),
      compatibilityDate: '2026-09-20',
      d1Databases: { DB: 'smoke-db-quota-rate' },
      r2Buckets: { SOUNDS: 'smoke-sounds-quota-rate' },
      serviceBindings: { ASSETS: assetsStub },
      bindings: { RATE_LIMIT_CONTENT: '1', RATE_LIMIT_WRITE: '50' },
    }),
  );
  try {
    const qdb = await mfQ.getD1Database('DB');
    await applyMigration(qdb);
    await qdb.exec(`INSERT INTO users (osu_id, username) VALUES (33001, 'ScanRate');`);
    const uid = (await qdb.prepare(`SELECT id FROM users WHERE osu_id = 33001`).first()).id;
    await qdb
      .prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`)
      .bind(sha256hex('scan-rate'), uid)
      .run();
    const H = { Cookie: 'osl_session=scan-rate' };
    const scanOnce = () =>
      fetchJsonOn(mfQ, '/api/uploads/scan', fileForm('file', 's.zip', zipSync({ 's.wav': realWav(0.1) }), H));
    ok((await scanOnce()).status !== 429, '第 1 次不限');
    eq((await scanOnce()).status, 429, '第 2 次 429（内容创建档配额 1）');
    eq((await fetchJsonOn(mfQ, '/api/uploads/multipart/create', jsonPost({ size: 10 }, { headers: H }))).status, 429, '分片 create 同档');
  } finally {
    await mfQ.dispose();
  }
});

// —— 旧 server/ 退役补测（2026-10-08）：原 tests/{social,adminOps,admin,versions}.test.ts 覆盖、smoke 尚未覆盖的路由行为 ——
await check('补测：建公开库给粉丝发 library_published，发新版本给粉丝发 library_version', async () => {
  await d1.prepare(`INSERT OR IGNORE INTO follows (follower_id, followee_id) VALUES (?, ?)`).bind(otherId, testerId).run();
  const scan1 = await fetchJson('/api/uploads/scan', fileForm('file', 'n1.zip', zipSync({ 'n.wav': realWav(0.2) })));
  const created = await fetchJson('/api/libraries', jsonPost({ uploadId: scan1.body.uploadId, name: 'NotifyLib', sourceType: 'original' }, AUTH));
  eq(created.status, 200, `建库 200（got ${created.status}: ${JSON.stringify(created.body)}）`);
  const nid = created.body.library.id;
  const has = async (type) =>
    (await d1
      .prepare(`SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND type = ? AND payload LIKE ?`)
      .bind(otherId, type, `%"libraryId":${nid}%`)
      .first()).c;
  eq(await has('library_published'), 1, '粉丝收到 library_published');
  const scan2 = await fetchJson('/api/uploads/scan', fileForm('file', 'n2.zip', zipSync({ 'n.wav': realWav(0.3) })));
  const v = await fetchJson(`/api/libraries/${nid}/versions`, jsonPost({ version: '1.1', uploadId: scan2.body.uploadId }, AUTH));
  eq(v.status, 200, `发版 200（got ${v.status}）`);
  eq(await has('library_version'), 1, '粉丝收到 library_version');
});

await check('补测：搜索文件筛选（格式 / 大小 / 时长）与排序；库筛选（标签 / 下载数）', async () => {
  await d1
    .prepare(`INSERT INTO libraries (owner_id, library_name, visibility, verification_status) VALUES (?, 'ZzSearchLib', 'public', 'verified')`)
    .bind(otherId)
    .run();
  const sid = Number((await d1.prepare(`SELECT id FROM libraries WHERE library_name = 'ZzSearchLib'`).first()).id);
  await d1.batch([
    d1.prepare(`INSERT INTO library_files (library_id, filename, path, category, format, size, duration) VALUES (?, 'zzq-a.wav', 'zzq-a.wav', '', 'wav', 100, 0.5)`).bind(sid),
    d1.prepare(`INSERT INTO library_files (library_id, filename, path, category, format, size, duration) VALUES (?, 'zzq-b.ogg', 'zzq-b.ogg', '', 'ogg', 5000, 2.0)`).bind(sid),
    d1.prepare(`INSERT INTO library_files (library_id, filename, path, category, format, size, duration) VALUES (?, 'zzq-c.mp3', 'zzq-c.mp3', '', 'mp3', 300, NULL)`).bind(sid),
    d1.prepare(`INSERT INTO library_tags (library_id, tag) VALUES (?, 'zzqtag')`).bind(sid),
    d1.prepare(`INSERT INTO library_stats (library_id, downloads) VALUES (?, 7)`).bind(sid),
  ]);
  const names = async (qs) => (await fetchJson(`/api/search?q=zzq-&${qs}`)).body.files.map((f) => f.filename);
  eq((await names('format=ogg')).join(','), 'zzq-b.ogg', '格式');
  eq((await names('minSize=200')).sort().join(','), 'zzq-b.ogg,zzq-c.mp3', '最小体积');
  eq((await names('maxSize=200')).join(','), 'zzq-a.wav', '最大体积');
  eq((await names('minDur=1')).join(','), 'zzq-b.ogg', '最短时长');
  eq((await names('maxDur=1')).join(','), 'zzq-a.wav', '最长时长（无时长的不算）');
  eq((await names('sort=size')).join(','), 'zzq-b.ogg,zzq-c.mp3,zzq-a.wav', '按体积排序');
  const libs = async (qs) => (await fetchJson(`/api/search?q=ZzSearch&${qs}`)).body.libraries.map((l) => l.name);
  eq((await libs('tag=zzqtag')).join(','), 'ZzSearchLib', '标签筛选');
  eq((await libs('tag=nope')).length, 0, '标签不符');
  eq((await libs('minDownloads=5')).join(','), 'ZzSearchLib', '下载数达标');
  eq((await libs('minDownloads=8')).length, 0, '下载数不足');
  // Search fixtures declare metadata only. Remove them before the real R2 restore round trip.
  await d1.prepare('DELETE FROM libraries WHERE id=?').bind(sid).run();
  await d1.prepare('DELETE FROM library_stats WHERE library_id=?').bind(sid).run();
});

await check('补测：整库 zip 下载计数 +1；超过 300MB → 413', async () => {
  const nid = Number((await d1.prepare(`SELECT id FROM libraries WHERE library_name = 'NotifyLib'`).first()).id);
  const before = (await d1.prepare(`SELECT downloads FROM library_stats WHERE library_id = ?`).bind(nid).first())?.downloads ?? 0;
  const r = await mf.dispatchFetch(`${BASE}/api/libraries/${nid}/download.zip`);
  eq(r.status, 200);
  await r.arrayBuffer();
  eq((await d1.prepare(`SELECT downloads FROM library_stats WHERE library_id = ?`).bind(nid).first()).downloads, before + 1, '计数 +1');
  await d1
    .prepare(`INSERT INTO libraries (owner_id, library_name, visibility, verification_status) VALUES (?, 'HugeLib', 'public', 'verified')`)
    .bind(otherId)
    .run();
  const hid = Number((await d1.prepare(`SELECT id FROM libraries WHERE library_name = 'HugeLib'`).first()).id);
  await d1
    .prepare(`INSERT INTO library_files (library_id, filename, path, category, format, size, duration) VALUES (?, 'huge.wav', 'huge.wav', '', 'wav', ?, 1)`)
    .bind(hid, 301 * 1024 * 1024)
    .run();
  eq((await fetchJson(`/api/libraries/${hid}/download.zip`)).status, 413, '超 300MB 413');
  await d1.prepare('DELETE FROM libraries WHERE id=?').bind(hid).run();
});

await check('额度：单文件下载HEAD保持响应头，不增加统计', async () => {
  const stat = () => d1.prepare('SELECT downloads FROM file_stats WHERE library_id = ? AND path = ?').bind(upLibId, 'kick.wav').first();
  const before = (await stat())?.downloads ?? 0;
  const response = await mf.dispatchFetch(`${BASE}/api/libraries/${upLibId}/file/download?path=kick.wav`, { method: 'HEAD' });
  eq(response.status, 200);
  ok(response.headers.get('Content-Disposition')?.includes('attachment'), '下载响应头');
  eq((await response.arrayBuffer()).byteLength, 0);
  eq((await stat())?.downloads ?? 0, before, 'HEAD无统计写入');
});

await check('补测：allowedFormats=wav 时 mp3 被跳过；reviewMode=all 时新建原创库进待审', async () => {
  await d1.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('allowedFormats', 'wav')`).run();
  try {
    const s = await fetchJson('/api/uploads/scan', fileForm('file', 'fmt.zip', zipSync({ 'a.wav': realWav(0.1), 'b.mp3': Buffer.from('ID3fake') })));
    eq(s.status, 200, `scan 200（got ${s.status}）`);
    eq(s.body.totalFiles, 1, '只收 wav');
    ok(s.body.skipped.includes('b.mp3'), 'mp3 被跳过');
    await cancelScanned(s.body.uploadId);
  } finally {
    await d1.prepare(`DELETE FROM settings WHERE key = 'allowedFormats'`).run();
  }
  await d1.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('reviewMode', 'all')`).run();
  try {
    const s = await fetchJson('/api/uploads/scan', fileForm('file', 'rv.zip', zipSync({ 'r.wav': realWav(0.1) })));
    const c = await fetchJson('/api/libraries', jsonPost({ uploadId: s.body.uploadId, name: 'ReviewAllLib', sourceType: 'original' }, AUTH));
    eq(c.status, 200);
    eq(c.body.library.verification_status, 'pending', 'all 模式下原创库也待审');
    const id = c.body.library.id;
    eq(await revisionNotifications(id, 'library_published'), 0, '首次候审不通知粉丝');
    eq((await fetchJson(`/api/libraries/${id}`)).status, 404, '首次候审库匿名不可见');
    const preview = `/api/libraries/${id}/revisions/initial`;
    eq((await fetchJson(preview)).status, 404, '首次候审预览匿名拒绝');
    const ownerPreview = await fetchJson(preview, AUTH);
    eq(ownerPreview.status, 200);
    eq(ownerPreview.headers.get('Cache-Control'), 'private, no-store');
    eq((await fetchJson(`/api/admin/review/${id}`, jsonPost({ action: 'approve' }, ADMIN))).status, 200);
    eq(await revisionNotifications(id, 'library_published'), 1, '首次批准才通知粉丝');
  } finally {
    await d1.prepare(`DELETE FROM settings WHERE key = 'reviewMode'`).run();
  }
});

await check('补测：后台用户列表搜索 / 状态筛选 / 分页（每页 50）', async () => {
  const stmts = [];
  for (let i = 0; i < 55; i++) {
    stmts.push(d1.prepare(`INSERT INTO users (osu_id, username, status) VALUES (?, ?, ?)`).bind(40000 + i, `PageUser${i}`, i === 7 ? 'warning' : 'normal'));
  }
  await d1.batch(stmts);
  const p1 = await fetchJson('/api/admin/users?q=pageuser&page=1', ADMIN);
  eq(p1.status, 200);
  eq(p1.body.total, 55, 'total');
  eq(p1.body.users.length, 50, '第 1 页 50 条');
  eq((await fetchJson('/api/admin/users?q=pageuser&page=2', ADMIN)).body.users.length, 5, '第 2 页 5 条');
  const warn = await fetchJson('/api/admin/users?q=pageuser&status=warning', ADMIN);
  eq(warn.body.users.map((u) => u.username).join(','), 'PageUser7', '状态筛选');
  eq((await fetchJson('/api/admin/users?q=40003', ADMIN)).body.users[0]?.username, 'PageUser3', '按 osu_id 搜');
});

await check('补测：后台日志列表新的在前、limit 生效', async () => {
  const r = await fetchJson('/api/admin/logs?limit=3', ADMIN);
  eq(r.status, 200);
  ok(r.body.logs.length > 0 && r.body.logs.length <= 3, `limit 3（got ${r.body.logs.length}）`);
  for (let i = 1; i < r.body.logs.length; i++) ok(r.body.logs[i - 1].id > r.body.logs[i].id, '新的在前');
});

await check('运维中心：定时备份、就绪检查、抽检和权限隔离', async () => {
  const path = '/api/admin/operations';
  eq((await fetchJson(path, ADMIN)).status, 403);
  eq((await fetchJson(path, jsonPost({}, ADMIN))).status, 403);
  eq((await fetchJson(path, jsonPost({}, { headers: { ...SUPER.headers, Origin: 'https://evil.test' } }))).status, 403);
  const worker = await mf.getWorker();
  // Earlier cron tests may already have backed up today in UTC+8. Pick the
  // next Beijing calendar day, then schedule noon Beijing time (04:00 UTC).
  const scheduledTime = new Date(Date.now() + 8 * 3600000);
  scheduledTime.setUTCDate(scheduledTime.getUTCDate() + 1);
  scheduledTime.setUTCHours(4, 0, 0, 0);
  eq((await worker.scheduled({ cron:'*/15 * * * *', scheduledTime })).outcome, 'ok');
  const result = await fetchJson(path,SUPER);
  eq(result.status,200);
  eq(result.body.backupAt,scheduledTime.getTime(),'自动生成 ZIP');
  eq(result.body.report.at,scheduledTime.getTime(),'每日简报');
  eq((await fetchJson('/api/health/ready')).status,200);
  const check = await fetchJson(path,jsonPost({},SUPER));
  eq(check.status,200);
  ok(check.body.checked <= 6 && Array.isArray(check.body.invalid),'限制抽检范围');
});

// ── adminOps：backup / restore（放最后：restore 会整表重写 settings）─────────
await check('backup：super 导出 zip（meta/users.json 含 Tester）；admin 403', async () => {
  eq((await fetchJson('/api/admin/backup', ADMIN)).status, 403, 'admin 无权备份');
  eq((await fetchJson('/api/admin/backup', jsonPost({}, ADMIN))).status, 403, 'admin无权生成');
  const r = await mf.dispatchFetch(`${BASE}/api/admin/backup`, jsonPost({}, SUPER));
  eq(r.status, 200);
  eq(r.headers.get('Content-Type'), 'application/zip');
  const files = unzipSync(new Uint8Array(await r.arrayBuffer()));
  ok(files['meta/users.json'], '含 meta/users.json');
  ok(files['manifest.json'], '含 manifest');
  const users = JSON.parse(Buffer.from(files['meta/users.json']).toString());
  ok(users.some((u) => u.username === 'Tester'), 'users.json 含 Tester');
});

await check('额度：备份GET/HEAD只读取已有备份，不生成新备份，POST跨站拒绝', async () => {
  const before = await r2.list({ prefix: 'backup/' });
  ok(before.objects.length > 0, '已有生成的备份');
  const get = await mf.dispatchFetch(`${BASE}/api/admin/backup`, SUPER);
  eq(get.status, 200);
  await get.arrayBuffer();
  const head = await mf.dispatchFetch(`${BASE}/api/admin/backup`, { ...SUPER, method: 'HEAD' });
  eq(head.status, 200);
  eq((await head.arrayBuffer()).byteLength, 0);
  const after = await r2.list({ prefix: 'backup/' });
  eq(after.objects.map(object => object.key).join(','), before.objects.map(object => object.key).join(','), '未新建备份');
  eq((await fetchJson('/api/admin/backup', jsonPost({}, { headers: { ...SUPER.headers, Origin: 'https://evil.test' } }))).status, 403);
});

await check('restore：meta/settings.json 重写 → 200；旧版 app.db 包 → 422', async () => {
  const pack = zipSync({
    'meta/settings.json': Buffer.from(JSON.stringify([{ key: 'commentsEnabled', value: '1' }])),
    'manifest.json': Buffer.from(JSON.stringify({ format: 'osl-d1-json-1', tables:{settings:1} })),
  });
  const r = await fetchJson(
    '/api/admin/backup/restore',
    fileForm('file', 'backup.zip', pack, SUPER.headers),
  );
  eq(r.status, 200, `restore（got ${r.status}: ${JSON.stringify(r.body)}）`);
  eq(r.body.restored.settings, 1, 'settings 恢复 1 行');
  const rows = await d1.prepare(`SELECT key, value FROM settings`).all();
  eq(rows.results.length, 1, 'settings 表整表重写');
  eq(rows.results[0].key, 'commentsEnabled');

  const legacy = zipSync({ 'app.db': Buffer.from('SQLite format 3\0fake') });
  const r2res = await fetchJson(
    '/api/admin/backup/restore',
    fileForm('file', 'old.zip', legacy, SUPER.headers),
  );
  eq(r2res.status, 422);
  ok(r2res.body.error.includes('migrate-db'), '引导离线脚本');
});

// —— D1 读取量（2026-10-08 线上耗尽免费额度：播放计数的存在性检查每次扫整库 2442 行，占当日 92%；
//    列表 / 搜索每次现数官方库 2448 个文件，占 8%）。放在最后：此前的上传 / 发版本 / 恢复版本 / 删文件 /
//    删库 / 恢复备份都已改过 library_files，文件数缓存必须仍与实际一致 ——
await check('恢复备份：包内 library_files 排在 libraries 之前也不丢文件行，文件数缓存与实际一致', async () => {
  const r = await mf.dispatchFetch(`${BASE}/api/admin/backup`, jsonPost({}, SUPER));
  eq(r.status, 200);
  const files = unzipSync(new Uint8Array(await r.arrayBuffer()));
  const lf = JSON.parse(Buffer.from(files['meta/library_files.json']).toString());
  ok(lf.length > 0, '备份含文件行');
  // 故意让 library_files 先恢复、libraries 后恢复（删库触发器会清掉缓存行）
  const pack = zipSync({
    'meta/library_files.json': files['meta/library_files.json'],
    'meta/libraries.json': files['meta/libraries.json'],
    ...files, // 父表恢复必须携带其余依赖表，已有键保留上面的乱序位置。
  });
  const res = await fetchJson('/api/admin/backup/restore', fileForm('file', 'reorder.zip', pack, SUPER.headers));
  eq(res.status, 200, `restore（got ${res.status}: ${JSON.stringify(res.body)}）`);
  // 恢复按表的依赖顺序进行，与包内条目顺序无关：libraries 的级联删除不能清掉刚恢复的文件行
  eq((await d1.prepare('SELECT COUNT(*) AS n FROM library_files').first()).n, lf.length, '文件行全部保留');
  const bad = await d1
    .prepare(
      `SELECT l.id FROM libraries l
        WHERE COALESCE((SELECT c.n FROM library_file_counts c WHERE c.library_id = l.id), 0)
           != (SELECT COUNT(*) FROM library_files f WHERE f.library_id = l.id)`,
    )
    .all();
  eq(bad.results.length, 0, `缓存不一致的库：${JSON.stringify(bad.results)}`);
});

await check('读取量：播放计数的存在性检查走 (library_id, path) 索引，不再扫整库', async () => {
  const r = await fetchJson('/api/stats/play', jsonPost({ libraryId: 1, path: 'no/such.wav' }));
  eq(r.status, 404, '不存在的文件仍 404');
  const plan = await d1
    .prepare('EXPLAIN QUERY PLAN SELECT 1 AS ok FROM library_files WHERE library_id = ? AND path = ?')
    .bind(1, 'x')
    .all();
  const detail = plan.results.map((p) => p.detail).join(' | ');
  ok(detail.includes('idx_library_files_lib_path'), `查询计划：${detail}`);
});

await check('读取量：库列表的 file_count 来自文件数缓存（经历全部改动后仍与实际文件数一致）', async () => {
  const actual = await d1
    .prepare(
      `SELECT l.id, (SELECT COUNT(*) FROM library_files f WHERE f.library_id = l.id) AS n,
              (SELECT c.n FROM library_file_counts c WHERE c.library_id = l.id) AS cached
         FROM libraries l`,
    )
    .all();
  ok(actual.results.length > 0, '有库');
  for (const row of actual.results) eq(row.cached ?? 0, row.n, `库 ${row.id} 缓存文件数`);
  const list = await fetchJson('/api/libraries', { headers: SUPER.headers });
  eq(list.status, 200);
  for (const lib of list.body.libraries) {
    const row = actual.results.find((r) => r.id === lib.id);
    eq(lib.file_count, row.n, `列表里库 ${lib.id} 的 file_count`);
  }
});

await check('读取量：文件数缓存随增删实时更新（触发器），删库时一并清掉', async () => {
  const countOf = async (id) => (await d1.prepare('SELECT n FROM library_file_counts WHERE library_id = ?').bind(id).first())?.n ?? null;
  const lib = await d1.prepare('SELECT id FROM libraries ORDER BY id DESC LIMIT 1').first();
  const before = (await countOf(lib.id)) ?? 0;
  await d1
    .prepare(`INSERT INTO library_files (library_id, filename, path, category, format, size) VALUES (?, 'z.wav', 'zz/z.wav', 'zz', 'wav', 1)`)
    .bind(lib.id)
    .run();
  eq(await countOf(lib.id), before + 1, '插入 +1');
  await d1.prepare(`DELETE FROM library_files WHERE library_id = ? AND path = 'zz/z.wav'`).bind(lib.id).run();
  eq(await countOf(lib.id), before, '删除 −1');
  const tmp = await d1
    .prepare(`INSERT INTO libraries (owner_id, library_name, visibility) VALUES ((SELECT id FROM users LIMIT 1), 'tmp-count', 'private') RETURNING id`)
    .first();
  await d1.prepare(`INSERT INTO library_files (library_id, filename, path, category, format, size) VALUES (?, 'a.wav', 'a.wav', '', 'wav', 1)`).bind(tmp.id).run();
  eq(await countOf(tmp.id), 1, '新库首个文件');
  await d1.prepare('DELETE FROM library_files WHERE library_id = ?').bind(tmp.id).run();
  await d1.prepare('DELETE FROM libraries WHERE id = ?').bind(tmp.id).run();
  eq(await countOf(tmp.id), null, '删库后缓存行清掉');
});

// —— 编辑器云端保存（2026-10-08：文件菜单「保存」登录后上传；按内容哈希去重的文件 + 每次保存一个版本）——
const edSha = (buf) => smokeSha('sha256').update(buf).digest('hex');
const edStoredKeys = new Map();
const edPhysicalKey = async (userId, sha) => {
  const row = await d1.prepare('SELECT object_key FROM editor_blob_objects WHERE user_id=? AND sha256=?').bind(userId, sha).first();
  return row?.object_key ?? edStoredKeys.get(`${userId}:${sha}`) ?? `editor/${userId}/${sha}`;
};
const edPut = async (init, hash, body, extraHeaders = {}) => {
  const r = await mf.dispatchFetch(`${BASE}/api/editor/blobs/${hash}`, {
    method: 'PUT', headers: { ...(init?.headers ?? {}), 'Content-Type': 'application/octet-stream', ...extraHeaders }, body,
  });
  if (r.ok) {
    const token = /osl_session=([^;]+)/.exec(init?.headers?.Cookie ?? '')?.[1];
    const session = token ? await d1.prepare('SELECT user_id FROM sessions WHERE token=?').bind(sha256hex(token)).first() : null;
    if (session) edStoredKeys.set(`${session.user_id}:${hash}`, await edPhysicalKey(session.user_id, hash));
  }
  return r;
};
const edAudio = Buffer.from('fake-audio-'.repeat(200));
const edManifest = (name, audio = null) => Buffer.from(JSON.stringify({
  v: 1,
  project: { id: 'smoke-project', version: 1, name, formatVersion: 14, sampleMap: {},
    audioRef: audio ? { filename: 'audio.mp3' } : null, embeddedSamples: [], difficultySet: null, createdAt: 1,
    beatmap: {
      general: { audioFilename: audio ? 'audio.mp3' : '', audioLeadIn: 0, previewTime: -1, sampleSet: 'normal', sampleVolume: 100, stackLeniency: 0.7 },
      editor: { bookmarks: [], distanceSpacing: 1, beatDivisor: 4, gridSize: 4, timelineZoom: 1 },
      metadata: { title: name, titleUnicode: '', artist: '', artistUnicode: '', creator: '', version: '', source: '', tags: '', beatmapId: 777001, beatmapSetId: 39804 },
      difficulty: { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 },
      timingPoints: [], hitObjects: [], colours: { combo: [], custom: {} }, events: { videos: [], breaks: [] }, sampleFiles: {},
    },
  },
  audio: audio ? { filename: 'audio.mp3', sha: edSha(audio) } : null,
  background: null, backgroundFiles: [], embeddedSamples: [], difficulties: [],
}));
const edManifest1 = edManifest('first', edAudio);
const edManifest2 = edManifest('second', edAudio);
const edSave = (init, body) => fetchJson('/api/editor/saves', jsonPost(body, init ?? {}));
let edFirstSaveId = null;

await check('编辑器云端：未登录 401（列表 / 上传 / 查缺 / 保存）；封禁账号不能上传 / 保存（403）', async () => {
  eq((await fetchJson('/api/editor/saves')).status, 401, '列表');
  eq((await edPut(null, edSha(edAudio), edAudio)).status, 401, '上传');
  eq((await fetchJson('/api/editor/blobs/check', jsonPost({ shas: [] }))).status, 401, '查缺');
  eq((await edSave(null, {})).status, 401, '保存');
  eq((await edPut(BANNED, edSha(edAudio), edAudio)).status, 403, '封禁上传');
  eq((await edSave(BANNED, {})).status, 403, '封禁保存');
});

await check('编辑器云端：哈希格式不对 / 内容与哈希不符 → 400，什么都不写', async () => {
  eq((await edPut(AUTH, 'not-a-hash', edAudio)).status, 400, '格式');
  eq((await edPut(AUTH, edSha(Buffer.from('other')), edAudio)).status, 400, '不符');
  const rows = await d1.prepare('SELECT COUNT(*) AS n FROM editor_blobs').first();
  eq(rows.n, 0, '没有写入');
});

await check('编辑器云端：上传 201、重复上传 200 不重写；查缺只报没传过的；R2 键按账号隔离', async () => {
  for (const b of [edAudio, edManifest1, edManifest2]) eq((await edPut(AUTH, edSha(b), b)).status, 201, '首次上传');
  const again = await edPut(AUTH, edSha(edAudio), edAudio);
  eq(again.status, 200, '重复');
  eq((await again.json()).existed, true);
  const missing = Buffer.from('never-uploaded');
  const r = await fetchJson('/api/editor/blobs/check', jsonPost({ shas: [edSha(edAudio), edSha(missing)] }, AUTH));
  eq(r.status, 200);
  eq(JSON.stringify(r.body.missing), JSON.stringify([edSha(missing)]));
  ok(await r2.head(await edPhysicalKey(testerId, edSha(edAudio))), '登记 R2 对象属于当前账号');
  // 别人查同一个哈希：对他来说是缺的（不泄露别人有没有这个文件）
  const o = await fetchJson('/api/editor/blobs/check', jsonPost({ shas: [edSha(edAudio)] }, OTHER));
  eq(o.body.missing.length, 1, '他人视角缺失');
});

await check('编辑器云端：保存引用了没上传的文件 → 400；输入不合法（fileKey / name / manifest 不在 blobs 里）→ 400', async () => {
  const good = { fileKey: 'p_test1', name: 'Artist - Title [Diff]', manifest: edSha(edManifest1), blobs: [edSha(edManifest1), edSha(edAudio)] };
  eq((await edSave(AUTH, { ...good, blobs: [...good.blobs, edSha(Buffer.from('never-uploaded'))] })).status, 400, '缺文件');
  eq((await edSave(AUTH, { ...good, fileKey: '../x' })).status, 400, 'fileKey');
  eq((await edSave(AUTH, { ...good, name: '' })).status, 400, '空 name');
  eq((await edSave(AUTH, { ...good, name: 'x'.repeat(201) })).status, 400, '超长 name');
  eq((await edSave(AUTH, { ...good, blobs: [edSha(edAudio)] })).status, 400, 'manifest 不在 blobs');
  eq((await edSave(AUTH, { ...good, blobs: 'nope' })).status, 400, 'blobs 不是数组');
});

await check('安全：云端清单必须为有效JSON，引用必须列入版本，重复SHA仍受引用数量限制', async () => {
  eq((await edSave(AUTH, { fileKey: 'invalid-json', name: '无效清单', manifest: edSha(edAudio), blobs: [edSha(edAudio)] })).status, 400, '不能把任意音频当清单');
  eq((await edSave(AUTH, { fileKey: 'missing-ref', name: '未列引用', manifest: edSha(edManifest1), blobs: [edSha(edManifest1)] })).status, 400, '即便账号已上传该音频，也必须列在当前版本中');
  const manifest = JSON.parse(edManifest('too-many-refs').toString());
  manifest.extraFiles = Array.from({ length: 5001 }, () => ({ filename: 'same.wav', sha: edSha(edAudio) }));
  const bytes = Buffer.from(JSON.stringify(manifest));
  eq((await edPut(AUTH, edSha(bytes), bytes)).status, 201);
  eq((await edSave(AUTH, { fileKey: 'too-many-refs', name: '重复引用', manifest: edSha(bytes), blobs: [edSha(bytes), edSha(edAudio)] })).status, 413, '不能用SHA去重绕过引用数预算');
  eq((await d1.prepare("SELECT COUNT(*) AS n FROM editor_saves WHERE file_key IN ('invalid-json','missing-ref','too-many-refs')").first()).n, 0, '拒绝时不留下版本');
});

await check('编辑器云端：保存 201 → 列表可见（含已用 / 上限）；内容相同再存 → unchanged，不新增版本', async () => {
  const body = { fileKey: 'p_test1', name: 'Artist - Title [Diff]', manifest: edSha(edManifest1), blobs: [edSha(edManifest1), edSha(edAudio)] };
  const r = await edSave(AUTH, body);
  eq(r.status, 201, 'status');
  edFirstSaveId = r.body.save.id;
  ok(edFirstSaveId, 'id');
  const same = await edSave(AUTH, body);
  eq(same.status, 200, '相同内容');
  eq(same.body.unchanged, true);
  eq(same.body.save.id, edFirstSaveId, '返回原版本');
  const list = await fetchJson('/api/editor/saves', AUTH);
  eq(list.status, 200);
  eq(list.body.saves.length, 1, '只有一版');
  eq(list.body.saves[0].name, 'Artist - Title [Diff]');
  eq(list.body.saves[0].fileKey, 'p_test1');
  ok(list.body.usedBytes > 0 && list.body.capBytes > 0, '容量');
  ok(!('blobs' in list.body.saves[0]), '列表不带文件清单');
});

await check('编辑器云端：读版本详情 + 下载文件（附件、octet-stream、private 缓存、沙箱 CSP）', async () => {
  const d = await fetchJson(`/api/editor/saves/${edFirstSaveId}`, AUTH);
  eq(d.status, 200);
  eq(d.body.save.manifest, edSha(edManifest1));
  ok(d.body.save.blobs.includes(edSha(edAudio)), 'blobs');
  const f = await mf.dispatchFetch(`${BASE}/api/editor/blobs/${edSha(edAudio)}`, AUTH);
  eq(f.status, 200);
  eq(Buffer.from(await f.arrayBuffer()).equals(edAudio), true, '内容一致');
  eq(f.headers.get('Content-Type'), 'application/octet-stream');
  ok(/attachment/.test(f.headers.get('Content-Disposition') ?? ''), 'attachment');
  ok(/private/.test(f.headers.get('Cache-Control') ?? ''), 'private');
  ok(/sandbox/.test(f.headers.get('Content-Security-Policy') ?? ''), 'sandbox');
  eq(f.headers.get('X-Content-Type-Options'), 'nosniff');
});

await check('编辑器云端元数据：认证、账号归属、旧存档并发懒回填与私有缓存策略', async () => {
  const endpoint = `/api/editor/saves/${edFirstSaveId}/meta`;
  eq((await fetchJson(endpoint)).status, 401);
  eq((await fetchJson(endpoint, OTHER)).status, 404);
  eq((await fetchJson('/api/editor/saves/bad-id/meta', AUTH)).status, 404);
  const cached = await fetchJson(endpoint, AUTH);
  eq(cached.status, 200);
  eq(cached.body.meta.title, 'first');
  eq(cached.body.meta.fileCount, 2);
  await d1.prepare('DELETE FROM editor_save_meta WHERE save_id = ? AND user_id = ?').bind(edFirstSaveId, testerId).run();
  const before = await fetchJson('/api/editor/saves?fileKey=p_test1', AUTH);
  eq(before.body.saves[0].meta, null);
  const responses = await Promise.all([mf.dispatchFetch(BASE + endpoint, AUTH), mf.dispatchFetch(BASE + endpoint, AUTH)]);
  for (const response of responses) {
    eq(response.status, 200);
    eq(response.headers.get('Cache-Control'), 'private, no-store');
    eq((await response.json()).meta.title, 'first');
  }
  eq((await d1.prepare('SELECT COUNT(*) AS n FROM editor_save_meta WHERE save_id = ? AND user_id = ?').bind(edFirstSaveId, testerId).first()).n, 1);
  const after = await fetchJson('/api/editor/saves?files=1&currentFileKey=p_test1', AUTH);
  eq(after.body.saves[0].meta.fileCount, 2);
  eq(after.body.currentFile.meta.title, 'first');
});

await check('编辑器云端：别人读 / 删 / 下载我的版本和文件 → 404；他的列表里没有我的版本', async () => {
  eq((await fetchJson(`/api/editor/saves/${edFirstSaveId}`, OTHER)).status, 404, '读');
  eq((await fetchJson(`/api/editor/saves/${edFirstSaveId}`, { method: 'DELETE', ...OTHER })).status, 404, '删');
  eq((await mf.dispatchFetch(`${BASE}/api/editor/blobs/${edSha(edAudio)}`, OTHER)).status, 404, '下载');
  eq((await fetchJson('/api/editor/saves', OTHER)).body.saves.length, 0, '列表');
  eq((await fetchJson(`/api/editor/saves/${edFirstSaveId}`, AUTH)).status, 200, '本人仍可读');
});

// The retired public bookmark/discussion API must not expose saved maps or its legacy tables.
const retiredBookmarks = '/api/editor/bookmarks', retiredId = '00000000-0000-4000-8000-000000000000';
await check('旧书签列表、导出与创建均下线，登录用户也不能写入', async () => {
  for (const url of ['', '?fileKey=p_test1&difficultyKey=current', '/export?fileKey=p_test1', '/shares?fileKeys=p_test1']) {
    eq((await fetchJson(retiredBookmarks+url)).status,404);
    eq((await fetchJson(retiredBookmarks+url,AUTH)).status,404);
  }
  eq((await fetchJson(retiredBookmarks,jsonPost({fileKey:'p_test1',time:1000},AUTH))).status,404);
});
await check('旧公开链接不向访客或其他玩家提供云存档及其私有音频', async () => {
  for (const tail of ['', '/blobs/'+edSha(edAudio)]) {
    for (const init of [{},OTHER,AUTH]) eq((await mf.dispatchFetch(BASE+retiredBookmarks+'/shared/'+retiredId+tail,init)).status,404);
  }
  eq((await mf.dispatchFetch(BASE+'/api/editor/blobs/'+edSha(edAudio))).status,401);
});
await check('旧发布、评论与可见性接口保持关闭', async () => {
  for (const [tail,method] of [['/share','POST'],['/share/'+retiredId,'PATCH'],['/'+retiredId+'/comments','POST'],
    ['/comments/'+retiredId,'DELETE'],['/'+retiredId,'PATCH'],['/'+retiredId,'DELETE']]) {
    eq((await fetchJson(retiredBookmarks+tail,{...jsonPost({},AUTH),method})).status,404);
  }
});

// 已保存版本发送：专用收件授权、七天独立快照及发送者GC pin（全部内存D1/R2）。
let edTransferId;
const edTransferAudio = Buffer.from('transfer-audio-snapshot');
const edTransferManifest = edManifest('transfer-manifest-snapshot', edTransferAudio);
await check('编辑器发送：仅本站玩家查找，数字osu ID／名字前缀，未登录与封禁禁止发送', async () => {
  eq((await fetchJson('/api/editor/recipients?q=555')).status, 401);
  const byId = await fetchJson('/api/editor/recipients?q=555', AUTH);
  eq(byId.status, 200); eq(byId.body.users[0].osuId, 555);
  const byName = await fetchJson('/api/editor/recipients?q=oth', AUTH);
  eq(byName.body.users[0].username, 'Other');
  eq((await fetchJson('/api/editor/recipients?q=12345', AUTH)).body.users.length, 0, '排除本人');
  eq((await fetchJson('/api/editor/recipients?q=%25', AUTH)).body.users.length, 0, '通配符字面处理');
  eq((await fetchJson('/api/editor/transfers')).status, 401);
  eq((await fetchJson('/api/editor/transfers', jsonPost({}, BANNED))).status, 403);
});
await check('编辑器发送：快照零R2复制，同内容连点幂等；pending不授读取权限', async () => {
  for (const b of [edTransferManifest,edTransferAudio]) eq((await edPut(AUTH,edSha(b),b)).status,201);
  const saved = await edSave(AUTH,{fileKey:'transfer_smoke',name:'发送快照',manifest:edSha(edTransferManifest),blobs:[edSha(edTransferManifest),edSha(edTransferAudio)]});
  eq(saved.status,201);
  const usedBefore = (await d1.prepare('SELECT bytes FROM editor_usage WHERE user_id=?').bind(testerId).first()).bytes;
  const recipientBefore = (await d1.prepare('SELECT bytes FROM editor_usage WHERE user_id=?').bind(otherId).first())?.bytes ?? 0;
  const sent = await fetchJson('/api/editor/transfers',jsonPost({saveId:saved.body.save.id,recipientOsuId:555},AUTH));
  eq(sent.status,201); edTransferId=sent.body.transfer.id;
  eq(sent.body.transfer.expiresAt-sent.body.transfer.createdAt,7*24*60*60*1000,'发送固定七天');
  const again = await fetchJson('/api/editor/transfers',jsonPost({saveId:saved.body.save.id,recipientOsuId:555},AUTH));
  eq(again.status,200);eq(again.body.transfer.id,edTransferId);
  eq((await d1.prepare('SELECT bytes FROM editor_usage WHERE user_id=?').bind(testerId).first()).bytes,usedBefore,'发送者用量不增加');
  eq((await d1.prepare('SELECT bytes FROM editor_usage WHERE user_id=?').bind(otherId).first())?.bytes ?? 0,recipientBefore,'收件人用量不增加');
  eq((await fetchJson('/api/editor/transfers',OTHER)).body.transfers.length,1);
  eq((await mf.dispatchFetch(`${BASE}/api/editor/transfers/${edTransferId}/blobs/${edSha(edTransferAudio)}`,OTHER)).status,404,'pending拒读');
  eq((await fetchJson(`/api/editor/transfers/${edTransferId}/accept`,jsonPost({},ADMIN))).status,404,'第三人拒收');
  eq((await fetchJson(`/api/editor/transfers/${edTransferId}/complete`,jsonPost({},OTHER))).status,409,'先接收才完成');
  eq((await fetchJson(`/api/editor/saves/${saved.body.save.id}`,{method:'DELETE',...AUTH})).status,200,'可删原版本');
  ok(await r2.head(await edPhysicalKey(testerId,edSha(edTransferAudio))),'pin保护原版本删除后的音频');
});
await check('编辑器发送：指定收件人accept可重试并自动授权快照，只读指定SHA；complete幂等后GC', async () => {
  const accepted = await fetchJson(`/api/editor/transfers/${edTransferId}/accept`,jsonPost({},OTHER));
  eq(accepted.status,200);eq(accepted.body.save.manifest,edSha(edTransferManifest));eq(accepted.body.transfer.status,'accepted');
  eq((await fetchJson(`/api/editor/transfers/${edTransferId}/accept`,jsonPost({},OTHER))).status,200,'重试幂等');
  const blob = await mf.dispatchFetch(`${BASE}/api/editor/transfers/${edTransferId}/blobs/${edSha(edTransferAudio)}`,OTHER);
  eq(blob.status,200);eq(Buffer.from(await blob.arrayBuffer()).equals(edTransferAudio),true);
  ok(/sandbox/.test(blob.headers.get('Content-Security-Policy') ?? ''),'附件沙箱');
  eq((await mf.dispatchFetch(`${BASE}/api/editor/transfers/${edTransferId}/blobs/${edSha(edAudio)}`,OTHER)).status,404,'不能读其他发送者文件');
  eq((await mf.dispatchFetch(`${BASE}/api/editor/blobs/${edSha(edTransferAudio)}`,OTHER)).status,404,'通用端点未放开');
  eq((await fetchJson(`/api/editor/transfers/${edTransferId}/complete`,jsonPost({},OTHER))).status,200);
  eq((await fetchJson(`/api/editor/transfers/${edTransferId}/complete`,jsonPost({},OTHER))).status,200);
  eq((await fetchJson('/api/editor/transfers',OTHER)).body.transfers.length,0);
  eq(await r2.head(await edPhysicalKey(testerId,edSha(edTransferAudio))),null,'完成后无源文件被回收');
  eq((await mf.dispatchFetch(`${BASE}/api/editor/transfers/${edTransferId}/blobs/${edSha(edTransferAudio)}`,OTHER)).status,404,'完成后撤授权');
});
await check('编辑器发送：过期立即失效，accept清理已删源的快照pin和R2', async () => {
  const manifest = edManifest('expired-transfer');eq((await edPut(AUTH,edSha(manifest),manifest)).status,201);
  const saved = await edSave(AUTH,{fileKey:'transfer_expired',name:'过期快照',manifest:edSha(manifest),blobs:[edSha(manifest)]});
  const sent = await fetchJson('/api/editor/transfers',jsonPost({saveId:saved.body.save.id,recipientOsuId:555},AUTH));eq(sent.status,201);
  await fetchJson(`/api/editor/saves/${saved.body.save.id}`,{method:'DELETE',...AUTH});
  await d1.prepare('UPDATE editor_transfers SET expires_at=0 WHERE id=?').bind(sent.body.transfer.id).run();
  eq((await fetchJson('/api/editor/transfers',OTHER)).body.transfers.length,0);
  eq((await fetchJson(`/api/editor/transfers/${sent.body.transfer.id}/accept`,jsonPost({},OTHER))).status,410);
  eq(await r2.head(await edPhysicalKey(testerId,edSha(manifest))),null);
  eq((await d1.prepare('SELECT COUNT(*) AS n FROM editor_transfer_blobs WHERE transfer_id=?').bind(sent.body.transfer.id).first()).n,0);
});

await check('编辑器云端：同一文件超过 20 版自动删最旧的，并回收不再被任何版本引用的文件', async () => {
  const unique = [];
  for (let i = 0; i < 21; i++) {
    const m = edManifest(`revision-${i}`, edAudio);
    eq((await edPut(AUTH, edSha(m), m)).status, 201, `清单 ${i}`);
    unique.push(edSha(m));
    eq((await edSave(AUTH, { fileKey: 'p_test1', name: 'Artist - Title [Diff]', manifest: edSha(m), blobs: [edSha(m), edSha(edAudio)] })).status, 201, `版本 ${i}`);
  }
  const list = await fetchJson('/api/editor/saves', AUTH);
  eq(list.body.saves.filter((s) => s.fileKey === 'p_test1').length, 20, '保留 20 版');
  ok(!list.body.saves.some((s) => s.id === edFirstSaveId), '最早一版被删');
  eq(await d1.prepare('SELECT 1 FROM editor_save_meta WHERE save_id = ?').bind(edFirstSaveId).first(), null, '最早版本的摘要一并删除');
  eq((await fetchJson(`/api/editor/saves/${edFirstSaveId}/meta`, AUTH)).status, 404, '淘汰后不能重新回填摘要');
  // 最早两版（edManifest1 那版 + rev 0）的清单不再被引用 → 回收；共用的音频仍在
  eq(await r2.head(await edPhysicalKey(testerId, edSha(edManifest1))), null, '旧清单 R2 已删');
  eq(await d1.prepare('SELECT 1 FROM editor_blobs WHERE user_id = ? AND sha256 = ?').bind(testerId, edSha(edManifest1)).first(), null, '旧清单行已删');
  ok(await r2.head(await edPhysicalKey(testerId, edSha(edAudio))), '共用音频保留');
  ok(await r2.head(await edPhysicalKey(testerId, unique[20])), '最新清单保留');
});

await check('编辑器云端：删除版本 → 列表消失；只属于它的文件与超过一天的无主文件一并回收', async () => {
  const list = await fetchJson('/api/editor/saves', AUTH);
  const victim = list.body.saves[0];
  const detail = await fetchJson(`/api/editor/saves/${victim.id}`, AUTH);
  // 传一个没被任何版本引用的旧文件（模拟中途失败的上传），改成一天前
  const orphan = Buffer.from('orphan-upload');
  eq((await edPut(AUTH, edSha(orphan), orphan)).status, 201);
  await d1.prepare('UPDATE editor_blobs SET created_at = 0 WHERE user_id = ? AND sha256 = ?').bind(testerId, edSha(orphan)).run();
  const del = await fetchJson(`/api/editor/saves/${victim.id}`, { method: 'DELETE', ...AUTH });
  eq(del.status, 200);
  eq((await fetchJson(`/api/editor/saves/${victim.id}`, AUTH)).status, 404, '已删');
  eq(await d1.prepare('SELECT 1 FROM editor_save_meta WHERE save_id = ?').bind(victim.id).first(), null, '显式删除一并移除摘要');
  eq(await r2.head(await edPhysicalKey(testerId, detail.body.save.manifest)), null, '它的清单已回收');
  eq(await r2.head(await edPhysicalKey(testerId, edSha(orphan))), null, '无主旧文件已回收');
  ok(await r2.head(await edPhysicalKey(testerId, edSha(edAudio))), '其他版本还在用的音频保留');
});

await check('编辑器云端：实际分块上传 50 MiB + 1 字节返回 413，不写文件或占用配额', async () => {
  // A Buffer gives Undici a Content-Length. The Worker can then reject it while the
  // loopback client is still sending 50 MiB. Stream an unknown length so the real
  // production handler must read the final byte before it can report the size error.
  const size = 50 * 1024 * 1024 + 1;
  const chunk = Buffer.alloc(64 * 1024, 1);
  const hash = smokeSha('sha256');
  for (let n = 0; n < size; n += chunk.length) hash.update(chunk.subarray(0, Math.min(chunk.length, size - n)));
  const sha = hash.digest('hex');
  let sent = 0;
  const body = new ReadableStream({
    pull(controller) {
      const bytes = chunk.subarray(0, Math.min(chunk.length, size - sent));
      controller.enqueue(bytes);
      sent += bytes.length;
      if (sent === size) controller.close();
    },
  });
  const used = async () => (await d1.prepare('SELECT bytes FROM editor_usage WHERE user_id=?').bind(testerId).first())?.bytes ?? 0;
  const before = await used();
  const response = await mf.dispatchFetch(`${BASE}/api/editor/blobs/${sha}`, {
    method: 'PUT', headers: { ...AUTH.headers, 'Content-Type': 'application/octet-stream' }, body, duplex: 'half',
  });
  eq(response.status, 413);
  eq((await response.json()).error, '单个文件不能超过50MB', '实际正文超过单文件上限');
  eq(sent, size, '发送的真实字节数');
  eq(await used(), before, '拒绝后配额没有增长');
  for (const table of ['editor_blobs', 'editor_blob_reservations', 'editor_blob_objects']) {
    const row = await d1.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id=? AND sha256=?`).bind(testerId, sha).first();
    eq(row.n, 0, `${table} 不留记录`);
  }
  eq((await r2.list({prefix:`editor/${testerId}/objects/${sha}/`, limit:1})).objects.length, 0, 'R2 无上传对象');
  eq(await r2.head(`editor/${testerId}/${sha}`), null, 'R2 无旧版路径对象');
});

await check('安全：编辑器并发上传不同哈希不能一起超过账号剩余容量，失败不残留预留', async () => {
  await d1.prepare("INSERT INTO users(osu_id,username) VALUES(51001,'EditorAtomic')").run();
  const uid = (await d1.prepare('SELECT id FROM users WHERE osu_id=51001').first()).id;
  await d1.prepare("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,datetime('now','+30 days'))")
    .bind(sha256hex('editor-atomic'), uid).run();
  const auth = { headers: { Cookie: 'osl_session=editor-atomic' } };
  // 只把账本剩余量设成 15 字节；触发并发边界不需要创建 100 MiB 对象（默认上限 maxEditorStorageMBPerUser = 100）。
  const baseline = 100 * 1024 * 1024 - 15;
  await d1.prepare('INSERT OR REPLACE INTO editor_usage(user_id,bytes) VALUES(?,?)').bind(uid, baseline).run();
  try {
    const data = [Buffer.from('atomic-a-x'), Buffer.from('atomic-b-x')];
    const rs = await Promise.all(data.map(b => edPut(auth, edSha(b), b)));
    eq(rs.filter(r => r.status === 201).length, 1, '只允许一份 10 字节文件');
    eq(rs.filter(r => r.status === 413).length, 1, '另一并发超额拒绝');
    eq((await d1.prepare('SELECT bytes FROM editor_usage WHERE user_id=?').bind(uid).first()).bytes, baseline + 10, '完成后只有真实成功文件用量');
    eq((await d1.prepare('SELECT COUNT(*) AS n FROM editor_blob_reservations WHERE user_id=?').bind(uid).first()).n, 0, '完成及拒绝均不残留预留');
    eq((await d1.prepare('SELECT COUNT(*) AS n FROM editor_blobs WHERE user_id=?').bind(uid).first()).n, 1);
  } finally {
    // 必须先确认物理对象删除，再清除隔离测试的账本；不能制造已释放但还存储的对象。
    const rows = (await d1.prepare('SELECT object_key FROM editor_blob_objects WHERE user_id=?').bind(uid).all()).results;
    for (const row of rows) { await r2.delete(row.object_key); eq(await r2.head(row.object_key), null); }
    await d1.prepare('DELETE FROM editor_blob_objects WHERE user_id=?').bind(uid).run();
    await d1.prepare('DELETE FROM editor_blobs WHERE user_id=?').bind(uid).run();
    await d1.prepare('DELETE FROM editor_usage WHERE user_id=?').bind(uid).run();
  }
  const control = Buffer.from('atomic-control');
  eq((await edPut(auth, edSha(control), control)).status, 201, '已回收且空账本正常上传');
  const key = await edPhysicalKey(uid, edSha(control));
  await r2.delete(key);
  eq(await r2.head(key), null);
  await d1.prepare('DELETE FROM editor_blob_objects WHERE user_id=?').bind(uid).run();
  await d1.prepare('DELETE FROM editor_blobs WHERE user_id=?').bind(uid).run();
  await d1.prepare('DELETE FROM editor_usage WHERE user_id=?').bind(uid).run();
});

await check('编辑器云端：超过每人容量 → 413（管理员不受限）；用量随上传 / 回收实时更新', async () => {
  const usage = async (uid) => (await d1.prepare('SELECT bytes FROM editor_usage WHERE user_id = ?').bind(uid).first())?.bytes ?? 0;
  const before = await usage(testerId);
  const extra = Buffer.from('quota-probe');
  await d1.prepare('UPDATE editor_usage SET bytes = ? WHERE user_id = ?').bind(100 * 1024 * 1024 - 5, testerId).run();
  eq((await edPut(AUTH, edSha(extra), extra)).status, 413, '超额（默认 100 MB）');
  // 后台调大上限后同一用量即可上传（上限来自设置，不再写死）
  await d1.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('maxEditorStorageMBPerUser', '101')").run();
  const probe2 = Buffer.from('quota-probe-raised');
  eq((await edPut(AUTH, edSha(probe2), probe2)).status, 201, '调大上限后可传');
  const listCap = await fetchJson('/api/editor/saves', AUTH);
  eq(listCap.body.capBytes, 101 * 1024 * 1024, '列表返回的容量跟随设置');
  await d1.prepare("DELETE FROM settings WHERE key = 'maxEditorStorageMBPerUser'").run();
  await d1.prepare('UPDATE editor_usage SET bytes = ? WHERE user_id = ?').bind(before, testerId).run();
  eq((await edPut(AUTH, edSha(extra), extra)).status, 201, '恢复后可传');
  eq(await usage(testerId), before + extra.length, '用量 + 文件大小');
  const adminId2 = (await d1.prepare(`SELECT id FROM users WHERE osu_id = 999`).first()).id;
  await d1.prepare('INSERT OR REPLACE INTO editor_usage (user_id, bytes) VALUES (?, ?)').bind(adminId2, 1024 * 1024 * 1024 * 5).run();
  eq((await edPut(ADMIN, edSha(extra), extra)).status, 201, '管理员不限');
});

// —— 2026-10-09 省额度：登录标记 cookie / 播放计数攒批 / 条件请求 304 / 缓存头 / 建表只跑一次 / 配额缓存 / 热点 SQL 守卫 ——
await check('省额度：登录成功另发非 HttpOnly 的 osl_signed_in=1（与会话同寿命）；登出两个一起清', async () => {
  const cookiesOf = (r) => (r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie') ?? '']);
  const login = await mfMock.dispatchFetch(`${MOCK_BASE}/api/auth/mock?username=Flag&osu_id=791`, { redirect: 'manual' });
  eq(login.status, 302);
  const set = cookiesOf(login);
  const session = set.find((c) => c.startsWith('osl_session='));
  const flag = set.find((c) => c.startsWith('osl_signed_in=1'));
  ok(session && /HttpOnly/.test(session), '会话 cookie HttpOnly');
  ok(flag, '有登录标记');
  ok(!/HttpOnly/.test(flag), '标记非 HttpOnly（前端可读）');
  ok(/SameSite=Lax/.test(flag) && /Max-Age=\d+/.test(flag), '标记 SameSite + 同寿命');
  const token = session.split(';')[0].split('=')[1];
  const out = await mfMock.dispatchFetch(`${MOCK_BASE}/api/auth/logout`, { method: 'POST', headers: { Cookie: `osl_session=${token}` } });
  eq(out.status, 200);
  const cleared = cookiesOf(out);
  ok(cleared.some((c) => c.startsWith('osl_session=;')), '清会话');
  ok(cleared.some((c) => c.startsWith('osl_signed_in=;') && /Max-Age=0/.test(c)), '清标记');
});

await check('同一文件的重复播放记录合并后最多计 10 次', async () => {
  const before = await statOf(testLibId, 'kick.wav', 'plays');
  const play = { libraryId: testLibId, path: 'kick.wav', n: 7 };
  eq((await fetchJson('/api/stats/play', jsonPost({ plays: [play, play] }))).status, 200);
  eq((await statOf(testLibId, 'kick.wav', 'plays')) - before, 10);
});

await check('省额度：播放计数攒批 {plays:[…]} 按 n 累加；不可见 / 不存在的条目跳过不计；单条旧格式语义不变', async () => {
  const before = await statOf(testLibId, 'kick.wav', 'plays');
  const r = await fetchJson(
    '/api/stats/play',
    jsonPost({
      plays: [
        { libraryId: testLibId, path: 'kick.wav', n: 3 },
        { libraryId: testLibId, path: 'no-such.wav', n: 1 },
        { libraryId: secPriv, path: 'p.wav', n: 2 },
      ],
    }),
  );
  eq(r.status, 200);
  eq(r.body.counted, 3, '只计可见且存在的 3 次');
  eq(await statOf(testLibId, 'kick.wav', 'plays'), before + 3, 'plays +3');
  const ghost = await d1.prepare(`SELECT COUNT(*) AS c FROM file_stats WHERE library_id = ? AND path = 'no-such.wav'`).bind(testLibId).first();
  eq(ghost.c, 0, '不写幽灵行');
  eq((await fetchJson('/api/stats/play', jsonPost({ libraryId: testLibId, path: 'kick.wav' }))).status, 200, '单条旧格式 200');
  eq(await statOf(testLibId, 'kick.wav', 'plays'), before + 4, '单条 +1');
  eq((await fetchJson('/api/stats/play', jsonPost({ libraryId: testLibId, path: 'no-such.wav' }))).status, 404, '单条不存在 404');
});

await check('省额度：攒批封顶——超过 30 条 / 单条 n 超过 10 / n 为 0 / 空数组 → 422，不写行', async () => {
  const before = await statOf(testLibId, 'kick.wav', 'plays');
  const many = Array.from({ length: 31 }, (_, i) => ({ libraryId: testLibId, path: `f${i}.wav`, n: 1 }));
  eq((await fetchJson('/api/stats/play', jsonPost({ plays: many }))).status, 422, '31 条');
  eq((await fetchJson('/api/stats/play', jsonPost({ plays: [{ libraryId: testLibId, path: 'kick.wav', n: 11 }] }))).status, 422, 'n=11');
  eq((await fetchJson('/api/stats/play', jsonPost({ plays: [{ libraryId: testLibId, path: 'kick.wav', n: 0 }] }))).status, 422, 'n=0');
  eq((await fetchJson('/api/stats/play', jsonPost({ plays: [] }))).status, 422, '空数组');
  eq(await statOf(testLibId, 'kick.wav', 'plays'), before, '没计数');
});

await check('省额度：旧音效流带 ETag 且不共享缓存；If-None-Match 命中 → 304 无正文；动态媒体禁止共享缓存', async () => {
  const r1 = await mf.dispatchFetch(`${BASE}/sounds/Cursor/cursor-click.wav`);
  eq(r1.status, 200);
  const etag = r1.headers.get('ETag');
  ok(etag, 'ETag');
  ok(!/s-maxage/.test(r1.headers.get('Cache-Control') ?? ''), '旧普通库音频无 s-maxage');
  const r2 = await mf.dispatchFetch(`${BASE}/sounds/Cursor/cursor-click.wav`, { headers: { 'If-None-Match': etag } });
  eq(r2.status, 304, '304');
  eq((await r2.arrayBuffer()).byteLength, 0, '无正文');
  eq(r2.headers.get('Content-Length'), null, '304 不带 Content-Length');
  const r3 = await mf.dispatchFetch(`${BASE}/sounds/Cursor/cursor-click.wav`, { headers: { 'If-None-Match': '"nope"' } });
  eq(r3.status, 200, '不匹配 → 200');
  // 社区库音频：有 ETag / 304，但不进共享缓存（没有 s-maxage）
  const c1 = await mf.dispatchFetch(`${BASE}/community/${testLibId}/kick.wav`);
  eq(c1.status, 200);
  ok(!/s-maxage/.test(c1.headers.get('Cache-Control') ?? ''), '社区库无 s-maxage');
  eq((await mf.dispatchFetch(`${BASE}/community/${testLibId}/kick.wav`, { headers: { 'If-None-Match': c1.headers.get('ETag') } })).status, 304, '社区库 304');
});

await check('省额度：Lasse 旧索引 /api/tree 私有缓存，公开设置 /api/settings 共享缓存；索引 ETag/304', async () => {
  const t1 = await mf.dispatchFetch(`${BASE}/api/tree`);
  eq(t1.status, 200);
  eq(t1.headers.get('Cache-Control'), 'private, no-cache, must-revalidate', '旧索引每次验证权限');
  const etag = t1.headers.get('ETag');
  ok(etag, '索引 ETag');
  eq((await mf.dispatchFetch(`${BASE}/api/tree`, { headers: { 'If-None-Match': etag } })).status, 304, '索引 304');
  const s = await mf.dispatchFetch(`${BASE}/api/settings`);
  eq(s.headers.get('Cache-Control'), 'public, max-age=300, s-maxage=300', '设置 5 分钟');
});

await check('省额度：封面带 ETag 并重验权限；If-None-Match → 304', async () => {
  // 前面的断言可能改过库的可见性 / 封面：先重新传一张，再以库主身份读
  eq((await mf.dispatchFetch(`${BASE}/api/libraries/${testLibId}/cover`, coverForm(pngBytes, 'cover.png'))).status, 200, '重传封面');
  const c = await mf.dispatchFetch(`${BASE}/api/libraries/${testLibId}/cover`, AUTH);
  eq(c.status, 200);
  const etag = c.headers.get('ETag');
  ok(etag, '封面 ETag');
  eq(c.headers.get('Cache-Control'), 'private, no-cache, must-revalidate');
  eq((await mf.dispatchFetch(`${BASE}/api/libraries/${testLibId}/cover`, { headers: { ...AUTH.headers, 'If-None-Match': etag } })).status, 304, '封面 304');
  const original = (await d1.prepare('SELECT visibility FROM libraries WHERE id=?').bind(testLibId).first()).visibility;
  try {
    await d1.prepare("UPDATE libraries SET visibility='private' WHERE id=?").bind(testLibId).run();
    eq((await mf.dispatchFetch(`${BASE}/api/libraries/${testLibId}/cover`, {headers:{'If-None-Match':etag}})).status,404,'失去权限后不返回 304');
  } finally { await d1.prepare('UPDATE libraries SET visibility=? WHERE id=?').bind(original,testLibId).run(); }
});

await check('省额度：自建表只跑一次——schema_meta 记录了版本号', async () => {
  const rows = await d1.prepare('SELECT key, v FROM schema_meta ORDER BY key').all();
  const keys = rows.results.map((r) => r.key);
  for (const k of ['editor', 'file_counts', 'user_storage']) ok(keys.includes(k), `schema_meta 有 ${k}`);
});

await check('省额度：同代次用量缓存 10 分钟内复用；过期现算并回写真实值', async () => {
  const now = Date.now();
  await d1
    .prepare(`INSERT INTO user_storage_cache_v2 (user_id, bytes, computed_at, generation)
      SELECT ?, ?, ?, generation FROM user_storage_generation WHERE user_id = ?
      ON CONFLICT(user_id) DO UPDATE SET bytes = excluded.bytes, computed_at = excluded.computed_at, generation = excluded.generation`)
    .bind(testerId, 3 * 1024 * 1024 * 1024, now, testerId)
    .run();
  const over = await quotaScan(AUTH, 'cache-probe.zip');
  eq(over.status, 413, `新鲜缓存说超限 → 413（got ${over.status}）`);
  await d1.prepare('UPDATE user_storage_cache_v2 SET computed_at = ? WHERE user_id = ?').bind(now - 11 * 60 * 1000, testerId).run();
  const fresh = await quotaScan(AUTH, 'cache-probe2.zip');
  eq(fresh.status, 200, `过期 → 现算 → 200（got ${fresh.status}）`);
  const row = await d1.prepare('SELECT bytes FROM user_storage_cache_v2 WHERE user_id = ?').bind(testerId).first();
  ok(row && row.bytes < 1024 * 1024 * 1024, '回写了真实用量');
});

await check('省额度：热点 SQL 执行计划里没有全表 SCAN（hotQueries.ts 清单）', async () => {
  const { HOT_QUERIES } = await import(pathToFileURL(path.join(SMOKE_DIR, 'hotQueries.mjs')).href);
  ok(HOT_QUERIES.length >= 5, '清单非空');
  for (const q of HOT_QUERIES) {
    const plan = await d1.prepare(`EXPLAIN QUERY PLAN ${q.sql}`).bind(...q.params).all();
    const details = plan.results.map((r) => String(r.detail));
    ok(details.length > 0, `${q.name}：有执行计划`);
    for (const d of details) ok(!/^SCAN\b/.test(d), `${q.name}：全表扫描「${d}」`);
  }
});

// —— 边缘缓存（独立实例：主实例 EDGE_CACHE=off）——
const mfEdge = new Miniflare(
  convertV4MiniflareOptions({
    modules: workerModules(),
    compatibilityDate: '2026-09-20',
    d1Databases: { DB: 'smoke-db-edge' },
    r2Buckets: { SOUNDS: 'smoke-sounds-edge' },
    serviceBindings: { ASSETS: assetsStub },
    bindings: { RATE_LIMITS: 'off' },
  }),
);
const edgeDb = await mfEdge.getD1Database('DB');
const edgeR2 = await mfEdge.getR2Bucket('SOUNDS');
await applyBaseMigration(edgeDb);
await edgeDb.prepare("INSERT INTO library_files (library_id, filename, path, category, format, size) VALUES (1, 'e.wav', '__extra__/e.wav', '', 'wav', ?)").bind(fakeWav('edge').length).run();
await edgeR2.put('extra/e.wav', fakeWav('edge'));
await edgeR2.put('data/tree.json', JSON.stringify({ name: 'Sounds', children: [] }));
await edgeDb.exec(`INSERT INTO users (osu_id, username, role) VALUES (41001, 'EdgeSuper', 'superadmin');`);
{
  const uid = (await edgeDb.prepare(`SELECT id FROM users WHERE osu_id = 41001`).first()).id;
  await edgeDb.prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))`).bind(sha256hex('edge-super'), uid).run();
}
const onEdge = (p, init) => mfEdge.dispatchFetch(BASE + p, init);
const EDGE_SUPER = { headers: { Cookie: 'osl_session=edge-super' } };

await check('省额度：边缘缓存——官方覆盖音效每次重验，设置第二次命中；Lasse 索引不共享缓存', async () => {
  const a1 = await onEdge('/sounds-extra/e.wav');
  eq(a1.status, 200);
  eq(a1.headers.get('X-Edge-Cache'), null);
  const a2 = await onEdge('/sounds-extra/e.wav');
  eq(a2.headers.get('X-Edge-Cache'), null);
  eq(Buffer.from(await a2.arrayBuffer()).equals(fakeWav('edge')), true, '命中内容一致');
  eq((await onEdge('/api/tree')).headers.get('X-Edge-Cache'), null);
  eq((await onEdge('/api/tree')).headers.get('X-Edge-Cache'), null);
  eq((await onEdge('/api/settings')).headers.get('X-Edge-Cache'), 'MISS');
  eq((await onEdge('/api/settings')).headers.get('X-Edge-Cache'), 'HIT');
  const range = await onEdge('/sounds-extra/e.wav', { headers: { Range: 'bytes=0-3' } });
  eq(range.status, 206);
  eq(range.headers.get('X-Edge-Cache'), null, 'Range 不走缓存');
  eq(a1.headers.get('Cache-Control'), 'private, no-cache, must-revalidate');
  await edgeDb.prepare("UPDATE libraries SET status='hidden' WHERE is_system=1").run();
  for (const init of [{}, {method:'HEAD'}, {headers:{Range:'bytes=0-3'}}, {headers:{'If-None-Match':a1.headers.get('ETag')}}]) {
    eq((await onEdge('/sounds-extra/e.wav',init)).status,404,'下架后重新验证');
  }
  await edgeDb.prepare("UPDATE libraries SET status='active' WHERE is_system=1").run();
  await edgeDb.prepare("DELETE FROM library_files WHERE path='__extra__/e.wav' AND library_id IN (SELECT id FROM libraries WHERE is_system=1)").run();
  eq((await onEdge('/sounds-extra/e.wav')).status,404,'R2 残留不构成可访问文件');
  eq((await onEdge('/api/libraries')).headers.get('X-Edge-Cache'), null, '个性化列表不缓存');
});

await check('省额度：管理员改设置后公开设置的边缘缓存清掉（下一次 MISS 且是新值）', async () => {
  const before = await (await onEdge('/api/settings')).json();
  eq(before.commentsEnabled, true);
  const put = await onEdge('/api/admin/settings', { ...jsonPost({ key: 'commentsEnabled', value: '0' }, EDGE_SUPER), method: 'PUT' });
  eq(put.status, 200, `PUT ${put.status}`);
  const after = await onEdge('/api/settings');
  eq(after.headers.get('X-Edge-Cache'), 'MISS', '清掉后 MISS');
  eq((await after.json()).commentsEnabled, false, '新值');
});
await mfEdge.dispose();

// —— 音效库身份修正：旧生产种子与新建全迁移环境分别验证，不复用泛型官方夹具 ——
const mfClass = new Miniflare(
  convertV4MiniflareOptions({
    modules: workerModules(),
    compatibilityDate: '2026-09-20',
    d1Databases: { DB: 'smoke-db-classification' },
    r2Buckets: { SOUNDS: 'smoke-sounds-classification' },
    serviceBindings: { ASSETS: assetsStub },
    // 边缘缓存保持开启，真实验证先公开再隐藏时不会被旧共享缓存抢先返回。
    bindings: { RATE_LIMITS: 'off' },
  }),
);
const classDb = await mfClass.getD1Database('DB');
const classR2 = await mfClass.getR2Bucket('SOUNDS');
await applyBaseMigration(classDb);
const lasseBefore = await classDb.prepare('SELECT id FROM users WHERE osu_id = 896613').first();
const lasseLibBefore = await classDb.prepare('SELECT id FROM libraries WHERE is_system = 1').first();
const classLasseId = lasseLibBefore.id;
await classDb.batch([
  classDb.prepare("INSERT INTO library_files (library_id, filename, path, category, format, size, duration) VALUES (?, 'cursor-click.wav', 'Cursor/cursor-click.wav', 'Cursor', 'wav', ?, 0.1)").bind(classLasseId, clickWav.length),
  classDb.prepare("INSERT INTO library_files (library_id, filename, path, category, format, size, duration) VALUES (?, 'legacy.wav', '__extra__/legacy.wav', 'Legacy', 'wav', ?, 0.2)").bind(classLasseId, hoverWav.length),
  classDb.prepare("INSERT INTO file_tags (library_id, path, tag) VALUES (?, '__extra__/legacy.wav', 'preserved-overlay')").bind(classLasseId),
  classDb.prepare("INSERT INTO file_stats (library_id, path, plays, downloads) VALUES (?, '__extra__/legacy.wav', 7, 3)").bind(classLasseId),
  classDb.prepare("INSERT INTO file_stats (library_id, path, plays, downloads) VALUES (?, 'Cursor/cursor-click.wav', 4, 2)").bind(classLasseId),
  classDb.prepare("INSERT INTO favorites (user_id, target_type, target_id, created_at) VALUES (?, 'file', ?, '2026-10-01 12:00:00')").bind(lasseBefore.id, `${classLasseId}:__extra__/legacy.wav`),
  classDb.prepare("INSERT INTO favorites (user_id, target_type, target_id) VALUES (?, 'file', ?)").bind(lasseBefore.id, `${classLasseId}:Cursor/cursor-click.wav`),
  classDb.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))").bind(sha256hex('class-owner'), lasseBefore.id),
  classDb.prepare("INSERT INTO users (osu_id, username, role) VALUES (71001, 'ClassSuper', 'superadmin')"),
]);
const classSuperId = (await classDb.prepare('SELECT id FROM users WHERE osu_id = 71001').first()).id;
await classDb.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))").bind(sha256hex('class-super'), classSuperId).run();
await classR2.put('sounds/Cursor/cursor-click.wav', clickWav);
await classR2.put('sounds/unindexed.wav', realWav(0.1));
await classR2.put('extra/legacy.wav', hoverWav);
await classR2.put('data/audio.json', JSON.stringify({ sounds: [{ path: 'Cursor/cursor-click.wav', name: 'cursor-click', category: 'Cursor', format: 'wav', size: clickWav.length, duration: 0.1 }] }));
await classR2.put('data/tree.json', JSON.stringify({ name: 'Sounds', children: [{ name: 'Cursor', children: [] }] }));
const CLASS_OWNER = { headers: { Cookie: 'osl_session=class-owner' } };
const CLASS_SUPER = { headers: { Cookie: 'osl_session=class-super' } };
const classFetch = (p, init) => mfClass.dispatchFetch(BASE + p, init);
const classJson = (p, init) => fetchJsonOn(mfClass, p, init);
let classOfficialId = null;

await check('分类：旧 Lasse 库同 ID 改普通用户库；stable 才是官方，旧覆盖文件及标签统计迁入', async () => {
  const listed = await classJson('/api/libraries');
  eq(listed.status, 200);
  const lasse = listed.body.libraries.find((l) => l.id === classLasseId);
  ok(lasse, '旧库同 ID 保留');
  eq(lasse.is_system, 0);
  eq(lasse.owner_osu_id, 896613);
  eq(lasse.sound_storage, 'sounds');
  ok(lasse.library_name.includes('Lasse') && !lasse.library_name.includes('官方'), 'Lasse 库名修正');
  const official = listed.body.libraries.filter((l) => l.is_system);
  eq(official.length, 1, '仅一个官方库');
  classOfficialId = official[0].id;
  ok(classOfficialId !== classLasseId, '新官方库不占旧 ID');
  eq(official[0].owner_username, 'osu!');
  eq(official[0].owner_osu_id, null, '官方不冒用 osu! 玩家账号');
  eq(official[0].library_name, 'osu!音效库');
  eq(listed.body.libraries[0].id, classOfficialId, '官方排在前面');
  const detail = await classJson(`/api/libraries/${classOfficialId}`);
  eq(detail.body.files.filter((f) => f.path.startsWith('__stable__/')).length, 45);
  eq(detail.body.files.length, 46, '45 stable + 1 旧官方覆盖');
  eq(detail.body.files.find((f) => f.path === '__extra__/legacy.wav').tags[0], 'preserved-overlay');
  const stats = await classDb.prepare("SELECT plays, downloads FROM file_stats WHERE library_id = ? AND path = '__extra__/legacy.wav'").bind(classOfficialId).first();
  eq(stats.plays, 7);
  eq(stats.downloads, 3);
  const favorites = (await classJson('/api/favorites/mine', CLASS_OWNER)).body.file;
  const overlayFavorite = favorites.find((f) => f.path === '__extra__/legacy.wav');
  eq(overlayFavorite.libraryId, classOfficialId, '旧覆盖音效收藏迁到新官方库');
  eq(overlayFavorite.target_id, `${classOfficialId}:__extra__/legacy.wav`);
  eq(overlayFavorite.created_at, '2026-10-01 12:00:00', '保留收藏时间');
  eq(overlayFavorite.libraryName, 'osu!音效库');
  eq(favorites.find((f) => f.path === 'Cursor/cursor-click.wav').libraryId, classLasseId, '普通 Lasse 文件收藏保持旧 ID');
  eq((await classJson('/api/users/896613')).body.user.is_system_user, false);
  const legacyDetail = await classJson(`/api/libraries/${classLasseId}`);
  eq(legacyDetail.body.files.length, 1, '旧库仅保留 Lasse 文件');
  eq((await classDb.prepare("SELECT v FROM schema_meta WHERE key = 'library-classification'").first()).v, 3, '包含 stable 元数据和官方头像迁移');
  await classJson('/api/libraries');
  eq((await classDb.prepare('SELECT COUNT(*) AS n FROM libraries WHERE is_system = 1').first()).n, 1, '再次请求不重复建官方库');
  eq((await classDb.prepare("SELECT COUNT(*) AS n FROM library_files WHERE library_id = ? AND path LIKE '__stable__/%'").bind(classOfficialId).first()).n, 45, '再次请求不重复插文件');
});

await check('分类：Lasse 搜索结果是普通库，stable 搜索结果是官方库；Lasse 主页保留库归属', async () => {
  const oldHit = await classJson('/api/search?q=cursor');
  eq(oldHit.body.files.length, 1);
  eq(oldHit.body.files[0].official, false);
  eq(oldHit.body.files[0].libraryId, classLasseId);
  const stableHit = await classJson('/api/search?q=hitnormal');
  ok(stableHit.body.files.some((f) => f.official && f.path === '__stable__/normal/hitnormal.wav'), 'stable 进入真实官方检索');
  const profile = await classJson('/api/users/896613');
  eq(profile.body.libraries.length, 1);
  eq(profile.body.libraries[0].id, classLasseId);
  eq(profile.body.libraries[0].is_system, 0);
});

await check('分类：Lasse 旧 /sounds URL 与社区 URL 字节一致、HEAD/下载/zip 可用，残留未登记音频不可读', async () => {
  for (const p of ['/sounds/Cursor/cursor-click.wav', `/community/${classLasseId}/Cursor/cursor-click.wav`]) {
    const r = await classFetch(p);
    eq(r.status, 200, p);
    eq(r.headers.get('X-Edge-Cache'), null, '普通库音频不进共享缓存');
    ok(Buffer.from(await r.arrayBuffer()).equals(clickWav), `${p} 原音频`);
  }
  const head = await classFetch(`/community/${classLasseId}/Cursor/cursor-click.wav`, { method: 'HEAD' });
  eq(head.status, 200);
  eq((await head.arrayBuffer()).byteLength, 0);
  for (const p of ['/api/download?path=Cursor%2Fcursor-click.wav', `/api/libraries/${classLasseId}/file/download?path=Cursor%2Fcursor-click.wav`]) {
    const r = await classFetch(p);
    eq(r.status, 200, p);
    ok((r.headers.get('Content-Disposition') ?? '').includes('attachment'), '附件下载');
  }
  const stats = await classDb.prepare("SELECT downloads FROM file_stats WHERE library_id = ? AND path = 'Cursor/cursor-click.wav'").bind(classLasseId).first();
  eq(stats.downloads, 4, '保留旧计数，两个下载均计给 Lasse');
  const zip = await classFetch(`/api/libraries/${classLasseId}/download.zip`);
  eq(zip.status, 200);
  const zipped = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  eq(Object.keys(zipped).join(','), 'Cursor/cursor-click.wav', '只打包此库已登记音效');
  ok(Buffer.from(zipped['Cursor/cursor-click.wav']).equals(clickWav), 'zip 原始字节');
  for (const p of ['/sounds/unindexed.wav', `/community/${classLasseId}/unindexed.wav`, '/api/download?path=unindexed.wav', `/api/libraries/${classLasseId}/file/download?path=unindexed.wav`]) {
    eq((await classFetch(p)).status, 404, `${p} 拒绝未登记文件`);
  }
});

await check('分类：stable 从 ASSETS 试听及计数下载，仍保留官方编辑/删除保护', async () => {
  ok(classOfficialId, '分类成功');
  const r = await classFetch(`/community/${classOfficialId}/__stable__/normal/hitnormal.wav`);
  eq(r.status, 200);
  const expected = readFileSync(path.join(PROJECT_ROOT, 'public/samples/official/v2/normal/hitnormal.wav'));
  ok(Buffer.from(await r.arrayBuffer()).equals(expected), 'stable 原始字节');
  const downloaded = await classFetch('/api/download?path=__stable__%2Fnormal%2Fhitnormal.wav');
  eq(downloaded.status, 200);
  ok((downloaded.headers.get('Content-Disposition') ?? '').includes('attachment'), 'stable 附件下载');
  eq((await classDb.prepare("SELECT downloads FROM file_stats WHERE library_id = ? AND path = '__stable__/normal/hitnormal.wav'").bind(classOfficialId).first()).downloads, 1);
  eq((await classJson(`/api/libraries/${classOfficialId}`, jsonPost({ name: 'wrong' }, { ...CLASS_SUPER, method: 'PATCH' }))).status, 403);
  eq((await classJson(`/api/libraries/${classOfficialId}`, { ...CLASS_SUPER, method: 'DELETE' })).status, 403);
});

await check('分类：Lasse 转私有／下架／待审后旧音频与旧索引均受门禁，公开时曾缓存也不能绕过', async () => {
  const legacyPaths = ['/sounds/Cursor/cursor-click.wav', '/api/sounds', '/api/tree'];
  for (const p of legacyPaths) {
    const primed = await classFetch(p);
    eq(primed.status, 200, `先公开 ${p}`);
    eq(primed.headers.get('X-Edge-Cache'), null, `${p} 无共享缓存`);
  }
  for (const patch of ["visibility = 'private'", "status = 'hidden'", "verification_status = 'pending'"]) {
    await classDb.prepare(`UPDATE libraries SET visibility = 'public', status = 'visible', verification_status = 'verified', ${patch} WHERE id = ?`).bind(classLasseId).run();
    try {
      for (const p of [...legacyPaths, `/community/${classLasseId}/Cursor/cursor-click.wav`, '/api/download?path=Cursor%2Fcursor-click.wav', `/api/libraries/${classLasseId}/file/download?path=Cursor%2Fcursor-click.wav`, `/api/libraries/${classLasseId}/download.zip`]) {
        eq((await classFetch(p)).status, 404, `${patch} 匿名 ${p}`);
        eq((await classFetch(p, CLASS_OWNER)).status, 200, `${patch} 库主 ${p}`);
      }
    } finally {
      await classDb.prepare("UPDATE libraries SET visibility = 'public', status = 'visible', verification_status = 'verified' WHERE id = ?").bind(classLasseId).run();
    }
  }
});

await check('分类：Lasse 普通版本上传不能借 __extra__ 目录覆盖官方音效，失败前原内容不变', async () => {
  const before = (await classJson(`/api/libraries/${classLasseId}`)).body.library;
  const scan = await classJson('/api/uploads/scan', fileForm('file', 'reserved-extra.zip', zipSync({ '__extra__/legacy.wav': realWav(0.1) }), CLASS_OWNER.headers));
  eq(scan.status, 200);
  const publish = await classJson(`/api/libraries/${classLasseId}/versions`, jsonPost({ version: '1.1', uploadId: scan.body.uploadId }, CLASS_OWNER));
  eq(publish.status, 422, `保留目录拒绝 ${JSON.stringify(publish.body)}`);
  await cancelScanned(scan.body.uploadId, CLASS_OWNER, mfClass);
  eq((await classJson(`/api/libraries/${classLasseId}`)).body.library.version, before.version, '失败不发版');
  ok(Buffer.from(await (await classR2.get('extra/legacy.wav')).arrayBuffer()).equals(hoverWav), '新官方覆盖文件不变');
  ok(Buffer.from(await (await classFetch('/sounds/Cursor/cursor-click.wav')).arrayBuffer()).equals(clickWav), 'Lasse 原文件不变');
});

await check('分类：Lasse 配额同时计 sounds 旧 live 与 community 版本快照，超限会拒绝扫描', async () => {
  await classR2.put('sounds/quota-live.bin', Buffer.alloc(512 * 1024));
  await classR2.put(`community/${classLasseId}/versions/9.9/quota-snapshot.bin`, Buffer.alloc(512 * 1024));
  await classDb.prepare("INSERT INTO settings (key, value) VALUES ('maxStorageMBPerUser', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
  await classDb.prepare('DELETE FROM user_storage_cache_v2 WHERE user_id = ?').bind(lasseBefore.id).run();
  try {
    const scan = await classJson('/api/uploads/scan', fileForm('file', 'quota-over.zip', zipSync({ 'n.wav': realWav(0.1) }), CLASS_OWNER.headers));
    eq(scan.status, 413, `sounds + 快照合计超限 ${JSON.stringify(scan.body)}`);
    const cached = await classDb.prepare('SELECT bytes FROM user_storage_cache_v2 WHERE user_id = ?').bind(lasseBefore.id).first();
    ok(cached.bytes > 1024 * 1024, '缓存记录两种物理存储的总用量');
  } finally {
    await classR2.delete('sounds/quota-live.bin');
    await classR2.delete(`community/${classLasseId}/versions/9.9/quota-snapshot.bin`);
    await classDb.prepare("DELETE FROM settings WHERE key = 'maxStorageMBPerUser'").run();
    await classDb.prepare('DELETE FROM user_storage_cache_v2 WHERE user_id = ?').bind(lasseBefore.id).run();
  }
});

await check('分类：Lasse 普通库主能 PATCH、发布替换版本及恢复；重建索引不混入历史或 stable', async () => {
  const patch = await classJson(`/api/libraries/${classLasseId}`, jsonPost({ name: 'Lasse 自传音效' }, { ...CLASS_OWNER, method: 'PATCH' }));
  eq(patch.status, 200);
  eq(patch.body.library.library_name, 'Lasse 自传音效');
  const nextWav = realWav(0.2);
  const scan = await classJson('/api/uploads/scan', fileForm('file', 'lasse-next.zip', zipSync({ 'New/hat.wav': nextWav }), CLASS_OWNER.headers));
  eq(scan.status, 200, `scan ${JSON.stringify(scan.body)}`);
  const published = await classJson(`/api/libraries/${classLasseId}/versions`, jsonPost({ version: '1.1', uploadId: scan.body.uploadId }, CLASS_OWNER));
  eq(published.status, 200, `发布 ${JSON.stringify(published.body)}`);
  eq(published.body.library.is_system, 0);
  eq(published.body.pending, false, '普通原创库直接发布');
  ok(await classR2.head(liveFileKey(published.body.library, 'New/hat.wav')), '新版本跟随 active_prefix 存储');
  for (const p of ['/sounds/New/hat.wav', `/community/${classLasseId}/New/hat.wav`]) {
    const r = await classFetch(p);
    eq(r.status, 200, p);
    ok(Buffer.from(await r.arrayBuffer()).equals(nextWav), '新版本字节');
  }
  eq((await classFetch('/sounds/Cursor/cursor-click.wav')).status, 404, '替换后旧 live 不再公开');
  const restored = await classJson(`/api/libraries/${classLasseId}/versions/1.0/restore`, jsonPost({}, CLASS_OWNER));
  eq(restored.status, 200, `恢复 ${JSON.stringify(restored.body)}`);
  eq(restored.body.pending, false);
  const restoredAudio = await classFetch('/sounds/Cursor/cursor-click.wav');
  eq(restoredAudio.status, 200);
  ok(Buffer.from(await restoredAudio.arrayBuffer()).equals(clickWav), '原版本精确恢复');
  const reindex = await classJson('/api/admin/reindex', { ...CLASS_SUPER, method: 'POST' });
  eq(reindex.status, 200);
  const oldFiles = (await classJson(`/api/libraries/${classLasseId}`)).body.files;
  ok(oldFiles.some((f) => f.path === 'Cursor/cursor-click.wav'), '重建同步 Lasse live');
  ok(oldFiles.every((f) => !f.path.startsWith('versions/') && !f.path.startsWith('__stable__/')), '重建不混入历史／stable');
  const official = (await classJson(`/api/libraries/${classOfficialId}`)).body.files;
  eq(official.filter((f) => f.path.startsWith('__stable__/')).length, 45, '重建不替换 stable 清单');
  ok(official.some((f) => f.path === '__extra__/legacy.wav'), '旧覆盖保留');
});
await mfClass.dispose();

const mfFresh = new Miniflare(
  convertV4MiniflareOptions({
    modules: workerModules(),
    compatibilityDate: '2026-09-20',
    d1Databases: { DB: 'smoke-db-classification-fresh' },
    r2Buckets: { SOUNDS: 'smoke-sounds-classification-fresh' },
    serviceBindings: { ASSETS: assetsStub },
    bindings: { RATE_LIMITS: 'off', EDGE_CACHE: 'off' },
  }),
);
await check('分类：全量 SQL 迁移的新环境与运行时修复一致，官方 45 条且 Lasse 为普通库', async () => {
  const freshDb = await mfFresh.getD1Database('DB');
  await applyAllMigrations(freshDb);
  const list = await fetchJsonOn(mfFresh, '/api/libraries');
  eq(list.status, 200);
  const official = list.body.libraries.filter((l) => l.is_system);
  eq(official.length, 1);
  eq(official[0].owner_username, 'osu!');
  eq(official[0].file_count, 45);
  const lasse = list.body.libraries.find((l) => l.owner_osu_id === 896613);
  ok(lasse, '新环境保留 Lasse 库');
  eq(lasse.is_system, 0);
  eq(lasse.sound_storage, 'sounds');
  eq((await freshDb.prepare('SELECT is_system_user FROM users WHERE osu_id = 896613').first()).is_system_user, 0);
});
await mfFresh.dispose();

await check('云端历史：真实workerd文件／版本游标分页、620版完整读取、当前文件独立核对与账号隔离', async () => {
  const prefix = 'pagination_smoke_';
  const statements = [];
  for (let file = 0; file < 31; file++) for (let version = 0; version < 20; version++) {
    statements.push(d1.prepare('INSERT INTO editor_saves(id,user_id,file_key,name,manifest,blobs,size,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(),testerId,`${prefix}${file}`,'分页夹具','f'.repeat(64),'[]',1,1000));
  }
  try {
    for (let i = 0; i < statements.length; i += 50) await d1.batch(statements.slice(i,i+50));
    const files = await fetchJson(`/api/editor/saves?files=1&currentFileKey=${prefix}0`,AUTH);
    eq(files.status,200);eq(files.body.saves.length,25);eq(files.body.currentFile.fileKey,`${prefix}0`,'当前文件不依赖第一页');
    ok(files.body.saves.filter(s=>s.fileKey.startsWith(prefix)).every(s=>s.versionCount===20),'文件页有准确版本数');
    const ids=[];let cursor=null;
    do {
      const page=await fetchJson(`/api/editor/saves${cursor?`?cursor=${encodeURIComponent(cursor)}`:''}`,AUTH);
      eq(page.status,200);ids.push(...page.body.saves.filter(s=>s.fileKey.startsWith(prefix)).map(s=>s.id));cursor=page.body.nextCursor;
    } while(cursor);
    eq(ids.length,620);eq(new Set(ids).size,620,'无重复无遗漏');
    const first=await fetchJson(`/api/editor/saves?fileKey=${prefix}0`,AUTH);eq(first.body.saves.length,10);
    const second=await fetchJson(`/api/editor/saves?fileKey=${prefix}0&cursor=${encodeURIComponent(first.body.nextCursor)}`,AUTH);
    eq(second.body.saves.length,10);eq(second.body.nextCursor,null);
    eq((await fetchJson(`/api/editor/saves?fileKey=${prefix}0`,OTHER)).body.saves.length,0);
    eq((await fetchJson('/api/editor/saves?cursor=bad',AUTH)).status,400);
  } finally { await d1.prepare('DELETE FROM editor_saves WHERE user_id=? AND file_key LIKE ?').bind(testerId,`${prefix}%`).run(); }
});

await check('更新日志：独立页面与登录返回路径，附带外站参数不能绕过白名单', async () => {
  const cookiesOf = response => response.headers.get('set-cookie') ?? '';
  const page = await mf.dispatchFetch(BASE + '/changelog'); eq(page.status,200);ok((await page.text()).includes('spa-index'));
  const login = await mf.dispatchFetch(BASE + '/api/auth/osu?next=%2Fchangelog',{redirect:'manual'});
  eq(login.status,302);ok(cookiesOf(login).includes('osu_oauth_next=/changelog;'));
  const invalid = await mf.dispatchFetch(BASE + '/api/auth/osu?next=' + encodeURIComponent('/changelog?next=https://evil.example'),{redirect:'manual'});
  ok(cookiesOf(invalid).includes('osu_oauth_next=;'));
});

await runDesktopAuthSmoke({ check, fetchJson, jsonPost, d1, origin: BASE, AUTH, OTHER, BANNED, testerId, otherId, eq, ok });

// ── 7. 汇总 ──────────────────────────────────────────────────────────────────
console.log(`\n结果：${pass} 通过，${failures.length} 失败`);
if (failures.length) {
  console.log('失败项：\n - ' + failures.join('\n - '));
  process.exit(1);
}
await mf.dispose();
await mfMock.dispose();
await mfProbe.dispose();
console.log('smoke 全部通过 ✔');
process.exit(0);
