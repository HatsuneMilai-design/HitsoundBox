# 编辑器物件超出屏幕高亮与跳转提示发布

2026-11-21 12:45:28（北京时间，UTC `2026-11-21T04:45:28.861Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `df7e2883-ac63-422e-97a7-2c6a6200cb58`，100% 流量已接管（覆盖 2026-11-20 20:35:55 的 `1da73045-2297-44a8-8a05-94556e889a19`）。

## 发布范围与基线
- 基于 2026-11-20 线上正式发布目录（含自定义皮肤滑条折返/滑条尾优先级修复、桌面客户端登录，不含已撤回的「在 osu! 里打开」功能）构建发布，未改动后端源码、D1 迁移、R2 绑定、域名或定时触发器。
- **ppy 4:3 出界半透明红色高亮**：新增 `src/editor/playfield/offscreenHighlight.ts`，接入 `src/editor/playfield/objectRenderer.ts` 与 `src/editor/playfield/PlayfieldCanvas.ts`，按官方 `CheckOffscreenObjects` 4:3 边界（`[-67, 579] × [-60, 428]`）与完整判定半径（含叠堆偏移、排除转盘及未出界的贝塞尔控制点）判定出界物件，对圆圈、滑条（单层离屏剪裁避免重叠加深）以及放置预览幽灵物件叠加 `rgb(255,48,48)`、`alpha 0.45` 半透明红色高亮。
- **左上角常驻超出屏幕数量弹窗与顺序跳转**：新增 `src/editor/OffscreenWarningPopup.tsx`，并在 `src/editor/EditorView.tsx` 与 `src/editor/EditorView.css` 中挂载于游玩区左上角；实时显示超出屏幕物件数量，点击后沿时间轴从左到右依次定位并选中出界物件（支持同时间戳推进、修复中途顺延与末尾回绕），在出界物件全部修正完成前持续保留。
- PWA 缓存版本由 `osl-pwa-v24` 升至 `osl-pwa-v25`（激活时清理 `v22` / `v23` / `v24` 旧缓存）；公开更新日志新增第 254 条 `editor-offscreen-highlight-popup`。

## 验证结果
- 完整测试：`vitest run` 331 套 / 4,472 项全部通过（含新增 9 条 `tests/editor/offscreenHighlight.test.ts` 与更新后的 `tests/pwa.test.ts`、`tests/changelog.test.ts`）。
- 静态检查与构建：`eslint src tests scripts`、`tsc -b`、`cloud/tsc --noEmit`、Vite 生产构建（4,019 正式静态资源 / 4,061 产物隔离检查通过）、`cloud/scripts/build.mjs` 与 `wrangler deploy --dry-run` 全部通过。
- Worker 构建入口 SHA-256 为 `A9C2A08BFE8B212F9815E6F53DE87088CA861AF1C29F3C1A4D29EAFBFD856BB8`（`cloud/src` 源码与 2026-11-17/20 正式版完全一致）。
- 线上只读核验通过：`index.html`、`sw.js`（`osl-pwa-v25`）、`index-B_TMjCIf.js`、`EditorView-BGbp6OuD.js`、`EditorView-rfdaTR0e.css`、`ChangelogPage-BBEWmHSH.js`、`DesktopLoginPage-DJl4z9K7.js`、`index-B4JAAklW.css` 全部返回 `200` 且 SHA-256 与本机 `dist` 逐字节一致；`/api/health` 返回 `200 {"ok":true}`，匿名 `/api/editor/skins` 返回 `401`，`/desktop-login` 返回 `200`。未写入任何生产业务数据。

## 回退版本
- 兼容回退 Worker 为 `1da73045-2297-44a8-8a05-94556e889a19`（2026-11-20 自定义皮肤滑条折返与滑条尾贴图优先级修复发布）。
