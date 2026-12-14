# osu! Sound Library → Cloudflare 迁移设计（阶段 1–3，代码迁移完成）

> 目标：把现有「Express + node:sqlite + 本地磁盘 + dist 静态托管」单体应用，
> 迁移到「Cloudflare Workers + D1 + R2 + Workers 静态资产」。
> **阶段 1（已交付）**：只读核心端点 + SPA + 本地模拟验证。
> **阶段 2（本文档对应交付）**：auth（osu! OAuth 全链 + mock 默认关）、社交/社区写操作、
> 库管理（PATCH/DELETE/封面/版本发布+恢复）、谱面推荐、POST /api/libraries 元数据校验。
> 阶段 3（zip 上传管线/整库 zip 下载/管理后台/数据搬迁）只出设计，不写实现，见 §8。
>
> 硬约束：现有 `server/`、`src/`、`data/`、`publish/`、`Sounds/` 与配置一律不动，
> 迁移代码全部在 `cloud/`；现有 261 条 vitest 与 `npm run build` 保持绿。

## 1. 架构映射总览

| 现有（自托管） | Cloudflare | 说明 |
| --- | --- | --- |
| `server/index.mjs` + 各路由（Express） | `cloud/src/worker.ts`（手写微路由） | 响应形状逐字对齐；见 §5 |
| `server/db.mjs`（node:sqlite 同步） | `cloud/src/db.ts`（D1 异步，同名导出） | 事务循环写入 → `db.batch()`；见 §4 |
| `server/settings.mjs` | `cloud/src/settings.ts`（同名异步导出） | 白名单校验逻辑原样保留 |
| `server/search.mjs` 查询构造 | `cloud/src/search.ts` | `buildSearchQueries` 保持纯函数 |
| `data/app.db`（SQLite 文件） | D1 数据库 `osl-db` | schema 见 `migrations/0001_init.sql` |
| `Sounds/` 官方音频目录 | R2 桶 `osl-sounds` 的 `sounds/` 前缀 | key 约定见 §3 |
| `data/community/<id>/` 社区音频 | R2 `community/<id>/` | 同上 |
| `data/official-extra/` 管理 overlay | R2 `extra/` | 同上 |
| `data/audio.json` / `data/tree.json`（扫描产物） | R2 `data/audio.json` / `data/tree.json` | 由搬迁/扫描脚本写入 |
| `dist/`（vite 构建产物）+ SPA fallback | Workers 静态资产绑定 `ASSETS`（`[assets] directory="../dist"`） | `not_found_handling = "single-page-application"`，worker 内另有一层手动 fallback 双保险 |
| `osu-oauth.config.json` 的 `adminOsuIds` | wrangler `[vars] ADMIN_OSU_IDS`（逗号分隔） | `isAdmin` 语义不变（role 优先，列表为别名） |
| `OSU_SUPER_ADMINS` 环境变量 | wrangler `[vars] OSU_SUPER_ADMINS`（逗号分隔） | 登录时升级 role=superadmin（只升不降） |
| OAuth clientId / redirectUri | wrangler `[vars] OSU_CLIENT_ID` / `OSU_REDIRECT_URI` | 非敏感，可入仓 |
| OAuth client secret | `wrangler secret put OSU_CLIENT_SECRET` | 不入库、不入仓 |
| `OSU_MOCK_AUTH=1`（dev 假登录开关） | 只在 `wrangler dev` 命令行临时传 | **绝不写进 wrangler.toml**，公网部署不存在该路由（默认 404） |

## 2. 目录结构

```
cloud/
├── DESIGN.md                  ← 本文档
├── package.json               ← 独立工程（type:module；dev/smoke/typecheck 脚本）
├── tsconfig.json              ← strict + @cloudflare/workers-types
├── wrangler.toml              ← name/main（构建产物 dist/worker.mjs）/build command/CompiledWasm 规则/assets/D1/R2/vars
├── wasm/                      ← 解压内核 wasm（unrar/7zz/xz，构建期复制进产物）
├── migrations/
│   └── 0001_init.sql          ← 20 张表 + 5 索引 + Lasse/官方库种子
├── src/
│   ├── worker.ts              ← 路由入口：只读 + auth/社交/库管理路由 + R2 流 + SPA fallback + 501
│   ├── env.ts                 ← Env 绑定类型 + getOsuOAuthConfig + parseIdList
│   ├── guards.ts              ← 会话解析/门禁（requireAuth/statusGuard/requireRole/canSeeLibrary）
│   ├── auth.ts                ← OAuth 授权码全链 + mock 假登录 + /api/me + logout
│   ├── beatmapInfo.ts         ← 谱面链接解析 + 元数据抓取（注入式 fetch，token per-isolate 缓存）
│   ├── social.ts              ← 收藏/评分/评论/关注/通知/文件标签/试听板
│   ├── libraries.ts           ← 库管理：PATCH/DELETE/封面/建库校验/版本发布/恢复
│   ├── recs.ts                ← 谱面推荐 CRUD
│   ├── db.ts                  ← db.mjs 全量 helper 的 D1 异步移植
│   ├── settings.ts            ← settings.mjs 移植
│   ├── archiveReader.ts       ← 多格式压缩包统一读取（zip/rar/7z/tar/tar.gz/tar.bz2/tar.xz，§7b）
│   ├── wasm-modules.d.ts      ← CompiledWasm 的 *.wasm 模块类型声明
│   └── search.ts              ← search.mjs 查询构造 + searchAll 移植
└── scripts/
    ├── build.mjs              ← 生产构建（esbuild 补丁 + wasm 复制；smoke 复用同一配置）
    ├── stubs/                 ← esbuild alias 桩（path/fs/crypto，emscripten node 分支用不到）
    └── smoke.mjs              ← miniflare 双实例（主 + OSU_MOCK_AUTH）+ archiveReader 探针 + 84 项断言
```

根仓库的 vitest `include: ['tests/**/*.test.ts']`，cloud/ 下不放 `*.test.ts`；
验证统一走 `npm run smoke`（纯 node 脚本，不影响旧测试）。

## 3. R2 key 约定

| key | 内容 | 对应原路径 |
| --- | --- | --- |
| `sounds/<相对路径>` | 官方库音频（如 `sounds/Cursor/cursor-click.wav`） | `Sounds/<相对路径>`，URL `/sounds/…` |
| `community/<libraryId>/<文件>` | 社区库当前版本音频 | `data/community/<id>/<文件>`，URL `/community/<id>/…` |
| `community/<id>/cover.jpg|png` | 社区库封面 | `data/community/<id>/cover.*` |
| `community/<id>/versions/<v>/<文件>` | 版本快照（不计入整库 zip） | `data/community/<id>/versions/…` |
| `extra/<文件>` | 官方库 overlay（原 official-extra） | URL `/sounds-extra/…` |
| `data/audio.json` | 官方库索引（scanner 产物） | `data/audio.json`，API `/api/sounds` |
| `data/tree.json` | 目录树（scanner 产物） | `data/tree.json`，API `/api/tree` |

音频流响应与原 `express.static(..., { maxAge: '1h' })` 对齐：
`Cache-Control: public, max-age=3600`、`Accept-Ranges: bytes`、支持
`Range: bytes=a-b / a- / -b`（206 + `Content-Range`，越界 416）、
Content-Type 按扩展名（wav→`audio/wav`、mp3→`audio/mpeg`、ogg→`audio/ogg`）。

遍历防护（对应 `resolveInside`）：逐段 `decodeURIComponent`，拒绝 NUL、`.`、`..`、
反斜杠、盘符、解码后再出现的 `/`；query 版（`/api/download?path=`）同样规则。

## 4. D1 schema 与 db.ts 移植要点

`migrations/0001_init.sql` = `server/db.mjs` 全部 CREATE + 各阶段 ALTER 补列
**合并成最终形态**（新库无迁移历史）：users（含 role/status/is_system_user）、
libraries（含 is_system/scan_mtime/source_type/verification_status/version/status/featured）、
library_files（含 duration）、library_versions、favorites、ratings、comments
（`parent_id` 故意无 FK，沿用原设计）、follows、notifications、library_tags、file_tags、
file_stats、library_stats、sound_boards、admin_actions、reports、settings、
beatmap_recommendations、sessions，共 20 张表 + 5 个索引。
种子：Lasse（osu_id 896613，is_system_user=1）+ 官方默认库（original/verified/1.0），幂等。

`db.ts` 约定：

- 导出函数**同名同语义**，首参 `db: D1Database`，全部 async。
- `.get()` → `prepare().bind().first()`（空 → null）；`.all()` → `.all()` 取 `.results`；
  `lastInsertRowid` → `Number(meta.last_row_id)`。
- 原 `BEGIN/COMMIT` 循环写入（insertFiles、syncLibraryTags、notifyUsers、
  markNotificationsRead、syncOfficialLibrary）→ `db.batch([...])`（原子批量）。
- 绑定参数不许 `undefined`（原代码已 `?? ''`/`?? null` 兜底，保持一致）。
- `syncOfficialLibrary(db, audioJson, scanToken)`：原实现 fs 读 `data/audio.json`
  并按 mtime 跳过重同步；云端改为收**已解析 JSON + 变化令牌**（建议用 R2 对象 etag），
  由调用方读 R2。`__extra__/%` overlay 行保留逻辑不变。

**D1 与 node:sqlite 的差异（阶段 2 已处理/遗留）**：

1. **外键强制（已落地）**：原库靠 `PRAGMA foreign_keys = ON` 让 `ON DELETE CASCADE` 生效；
   D1 不支持该 PRAGMA。`deleteLibrary` 改为 `db.batch()` **显式逐表删除**，
   级联集合与 schema 中声明 `REFERENCES libraries(id)` 的表逐一对应：
   library_files / library_versions / ratings / comments / library_tags / file_tags。
   已知遗留（与原实现一致的「不级联」行为，非回归）：
   - `file_stats` / `library_stats` 原本就无外键，删库后统计行残留——原实现同样如此；
   - `favorites` 以 `target_id` 文本引用库，无 FK，原实现删库后收藏行同样残留。
2. **无 wal_checkpoint / 文件换库**：`checkpointWal`、`applyStagedRestore`、
   `_closeForTests` 不移植。备份恢复改用 D1 导出（`wrangler d1 export`）+ R2 版本管理。
3. **每请求独立连接**：没有跨请求连接态，每个 helper 自含 prepare/bind，天然适配。

## 5. 阶段 1 已迁移端点（响应形状与原 Express 逐字一致）

| 端点 | 来源 | 备注 |
| --- | --- | --- |
| `GET /api/health` | index.mjs | `{ok:true}` |
| `GET /api/sounds` / `GET /api/tree` | index.mjs | 透传 R2 `data/*.json`；缺失 404 + hint |
| `GET /api/settings` | adminOps.mjs | getPublicSettings（上传上限/格式/开关） |
| `GET /api/libraries` | upload.mjs | query 过滤 + publicOnly 三条件 + viewerId |
| `GET /api/libraries/mine` | upload.mjs | 只读但需登录（401 请先登录） |
| `GET /api/libraries/popular` | stats.mjs | **有意修复**，见 §6 |
| `GET /api/libraries/:id` | upload.mjs | private/hidden/未过审三重门禁 + 社交统计 + 文件标签 |
| `GET /api/libraries/:id/comments` | social.mjs | canSeeLibrary 门禁 |
| `GET /api/libraries/:id/versions` | versions.mjs | file_count 由 file_changes 推导 |
| `GET /api/libraries/:id/file/download` | stats.mjs | R2 流 + file_stats.downloads 计数 |
| `GET /api/search` | search.mjs | 三组结果 + 全部 Phase H1 过滤参数 |
| `GET /api/users/:osuId` | search.mjs | 库主视角差异 + 关注计数 |
| `GET /api/download?path=` | index.mjs | 官方库文件附件下载 + 计数 |
| `POST /api/stats/play` | stats.mjs | 公开朴素播放计数（读流程的一部分，故一并迁移） |
| `GET /sounds/*` `/sounds-extra/*` `/community/:id/*` | index.mjs | R2 流，Range/遍历防护见 §3 |
| 其余 GET（非 /api 前缀） | — | ASSETS 静态资产 + SPA fallback |
| **其余一切 API/写操作** | — | `501 {"error":"not_migrated_yet"}` |

会话：与原实现同一 cookie `osl_session` → `getSessionUser`（过期返回 null 并顺手删除）。
阶段 1 只做「读」：已登录用户的私有/待审/隐藏库可见性、mine、is_following 均已生效。

## 5b. 阶段 2 已迁移端点（响应形状与原 Express 逐字一致）

**auth（src/auth.ts + src/guards.ts）**

| 端点 | 来源 | 备注 |
| --- | --- | --- |
| `GET /api/auth/osu` | auth.mjs | 302 → osu! authorize；未配置 → 503 `oauth_not_configured`；state=16 字节 hex，cookie `osu_oauth_state`（Max-Age=600） |
| `GET /api/auth/osu/callback` | auth.mjs | 缺 code → 400；state 不符 → 400；换 token/取用户失败 → 502；成功 → upsert + superadmin 升级 + 302 `/` 发会话 |
| `GET /api/auth/mock` | auth.mjs | 仅 `OSU_MOCK_AUTH=1` 存在，默认 404；`?username=&osu_id=&role=` |
| `GET /api/me` | auth.mjs | `{user}` / `{user:null}`；banned 会话 → `{user:null,banned:true,reason}` |
| `PATCH /api/me` | auth.mjs | bio ≤2000 字 |
| `POST /api/auth/logout` | auth.mjs | 删会话 + `Max-Age=0` 清 cookie |

**Cookie 的 Secure 决策**：请求为 https（workers.dev/自定义域名）时追加 `; Secure`；
`wrangler dev` 走 http://localhost，不加——否则浏览器拒存 cookie，本地无法调试。
其余属性与原实现一致：`HttpOnly; SameSite=Lax; Path=/`，会话 Max-Age=30 天。

**社交/社区写操作（src/social.ts）**：`POST /api/favorites/toggle`（library/file/beatmap
三类 target 归一化）、`GET /api/favorites/mine`（分组+名称解析）、
`POST /api/libraries/:id/rating`（开关+hidden 门禁+不自评+1–5）、
`POST/DELETE 评论`（1–1000 字、parentId 校验、comment/comment_reply 通知的 Map 覆盖语义、
作者或 admin 可删）、`POST /api/follows/toggle` + `GET /api/follows/mine`、
`GET /api/notifications` + `POST /api/notifications/read`（{all:true} 或 {ids}）、
`POST/DELETE /api/files/tag`（1–24 字、每文件 ≤20）、
`GET /api/boards/mine` + `POST/DELETE /api/boards`（mapping 键 `^[a-z-]+$`、≤64 键）。
写操作一律 requireAuth + statusGuard（suspended/banned → 403，warning 放行）。

**谱面推荐（src/recs.ts + src/beatmapInfo.ts）**：`GET /api/recommendations`（user_id 过滤，
非法 400）、`POST`（解析链接 → OAuth 配好走 API、否则 og: HTML 兜底；抓取失败降级
partial 极简卡；缺 setId → 502；同人同图 → 409）、`DELETE /api/recommendations/:id`（仅作者）。

**库管理（src/libraries.ts）**：`PATCH /api/libraries/:id`（名称 1–60/标签 ≤200 并同步
library_tags/visibility 枚举；官方库冻结）、`DELETE /api/libraries/:id`（§4 显式级联 +
R2 `community/<id>/` 前缀清理 + `admin_actions` 审计 `library.delete`）、
`POST/GET /api/libraries/:id/cover`（≤5MB → 413；jpg/png 魔数+扩展名双校验；
存 R2 `community/<id>/cover.<ext>`，删旧扩展名；GET 无封面 404）、
`POST /api/libraries`（名称+来源声明校验已移植——reupload 四字段缺一即 422+fields；
**校验通过后 501**，zip 管线属阶段 3）、`POST /api/libraries/:id/versions`
（**官方库分支完整实现**：DB 清单快照 + 版本行 + 粉丝/收藏者通知；**社区库 501**——
需要 uploadId 链路的已扫描文件）、`POST /api/libraries/:id/versions/:v/restore`
（**完整实现**：R2 快照 `community/<id>/versions/<v>/` 拷回 live、重建 library_files
（仅音频、duration 按 path+size 沿用）、写 `恢复自 v<v>` 版本行）。

仍 501：`POST /api/uploads/scan`、`GET /api/libraries/:id/download.zip`、
管理后台全部端点、其余未匹配 `/api/*`。

## 6. 有意修复：popular 端点的 Express 路由遮蔽

原 `index.mjs` 先挂 `uploadRouter` 后挂 `statsRouter`，而 `upload.mjs:507` 的
`GET /api/libraries/:id` 会先吃掉 `/api/libraries/popular`（`Number('popular')=NaN` → 404）。
**现网 `/api/libraries/popular` 实际是 404**。Worker 路由把 popular 显式排在 `:id` 之前，
行为变为设计意图（返回 `{popular, trending}`）。smoke 已覆盖该断言。

## 7. 不保留功能与替代方案

| 原功能 | 替代（阶段 3 已落地） |
| --- | --- |
| `applyStagedRestore`（启动时把暂存备份文件换库） | D1 导出/导入（`wrangler d1 export` + 迁移重放）；不再需要文件级换库 |
| `checkpointWal` | D1 无 WAL 概念，不需要 |
| scanner 重建 `audio.json`（读本地 Sounds/ 目录） | `POST /api/admin/reindex`：扫 R2 `sounds/` 前缀（list 自带 size）→ audioProbe 逐文件探时长（head 64KB range，ogg 加 tail）→ 重建 `data/audio.json`（soundsDir=`r2:sounds/`）+ `data/tree.json` 写回 R2 → `syncOfficialLibrary` → 回填社区/overlay 缺失 duration |
| multer zip 上传（≤200MB 请求体） | 统一管线：≤80MB 直传 `POST /api/uploads/scan`（body 先落 `tmp-zip/<uuid>.zip`）；>80MB 走 R2 multipart 三件套（`multipart/create|part|complete|abort`，Worker 转发，目标 `tmp-mp/<uuid>.zip`）。两条路径汇合到 `scanZipObject`：**zip 不整包进内存**（128MB 内存 vs 200MB 上限）——zipReader 区间读尾部 64KB 找 EOCD → 只读中央目录喂 zipGuard → 逐条目两次区间读 + `fflate.inflateSync` 即解压即写 `tmp/<uuid>/<path>`；zip64 / 非 store/deflate → 422 |
| music-metadata 时长解析 | 自研 `audioProbe.ts`（wav=RIFF fmt byteRate/data 块；mp3=首帧头 CBR 估算；ogg=尾部 OggS granule÷识别头采样率）；失败 null，语义与原版一致 |
| 整库 zip 下载（JSZip 流式打包） | `zipDownload.ts`：fflate `Zip`+`ZipDeflate` 流式，ReadableStream 回调 enqueue；排除 `versions/` 前缀；门禁/300MB 上限/计数/Content-Disposition 与原版一致 |
| 解压暂存目录 `data/tmp/` + janitor | R2 四前缀：`tmp-zip/`、`tmp-mp/`、`tmp/<uuid>/`（解压文件）、`tmp-meta/<uuid>.json`（扫描清单含 paths+size+duration+createdAt）；`cleanTmp` 按清单 createdAt 与对象 uploaded 清 1h 前暂存（scan 时顺手跑 + `POST /api/admin/storage/clean-tmp`） |
| multer zip 上传（≤200MB 请求体） | 统一管线：≤80MB 直传 `POST /api/uploads/scan`（body 先落 `tmp-zip/<uuid>.zip`）；>80MB 走 R2 multipart 三件套（`multipart/create|part|complete|abort`，Worker 转发，目标 `tmp-mp/<uuid>.zip`）。两条路径汇合到 `scanZipObject`：**zip 不整包进内存**（128MB 内存 vs 200MB 上限）——zipReader 区间读尾部 64KB 找 EOCD → 只读中央目录喂 zipGuard → 逐条目两次区间读 + `fflate.inflateSync` 即解压即写 `tmp/<uuid>/<path>`；zip64 / 非 store/deflate → 422 |
| 只支持 zip | **多格式压缩包（阶段 4）**：zip / rar / 7z / tar / tar.gz / tar.bz2 / tar.xz（.osz 即 zip）。统一走 `archiveReader.ts` 的 `openArchive(bucket, key, filename)` → `{ entries, extract, dispose }`，zipGuard 的全套安全校验（路径穿越/绝对路径/可执行扩展名/条目数/总量/单文件/炸弹比例）对所有格式逐字生效；格式识别**魔数优先、扩展名兜底**（冲突以内容为准；都不认识 → 422 列出支持清单）。各格式实现见 §7b |

## 7b. 多格式解压的 Workers 适配（阶段 4 调研与选型）

**workerd 的两条硬约束决定了全部选型**（miniflare 实测）：
禁止 `WebAssembly.instantiate(字节)`（"Wasm code generation disallowed by embedder"），
也禁止 `eval`/`new Function`（embind 的 `createNamedFunction`/`craftInvokerFunction` 会炸）。
唯一可行路径：esbuild 把 `*.wasm` 标 external 保留 import 语句，wrangler/miniflare 的
**CompiledWasm 规则**（`wrangler.toml [[rules]] type="CompiledWasm"`）把模块解析为预编译
`WebAssembly.Module`，emscripten glue 用 `instantiateWasm` 回调接入。

| 格式 | 库 | 适配要点 |
| --- | --- | --- |
| zip | 自研 `zipReader.ts`（fflate inflate） | 不变：R2 区间读，内存与包大小无关 |
| rar | `node-unrar-js` 2.0.2（unrar wasm 204KB） | esbuild onLoad 补丁：`createNamedFunction` 直通、`craftInvokerFunction` 换成语义等价的通用闭包（不做代码生成）；`getUnrar({ instantiateWasm })` + 手工组装 `ExtractorData`；fileHeaders/extract 生成器必须遍历完否则 wasm 内存泄漏；**加密条目/加密头 → 422**；unrar 单例的 extractor 是模块级状态 → 会话串行化锁（dispose 释放） |
| 7z | `7z-wasm` 1.2.0（7zz.wasm 1.6MB） | `7zz.umd.js`（CJS 版，避开 es6 版的 import.meta/createRequire）+ `instantiateWasm`；onLoad 补丁把 `process.binding("constants")["fs"]` 换成 `{}`（workerd 未实现）；先 `l -ba` 只列目录 → zipGuard → 再 `x` 全解到内存 FS，extract 按批准名单精确过滤；**x 之前用清单 size 总量做 1GB 炸弹硬顶** |
| tar | 自研 ustar 解析器（约 100 行） | 512B 头；八进制 + GNU base-256 size；支持 GNU 长名 `L` 与 pax `x` 扩展头；**typeflag `1`/`2`（硬链接/符号链接）→ 422**；设备/fifo 条目跳过 |
| tar.gz | fflate `gunzipSync` → tar 解析 | 解压后 >1GB → 422 |
| tar.bz2 | `bz2`（antimatter15 纯 JS，无 wasm）→ tar 解析 | 同上。遗留：该实现是一次性全量解压，bz2 炸弹会在解压过程占内存（仅影响发起请求的 isolate），gzip/xz 与 7z/rar 都有前置硬顶，bz2 靠上传大小上限 + 事后 1GB 校验兜底 |
| tar.xz | `xz-decompress` 0.2.3（XzReadableStream，wasm 12.5KB）→ tar 解析 | onLoad 补丁把内部 `instantiate(字节)` 改为读全局预编译模块（archiveReader 顶层注入 `__OSL_XZ_MODULE__`）；workerd 会在 async start pending 时提前 pull，构造后等一拍再 getReader；**流式读 + 累计 >1GB 即 cancel + 422** |

**弃用记录**：`compressjs`（amdefine/AMD 链在 Workers 不通）与 `amdefine` 已卸载；
`libarchive.js` 不可行（运行时 fetch wasm）。**自建构建**：`wrangler.toml [build]
command = "node scripts/build.mjs"` 打 `dist/worker.mjs` + 复制 `dist/wasm/*.wasm`，
smoke 用同一套 `sharedBuildOpts`（miniflare 侧 modules 数组显式列 CompiledWasm）。

**smoke 覆盖缺口（如实说明）**：rar 只能解压不能本地压缩——e2e 用真实 rar 包
（`FolderTest.rar`，全 txt）验证「解压链路 + zipGuard 422 无音频」，archiveReader
探针对其做字节级清单/解压断言；**含音频的 rar 包无法本地构造**，该项只在探针层覆盖
（rar 音频 e2e 与线上真实包首传时验证）。7z fixture 由 7z-wasm 自身在 node 里制造。

## 8. 部署后遗留（代码全部完成；以下需在真实 Cloudflare 环境验证/执行）

1. **真实 D1/R2 联调**：`wrangler d1 create` → 回填 `database_id` → migrations apply →
   r2 bucket create → 搬迁脚本（见 `MIGRATION.md`）。
2. **`wrangler secret put OSU_CLIENT_SECRET`**，`[vars]` 按生产值检查。
3. **multipart 三件套真机验证**：smoke 已在 miniflare v5 alpha 全链跑通
   （create→part→complete→扫描→建库），真实 R2 行为（etag 形态/5MB 下限）建议上线后
   用 >80MB 包实测一次。
4. **音乐元数据更完整解析**（可选）：audioProbe 只覆盖 wav/mp3/ogg 主流形态，
   冷门编码一律 null（与原版失败语义一致）；如需更准可在建库后跑 `file/regen`。
5. **缓存**：`/api/sounds`、`/api/tree` 可加 Cache API（按 R2 etag 失效），暂不需要。

## 9. 免费限额核对（Cloudflare Free）

- Workers：10 万请求/天，CPU 10ms/请求——本项目端点全是简单 D1 查询 + R2 流，充裕。
- D1：500 万行读/天、10 万行写/天、5GB 存储——社区规模内够用。
- R2：10GB 存储、1000 万次读/月（Class B 免费额度）、**出口流量免费**——音频大流量
  场景比任何自托管带宽都便宜，这是迁移的主要动机之一。
- 静态资产：随 Workers 免费。
- 请求体 100MB 上限 → 见 §7 上传方案。

## 10. 本地验证

```bash
cd cloud
npm install          # wrangler / miniflare / esbuild / typescript / workers-types
npm run typecheck    # tsc --noEmit
npm run smoke        # miniflare 双实例内存 D1/R2 种子 + 84 项断言（阶段 1 只读 + 阶段 2 写 + 阶段 3 上传/admin/备份 + 阶段 4 多格式压缩包）
```

smoke 的两个实例：主实例配 `OSU_CLIENT_ID/SECRET/REDIRECT_URI`（OAuth 打桩走
miniflare `outboundService`，拦截 worker 内全部外发 fetch）；第二实例仅开
`OSU_MOCK_AUTH=1`（验证假登录链与 banned 封禁页），两实例 D1/R2 完全隔离。

真实 Cloudflare 联调（阶段 3 前置）：

```bash
wrangler d1 create osl-db          # 把 database_id 回填 wrangler.toml
npm run db:migrate:remote          # 应用 0001_init.sql
wrangler r2 bucket create osl-sounds
npm run deploy
```

注：miniflare v5 alpha 的 D1 `exec()` 对多语句/注释切分有 bug，smoke 里手工按
「行尾分号」切句执行；`wrangler d1 migrations apply` 自带迁移解析器，不受影响。
