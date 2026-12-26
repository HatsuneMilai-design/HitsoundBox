---
trigger: glob
globs: "packages/**, desktop/**, web/**, scripts/**"
description: "HitsoundBox 代码改动后的分层自验证闭环、回归测试补齐、防凑绿红线、3 次失败熔断与交付前收尾核对"
---

# 自验证闭环规范

所有代码改动完成前，必须走完以下 5 步验证闭环；**未通过对应门禁不得宣称完成**。

## 1. 按影响面强制跑门禁

| 改动范围 | 必跑命令（根目录执行，PowerShell 用 `npm.cmd`） |
| :--- | :--- |
| `packages/shared/**` | `npm.cmd run verify:shared`、`npm.cmd run verify:ui`、`npm.cmd run verify:boundaries`，以及受影响端 `verify:web` / `verify:desktop` |
| `desktop/src/**` | `npm.cmd run verify:shared`、`npm.cmd run verify:ui`、`npm.cmd run verify:boundaries`，以及 `desktop/` 下 `typecheck` / `lint` / `test` / `build` |
| `desktop/src-tauri/**` | `npm.cmd run verify:desktop`（含 `cargo fmt --check`、`clippy --all-targets` 与 `test:rust --release`） |
| `web/src/**` | `npm.cmd run verify:shared`、`npm.cmd run verify:ui`、`npm.cmd run verify:boundaries`、`npm.cmd run verify:web` |
| `web/cloud/**` | `npm.cmd run verify:boundaries`、`npm.cmd run verify:cloud` |
| `scripts/**` | `npm.cmd run lint:scripts`、`npm.cmd run verify:shared`、`npm.cmd run verify:ui`、`npm.cmd run verify:boundaries`、`npm.cmd run verify:comments` |
| 跨端 / 协作协议 / 大型重构 / 发版前 | `npm.cmd run test:all` |

## 2. 回归测试与失败自愈

- Bug 修复或新增行为须补齐对应自动化测试（前端 `vitest`、云端 `web/cloud` 测试、原生层 `cargo test`）。
- 任一门禁失败时，必须依据原始报错定位修复并**重跑至全部 exit 0**，禁止跳过或只跑一半就交付。

## 3. 防作弊凑绿红线（Never）

- **严禁**为通过门禁而删减/放宽既有测试断言、添加 `.skip`、滥用 `@ts-ignore` / `eslint-disable`，或修改校验脚本绕过规则（除非明确属于需求变更导致旧断言过时）。

## 4. 3 次失败熔断（Circuit Breaker）

- 同一门禁或同一报错连续修复 **3 次仍未通过**，或出现反复来回修改同一段代码的震荡时，**立即停止**盲目试错，向用户汇报完整报错摘要、已尝试方案与阻塞点。

## 5. 交付前收尾核对

- 涉及页面布局、弹窗、动效或实时协作交互的实质性改动，必要时做本地运行态 / 控制台抽检（确认无运行时报错与明显视觉回归）。
- 执行 `git status` / `git diff` 复核：未误覆盖平台差异入口文件（`DesktopShell`、`desktopBridge`、Web `EditorView.tsx`、`public/sw.js`），无临时调试残留。
- 若改动了 AOCI 受管对象，在最终稳定态按 `AGENTS.md` 决定并执行收尾 `aoci_maintain`。
