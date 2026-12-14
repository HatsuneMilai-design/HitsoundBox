# osu! Sound Library + 在线 Hitsound 编辑器

> **说明（2026-10-08）**：本 README 最初描述的是早期「本地优先」版本（Express + node:sqlite）。现在站点运行在
> Cloudflare Workers + D1 + R2（`cloud/`），旧 `server/` 已删除。「运行方法」「osu! OAuth 配置」「部署方法」已按现状改写；
> 「文件结构」「数据库」「社区功能」等章节里的 `server/`、`data/app.db` 描述是历史记录。项目现状、命令与约定以
> [仓库说明](../README.md) 和 [AGENTS.md](../AGENTS.md) 为准。

一个本地优先的 Web 应用：把你的音效库按文件夹结构索引成可搜索、可试听的在线音效库，并附带一个 osu! 风格的谱面 hitsound 编辑器 —— 上传 `.osz` / `.osu`，在时间轴与游玩区上预览、实时试听 hitsound、单选/批量修改采样组与自定义样本，最后导出可直接进游戏的 `.osz`。

## 功能清单

- **音效库**：递归索引任意目录（只读），分类 = 文件夹结构原样镜像；分类树、搜索、连续试听、波形预览（WaveSurfer）、下载；音频浏览器缓存 + IndexedDB 持久化。
- **谱面加载**：上传 / 拖放 `.osz`、`.osu`；Worker 内解析（不卡界面）；内置演示谱面；上次谱面可恢复（IndexedDB）。
- **编辑器**：osu! 风格游玩区（AR 缩圈、combo 着色、slider 路径 L/B/P 采样、命中闪光）、节拍时间轴（红/绿线、1/4 细分、缩放刮擦）、传输控制（0.5/0.75/1 倍速）、属性检查器（Normal/Addition 组、Whistle/Finish/Clap、音量、slider 逐边编辑、多选三态批量）。
- **实时 hitsound 回放**：按 osu! 语义展开每个发声事件（circle / slider 边与 tick / spinner 首尾），lookahead 调度与音乐同步；样本四级查找（谱面包内 → 指派注册表 → 音效库 → 合成兜底），永远有声。
- **自定义样本指派**：从音效面板拖拽到物件（多选批量）、指派模式快捷键、粉点标记。
- **批量替换**：按对象范围 / 生效样本组 / 附加音 / 自定义样本过滤，改组或指派自定义样本，实时预览匹配数。
- **导出**：在原始 `.osz` 基础上只重写改动过的 hitsound token，其余字节不变；嵌入引用的库样本；兼容性检查警告；DEFLATE 压缩下载。
- **快捷键**：osu! 风格 1–7（可在设置中改键，冲突自动互换）。
- **谱面样本库**：全局 Sample 管理（谱面包内扫描 + 库样本注册 + 会话预览样本），按采样组/类型分组展示，引用计数、缺失标记、导出时嵌入。
- **谱面背景显示**：游玩区可开关谱面背景图（顶栏切换，默认开）。
- **用户系统**：osu! OAuth 登录（HttpOnly 会话 Cookie，30 天）；个人主页（头像、PP/ACC/排名展示、简介编辑）。
- **社区音效库**：上传 `.zip` 音效包（安全校验 + 两阶段收录）、浏览/搜索他人音效库、封面、Public/Private；社区库可直接试听、拖拽指派给谱面物件并随导出嵌入。
- **谱面推荐**：粘贴 osu! 谱面链接自动抓取元数据（标题/艺术家/难度/★/BPM/封面），卡片含一键试听预览（b.ppy.sh），社区页全员共享、个人页可管理。
- **编辑器补强**：Undo/Redo（Ctrl+Z/Y，命令栈上限 100，导出/换谱清空）、Copy/Paste（Ctrl+C/V 以播放头为锚点插入并选中）、完整试听 / 仅 Hitsound 预览模式、时间层级渲染、Slider 折返箭头与滑球、居中滚动 Timeline。
- **版权与版本**：上传可选 Original / Reupload，reupload 必填原作者与来源链接、默认进入审核（pending，过审才公开）；库可打版本快照（`versions/<v>/` 全量文件 + manifest），一键回滚到旧版本。
- **社交与统计**：收藏（库/文件/谱面）、1–5 星评分、层级评论、关注作者、通知中心、库/文件标签；播放与下载计数、整库 zip 下载、热门 / 7 天趋势榜；搜索支持格式 / 大小 / 时长 / 评分 / 下载量 / 标签过滤与多档排序。
- **客户端音频分析**：峰值 / RMS 指标、试听响度归一化、起止 5ms 淡入淡出、A-B 对比试听、Sound Test Board 试听板——全部浏览器端计算，服务器永不改动原音频、指标不落库。
- **管理后台**：`/admin` 单页 11 个分区（dashboard / 用户 / 库 / 文件 / 审核 / 举报 / 评论 / 设置 / 存储 / 备份 / 日志）；三级角色 + 四级用户状态，管理操作写 `admin_actions` 审计；备份 zip 下载与 staged 恢复；superadmin 可经 overlay 增补 / 覆盖官方库文件（不触官方目录）。

## 界面导览

**音效库页**：顶部栏（Logo / 导航 / 全局音量 / 上传与演示谱面按钮 / 索引计数）；左侧分类树；中间音效列表（搜索、连续试听开关、增量加载）；右侧详情面板（大波形、元信息、下载）。

**编辑器页**：顶部栏（返回、曲目信息、BPM/物件数/Drain 徽章、传输、倍率、hitsound 主音量、指派模式状态、快捷键设置、批量替换、导出）；左侧音效面板（官方分类树 + 社区音效库 + 谱面样本库区 + 搜索）；中间游玩区（点选 / Shift 多选 / 框选 / 拖放指派，可显背景）；右侧属性面板；底部时间轴。

**社区页**：精选库横排（featured）+ 音效库卡片网格（封面/作者/文件数/评分/下载量/标签，可搜索过滤）+ 谱面推荐区（全员推荐卡片）；**个人主页**：osu! 资料卡、简介编辑、我的音效库（换封面/删除/打版本）、我推荐的谱面。

**管理后台页**（admin/superadmin 可见）：左侧导航 11 个分区——dashboard（存储/用户/库统计）、用户（角色与状态管理）、库（隐藏/精选）、文件（搜索/替换/重生成时长/删除）、审核（reupload pending 队列）、举报、评论、设置（superadmin）、存储（清理 tmp / reindex）、备份（superadmin：下载 zip / staged 恢复）、日志（审计）。库详情与评论区有旗标按钮可向管理员举报；官方库详情页对 superadmin 提供「封面 / 覆盖音频」overlay 入口。

## 运行方法

```bash
npm install && (cd cloud && npm install)
# 开发模式：vite :3000 + 云端 Worker 本地实例（wrangler dev :8787），自动应用本地 D1 迁移
npm run dev
# 另开终端：把 Sounds/（或 --src <目录>）灌进本地 R2 并重建索引
npm run dev:seed
```

本地数据（D1 / R2 模拟）在 `cloud/.wrangler/state`，不碰线上。

**本地测试登录（dev-only）**：`npm run dev` 默认开启 `OSU_MOCK_AUTH`，访问
`http://localhost:3000/api/auth/mock?username=dev&osu_id=100001&role=superadmin` 即签发一个开发账号会话（role 可选
user / admin / superadmin），用于调试社区与后台功能。**仅限本地开发，生产环境不开启。**

## osu! OAuth 配置

线上登录用 osu! OAuth 应用凭据：`cloud/wrangler.toml` 的 `[vars]` 里是 `OSU_CLIENT_ID` / `OSU_REDIRECT_URI` /
`OSU_SUPER_ADMINS`（命中者登录时自动升级为 superadmin，只升不降）；client secret 存在 Cloudflare secret store，用
`node cloud/scripts/put-secret.cjs OSU_CLIENT_SECRET` 交互写入，**不要写进任何文件**。授权码交换经中继转发，轮换步骤见
[中继目录](./cloud/relay/)。

- 谱面推荐在有凭据时走 API v2（可拿到 stars、bpm、mapper、难度名等全量字段），否则走 HTML 降级路径
  （从谱面页 `og:*` 解析标题 / 艺术家 / 封面）。

## 部署方法

```bash
npm run build   # 产出 dist/（前端静态资源，由 Worker 的 assets 绑定托管）
cd cloud
export HTTPS_PROXY=http://127.0.0.1:7892 HTTP_PROXY=http://127.0.0.1:7892
node wrangler-run.cjs deploy --config "<项目绝对路径>/cloud/wrangler.toml"
```

Worker 同时服务 `dist/` 静态资源 + SPA fallback、`/api/*`、`/sounds/*` 与 `/community/*` 音频流（R2）。部署必须走
`wrangler-run.cjs` 包装脚本；`wrangler.toml` 的 `run_worker_first = true` 不能删（否则 OAuth 回调被 SPA fallback 抢走）。
构建后本地预览可用 `npm run preview`（同一 Worker 托管 dist/）。

## 文件结构

```
├── sounds.config.json        # 音效库根目录配置（SOUNDS_DIR 环境变量可覆盖）
├── osu-oauth.config.json     # osu! OAuth 凭据（可选，不入库；env 可覆盖）
├── Sounds/                   # 演示音效包，也是放置自有音效的模板目录
├── public/fixtures/          # demo.osz / demo.osu 演示谱面
├── data/                     # 扫描产物 audio.json / tree.json（npm run scan 生成）
│                             #   + app.db（SQLite：19 张表，WAL）
│                             #   + community/<id>/（社区音效库、封面、versions/<v>/ 快照）
│                             #   + official-extra/（superadmin 官方库 overlay，经 /sounds-extra 服务）
│                             #   + tmp/（上传扫描暂存，1h 由 janitor 清理）
│                             #   + backup/（备份 zip 保最近 10 份；restore-<ts>.zip 留档）
│                             #   + app.db.restored-* / app.db.bak-*（staged 恢复的暂存与换出件）
├── cloud/                    # 现行后端：Cloudflare Worker（src/）+ D1 迁移 + R2，部署与 smoke 脚本
├── server/                   # （历史：旧 Express 后端，2026-10-08 已删除；下列为当时结构）
│   ├── index.mjs             # Express：/api、/sounds 静态流、/community 与 /sounds-extra 静态、SPA
│   ├── scanner.mjs           # 只读递归扫描器（索引 + 时长探测）
│   ├── db.mjs                # SQLite（node:sqlite WAL）：19 张表 + 数据访问 helper + 启动时 applyStagedRestore
│   ├── auth.mjs              # osu! OAuth 登录/回调、mock 登录（dev）、/api/me、会话中间件、superAdminOsuIds 升级
│   ├── upload.mjs            # zip 扫描/建库（溯源字段）/列表/详情/封面/删除路由 + tmp janitor
│   ├── versions.mjs          # 版本快照 / 列表 / 恢复（Phase G）
│   ├── search.mjs            # 全局搜索（文件/库/用户 + 过滤排序）+ 公开用户页
│   ├── social.mjs            # 收藏/评分/评论/关注/通知/文件标签/试听板（H1）
│   ├── stats.mjs             # play 计数、计数的文件与整库下载、热门/趋势榜（H1）
│   ├── admin.mjs             # 用户/角色/状态管理 + dashboard + 审计日志（I1）
│   ├── adminOps.mjs          # 库/文件/审核/举报/评论/设置/存储/备份/官方 overlay（I2）
│   ├── settings.mjs          # 站点设置默认值 + 白名单校验（I2）
│   ├── beatmapInfo.mjs       # 谱面链接解析 + 元数据抓取（API / HTML 降级，注入式 fetch）
│   ├── recommendations.mjs   # 谱面推荐路由（增/查/删）
│   ├── lib/config.mjs        # 配置解析 + resolveInside 防路径穿越
│   ├── lib/guards.mjs        # requireRole / statusGuard（I1）
│   └── lib/zipGuard.mjs      # zip 安全校验纯函数（白名单/炸弹/穿越/树构建）
├── scripts/dev.mjs           # 开发启动器：本地 D1 迁移 + wrangler dev（Worker）+ vite
├── scripts/dev-seed.mjs      # 本地 R2 灌音效 + 重建索引
├── scripts/scan-sounds.mjs   # npm run scan：扫描音效目录生成 audio.json / tree.json
├── src/
│   ├── store.ts              # zustand 全局状态（音量持久化、谱面、用户、社区库、推荐…）
│   ├── lib/
│   │   ├── api.ts            # fetch 封装 + URL 工具（官方 /sounds 与社区 /community 统一解析）
│   │   ├── audioCache.ts     # 音频一次性抓取：内存 Map + IndexedDB（200 条上限）
│   │   ├── libraryData.ts    # /api/sounds、/api/tree 共享 memo fetcher
│   │   ├── format.ts         # 字节 / 时长格式化
│   │   ├── shortcuts.ts      # 快捷键定义、持久化、冲突互换、动作执行
│   │   ├── osu/
│   │   │   ├── types.ts          # 谱面/物件/事件类型
│   │   │   ├── parseOsu.ts       # v14 解析 + 逐行保真 + serializeHitObjectLine 导出重建
│   │   │   ├── osz.ts            # .osz 解包、多难度、音频解析（Worker/node 通用）
│   │   │   ├── sliderPath.ts     # L/B/P slider 曲线采样（纯函数）
│   │   │   ├── combo.ts          # newCombo → combo 编号/颜色推导
│   │   │   ├── hitsoundResolve.ts# 样本组继承 + 发声事件展开（纯函数）
│   │   │   ├── batchReplace.ts   # 批量替换的匹配与突变（纯函数）
│   │   │   ├── exportOsz.ts      # 导出 zip 组装（纯核心，注入式 fetch）
│   │   │   ├── assign.ts         # 自定义样本指派助手（注册表 + 试听 + toast）
│   │   │   ├── beatmapSamples.ts # 谱面样本库：zip 扫描 + 注册表合并（纯函数）
│   │   │   ├── loadBeatmap.ts    # Worker 客户端封装
│   │   │   ├── beatmapPersistence.ts # 上次谱面 IndexedDB 持久化
│   │   │   └── zipExtract.ts     # 按需从内存 .osz 提取单条目
│   │   └── audio/
│   │       ├── playbackEngine.ts # Web Audio 传输引擎（无音频时静音时钟）
│   │       ├── hitsoundScheduler.ts # 50ms tick / 400ms 前瞻 hitsound 调度
│   │       ├── sampleBank.ts     # 样本四级查找缓存
│   │       ├── synthSamples.ts   # 合成兜底样本（OfflineAudioContext）
│   │       ├── audition.ts       # 面板试听（官方与社区音效统一入口）
│   │       └── transport.ts      # 传输动作统一入口
│   ├── workers/osuParser.worker.ts  # Worker 解析入口
│   ├── components/             # TopBar（含登录/上传）/ CategoryTree（含社区区）/
│   │                           # SoundList / SoundCard / DetailPanel / BeatmapCard /
│   │                           # UploadLibraryButton / DragDropOverlay / RestoreBeatmapChip /
│   │                           # LibraryDetailHeader / VersionsDialog / ReportButton /
│   │                           # CompareBar（A-B 对比）/ SparkChart
│   │   ├── editor/             # EditorTopBar / Playfield / SoundPalette（含社区根节点）/
│   │   │                       # ObjectInspector / Timeline / BatchReplaceDialog /
│   │   │                       # ShortcutSettingsDialog / AddSampleDialog / SoundBoardDialog
│   │   ├── social/             # CommentsBlock / NotificationBell / widgets（评分等）
│   │   └── admin/              # AdminLibraries / AdminFiles / AdminModeration / AdminSystem
│   └── pages/                  # LibraryPage / EditorPage / CommunityPage / ProfilePage /
│                               # UserProfilePage / AdminPage
└── tests/                    # vitest 16 文件 255 例：parseOsu / sliderPath /
                              # hitsoundResolve / batchReplace / exportOsz /
                              # editorBehavior / beatmapSamples / server / beatmapInfo /
                              # renderPipeline / history / versions / social /
                              # audioAnalysis / admin / adminOps
```

## 音效导入方法

两种方式（二选一）：

1. **指向任意目录**：编辑 `sounds.config.json` 的 `soundsDir`（或用环境变量 `SOUNDS_DIR` 覆盖），然后 `npm run scan`。
2. **放入默认目录**：把音频文件/文件夹拷进项目下的 `Sounds/`，然后 `npm run scan`。

扫描器**完全只读**：绝不修改、移动、重命名库内任何文件；分类就是文件夹结构的逐层镜像，不做任何重分类。文件夹名含 `#`、`&`、空格、逗号均受支持（前端 URL 逐段 `encodeURIComponent`）。支持扩展名：`.wav .mp3 .ogg .flac .m4a .aif .aiff`（大小写不敏感）。

## 索引生成脚本（npm run scan）

产物在 `data/`：

- `audio.json`：`{ generatedAt, soundsDir, count, sounds: [...] }`；每个 sound 含 `name`（原始文件名）、`path`（相对 POSIX 路径）、`category`（所在目录，`""` 为根）、`format`、`size`（字节）、`duration`（秒，探测失败为 `null`），按 path 排序。
- `tree.json`：嵌套分类树 `{ name, path, count, files, children }`；`count` = 子树文件总数，`files` = 该目录直属文件数。

扫描会打印汇总（索引数 / 跳过数 / 时长失败数 / 耗时）。

## 社区功能

登录用户可上传 `.zip` 音效包收录为社区音效库，所有访客可浏览/搜索/试听/在编辑器中指派社区音效。

**两阶段上传流程**：
1. `POST /api/uploads/scan`（multipart `file` 字段，zip ≤ 200MB）：服务器先做安全校验，通过则解压到 `data/tmp/<uuid>/` 暂存，返回目录树与格式统计；不通过返回 422 + 中文原因列表。
2. `POST /api/libraries`（`{uploadId, name, tags, visibility}`）：暂存目录移到 `data/community/<id>/` 并写入文件清单（失败回滚删行删目录）；可再 `POST /api/libraries/:id/cover` 传封面。暂存超过 1 小时未确认会被 janitor 清理。

**zip 校验规则**（`server/lib/zipGuard.mjs`，纯函数）：
- 只收 `.wav/.ogg/.mp3`（白名单，其余跳过并计数）；
- 拒绝可执行文件：`.exe .bat .cmd .msi .dll .com .scr .vbs .ps1 .js .jar .lnk`；
- 拒绝路径穿越（`..`、绝对路径、盘符、反斜杠变体、NUL 字节）与嵌套 zip；
- 限额：文件数 ≤ 5000、单文件 ≤ 100MB、解压总量 ≤ 1GB（解压时按实际字节复查，元数据撒谎也拦得住）；
- zip bomb 防护：压缩率 > 100 且解压后 > 50MB 直接拒绝；
- 忽略 macOS 垃圾文件（`__MACOSX`、`.DS_Store` 等）。

**可见性语义**：`public` 所有人可见；`private` 仅在列表/详情接口对非库主隐藏（404），`/community/<id>/…` 静态文件 URL 不做鉴权（不可猜测但知道链接即可访问——本地应用定位，请勿用于敏感内容）。删除库仅限库主，文件随库删除。

**封面规则**：仅库主可传，jpg/png 且内容 magic bytes 与扩展名双重校验，≤ 5MB。

## 谱面推荐

粘贴 osu! 谱面链接即可推荐，服务器自动抓取元数据渲染成卡片（模糊封面背景 + 标题/艺术家/难度/★/BPM + 作者信息），卡片上的粉色按钮直接试听 30 秒预览（`https://b.ppy.sh/preview/<setid>.mp3`，普通 `<audio>` 单例播放，同时只有一条在响）。

**支持的链接形态**：
- `https://osu.ppy.sh/beatmapsets/<setid>`
- `https://osu.ppy.sh/beatmapsets/<setid>#<mode>/<beatmapid>`（任意模式 fragment，指定难度优先展示）
- `https://osu.ppy.sh/s/<setid>`（legacy）
- `https://osu.ppy.sh/b/<id>`、`https://osu.ppy.sh/beatmaps/<id>`（仅难度 ID：需 OAuth 凭据经 API 反查 setid；未配置时返回 422 提示换完整链接）

**降级行为**：未配置 OAuth 时走谱面页 HTML（解析 `og:title` / `og:image`，无 stars/bpm/mapper/难度名）；抓取失败也会以 minimal 卡片入库（标题 `Beatmapset #<id>` + 约定封面/预览 URL，响应带 `partial: true`）。同一用户重复推荐同一 set 返回 409。

## 数据库

`data/app.db`（`node:sqlite`，WAL 模式，外键开启），19 张表，分五组：

| 组 | 表 | 说明 |
| --- | --- | --- |
| 基础（P1–D） | `users` / `sessions` / `libraries` / `library_files` / `beatmap_recommendations` | OAuth 用户 upsert、30 天会话（惰性清过期）、社区库元数据与文件清单（级联删）、谱面推荐卡片 |
| 版权与版本（G） | `library_versions` | 版本快照元数据（UNIQUE(library_id, version)；文件本体在 `community/<id>/versions/<v>/`）；libraries 表另有溯源与审核列 |
| 社交与统计（H1） | `favorites` / `ratings` / `comments` / `follows` / `notifications` / `library_tags` / `file_tags` / `file_stats` / `library_stats` / `sound_boards` | 收藏/评分/层级评论/关注/通知/库与文件标签/播放与下载计数/试听板映射 |
| 管理（I1/I2） | `admin_actions` / `reports` / `settings` | 审计日志（只增不改）、举报、站点设置（白名单校验） |
| 用户管理列（I1） | `users` 增加 role / status / status_reason / status_by / status_at | 三级角色 + 四级用户状态 |

迁移策略：启动时 `CREATE TABLE IF NOT EXISTS` 建全量表 → `PRAGMA table_info` 查缺列 → `ALTER TABLE ADD COLUMN` 补列（幂等），不引入迁移框架。

## 快捷键

| 键 | 动作 |
| --- | --- |
| `1` / `2` / `3` | 选中对象设为 Normal / Soft / Drum 组 |
| `4` / `5` / `6` | 切换 Clap / Finish / Whistle（混合时先全开） |
| `7` | 自定义指派模式（点面板音效即指派；Esc 或再按退出） |
| `Space` | 播放 / 暂停 |
| `Ctrl+A` | 选中当前可见时间窗内所有物件 |
| `S` | 跳到选中物件的时间 |
| `Esc` | 退出指派模式 / 清空选择 |

改键：编辑器顶栏齿轮 →「修改」→ 按下新键；冲突时自动互换并提示；可一键恢复默认；持久化于 `localStorage`。快捷键只在编辑器视图、且焦点不在输入框时生效。

## Hitsound 语义说明

- **样本组继承链**：物件 `hitSample` 组字段为 `0`（auto）→ 物件时间处活动时间点（红/绿线皆可）的 `sampleSet` → `[General] SampleSet` → 默认 Normal。`hitnormal` 用 normalSet 解析，whistle/finish/clap 用 additionSet 解析。
- **音量**：`hitSample.volume`（0 = 默认）→ 活动时间点 `volume` → 100。
- **事件展开**：circle 在其时间点发声；slider 的边时间 = `start + i × slideDuration`，`slideDuration = length / (SliderMultiplier×100) × beatLength`，`edgeSounds[i]`/`edgeSets[i]` 逐边覆盖物件级设置（缺失边回落到物件级）；tick 在每段内按 `beatLength / SliderTickRate` 间隔触发（不含边）；spinner 的 hitnormal 在起点、附加音在**结束时间**。
- **常规文件名**：`<set>-<kind>[<index>].<ext>`，index > 1 才带数字；扩展名优先级 wav > ogg > mp3。
- **播放查找顺序**：自定义样本 → 谱面包内常规名 → 音效库同名文件（多匹配优先含 `default` 的路径）→ 内置合成兜底。

## 已知限制

- slider 循环保音（slide loop）不播放——只播 ticks 与各边音。
- 本工具只做 hitsound 编辑，不提供物件几何编辑（Delete 键未绑定）。
- taiko / mania / catch 模式谱面可解析但会在顶栏给出只读警告（仅 std 模式完整支持编辑与回放）。
- 播放开始时异步预热样本；极个别未就绪的事件在当次 tick 跳过（下一 tick 即命中缓存）。
- `hitSample.index` 目前解析参与命名，但 UI 未提供编辑入口。
- 谱面推荐未配置 OAuth 时无 stars/bpm/mapper/难度名（HTML 降级路径）；预览音频依赖 b.ppy.sh 在线服务，离线不可用。
- `/community/<id>/…` 静态文件 URL 不做鉴权：private 库只是列表/详情层隐藏，知道文件链接即可访问。
- mock 登录（`OSU_MOCK_AUTH=1`）每次生成随机 osu! id，即每次都视为新用户——dev-only。
- 会话样本（sessionSamples）仅用于试听预览，永不写入导出的谱面包。
- 备份恢复是 staged restore：上传的 app.db 先写入 `data/app.db.restored-<ts>`，**重启后**才换入生效（旧库留 `app.db.bak-<ts>`）——Windows 下运行中的进程持有数据库句柄，无法热替换。
- 官方库 overlay（superadmin 增补/覆盖官方文件）写在 `data/official-extra/` 并经 `/sounds-extra` 服务：不进用户侧分类树；官方目录（SOUNDS_DIR）永远只读；对官方文件的 regen/delete 管理操作返回 403（只能走 overlay）。
- 趋势榜（trending）只统计 7 天内的收藏与评论——播放/下载计数器无时间戳，进不了 7 天窗口。

## 测试报告

在仓库根目录运行 `npm run test:all` 可执行网页、桌面、共享模块和 Worker 的发布前检查。只验证网页可运行 `npm run verify:web`。
