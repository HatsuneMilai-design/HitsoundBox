# 2026-11-24 发布：直播总览头像图钉、会话去重接管与编辑器交互修复

2026-11-24 12:16:18（北京时间，UTC `2026-11-24T04:16:18Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `3cf959fd-0db5-49f4-92d9-00d5a6f9a8f0`，100% 流量已接管（覆盖 2026-11-23 21:27:00 的 `293a08bd-3d99-45bd-86fc-e5d5db1339aa`）。

## 改动内容
- **直播协作总览头像图钉与底栏适配（`LiveOverviewPins.tsx` / `liveOverviewPinsLayout.ts` / `LiveRoom.css` / `FooterDock.tsx` / `panelLayout.ts` / `controls.css`）**：
  - 底部总览栏上方新增浮动成员圆角图钉，支持相近成员聚合、悬浮气泡提示与点击一键跟随，自动隐藏底栏收起时仍保留可点击图钉而不误展开底栏。
- **直播会话去重、顶替恢复与叠加层过滤（`protocol.ts` / `liveSession.ts` / `liveApi.ts` / `LiveTopBarControl.tsx` / `liveCanvasOverlay.ts` / `cloud/src/liveApi.ts` / `cloud/src/liveRoom.ts`）**：
  - 访客持久化 `guestId` 并配合云端同 IP 限制与同会话去重；收到被顶替关闭码 `4001` 时停止盲目重连并展示手动接管入口。
  - 游玩区与时间轴协作叠加层采用成员邻近度与物件可见时间窗双门槛过滤，减少跨时段干扰。
- **全站指针焦点守卫与编辑器多项修复（`pointerFocusGuard.ts` / `App.tsx` / `EditorView.tsx` / `timeStretch.ts` / `trackPlayer.ts` / `sampleCache.ts` / `sliderConstruction.ts` / `tools.ts` / `interaction.ts` / `objectRenderer.ts` / `PlayfieldCanvas.ts` / `TimelineCanvas.ts` / `popupViewport.ts` / `useViewportPopup.ts` / `cloud/src/tarReader.ts`）**：
  - 全局安装 `pointerFocusGuard`，在鼠标点击或移出临时控件后清除残留焦点框同时完整保留键盘导航。
  - 同步音频变速与采样缓存生命周期修复、滑条构造与游玩区/时间轴交互细节优化及弹窗视口定位修正。
- **PWA 版本**：缓存版本由 `osl-pwa-v31` 升至 `osl-pwa-v32`。

## 验证结果
- 关联测试：`vitest run` 14 套 / 213 项全部通过（含 `pwa.test.ts`、`changelog.test.ts`、`wranglerAssets.test.ts`、`liveRoom.test.ts`、`liveSync.test.ts`、`liveFastSync.test.ts`、`liveOverviewPins.test.ts`、`liveCanvasOverlay.test.ts`、`pointerFocusGuard.test.ts`、`timeStretch.test.ts`、`popupViewport.test.ts`、`interaction.test.ts`、`objectEditingInteraction.test.ts`、`tools.test.ts`）。
- 构建与预检：`tsc -b && vite build`（4,019 正式静态资源 / 4,067 产物隔离检查通过）、`cloud/tsc --noEmit`、`cloud/scripts/build.mjs`（`dist-out/worker.mjs` SHA-256 `6db8214dc1a01b6e13a4253023a18ddaef169dc8526f31f45837496a7a47e0de`）与 `wrangler deploy --dry-run` 全部通过。
- 线上只读核验全部通过：`/` 返回 `200`（引用 `index-CcBcX1nH.js` 与 `index-CeIi9MV8.css`，SHA-256 与本机 `dist` 一致）；`/sw.js` 返回 `200`（`osl-pwa-v32`，SHA-256 一致）；`/assets/EditorView-BXnnMJ9q.js` 与 `/assets/EditorView-BvmNzzye.css` 返回 `200` 且 SHA-256 逐字节一致（含 `live-overview-pin` 与 `.live-overview-pins-layer` 标记）；`/api/health` 返回 `200 {"ok":true}`；`/api/libraries` 返回 `200`；`/l/nonexistent` 返回 `200` SPA 壳；`/api/live/rooms/000000/ticket` 返回 `404`。未写入任何生产业务数据。

## 回退版本
- 兼容回退 Worker 为 `293a08bd-3d99-45bd-86fc-e5d5db1339aa`（2026-11-23 21:27:00 版本）。
