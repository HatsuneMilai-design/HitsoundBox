# HitsoundBox 全量问题审计报告（2026-12-25）

> 本报告严格遵循 `.agents/skills/full-audit/SKILL.md` 4 层审计 SOP（确定性基线 → 6 组只读并发切片逆向 Sink 追踪 → Reduce 跨端联查与本地 Codex `gpt-6.3-astra` / `high` 只读独立交叉复核 → 报告落盘与人工停靠）生成。**审计全程保持源码零修改**，等待人工勾选确认后再按批次以 TDD（Red → Fix → Green）推进修复。

---

## 1. 审计范围与环境基线

- **扫描范围**：全仓 6 组切片均衡扫描（`packages/shared` + `desktop/` + `desktop/src-tauri/` + `desktop/scripts/` + `web/` + `web/cloud/`，全维度覆盖安全、数据一致性、并发竞态、跨端/云端契约、资源泄漏、逻辑边界、UI/动效规范与测试盲区）。
- **Git 基线**：分支 `main`，`HEAD = 6ac1722a`（`Release v2026.12.20`），当前工作区含 **116 项未提交修改/新增文件**（涵盖 Mascot 共享抽离、`MapsetToolsDialog`、桌面 `LocalHistory`、Timing/Queue 更新、Web 移动端布局与 `MobileBottomNav`、云端 `mascot*.ts` 等），本次扫描基于当前工作区实际内容执行。
- **AOCI 认知状态**：`aoci-hitsoundbox_aoci` 首次整库读取在 12/31 Chunks（约 38% 覆盖）因 `overview_snapshot_changed` 中断，且 `check_only` 报告工作区存在 195 项未对齐语义变更（`governance_aligned=false`）；本次扫描全部结论均以**直接源码实读与工具实证**为依据。

### 1.1 Layer 1 确定性基线结果摘要

| 检查项 | 命令 | 结果 | 耗时 | 关键输出摘要 |
| :--- | :--- | :--- | :--- | :--- |
| 共享 shim 校验 | `npm.cmd run verify:shared` | **PASS** (`exit=0`) | 1.8s | 双端转发 shim 与共享源码同步一致 |
| UI 组件库合规门禁 | `npm.cmd run verify:ui` | **PASS** (`exit=0`) | 1.9s | 未检出违规裸控件或原生 `alert`/`confirm`/`prompt` |
| 网页端全门禁 | `npm.cmd run verify:web` | **PASS** (`exit=0`) | 70.1s | lint 通过；**457 测试套件 / 6,832 用例全部通过**；Vite 生产构建通过（有 >500 kB chunk 体积提示） |
| 桌面端全门禁 | `npm.cmd run verify:desktop` | **PASS** (`exit=0`) | 166.0s | typecheck + lint + Vitest + Vite 构建 + `cargo fmt --check` 通过；Rust `--release` 测试 **206 passed / 0 failed / 3 ignored** |
| 云端 Worker 全门禁 | `npm.cmd run verify:cloud` | **PASS** (`exit=0`) | 45.4s | typecheck + build + 全部 workerd / smoke 套件通过（含 workshop-save 11/11、workshop-projects 9/9、editor-skins 14/14、shared-sounds 51/51、archive budgets 28/28） |
| Rust 静态体检 | `cargo clippy --manifest-path desktop/src-tauri/Cargo.toml --all-targets --locked` | **FAIL** (`exit=1`) | 37.5s | **2 处硬错误**（`beatmap_download.rs:1516, 1874` `clippy::unused_io_amount`）+ **14 条警告**（lib 9 条 + test 5 条），详见 `A14` |
| 依赖安全审计（桌面端） | `npm.cmd --prefix desktop audit [--omit=dev]` | **PASS** (`exit=0`) | 0.9s | **0 漏洞**（共 373 依赖：prod 83 / dev 291） |
| 依赖安全审计（网页端） | `npm.cmd --prefix web audit [--omit=dev]` | **PASS** (`exit=0`) | 1.4s | **0 漏洞**（共 401 依赖：prod 95 / dev 307） |
| 依赖安全审计（云端） | `npm.cmd --prefix web/cloud audit [--omit=dev]` | **PASS** (`exit=0`) | 1.0s | **0 漏洞**（共 153 依赖：prod 7 / dev 147） |
| 仓库卫生只读速查 | `batch_search` 全源码扫描 | **PASS** | <1s | 生产源码 **0** 硬编码凭据/私钥、**0** `dangerouslySetInnerHTML`/`innerHTML`/`eval`/`new Function`、**0** `TODO`/`FIXME`/`HACK`、测试集 **0** `.skip`/`.only`；仅 1 处 `@ts-expect-error`（`web/cloud/src/archiveReader.ts:28` 无类型 `7zz.umd.js`）及 64 处局部 `eslint-disable`（主要为 `no-control-regex` 与 `EditorView` `exhaustive-deps`） |

### 1.2 可选扩展外部工具探测状态表

| 工具 | 探测状态 | 处理说明 |
| :--- | :--- | :--- |
| `cargo clippy` | **已安装** (`0.1.100`) | 已执行（设置 `CARGO_TARGET_DIR` 至 `%LOCALAPPDATA%\HitsoundBox-build\target` 规避非 ASCII 路径），结果见 `A14` |
| `semgrep` | 未安装 | 按 SOP 跳过，未强制安装 |
| `knip` | 未安装 | 按 SOP 跳过，未强制安装 |
| `gitleaks` | 未安装 | 按 SOP 跳过，已用正则卫生速查兜底 |
| `cargo-audit` | 未安装 | 按 SOP 跳过（CI 中 `rust-advisories.yml` 负责） |
| `trivy` | 未安装 | 按 SOP 跳过，未强制安装 |

---

## 2. 发现总览（按严重度统计）

经 Layer 2 六切片 Reduce 去重归并 34 项核心候选 + Layer 1 确定性异常，并由本地 Codex（`gpt-6.3-astra` / `high` / `read-only`）逐条独立源码核验后：**11 项完全确认、21 项部分确认并精确收窄边界、2 项明确误报已剔除，另由 Codex 顺带补出 2 项真实跨文件遗漏（`A04` P1、`A15` 内含 `X02` P2）**。最终保留 **29 条可执行审计条目**：

| 严重度 | 数量 | 置信度分布 | 覆盖范围 |
| :--- | :---: | :--- | :--- |
| **P0** | **0** | — | 未发现证据充分的可直接远程利用 RCE / 任意 XSS / 越权脱库 / 不可逆全盘损坏漏洞 |
| **P1** | **13** | `[高置信]` 13 | `A01`–`A13`（本地数据与谱面编辑一致性、OTA 回滚守卫、跨账号内存隔离、客户端关闭/保存流、云端实时房/RAR 并发、导出生效语义、Mascot 误确认） |
| **P2** | **16** | `[已验证]` 1、`[高置信]` 15 | `A14`–`A29`（Rust clippy 错误、移动端底栏与隐藏选择器失配、双端导航/守卫/音频漂移、云端纵深安全与缓存头、发布脚本加固、测试盲区） |
| **总计** | **29** | `[已验证]` 1、`[高置信]` 28 | — |

**系统性风险一句话总结**：项目整体安全基线（DPAPI/Loopback 防护、SQLite 参数化、R2 原子配额、全量自动化门禁）较为扎实，当前主要风险集中在**四类跨边界接缝**：（1）外部输入/多步编辑状态机的字段与映射清洗不足（`.hsb` 私有字段注入、`mascotEditEngine` 多步时间点映射缺失、`local_save` 前导空格校验不自洽）；（2）生命周期与身份切换清理缺口（OTA 旧页延迟确认、`userSoundDownload` 切号注入、`DesktopShell` 退出死锁、`MascotWidgetCore` 回调/跨轮确认）；（3）云端共享资源与长连接限流护栏不均（`LiveRoomDO` 非 `ephemeral` 帧与 `authoritativeMap` 响应、`rarLock` 30s 租约无续期）；（4）近期未提交的 Mascot 共享化与 Web 移动端改造在 CSS 选择器、管理/工坊移动布局及双端行为同步上留有回归。

---

## 3. 待人工勾选修复清单（Checklist）

> 请审阅后告知本次需要修复的条目编号（或直接按第 6 节的 Batch 编号勾选），确认前不会修改任何业务源码。

| 勾选 | ID | 严重度 | 置信度 | 模块 | 位置 | 问题摘要 | 最小复现 / 建议修法 |
| :---: | :---: | :---: | :---: | :--- | :--- | :--- | :--- |
| [ ] | **A01** | **P1** | `[高置信]` | shared / desktop | `packages/shared/src/editor/persistence/hsbProjectArchive.ts:439-489`、`desktop/src/editor/persistence/projectFile.ts:107-133`、`desktop/src/editor/useImportExport.ts:1193-1202` | `.hsb` 导入未按白名单剥离桌面私有字段（`localFolderPath`/`localSourceFolder`/`localFolderName`/`cloudSyncedAt`/`sourceOsuFilename`），重开工程后恢复绑定并可覆写 Songs 内匹配目录，或触发 `localCache` 误清理 | 内存库导入恶意 `.hsb` → 重载 → 模拟本地保存；修法：在 `parseProjectFile` / `unpackHsbProject` 入库前参照 `cloudBundle.ts:cloudProject()` 显式剥离本机绑定与同步字段 |
| [ ] | **A02** | **P1** | `[高置信]` | rust | `desktop/src-tauri/src/local_save.rs:90-93, 206-244, 536-539, 951-967` | Windows NTFS 合法前导空格谱面目录被 `find_existing_folder_by_set_id` 匹配并写入 `SaveJournal`，但回滚 `restore_save_files` 与未提交谱面源保存因 `is_valid_existing_folder_name` 拒绝前导空格而永久卡死恢复 | 建前导空格目录并模拟覆盖中断再执行两次恢复；修法：统一匹配与回滚校验（允许合法前导空格或前置一致拒绝，仅禁尾随点/空格与控制字符） |
| [ ] | **A03** | **P1** | `[高置信]` | dual-end editor | `desktop/src/editor/beatmap/mascotEditEngine.ts:1028-1063, 1234-1268, 1427-1489`（同 `web/`） | Mascot 多步提案中：前置增删时间点后 `copy_hitsounds(includeTimingPoints:true)` 用工作下标索引旧 `liveRows` 篡改错误时间点；连续多步 `snap_objects` 捕获陈旧实时 `from` 时间被 `MoveObjectTimesCommand` 静默跳过 | 构造「删重叠绿线 + copy_hitsounds」及「双 snap_objects」提案对比预览与提交结果；修法：`copy_hitsounds` 改走 `workingToLiveTimingRow` 查找并按顺序链式推演 `from` 时间 |
| [ ] | **A04** | **P1** | `[高置信]` | dual-end editor | `desktop/src/editor/beatmap/mascotEditEngine.ts:769-774, 1052-1084, 1460-1465`（同 `web/`） | **Codex 补漏**：即使无数组下标偏移，`copy_hitsounds` 替换/追加工作时间点行后未同步更新 `workingToLiveTimingRow` WeakMap，后续 `edit_timing_points` 查不到实时行导致第二步编辑预览成功但提交静默丢失 | 同一提案对某绿线先 `copy_hitsounds` 再 `edit_timing_points(volume=60)`，断言真实行含两项改动；修法：替换行同步迁入 WeakMap、新增行合并进同一 `AddTimingPointCommand` |
| [ ] | **A05** | **P1** | `[高置信]` | rust / desktop | `desktop/src-tauri/src/frontend_ota.rs:805-840`、`desktop/src-tauri/src/commands.rs:2851-2856`、`desktop/src/desktop/frontendOta.ts:106-133`、`ClientSettingsPage.tsx:65-66, 591-599` | OTA 启动确认 `confirm_frontend_boot_ok` 未绑定当前激活版本/启动令牌，旧页延迟确认会误确认未加载的 `v2` 并 `prune()` 删掉唯一回退槽 `v1`；且 `applyFrontendOtaAndReload` 及设置页未复查原生更新优先级 | 模拟 `apply_pending(v2)` 后由 `v1` 发确认，断言不能改 `v2` 状态/删 `v1`；修法：确认接口校验当前页面已服务的 `bundleVersion`/boot token，并在重载刷盘前后复查 `nativeHasPriority()` |
| [ ] | **A06** | **P1** | `[高置信]` | dual-end lib | `desktop/src/lib/userSoundDownload.ts:445-463, 761`、`web/src/lib/userSoundDownload.ts:429-447` | 在途 `resolveLibraryFilesForTarget` 仅检 `AbortSignal` 未校验 `apiSessionVersion()`，账号切换后旧请求回调仍把账号 A 私有库文件列表写入账号 B/访客 `useStore.communityFiles`；桌面端托盘状态与 `lastDownloadContext` 亦未随切号重置 | 延迟账号 A 的 `fetchLibraryDetail` → 切账号 B → 完成旧请求，断言 store 与托盘不含 A 数据；修法：入口捕获 `apiSessionVersion` 并在落盘前校验，订阅账号变化自动中止并清空托盘与上下文 |
| [ ] | **A07** | **P1** | `[高置信]` | desktop shell | `desktop/src/desktop/DesktopShell.tsx:731-808` | 编辑器 `editorDirty=true` 且工坊存在未调度修改且 `canCache=false` 时，即使用户点「不保存退出」仍被 `flushWorkshopDraftIfMounted()` 强制阻断且无放弃工坊草稿路径；`executeFlushAndClose` 未用 `try/finally` 包裹 `destroyWindow()` 致异常后锁死关闭 | 模拟双脏 + 工坊 flush 失败点击「不保存退出」，以及 `destroyWindow` reject 后二次关闭；修法：不保存退出/失败时复用放弃工坊草稿确认路径，给 `closingInProgressRef` 加 `try/finally` |
| [ ] | **A08** | **P1** | `[高置信]` | desktop editor | `desktop/src/editor/EditorView.tsx:6116, 6158-6165` | 仅编辑 MIDI 轨（`midiMeta.dirty=true, history.dirty=false`）时 `isEditorDirty=true`，但关闭/OTA 触发 `flushBeforeClose(save: true)` 仅刷入 IndexedDB 就因 `!history.dirty` 提前返回，跳过 `saveNow()` 与本地 Songs 烘焙写出 | 仅改 MIDI 保持谱面未脏，发 `flushBeforeClose(true)`，断言触发 `saveNow` 烘焙写出；修法：当 `midiDirty` 为真时同样执行 `saveNowRef.current()` |
| [ ] | **A09** | **P1** | `[高置信]` | cloud DO | `web/cloud/src/liveRoom.ts:1457-1476, 1491-1504, 1635-1645, 1828-1867` | `LiveRoomDO` 非 `ephemeral` 帧（`op`/`rename`/`chat` 等）无独立速率限制即进入串行 `mutationTail` 并穿透缓存查 D1；被拒 `op` 响应回传最大 1.75 MB `authoritativeMap`，`rename` 无冷却全房广播 | Mock DO/D1/WS 断言高频被拒 `op`/`rename` 的限流、D1 查询次数与拒绝包体大小；修法：在入队 `mutationTail` 前对写/控制帧限流，按权限拒绝时不回传整张 `authoritativeMap`（或限频下发） |
| [ ] | **A10** | **P1** | `[高置信]` | cloud archive | `web/cloud/src/archiveReader.ts:235-264, 318-344`、`web/cloud/src/uploads.ts:124-163` | 全局单例 `node-unrar-js` 的 `rarLock` 为固定 30s TTL 无续期且 `extract()` 不校验所有权 `token`；多文件 RAR 在串行 D1+R2 扫描超 30s 后并发请求可抢锁覆写 `unrar.extractor` | 虚拟时钟推进 >30s 并创建双 RAR handle，断言失权旧 handle 被围栏拒绝；修法：每次 `extract()` 校验 `rarLock?.token === token` 并续期 TTL，失权立即抛错终止 |
| [ ] | **A11** | **P1** | `[高置信]` | dual-end live | `desktop/src/editor/live/liveSession.ts:3458-3467`（同 `web/src/editor/live/liveSession.ts:3457-3458`） | 主播响应镜像回退全量上传 `handleHostAssetFallback` 失败后未清除 `hostFullUploadStartedForMapId`，导致同一 `mapId` 后续全量回退重试被永久短路 | Mock 首次全量 R2 回退上传失败后再次收到同 `mapId` 回退信号，断言允许重试；修法：在 `catch` 失败路径重置 `hostFullUploadStartedForMapId`（仅当仍等于当前 `mapId`）并接入串行回退链 |
| [ ] | **A12** | **P1** | `[高置信]` | shared mascot | `packages/shared/src/components/mascot/MascotWidgetCore.tsx:669-676`、`mascotInteraction.ts:293-300` | 用户在改图提案后已转向其他普通话题，随后回复「好的 / 行 / ok」等日常词时，`sendMessageText` 回溯整段 24 条消息捞出旧 `pending` 提案并在同编辑上下文中直接自动应用 | 提案后插入一轮普通问答再发「好的」，断言不自动执行旧提案；修法：仅当最后一条助手消息即为当前 `pending` 提案且 `view === 'editor'` 时才允许口语直接确认 |
| [ ] | **A13** | **P1** | `[高置信]` | dual-end export | `desktop/src/editor/export/oszExport.ts:214-224, 249-260, 342-349`（同 `web/src/editor/export/oszExport.ts:203, 223-233, 321`） | `sampleFiles` 中 `source.kind === 'library'` 槽位未加入 `reservedSampleNames` 且使用自动加后缀的 `claim()`，当主音轨与槽位同名（如 `normal-hitnormal.mp3`）时被静默重命名为 `-2` 致 osu! 槽位失效 | 构造主音轨与 `library` 槽位同名谱面导出 `.osz` 校验条目名；修法：将 `library` 槽位目标文件名纳入 `reservedSampleNames` 并与其他类型保持一致的冲突阻断 |
| [ ] | **A14** | **P2** | `[已验证]` | rust | `desktop/src-tauri/src/beatmap_download.rs:1516, 1874` 及 8 个 Rust 文件 | `cargo clippy --all-targets --locked` 失败：2 处测试 `socket.read(&mut request).await.unwrap()` 触发 `#[deny(clippy::unused_io_amount)]` 错误，另有 14 条 clippy 警告（`scanner.rs`, `commands.rs`, `local_sound_cache.rs`, `midi_timbres.rs`, `net_proxy.rs`, `server.rs`, `timing_anlyz.rs`, `user_sound_download.rs`, `startup_splash.rs`） | 直接重跑 `cargo clippy --all-targets --locked` 复现；修法：两处测试显式处理读长度并清理 14 条警告直至 `clippy` 全绿 |
| [ ] | **A15** | **P2** | `[高置信]` | shared mascot | `packages/shared/src/components/mascot/MascotWidgetCore.tsx:295-308, 317-326, 333, 453-469, 577-584`、`MascotRichCards.tsx:314-321`、双端 `MascotWidget.tsx` | Mascot 生命周期与交互组合缺陷：父组件重渲染因内联 `releaseAudition` 掐断试听（S2-01）；窄屏 `resize` 强制折叠未清音频/抽屉/预览（S2-03）；卸载未中止 SSE（S2-04）；冷却期次生提醒被 `announcedIssuesRef` 永久吞掉（S2-06）；应用失败回退 `pending` 但预览授权已消费致二次点确认必拒（Codex `X02`） | 用受控 Audio/Bridge 写 5 组生命周期单测；修法：用 ref 解耦 cleanup、`onResize` 仅跨阈值调用 `collapseMascot()`、卸载中止 `abortRef`、冷却通过后再 `add(sig)`、应用失败清除旧 `editPreview` 或自动重预览 |
| [ ] | **A16** | **P2** | `[高置信]` | web mobile | `web/src/styles/lazer.css:356-365` | `<600px` 隐藏看板娘写了不存在的 `.hsb-mascot-collapsed-dock` 与 `.hsb-mascot-chat-drawer`（真实为 `.hsb-mascot-collapsed-pill` / `.hsb-mascot-drawer`），导致收起胶囊与底栏重叠且点击后弹出无立绘孤立气泡/抽屉 | 390px 视口断言 `.hsb-mascot-collapsed-pill` 与 `.hsb-mascot-drawer` 不可见；修法：修正 CSS 类名（补齐 `.hsb-mascot-bubble`/menu/settings）或 `<600px` 直接条件不挂载 |
| [ ] | **A17** | **P2** | `[高置信]` | web mobile | `web/src/components/TopBar.tsx:28-36`、`AdminPage.tsx:513`、`LicensesPage.css:394`、`WorkshopPage.tsx:459, 491`、`WorkshopPage.css:568-579` | Web `<600px`：`/admin` 漏出 `redesigned` 列表致三重导航挤压且主内容被底栏遮挡；`LicensesPage` 未留 `env(safe-area-inset-bottom)`；`WorkshopPage` 调参 Tab 点「从音效库选音」时目标在 `display: none` 祖先内完全无响应 | 390px 视口断言 `/admin` 单底栏+底边距、工坊点选音自动切至 `workspace` Tab；修法：补入 `'admin'`、统一 `var(--hsb-mobile-nav-height)`、工坊点选音同步 `setMobileTab('workspace')` |
| [ ] | **A18** | **P2** | `[高置信]` | shared / dual-end | `packages/shared/src/lib/leaveGuard.ts:8-22`、`desktop/src/editor/EditorView.tsx:3407-3427`、双端 `App.tsx:216-226`、`web/src/editor/ui/EditorAccountMenu.tsx:22-24, 65-83` | 单槽 `leaveGuard` 在桌面 Keep-Alive 下从工坊切回编辑器后丢失编辑器守卫；双端 `EditorTransferGate` 先登记 `requestOpenTransfer` 再调用 `setView('editor')` 致取消后仍残留触发；Web `EditorAccountMenu` 重复调 `requestLeave` 致「暂存本机并离开」弹两次 `LeaveDialog` | 补 3 组单测覆盖守卫栈恢复、取消跳转不消费 transfer、账户菜单仅弹 1 次确认；修法：改守卫栈/按活跃视图注册、将 `requestOpenTransfer` 移入 `navigateAfterLeave` 回调、`EditorAccountMenu` 站内跳转直调 `setView` |
| [ ] | **A19** | **P2** | `[高置信]` | dual-end live | `desktop/src/editor/live/liveApi.ts:22-28, 159-163`、`web/src/editor/live/liveApi.ts:24-27` | `isDesktopLoopbackProxy()` 误读 `hitsoundboxDesktop?.localServer`（实际在 `shell.localServer`），导致桌面端带进度回调的单文件直播上传始终走 `uploadWithXhr` 绕过回环代理缓冲规避逻辑 | 构造真实 `DesktopBridge` 形状断言 `uploadLiveBlob(..., onProgress)` 走 `fetch`；修法：改用 `win?.hitsoundboxDesktop?.shell?.localServer` |
| [ ] | **A20** | **P2** | `[高置信]` | rust / desktop | `desktop/src-tauri/src/lib.rs:779`、`desktop/src-tauri/src/server.rs:1954-1975`、`DesktopShell.tsx:390-445`、`Sidebar.tsx:182, 415-452` | (a) `is_app_document_path` 拒绝含 `-` 的 `/admin/event-reviewers`（整页刷新/OTA reload 时被拒）；(b) `DesktopShell`/`Sidebar` 认证同步缺少 `generation` 单调判断且登出未统一走 `store.logout()`；(c) 代理上游 `Set-Cookie: osl_session` 轮换清 `session.user` 后未触发刷新通知（潜在兼容风险） | 测 `/admin/event-reviewers` 路由放行、倒序 generation 快照与轮换刷新；修法：`admin` 放行 `is_ascii_lowercase() \|\| ch == b'-'`、统一 generation 守卫与 `store.logout()`、轮换后触发异步 auth refresh |
| [ ] | **A21** | **P2** | `[高置信]` | cloud auth | `web/cloud/src/worker.ts:864-900, 1007-1008`、`web/cloud/src/auth.ts:368-381` | `GET /api/auth/osu/callback` 无独立限流且仅以未签名双提交 Cookie 校验 `state`，无法证明 `state` 由本服务端签发，存在消耗上游 OAuth / Relay 预算的纵深风险 | Mock OAuth 回调验证伪造双提交 Cookie 被签名校验或限流拦截；修法：对 `state` 做服务端 HMAC 签名（含时间戳）并对 `/api/auth/osu*` 加入按 IP 限流 |
| [ ] | **A22** | **P2** | `[高置信]` | cloud policy | `web/cloud/src/ownerFiles.ts:75-78, 185-202`、`adminOps.ts:351-362`、`eventPosts.ts:325-333, 374-378`、`admin.ts:169-189` | 策略校验不一致：库主单文件追加未读动态 `allowedFormats`；管理员单文件替换跳过 `audioFileProblem`；普通用户建空 `mod_queues` 即可解锁 `event_media` 上传且评论引用可免孤儿清理；`apiAdminUserStatus` 未校验配置态未提权 `OSU_SUPER_ADMINS` | 补策略一致性单测；修法：统一校验 `allowedFormats` 与 `audioFileProblem`、收紧 `event_media` 队列门槛与评论区 GC 豁免、`apiAdminUserStatus` 同步校验 `OSU_SUPER_ADMINS` |
| [ ] | **A23** | **P2** | `[高置信]` | cloud security | `web/cloud/src/guards.ts:16-20`、`auth.ts:524`、`social.ts:214, 449`、`admin.ts`、`adminOps.ts`、`securityHeaders.ts:39-42`、`siteEvents.ts:172-185, 437-449` | 敏感 GET（`/api/me`、`/api/libraries/mine`、`/api/notifications`、`/api/admin/*` 等）缺 `Cache-Control: private, no-store` 且 `_headers` 缺 `/sw.js` 的 `no-cache` 规则；`SiteEventsDO` 向匿名 WS 广播私有/待审/下架库的 `libraryId` | 敏感 GET 头契约测试 + 匿名 WS 过滤测试；修法：私有/后台 JSON 统一加 `private, no-store`、静态规则加 `/sw.js` `no-cache`、非公开库写事件改为定向推送 |
| [ ] | **A24** | **P2** | `[高置信]` | cloud stability | `web/cloud/src/mascot.ts:1469-1475, 1602-1627`、`liveRoom.ts:1360-1374, 1928-1944`、`worker.ts:605-610`、`adminOps.ts:564-582`、`migrations/0012_*.sql` | 封禁账号调用 Mascot 被 `sessionUser()` 折叠为游客额度绕过 `statusGuard` 403 且单请求上限达 7 次串行 LLM；`LiveRoomDO` 顶号漏清 3 个限流 Map；`GET /api/users/:osuId` 缺 `LIMIT`、`apiAdminReports` 存在 N+1 查询；存在两个 `0012_` 迁移文件 | 封禁账号 Mascot 返回 403 单测 + 顶号 Map 清理单测；修法：改用 `sessionSubjectForStatus()` 拦截 banned、约束单次总 LLM 补全上限、顶号时同步清理 3 个 Map、补 `LIMIT` 与批量 `IN` 查询 |
| [ ] | **A25** | **P2** | `[高置信]` | shared / dual-end export | `desktop/src/editor/midi/midiExport.ts:512-527, 814-819`、`mascotEditEngine.ts:264-273`、`packages/shared/src/editor/midi/cloudMidi.ts:29-35` | `midiExport` 伴随样本 `loadLibrarySample` 异常未单条隔离致整包导出中断；`patchRawOsuText` 对含逗号背景文件名裸用 `.split(',')` 损坏坐标；`packCloudMidi` 对 `source: 'library'` 音色仅查 IDB 不回退 `entryKey` 致跨端导入 `.hsb` 后无法云存档 | 构造 `loadLibrarySample` reject、含逗号背景 raw `.osu` 与无 IDB 样本的 library 音色用例；修法：逐条 `try/catch` 降级、复用引号感知 `splitEventFields`、`packCloudMidi` 回退拉取 `entryKey` |
| [ ] | **A26** | **P2** | `[高置信]` | shared UI | `packages/shared/src/components/ui/hsb-slider-view.tsx:41-43, 66-75`、`TimingPointPopover.tsx:155-167`、`EventPostEditorModal.tsx:139-201, 650-715`、`MascotWidgetCore.tsx`、`MascotWidget.css`、`AdminOperationsPanel.tsx:29-54` | `HsbSlider` React 19 passive `onWheel` + 未验非有限 `max` + `TimingPointPopover` 滚轮调 SV 未折叠批处理；`EventPostEditorModal` 并发贴图提前解 `busy`/程序插文本越 40k/视频 Enter 缺 IME；`MascotWidgetCore` 刷新后记忆无法清空、`Esc`/pointerCancel/性能模式与 `SegmentedControl` 规范缺口；`AdminOperationsPanel` 卸载缺 abort | 为各组件补交互与边界单测；修法：`HsbSlider` 改非 passive 原生 wheel 监听并校验 `max`、弹窗改并发计数器、按规范补齐 `SegmentedControl`/性能模式/abort |
| [ ] | **A27** | **P2** | `[高置信]` | dual-end / web | `desktop/src/editor/EditorQueuePanel.tsx:577-609`（同 `web/`）、`web/src/editor/EditorView.tsx:1107-1115`、`web/src/editor/midi/midiTimbreStore.ts:146-247`、`web/src/components/SoundCard.tsx`、`web/src/editor/audio/trackPlayer.ts:281`、`web/src/lib/audio/audition.ts:26`、`desktop/src/editor/hitsound/{audition,sampleCache}.ts`、双端 `lib/api.ts`、`mp3GaplessTrim.ts` | 双端 `EditorQueuePanel` 用当前页条数覆写全量 `counts` 且缺 `postId` 守卫；Web 缺窗口级文件拖放兜底、`midiTimbreStore` 跨挂载写竞态、`SoundCard` 仍用 `<audio>` 未与桌面 Web Audio 统一、iOS `AudioContext.state === 'interrupted'` 漏恢复；`audition.ts`/`sampleCache.ts` 停止清理、SSE `reader` 缺 `try/finally` 及 `mp3GaplessTrim` CRC16/Xing 边界 | 补分页计数/跨切活动单测、iOS `interrupted` 恢复单测与 `midiTimbreStore` 并发单测；按模块逐项对齐双端与清理资源 |
| [ ] | **A28** | **P2** | `[高置信]` | rust / desktop | `desktop/scripts/publish-frontend-ota.mjs:20-43, 118-165`、`desktop/src-tauri/src/commands.rs:536-594`、`local_save.rs:270`、`lib.rs:327, 471`、`frontend_ota.rs:614`、`skins.rs`/`scanner.rs`/`server.rs:907`、`updater.ts:397`、`LocalBeatmapLibraryPage.tsx:313, 1007`、`liveMirror.ts:183`、`liveSession.ts:3924` | 发布与原生边界加固：OTA 发布脚本缺版本序/锁/降级与回读校验；`commands.rs` `canonicalize` 后未复验本地盘符；`local_save.rs:270` 大小写路径比对致重复目录；`resolve_hitsound_root` 未适配 `--data-dir`/只读目录；`frontend_ota.rs:614` 裸 `.unwrap()`；`downloadAndInstallUpdate`/列表双击缺并发锁及 `fetchAssetBlobFromR2` 无 `Content-Length` 流式截断 | 补发布脚本单测、Windows 大小写/UNC 前缀单测及双击锁测试；逐项收紧边界 |
| [ ] | **A29** | **P2** | `[高置信]` | tests / tooling | `desktop/tests/changelog.test.ts:24, 54`、`web/tests/changelog.test.ts:45`、`scripts/verify-ui-library.mjs:100-163, 212-237`、`scripts/verify-shared-shims.mjs:69-72`、`web/tests/mobileLayout.test.ts:1-98` | 门禁与测试盲区：双端 `changelog.test.ts` 硬编码 `/^2026-/`（2027 年新增即红）且桌面端静默跳过审计覆盖校验；`verify-ui-library.mjs` 漏检 `<Input type="range|checkbox">` 与解构/强转原生弹窗、`verify-shared-shims.mjs` 漏检共享 CSS `@import`；`mobileLayout.test.ts` 仅纯文本断言未测真实 DOM | 放宽日期正则为 `/^\d{4}-\d{2}-\d{2}$/`，升级 `verify-ui-library.mjs` AST 规则与 `mobileLayout.test.ts` 组件/选择器实测 |

---

## 4. 分级问题详情（P0 → P1 → P2）

### 4.0 P0（0 项）

本轮审计及 Codex 独立复核均未发现证据充分的 P0 漏洞。

---

### 4.1 P1（13 项，均通过 Codex 独立复核）

#### `A01` `.hsb` 导入未剥离桌面私有绑定与同步字段（`P1` · `[高置信]`）
- **位置**：`packages/shared/src/editor/persistence/hsbProjectArchive.ts:439-489`、`desktop/src/editor/persistence/projectFile.ts:107-133`、`desktop/src/editor/useImportExport.ts:1193-1202, 1233`、`desktop/src/editor/useProjectOps.ts:835, 1174-1179`、`desktop/src-tauri/src/local_save.rs:269-279`、`desktop/src/editor/persistence/localCache.ts:18-19, 45-53`
- **影响面**：桌面端（及 Web 端共享的 `projectFile.ts` / `hsbProjectArchive.ts`）。
- **触发路径**：外部构造 `.hsb` 在 `manifest.json` 的 `project` 内携带 `localFolderPath`、`localSourceFolder`、`localFolderName`、`cloudSyncedAt`、`difficultySet.entries[*].sourceOsuFilename` → `unpackHsbProject()` + `parseProjectFile()` 未按白名单裁剪，直接将原对象写入 IndexedDB `projects`/`snapshots` → 导入当次因 `applyBeatmapData()` 未传绑定参数不会立即触发，但用户**重新打开/刷新桌面端加载该工程**后，`useProjectOps.ts:1174-1179` 会从记录恢复 `localFolderPathRef`/`legacyFolderNameRef`；随后执行 `Ctrl+S` 保存到客户端 Songs 目录时，`local_save.rs:269-279` 在满足根目录安全检查且目标目录无 SetID 或同 SetID 时会直接覆盖对应目录；另注入极大 `cloudSyncedAt` 可使 `localCache.ts` 在无 MIDI 且非当前恢复项时将其误判为已云同步而自动清理。
- **Codex 交叉复核结论**：`PARTIAL → P1`。确认私有字段透传、重载恢复绑定及 `cloudSyncedAt` 持久恢复；同时明确排除“导入即刻继承”与“绕过源目录授权”（`sourceGeneration` 护栏有效），准确收窄为**重载后 client Songs 目录误绑定与缓存误清理**。
- **复现 / 验证思路**：在内存工程库导入含伪造 `localFolderPath` 与 `cloudSyncedAt` 的 `.hsb`，执行重载与模拟本地保存/启动清理，断言外部工程不继承任何本机绑定或云同步时间戳。

#### `A02` Rust `local_save.rs` 前导空格目录匹配与回滚校验不自洽（`P1` · `[高置信]`）
- **位置**：`desktop/src-tauri/src/local_save.rs:90-93, 206-244, 260-279, 536-539, 800-805, 951-967`
- **影响面**：桌面端本地谱面保存与崩溃恢复机制。
- **触发路径**：NTFS 允许目录名以空格开头（如 `" 12345 Artist - Title"`）。`find_existing_folder_by_set_id`（L206-244）按 `BeatmapSetID` 命中该目录并写入 `SaveJournal.folder` 开始覆盖移动原文件；若中途遇文件占用/磁盘满/崩溃进入 `restore_save_files`（L536-539），`is_valid_existing_folder_name`（L90-93）因 `trimmed != name` 直接报错拒绝回滚，导致每次启动 `recover_locked` 持续失败、原文件滞留暂存区；同时对未提交谱面（`BeatmapSetID <= 0`）执行源目录保存时，`resolve_target_folder`（L260-279）与 `save_beatmap_zip_to_source`（L951-967）也会拒绝写入。
- **Codex 交叉复核结论**：`CONFIRMED → P1`。确认回滚失败经 `recover_locked()` 错误传播会持续阻塞后续恢复与保存。
- **复现 / 验证思路**：在临时目录创建 `" 12345 Artist - Title"` 谱面夹，模拟覆盖中断后连续运行两次恢复，验证原文件完整还原。

#### `A03` `mascotEditEngine.ts` 多步骤提案时间点下标错位与连续 `snap_objects` 陈旧 `from`（`P1` · `[高置信]`）
- **位置**：`desktop/src/editor/beatmap/mascotEditEngine.ts:1028-1063, 1234-1268, 1427-1489`（及 `web/src/editor/beatmap/mascotEditEngine.ts` 同位置）、`desktop/src/editor/history/commands.ts:193-197, 351-354`、`desktop/src/editor/timeline/objectTimeDrag.ts:34-60`
- **影响面**：双端编辑器 AI 辅助改图。
- **触发路径**：
  1. 同一提案先执行删除/插入时间点（如 `fix_issues(['overlapping_green_lines'])` 或 `edit_timing_points` 改变 `dstBeatmap.timingPoints` 长度/顺序），再执行 `copy_hitsounds(includeTimingPoints: true)`：L1060 直接以工作数组下标 `matchedIdx` 读取变更前的 `liveRows[matchedIdx]`，而 `UpdateTimingPointCommand` 又将目标行 ID 写回更新对象，实际提交时直接篡改错误的时间点（可能误改红线）。
  2. 同一提案含多步 `snap_objects` 时，`MoveObjectTimesCommand` 构造期从尚未修改的 `liveBeatmap` 捕获 `from.time`，前一步移动对象后，第二步因 `canApplyObjectTime` 要求严格匹配 `from` 而被静默跳过。
- **Codex 交叉复核结论**：`PARTIAL → P1`（两项核心路径 `CONFIRMED / P1`；原候选中的“只读兄弟难度无回滚”经核查 `EditorView.tsx:3432-3436, 6473-6490` 正常 UI 路径有上下文同步与复查，降为防御纵深加固一并修复）。
- **复现 / 验证思路**：单测构造「删重复绿线 + `copy_hitsounds(includeTimingPoints:true)`」与「双 `snap_objects`」提案，断言提交后实时模型与预览快照完全一致且单次 Undo 可完整还原。

#### `A04` （Codex 补漏）`mascotEditEngine.ts` `copy_hitsounds` 后再编辑同一时间点行静默丢失（`P1` · `[高置信]`）
- **位置**：`desktop/src/editor/beatmap/mascotEditEngine.ts:769-774, 1052-1084, 1460-1465`（及 `web/src/editor/beatmap/mascotEditEngine.ts:1060-1063, 1460-1465`）
- **影响面**：双端编辑器 AI 辅助改图。
- **触发路径**：即使没有任何数组下标偏移，同一提案第一步 `copy_hitsounds(includeTimingPoints: true)` 命中并替换了工作绿线对象（L1052-1064）或追加新行（L1080-1084），但未把新工作行对象登记回 `workingToLiveTimingRow` WeakMap；第二步 `edit_timing_points`（L1460-1465）通过 WeakMap 查找实时行失败，仅修改模拟对象而不生成有效实时命令，导致预览显示两步均成功但实际提交丢失第二步修改。
- **Codex 交叉复核结论**：`CONFIRMED → P1`（Codex 独立深度审查新增发现）。
- **复现 / 验证思路**：固定一条绿线，同一提案先 `copy_hitsounds` 修改 `sampleSet`、再 `edit_timing_points` 将 `volume` 改为 60，断言提交后的真实行同时包含两项变更。

#### `A05` 桌面前端 OTA 确认缺少版本绑定（可删回退槽）及应用期缺少原生更新互斥复查（`P1` · `[高置信]`）
- **位置**：`desktop/src-tauri/src/frontend_ota.rs:458-479, 529-544, 805-840`、`desktop/src-tauri/src/commands.rs:2845-2856`、`desktop/src/desktop/frontendOta.ts:106-133`、`desktop/src/desktop/ClientSettingsPage.tsx:65-66, 591-599`
- **影响面**：桌面端热更新回滚可靠性与原生安装稳定性。
- **触发路径**：
  1. `apply_pending()` 在当前进程即将重载前立即将 `active_bundle` 切至 `v2`（未确认态）；`confirm_frontend_boot_ok` 不接收也不校验任何 `bundle_version` 或启动代次令牌，若旧页 `v1` 延迟/重试发出的确认在重载前到达，直接把未加载的 `v2` 标为已确认并调用 `prune()` 删除唯一回退槽 `v1`，一旦 `v2` 白屏将彻底丧失自动回滚能力。
  2. `applyFrontendOtaAndReload()` 在最长 60s 刷盘前后未复查 `nativeHasPriority()`；且设置页在静默发现的原生更新已进入下载/安装中若关闭自动检查开关，会错误暴露 OTA「立即刷新」按钮，触发 `window.location.reload()` 打断原生安装。
- **Codex 交叉复核结论**：`PARTIAL → P1`（确认 (a) 为高优真实回滚绕过、(b) 成立；将 (c) 非 `/assets/` 3600s 缓存记为关联 P2 运行态验证项）。
- **复现 / 验证思路**：Rust 单测模拟 `apply_pending(v2)` 后提交旧版本确认令牌，断言被拒绝且 `slots/v1` 保留；前端单测模拟刷盘期间原生进入 `downloading`/`installing`，断言中止 OTA 刷新。

#### `A06` 双端 `userSoundDownload.ts` 切号后向新会话 `communityFiles` 注入旧账号私有库与残留托盘状态（`P1` · `[高置信]`）
- **位置**：`desktop/src/lib/userSoundDownload.ts:124-128, 445-463, 761`、`web/src/lib/userSoundDownload.ts:429-447`、`desktop/src/pages/ProfilePage.tsx:352-355`
- **影响面**：桌面端与网页端账号隔离。
- **触发路径**：账号 A 在个人主页批量下载含自有私有库的音效合集 → `resolveLibraryFilesForTarget()` 并发请求 `fetchLibraryDetail(lib.id)` → 请求在途时切到账号 B/登出（`store.ts` 清空 `communityFiles` 并递增 `apiSessionVersion`）→ 旧 Promise 完成时仅检 `signal.aborted` 未校验 `apiSessionVersion()`，直接 `useStore.setState({ communityFiles: { ...s.communityFiles, [lib.id]: entries } })` 污染新会话内存；同时下载任务不随切号中止，桌面端 `currentState` 与模块级 `lastDownloadContext` 持续留在托盘供新账号点击打开目录或重试。
- **Codex 交叉复核结论**：`CONFIRMED → P1`（注：仅证实客户端内存/托盘状态隔离失效，未证实服务端越权下发私有文件；`lastDownloadContext` 为桌面端特有）。
- **复现 / 验证思路**：延迟账号 A 的 `fetchLibraryDetail`，切换账号 B 并 `resetApiSession()`，再 resolve 旧请求，断言 B 的 `useStore.getState().communityFiles` 与下载托盘状态均为空。

#### `A07` `DesktopShell` 编辑器脏态与工坊不可缓存叠加时关闭死锁及 `closingInProgressRef` 锁死（`P1` · `[高置信]`）
- **位置**：`desktop/src/desktop/DesktopShell.tsx:731-808`、`desktop/src/pages/WorkshopPage.tsx:365-387`
- **影响面**：桌面端窗口关闭与退出体验。
- **触发路径**：Keep-Alive 编辑器有未保存修改（`editorDirty=true`），同时工坊存在未调度修改且本地 IDB 不可缓存（`canCache=false`）或刷盘失败 → 用户点击关闭打开 `DesktopExitOverlay(mode="dirty")` → 无论选择「保存并退出」还是「不保存退出」，均进入 `flushAllBeforeExitOrUpdate` 并强制要求 `flushWorkshopDraftIfMounted()` 返回 `true`；失败后直接返回 `false` 既不关闭也不给出工坊专用路径（L747-753）才有的「放弃草稿并退出」按钮，造成死锁；此外 `executeFlushAndClose` 未以 `try/finally` 保护 `await destroyWindow()`，若原生销毁异常，`closingInProgressRef` 永久停留在 `true` 吞掉所有后续退出操作。
- **Codex 交叉复核结论**：`CONFIRMED → P1`。
- **复现 / 验证思路**：单测模拟 `editorDirty=true` 且 `flushWorkshopDraft` 返回 `{ ok: false }`，点击「不保存退出」验证可放弃工坊草稿并关闭；模拟 `destroyWindow` 首次 reject 后验证二次关闭不再被锁死。

#### `A08` 桌面端仅 MIDI 轨道脏态下「保存并退出」跳过本地 Songs 烘焙写出（`P1` · `[高置信]`）
- **位置**：`desktop/src/editor/EditorView.tsx:1978-2002, 6116, 6158-6165`、`packages/shared/src/editor/midi/useMidiTrack.ts:44-49, 87-96`
- **影响面**：桌面端 MIDI 编曲保存一致性。
- **触发路径**：打开本地谱面后仅编辑 MIDI 轨道（`midiMeta.dirty === true, history.dirty === false`）→ `isEditorDirty` 为 `true` → 用户点击退出并选「保存并退出」（或 OTA 热更触发 `flushAllBeforeExitOrUpdate(true)`）→ `EditorView.tsx:6158-6165` 先调用 `flushMidiTrackRef.current()` 仅写入浏览器 IndexedDB，随即在 `if (!history.dirty) return midiOk` 提前返回，未调用 `saveNowRef.current()` 烘焙并写出到本地 Songs 目录（尽管 MIDI 数据仍在 IDB 中不会丢失，但本地谱面目录未更新，违背用户「保存并退出」预期）。
- **Codex 交叉复核结论**：`CONFIRMED → P1`。
- **复现 / 验证思路**：仅修改 MIDI 保持 `history.dirty=false`，派发 `flushBeforeClose(save: true)`，断言 `saveNow` 与本地文件夹保存/MIDI 烘焙均被触发。

#### `A09` `LiveRoomDO` 非 `ephemeral` 帧缺乏限流与拒绝 `op` 回传全量 `authoritativeMap`（`P1` · `[高置信]`）
- **位置**：`web/cloud/src/liveRoom.ts:767-779, 1457-1476, 1491-1504, 1635-1645, 1828-1867`、`web/cloud/src/liveAuthorization.ts:37-53`
- **影响面**：云端实时协作房间可用性与 D1/出口带宽成本。
- **触发路径**：`webSocketMessage` 仅对 `ephemeral`/`ping`/`rtc-signal` 做帧频限制；`op`/`rename`/`chat`/`map-snapshot` 等均无入队前限流，直接进入全房串行 `mutationTail` 且因 `allowCachedRoles=false` 每次触发 D1 `checkParticipants` 查询；对于无写权限成员发出的 `op` 帧，拒绝响应直接附带完整 `authoritativeMap`（最高 `1.75 MB`），`rename` 无冷却广播全房，`chat` 冷却检查也滞后于排队与 D1 查询。
- **Codex 交叉复核结论**：`PARTIAL → P1`（明确修正原候选关于角色语义的偏差：`liveAuthorization.ts:37-53` 中普通游客对应正常身份，`read` 对应被暂停非房主，房间编辑权限另由 `liveRoom.ts:1640-1642` 判定；不采信未经实测的精确放大倍数，但确认高成本消息处理与大包体拒绝响应属真实 P1 可用性缺陷）。
- **复现 / 验证思路**：Mock DO/D1/WS，对无写权限连接高频发送 `op`/`rename`/`chat`，断言入队前触发限流、D1 查询受控且拒绝响应不重复下发整张 `authoritativeMap`。

#### `A10` 云端 RAR 全局单例锁 `rarLock` 30s TTL 无续期且 `extract()` 无所有权围栏（`P1` · `[高置信]`）
- **位置**：`web/cloud/src/archiveReader.ts:235-264, 318-344`、`web/cloud/src/uploads.ts:124-163`、`web/cloud/node_modules/node-unrar-js/dist/js/unrar.singleton.js:10-16`
- **影响面**：云端 RAR 音效包上传扫描并发稳定性与租户隔离。
- **触发路径**：`node-unrar-js` 在同 Worker isolate 中共享模块级唯一 `unrar` WASM 实例及其 `unrar.extractor` 回调槽。`uploads.ts:124-163` 扫描最多 5,000 条目时逐文件串行执行 D1 租约/预留 + R2 写入，整体持锁时间可超过 `rarLock` 固定的 30s TTL；`extract()` 既不续期 TTL 也不校验 `rarLock?.token === token`（token 仅在 `close()` 时比较），30s 后同 isolate 并发到达的第二个 RAR 请求会合法抢锁并覆写 `unrar.extractor`，破坏前一个仍在进行中的解压器状态。
- **Codex 交叉复核结论**：`PARTIAL → P1`（确认共享实例与租约生命周期不一致、长耗时正常扫描即可破坏共享状态；跨租户持久化内容串扰尚未实测，但不影响 P1 定级）。
- **复现 / 验证思路**：使用虚拟时钟推进 >30s 并创建双 RAR handle，断言第二请求抢锁后第一 handle 调用 `extract()` 被所有权围栏明确拒绝而非触碰共享实例。

#### `A11` 双端 `liveSession.ts` 主播全量回退上传失败后永久锁死 `hostFullUploadStartedForMapId`（`P1` · `[高置信]`）
- **位置**：`desktop/src/editor/live/liveSession.ts:3458-3467`、`web/src/editor/live/liveSession.ts:3457-3458`
- **影响面**：双端直播镜像回退恢复能力。
- **触发路径**：镜像谱面房间收到无 `missingSamples`/`missingHashes` 的全量 `asset-fallback` 信号时，主播置位 `hostFullUploadStartedForMapId = mapId` 后异步调用 `uploadTasksToR2`；若本次上传因瞬时网络抖动超重试失败，`catch` 分支仅弹提示并清进度，**未复位 `hostFullUploadStartedForMapId`**，导致同一 `mapId` 下后续任何全量回退请求均在入口直接短路返回。
- **Codex 交叉复核结论**：`PARTIAL → P1`（确认同一地图的全量回退重试被永久阻断；同时确认 `liveSession.ts:3135-3149, 3416-3428` 已有准备期回退暂存与定向补传 `pendingFallbackTasks` 清理，故收窄为单地图全量回退锁死）。
- **复现 / 验证思路**：单测模拟 `uploadTasksToR2` 首次 reject 后再次向主播投递同 `mapId` 全量 `asset-fallback`，断言重新发起上传。

#### `A12` `MascotWidgetCore` 跨多轮普通对话后回复「好的」误自动应用旧改图提案（`P1` · `[高置信]`）
- **位置**：`packages/shared/src/components/mascot/MascotWidgetCore.tsx:669-676`、`packages/shared/src/components/mascot/mascotInteraction.ts:293-300`
- **影响面**：双端编辑器 AI 改图防误操作边界。
- **触发路径**：十云返回带 `editProposal` 的消息（`editStatus: 'pending'`）后，用户未点取消而是转聊其他话题（期间谱面未做其他修改，因此 `EditorView` 的上下文/提案身份守卫仍匹配）；用户回复日常词「好的 / 行 / 可以 / ok / yes」时，L669 用 `[...transcript].reverse().find(...)` 回溯整段最多 24 条历史，捞出多轮前残留的 `pending` 提案并直接执行 `handleConfirmEdit()` 改写谱面（若已切离编辑器页面，也会被拦截报错而非正常发送聊天）。
- **Codex 交叉复核结论**：`CONFIRMED → P1`（精确定位为同一编辑上下文内的旧会话意图误确认）。
- **复现 / 验证思路**：在存在 `pending` 提案后追加一条无提案普通问答，再发「好的」，断言走普通聊天且不调用 `editorBridge.applyEdit`。

#### `A13` 双端 `oszExport.ts` `library` 槽位样本与主音轨同名时被静默重命名为 `-2`（`P1` · `[高置信]`）
- **位置**：`desktop/src/editor/export/oszExport.ts:214-224, 249-260, 342-349`、`web/src/editor/export/oszExport.ts:203, 223-233, 321`
- **影响面**：双端 `.osz` 导出与桌面端本地保存。
- **触发路径**：谱面主音频文件名为 `normal-hitnormal.mp3`（或其他标准槽位名），且 `beatmap.sampleFiles` 对应槽位绑定了同扩展名 `source.kind === 'library'` 音效库样本 → 计算 `reservedSampleNames` 时 `library` 分支返回空数组 `[]`，绕过冲突检查 → 主音频先占用槽位名，随后 `library` 槽位调用会自动加序号的 `claim()` 被静默写成 `normal-hitnormal-2.mp3`，在 osu! 中无法被槽位机制识别且无告警。
- **Codex 交叉复核结论**：`CONFIRMED → P1`（确认固定槽位文件名被排除在预留检查外）。
- **复现 / 验证思路**：构造主音频 `normal-hitnormal.mp3` + `sampleFiles['normal-hitnormal'] = { kind: 'library', entryKey: 'a/b.mp3' }`，导出验证阻断冲突而非静默输出 `-2`。

---

### 4.2 P2（16 项）

- **`A14` Rust `cargo clippy --all-targets --locked` 编译失败与 14 条警告（`P2` · `[已验证]`）**
  - **位置**：`desktop/src-tauri/src/beatmap_download.rs:1516, 1874`（2 处 `#[deny(clippy::unused_io_amount)]` 错误），以及 `beatmap_index/scanner.rs:135`、`commands.rs:1740`、`local_sound_cache.rs:607`、`midi_timbres.rs:427`、`net_proxy.rs:445`、`server.rs:2005, 2423`、`timing_anlyz.rs:52`、`user_sound_download.rs:90, 689`、`startup_splash.rs:1210, 1286, 1288, 1289`（14 条警告）。
  - **说明**：虽未阻塞当前 `verify:desktop`（未跑 clippy），但破坏本地/CI 静态体检。修复成本极低，建议并入第一批顺手清零。

- **`A15` 共享 Mascot 生命周期、交互与二次确认授权缺陷（`P2` · `[高置信]`）**
  - **位置**：`packages/shared/src/components/mascot/MascotWidgetCore.tsx:295-308, 317-326, 333, 453-469, 577-584`、`MascotRichCards.tsx:314-321`、双端 `MascotWidget.tsx`（`desktop:118-119`, `web:91-92`）、双端 `EditorView.tsx`（`desktop:6473-6478`, `web:5987-5993`）。
  - **要点**：(1) 双端包装器内联传入 `releaseAudition` 致父组件任意重渲染触发 `useEffect` cleanup 掐断试听（S2-01）；(2) 窄屏 `resize`（如地址栏伸缩/软键盘）强制折叠未调用 `collapseMascot()` 遗留音频/抽屉/预览（S2-03）；(3) 卸载未中止 `abortRef` 在途 SSE（S2-04）；(4) 冷却期内到来的新问题先被写入 `announcedIssuesRef` 后 `break` 致永久跳过（S2-06）；(5) **Codex 补漏 `X02`**：应用改图因临时异常失败前已清空 `mascotPreviewRef` 预览授权，但卡片回退为 `pending` 且仍放开确认按钮，用户再点必被拒绝。

- **`A16` Web `<600px` 移动端隐藏看板娘 CSS 类名漂移（`P2` · `[高置信]`）**
  - **位置**：`web/src/styles/lazer.css:356-365`（对照 `MascotWidgetCore.tsx:997`、`MascotChatDrawer.tsx:125`）。
  - **要点**：`lazer.css` 仍写旧类名 `.hsb-mascot-collapsed-dock` 与 `.hsb-mascot-chat-drawer`，漏盖真实 `.hsb-mascot-collapsed-pill`、`.hsb-mascot-drawer`、`.hsb-mascot-bubble`、`.hsb-mascot-menu`、`.hsb-mascot-settings`，导致移动视口胶囊与 `MobileBottomNav` 叠压且点开后立绘隐藏而气泡/抽屉孤立浮出。

- **`A17` Web `<600px` `/admin` 三重导航遮挡、`LicensesPage` 安全区与 `WorkshopPage` 调参选音失效（`P2` · `[高置信]`）**
  - **位置**：`web/src/components/TopBar.tsx:28-36`、`TopBar.css:76-85`、`AdminPage.tsx:513`、`LicensesPage.css:394`、`WorkshopPage.tsx:459, 491`、`WorkshopPage.css:568-579`。
  - **要点**：`/admin` 漏出 `redesigned` 列表且缺 `var(--hsb-mobile-nav-height)` 底部预留；`LicensesPage` 写死 `64px` 漏 `env(safe-area-inset-bottom)`；`WorkshopPage` 移动端 `inspector` Tab 点击「从音效库选音」未切换 `mobileTab` 至 `workspace`，目标容器被 `display: none` 屏蔽。

- **`A18` `leaveGuard` 单槽覆盖、`EditorTransferGate` 提前投递与 Web `EditorAccountMenu` 双弹窗（`P2` · `[高置信]`）**
  - **位置**：`packages/shared/src/lib/leaveGuard.ts:8-22`、`desktop/src/editor/EditorView.tsx:3407-3427`、`desktop/src/pages/WorkshopPage.tsx:223-242`、双端 `App.tsx:216-226`、`web/src/editor/ui/EditorAccountMenu.tsx:22-24, 65-83`。
  - **要点**：桌面 Keep-Alive 从工坊切回编辑器后 `EditorView` 守卫（接收地图期间）永久丢失；双端 `EditorTransferGate` 先调 `requestOpenTransfer` 再调 `setView('editor')`，离开守卫取消后请求仍残留触发；Web `EditorAccountMenu` 将 `setView` 套入 `navigateWithGuard`，选「暂存本机并离开」不清除 `history.dirty` 触发两次 `LeaveDialog`。

- **`A19` 双端 `liveApi.ts` `isDesktopLoopbackProxy()` 误读 bridge 层级（`P2` · `[高置信]`）**
  - **位置**：`desktop/src/editor/live/liveApi.ts:22-28, 159-163`、`web/src/editor/live/liveApi.ts:24-27`、`desktop/src/lib/desktopBridge.ts:62-75`。
  - **要点**：误查顶层 `hitsoundboxDesktop?.localServer` 而非 `shell.localServer`，桌面端带 `onProgress` 的单文件上传始终落入 `uploadWithXhr`，违背回环代理避免整包缓冲假 100% 的设计初衷（批量上传不受影响）。

- **`A20` 桌面路由 `/admin/event-reviewers` 被拒、认证 `generation` 缺口与 Cookie 轮换同步（`P2` · `[高置信]`）**
  - **位置**：`desktop/src-tauri/src/lib.rs:626-631, 779`、`desktop/src-tauri/src/server.rs:1954-1975`、`desktop/src-tauri/src/auth.rs:724-727`、`desktop/src/desktop/DesktopShell.tsx:390-445`、`desktop/src/desktop/Sidebar.tsx:182, 415-452`。
  - **要点**：`is_app_document_path` 的 `"admin"` 分支仅允许 ASCII 小写字母，拒绝合法路由 `/admin/event-reviewers`（刷新或 OTA reload 时触发）；`DesktopShell`/`Sidebar` 写入认证快照未校验 `generation` 单调递增且侧栏登出未复用 `store.logout()`；`proxy_upstream` 遇到上游 `Set-Cookie: osl_session` 轮换清 `session.user` 后未触发刷新通知（当前云端未在常规 API 轮换，属潜在兼容缺口）。

- **`A21` 云端 OAuth 回调无独立限流与无服务端签名 `state` 绑定（`P2` · `[高置信]`）**
  - **位置**：`web/cloud/src/worker.ts:864-900, 1007-1008`、`web/cloud/src/auth.ts:368-381`。
  - **要点**：`GET /api/auth/osu/callback` 不在 `rateLimit()` 列表内且仅靠未签名双提交 Cookie 对比 `state`，建议补齐按 IP 限流与 HMAC 签名 `state` 防止无成本触发上游 OAuth/Relay 兑换请求。

- **`A22` 云端文件策略校验不一致、`event_media` 门槛与未提权超管边界（`P2` · `[高置信]`）**
  - **位置**：`web/cloud/src/ownerFiles.ts:75-78, 185-202`、`web/cloud/src/adminOps.ts:351-362`、`web/cloud/src/eventPosts.ts:325-333, 374-378`、`web/cloud/src/modQueues.ts:417-448`、`web/cloud/src/admin.ts:169-189`。
  - **要点**：`apiOwnerFileAdd` 硬编码 `AUDIO_RE` 忽略动态 `allowedFormats`；`apiAdminFileReplace` 跳过 `audioFileProblem` 音频内容检查；任意用户自助创建空 `mod_queues` 即可获 `event_media` 100 MiB 上传权限且评论区引用可豁免孤儿清理；`apiAdminUserStatus` 未识别尚未首次登录提权的 `OSU_SUPER_ADMINS`。

- **`A23` 云端敏感 GET 缺失 `Cache-Control: private, no-store`、`/sw.js` 缓存头与 `SiteEventsDO` 私有库 ID 广播（`P2` · `[高置信]`）**
  - **位置**：`web/cloud/src/guards.ts:16-20`、`auth.ts:524`、`worker.ts:454-534`、`social.ts:214, 440, 449, 585`、`admin.ts:37, 69, 103`、`adminOps.ts`、`changelogNotifications.ts:525`、`securityHeaders.ts:39-42`、`siteEvents.ts:172-185, 437-449, 610-617`。
  - **要点**：虽然 `edgeCache.ts` 与 `sw.js` 已避免边缘/SW 缓存 `/api/`，但终端浏览器与中间代理层仍缺 `private, no-store` 契约头；`_headers` 未对 `/sw.js` 显式加 `no-cache`；`SiteEventsDO` 广播非公开库写事件时向匿名连接暴露 `libraryId` 元数据。

- **`A24` 云端 Mascot 封禁降级/多轮调用上限、`LiveRoomDO` Map 泄漏与查询/迁移卫生（`P2` · `[高置信]`）**
  - **位置**：`web/cloud/src/mascot.ts:53-55, 1469-1475, 1602-1627`、`liveRoom.ts:1360-1374, 1928-1944`、`worker.ts:605-610`、`adminOps.ts:564-582`、`web/cloud/migrations/0012_*.sql`。
  - **要点**：封禁账号被 `sessionUser()` 折叠为 `null` 回落游客限流桶继续调用 DeepSeek，且单请求组合路径最高触发 7 次串行补全；`LiveRoomDO` 顶号替换连接仅清 `lastChatByClient` 漏清 3 个限流 Map；`GET /api/users/:osuId` 缺 `LIMIT`；`apiAdminReports` 循环内逐条查 D1（N+1）；存在两个 `0012_` 迁移文件。

- **`A25` MIDI 导出单样本容错、原始背景行逗号解析与云端 MIDI 音色 `entryKey` 回退（`P2` · `[高置信]`）**
  - **位置**：`desktop/src/editor/midi/midiExport.ts:512-527, 814-819`（同 `web/`）、`desktop/src/editor/beatmap/mascotEditEngine.ts:264-273`（同 `web/`）、`packages/shared/src/editor/midi/cloudMidi.ts:29-35`。
  - **要点**：`copyCompanions` → `loadLibrarySample` 缺少单样本异常降级（外层虽有捕获不会崩应用，但单条 404/离线会中止整包导出）；`patchRawOsuText` 对含逗号背景名用裸 `.split(',')` 破坏偏移字段；`packCloudMidi` 打包 `library` 音色仅读 IDB 不回退 `entryKey` 致跨端 `.hsb` 导入后阻断云存档。

- **`A26` 共享 UI 原语与弹窗边界（`HsbSlider`、`EventPostEditorModal`、`MascotWidgetCore`、`AdminOperationsPanel`）（`P2` · `[高置信]`）**
  - **位置**：`packages/shared/src/components/ui/hsb-slider-view.tsx:41-43, 66-75`、`TimingPointPopover.tsx:155-167`、`EventPostEditorModal.tsx:139-201, 650-715`、`MascotWidgetCore.tsx:232-233, 492-510, 888-950, 1175-1186`、`MascotWidget.css:44-61, 170, 843-855`、`HelpDialog.tsx:55-84`、`AdminOperationsPanel.tsx:29-54`、`app-select.tsx:164-175`。
  - **要点**：React 19 `onWheel` 为 passive 致 `preventDefault()` 失效且未校验非有限 `max`，`TimingPointPopover` 滚轮调 SV 缺批处理折叠；`EventPostEditorModal` 并发贴图提前解 `busy`、`insertSnippet` 越 40k（提交层仍拦截）、视频 Enter 缺 IME；`MascotWidgetCore` 刷新后历史记忆不可清空、`Esc` 未让步顶层弹窗、`pointercancel` 残吞点击、主动搭话频率未用 `SegmentedControl` 且性能模式漏关毛玻璃与汗滴动画；`AdminOperationsPanel` 缺卸载取消与序列号保护。

- **`A27` 队列分页计数覆写与 Web 编辑器/音频生命周期及双端同步细项（`P2` · `[高置信]`）**
  - **位置**：双端 `src/editor/EditorQueuePanel.tsx:577-609`、`web/src/editor/EditorView.tsx:1107-1115`、`web/src/editor/midi/midiTimbreStore.ts:146-247`、`web/src/components/SoundCard.tsx:76-188`、`web/src/editor/audio/trackPlayer.ts:281`、`web/src/lib/audio/audition.ts:26`、`desktop/src/editor/hitsound/{audition,sampleCache}.ts`、双端 `src/lib/api.ts:925/962`、`packages/shared/src/editor/audio/mp3GaplessTrim.ts:114-149, 373-384`、`web/src/styles/lazer.css:206-298`。
  - **要点**：`EditorQueuePanel` 修改状态后用当前页条数覆盖全量 `counts` 且缺 `postId` 校验；Web 缺 `window` 级未处理文件拖放兜底、`midiTimbreStore` 跨挂载写操作缺互斥与离页显式释放出口、`SoundCard` 仍用 `<audio>` 未迁移至桌面 Web Audio 架构、iOS WebKit `AudioContext.state === 'interrupted'` 未恢复；`audition.ts:185`/`sampleCache.ts:574` 取消与主动停止断连；双端 `mascotChatApi` SSE `reader` 缺 `try/finally`；`mp3GaplessTrim` 非 Chromium 下 CRC16 与无 LAME 标签 Xing 偏移边界；性能模式漏关 `.hsb-mobile-bottom-nav` 毛玻璃。

- **`A28` 桌面原生安全纵深、OTA 发布脚本与客户端交互竞态加固（`P2` · `[高置信]`）**
  - **位置**：`desktop/scripts/publish-frontend-ota.mjs:20-43, 118-165`、`desktop/src-tauri/src/commands.rs:536-594`、`local_save.rs:270`、`lib.rs:327, 471`、`frontend_ota.rs:614`、`beatmap_index/scanner.rs:580`、`skins.rs:505, 872, 980`、`server.rs:907, 1584-1588`、`desktop/src/desktop/updater.ts:397-436`、`LocalBeatmapLibraryPage.tsx:313, 1007`、`liveMirror.ts:183`、`liveSession.ts:3924`。
  - **要点**：OTA 发布脚本缺 `builtForShellVersion >= minShellVersion`、发布锁/防降级校验与上传回读；`commands.rs` `canonicalize` 后未复验本地盘符防 symlink→UNC；`local_save.rs:270` Windows 大小写 `Path::eq` 致重复目录；`resolve_hitsound_root` 未适配 `--data-dir` 与只读安装目录；`frontend_ota.rs:614` 裸 `.lock().unwrap()`；`lib.rs:327` 满 256 整表清空待导入授权；`server.rs:907` 206 Range 绕过 128 MiB 上限及非 `/assets/` 3600s 热更缓存边界；`downloadAndInstallUpdate` 与列表双击打开缺并发锁；`liveMirror` 复合层缺失检查与 `fetchAssetBlobFromR2` 无 `Content-Length` 流式截断。

- **`A29` 自动化门禁与回归测试盲区补齐（`P2` · `[高置信]`）**
  - **位置**：`desktop/tests/changelog.test.ts:24, 54`、`web/tests/changelog.test.ts:45`、`scripts/verify-ui-library.mjs:100-163, 212-237`、`scripts/verify-shared-shims.mjs:69-72`、`web/tests/mobileLayout.test.ts:1-98`。
  - **要点**：双端 `changelog.test.ts` 硬编码 `/^2026-\d{2}-\d{2}$/`（2027 年新增即红）且桌面端静默跳过覆盖校验；`verify-ui-library.mjs` 漏检 `<Input type="range|checkbox">` 与解构/强转原生弹窗、`verify-shared-shims.mjs` 漏检共享 CSS `@import`；`mobileLayout.test.ts` 仅纯文本断言未能发现 `A16`/`A17`。

---

### 4.3 Layer 3 去噪与误报排除记录（供追溯）

以下 4 项经 Layer 2 提出后在 Layer 3 Codex 独立源码复核中被证实为**误报或已有上游防护**，已从修复清单剔除或精确收窄：
1. **排除 `C23-9`（`EditorHistory.executeBatch` 通知顺序）**：`editorBeatmap.ts:254-261` 的 `endBatch` 合并发布事件，先提交历史让模型监听者观察到正确的 `revision`/`dirty`，未发现违反既有契约的损害。
2. **排除 `C23-11`（`beatmap_download.rs` >256 KiB 分片竞态）**：`beatmap_download.rs:1292-1307, 1329` 在单 `try_join_all` 轮询中 `await` 后重新读取最新 `end` 并同步裁剪更新 `current`，无异步让出，所需交错在当前调度模型下无法成立。
3. **排除 `S4-04` 子项「OTA `adminNotes` 对外泄露」**：云端 `web/cloud/src/desktopReleases.ts:209-212` 已调用 `separateDesktopReleaseNotes()` 过滤管理员说明后才对外返回。
4. **收窄 `C01` / `C05(b)` / `C21(S5-06)`**：排除 `.hsb` 导入即刻继承与源目录授权绕过（`sourceGeneration` 有效）、排除 `mascotEditEngine` 正常 UI 路径下只读兄弟难度无保护（`EditorView` 已同步并复查）、删除 `midiTimbreStore` 重复加载必然泄漏 ObjectURL 的过度断言（已有回收与 epoch 检查）。

---

## 5. 跨端与云端契约一致性核对

| 契约维度 | 涉及端 | 核对现状与漂移点 | 同步 / 拍板建议 |
| :--- | :--- | :--- | :--- |
| **直播副本 `.osz` 导出 `BeatmapSetID: -1`** | Desktop ↔ Web | 桌面端仅「保存到本地 Songs」执行 `unlinkLiveCopy`（`BeatmapSetID: -1`），桌面端与 Web 端普通 `.osz` 导出均保留原 `BeatmapSetID` | **需产品拍板**：是否将双端直播副本普通 `.osz` 导出统一解绑 `BeatmapSetID: -1`，防止玩家导入 osu! 覆盖原谱面集 |
| **`SoundCard` 音频试听内核** | Desktop ↔ Web | 桌面端已迁移至纯 Web Audio `startSoundCardPlayback`（支持音量增益/峰值归一/无 ObjectURL），Web 端仍保留 `<audio>` + `LazySoundAudio` | 建议将 Web 端 `SoundCard` 统一收口到共享 Web Audio 实现，消除 iOS 音量/手势与重播行为分叉 |
| **通知点击与跨端路由** | Desktop ↔ Web ↔ Rust | (1) 桌面 `Sidebar.tsx:332` 对 `map`/`transfer` 通知打开收件箱，而 Web/TopBar 复用的 `NotificationBell.tsx:135-156` 缺少该分支；(2) Rust `lib.rs:779` 拒绝 `/admin/event-reviewers` 而前端 `route.ts` 与云端 `safeNextPath` 均放行 | 补齐 `NotificationBell` 传图通知路由；放开 Rust `admin` 连字符校验 |
| **Mascot 编辑器联动细节** | Desktop ↔ Web ↔ Shared | Web `doSetBank` 发送 `${scope}:${bank}`、巡检防抖 800ms；桌面发送 `bank`、巡检防抖 450ms；Web `lazer.css` 隐藏类名漂移（`A16`） | 统一联动载荷与防抖参数，同步修正移动端隐藏逻辑 |
| **共享 shim 与规则文档** | Shared ↔ Desktop ↔ Web | `desktop/src/data/changelog.ts` 与 `web/src/data/changelog.ts` 均已收口为指向 `packages/shared/src/data/changelog.ts` 的 1 行 shim，但 `GEMINI.md` 仍将 `web/src/data/changelog.ts` 标为差异入口；`PlatformAdapter` 靠 `index.html` 独立 `<script>` 隐式注册 | 更新 `GEMINI.md` 过时标注；将 `import './platformAdapter'` 纳入 `main.tsx` 首行显式引入以防单测/异常加载漏注册 |
| **PWA SW 与云端缓存头** | Web SW ↔ Cloud | `sw.js` 正确绕过 `/api/`，但 `_headers` 未显式设 `/sw.js` `Cache-Control: no-cache`；`index.html` 引用 `/favicon.svg?v=5` 与 `sw.js` 预缓存 `/favicon.svg` 失配 | 在 `securityHeaders.ts` 增加 `/sw.js` `no-cache` 规则并同步 favicon 预缓存条目 |
| **编辑器 `EditorView.tsx` 同步漂移** | Desktop ↔ Web | Web 端缺少桌面端的 `window` 级文件拖放拦截、时间轴无障碍键盘导航与 `ref.current` 渲染期读取修复 | 在 Batch 4 将高价值体验修复同步回 Web 端（保持平台差异入口不整文件覆盖） |

---

## 6. 建议分批修复顺序（Batch Plan）

为严守低耦合、防回归与**前端样式只读锁**，建议按以下 4 个小批次顺序推进（每批走 TDD `Red → Fix → Green` + 对应端全门禁 + Codex `gpt-6.3-astra` / `high` 只读回归审查）：

### Batch 1 — 核心数据安全、谱面引擎与原生稳定性（优先清零高危 P1 + Clippy）
- **涵盖条目**：`A01`（`.hsb` 白名单剥离）、`A02`（Rust `local_save` 前导空格一致性）、`A03` + `A04`（双端 `mascotEditEngine` 多步时间点映射与连续吸附）、`A13`（双端 `oszExport` `library` 槽位预留）、`A14`（Rust `clippy` 2 错 + 14 警）。
- **受保护 UI 路径**：全部 `.css` 与前端布局/样式组件严格只读。
- **验收门禁**：`npm.cmd run verify:shared`、`npm.cmd run verify:desktop`、`npm.cmd run verify:web`、`cargo clippy --manifest-path desktop/src-tauri/Cargo.toml --all-targets --locked`。

### Batch 2 — 桌面更新回滚、退出/保存闭环与双端账号隔离
- **涵盖条目**：`A05`（OTA 版本绑定确认与原生优先级复查）、`A06`（双端 `userSoundDownload` 切号隔离与托盘重置）、`A07`（`DesktopShell` 双脏退出死锁与 `closingInProgressRef`）、`A08`（桌面仅 MIDI 脏态保存写出）、`A11`（双端 `liveSession` 全量回退复位）、`A12`（共享 `MascotWidgetCore` 跨轮「好的」误确认）、`A19`（双端 `liveApi` `shell.localServer`）、`A20`（`/admin/event-reviewers` 路由与认证 `generation` 同步）。
- **受保护 UI 路径**：仅改动逻辑与最小确认文案/按钮显隐，不改视觉样式表与布局结构。
- **验收门禁**：`npm.cmd run verify:shared`、`npm.cmd run verify:desktop`、`npm.cmd run verify:web`。

### Batch 3 — 云端 Worker / LiveRoomDO / Archive 安全与稳定性加固
- **涵盖条目**：`A09`（`LiveRoomDO` 非 `ephemeral` 帧限流与拒绝包瘦身）、`A10`（`archiveReader` `rarLock` 续期与 token 围栏）、`A21`（OAuth 回调限流与签名 `state`）、`A22`（文件格式/内容校验与 `event_media`/超管边界）、`A23`（敏感 GET `private, no-store`、`/sw.js` `no-cache`、`SiteEventsDO` 私有库过滤）、`A24`（Mascot 封禁拦截与轮次上限、DO Map 清理、`LIMIT`/批量查询）。
- **受保护 UI 路径**：全前端目录只读（仅改 `web/cloud/` 与对应测试）。
- **验收门禁**：`npm.cmd run verify:cloud`、`npm.cmd run verify:web`（云端单元测试）。

### Batch 4 — 移动端 UI 修复、共享组件/音频对齐、发布加固与门禁补盲（需显式授权触碰 UI/CSS）
- **涵盖条目**：`A15`（Mascot 5 项生命周期与 `X02`）、`A16` + `A17`（Web 移动端隐藏选择器、`/admin` 导航、安全区与工坊调参选音）、`A18`（`leaveGuard` 栈、transfer 顺序、双 `LeaveDialog`）、`A25`（MIDI 导出/逗号背景/云端音色回退）、`A26`（`HsbSlider`、`EventPostEditorModal` 等共享组件）、`A27`（队列计数与 Web 编辑器/音频对齐）、`A28`（OTA 发布脚本与原生纵深加固）、`A29`（`changelog.test.ts` 跨年、UI 门禁脚本与移动端真实渲染测试）。
- **UI 授权说明**：本批含 `A16`/`A17`/`A26` 样式与交互改动，执行前须获显式 UI 修改授权。
- **验收门禁**：`npm.cmd run test:all` + `cargo clippy --all-targets --locked`；全部稳定后再统一执行一次 `aoci_maintain`。

---

## 7. 后续处置状态跟踪表

> **处置完结记录（2026-12-25）**：全部 4 个批次（`A01`–`A29`）已通过 Swarm 多 Agent 并行推进落地、TDD 补测闭环，并经本地 Codex（`gpt-6.3-astra` / `high`，严格只读视角）连续 9 轮深度对抗复核与回归清零，最终以 **0 P0 / 0 P1（194/194 独立内存探针全部通过）** 正式放行；全仓库门禁 `npm.cmd run test:all`（含 `verify:shared`、`verify:ui`、`verify:web`、`verify:desktop`、`verify:cloud`）及 `cargo clippy --manifest-path desktop/src-tauri/Cargo.toml --all-targets --locked -- -D warnings` 均一次性全绿；4 项受保护红线文件（`README.md`、`web/public/sw.js`、`web/src/data/changelog.ts`、`desktop/src/lib/desktopBridge.ts`）全程未改动。

| ID | 批次 | 状态 | 回归测试 / 验证记录 | 备注 |
| :---: | :---: | :---: | :--- | :--- |
| `A01`–`A04`, `A13`–`A14` | Batch 1 | ✅ 已修复并验证 | 共享/双端单元测试 + `cargo clippy --all-targets --locked -- -D warnings`（0 错 0 警）+ Rust `--release` 224 通过 | `.hsb` 路径白名单、`local_save` 空白规范、`mascotEditEngine` 多步映射/吸附、`oszExport` `library` 槽位、Clippy 全清零 |
| `A05`–`A08`, `A11`–`A12`, `A19`–`A20` | Batch 2 | ✅ 已修复并验证 | 双端 Vitest（含 `publishFrontendOta.test.ts` 11/11、`liveSync.test.ts`、`liveHostSnapshot.test.ts`）+ Rust `server.rs`/`commands.rs`/`frontend_ota.rs` 单测 | OTA boot-token 协议声明与防误判、退出/保存闭环、切号隔离、协同直播全量回退与限流防回写/slot 重算全闭环 |
| `A09`–`A10`, `A21`–`A24` | Batch 3 | ✅ 已修复并验证 | `verify:cloud`（typecheck + Worker 构建 + 6 套 workerd 冒烟 330/330 通过）+ `web/tests/cloud/*` 全绿 | `LiveRoomDO` 非 `ephemeral` 限流与拒绝包瘦身、`archiveReader` `rarLock` 续期围栏、OAuth 签名 state、响应缓存头与 `SiteEventsDO` 私有过滤 |
| `A15`–`A18`, `A25`–`A29` | Batch 4 | ✅ 已修复并验证 | `verify:shared`（229 共享模块）+ `verify:ui` + `verify:web`（467/467 文件，6,933/6,933 用例）+ `verify:desktop`（138/138 文件，2,014/2,014 用例） | 移动端隐藏/导航/工坊交互、共享 UI/音频对齐、MIDI 导出、OTA 发布脚本加固、门禁脚本与跨年测试补盲 |
| 回归闭环（Wave 3–9） | Cross-Verify | ✅ 0 P0 / 0 P1 放行 | Codex `gpt-6.3-astra` / `high` 只读复核（9 轮累计清零全部 P0/P1；终审 194/194 探针通过）+ 最终 `npm.cmd run test:all` 全绿 | 覆盖 `liveSession` 限流/合批/撤销/同刻 slot 排序/断线重连/远端并发投影、OTA boot-token 声明、`server.rs` 只读资产与导航拆分 |
| 产品待拍板项 | 第 5 节 | ⏸️ 待产品拍板 | 未改动普通 `.osz` 导出既有逻辑 | 直播副本普通 `.osz` 导出是否与桌面端「保存到本地 Songs」统一解绑 `BeatmapSetID: -1`，留待用户确认 |
