# HitsoundBox 项目核心规则

除非用户明确限定「仅改客户端」或「仅改网页端」，所有功能开发、交互/样式微调与 Bug 修复默认**同时修改桌面客户端与网页端**。唯一正式版主线分支：`main`。

## 目录速查

| 范围 | 路径 |
| :--- | :--- |
| 仓库根 | `F:\AI\所有项目\Hitsoundbox客户端` |
| 桌面客户端（Tauri v2 + React） | `desktop/` |
| 网页端（React + Cloudflare Worker / DO） | `web/`（后端：`web/cloud/`） |
| 共享源码 / UI 库 / 动效 | `packages/shared/` |
| 文档与发布归档 | `docs/`（`audits/`、`design/`、`releases/`） |

## 平台差异与云端护栏

- **Always**：双端共用的逻辑、样式、类型与 UI 组件优先沉淀/修改在 `packages/shared/`，**禁止**在 `desktop/` 与 `web/` 中各自复制实现。
- **Always**：共享前端逻辑、样式与测试两端保持同步。
- **Never**：跨端盲目整文件覆盖存在平台差异的入口文件：
  - 桌面端：`DesktopShell`、`desktopBridge`、本地皮肤与本地谱面库桥接；
  - 网页端：纯 Web `EditorView.tsx`、`public/sw.js`（PWA 版本）。
  - 公开更新日志唯一源为 `packages/shared/src/data/changelog.ts`（双端 `src/data/changelog.ts` 为 `verify:shared` 校验的转发 shim，审计覆盖见 `web/ui-audit/2026-10-15/changelog-release/history-coverage.json`）。
- **Always**：涉及实时协作协议、接口字段或房间权限等云端能力时，同步检查并更新 `web/cloud/src/` 下的 Worker / `LiveRoomDO` 实现与云端测试。

## 命令与验证门禁

环境：`Node ^24.0.0`；PowerShell 统一用 `npm.cmd` / `npx.cmd`；`test:rust` 与 `tauri:build` 带 `--locked`，改 `Cargo.toml` 须同步 `Cargo.lock`。

| 场景 | 根目录命令 |
| :--- | :--- |
| 共享 shim 同步校验 | `npm.cmd run verify:shared` |
| UI 组件库合规门禁 | `npm.cmd run verify:ui` |
| 跨端边界与抑制预算校验 | `npm.cmd run verify:boundaries` |
| 根工程脚本 ESLint | `npm.cmd run lint:scripts` |
| 增量非 URL 注释校验 | `npm.cmd run verify:comments`（阻断：`verify:comments:strict`） |
| 桌面端（含 Rust `fmt`、`clippy --all-targets` 与 `--release` 测试） | `npm.cmd run verify:desktop` |
| 网页端（`lint` + `test` + `build` + `typecheck:tests`） | `npm.cmd run verify:web` |
| 云端 Worker（`typecheck` + `lint` + `build` + `test:all`） | `npm.cmd run verify:cloud` |
| 全量验收 | `npm.cmd run test:all` |

## 发布红线速览

- **桌面端**：纯前端改完跑 `verify:desktop` 即可；仅改原生层或明确要求打包时才跑 `tauri:build`。
- **网页端**：**未获用户明确发布指令禁止部署**（分流与更新日志细则见 `.agents/rules/release-and-changelog.md`）。

> 模块规则：UI 组件库与动效见 `.agents/rules/ui-and-motion.md`；打包分流、发版与公开更新日志见 `.agents/rules/release-and-changelog.md`；自验证闭环见 `.agents/rules/self-verification.md`；全量问题扫描见 `.agents/skills/full-audit/SKILL.md`；AOCI 默认按需读取策略（禁止新会话自动全量 `aoci_overview`）见 `AGENTS.md` 顶部覆写区块。
