# 2026-11-25 17:35 发布：直播协作、音效试听与全站稳定性全面优化

2026-11-25 17:35:23（北京时间，UTC `2026-11-25T09:35:23Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `7acb61e2-c6a9-444f-ad02-14b23d2b0bf1`，100% 流量已接管（覆盖 2026-11-25 14:36:43 的 `0b6b1937-1901-4fb5-8c5b-7a4d79f408fc`）。

## 改动内容
- **编辑器直播协作与音频稳定性（`src/editor/live/*` / `src/editor/audio/*` / `src/editor/beatmap/*` / `src/editor/canvas/*` 等 46 处核心修复）**：
  - 修复直播主播断线重连后本地编辑状态可能被重置的问题，完善多人协作同步数据校验、画笔边界校验，以及分享短链与收图队列链接地址生成。
  - 完善谱面预览事件解绑与定时清理、音频解码/播放资源释放及编辑器交互边界保护，消除切歌与重复触发时的泄漏与状态漂移。
- **音效工坊与全站试听体验（`src/workshop/*` / `src/lib/*` / `src/components/*`）**：
  - 修复试听或音效工坊预览中断后背景音乐闪避（ducking）未自动恢复的问题，保留 `noteOff` 正常取消语义并完善音频组合缓存（LRU 命中保活）与停靠面板拖拽恢复机制。
  - 修复分类树展开/搜索状态恢复时的 React 渲染时机与重复监听问题。
- **收图队列、个人主页与管理后台（`src/pages/*`）**：
  - 为 `ModQueuePage`、`ProfilePage`、`UserProfilePage`、`AdminPage` 等页面的异步加载与提交补齐请求竞态取消、错误态回退与卸载清理，减少快速切换或连续操作时的加载卡顿、误报提示与旧内容闪烁。
- **专项回归测试、公开更新日志与 PWA 版本**：
  - 新增 `tests/auditRegressions.test.ts` 并补充 `tests/liveSession.test.ts` 回归用例。
  - 新增公开更新日志条目 `stability-live-audio-and-client-hardening`（总计 267 条）并同步更新 `ui-audit/2026-10-15/changelog-release/history-coverage.json` 与桌面客户端安装包。
  - PWA 缓存版本由 `osl-pwa-v37` 升至 `osl-pwa-v38`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）。

## 验证结果
- 关联测试：`vitest run` 12 套 / 100 项全部通过（含 `deployEntry.test.ts`、`wranglerAssets.test.ts`、`pwa.test.ts`、`beatmapPreview.test.ts`、`changelog.test.ts`、`workshop/combinationCache.test.ts`、`auditRegressions.test.ts`、`workshop/lifecycle.test.ts`、`liveSession.test.ts`、`cloud/changelogNotifications.test.ts`、`categorySearchRestore.test.ts`、`productionArtifacts.test.ts`）。
- 构建与预检：`tsc -b && vite build`（4,019 正式静态资源 / 4,072 产物隔离检查通过；上传 42 个新增/变更静态文件，4,029 复用）、`cloud/tsc --noEmit`、`cloud/scripts/build.mjs`（`dist-out/worker.mjs` SHA-256 `d83e228a849b26b8c7a32c885d8011b8fe69b57409f83f3651b3b486e4a21173`）与 `wrangler deploy --dry-run` 全部通过。
- 线上只读核验 19 项全部通过（`VERIFY_FAILED=0`）：
  - `/` 返回 `200`（SHA-256 `987b458043685e8984204042e219efba868a5915842cdc896b121de3858ec59a`，与本机 `dist/index.html` 逐字节一致）；
  - `/sw.js` 返回 `200`（`osl-pwa-v38`，SHA-256 `542e534a2e43267b65bb09682c9a1cc09e32fe434e480c5e9233d472ceeadc1c`，一致）；
  - `/assets/index-BCK_BqUG.js`、`index-DbEGAeK_.css`、`EditorView-CRv_7GrM.js`、`EditorView-DQOOASq0.css`、`WorkshopPage-D8FaPkjl.js`、`WorkshopPage-CBYDRZ2_.css`、`ModQueuePage-Dw6DIYHO.js`、`ChangelogPage-fkJRRpJw.js`、`ChangelogPage-DMk7GYhz.css`、`AdminPage-Dw02qFcG.js`、`ProfilePage-BUvc7pYq.js`、`core-Bt_M4Wg4.js` 均返回 `200` 且 SHA-256 与本机 `dist` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；`/api/changelog` 返回 `200`（267 条，首条 `stability-live-audio-and-client-hardening`）；`/changelog?entry=stability-live-audio-and-client-hardening` 返回 `200` SPA 壳且与 `dist/index.html` 一致；`/api/libraries` 返回 `200`（3 项）；`/api/notifications` 匿名返回 `401`。未写入任何生产业务数据。

## 回退版本
- 兼容回退 Worker 为 `0b6b1937-1901-4fb5-8c5b-7a4d79f408fc`（2026-11-25 14:36:43 版本）。

---

# 2026-11-25 14:36 发布：全站 osu!lazer 视觉升级与主题下拉菜单

2026-11-25 14:36:43（北京时间，UTC `2026-11-25T06:36:43Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `0b6b1937-1901-4fb5-8c5b-7a4d79f408fc`，100% 流量已接管（覆盖 2026-11-25 11:57:43 的 `2adebedd-6c43-4fac-8da3-6a627e509572`）。

## 改动内容
- **全站 osu!lazer 视觉体系（`src/styles/lazer.css` / `src/editor/ui/lazer.css` / `src/index.css` / `src/App.css` 及各页面与弹窗样式）**：
  - 将全站底色、卡片与边框统一迁移为深蓝紫基调（`#0b0a14` / `#0f0e19` / `#1a172b`）与 `#ff66ab` / 粉紫渐变强调色，叠加顶部环境光晕、低透明三角形纹理、磨砂玻璃弹层/菜单/Toast 与自定义焦点光环，并兼容 `prefers-reduced-transparency`。
  - 保留网页端 `index.html` 启动壳与 `public/manifest.webmanifest` 既有约束，编辑器画布与时间轴保持不透明以保证谱面对比度。
- **全量替换原生 `<select>` 下拉菜单（`src/components/ui/app-select.tsx` / `src/components/ui/app-select.css` / `src/editor/editorModal.ts` 及 15 个页面/组件文件）**：
  - 新增基于 Radix Select 的磨砂玻璃下拉组件 `AppSelect`，全站所有原生 `<select>`（首页排序、分类筛选、谱面卡片、音效工坊、编辑器节拍细分/音效面板/发图弹窗、更新日志、管理后台等）全部迁移完成。
  - 在编辑器中阻止菜单按键冒泡至全局快捷键，并由 `useModalEscape` 优先将 `Escape` 交给已打开的下拉菜单。
- **布局与交互细节修复**：
  - 音效工坊通过 `.workshop-scroll { container-type: size; }` 与 `calc(100cqh - 96px)` 收口左右栏高度，解决 1440×900 视口下「素材库」与「音效调整」底部裁切。
  - 编辑器加音按钮收窄至 56px 使 `Whistle`/`Finish`/`Clap` 无需滚动即可完整呈现，并紧凑化 48px 窄轨内的节拍细分选择器。
  - 移除更新日志页重复向下箭头，优化 Mod Queue 禁用主按钮暗色玻璃态。
- **公开更新日志与 PWA 版本**：
  - 新增公开更新日志条目 `lazer-visual-restyle-and-themed-selects`（总计 266 条）并更新 `ui-audit/2026-10-15/changelog-release/history-coverage.json`。
  - PWA 缓存版本由 `osl-pwa-v36` 升至 `osl-pwa-v37`。

## 验证结果
- 关联测试：`vitest run` 9 套 / 74 项全部通过（含 `pwa.test.ts`、`changelog.test.ts`、`helpDialog.test.ts`、`toaster.test.ts`、`popupMotion.test.ts`、`pageLoaderAssets.test.ts`、`productionArtifacts.test.ts`、`wranglerAssets.test.ts`、`cloud/changelogNotifications.test.ts`）。
- 构建与预检：`tsc -b && vite build`（4,019 正式静态资源 / 4,072 产物隔离检查通过）、`cloud/tsc --noEmit`、`cloud/scripts/build.mjs`（`dist-out/worker.mjs` SHA-256 `14dccc9680317cbc5977b11d15026991634aaece66bd15026e040ce5ffb33521`）与 `wrangler deploy --dry-run` 全部通过。
- 线上只读核验全部通过：
  - `/` 返回 `200`（SHA-256 `80671f7ce3d8d0dee965e729ff6d14b4acb458b7b53d737e2726fd3cc0aeabda`，与本机 `dist/index.html` 逐字节一致）；
  - `/sw.js` 返回 `200`（`osl-pwa-v37`，SHA-256 `92f4dddc109c8812b1404f9635f2cb6275e507cdf7267e3eb931a1a472a1191e`，一致）；
  - `/assets/index-CaYEzqOf.js`、`index-DbEGAeK_.css`、`WorkshopPage-CBYDRZ2_.css`、`EditorView-DQOOASq0.css`、`ChangelogPage-DUg-uKdf.js`、`ChangelogPage-DMk7GYhz.css` 均返回 `200` 且 SHA-256 与本机 `dist` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；`/api/changelog` 返回 `200`（266 条，首条 `lazer-visual-restyle-and-themed-selects`）；`/changelog?entry=lazer-visual-restyle-and-themed-selects` 返回 `200` SPA 壳；`/api/libraries` 返回 `200`；`/api/notifications` 匿名返回 `401`。未写入任何生产业务数据。

## 回退版本
- 兼容回退 Worker 为 `2adebedd-6c43-4fac-8da3-6a627e509572`（2026-11-25 11:57:43 版本）。
