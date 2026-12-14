# 安全自检报告：对照 DeepSec（2026-10-08）

参照对象：[Unclecheng-li/DeepSec](https://github.com/Unclecheng-li/DeepSec)（commit fff031f）——AI 安全攻防一体平台。
本次对照它的 **Shield 代码审计**全部规则维度 + **Spear Web 攻防手册**的检查项，对本项目逐项自检：

| DeepSec 维度 | 内容 | 本次做法 |
| --- | --- | --- |
| L1 | 硬编码密钥（11 类 + 敏感赋值）、AI 常见错误模式（30 条）、不安全配置 | 规则正则照抄为数据，自写脚本扫全部受控文件 + git 历史 |
| L2 | SQL 注入 / XSS / SSRF / 路径穿越 / 命令注入 / 反序列化 / 开放重定向 / 错误详情泄露 | 同上 + 逐条人工复核命中 |
| L3 | 端点语义：缺鉴权 / 缺限流 / 缺输入校验 / 缺参数化查询 / 缺错误处理 / 缺输出编码 | Worker 全部 ~70 个端点逐个人工审 |
| 供应链 | 幻觉包 / 拼写抢注 / 依赖混淆 | 依赖清单核对 + `npm audit` + 入库二进制核对 |
| Agent 安全 | 提示注入 / 数据外泄 / 工具滥用 | 本项目无 LLM / Agent 功能 → 不适用（AGENTS.md 无密钥） |
| Spear 手册 | IDOR、业务逻辑、CSRF、点击劫持、缓存、原型链、上传、云配置… | 人工审 + 线上只读探测 |

线上只读探测（不写数据）：版本 6b8412bb。密钥值全文打码，本报告不含任何密钥原文。

---

## 最新修复状态（2026-10-13，DeepSec检查后已授权上线）

用户明确要求修复并上线两项新确认问题：正式域HTTP未跳HTTPS／缺HSTS，以及云地图重复SHA引用导致解析／落盘资源展开。实现 `d2055a8`／Worker `85b56d7f-ebc8-46b4-a451-b82e7bdca40f` 已上线，100%流量。边缘Always Use HTTPS与共享30日HSTS覆盖静态、API及旧缓存；地图保存／发送／恢复／接收共用资源边界，打包提前使用相同节点、文本和深度限制，保留正常缓存缺失、raw与重复资源兼容。详见AGENTS对应节及TEST_REPORT §2.34。

最终2746项单测、196项workerd及64项生产只读检查通过；未执行生产测试业务写入或迁移。10月12日实际DeepSec扫描的11条原始告警复核均为误报／隔离测试行为，不宣称扫描器本身直接发现上述两项。原审计证据位于 `security-audit/2026-10-12/`，本轮修复证据使用Codex Security管理存储，位置见TEST_REPORT §2.34。

## 历史修复状态（2026-10-10，两阶段修复已上线）

用户分页选定的8组选项覆盖本轮10项发现，均已按已选方案完成。两阶段提交 `f758bc4`、`aeccab7` 已截图验收并获明确发布授权，生产代码 `aeccab7`／Worker `d494f4b8-0e93-47b0-9db3-f3373f7da0c8` 于北京时间19:47:20上线、100%流量，15分钟cron已配置。最终168文件／2218项vitest、186／186真实workerd smoke、28／28真实解码预算探针、build、eslint、cloud typecheck全部通过，生产18项只读HTTP符合预期。下方DeepSec初次发现、历史处置表和旧发布证据保留，当前机制以本节及 `TEST_REPORT.md` §2.7为准。

| 已选方案 | 当前修复结果 |
| --- | --- |
| 多格式受限解压 | ZIP边解码边执行单文件100MiB／总1GB／5000项预算；非ZIP输入／解码容器限32MiB；7z先检查列表再有限提取。保留格式支持，超大容器提示转ZIP。 |
| 账号扫描暂存账本 | uploadId、原包和解压暂存绑定账号；真实字节在写入前原子预留，消费转持久实占，取消／过期任务确认R2删除后才释放，失败保留账本。 |
| 编辑器原子容量预留 | blob按账号／哈希原子预留，正式实占、进行中写入和待清理残留统一计账；账号锁、引用与删除门禁保护并发保存，删除确认后释放。 |
| 不可变候审版本 | 发版本／恢复的新内容独立存入 `community/<id>/revisions/<UUID>/`，旧批准版本持续公开；审批绑定UUID，通过D1 CAS原子切换公开指针、索引和版本记录，审批后发送公开通知。 |
| 会话删除旧兼容 | cookie原文仅计算SHA-256摘要查询／登出，遗留明文和数据库摘要不能登录；旧明文会话需重新登录，新摘要会话保持有效。 |
| 试听板白名单与总字节 | 仅存 `source`／`path`／`url`，自动剔除未知字段并在入库端归一化；键名64字符、值500字符、mapping UTF-8序列化64KiB、完整请求128KiB封顶。 |
| hidden与官方服务端规则 | popular／trending、关注与搜索公开库数量统一排除hidden；官方库上下架、举报隐藏服务端要求superadmin。 |
| 真实中继配置迁出项目 | 默认配置移至 `C:/Users/<user>/AppData/Local/osu-sound-library/relay/relay.env`，项目旧文件已删除；内容一致性已核对，不记录哈希和值。ACL仅当前用户和SYSTEM、无继承，本轮未旋转密钥、未重启真实中继。 |

候审元数据、文件试听与下载仅库主／管理员可用，匿名返回404；取消只允许库主／超级管理员，普通管理员可在审核队列驳回。初始候审使用独立 `revisions/initial` 预览。审批仍严格核对提交的旧公开指针／版本，驳回／取消只绑定具体候审UUID，避免管理维护后候审无法撤回。版本窗口和管理队列明确区分当前批准版与候审版，上传弹窗关闭／换包主动取消已扫描任务，成功消费后不再取消。

管理删除／替换普通库音频采用COW，按库主真实容量预留完整新目录及索引，再校验当前指针、版本、审核状态、完整文件清单和租约后切换；批准历史字节保持完整，旧Lasse的 `sounds/`、下载及历史恢复兼容。`maintenance`／nonce与公开切换同事务转为 `managed`，过期回收先抢赢时迟到写入不能发布。初审批准会关联当前管理副本为批准历史；失去当前与批准引用的旧管理副本转为 `failed`，清理失败和迟到写入保留所属账本，定时重试。

`0009`／`0010`仅创建表／索引；`0011`迁移文件也仅创建，所需列由运行时 `ensureRevisionSchema`安全幂等补齐，生产不要重复执行ALTER。15分钟cron按批次有界回收扫描、分片、编辑器残留和失败版本／维护写入。真实解码探针验证组件预算，不构成Worker全局RSS／CPU硬上限。

实际本地浏览器已核验旧公开1.0继续读、1.1候审仅库主／管理员可预览／试听／下载，库主版本管理提供取消入口；匿名候审元数据和音频404，截图随交付展示。真实本机中继8788未监听，本轮未用真实凭据访问线上，没有真实OAuth端到端验证。补充报告由Codex Security插件在仓库外管理，未复制进项目；详细测试与本地行为见 `TEST_REPORT.md` §2.7。

## 补充修复（2026-10-10，已上线）

实际使用用户提供的 DeepSec 后复核原始10条误报，补充隔离验证确认两项业务缺口并修复：未完成分片任务新增账号账本、原子容量预留、每账号3任务、固定10MB片长与总长／ETag校验、幂等重试、状态锁与R2清理确认后释放；逐片独立300/min限流，计数故障拒绝。评论删除统一 `requireWriter`，暂停或封禁管理员也返回403且数据不删。完整140文件／2015项vitest、171/171 smoke、build、eslint和cloud typecheck通过。原始扫描与复现保留在 `security-audit/2026-10-10/`，修复明细见 `TEST_REPORT.md` §2.2。当时扫描成功后的解压暂存仍沿用原机制；最新两阶段修复已补齐账号绑定和暂存预算，见本报告最新状态。

经用户明确授权已发布 `14271bc`／Worker `4b2fe150-f4d6-4eff-bc50-f8dff65cdd7c`，回滚前版本为 `7ceb08d1-da35-4fec-928f-2b9ceee6c49b`。本次仅后端安全改动，正常请求首次创建 multipart v2 账本表；旧无账本分片任务需重新上传，未做生产写入漏洞探测。发布前后只读HTTP证据在 `security-audit/2026-10-10/production-security-release-checks.json`：健康、公开库／设置、SPA入口及实际JS资源、普通／官方音频正常，CSP与前端资源不变。新IAB临时标签页已验证首页和编辑器渲染并展开Lasse（官方45置顶、Lasse2442下目录21／2421）；首页截图与DOM／控制台记录已保存到同目录 `production-security-release-home.jpg`／`production-security-release-browser.json`，控制台无警告或错误。Wrangler部署列表确认100%流量由新版本承接。2026-10-08的处置表及下文初次发现记录保留为历史。

## 处置状态（2026-10-08 当日完成，线上版本 22facffa）

| 项 | 状态 | 提交 |
| --- | --- | --- |
| C1 密钥入库 | ✅ 代码侧：脚本改读本机 `relay.env`、二进制取消跟踪、中继密钥常数时间比较 + 请求体上限、仓库卫生测试守住；**2026-10-08 已轮换**：osu! client secret 重置（Worker + Vercel 已更新）、中继密钥经 `put-secret.cjs --generate` 换新（Worker / Vercel / 本机 relay.env 一致）。线上回调实测恢复（无效 code → osu! 400，非 401）。git 历史里的旧值已作废 | bbbcd3c / 0ff92a5 |
| H1 + M4 访问门禁 | ✅ 统一 `canSeeLibrary`；非公开内容 `Cache-Control: private` | 394d149 |
| H2 + H3 + L6 审核 / 账号状态 | ✅ 发版本 / 恢复版本按规则打回待审；写操作统一 `requireWriter`；管理员也过 statusGuard | d102e75 |
| M5 + L1 错误出口 | ✅ `errorResponse` / `internalError`；排序映射 `Object.hasOwn` | 7775adc |
| M2 + M3 计数 / 上传 | ✅（⚠️ M2 的存在性检查当时没有 (library_id, path) 索引，每次播放扫整库，当天把 D1 免费读额度耗尽；已补索引，见 AGENTS.md「D1 免费额度」） | 6d454f5 → 7b8522f |
| M1 限流 | ✅ D1 固定窗口（先用的 Workers Rate Limiting 绑定线上实测不生效，已替换） | b88ae6f → 5661c14 |
| M6 会话摘要 | ✅ | da57bf0 |
| M10 + L2 + L3 + L5 + L8 | ✅ | 6eacd98 |
| M7 + M8 + L7 依赖 / 生成物 | ✅ 插件移除；audit fix 后根 23→11、cloud 4→3（余项见 M8） | 3f024f9 |
| M9 中继架构 | 不改（架构取舍）。更正：线上当前可达的是 Vercel 版中继，本机隧道方案已停用 | — |
| L4 uploadId 绑定上传者 | 历史初次自检保留UUID取舍；2026-10-10早轮已绑定分片原包，本轮最新修复补齐扫描暂存账号绑定、原子容量预留和删除确认后释放，已上线 | aeccab7／Worker d494f4b8 |
| 跟进：每人配额 / 日志留存 | ✅ 20 个库 / 2GB（含版本快照，后台可调，管理员不受限）；上传进内容创建限流档；开启 Workers Logs | 60a7716 |
| L7 旧 `server/` | ✅ 已删除：其测试迁到云端代码（`tests/cloud/pure.test.ts` 39 项 + smoke +6，未发现移植偏差），本地开发改跑云端 Worker（`npm run dev`）；smoke 生成物已不入库 | 2774aeb / ad391a6 |
| M8 余项（依赖漏洞） | ✅ **根目录与 cloud 的 `npm audit` 均为 0**：去掉 `@cloudflare/vite-plugin`；Tailwind 3→4（braces 等无修复版的依赖随 v3 一并移除，页面外观逐元素核对不变）；cloud 用 `overrides` 把 sharp 提到修复版 0.35.5 | ad391a6 / 5545e30 / 23d9c79 |

**C1 轮换步骤（已于 2026-10-08 完成，留作下次轮换参考）**：
1. osu! 网站 → 设置 → OAuth → 应用 70202 → 重置 client secret；
2. 生成新的中继密钥（任意 48 位以上随机串）；
3. 更新三处：Cloudflare Worker secret（`OSU_CLIENT_SECRET`、`OSU_RELAY_KEY`）、Vercel 中继环境变量
   （`OSU_CLIENT_SECRET`、`RELAY_KEY`，改完重新部署）、本机配置（当时为 `cloud/relay/relay.env`，现已迁至 `C:/Users/<user>/AppData/Local/osu-sound-library/relay/relay.env`）；
4. 轮换后 git 历史里的旧值即作废，无需改写历史。

---

## 一、严重（1）

以下第一至第六节为2026-10-08初次发现及当时建议的历史记录，不能作为当前仍未修复的清单；最新实现与待上线状态见上方最新修复状态。

### C1 生产 OAuth 密钥与中继密钥明文入库
- 位置：`cloud/relay/relay-service.ps1:12-13`、`cloud/relay/start-relay.bat:9,11`；git 首个提交 120f039 起即在历史中。
- 内容：osu! 线上应用（clientId 70202）的 `OSU_CLIENT_SECRET` 与 `RELAY_KEY` 明文。
- 现状：线上 Worker secret 里配置了 `OSU_EXCHANGE_RELAY` / `OSU_RELAY_KEY`——**生产登录正走中继**，仓库里的中继密钥大概率就是现役值。仓库目前无 remote（未公开推送），部署产物里不含该密钥（已核）。
- 风险：任何拿到仓库副本（打包、交接、日后推 GitHub）的人可冒用本站 osu! 应用身份、调用中继。
- DeepSec 对应：`hardcoded_secret_*`（客户端密钥被敏感赋值规则命中；`RELAY_KEY` 变量名不在 DeepSec 词表里，属规则漏检，人工补出）。
- 处置：① 到 osu! 账号设置 → OAuth 重置 client secret；② 重新生成中继密钥；③ 用新值 `wrangler secret put` 更新 Worker、更新中继环境；④ 两个脚本改为读本机未入库的 `.env`；⑤ 因尚无 remote，可安全改写历史彻底清除（改写前需确认）。

## 二、高（3）

### H1 越权访问：私有 / 下架 / 待审 / 驳回库的音频可被任何人取走（IDOR）
- 位置：`cloud/src/worker.ts:540-549` `GET /community/:id/*`、`worker.ts:490-504` `GET /api/libraries/:id/file/download`。
- 两处都只检查「库存在且非官方」，没有 `canSeeLibrary`（同文件的整库 zip 下载 `zipDownload.ts:19` 有）。库 id 是递增整数，音效路径大多是标准名（如 `soft-hitnormal.wav`），可直接遍历。管理员「隐藏/下架」后音频仍可流式访问，下架形同虚设。
- DeepSec 对应：L3 `l3_missing_authentication`；Spear 手册 API 安全（BOLA/IDOR）。

### H2 审核绕过：过审后可整库换内容
- 位置：`cloud/src/uploads.ts:511-585` `publishCommunityVersion`、`libraries.ts:276` `apiRestoreVersion`。
- 发布新版本 / 恢复旧版本都不会把库打回 `pending`，即使后台设为 `reviewMode=all`。先传一份合规内容过审，再发新版本即可替换为任意内容。
- DeepSec 对应：Spear 手册「业务逻辑漏洞」。

### H3 被暂停（suspended）的账号仍能发布内容
- 位置：以下写端点只有 `requireAuth`、缺 `statusGuard`：`uploads.ts:591` 发版本、`libraries.ts:276` 恢复版本、`libraries.ts:92` 改库信息、`libraries.ts:125` 删库、`libraries.ts:151` 改封面、`uploads.ts:329` 中止分片、`recs.ts:95` 删推荐。
- 与 H2 叠加：被暂停的用户仍可向已公开的库推送新内容，暂停机制对最关键的写操作无效。

## 三、中（10）

### M1 全站没有任何限流
- `cloud/src` 内无任何限流实现。评论（每条还会给库主发通知）、举报、收藏/关注切换、推荐（每次都用本站 client credentials 调 osu! API，可被刷到本站应用被 osu! 限流/封禁）、上传、未登录的 `/api/stats/play` 都可无限刷。
- DeepSec 对应：L3 `l3_missing_rate_limiting`。

### M2 `/api/stats/play` 未登录可无限写库
- 位置：`worker.ts:506-521` → `db.ts:1082 incrFileStat`。
- 只校验 libraryId 是整数、path ≤500 字符，不校验库 / 文件是否存在：每个新 path 插一行，`file_stats` 可被无限撑大，播放数可随意刷。下载计数（`worker.ts:482,499`）每个 Range 分片请求都 +1，也会虚高。

### M3 上传配额可绕过、无每用户上限
- 位置：`uploads.ts:261-276`。分片上传的大小上限只看客户端自报的 `size`，**不传 `size` 时整个检查被跳过**（`Number.isFinite(NaN)` 为 false）；分片大小与分片数（≤10000）均不复核总量；无每用户库数量 / 存储总量上限；未完成的分片依赖 R2 自动过期。可用来消耗 R2 存储费用。

### M4 私有 / 待审库的信息通过社交接口泄露
- 位置：`social.ts:76-97` 收藏只校验库存在 → 对任意 id 收藏后，`GET /api/favorites/mine`（`social.ts:114-154`）回显该库的名称、封面、库主 id；文件收藏同理回显库名。
- `social.ts:159` 评分、`social.ts:182` 评论只拦「下架」，私有 / 待审 / 驳回的库都能评分、评论（评论还会给库主发通知）。
- `worker.ts:399` 版本列表、`libraries.ts:196` 封面读取没有私有 / 下架门禁。
- 应统一改用 `canSeeLibrary`。

### M5 错误详情直接返回给客户端
- `worker.ts:754-757` 全局兜底返回 `err.message`（注释写「不泄露内部细节」，实际泄露）；`db.ts:44-46 fail()` 把 D1 原始报错拼进 message；另有 30 处 `json({ error: err.message })`（libraries/recs/social/uploads/server 等）。
- 线上实测：`/api/search?q=hit&sort=constructor` → `500 {"error":"D1_ERROR: near \"Object\": syntax error at offset 1132: SQLITE_ERROR"}`，暴露 SQL 结构与偏移。
- DeepSec 对应：`sast_information_leakage_error_details`（命中 32 处）。

### M6 会话令牌明文存库
- 位置：`db.ts:116-130`。`sessions.token` 存原值，数据库或日志一旦泄露即可直接冒充任何在线用户。建议只存 SHA-256 摘要（备份已排除 sessions 表，这点是对的）。

### M7 生产包里带着源码路径（来路不明的开发插件在生产构建里生效）
- `vite.config.ts` 无条件启用 `kimi-plugin-inspect-react`。它的 README 声称「仅 vite serve 生效」，实际构建也生效：线上 JS 里有 1,600+ 处 `code-path` 属性（如 `src\components\ui\slider.tsx:27:5`），DOM 上也会带。
- 这是脚手架遗留的小众包，在构建期用 Babel 改写全部源码，属于供应链信任问题。建议移除。
- DeepSec 对应：供应链（非主流包）+ 信息泄露。

### M8 开发工具链已知漏洞
- `npm audit`：根目录 23 个（高危 19 个：vite 开发服务器路径穿越 / `fs.deny` 绕过、rollup 任意文件写、postcss、js-yaml、picomatch 等），cloud 4 个（wrangler / miniflare / undici / sharp）。
- 生产 Worker 运行时依赖（7z-wasm / fflate / node-unrar-js / xz-decompress / bz2）无告警，影响面是开发机与构建环境。
- **2026-10-08 已清零**：audit fix 后余项（根 Tailwind 3 依赖链、cloud sharp）分别经 Tailwind 4 迁移与 sharp override
  消除，两处 `npm audit` 均为 0（见上方修复状态表）。

### M9 登录依赖外部中继
- 生产 OAuth 的 code 交换走中继（Worker secret `OSU_EXCHANGE_RELAY`）。（更正：自检当时以为是本机隧道；
  实测本机隧道已停用、线上回调仍可交换，当前可达的是 Vercel 版 `cloud/relay-vercel`。）中继挂掉即全站无法登录；
  client secret 同时存在于 Vercel 环境变量。
- 中继本身：密钥比较非常数时间（`osu-exchange-relay.mjs:83`）、请求体无大小上限（`:87`）。
- `cloudflared.exe`（55MB）直接入库，无校验和与来源记录；`current-url.txt` 也入库。

### M10 备份恢复先删后验，坏包会清空表
- 位置：`adminOps.ts:986-999`。先 `DELETE FROM table`，再校验列名 / 行结构；校验失败直接返回 422，该表（以及之前已处理的表）数据已丢。整个过程也不是原子操作。仅超级管理员可用，属误操作风险。

## 四、低（8）

| # | 问题 | 位置 |
| --- | --- | --- |
| L1 | 排序映射用原型链查找：`sort=constructor` / `libSort=__proto__` 触发 500（与 M5 叠加泄露 SQL）。应改 `Object.hasOwn` | `search.ts:91,139` |
| L2 | CSRF 只靠 `SameSite=Lax`，无 Origin 校验 / CSRF token；封面上传、备份恢复是 multipart「简单请求」。建议写操作加 Origin 校验作纵深防御 | 全部写端点 |
| L3 | OAuth state cookie 用后不清 | `auth.ts:243-262` |
| L4 | uploadId / 分片 key 不绑定上传者（UUID 不可猜，纵深防御） | `uploads.ts:197,284,308` |
| L5 | 试听板 mapping 值长度无上限，试听板 / 评论 / 推荐数量无上限 | `social.ts:351-386` |
| L6 | 管理员角色不受 statusGuard 约束（被暂停的管理员仍可操作后台） | `guards.ts:111-125` |
| L7 | 旧 `server/`（Express 原型，未部署、只监听 127.0.0.1）保留同类错误泄露写法；`cloud/.smoke/*.bundle.mjs` 等构建产物入库。建议清理 | `server/`、`cloud/.smoke/` |
| L8 | 缺 `Permissions-Policy`；`style-src 'unsafe-inline'`（提示级）。HSTS：`.dev` 顶级域整体 HSTS 预加载，无需单独设置 | `worker.ts:728-748` |

## 五、已核实没有问题的项（覆盖面说明）

- **SQL 注入**：D1 查询全部参数化；动态片段来自白名单（排序映射、表名白名单 + 列名正则）。DeepSec `sast_sql_*` 的 11 处命中逐条复核均为误报（拼接的是常量 / 占位符）。
- **XSS**：前端无 `dangerouslySetInnerHTML` / `innerHTML` / `document.write`；封禁页 HTML 已转义；CSP `script-src 'self'`；来源链接服务端限定 http/https。
- **路径穿越 / 压缩包**：`safeRelPath` 与 `zipGuard` 拒绝 NUL、`..`、编码绕过、盘符、绝对路径；拒可执行文件、条目 >5000、解压 >1GB、单文件 >100MB、压缩比炸弹；按真实字节复核。
- **上传内容**：音频按内容（魔数）校验；封面只收 jpg/png 且内容与扩展名一致、Content-Type 固定 → 无 SVG / HTML 存储型 XSS；全站 `nosniff`。
- **SSRF**：出站请求只发往写死的 osu.ppy.sh 地址，参数只取数字 id。
- **认证 / 会话**：OAuth state 有校验；会话 cookie 为 HttpOnly + Secure + SameSite=Lax；令牌用 `crypto.randomUUID`；假登录线上 404，Worker secret 中没有 `OSU_MOCK_AUTH`；封禁时删除全部会话。
- **管理后台**：全部 `/api/admin/*` 均有角色门禁（未登录线上实测 401）；角色变更仅限超级管理员，不能改自己、不能改其他超级管理员；备份不含 sessions 表；`backup/` 前缀没有公开路由。
- **点击劫持**：`X-Frame-Options: DENY` + `frame-ancestors 'none'`。
- **部署产物**：不含密钥、不发布 source map；开发专用资源（tmp-phase9、probe 页面）未发布（线上实测回落首页）。
- **供应链**：无拼写抢注（与 DeepSec 常见包表无编辑距离 1 的近似名）；无幻觉包（均可从 npm 解析安装）；入库的 7zz / unrar wasm 与 npm 包逐字节一致。
- **Agent 安全**：项目不含 LLM / Agent 功能，DeepSec 的提示注入 / 工具滥用 / 数据外泄规则不适用。

## 六、建议处理顺序

1. **C1**：轮换密钥（需你本人在 osu! 后台操作）→ 脚本改读本机 `.env` → 清历史。
2. **H1 / H2 / H3 + M4**：统一访问门禁（`canSeeLibrary`）、发版回审、写操作全部加 statusGuard。都是小改动，可补单测。
3. **M5 + L1**：统一错误出口（客户端只回通用文案，细节进日志）；排序映射用 `Object.hasOwn`。
4. **M1 / M2 / M3**：Cloudflare Rate Limiting 绑定或 D1 计数限流；stats 校验库与文件存在；上传按实际字节计量并设每用户配额。
5. **M7 / M8**：移除 inspect 插件；`npm audit fix` 升级工具链。
6. **M6 / M9 / M10** 与低危项按需排期。

## 七、2026-10-08 新增功能的安全设计：编辑器云端保存（`cloud/src/editorSaves.ts`）

用户要求新增云端保存时「保证网站的安全性」。设计时对照本文的既有结论，逐条落实（均有 smoke 断言，见「编辑器云端」12 项）：

| 面 | 做法 |
|---|---|
| 鉴权 | 全部端点 `requireAuth`，写操作 `requireWriter`（封禁 / 暂停 403）；跨站 Origin 拒绝（L2）与会话摘要存储（M6）沿用 |
| 越权 | 所有查询都带 `user_id`；别人的版本 / 文件一律 404，不区分「不存在」与「无权」；查缺接口只回本账号没有的哈希，不泄露他人是否持有同一文件 |
| 输入 | 哈希 `^[0-9a-f]{64}$`、版本 id UUID、fileKey `^[A-Za-z0-9_-]{1,64}$`、名称去控制字符且 ≤200 字、引用列表 ≤1000 且必须都已上传；服务端重算 SHA-256，与地址不符即 400、不落盘 |
| 配额（M3 同类） | 单文件50MB（先看Content-Length再看实际字节）、每人1GiB、100个文件×20版；管理员保留豁免。`editor_usage`正式实占加按账号／哈希原子写入预留及待清理残留统一判定，防止并发请求各自通过检查后超额；确认删除后释放。 |
| 限流（M1 同类） | 文件上传单独一个桶 `editor`（默认 600/分钟），其余走通用写桶；超额 429 + Retry-After |
| 内容投毒 | 下载一律 `application/octet-stream` + `Content-Disposition: attachment` + `Content-Security-Policy: sandbox` + `Cache-Control: private, no-store` + nosniff：上传的任何内容都不会被当网页执行、不会进共享缓存；新R2键 `editor/<uid>/objects/<sha>/<token>` 与兼容旧键 `editor/<uid>/<sha>` 均不在公开路由（`/sounds`、`/community`）的前缀下 |
| 回收 | 删版本／淘汰后只删不再被该账号任何版本引用的文件；账号锁与引用／删除门禁防止保存和回收竞争，过期／失败写入进入有界清理，R2确认删除前保留残留预算。 |
| D1 读取量 | 版本列表 ≤200 行；IN 列表按 90 分块（D1 绑定参数上限 100）；用量不扫全表 |

## 八、2026-10-09 省额度改造的安全设计（对照既有结论逐条核过）

| 改动 | 安全考虑 |
|---|---|
| 静态资源不经 Worker（`run_worker_first` 路径列表） | 安全头与 CSP 改由 `dist/_headers` 提供，内容与 Worker 共用 `cloud/src/securityHeaders.ts`，单测保证两边一致；`/api/*` 仍必须先进 Worker（否则登录跳转被 SPA 回退抢走），`tests/wranglerAssets.test.ts` 守护四个前缀 |
| 登录标记 cookie `osl_signed_in` | 非 HttpOnly、只含 `1`、与会话同寿命；**任何鉴权都不看它**，只决定前端要不要调 `/api/me`；伪造它只会让前端多问一次服务器 |
| 播放计数攒批 | 单条 n ≤ 10、一次 ≤ 30 条、总量再受播放桶限流（120 → 10 次 / 分钟 / IP）封顶，刷播放数的放大空间反而比原来小；不可见 / 不存在的条目跳过不写行（M2 不变） |
| 边缘缓存（Cache API） | 只缓存官方音效流、官方索引、公开设置——**与访问者身份无关且 Cache-Control 明确 public** 的响应；社区库音频与封面可见性会变，不进共享缓存，只有浏览器私有缓存 + ETag/304（H1 / M4 的门禁每次照常判定） |
| 条件请求 304 | 交给 R2 `onlyIf` 判断，门禁在判断之前（私有库仍 404）；304 不带正文 |
| 用量缓存 `user_storage_cache` | 改变占用的写路径都先清缓存再写，配额判定不会因缓存放过已超限的人；10 分钟兜底过期 |
| schema_meta | 只是版本号，不含用户数据；建表语句全部 IF NOT EXISTS，重复执行无副作用 |

## 九、2026-10-09 细分线快速加 / 删红绿线

纯前端编辑：只在本页内存里的谱面上加 / 删时间轴点（走既有撤销命令），不发请求、不新增接口、不读写存储；
浮窗文字全部是常量或数字（经 React 转义），没有 `innerHTML`；改动随用户自己按保存才落到本机 / 云端，沿用第七节的校验与限额。

## 十、2026-10-09 红 / 绿线区域标记

同样是纯前端：标记只存在页面内存（React state），不写进 .osu、本机缓存或云端存档，不发请求；批量修改走既有的
UpdateTimingPointCommand，只改音效组 / 序号 / 音量三项（数值仍受浮窗输入的 0 以上整数、5–100 限制），保存时沿用第七节的校验。

## 十一、2026-10-09 页面跳转加载动画 + 标签页图标

- 遮罩写在 index.html：只有 HTML + 内联 `<style>`（`style-src` 原本就允许 unsafe-inline），**没有内联脚本**，CSP 不用放宽（测试守着）；
  控制逻辑在打包后的同源模块里。脚本加载失败时 CSS 在 20s 后自己隐藏遮罩，不会把页面永久盖住。
- 图标是本站 `/favicon.svg`（`img-src 'self'` 内），测试保证不含脚本、事件属性、外部引用。
- 遮罩显示时 `pointer-events` 拦住点击，退场后放开；不读写任何存储、不发请求。

## 十二、2026-10-09 谱面附带文件原样保留（整蛊图加固）

- 只收 png / jpg / jpeg / osb 四类（白名单），其余类型忽略并写进导入报告；个数 500 / 单个 20MB / 总量 100MB 上限，防异常大包撑爆本机缓存与云端配额。
- 这些文件**只存、只原样导出，从不解析、不渲染、不执行**；存在本机 IndexedDB 与用户自己的云端存档（按内容哈希、仅本人可读，沿用第七节的校验与配额）。
- 导出 .osz 时包内路径逐段净化：去掉空段 / . / ..、盘符冒号等非法字符，包里不会出现跳出目录的路径（防解包方 zip-slip）；同名冲突跳过，不覆盖已有文件。
- 云端清单新字段可选，读回时校验为数组；老清单不受影响。
