# MIGRATION.md — 从本地 Express 版迁移到 Cloudflare（阶段 3 交付）

一次性搬迁 runbook。全程约 30–60 分钟（取决于网络与文件数）。

## 迁移文件约定（2026-10-23）

- `cloud/migrations/` 为归档／新环境使用；现存生产由 Worker 运行时幂等建表／补列，**不要在已运行过运行时的生产库重跑全部迁移**。
- `0006_library_classification.sql` 含无条件 `ALTER TABLE`，只适用于尚未补列的旧环境；生产已由 `repairLibraryClassification` 补列后不要重复执行。
- `0012_editor_transfers.sql` 与 `0012_workshop_projects.sql` 是历史同号文件，按文件名字典序执行且均为 `CREATE ... IF NOT EXISTS`；后续新迁移请使用更大的唯一前缀，避免新建环境歧义。

## 核对旧快照与验收本轮变更

### 音效搜索索引与整库下载

在现有 D1 环境单独应用 `cloud/migrations/0031_sound_search_trigrams.sql`，在新环境随迁移链执行。迁移会为现有文件和文件标签回填 FTS5 索引，并用触发器跟踪后续增删改。未应用迁移时搜索保留原有子串查询。运行中的 Worker 最迟在一分钟后发现新索引。

部署主 Worker 时保留生产和本地配置中的 `LIBRARY_ZIP_PARTS` Durable Object 绑定及 `v3` 类迁移。独立预发布环境也应绑定该环境自己的 `LibraryZipPartDO`。没有绑定的旧环境继续逐文件生成 ZIP。新绑定每次处理最多 100 个文件、4 MiB，单个更大文件仍流式读取。只有不可变版本会在边缘节点复用完整归档，每次下载先验证当前权限、登记清单和对象版本。维护专用 Worker 不提供下载路由。

同一绑定也为大音效库详情核对分散在多个库的原始音效来源，每批最多 100 个对象。旧环境直接查询 R2。未能核实的来源不显示，用户仍能浏览其有权访问的文件。边缘缓存读取超时或缓存写入持续落后时，下载继续，后续访问可重新填充归档。

从仓库根目录运行 `node web/cloud/scripts/verify-library-read-scale.mjs 97` 或将参数换成 `283`，可在本地 workerd 核对约 97 或 283 MiB 的冷、暖 ZIP 及断线行为。`public-shapes` 从仓库归档的公开库中提取大小和格式，选取合计不超过 285 MiB 的文件，使用合成名称和字节，逐文件校验两份归档的 SHA-256。脚本也检查取消后的缓存和超过 300 MiB 的响应。三种模式均不使用生产凭据。运行 `node web/cloud/scripts/verify-library-search-scale.mjs` 可在 5 万行 SQLite 音效清单上对照子串搜索与当前查询，输出预热后五次耗时的中位数并核对结果顺序。

- 对已停止写入的 D1 SQLite 副本运行 `python -B web/cloud/scripts/audit-legacy-snapshots.py <副本路径>`。从仓库根目录执行。脚本只输出汇总，不修改副本。退出码 1 表示有不完整明细或未知大小，2 表示有副本不能安全核对。即使返回 0，也只证明这些副本中的声明与数据库明细相符。实际恢复还要核对对象存储中的每个文件；单有 R2 目录不足以证明原清单完整。
- 在已有部署上逐份核对 0023 至 0027 的迁移。0025 会合并等价的数字收藏 ID，保留有谱面快照的记录。先在独立副本核对重复数量和被保留的快照，再应用必要的迁移。无需重跑旧迁移。
- 上线媒体权限变更时，清理旧 CDN 配置可能缓存的动态音频、下载及封面。此前已下载到设备的字节无法远程撤回。
- 分页回归用 `npm --prefix web test -- --run tests/cloud/detailPagination.test.ts`。本地备份往返用 `node web/cloud/scripts/verify-backup-scale.mjs`。分页测试使用合成评论和投稿。备份测试另外取仓库中已归档的公开音效库样本，仅保留 2,442 项文件的大小、格式和字段长度，使用替代身份及名称。复核当期生产活动、队列和完整备份分布时，应另取有授权的脱敏副本或分布统计，并记录每个活动的评论和投稿数、队列历史数、用户行大小与整库导出大小；无需生产凭据。

### 按当前生产分布复测

从仓库根目录用 Node 24 运行 `node web/cloud/scripts/collect-backup-scale.mjs <profile.json>`。它需要生产 D1 只读权限，只导出行数、分组和字节分布。再运行 `node web/cloud/scripts/verify-production-scale.mjs <profile.json> <report.json>`，在隔离 workerd 中按该分布验证导出、恢复与分页。将两个 JSON 保存在报告目录。网页管理员备份覆盖 `BACKUP_TABLES` 中的表，Mod Queue 单独验证分页。报告中的进程峰值包含本地存储模拟器，不能用作线上单个 Worker 的内存峰值。

旧库首次发布时写入的完整 `library_versions.file_changes` 数组可以与 `versions/<version>/` 的独立对象目录相互印证。后续版本的增量变更记录不具备同样效力。若只有当前目录、缺少原始声明或对象未通过核对，保留现有库，禁止将当前目录补记为历史快照。共享音频使用内容寻址引用，物理引用文件大小不能用作音频字节数。

### 只读生产缓存检查

`node web/cloud/scripts/audit-production-cache.mjs` 会对正式域名验证公开音频的普通、条件和范围请求，以及未登记音频的两种请求。随后用现有 Wrangler 登录或 `CLOUDFLARE_API_TOKEN` 读取域名级请求缓存规则、响应缓存规则和旧版 Page Rules。凭据只需该域名的读取权限。HTTP 403 或自定义缓存规则需要继续核对，脚本以非零退出，不会清除缓存或修改规则。`--probe-only` 仅验证抽样请求。若有多条可能命中的规则，应在 Cloudflare 中核对实际匹配顺序。

## 0. 前置

- node ≥ 22.5（`node:sqlite` 可用；`node -e "require('node:sqlite')"` 不报错即可）
- `npx wrangler login`（浏览器授权）
- `cloud/` 下 `npm install` 已跑过

## 1. 建 D1 + 回填 id

```bash
cd cloud
npx wrangler d1 create osl-db
# 把输出里的 database_id 回填到 wrangler.toml 的 [[d1_databases]] database_id
npx wrangler d1 migrations apply osl-db --remote
```

## 2. 建 R2 桶

```bash
npx wrangler r2 bucket create osl-sounds
```

## 3. 导出旧库 → SQL

```bash
node scripts/migrate-db.mjs            # 默认读 ../data/app.db，写到 migrate-out/
```

- 每表一个 `NN-<table>.sql`（带 `DELETE FROM` 前缀，幂等，可重跑）；空表自动跳过。
- `sessions` 也导出（登录态随迁）；不想带就删掉对应文件。

逐表导入（顺序执行）：

```bash
for f in migrate-out/*.sql; do npx wrangler d1 execute osl-db --remote --file "$f"; done
```

（Windows Git Bash 同样适用；或逐个 `npx wrangler d1 execute osl-db --remote --file migrate-out/01-users.sql`。）

## 4. 上传音频树 → R2

```bash
node scripts/upload-sounds.mjs --dry-run     # 先看 key 映射对不对
node scripts/upload-sounds.mjs               # 正式跑（默认 src 为 I:\音效\_backup_flat_state）
```

- key = `sounds/<posix 相对路径>`，与 `data/audio.json` 的 path 一一对应；
- 并发 8、失败重试 3 次、断点续传（`migrate-out/upload-sounds.progress.json`）；
- 全部成功后自动把 `../data/audio.json`、`../data/tree.json` 传到 R2 `data/` 前缀；
- 对源目录只读。

## 5. 配密钥 + 部署

```bash
# 前端构建（项目根）：cd .. && npm run build && cd cloud
npx wrangler secret put OSU_CLIENT_SECRET      # 从 osu-oauth.config.json 里取
# wrangler.toml [vars]：OSU_CLIENT_ID / OSU_REDIRECT_URI / ADMIN_OSU_IDS 按生产值改
npx wrangler deploy
```

## 6. 上线验证清单

| 检查 | 期望 |
| --- | --- |
| `GET /api/health` | `{ok:true}` |
| `GET /api/sounds` | 2442 条索引 |
| `GET /sounds/<path>` | 200 音频流 |
| OAuth 登录回调 | 302 回站 + 会话 cookie |
| 管理后台 `/api/admin/dashboard` | 管理员 200 |

旧站关停前，建议先并行运行 24h 观察。回滚：把域名指回原 Express 服务即可（旧 `data/` 全程未被修改）。
