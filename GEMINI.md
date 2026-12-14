# HitsoundBox 双端默认同步开发规则

除非用户明确限定「仅改客户端」或「仅改网页端」，所有面向 HitsoundBox 的功能开发、交互/样式微调与 Bug 修复默认**同时修改桌面客户端与网页端**。

## 对应目录
- **仓库根目录**：`F:\AI\所有项目\Hitsoundbox客户端`
- **桌面客户端（Tauri v2 + React）**：`F:\AI\所有项目\Hitsoundbox客户端\desktop`
- **网页端（React + Cloudflare Worker / Durable Object）**：`F:\AI\所有项目\Hitsoundbox客户端\web`（后端在 `web\cloud`）
- **文档与发布归档**：`F:\AI\所有项目\Hitsoundbox客户端\docs`（`audits/`、`design/`、`releases/`）
- **分支约定**：`main` 为唯一正式版主线。

## 同步与平台差异护栏
1. **同步源码，保留平台差异**：共享前端逻辑、样式与测试两端保持一致；禁止跨端盲目整文件覆盖存在平台差异的入口文件（例如桌面端的 `DesktopShell` / `desktopBridge` / 本地皮肤与本地谱面库桥接，网页端的纯 Web `EditorView.tsx`、`public/sw.js` PWA 版本与 `src/data/changelog.ts` 审计测试约束）。
2. **协议与云端联动**：涉及实时协作协议、接口字段或房间权限等云端能力时，同步检查并更新 `web\cloud\src\` 下的 Worker / `LiveRoomDO` 实现与云端测试。
3. **验证、打包与发布边界**：
   - Windows PowerShell 下统一使用 `npm.cmd` / `npx.cmd`（避免 `npm.ps1` 执行策略报错）。
   - **桌面客户端（默认自动打包）**：在 `desktop/` 下完成源码改动并通过 `npm.cmd run typecheck`、`npm.cmd test` 及变更文件 `eslint` 后，默认自动执行 `npm.cmd run tauri:build` 重新打包客户端（打包前先确认 `hitsoundbox-desktop.exe` 进程未占用目标文件；若正在运行且可能存在未保存编辑，先提醒用户关闭再打包）。
   - **桌面端发布分流（热更新 vs 整壳安装包）**：
     - **纯前端页面/交互/逻辑改动**（未改动 `desktop/src-tauri/**`、Tauri 权限/CSP、`resources/` 离线资源或原生依赖）：默认仅执行 `node scripts/publish-frontend-ota.mjs --bundle-version web-YYYYMMDD.N --min-shell <最低兼容壳版本> --built-for-shell <当前壳版本> --notes "..."`（或 `npm.cmd run ota:publish -- ...`）发布前端热更新包，**禁止复用已发布的 `bundleVersion`**，且**无需发全量 `.exe` 安装包**。
     - **涉及原生层改动**（改动 `desktop/src-tauri/**`、capabilities/permissions、CSP、离线资源或需要升壳）：采用 **CalVer `YYYY.M.PATCH`** 规范（月度/补丁不补前导零以符合 SemVer 2.0 及 Windows NSIS `u16 <= 65535` 限制，例如 `2026.12.1`，跨月归零为 `2027.1.0`，同月原生修复递增 `PATCH`），同步更新 `desktop/package.json`、`desktop/src-tauri/tauri.conf.json`、`desktop/src-tauri/Cargo.toml` 与 `desktop/src-tauri/Cargo.lock` 后在 `desktop/` 执行 `node scripts/publish-release.mjs --notes "..."` 上传安装包与 `releases/desktop/latest.json`。
   - **网页端（等待发布指令）**：在 `web/` 下完成改动并通过本地验证（相关 `vitest` / `eslint` / `npm.cmd run build` / `web/cloud` `tsc --noEmit`）；**等待用户明确发出网页发布指令**后，再在 `web/` 执行 `npm.cmd run deploy` 部署至 `https://hitsoundbox.com` 并做只读线上核验。
4. **AOCI 仓库隔离**：`aoci-hitsoundbox_aoci` 仅用于 `F:\AI\所有项目\Hitsoundbox客户端` 仓库的任务收尾维护。
5. **同步更新公开更新日志**：仅在面向用户的功能新增、重要 Bug 修复或**特别大幅度的美术/视觉改版**时同步更新双端 `src/data/changelog.ts`（桌面端与网页端条目保持一致）及网页端 `web/ui-audit/2026-10-15/changelog-release/history-coverage.json`（更新 `publicEntries` 与对应 UTC `sourceTimestamp`）；常规样式微调、单页排版优化等非大幅美术改动**不需要写入公开更新日志**；条目文案遵循公开大众口径，不含内部实现术语，并通过 `tests/changelog.test.ts` 验证。
6. **全站统一动效规范（新增内容自动继承）**：双端统一通过 `packages/shared/src/styles/motion.css`（由双端 `src/styles/motion.css` shim 转接并经 `src/styles/lazer.css` 引入）提供全站动效 Token 与反馈逻辑（参考活动页 `.ne-card` 的「稳重发光」风格：阻尼曲线 `--hsb-ease`、粉边 + 激活紫粉底色渐变、轻快按压缩放、合成层渐进入场与卡片网格交错揭示）。以后新增页面、卡片、按钮或折叠面板时，无需用户提醒即自动继承并直接复用 `<SurfaceCard>` / `<RevealGroup>` / `<CollapsePanel>` 或 `.hsb-motion-card` / `.hsb-motion-reveal` / `.hsb-motion-collapse`；高频音频编辑区（`.editor-view`、虚拟列表行 `.hsb-bml-list *`、音效树 `[data-testid='sls-tree'] *`）或显式声明 `data-motion="none"` 的元素自动排除（仅当用户明确说不需要或处于高频画布内才关闭），并始终遵守 `prefers-reduced-motion` 与 `data-performance-mode="true"`。
7. **HitsoundBox 统一 UI 与动效调用库强制规范（默认自动调用，无需用户提醒）**：
   - **唯一调用入口**：所有双端可复用交互组件统一沉淀在 `packages/shared/src/components/ui/`（通过 `@/components/ui` 总入口导出，`desktop/src/components/ui/*` 与 `web/src/components/ui/*` 仅保留 forwarding shim 并由 `npm.cmd run verify:shared` 校验同步）。
   - **强制使用对应原语（禁止手写重复样式或浏览器原生白框）**：
     - 滑块 / 音量条 / 参数条 → `HsbSlider`、`HsbSliderField`（禁止裸 `<input type="range">`）；
     - 复选框 → `HsbCheckbox`；开关 → `HsbSwitch`（禁止各自手写 `role="switch"`）；
     - 分段胶囊 / 音效组切换 → `SegmentedControl`、`SampleSetPicker`；
     - 状态标签 / 徽章 → `StatusBadge`；分页 / 加载更多 → `Pagination`；
     - 确认 / 提示 / 输入框 → `confirmDialog()`、`alertDialog()`、`promptDialog()` + 根节点 `ConfirmDialogHost`（严禁调用 `window.confirm` / `window.alert` / `window.prompt`）；
     - 空态 / 错误条 / 加载态 → `EmptyState`、`ErrorBanner`、`LoadingSpinner`；
     - 动效与卡片容器 → `SurfaceCard`、`RevealGroup`、`CollapsePanel`（或自动命中 `motion.css` 的页面/卡片类名）；
     - 其余基础控件 → `CommitNumberInput`、`AppSelect`、`Button`、`Dialog`、`Input`、`Textarea`、`Avatar`、`DropdownMenu`、`HoverCard`。
   - **自动化门禁**：改动 UI 或新增页面后必须通过 `npm.cmd run verify:shared` 与 `npm.cmd run verify:ui`（`scripts/verify-ui-library.mjs`）。除非用户明确提出「不需要统一库/不需要动效」，否则开发与修复默认自动调用本库。
