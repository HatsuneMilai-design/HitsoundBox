# HitsoundBox 运行维护

## 本机低成本模式

网站和 Worker 已发布。现有 15 分钟维护与站点白名单 ZIP 继续运行。未创建独立 R2 桶，不向本地复制数据库或音效。没有启用付费通知或 GitHub 定时作业。本机巡检不产生 Actions 分钟或独立存储费，网站正常请求仍计入原账户。预算为每月新增 10 元，不能将阈值提醒当作账单硬上限。

Windows 任务 `HitsoundBox Local Monitor` 在当前用户登录时和每 5 分钟执行，关机、休眠或注销期间暂停。检查首页、基础接口和维护心跳。每小时检查官方音频和安装包的开头字节、Worker 当日用量及源桶最近维护结果。维护记录中近 75 分钟有错误或自动 ZIP 超过 26 小时未更新都算异常。仅通过本机 Wrangler 登录查询账户，需保持登录有效。

同项连续两次失败才发 Windows 通知，持续异常每 6 小时最多提醒一次，恢复后再通知一次。系统请勿打扰可能隐藏弹窗。状态文件位于 `%LOCALAPPDATA%\HitsoundBoxOps\monitor.json`，其中 at 为毫秒时间戳，attempts 为连续失败次数。仅在任务不存在时安装，移动项目目录或 Node 路径后需重新注册。

```powershell
Get-ScheduledTaskInfo -TaskName 'HitsoundBox Local Monitor'
node web/cloud/scripts/ops-local.mjs test-notice
Disable-ScheduledTask -TaskName 'HitsoundBox Local Monitor'
Enable-ScheduledTask -TaskName 'HitsoundBox Local Monitor'
# 首次安装
& .\web\cloud\scripts\install-local-monitor.ps1
```

## 预留的独立云备份与手动任务（未启用）

仓库只预留配置。以下步骤涉及生产发布、私有数据及可能产生费用的存储和 Actions 运行时间，需在安排上线时执行。

1. 创建独立私有桶 `osl-private-backups`，关闭公开访问，禁止网站静态路由指向该桶。保留旧快照，先评估存储和请求预算。相同账户中的两个桶仍有共同的账户风险。
2. 如需在运维中心显示归档状态，取消 `web/cloud/wrangler.toml` 中 OPS_VAULT 三行注释。R2 绑定会给 Worker 桶访问权限，代码只读 `reports/latest.json`。需要更强隔离时保持不绑定，直接在 Actions 查看结果。给 Worker 单独配置可接收 JSON POST 的 HTTPS 密钥 `OPS_WEBHOOK`，不写入仓库。
3. 在发布窗口部署 Web 和 Worker。现有 15 分钟触发器会自动运行新增维护。首次执行后用超级管理员打开 `/admin/operations`，核对时间及抽检。原 `/api/health` 只测进程，`/api/health/ready` 要求 D1 有音效记录、R2 可读、维护记录未满 45 分钟。
4. 只有确认费用限制和权限后才考虑配置下表。工作流没有定时触发器。手动运行需工作流存在于默认分支，选择 main 并显式设置 `OPS_ALLOW_MANUAL_RUN=true`。每次任务最多 15 分钟。此开关不会自动启用任何定时作业。

| 类型 | 名称 | 用途 |
| --- | --- | --- |
| Variables | CLOUDFLARE_ACCOUNT_ID | 站点所在账户 |
| Variables | OPS_AUDIO_PATH | 已发布、允许匿名播放的站内音频路径，以 /sounds/、/sounds-extra/ 或 /community/ 开头 |
| Variables | WORKER_BUDGET | 此脚本每天的请求预算，正整数，UTC 日界 |
| Variables | D1_BUDGET_BYTES、R2_BUDGET_BYTES | 数据库及源桶加备份桶的预算，单位字节，空值停用相应阈值 |
| Secrets | D1_EXPORT_TOKEN | 限定账户的 D1 查询及导出凭据 |
| Secrets | SOURCE_KEY_ID、SOURCE_SECRET | 仅源桶对象只读 S3 凭据 |
| Secrets | VAULT_KEY_ID、VAULT_SECRET | 仅私有备份桶对象读写 S3 凭据 |
| Secrets | ANALYTICS_TOKEN | 限定账户的分析只读凭据 |
| Secrets | OPS_WEBHOOK | 可选，与 Worker 分开配置。接收失败任务名称和运行 ID，未配置时查看 Actions 失败通知 |

## 值班检查

- 本机检查频率见上文。探测不执行安装包。
- 每 15 分钟巡检至多 6 条库记录，按主键继续，检查逻辑文件大小以及共享对象是否存在。异常 ID 在后台显示。手动抽检不改变定时进度。维护记录保留 100 次，后台显示最近 12 次。只有过期会话统计删除数。
- 每小时检查 UTC 当日 Worker 请求和执行异常。本机以每日 100,000 次为提醒基准，到达 80% 或累计至少 5 次异常且占比达 1% 时任务报错。此指标不含所有业务 HTTP 错误。独立备份脚本另查容量预算 80% 和源桶增长超过 25%。
- 北京时间 03:00 后首次维护生成站点白名单 ZIP，失败下次再试。与手动 ZIP 共用最近 10 份，受原有表数、行数及大小限制。后台可下载或手动创建。09:00 后生成过去 24 小时简报。Worker 异常通知间隔一小时，日报单独发送。
- 仅手动运行 archive 时执行独立归档。D1 导出普通业务表并重建搜索索引，临时 SQLite 执行恢复和完整性检查。导出含私人数据和会话，不放进公开工件。R2 枚举源桶，保存 sounds/、extra/、community/、shared-sounds/、data/。按 ETag、大小、修改时间复用未变内容，保留原对象元数据。校验共享指针，轮换抽读一个归档对象。写完清单和 SQL 且读回校验成功后更新 latest。容量警告可令任务在成功归档后报错。
- 每周复核错误趋势、待审举报、配额与依赖检查，使用测试账号走登录、上传、收藏、编辑保存和客户端更新。发布前另存备份，核对迁移和回滚，执行根目录测试。发布后观察探测和日志。
- 每月演练下述恢复流程并记录耗时和缺失项。未配置自动删除历史快照，需审核保留期限、隐私删除和费用。多个快照可共用同一内容，禁止按对象年龄直接清除 objects/。

## 隔离恢复演练

1. 使用只读备份凭据选定 `snapshots/<UTC日期>/<批次>/manifest.json`，最新批次可按 `reports/latest.json` 的 manifest 和 sha256 校验。读取清单 database 对应 SQL 并核对 sqlSha256。在全新隔离数据库中导入，核对用户数、库、文件数和搜索结果。后台恢复只接受站点 ZIP，独立 SQL 需单独导入。
2. 对清单 files 中每个原键，从 `objects/<sha256>` 读取并核对 SHA-256 和 identity[1] 字节数。先恢复 shared-sounds/sha256/，再向全新隔离桶按原键写入其他内容，传回 headers 中的 Metadata 与 HTTP 头。不能只复制指针正文。
3. 用隔离 Worker 验证播放、搜索、封面和下载。D1 与 R2 的读取时间并非同一事务，检查归档期间变更和缺失引用。工坊、活动附件、客户端安装包等不在上述前缀内的对象需另行保存。演练不覆盖生产，不让恢复的会话直接上线。

## 本地验证

在已安装 web 和 web/cloud 依赖的仓库根目录运行。Python 环境需 boto3==1.40.45。测试使用隔离数据和模拟请求。

```powershell
npm.cmd --prefix web run test -- tests/cloud/operations.test.ts
node --test web/cloud/scripts/test-ops-monitor.mjs
python -B web/cloud/scripts/test_ops_archive.py
npm.cmd --prefix web/cloud run smoke
```
