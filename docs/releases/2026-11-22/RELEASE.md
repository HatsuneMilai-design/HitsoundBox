# 全站审计修复、性能优化与 D1 索引加固发布

2026-11-22 11:17:22（北京时间，UTC `2026-11-22T03:17:22.172Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `9f694837-90bd-470e-b411-05f4a4575415`，100% 流量已接管（覆盖 2026-11-21 12:45:28 的 `df7e2883-ac63-422e-97a7-2c6a6200cb58`）。

## 发布范围与基线
- 基于 2026-11-21 线上正式发布目录（含编辑器出界高亮弹窗、自定义皮肤滑条折返/尾优先级修复与桌面客户端登录，不含已撤回的「在 osu! 里打开」功能）构建发布，保留既有共享引用后端、域名、OAuth 与 `*/15 * * * *` 定时触发器。
- **P0 安全与可靠性修复**：修复 `parseIdList("")` 误解析为 `[0]` 与 mock 缺省 `osu_id` 为 `0` 的越权隐患；修复工坊离开守卫返回值取反；修复 IndexedDB `versionchange` / `blocking` / `terminated` 后句柄未重置；收紧编辑器账号并发锁租约至 2 分钟、外部 osu! 请求移出写锁并补齐分享与导出封禁拦截，Worker 顶层对 4xx 业务锁错误返回对应状态码而非 500。
- **前端、工坊、管理后台与 PWA 修复**：仅持久化不可变 `/samples/` 峰值到 IDB、社区/私密库峰值改走会话内存 LRU 并随缓存失效清理；修复 `__extra__/` 全局搜索链接、Safari UTC 时间解析、管理后台文件替换/取消弹窗/备份恢复缓存清理、上传取消信号、桌面登录 401 重登、工坊轨道防误触与撤销栈跳过失效项，以及 Service Worker 导航 `text/html` 校验与异步写缓存保护。
- **编辑器生命周期与 60fps 优化**：消除卸载时的 Blob URL、音频节点、总线 `WeakRef` 与皮肤离屏画布泄漏；修复自动保存 `audioRef` 竞态并串行化本机暂存；修复跨屏 DPR 漂移、空闲重排、O(N²) 物件删除、每帧 Kiai 排序与折返变暗画布重建；完善 `.osu` 休息段排序与引号逗号分段解析。
- **云端 Worker 与数据库索引加固**：抽离纯 TS `tarReader.ts` 按 UTF-8 字节偏移解析 PAX 扩展头；转义 OAuth `next` Cookie 的 `%` 避免二次解码；加固备份解压字节累计校验、举报评论可见性、COW 重命名孤儿清理、非数字 ID 拦截、中继超时与定时清理过期 `sessions`。
- **远程 D1 索引迁移**：已对线上 `osl-db` 执行幂等迁移 `cloud/migrations/0017_perf_indexes.sql`（12 条 `CREATE INDEX IF NOT EXISTS`，9.29ms 完成，书签 `0000135a-00000102-0000512b-353c9678709ba892f0852c82492676d6`），并通过只读查询确认 12 个索引全部就位。
- **包体积与版本更新**：移除未使用的 `wavesurfer.js`，按需懒加载 `LibraryDetailDialog` 与 `EditorTransferGate`（首页入口 JS 由 `431.22 kB` 降至 `409.46 kB`）；PWA 缓存版本由 `osl-pwa-v25` 升至 `osl-pwa-v26`；公开更新日志新增第 255 条 `full-stack-stability-and-performance`。

## 验证结果
- 完整测试：`vitest run` 336 套 / 4,495 项全部通过；`cloud/npm run smoke` 真实 Miniflare/workerd 210 / 210 全部通过。
- 静态检查与构建：`eslint src tests scripts`（0 错误 0 警告）、`tsc -b`、`cloud/tsc --noEmit`、Vite 生产构建（4,019 正式静态资源 / 4,065 产物隔离检查通过）、`cloud/scripts/build.mjs` 与 `wrangler deploy --dry-run` 全部通过。
- Worker 构建入口 `dist-out/worker.mjs` SHA-256 为 `03175E70B89FD43CB33605BB05E8FCBCDCEE9E97A3303B907F1D391634B2FD56`。
- 线上只读核验 18 / 18 全部通过：`index.html`、`sw.js`（`osl-pwa-v26`）、`index-Dz9SWviq.js`、`index-B4JAAklW.css`、`EditorView-CuupwEPw.js`、`EditorView-rfdaTR0e.css`、`WorkshopPage-CP50P_S_.js`、`ChangelogPage-BMJAp1Vq.js`、`DesktopLoginPage-WPYLuSCx.js`、`LibraryDetailDialog-pu3bA-BX.js`、`EditorTransferGate-BgC6zJib.js` 全部返回 `200` 且 SHA-256 与本机 `dist` 逐字节一致；`/api/health` 返回 `200 {"ok":true}` 并带 HSTS，`/api/libraries` 返回 `200`，匿名 `/api/editor/skins` 返回 `401`，`/desktop-login` 返回 `200`，`/api/libraries/abc` 返回 `404`，`/api/auth/osu?next=/?q=a%26b%3Dc` 返回 `302` 且 `osu_oauth_next` 正确转义 `%`。未写入任何生产业务数据。

## 回退版本
- 兼容回退 Worker 为 `df7e2883-ac63-422e-97a7-2c6a6200cb58`（2026-11-21 编辑器物件超出屏幕高亮与跳转提示发布，兼容本次新增的 12 个纯读性能索引）。

---

# 2026-11-22 热修：消除 Cloudflare Workers 跨请求 Promise 缓存导致的间歇 500

2026-11-22 17:59:05（北京时间，UTC `2026-11-22T09:59:05Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `33ffa5c2-c4ae-4f97-945d-d41efae9fa52`，100% 流量已接管（覆盖 2026-11-22 11:17:22 的 `9f694837-90bd-470e-b411-05f4a4575415`）。本次为纯后端热修，前端 `dist`（4,065 文件、PWA v26）与 D1 表结构无变更。

## 故障根因与修复范围
- **线上根因**：`wrangler tail` 捕获线上 `/api/libraries` 500 堆栈落在 `await ensureRevisionSchema(env.DB)`，报错为 `Error: This promise was created by a request that has since ended, so it can never settle. With the handle_cross_request_promise_resolution compatibility flag...`。模块级 `WeakMap<D1Database, Promise<void>>` 缓存在途 `Promise`；当请求中途断连/取消时运行时丢弃结算导致 `.catch()` 不执行，死 `Promise` 滞留缓存并使该 Worker isolate 永久返回 500。
- **全量修复（17 个后端文件）**：
  - Schema 初始化守卫（`schemaOnce.ts`、`libraryRevisions.ts`、`libraryClassification.ts`、`db.ts`、`rateLimit.ts`、`soundContentBackfill.ts`）改为仅在成功后写入 `WeakSet<D1Database>` / `WeakMap<D1Database, Set<string>>` 纯完成标记，并优先 `SELECT` `schema_meta` 避免热库冷启动冗余 DDL 写。
  - TTL / 结果缓存（`editorBookmarks.ts`、`editorDiscussionVisibility.ts`、`beatmapInfo.ts`、`profileBeatmaps.ts`、`officialBeatmapSearch.ts`、`adminOps.ts`）改为只缓存已解析纯值与带租约自愈的并发槽位，移除跨请求 `Promise` / `Flight` 复用。
  - 在途去重 / 串行状态（`search.ts`、`sharedSoundStorage.ts`、`tmpCleanup.ts`、`quota.ts`、`archiveReader.ts`）移除跨请求 `Promise` 等待（`sharedSoundStorage.ts` 改为每请求 wrapper 内局部去重；`tmpCleanup.ts` / `archiveReader.ts` 改用自愈租约；`quota.ts` 靠 `revision`/`dirty` 标记与 D1 `generation` CAS）。
- **回归防护**：新增 `tests/cloud/crossRequestPromiseIsolation.test.ts`（含 `cloud/src` 静态防回退扫描 + 首请求永不 settle 防中毒动态回归）。

## 验证结果
- 完整测试：`vitest run` 337 套 / 4,503 项全部通过；`cloud/npm run smoke` 真实 Miniflare/workerd 210 / 210 全部通过；真实 `workerd`（`compatibilityDate: '2026-09-20'`）冷启动中止 + 并发请求全 200。
- 静态检查与构建：`eslint src tests scripts`（0 错误 0 警告）、`tsc -b`、`cloud/tsc --noEmit`、`cloud/scripts/build.mjs` 与 `wrangler deploy --dry-run` 全部通过。
- Worker 构建入口 `dist-out/worker.mjs` SHA-256 为 `33D89648B4E4C80827521E1898FB39E2E1749E4728B66959E9A1D7DB189B55B1`。
- 线上只读核验全部通过：`/api/health`、`/api/settings`、`/api/me`、`/api/libraries`、`/api/recommendations`、`/api/search?q=kick` 返回 `200`，`/api/libraries/abc` 返回 `404`，`/api/editor/skins` 返回 `401`；3 轮并发突发（18 次请求）与客户端中途断连后连续 12 次复测全部 `200`、0 次 `500`。

## 回退版本
- 兼容回退 Worker 为 `9f694837-90bd-470e-b411-05f4a4575415`（2026-11-22 11:17:22 版本）。
