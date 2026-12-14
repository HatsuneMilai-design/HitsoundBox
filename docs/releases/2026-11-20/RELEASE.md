# 自定义皮肤滑条折返与滑条尾贴图优先级修复发布

2026-11-20 20:35:55（北京时间，UTC `2026-11-20T12:35:55.694Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `1da73045-2297-44a8-8a05-94556e889a19`，100% 流量已接管（覆盖同日 19:31:41 的 `e69eb02e-9911-4127-a73e-411c66cda553`）。

## 发布范围与基线
- 基于 2026-11-17 线上正式发布目录（含桌面客户端登录、不含已撤回的「在 osu! 里打开」功能）构建发布，未改动后端源码、D1 迁移、R2 绑定、域名或定时触发器。
- **默认皮肤保持完全不变**：游玩区与时间轴的默认扁平皮肤头/折返/尾圈与时机 100% 还原至 2026-11-17 行为（原 6 份默认皮肤单测零改动全部通过）。
- **自定义皮肤对齐 ppy 官方 `SliderTailHitCircle` 规则**：游玩区（`src/editor/playfield/objectRenderer.ts`）与时间轴（`src/editor/timeline/objectRowRender.ts`）的滑条折返节点与滑条尾统一走 `sliderendcircle` 查找优先级——皮肤提供 `sliderendcircle`（含纯透明图）时，尾与折返均采用 `sliderendcircle` / `sliderendcircleoverlay` 且绝不借用 `hitcircle` / `hitcircleoverlay`（纯透明尾图下折返同步无圈仅留 `reversearrow`）；缺 `sliderendcircle` 时尾与折返同步回退 `hitcircle` + `hitcircleoverlay`。
- 仅在自定义皮肤提供圆圈贴图时，按 `ppy` `SliderEndCircle`（`RepeatIndex > 0` 的 `TimePreempt = 2 × SpanDuration`）延迟显示后续端点圈，避免半透明自定义贴图叠画。
- PWA 缓存版本由 `osl-pwa-v23` 升至 `osl-pwa-v24`（激活时一并清理 `v21` / `v22` / `v23` 旧缓存）；公开更新日志第 253 条同步更新为 `slider-repeat-endcircle-priority`。

## 验证结果
- 完整测试：`vitest run` 330 套 / 4,463 项全部通过。
- 静态检查与构建：`eslint src tests scripts`、`tsc -b`、`cloud/tsc --noEmit`、Vite 生产构建（4,019 正式静态资源 / 4,061 产物隔离检查通过）、`cloud/scripts/build.mjs` 与 `wrangler deploy --dry-run` 全部通过。
- Worker 构建入口 SHA-256 为 `39AABA56864C0B835F1029AB6D40FE57A0F9FFEBAB399694FEEBA98BDB35BE7D`（与 2026-11-17 正式版 Worker 字节完全一致）。
- 线上只读核验通过：`index.html`、`sw.js`、`index-CwB0Os_D.js`、`EditorView-B3Ae-eI3.js`、`ChangelogPage-CwrTREQG.js`、`DesktopLoginPage-ChoQxjuT.js`、`index-B4JAAklW.css` 全部返回 200 且 SHA-256 与本机 `dist` 逐字节一致；`/api/health` 返回 `200 {"ok":true}`，匿名 `/api/editor/skins` 返回 `401`，`/desktop-login` 返回 `200`。未写入任何生产业务数据。

## 回退版本
- 兼容回退 Worker 为 `78775882-c28d-4da9-b36b-401445627824`（2026-11-17 桌面客户端登录发布）。
