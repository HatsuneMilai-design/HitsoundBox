# 当前项目安全检查报告

检查日期：2026-10-10。初次检查提交：`c6d5ac336d7b0f71b7ebbba8d6d271672a0dc5cb`；安全修复发布代码：`14271bc`。

## 结论

初次检查确认 **２ 项中等风险安全缺口，现已完成代码修复与隔离验证，并经用户明确授权上线**。DeepSec 原始扫描产生 １０ 条告警，复核后全部排除；这两项业务逻辑缺口来自补充源码审查和本地验证，不能说成是 DeepSec 自动检出的漏洞。

| 检查 | 结果 |
| --- | --- |
| 用户提供的 DeepSec TUI ＋官方 Python 核心 | ２４９ 个受控源码／配置文件；１０ 条原始告警，０ 条确认 |
| DeepSec supply-chain | ０ 条告警 |
| 根目录／cloud npm 官方依赖审计 | 两者均为０个已知漏洞 |
| 当前受控文本的密钥模式检查 | ４２１ 个文件，０个候选 |
| 构建产物／少量生产静态路径检查 | 未发现秘密、开发谱面或诊断页实际暴露 |
| 定向安全回归 | １６／１６ 通过 |
| 补充业务安全验证 | ２ 项确认缺口，跨站 Origin 负对照返回４０３ |

以上为初次检查记录：当时没有修改业务源码、升级项目依赖或部署，没有对生产写入测试数据或执行压力测试。随后按用户要求完成下述修复，原始告警、复现结果与源码清单保留不变。

## 修复与验收（2026-10-10）

分片任务新增用户绑定的 D1 账本。创建任务用单条条件写入原子预留声明容量，个人用量判定包含未清理任务；每账号最多３个任务。每片必须符合固定１０ＭＢ及末片剩余长度，超量请求取消读取，完成前校验全部片号、ETag、总长及最新单包上限。已成功片重试直接返回原结果，不再次写 R2。

part／complete／abort 共用状态锁与令牌，处理中最长３０分钟、任务总寿命１小时。完成、取消、失败及后续请求触发的过期回收先中止／删除 R2，再释放预留；清理故障保留记录与预算供重试。逐片请求使用独立限流桶，默认每账号或匿名 IP 每分钟３００次，计数异常拒绝逐片上传。过期查询使用状态与期限复合索引；迁移 `0007` 幂等，首次运行自动补表，不对用户表级联，避免恢复备份时丢失上传账本。[R2 不存在上传的错误码说明](https://developers.cloudflare.com/r2/api/error-codes/)。

评论删除统一使用 `requireWriter`：暂停、封禁账号返回４０３且原评论保留，正常及警告状态的作者、管理员仍可删除。

| 验收 | 结果 |
| --- | --- |
| 新增定向安全单元测试 | ４文件／５７项通过，含并发、流取消、失败注入、过期与索引守卫 |
| 全量 vitest | １４０文件／２０１５项通过 |
| 隔离 Worker／D1／R2 smoke | １７１／１７１通过，含１１．５ＭＢ真实两片 ZIP 正常完成 |
| 构建、编辑器及新增测试 eslint、cloud typecheck | 全通过 |

修复前的真实 Worker 回归为１６３通过／１失败：谎报１００字节后上传超过１ＭＢ仍返回２００；修复后逐片返回４１３。评论单元回归修复前８项失败，修复后所有暂停／封禁角色均被阻止。以上为发布前隔离验收，未对生产执行写入漏洞探测。

边界：预留约束的是未清理的分片原包；扫描成功后的解压暂存继续采用原有１小时生命周期，不能说所有临时 R2 文件都已计入个人配额。既有 `key`／`uploadId`／`partSize` 接口合同保留；上线前已创建而没有 D1 记录的旧分片任务需重新上传。迁移与验证细节见 `TEST_REPORT.md` §2.2。

## 上线与生产验证（2026-10-10）

经用户明确授权发布 `14271bc`，生产 Worker 版本为 `4b2fe150-f4d6-4eff-bc50-f8dff65cdd7c`，回滚前版本为 `7ceb08d1-da35-4fec-928f-2b9ceee6c49b`。本次版本仅后端安全改动，前端仍引用 `index-D8hW61DE.js`；正常请求首次创建 multipart v2 账本表，没有对生产进行写入漏洞探测。

发布前后少量只读GET／HEAD证据见 [production-security-release-checks.json](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/security-audit/2026-10-10/production-security-release-checks.json)，采集脚本为同目录 `check-security-release-http.mjs`。健康、公开库列表、设置及四个SPA入口共７个GET均２００，官方４５／Lasse２４４２与公开设置不变；HTML哈希、CSP及index／react／wavesurfer资源不变，三个JS资源HEAD均２００ `text/javascript`。普通音频HEAD为２００ `audio/wav`／８３７１９字节，官方音频HEAD为２００ `audio/wav`。请求不带cookie／鉴权token，报告不保存秘密原文；版本字段由部署方提供。

新IAB临时标签页已实际渲染首页与编辑器并分别展开Lasse：官方４５置顶，Lasse２４４２下直接两类目录２１／２４２１。首页截图为同目录 `production-security-release-home.jpg`，DOM及控制台记录为 `production-security-release-browser.json`，未发现控制台警告或错误。Wrangler部署列表确认新版本承接１００％流量（发布于 `2026-10-10T04:12:57.437Z`）；未执行回滚。初次扫描与修复前复现记录继续保留如下。

## １．未完成的分片上传绕过应用层大小、配额和逐片限流

风险等级：中。攻击前提：普通已登录 osu! 用户。

`multipart/create` 检查客户端自报的大小与已建库用量；`multipart/part` 未累计真实上传字节，也未校验该上传会话的声明总量。逐片接口被全局写限流排除，未完成分片也没有进入个人存储用量。攻击者可故意不调用 complete，消耗暂存资源及上传操作额度。

本地复现：将单包上限和个人配额均设为１ＭＢ，create 声明１字节，随后上传２ＭＢ分片，接口返回２００，个人缓存用量仍为０。测试实例外发网络全部打桩，未向生产桶写入数据。

边界：complete 仍会按真实成品大小拒绝超限；R2 自身有限额和未完成上传过期机制，因此不能称为无限期或无限量存储。默认未完成分片七天过期，UploadPart 属于计费操作。[R2 上传说明](https://developers.cloudflare.com/r2/objects/upload-objects/)、[R2 计费说明](https://developers.cloudflare.com/r2/pricing/)。

代码证据：

- [创建上传](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/cloud/src/uploads.ts:289)
- [逐片上传](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/cloud/src/uploads.ts:310)
- [限流排除](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/cloud/src/worker.ts:692)
- [个人用量统计范围](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/cloud/src/quota.ts:25)

建议：维护绑定用户的上传记录，校验每片大小并累计／预留真实字节；限制活动上传数量和逐片请求；上传完成、取消、失败及过期后释放预留配额。工作量：中等。

## ２．被暂停的管理员仍能删除其他用户评论

风险等级：中。攻击前提：已经具有管理员身份，账号变为 suspended 后仍持有有效会话。普通用户无法借此删除其他用户评论。

评论删除接口只检查登录身份，然后按管理员角色放行，缺少账号状态门禁。同一暂停管理员会话访问后台接口返回４０３，但删除其他用户评论返回２００，数据库记录确实被删除。

证据：[apiCommentDelete](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/cloud/src/social.ts:225)。

建议：统一使用写操作状态门禁，并增加暂停管理员删除他人评论的回归场景。工作量：小。

两个确认问题的复现结果见 [backend-verification.json](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/security-audit/2026-10-10/backend-verification.json)。原始隔离脚本见 [backend-verification.mjs](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/security-audit/2026-10-10/backend-verification.mjs)；脚本使用本机项目依赖，并在自身目录生成隔离 Worker、WASM 和测试状态。

## DeepSec 执行与误报复核

用户提供文件：`C:/Users/<user>/Downloads/Programs/deepsec-tui-windows.exe`。

该文件与官方 v0.2.0 发布资产大小及 SHA-256 一致：`e96ae8a8572383f93c4035e351e6713b1c8627aebb12fe4f37a7693d12b5fe33`。对应官方 Python wheel SHA-256 为 `541a9eab8f22fefa8981ea1ac47217257e0262cc147d394fb13befd3a2551e40`。[官方发布](https://github.com/Unclecheng-li/DeepSec/releases/tag/v0.2.0)。

最初 TUI 报 Python core program not found。随后在本任务可写的隔离目录安装官方核心，设置 `DEEPSEC_PYTHON`、`DEEPSEC_CONFIG_DIR` 与 `DEEPSEC_HOME` 后，实际使用用户提供的 TUI 执行 `/shield scan <snapshot>`，终端收到１０条 finding 和 Scan completed 事件；同时使用对应 CLI 导出 JSON、SARIF。

扫描快照取自当前 git 受控文件的工作区字节，使用 DeepSec 默认源码筛选器；源码清单与 SHA-256 保存在 [source-manifest.json](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/security-audit/2026-10-10/source-manifest.json)。未把 node_modules、本机密钥文件或部署临时文件当作项目源码。默认规则未识别出的少数受控 smoke 脚本也纳入了扫描，并在复核时按测试用途排除。

执行范围为 `--layer all --no-remote-l3`，没有配置远程模型密钥或上传私有源码。该模式包括本地规则和本地语义启发式。[官方扫描说明](https://github.com/Unclecheng-li/DeepSec/blob/main/docs/shield-guide.md)。TUI 将含高风险原始告警的非零退出显示为 Failed；本次已得到 complete 事件和完整报告，因此此显示不能解释为扫描没有执行。

| 原始类别 | 数量 | 复核结论 |
| --- | ---: | --- |
| 严重：硬编码秘密 | ２ | smoke 测试中的 stub OAuth token／secret，占位凭据 |
| 高：SQL 注入 | ３ | SQL 结构由固定片段拼接，用户值参数绑定；迁移子查询为代码常量 |
| 中：信息泄露 | ５ | ４条属于本地测试返回／断言，１条是浏览器读取响应，并非服务端泄露异常 |

逐条判定见 [deepsec-triage.json](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/security-audit/2026-10-10/deepsec-triage.json)。原始告警保持未改，见 [deepsec-findings.json](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/security-audit/2026-10-10/deepsec-findings.json) 和 [deepsec-raw.sarif](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/security-audit/2026-10-10/deepsec-raw.sarif)。

## 覆盖范围与限制

依赖、当前受控密钥模式、构建产物与少量生产静态路径的详细结果见 [dependencies-assets-review.md](F:/KimiData/kimi/tasks/2026-09-29/20-02-11-60974c33/osu-sound-library/security-audit/2026-10-10/dependencies-assets-review.md)。不存在资源的２００响应已比对正文，确认为 SPA 首页回退，未当作文件暴露。

未发现可确认的匿名鉴权绕过、私有库内容越权、SQL 注入、路径穿越或真实凭据暴露。这是本次检查范围的结果，并不保证不存在其他漏洞。本版本扫描器对 TypeScript 的 L2 主要使用规则匹配；WASM 解压实现内部、完整 git 历史、真实 OAuth 外部链路和生产压力行为未做全面审计。

已明确接受的历史架构取舍 M9／L4 单列为检查边界，没有重新包装成新增高危问题。

初次检查建议（现已完成修复与回归并上线）：先修逐片资源控制与评论删除状态门禁，再用上述隔离场景守护修复；随后对新安全规则补自动化回归。
