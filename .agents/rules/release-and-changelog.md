---
trigger: model_decision
description: "HitsoundBox 桌面端打包、OTA 前端热更新与 CalVer 整壳发版分流、网页端部署上线以及双端公开更新日志与审计覆盖维护规范"
---

# 打包、发布分流与公开更新日志规范

## 桌面端打包与占用检查

- **纯前端改动**：在 `desktop/` 完成源码改动后，通过根目录 `npm.cmd run verify:desktop`（或 `typecheck` + `lint` + `test` + `build`）即可，无需每次默认执行 `tauri:build`。
- **原生层改动或明确要求打包**：仅在改动 `desktop/src-tauri/**`、capabilities/permissions、CSP、`resources/` 离线资源，或用户明确要求打包时，才执行 `npm.cmd run tauri:build`（脚本默认带 `--locked`，改动 `Cargo.toml` 须同步更新 `Cargo.lock`）。
- 打包前**必须**先确认 `hitsoundbox-desktop.exe` 进程未占用目标文件；若正在运行且可能存在未保存编辑，先提醒用户关闭再打包。

## 桌面端发布分流（热更新 vs 整壳安装包）

- **通用发布约定**：管理后台、审核队列、超管等内部维护变更使用 `--admin-notes` / `--admin-notes-file`，**不得**混入公开 `--notes`；正式发布前**必须**先加 `--dry-run` 演练校验。

| 改动类型 | 判定范围 | 发布方式与红线 |
| :--- | :--- | :--- |
| **纯前端改动** | 未改动 `desktop/src-tauri/**`、Tauri 权限/CSP、`resources/` 离线资源或原生依赖 | 仅执行 `node scripts/publish-frontend-ota.mjs --bundle-version web-YYYYMMDD.N --min-shell <最低兼容壳版本> --built-for-shell <当前壳版本> --notes "..."`（或 `npm.cmd run ota:publish -- ...`；`--min-shell` / `--built-for-shell` 默认读取 `tauri.conf.json` 当前壳版本）。**禁止复用已发布的 `bundleVersion`**；无需发全量 `.exe` 安装包。 |
| **原生层改动** | 改动 `desktop/src-tauri/**`、capabilities/permissions、CSP、离线资源或需要升壳 | 采用 **CalVer `YYYY.M.PATCH`**（月/补丁**不补前导零**，符合 SemVer 2.0 及 Windows NSIS `u16 <= 65535`）；同月原生发版基于当前 `tauri.conf.json` 版本号递增 `PATCH`（如 `2026.12.20` → `2026.12.21`），跨月重置为 `YYYY.M.0`。同步更新以下 4 个文件后再在 `desktop/` 执行 `node scripts/publish-release.mjs --notes "..."` 上传安装包与 `releases/desktop/latest.json`：<br>• `desktop/package.json`<br>• `desktop/src-tauri/tauri.conf.json`<br>• `desktop/src-tauri/Cargo.toml`<br>• `desktop/src-tauri/Cargo.lock` |

## 网页端部署门禁

- `web/` 下的 `npm.cmd run deploy` 会连同 `web/cloud` Worker 一并发布，因此上线前**必须**先通过 `npm.cmd run verify:web` 与 `npm.cmd run verify:cloud`。
- 本地验证通过后，**必须等待用户明确发出网页发布指令**。
- 获指令后，再在 `web/` 执行 `npm.cmd run deploy` 部署至 `https://hitsoundbox.com` 并做只读线上核验。

## 公开更新日志规范

- **写入时机**：仅在面向用户的功能新增、重要 Bug 修复或**特别大幅度的美术/视觉改版**时写入；常规样式微调、单页排版优化等非大幅美术改动**不需要**写入公开更新日志。
- **同步范围**：
  - 唯一日志源 `packages/shared/src/data/changelog.ts`（桌面端与网页端 `src/data/changelog.ts` 为转发 shim，由 `verify:shared` 校验）；
  - 网页端 `web/ui-audit/2026-10-15/changelog-release/history-coverage.json`（更新 `publicEntries` 与对应 UTC `sourceTimestamp`）。
- **文案与验证**：采用公开大众口径，不含内部实现术语；须通过 `tests/changelog.test.ts` 验证。
