---
name: full-audit
description: >-
  HitsoundBox 4-layer full-codebase audit SOP (deterministic baseline +
  fan-out/map-reduce read-only slice audit + Codex cross-verification & evidence
  triage + plan-first report and batched TDD remediation). Use whenever the user
  asks for a full-project scan, full codebase audit, pre-release health check,
  multi-module bug/security/stability sweep, or cross-end consistency audit
  ("全量扫描", "全仓库体检", "全面代码审计", "发版前大排查", "全量排查问题",
  "audit the whole repo"). Do NOT trigger for single-bug debugging, routine
  single-feature PR checks, or small style tweaks (use standard workflow and
  .agents/rules/self-verification.md instead).
---

# HitsoundBox 全量问题扫描与审计 SOP（4 层组合）

本 Skill 用于对 HitsoundBox（`packages/shared` + `desktop/` + Rust 原生层 + `web/` + `web/cloud/`）执行系统化、低误报、可落地的全量或大范围问题扫描。

核心设计原则：**先用确定性工具清空低成本硬伤，再用只读并发切片避免大模型全量上下文退化，最后用单次汇总 Codex 交叉复核压低误报，并在报告落盘后强制停靠等待人工勾选，严禁一把梭自动修改代码。**

---

## Phase 0：底图对齐与范围定界（只读）

1. **复用已有认知底图**：优先基于本仓库 `aoci-hitsoundbox` 认知索引与 `GEMINI.md` 边界开展审计，不要在未读索引前盲目整仓遍历文件。
2. **确认本次扫描边界**：如果用户未明确范围，先简短确认：
   - 扫描范围：全仓 6 组切片，还是仅限指定模块/专题（如安全、并发同步、跨端契约、Rust 原生层）？
   - 输出文件名：全量默认 `docs/audits/FULL_AUDIT_YYYY-MM-DD.md`；专项默认 `docs/audits/<TOPIC>_AUDIT_YYYY-MM-DD.md`。
3. **只读纪律**：在 Layer 1–3 完成且用户勾选修复清单前，保持工作区只读（只允许写报告或会话 `scratch/` 临时切片记录，不得修改任何源码与配置）。

---

## Layer 1：确定性基线体检（零新增依赖优先 + 可选扩展位）

先把编译、类型、lint、测试、依赖漏洞和静态模式问题用确定性命令一次性扫清，避免大模型把注意力浪费在机器能秒查的问题上。PowerShell 下统一使用 `npm.cmd` / `npx.cmd`。

### 1.1 必跑零依赖基线

- **仓库全量门禁**（覆盖 shared shim、UI 合规、Web/Desktop lint+typecheck+test+build、Rust `fmt --check` 与 `--release` 测试、Cloud worker/smoke 测试）：
  ```powershell
  npm.cmd run test:all
  ```
  > 若仅做专项审计，可按 `.agents/rules/self-verification.md` 缩减为对应端门禁，并在报告中注明未全跑。

- **零新增依赖补充体检**：
  - 依赖安全审计（分别区分生产依赖与开发依赖严重度）：
    ```powershell
    npm.cmd --prefix desktop audit --omit=dev
    npm.cmd --prefix web audit --omit=dev
    npm.cmd --prefix web/cloud audit --omit=dev
    ```
  - Rust 静态体检（先检查本机是否安装 `clippy` 组件；已装则跑，未装跳过并记录）：
    ```powershell
    cargo clippy --manifest-path desktop/src-tauri/Cargo.toml --all-targets --locked
    ```
  - 仓库卫生速查（使用 `batch_search` 或轻量正则只读检索）：
    - 硬编码凭据 / Token / 私钥 / 真实环境变量残留；
    - 新增或异常的 `@ts-ignore`、`@ts-expect-error`、`eslint-disable`、`.skip` / `.only`；
    - 遗留高危 `TODO` / `FIXME` / `HACK` 及生产路径残留调试开关；
    - 平台差异入口文件（`DesktopShell`、`desktopBridge`、Web `EditorView.tsx`、`web/public/sw.js`、`web/src/data/changelog.ts`）是否存在明显失同步或异常改动。

### 1.2 可选外部静态工具（自动探测，缺省跳过）

用单条命令探测以下工具是否已在当前机器安装：`semgrep`、`knip`、`gitleaks`、`cargo-audit`、`trivy`。
- **已安装**：以只读模式执行并收集高危告警，留待 Layer 3 去噪。
- **未安装**：**直接跳过，不强制安装**，在最终报告的「扫描环境与跳过项」表格中如实标注原因。

---

## Layer 2：扇出-汇总（Fan-Out / Map-Reduce）只读并发切片

单个上下文直接读整仓会出现注意力衰减与漏检。按 HitsoundBox 真实架构将代码拆为 **6 组只读并发切片**，派发并行的只读 `research` subagent 同步审计（专项扫描可只派发对应子集）。

### 2.1 HitsoundBox 固定 6 组切片与逆向 Sink 重点

要求每个切片优先采用 **逆向 Sink 追踪**（从高危落点/核心状态变更反向回溯调用链与前置校验），而不是从入口文件机械顺读：

| 切片 | 目标路径 | 核心审计维度与逆向 Sink 重点 |
| :--- | :--- | :--- |
| **S1 共享内核与音频/时间轴** | `packages/shared/src/{editor,lib,workshop}` | WebAudio / `signalsmith-stretch` 调度与资源释放、offset/时间轴同步精度、并发异步竞态与取消清理、解析器/导入导出边界 |
| **S2 共享 UI、页面与平台抽象** | `packages/shared/src/{components,pages,platform,data,styles}` | Store/状态机一致性、高频重渲染与事件/定时器泄漏、平台抽象接口契约、UI 组件库与样式红线 |
| **S3 桌面壳与桥接层** | `desktop/src/{desktop,editor,lib,pages,components,workshop}` | `DesktopShell` / `desktopBridge` / 本地皮肤与谱面库桥接、Tauri IPC 错误传播与取消、OTA 更新链路、与 `packages/shared` 分叉风险 |
| **S4 Rust 原生层与安全边界** | `desktop/src-tauri/src/`（含 `beatmap_index/`、`net_proxy/`） | 路径穿越与 FS 边界、压缩包解压预算、Tauri capabilities/CSP 最小权限、`net_proxy` 超时/SSRF/错误处理、锁/panic/跨线程安全 |
| **S5 网页端与 PWA 约束** | `web/src/`、`web/public/sw.js` | 纯 Web `EditorView.tsx` 与桌面端行为漂移、SW 缓存策略与版本失效、`src/data/changelog.ts` 审计约束、IndexedDB/Blob 生命周期 |
| **S6 云端 Worker / DO / 存储** | `web/cloud/src/`（含 `knowledge/`） | 鉴权与权限守卫（`requireWriter`、`canSeeLibrary`、状态守卫）、限流、R2/D1 容量预留账本与原子性、`LiveRoomDO` 实时协作协议与断线重连、多格式解压预算、安全响应头与错误脱敏 |

### 2.2 子 Agent 统一输出契约

每个 `research` subagent 必须只读，且每条原始发现必须包含以下字段（无证据的空泛重构建议直接丢弃）：
- **位置**：精确 `path:line`
- **类别**：安全 / 数据一致性 / 并发竞态 / 跨端契约 / 资源泄漏 / 逻辑边界 / 测试盲区
- **触发路径**：从输入或操作到出错点的具体调用链（而非猜测）
- **初步严重度**：`P0` / `P1` / `P2`
- **反证检查**：是否已排查框架层、上游校验或既有防线（避免把已有防护误报成漏洞）

各切片原始输出可暂存于当前会话 `<Artifact Directory Path>/scratch/audit-slices/S<n>.md`，避免挤爆主上下文。

### 2.3 主 Agent 汇总（Reduce）

主 Agent 读取 6 组切片结果，完成三件事：
1. **去重合并**：将同一根因在多个文件引发的症状合并为一条根因条目；
2. **跨切片联查**：重点比对 **共享 ↔ 桌面 ↔ 网页 ↔ 云端** 之间的接口字段、状态枚举、协议版本、错误码与平台差异入口；
3. **初筛去噪**：过滤与项目已知设计一致、或已有明确防护/测试守住的误报，整理出待复核清单。

---

## Layer 3：证据化去噪与 Codex 汇总交叉复核

为兼顾深度与额度效率，**不对每个切片单独跑 Codex**，而是将 Reduce 后的高价值候选集一次性交由本地 Codex 独立交叉复核：

1. **调用方式**：通过 `codex-collab` 调用 `codex_exec`：
   - `sandbox: "read-only"`
   - `model: "gpt-6.3-astra"`
   - `reasoning_effort: "high"`
   - 输入内容：本次 Layer 1 异常摘要 + Layer 2 筛选出的 **全部 P0/P1 候选、跨模块/跨端契约疑点及高风险争议项**（附精确 `path:line` 与调用链）。
2. **Codex 复核目标**：
   - 核验每条候选是**真实问题**还是**误报**（检查上游防护与运行时约束）；
   - 补充主 Agent 遗漏的跨文件联动死角；
   - 为确认成立的问题给出**最小复现思路或失败单测切入点**（严禁空口提出过度抽象或无复现依据的重构建议）。
3. **最终定级与置信度标尺**：
   - **严重度**：
     - `P0`：安全漏洞、越权、数据损坏/丢失、配额绕过、崩溃/死锁、核心主流程不可用；
     - `P1`：明确功能 Bug、异步竞态、双端/云端契约漂移、内存/句柄泄漏、静默失败；
     - `P2`：边界加固、性能退化、测试盲区、可维护性隐患。
   - **置信度**：
     - `[已验证]`：已由 Layer 1 命令、既有测试或最小复现探针实证；
     - `[高置信]`：代码调用链完整闭环且通过 Codex 独立只读复核；
     - `[需人工复核]`：涉及产品意图取舍或依赖线上运行态，需用户拍板。

---

## Layer 4：报告落盘与人工停靠点（严禁一把梭自动修复）

### 4.1 报告落盘模板

将最终报告写入 `docs/audits/FULL_AUDIT_YYYY-MM-DD.md`（专项按专题命名），遵循以下结构：

```markdown
# HitsoundBox 全量问题审计报告（YYYY-MM-DD）

## 1. 审计范围与环境基线
- 范围 / Git Commit / 分支
- Layer 1 命令结果摘要（`test:all`、`npm audit`、`cargo clippy`、卫生速查）
- 可选扩展工具探测状态表（工具名 / 状态 / 说明）

## 2. 发现总览（按严重度统计）
- P0 / P1 / P2 数量与置信度分布、主要系统性风险一句话总结

## 3. 待人工勾选修复清单（Checklist）
| 勾选 | ID | 严重度 | 置信度 | 模块 | 位置 | 问题摘要 | 最小复现 / 建议修法 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| [ ] | A01 | P0 | [高置信] | cloud | `web/cloud/src/...:123` | ... | ... |

## 4. 分级问题详情（P0 → P1 → P2）
每条包含：位置、影响面、触发路径、Codex 交叉复核结论、复现/验证思路。

## 5. 跨端与云端契约一致性核对
记录 `packages/shared` / `desktop` / `web` / `web/cloud` 之间的漂移与同步建议。

## 6. 建议分批修复顺序（Batch Plan）
按风险与依赖关系拆成 2–4 个低耦合小批次（每批明确受保护 UI 路径、验收门禁，以及是否满足 Swarm 自动并行修复条件与预计 worker 划分）。
```

### 4.2 强制停靠与后续分批修复规则

1. **强制停靠**：报告落盘后，向用户汇报精炼摘要与报告链接，**明确停止等待用户勾选本次要修复的条目**——绝不在未获确认前顺手批量改业务代码。
2. **Swarm 自动分流判断（Layer 1–3 禁启，Layer 4 随清单确认后自动启用）**：
   - **扫描期（Layer 1–3）始终不启 Swarm**：保持轻量并行只读 `research` subagent，避免公共留言板上下文膨胀与互相带偏。
   - **修复期（Layer 4）自动判定门槛**：在报告 Batch Plan 中先给出判定结论；用户确认勾选清单后，若未显式拒绝 Swarm 且**同时满足**以下条件，则**显式调用 `swarm` 工具**并行修复：
     1. 勾选待修项 **≥ 6 条**（或拆出 **≥ 3 个**独立修复批次）；
     2. 改动**至少横跨 2 个低耦合代码域**（如 `desktop/src-tauri/` Rust 原生层、`web/cloud/` 云端、独立前端模块/测试脚本），写文件范围基本不重叠；
     3. 未集中在 `packages/shared/` 共享核心文件上频繁撞车（若多数改动都触及共享核心，则自动退回常规串行，避免合并冲突）。
   - **Swarm 执行规范**：先调用 `swarm(action: "title")` 命名任务，再按独立模块通过 `swarm(action: "add", workspace: "share", ...)` 派发 worker（每个 `brief` 须写清归属文件、受保护 UI 路径、TDD 门禁与完成标准）；待各 worker 完成后，**先将其 `share` 改动完整合入主工作区再 `kill`**，最后统一跑全量门禁与 Codex 只读回归复核。
   - **常规退回路线**：不满足上述门槛或用户明确关闭 Swarm 时，不调用 `swarm`，按 Batch 串行推进。
3. **获批后的分批修复闭环**：
   - 每批（无论串行或 Swarm worker）均遵循全局双核接力与 TDD 门禁（`Red → Fix → Green`，严格遵守**前端样式只读锁**，除非用户显式授权改 UI）；
   - 改动合入后运行 `.agents/rules/self-verification.md` 对应的全套验证门禁，并由 Codex（`gpt-6.3-astra`、`high`）做改动后只读回归审查；
   - 同步回填本审计报告中的处置状态表（参照 `docs/audits/SECURITY_SELF_AUDIT.md`）；
   - 全部受管对象达到最终稳定态后，按 `AGENTS.md` 执行一次 `aoci_maintain`。
