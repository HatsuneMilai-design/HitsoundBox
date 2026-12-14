# DeepSec 安全检查（2026-10-12）

本轮实际使用用户指定的 `C:/Users/<user>/Downloads/Programs/deepsec-tui-windows.exe` 完成扫描，并逐条复核告警。**DeepSec 的 11 条原始告警全部排除；补充源码检查及有界验证发现 2 项中风险问题，尚未修复。** 两项补充发现不能归为 DeepSec 自动检出的漏洞。

本轮只新增本目录审计证据，没有修改业务代码、部署、迁移数据库或向生产发送测试地图。生产验证仅有匿名只读首页 HEAD/GET。

## 结果

| 检查 | 本轮结果 |
| --- | --- |
| 用户指定 DeepSec TUI / 对应 0.2.0 核心 | 主扫描 307 文件，11 条告警：严重 2、高 3、中 6；逐条复核均为误报 |
| 扫描期间源码变化补查 | 2 文件补扫，其中 1 个新增文件；覆盖总计 308 个不同源码／配置路径，未出现新告警模式 |
| DeepSec supply-chain | 根目录及 cloud 两份 package.json，0 条告警 |
| npm audit | 根目录 0、cloud 0 条已知漏洞；包含开发依赖 |
| 补充发现 | HTTP 页面未强制 HTTPS；地图接收资源展开预算缺口，均评为中风险 |

### SEC-20261012-01：新域名允许明文 HTTP 页面，HTTPS 未设置 HSTS

**中风险，生产只读验证确认。** 在未被客户端自行升级 HTTPS 的访问中，HTTP 页面及其相对路径资源可被链路上的攻击者查看或篡改。不能因此推断已经发生攻击，也没有验证 HTTPS 会话 Cookie 被泄露。

2026-10-12 北京时间 23:51–23:53，未使用登录 Cookie、未开启跟随重定向：

- `HEAD https://hitsoundbox.com/` → **200**，没有 `Strict-Transport-Security`。
- `HEAD http://hitsoundbox.com/` → **200**，没有 `Location`。
- `GET http://hitsoundbox.com/` → **200**，实际返回 11,475 字节的站点 HTML，包含 `osu! Sound Library` 标题及相对 JS 入口 `/assets/index-B5xkbq-o.js`。

代码依据：`cloud/src/securityHeaders.ts:27-34` 的统一响应头没有 HSTS；`cloud/wrangler.toml:28-32` 静态资源直接由平台托管，单独在 Worker API 入口增加跳转不能覆盖首页。旧审计基于 `.dev` 预加载的取舍，不能沿用为新 `.com` 域的安全保证。

**建议处理**：优先在 Cloudflare 边缘对该正式站点启用 HTTP→HTTPS 跳转，再为 HTTPS 页面和 API 设置 HSTS。先核对作用域及各子域的 HTTPS 支持，逐步提高有效期。Cloudflare 的 [Always Use HTTPS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/) 和 [HSTS 文档](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/http-strict-transport-security/)说明了两项设置的作用与边界。上述为修复建议，本轮未改设置。

证据：[HTTPS 响应头](https-home-headers.txt)、[HTTP HEAD](http-home-headers.txt)、[HTTP GET](http-home-get-headers.txt)、[请求与正文哈希汇总](verification-summary.json)。没有进行中间人攻击演示。

### SEC-20261012-02：收到地图仅限制去重资源字节，缺少展开总量限制

**中风险，源码确认并完成小规模离线函数验证；未进行后端完整收发或浏览器崩溃测试。** 需要一个可发送地图的本站账号，并需要收件人主动接收。发送者可构造大量引用相同 SHA 的难度条目；下载缓存只计算一次资源字节，恢复过程却逐条重新解析并保留结果。放大输入会使接收方消耗过多内存与本机存储，有造成页面卡顿、接收失败或崩溃的风险。

证据链：

1. `cloud/src/editorSaves.ts:199-228,259-304` 对上传资源验证哈希、单 blob 大小、账号配额和所属关系，但创建版本不解析 manifest 内容。`validShaList:178-181` 的 1000 项上限限制唯一资源列表，不能限制清单内部的重复引用。
2. `cloud/src/editorTransfers.ts:82-108` 将发送者拥有的版本、manifest 和 blob 列表作为快照发送；权限和 pin 检查并未验证清单展开量。这些保护本身没有被绕过。
3. `src/editor/cloud/transferBundle.ts:52-67` 检查数组形状，但没有限制 `difficulties` 和命名资源数组的长度。`difficultySet.entries` 的 1000 项上限是另一个字段，未约束实际 `difficulties` 列表。
4. `transferBundle.ts:78-89` 按 SHA 缓存且仅累计唯一 blob 字节；`cloudBundle.ts:172-174` 对每条难度引用再次执行 `blob.text()`／`JSON.parse()`。相同内容可形成多个独立对象。
5. `useReceivedMap.ts:75-81` 恢复后进入资产准备与落盘；`useProjectOps.ts:316-327` 没有补充难度总量门槛；`transferBundle.ts:111-114` 逐项保存难度及资源。

**本轮有界实测**：2 个唯一 blob、64 个不同难度 ID 引用同一份 64 KiB 文本。下载总量 **72,403 字节**、实际取 blob **2 次**，`downloadReceivedMap` 校验通过并返回 **64 个独立解析对象**，累计还原文本 **4,194,304 字节（4 MiB）**，逻辑字节放大 **57.93 倍**。

该数字是还原文本总字节，不是实测进程 RSS。探针没有 HTTP、账号、数据库、IndexedDB 写入或生产请求；没有构造大规模崩溃输入。服务端可达性依据源码，未声称完成真实两账号攻击演示。

**建议处理**：在解析清单后、展开前，统一限制难度数、命名资源数、按引用累计的展开字节及对象数；验证难度 ID／文件名唯一性、清单与 difficultySet 一致性。按 SHA 复用解析结果时要避免可变对象共享，仍需展开预算；每轮解析／写入检查取消状态。保存／发送侧与接收侧应共用明确格式约束，防止直接 API 绕过正常前端打包规则。

证据：[有界离线探针](verify-transfer-budget.mjs)、[实际结果](transfer-budget-result.json)。复核命令：`node security-audit/2026-10-12/verify-transfer-budget.mjs`。

## DeepSec 告警复核

| 告警组 | 数量 | 判定 |
| --- | --- | --- |
| 硬编码凭据（原始严重） | 2 | `cloud/scripts/smoke.mjs` 的假 OAuth token／secret，均在本机 Miniflare stub 中使用 |
| SQL 拼接（原始高） | 3 | `db.ts` 两处只拼固定 SQL，用户值参数绑定；`libraryClassification.ts` 插值为固定子查询 |
| 错误详情（原始中） | 6 | 1 处本地探针固定错误、3 处测试读取鉴权响应、2 处前端读取错误 JSON，均未证明服务器泄露 |

服务端普通内部异常由 `guards.ts:27-29`、`worker.ts:989-991` 返回通用消息。带业务 `status` 的错误仍保留人工文案，不能据此宣称所有异常路径都已完成脱敏审计。测试探针只供 smoke 使用，正式构建入口为 `src/worker.ts`。

逐条 ID、扫描行号、实际行号、理由见 [deepsec-triage.json](deepsec-triage.json)。原始扫描标记 `verified:false`，没有改写为已确认漏洞。TUI 显示 `Scan completed: 11 finding(s)` 后因 CLI 对高／严重告警返回退出码 2 而显示 Failed，不能据此说扫描未执行。

## 执行与范围

- 用户 EXE SHA-256：`e96ae8a8572383f93c4035e351e6713b1c8627aebb12fe4f37a7693d12b5fe33`，与此前核验的 0.2.0 记录一致。复用的核心与保存的 wheel 逐文件比对，442 个包文件一致；wheel SHA-256：`541a9eab8f22fefa8981ea1ac47217257e0262cc147d394fb13befd3a2551e40`。[官方发布页](https://github.com/Unclecheng-li/DeepSec/releases/tag/v0.2.0)。
- `DEEPSEC_CONFIG_DIR`／`DEEPSEC_HOME` 指向本轮隔离目录；跳过远程 API 配置。TUI 实际执行 `/shield scan <source snapshot>`，对应 CLI 使用 `--layer all --no-remote-l3 --stream`。L3 为本地启发式，未使用远程模型，未将私有源码交给扫描器的外部 LLM。
- 取 Git 受控文件的实际工作区字节，应用 DeepSec 默认源码筛选；排除既往审计／UI证据、参考源码及文档目录。默认跳过测试、依赖、构建和锁文件；名称未被默认筛选识别的受控 smoke 文件仍纳入并人工分类。TOML、CSS、WASM 二进制不由该源码规则覆盖；依赖锁文件另通过 npm audit 核对。
- 开始时 HEAD 为 `11ed3f29523180cc0716d11d78f483b94f3aec42`。扫描期间另一个任务提交准确率显示修改至 `c4bde17f29f1b0262e46ab0e41161a123caf0745`；本轮保留其全部变更，对相比原快照变化／新增的 `cloud/scripts/smoke.mjs`、`src/lib/formatAccuracy.ts` 补扫。其他扫描路径哈希一致；最终 308 个路径的快照哈希与工作区相符。主快照是工作区字节，不伪称必然逐字等于开始时提交。
- 补扫产生 5 条与原有 smoke 告警相同的命中，均已复核；不是额外 5 个漏洞。见 [差异清单](source-delta-manifest.json)、[差异事件](deepsec-delta-events.jsonl)、[差异复核](deepsec-delta-triage.json)。
- 首次 npm／HTTP 请求因沙箱 DNS 限制失败，获得网络执行权限后的重试成功；失败未被当作网站或依赖漏洞。npm 未执行 install／audit fix，没有更改 lockfile。
- 未全面审计 Git 历史、WASM 解码器内部、第三方 OAuth 中继基础设施及所有竞态；未进行压力测试、生产业务写入或完整渗透测试。此次无高危确认不等于项目不存在其他安全问题。

原始证据：[源码清单与哈希](source-manifest.json)、[TUI 终端记录](deepsec-tui-transcript.txt)、[完整事件](deepsec-events.jsonl)、[JSON](deepsec-findings.json)、[SARIF](deepsec-raw.sarif)、[供应链规则](deepsec-supply-chain.json)、[根依赖审计](root-npm-audit.json)、[cloud 依赖审计](cloud-npm-audit.json)、[最终验证汇总](verification-summary.json)。
