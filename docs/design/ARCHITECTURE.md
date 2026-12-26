> [!WARNING] 历史快照文档（已过时，请勿作为现行开发事实）
> 本文档记录的是早期 **Express 5 + `node:sqlite`** 单进程架构，现已由 `web/cloud/`（Cloudflare Workers + D1 + R2 + Durable Objects）与 `desktop/`（Tauri v2 + Rust）替代。
> 现行目录结构、约束与命令请以根目录 [GEMINI.md](../../GEMINI.md) 和 [web/cloud/DESIGN.md](../../web/cloud/DESIGN.md) 为准。

# ARCHITECTURE.md — osu! Sound Library + 在线 Hitsound 编辑器

> 架构文档。文中 **[扩展]** / **[新增]** 为规划期（E/F/G/H/I 各阶段）标记，**截至 I2 已全部落地**；
> 实现与草案的偏差集中在 §9「实施偏差汇总」。容量/限额数字以 `server/lib/zipGuard.mjs`、`server/upload.mjs`、`server/settings.mjs` 当前代码为准。

## 1. 总览

```
浏览器 (React SPA, Vite dev :3000 / build 后由 Express 直出)
   │  /api/* /sounds/* /community/*   （dev 时 vite proxy → :8787）
   ▼
Express 5 ESM 单进程 (server/index.mjs, 127.0.0.1:8787)
   ├── auth.mjs        osu! OAuth + mock(dev) + 会话中间件
   ├── upload.mjs      两阶段 zip 上传 / 库 CRUD / 封面 / tmp janitor
   ├── search.mjs      全局搜索 + 公开用户页
   ├── beatmapInfo.mjs 谱面链接解析 + 元数据抓取（API v2 / HTML 降级）
   ├── recommendations.mjs  谱面推荐
   ├── scanner.mjs     官方目录只读扫描 → data/audio.json + tree.json
   ├── social.mjs      收藏/评分/评论/关注/通知/文件标签/试听板
   ├── stats.mjs       播放·下载计数 / 整库 zip / 热门·趋势榜
   ├── versions.mjs    版本快照与恢复
   ├── admin.mjs       用户/角色/状态管理 + dashboard + 审计日志（I1）
   └── adminOps.mjs    库/文件/审核/举报/评论/设置/存储/备份/官方 overlay（I2）
   ▼
node:sqlite (data/app.db, WAL, FK ON)     文件存储 (见 §5)
   Sounds/ 官方库只读                      data/community/<id>/ (+ versions/<v>/)
                                          data/official-extra/  data/tmp/  data/backup/
```

## 2. 完整数据库 schema

迁移策略 [现有]：启动时 `CREATE TABLE IF NOT EXISTS` 建全量表 → `PRAGMA table_info` 检查缺列 → `ALTER TABLE ADD COLUMN` 补列（带默认值，幂等）→ 种子（Lasse 系统用户 `INSERT OR IGNORE` + 冲突更新；官方库行；`syncOfficialLibrary()` 按 audio.json mtime 差量同步）。新增表/列沿用同一策略，不引入迁移框架。

### 2.1 现有表（含已完成的扩展列）

| 表 | 字段（类型，约束） | 索引/关系 |
|---|---|---|
| **users** | id PK；osu_id INTEGER UNIQUE；username/avatar/profile_url/country TEXT；pp/accuracy REAL；rank INTEGER；bio TEXT DEFAULT ''(≤2000)；is_system_user INTEGER DEFAULT 0 **[扩展:E]**；role TEXT DEFAULT 'user'（user/admin/superadmin）；status TEXT DEFAULT 'normal'（normal/warning/suspended/banned）；status_reason TEXT；status_by INTEGER；status_at TEXT **[扩展:I1]**；created_at | FK 目标表 |
| **sessions** | token TEXT PK；user_id；created_at；expires_at（30 天，惰性清过期） | user_id→users CASCADE |
| **libraries** | id PK；owner_id；library_name(1–60)；cover_image DEFAULT ''；visibility 'public'/'private'；tags DEFAULT ''(≤200)；is_system DEFAULT 0、scan_mtime DEFAULT '' **[扩展:E]**；source_type DEFAULT 'original'（original/reupload）；original_creator TEXT；original_creator_id INTEGER；source_url TEXT；license_info TEXT；verification_status DEFAULT 'verified'（verified/unverified/pending/approved/rejected）**[扩展:G]**；version TEXT DEFAULT '1.0'（'x.y' 串，非草案的 INTEGER）**[扩展:G]**；status DEFAULT 'visible'（visible/hidden）；featured INTEGER DEFAULT 0 **[扩展:I]**；created_at | owner_id→users CASCADE |
| **library_files** | id PK；library_id；filename；path(POSIX 相对)；category(所在目录)；format；size；duration REAL NULL **[扩展:H1]**（扫描/上传时写入，供搜索时长过滤） | library_id→libraries CASCADE；idx_library_files_lib |
| **beatmap_recommendations** | id PK；user_id；beatmapset_id；beatmap_id NULL；title/artist/mapper/difficulty/background/preview_url/osu_url；bpm/stars REAL NULL；created_at | user_id→users CASCADE |

### 2.2 扩展列（已落地；与草案的差异）

| 表 | 列 | 与草案差异 |
|---|---|---|
| users | role / status / status_reason / status_by / status_at | 草案的 status_operator/status_time 实名为 **status_by / status_at** |
| libraries | source_type / original_creator / original_creator_id / source_url / license_info / verification_status / version / status / featured | version 实为 **TEXT 'x.y' 串**（草案 INTEGER DEFAULT 1）；status 只有 visible/hidden（草案的 deleted 未实现） |
| library_files | duration REAL NULL | 无差异；Phase H1 补列，audio.json 时长随同步/上传写入 |

### 2.3 新增表

| 表 | 字段 | 约束/索引 |
|---|---|---|
| **library_versions** | id PK；library_id；version INTEGER；notes TEXT；file_changes TEXT(JSON)；created_at | UNIQUE(library_id, version)；library_id→libraries CASCADE |
| **favorites** | id PK；user_id；target_type TEXT(library/file/beatmap)；target_id TEXT(file 用 `libId:path` 复合键)；created_at | UNIQUE(user_id, target_type, target_id) |
| **ratings** | id PK；user_id；library_id；score INTEGER 1–5；created_at | UNIQUE(user_id, library_id) |
| **comments** | id PK；library_id；user_id；parent_id NULL；content TEXT；status TEXT DEFAULT 'visible'（visible/hidden/deleted）；created_at | parent_id→comments CASCADE |
| **follows** | follower_id；followee_id；created_at | PK(follower_id, followee_id) |
| **notifications** | id PK；user_id；type TEXT；payload TEXT(JSON)；read_at TEXT NULL；created_at | idx(user_id, read_at) |
| **library_tags** | library_id；tag TEXT | PK(library_id, tag) |
| **file_tags** | library_id；path；tag TEXT | PK(library_id, path, tag)（标签只标注，不改变 category 文件夹分类） |
| **file_stats** | library_id；path；plays INTEGER DEFAULT 0；downloads INTEGER DEFAULT 0 | PK(library_id, path) |
| **library_stats** | library_id PK；downloads INTEGER DEFAULT 0 | — |
| **sound_boards** | id PK；user_id；name TEXT；mapping TEXT(JSON: 按键→音效引用)；created_at | user_id→users CASCADE |
| **reports** | id PK；target_type TEXT；target_id TEXT；reporter_id；kind TEXT；description TEXT；status TEXT DEFAULT 'open'（open/resolved/dismissed）；created_at | idx(status) |
| **admin_actions** | id PK；actor_id；action TEXT；target TEXT；detail TEXT；created_at | 安全审计日志，只增不改 |
| **settings** | key TEXT PK；value TEXT | 上传限额/格式开关/评论评分开关/审核模式；默认值与白名单校验见 `server/settings.mjs` |

以上 14 张新增表全部落地（全库合计 19 张）。差异注记：**comments.parent_id 无 FK CASCADE**（有意：父评论被硬删时子评论留 dangling，前端顶格渲染）；**reports** 增加同一用户对同一目标重复举报 409 去重；**settings** 初值 uploadMaxMB=200 / allowedFormats=wav,ogg,mp3 / commentsEnabled=1 / ratingsEnabled=1 / reviewMode=reupload。

## 3. 后端架构

### 3.1 中间件链（统一，已实现）

```
请求 → sessionUser（解析 osl_session cookie，惰性清过期；auth.mjs）
     → requireAuth（401 请先登录，仅写操作）
     → statusGuard（suspended/banned 拒绝写操作；lib/guards.mjs）
     → requireRole('admin' | 'superadmin')（/api/admin/* 路由；lib/guards.mjs）
```

isAdmin 判定 = users.role ≥ admin，或 osu_id ∈ adminOsuIds 别名配置；superAdminOsuIds（`osu-oauth.config.json` 数组或 env `OSU_SUPER_ADMINS`，env 优先）在登录时把 role 提升为 superadmin（只升不降）。

### 3.2 模块与路由表

| 模块 | 状态 | 路由（方法 路径 — 鉴权 — 说明） |
|---|---|---|
| auth.mjs | 现有 | GET /api/auth/osu — 公开 — 302 授权页（未配置 503 JSON）；GET /api/auth/osu/callback；GET /api/auth/mock — dev-only(OSU_MOCK_AUTH=1)；GET/PATCH /api/me；POST /api/auth/logout。登录时若 osu_id ∈ superAdminOsuIds 配置 → users.role='superadmin'（只升不降） |
| upload.mjs | 现有+扩展 | POST /api/uploads/scan — auth — zip 限额动态读 settings.uploadMaxMB（默认 200MB；zipGuard 100MB/1GB 硬兜底不变）；POST /api/libraries — auth — 建库（reupload 写溯源字段；verification_status 按 reviewMode 置 pending）；GET /api/libraries — 公开（可见性规则见 §3.3）；GET /api/libraries/mine；GET /api/libraries/:id；PATCH /api/libraries/:id — owner；POST /api/libraries/:id/cover — owner 或 superadmin — jpg/png magic bytes ≤5MB；GET /api/libraries/:id/cover；DELETE /api/libraries/:id — owner/admin（is_system 永拒） |
| search.mjs | 现有+扩展 | GET /api/search?q= — 公开 — 文件/库/用户三组；文件过滤 format/minSize/maxSize/minDur/maxDur + sort（relevance/downloads/plays/size/duration）；库过滤 minRating/minDownloads/tag + libSort（relevance/rating/downloads/newest）；GET /api/users/:osuId — 公开 |
| beatmapInfo.mjs | 现有 | 无路由（被 recommendations 调用）；parseBeatmapUrl / fetchBeatmapInfo（注入式 fetch，10s 超时，token 进程缓存） |
| recommendations.mjs | 现有 | POST/GET/DELETE /api/recommendations（409 查重、owner 删除） |
| versions.mjs | 落地（G） | GET /api/libraries/:id/versions — 公开；POST /api/libraries/:id/versions — owner/superadmin — 快照到 versions/<v>/（官方库为 listing-only）；POST /api/libraries/:id/versions/:version/restore — owner/superadmin — 回滚到旧版本（文件回拷 + library_files 重建；官方库 422） |
| social.mjs | 落地（H1） | POST /api/favorites/toggle、GET /api/favorites/mine；POST /api/libraries/:id/rating — upsert 1–5；GET/POST /api/libraries/:id/comments、DELETE /api/comments/:id — 作者/admin；POST /api/follows/toggle、GET /api/follows/mine；GET /api/notifications、POST /api/notifications/read；POST/DELETE /api/files/tag；GET /api/boards/mine、POST /api/boards、DELETE /api/boards/:id |
| stats.mjs | 落地（H1） | POST /api/stats/play — 公开 {library_id,path}；GET /api/libraries/:id/file/download?path= — 计数的单文件下载；GET /api/libraries/:id/download.zip — 计数的整库 zip；GET /api/libraries/popular — { popular, trending } 榜（公式见 §9） |
| admin.mjs | 落地（I1） | GET /api/admin/logs、GET /api/admin/dashboard、GET /api/admin/users — admin；POST /api/admin/users/:id/role — superadmin；POST /api/admin/users/:id/status — admin（不可操作 admin+；全部写 admin_actions） |
| adminOps.mjs | 落地（I2） | GET /api/settings — 公开子集；GET /api/admin/settings — admin / PUT — superadmin；GET /api/admin/libraries、POST …/status 与 …/featured；GET /api/admin/files、DELETE /api/admin/files、POST …/replace 与 …/regen；GET /api/admin/review、POST /api/admin/review/:id（approve/reject）；POST /api/reports — 用户举报（409 去重）、GET /api/admin/reports、POST /api/admin/reports/:id（resolve/dismiss/hide）；GET /api/admin/comments、POST …/status、DELETE …/:id；POST/DELETE /api/admin/official/files — superadmin（官方 overlay）；GET /api/admin/storage、POST …/clean-tmp、POST /api/admin/reindex；GET /api/admin/backup — superadmin — 落盘+下载 zip；POST /api/admin/backup/restore — superadmin — staged restore |

注：草案的 favorites/ratings/comments/follows/notifications/tags.mjs 六个模块合并实现为 **social.mjs**；草案的 backup.mjs 并入 **adminOps.mjs**；草案提到的「homepage 内容行维护」未实现。

### 3.3 可见性规则（现行）

- 库公开可见 = `visibility='public' AND (is_system=1 OR verification_status IN ('verified','approved')) AND status != 'hidden'`（original 上传默认 verification_status='verified'；reviewMode='all' 时原创也置 pending）；reupload 未过审仅 owner/admin 可见。
- `status='hidden'`（管理端设置）：列表/详情对非 owner、非 admin 一律隐藏/404，效果等同私有但不改 visibility 字段。
- `private` 仅列表/详情层对非 owner 隐藏；`/community/<id>/…` 静态文件不鉴权（本地应用定位，已知限制）。
- 官方库（is_system=1）永远 public/visible/verified，不可删除；内容仅经重扫描同步或 superadmin overlay（§9）变更。

## 4. 前端架构

### 4.1 View 树（zustand `view` 字段切换）

```
App
├── library    LibraryPage：TopBar + CategoryTree(搜索/层级树) + SoundList + DetailPanel
├── editor     EditorPage：EditorTopBar + SoundPalette + Playfield + ObjectInspector + Timeline
├── community  CommunityPage：库网格 + 谱面推荐区
├── profile    ProfilePage（自己，可编辑 bio/封面/删库/推荐管理）
├── user       UserProfilePage（他人，只读；自己时复用 ProfilePage）
└── admin      AdminPage（role<admin 重定向；左侧导航 11 分区）
                ├── dashboard（存储/用户/库统计）
                ├── users（角色 superadmin / 状态 admin 管理）
                ├── libraries（q/status/verification 过滤、隐藏/精选）
                ├── files（搜索/删除/替换/时长重生成）
                ├── review（reupload pending 队列 approve/reject）
                ├── reports（举报 resolve/dismiss/hide）、comments（moderation）
                ├── settings（superadmin；上传限额/格式/评论评分/审核模式）
                ├── storage（占用统计/清 tmp/reindex）
                ├── backup（superadmin：下载 zip / staged 恢复）
                └── logs（admin_actions 审计）
```

### 4.2 store 域划分（zustand 单 store 分域）

| 域 | 状态 | 持久化 |
|---|---|---|
| 播放器 | volume / hsVolume / showBackground | localStorage（partialize 仅此域） |
| 视图 | view / viewUserId / libraryScope / selectedCategory / selectedSound / search | 否 |
| 用户社区 | user / communityLibraries / myLibraries / communityFiles 缓存 / recommendations | 否 |
| 编辑器 | beatmapSet / transport / selection / dirty+revision / customSamples / beatmapSamples / sessionSamples / shortcutBindings | beatmap 另走 IndexedDB |
| [新增] 编辑器历史 | undoStack / redoStack（命令对象 {label, inverse}，上限 100） | 否 |
| [新增] 社交 | favorites / notifications 未读数 | 否 |
| [新增] 试听板 | soundBoards（当前用户）、AB 比较槽位 A/B | 否 |

### 4.3 音频子系统（全部 client-side，服务器永不改动原音频）

- **audition**：统一入口（官方 `/sounds` 与社区 `/community` 透明）；[新增] 响度归一化（回放增益）+ 起止 5ms 淡入淡出防爆音。
- **peak/RMS**：从 `decodeAudioData` 后的 AudioBuffer 在浏览器计算，仅用于 UI（波形缩放/响度显示），**不上报、不落库**（spec：不要修改原音频，指标也不存服务端）。
- **A/B 比较**：纯前端双槽位切换试听，不进 store 持久层。
- **Sound Test Board**：sound_boards 表存映射 JSON；编辑器内一键载入为指派方案。

### 4.4 编辑器补强（Phase F 目标）

- Undo/Redo：所有经 `updateObjects` 的突变包成命令（do/undo 闭包），Ctrl+Z/Y；导出/加载谱面清空栈。
- Copy/Paste：Ctrl+C 深拷贝选中物件（时间/位置/sample 设置），Ctrl+V 以播放头为锚点平移时间插入并选中。
- 预览模式：music+hitsound / hitsound-only（静音音乐轨）。

## 5. 文件存储方案

```
Sounds/                        [只读] 官方音效库（SOUNDS_DIR 可指向任意目录，永不写入）
data/
├── audio.json / tree.json     scanner 产物（mtime 驱动 syncOfficialLibrary → library_files）
├── app.db (+wal/shm)          SQLite（19 张表）
├── app.db.restored-<ts>       staged restore 暂存（启动时 applyStagedRestore 换入）
├── app.db.bak-<ts>            换出的旧库留档
├── tmp/<uuid>/                上传扫描暂存；janitor 1h 清理；确认后 rename/cp 到 community
├── community/<libraryId>/
│   ├── <原始目录结构>.wav…    音频本体
│   ├── cover.jpg|png          封面（≤5MB，magic bytes 校验）
│   └── versions/<version>/    每版本完整文件快照 + manifest.json（file_changes）
├── official-extra/            superadmin 官方 overlay：增补/覆盖文件，经 /sounds-extra 服务，
│                              DB 行以 `__extra__/` 前缀入库；syncOfficialLibrary 差量删除时
│                              保护 `NOT LIKE '__extra__/%'`
└── backup/
    ├── backup-<ts>.zip        GET /api/admin/backup 产物：app.db + 配置文件 + meta/<table>.json；
    │                          落盘并 res.download，保最近 10 份（pruneBackups）
    └── restore-<ts>.zip       恢复上传包留档（手工兜底）
```

容量/限额常量（与代码一致）：zip ≤ settings.uploadMaxMB（默认 200MB，multer 动态读取）；条目 ≤5000；单文件 ≤100MB；解压总量 ≤1GB；压缩率 >100 且 >50MB 拒收；可执行扩展名黑名单 12 种；社区音频白名单 wav/ogg/mp3（settings.allowedFormats 可收紧）；封面 ≤5MB。版本快照无上限策略 → 依赖 admin storage 分区展示磁盘占用。tmp 1h 清理；备份保最近 10 份。

## 6. 权限矩阵

| 操作 | 未登录 | User | Admin | SuperAdmin |
|---|---|---|---|---|
| 浏览/搜索/试听/下载（公开内容） | ✅ | ✅ | ✅ | ✅ |
| 上传库 / 推荐谱面 / 评论 / 评分 / 收藏 / 关注 | ❌(401) | ✅ | ✅ | ✅ |
| 删自己的库/推荐/评论 | — | ✅ | ✅ | ✅ |
| 删他人库/评论 | — | ❌(403) | ✅ | ✅ |
| 删官方默认库 | — | ❌ | ❌ | ❌（永拒） |
| 审核 reupload（approve/reject） | — | ❌ | ✅ | ✅ |
| 用户 warning/suspend/ban | — | ❌ | ✅（不可操作 admin+） | ✅ |
| 隐藏/删除库（status） | — | ❌ | ✅ | ✅ |
| 修改官方库内容 | — | ❌ | ❌ | ✅（仅 overlay：写 data/official-extra/，不触 SOUNDS_DIR） |
| 系统设置 | — | ❌ | ❌（读 ✅） | ✅（写） |
| 备份 / 恢复 / 审计日志查看 | — | ❌ | ❌（reindex ✅、日志查看 ✅） | ✅（备份/恢复） |

## 7. 实现顺序与验收（全部完成 ✅）

| 阶段 | 内容 | 验收（一句话） | 状态 |
|---|---|---|---|
| F 编辑器补强 | Undo/Redo、Copy/Paste、预览模式 | 全部突变可撤销重做，复制物件粘贴在播放头且样本设置不变 | ✅ history 22 例 |
| G 版权+版本 | 溯源列、library_versions、快照目录、回滚、审核队列 | reupload 入库即 pending，过审才公开；任意旧版本可一键恢复且文件逐字节一致 | ✅ versions 15 例 |
| H 社交+统计 | favorites/ratings/comments/follows/notifications/tags/stats/整库下载/搜索过滤/客户端音频指标/试听板/A-B | 计数与过滤实时生效，标签不改变文件夹分类，音频指标不触服务端 | ✅ social 14 + audioAnalysis 10 例 |
| I 管理后台 | role/status、reports、admin_actions、settings、featured、备份恢复、reindex、/admin 前端 | 权限矩阵逐格过测，admin_actions 全量留痕，备份 zip 可恢复 | ✅ admin 16 + adminOps 25 例 |

## 8. 兼容性约束（不得破坏）

1. **serializeOsu round-trip**：未改动行导出逐字节一致（现有 exportOsz 测试锁死此契约）。
2. **官方目录只读**：任何功能（含 admin）不得写 `SOUNDS_DIR`；官方内容变更只能重扫描。I2 起 superadmin 可经 overlay 增补/覆盖——写入 `data/official-extra/`（经 `/sounds-extra` 服务），同样不触 `SOUNDS_DIR`。
3. **URL 编码**：文件夹名含 `# & 空格 ,`，所有路径逐段 `encodeURIComponent`。
4. **路由约定**：官方音频 `/sounds/<path>`，社区音频 `/community/<libraryId>/<path>`，overlay 音频 `/sounds-extra/<path>`；前端以 `SoundEntry.baseUrl` 区分（`__extra__/` 前缀特判），新增功能不得混淆这些根。
5. **标签不动分类**：file_tags/library_tags 仅是标注层，`category` 永远等于 zip/目录的原始文件夹结构。
6. **音频不动原文件**：peak/RMS、归一化、淡入淡出全部 client-side 运行时计算，服务器只读流式服务。
7. **测试门槛**：每次合入保持 `npm run test` 全绿（当前 16 文件 255 例）且 `npm run build` 通过；新增模块配 temp-dir 单元测试（APP_DATA_DIR 隔离，绝不触真实 data/ 与用户音效目录）。

## 9. 实施偏差汇总（草案 → 实现）

1. **模块合并**：草案的 favorites/ratings/comments/follows/notifications/tags.mjs 六个模块合并为单个 `social.mjs`；backup.mjs 并入 `adminOps.mjs`（路由前缀不变）。
2. **字段命名**：users 状态操作者/时间实为 `status_by` / `status_at`（草案 status_operator/status_time）；libraries.version 实为 TEXT `'x.y'` 串（草案 INTEGER DEFAULT 1）。
3. **libraries.status** 只有 visible/hidden 两值（草案含 deleted，未实现——删除仍走 DELETE 路由物理删除）。
4. **comments.parent_id 无 FK CASCADE**（有意）：父评论被硬删时子评论留 dangling parent_id，前端顶格渲染。
5. **榜单公式**：popular = rating_count×avg_rating + downloads×2 + favorite_count（全时段）；trending = 7 天内 favorites+comments 之和（week_score）——play/download 计数器无时间戳，进不了 7 天窗口。无独立 `POST /api/stats/download`：下载计数在下载路由内完成。
6. **下载路由**：整库 zip 实为 `GET /api/libraries/:id/download.zip`（stats.mjs，带计数），草案的 `/api/libraries/:id/download` 未采用。
7. **版本与封面的越权放宽**：版本快照/恢复与封面上传允许 superadmin（非仅 owner）；官方库版本为 listing-only 快照（无文件回拷，恢复返回 422）。
8. **审核模式**：`settings.reviewMode='reupload'`（默认）只审 reupload；为 `'all'` 时原创库也置 pending。
9. **staged restore**：备份恢复不热替换——上传校验后写 `data/app.db.restored-<ts>`，下次启动由 `db.mjs applyStagedRestore()` 在打开句柄前换入（旧库留 `app.db.bak-<ts>`），响应 `restartRequired: true`。原因：Windows 下运行进程持有 app.db 句柄（EBUSY）。备份 zip 落盘 `data/backup/` 并保最近 10 份。
10. **官方 overlay**：superadmin 的官方文件增补/覆盖写 `data/official-extra/`，DB 行以 `__extra__/` 前缀挂在官方库，`/sounds-extra` 静态服务；`syncOfficialLibrary` 差量删除保护 `NOT LIKE '__extra__/%'`；reindex 不扫官方主目录（时长等来自 audio.json）。对官方文件的 regen/delete 管理操作返回 403。
11. **上传限额动态化**：multer zip 限额读 `settings.uploadMaxMB`（默认 200MB）；zipGuard 的 100MB 单文件 / 1GB 总量硬兜底不变。
12. **未实现项**：草案的「homepage 内容行维护」未做；关注者/关注中列表路由（草案 `GET /api/users/:id/followers|following`）未做——关注只有 toggle/mine。
