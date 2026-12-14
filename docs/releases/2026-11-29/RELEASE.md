# 2026-11-30 00:00 发布：双端上线互动看板娘「十云」（PWA v52 + 桌面端 v1.0.11）

2026-11-30 00:00:55（北京时间，UTC `2026-11-29T16:00:55Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `9fb8080d-8663-4363-b66a-84b4dd8af7d1`，100% 流量已接管（覆盖 2026-11-29 19:40:30 的 `1321f7f6-abd0-48bc-a783-9f4dbeeec1d2`），并同步写入线上机密 `DEEPSEEK_API_KEY`。桌面客户端于北京时间 2026-11-30 00:02:37 同步发布 `v1.0.11`。

## 改动内容
- **双端互动看板娘「十云」与云端对话后端（`cloud/src/mascot.ts` / `cloud/src/mascotBuiltinSamples.ts` / `src/components/mascot/*` / `src/editor/beatmap/mascotInspector.ts` / `src/lib/mascotEditorBridge.ts`）**：
  - 双端统一搭载五帧对齐立绘（`198×202` 默认尺寸）、自由拖拽、单句单表情锁定、汗滴动效、对话气泡内置试听与编辑器拖入、谱面体检（过滤 5% 低音量误报）及 `MM:SS:mmm` 时间戳直跳，且右键菜单改用 `max-content` + `white-space: nowrap` 与 `useLayoutEffect` 实测贴边夹紧，文字不换行且外框随内容自适应。
  - 云端后端按 `platform`（`'web'` / `'desktop'`）与 `desktopContext` 分流引导：网页端保留线上下载入口与内置样本检索；桌面端支持 `/beatmaps`、`/settings` 路由并屏蔽 `/download`。
- **桌面客户端专属能力（`src/components/mascot/mascotDesktopActions.ts` / `src-tauri/src/commands.rs`）**：
  - 支持对话搜索本地 `Songs` 谱面并点击直开编辑器、检索与一键切换本地 osu! 皮肤、`open_local_folder_cmd` 新增 `__hitsound__`（`<exe_dir>/Hitsound`）打开 `Songs`/`Hitsound` 目录、触发客户端更新检查，并内置本地缓存与官方音效离线检索及断网兜底。
- **公开更新日志、PWA 版本与桌面客户端 `v1.0.11`**：
  - 同步更新双端 `src/data/changelog.ts` 与网页端 `history-coverage.json`（新增 `mascot-shiyun-web-and-desktop` 条目共 4 项，`publicEntries: 279`）；
  - 缓存版本由 `osl-pwa-v51` 升至 `osl-pwa-v52`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）；
  - 上传 `releases/desktop/v1.0.11/HitsoundBox_1.0.11_x64-setup.exe`（9,612,857 bytes，SHA-256 `1e71557eb5f98fa1881660f5cc090f7d1df4a0d16bcaa907a04da738f45e9c54`）与 `releases/desktop/latest.json` 至 R2 `osl-sounds`。

## 验证结果
- 桌面端：`npm.cmd run typecheck`、`npm.cmd test`（28 组 / 207 项）与 `node scripts/publish-release.mjs` 全部通过；AOCI 增量维护完成（`aligned: true`）。
- 网页端 + 云端：`vitest run`（5 组 / 36 项：`changelog.test.ts`、`pwa.test.ts`、`mascot.test.ts`、`mascotInspector.test.ts`、`cloud/mascot.test.ts`）、`tsc -b && vite build`（4,083 产物隔离校验通过；上传 51 个新增/变更静态文件，4,031 复用）与 `cloud/tsc --noEmit` 全部通过。
- 线上只读核验全部通过：
  - `/` 返回 `200` 且与本地 `dist/index.html` 逐字节一致（SHA-256 `eaa29c446a75031f5aca86d54214fc565f531e361a5b54d387d88d0b1f67c967`）；
  - `/assets/index-RaieUW8q.js`（SHA-256 `16690ec2307cac4baee05a4e1dd660f2d0d252ca696a0ee97163a9d79af516dc`）与 `/assets/index-DMkC2LYm.css`（SHA-256 `f0ec7ebdf10af18f4a8a9e181a12bd5c4360651f90a35447e81d3b0cdf2aef73`）均返回 `200` 且与本地 `dist` 逐字节一致；
  - `/sw.js` 返回 `200`（含 `osl-pwa-v52`，SHA-256 `8dbe7da996c2b6ff0e6f96acdd62376806d81dfa4784865d3b09399e500ac52a`），与本地 `dist/sw.js` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；
  - `/api/changelog` 返回 `200`（首条 `changelog[0].id` 为 `mascot-shiyun-web-and-desktop`）；
  - `/api/desktop/latest` 与 `/api/desktop/updater/latest.json` 均返回 `200` 及 `1.0.11`（`HitsoundBox_1.0.11_x64-setup.exe`，SHA-256 `1e71557eb5f98fa1881660f5cc090f7d1df4a0d16bcaa907a04da738f45e9c54`，含签名）。

## 回退版本
- 兼容回退 Worker 为 `1321f7f6-abd0-48bc-a783-9f4dbeeec1d2`（2026-11-29 19:40:30 版本）。

---

# 2026-11-29 19:40 发布：多镜像谱面下载与默认 Sayo 优先（PWA v51 + 桌面端 v1.0.10）

2026-11-29 19:40:30（北京时间，UTC `2026-11-29T11:40:30Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `1321f7f6-abd0-48bc-a783-9f4dbeeec1d2`，100% 流量已接管（覆盖 2026-11-29 18:29:28 的 `06636c1c-a236-45cf-a741-5c50fda1b8b3`）。桌面客户端同步发布 `v1.0.10`。

## 改动内容
- **多镜像谱面下载接入与 Sayo 默认优先（`src/lib/beatmapDownload.ts` / `src-tauri/src/beatmap_download.rs` / `src-tauri/src/settings.rs`）**：
  - 双端接入 **Sayo**、**osu.direct**（多线程 Range）、**Mino (`catboy.best`)**、**Nekoha (`mirror.nekoha.moe`)**，桌面客户端额外接入多线程 **Beatconnect (`beatconnect.io`)**；
  - 双端默认下载策略调整为「自动（Sayo 优先）」（老用户存量 `auto` / `mirrorFirst` / `sayobot_first` 平滑迁移至 Sayo 优先），失败、超时或持续过慢时自动依次回退其余镜像并动态提示切换来源；难度链接 `/b/{id}` 反查 `setId` 同步调整为 Sayo 优先并回退 osu.direct 与 Mino；
  - 桌面端 Rust HTTP 客户端切换为 `HitsoundBox/<version>` User-Agent，避免 Mino 403 拦截。
- **双端设置页、编辑器下拉栏、协同直播探测与 CSP 白名单（`ClientSettingsPage.tsx` / `WebSettingsDialog.tsx` / `BeatmapLinkInput.tsx` / `liveMirror.ts` / `securityHeaders.ts` / `server.rs`）**：
  - 桌面端设置页与网页端个人设置弹窗、编辑器谱面链接下拉栏同步支持切换任意优先镜像；
  - 协同直播 `probeMirrorBeatmapSet` 探测链路扩展为 `Sayo → osu.direct → Mino → Nekoha`；
  - 网页端 `securityHeaders.ts` 与桌面端本地服务 CSP `connect-src` 同步放行 `https://catboy.best`、`https://*.catboy.best` 与 `https://mirror.nekoha.moe`。
- **公开更新日志、PWA 版本与桌面客户端 `v1.0.10`**：
  - 同步更新双端 `src/data/changelog.ts` 与网页端 `history-coverage.json`（新增 `multi-mirror-beatmap-download-sayo-first` 条目共 3 项，`publicEntries: 278`）；
  - 缓存版本由 `osl-pwa-v50` 升至 `osl-pwa-v51`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）；
  - 上传 `releases/desktop/v1.0.10/HitsoundBox_1.0.10_x64-setup.exe`（9,425,437 bytes，SHA-256 `747a031717709df33655845b07f6a4b5e687b82980a9805c0b5ec09be81f71de`）与 `releases/desktop/latest.json` 至 R2 `osl-sounds`。

## 验证结果
- 桌面端：`npm.cmd run typecheck`、`npm.cmd test`（26 组 / 201 项）、`npm.cmd run test:rust`（61 项）、`eslint` 与 `node scripts/publish-release.mjs` 全部通过。
- 网页端 + 云端：`vitest run`（9 组 / 108 项：`wranglerAssets.test.ts`、`deployEntry.test.ts`、`webSettings.test.ts`、`securityHeaders.test.ts`、`changelog.test.ts`、`pwa.test.ts`、`liveFastSync.test.ts`、`beatmapDownload.test.ts`、`productionArtifacts.test.ts`）、`tsc -b && vite build`（4,078 产物隔离校验通过；上传 45 个新增/变更静态文件，4,032 复用）与 `cloud/tsc --noEmit` 全部通过。
- 线上只读核验全部通过：
  - `/` 返回 `200` 且引用新版 `/assets/index-Gi9cSGcL.js` 与 `/assets/index-BnrJ0vfR.css`，`Content-Security-Policy` 已包含 `https://catboy.best`、`https://*.catboy.best`、`https://mirror.nekoha.moe`；
  - `/sw.js` 返回 `200`（含 `osl-pwa-v51`，SHA-256 `75f170c9ea2082903fb4ad92f082f6808ca828986a09ba06ded5de314b99706d`），与本地 `dist/sw.js` 逐字节一致；
  - `/assets/index-Gi9cSGcL.js`（SHA-256 `73a484b1c3eb9274d80d903bf5256b9b2b2b01f2a3682aa37d1fabee8a09c953`）、`/assets/index-BnrJ0vfR.css`（SHA-256 `33733cff82af328f46f9eec27274715808270f8986cd1b91ce780a5cca301cea`）及 `/assets/EditorView-C99cMkM4.js`（SHA-256 `7d69c830f7a6c799908df079a95f8768096a386f6b8816c44be0d53ff764cd6a`）均返回 `200` 且与本地 `dist` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；
  - `/api/changelog` 返回 `200`（首条为 `multi-mirror-beatmap-download-sayo-first`）；
  - `/api/desktop/latest` 与 `/api/desktop/updater/latest.json` 均返回 `200` 及 `v1.0.10`（`HitsoundBox_1.0.10_x64-setup.exe`，SHA-256 `747a031717709df33655845b07f6a4b5e687b82980a9805c0b5ec09be81f71de`）。

## 回退版本
- 兼容回退 Worker 为 `06636c1c-a236-45cf-a741-5c50fda1b8b3`（2026-11-29 18:29:28 版本）。

---

# 2026-11-29 18:29 发布：双端文本框主题光标统一（PWA v50 + 桌面端 v1.0.9）

2026-11-29 18:29:28（北京时间，UTC `2026-11-29T10:29:28Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `06636c1c-a236-45cf-a741-5c50fda1b8b3`，100% 流量已接管（覆盖 2026-11-29 13:52:38 的 `3420a28d-0cb5-4e96-a7a9-3b773fbd03dc`）。桌面客户端同步发布 `v1.0.9`。

## 改动内容
- **双端统一文本框悬浮与按压 I-beam 主题光标（`src/lib/customCursors.ts` / `src/styles/customCursors.css` / `tests/customCursors.test.ts`）**：
  - 新增 `buildTextCursorCssValue(active)` 与 `--hsb-cursor-text` / `--hsb-cursor-text-pressed`，在开启主题光标时为文本输入框、`textarea`、`contenteditable` 与 `[data-hsb-cursor="text"]` 提供 32×32 粉白描边 I-beam 光标（热点 `16 16`，按下拖选时切为 `#e84290` 居中 `0.92×` 微缩 I-beam），并保持拖拽锁定优先级；同时将 `input[type="reset"|"file"|"color"|"image"]` 纳入指针悬停规则。
- **PWA 版本与桌面客户端 `v1.0.9`（无公开更新日志条目）**：
  - 按需求不新增公开更新日志条目；
  - 缓存版本由 `osl-pwa-v49` 升至 `osl-pwa-v50`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）；
  - 上传 `releases/desktop/v1.0.9/HitsoundBox_1.0.9_x64-setup.exe`（9,426,620 bytes，SHA-256 `8f896aab099748e3ccbb7024e929f92d246965a0a0d91054253e18711656f8fe`）与 `releases/desktop/latest.json` 至 R2 `osl-sounds`。

## 验证结果
- 桌面端：`npm.cmd run typecheck`、`npm.cmd test`（26 组 / 196 项）与 `node scripts/publish-release.mjs` 全部通过；AOCI 增量维护完成（`aligned: true`）。
- 网页端 + 云端：`vitest run`（7 组 / 51 项：`wranglerAssets.test.ts`、`customCursors.test.ts`、`deployEntry.test.ts`、`webSettings.test.ts`、`changelog.test.ts`、`pwa.test.ts`、`productionArtifacts.test.ts`）、`tsc -b && vite build`（4,078 产物隔离校验通过；上传 46 个新增/变更静态文件，4,031 复用）与 `cloud/tsc --noEmit` 全部通过。
- 线上只读核验全部通过：
  - `/` 返回 `200` 且引用新版 `/assets/index-DJR_h2gm.js` 与 `/assets/index-BnrJ0vfR.css`（SHA-256 `0409a770629435508dae2d303875891b3adc712914e769b54664e2c713c0af9d`，与本地 `dist/index.html` 逐字节一致）；
  - `/sw.js` 返回 `200`（含 `osl-pwa-v50`，SHA-256 `01779c34fc84d3321aa4484df2cd3409d26e5f7683e145e0d95b45256165f3d9`），与本地 `dist/sw.js` 逐字节一致；
  - `/assets/index-DJR_h2gm.js`（SHA-256 `cc4f508e85bf20e5a4a9826da838cc7dadcd7c0c0fe5883625b9fab562136cb7`）、`/assets/index-BnrJ0vfR.css`（SHA-256 `33733cff82af328f46f9eec27274715808270f8986cd1b91ce780a5cca301cea`）及 `/assets/EditorView-CRbHx71E.js`（SHA-256 `5319ff98a9949e7b7618b498cfa23109b7761cdad1f16183dbf79952c42f0792`）均返回 `200` 且与本地 `dist` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；
  - `/api/desktop/latest` 与 `/api/desktop/updater/latest.json` 均返回 `200` 及 `v1.0.9`（`HitsoundBox_1.0.9_x64-setup.exe`，SHA-256 `8f896aab099748e3ccbb7024e929f92d246965a0a0d91054253e18711656f8fe`）。

## 回退版本
- 兼容回退 Worker 为 `3420a28d-0cb5-4e96-a7a9-3b773fbd03dc`（2026-11-29 13:52:38 版本）。

---

# 2026-11-29 13:52 发布：双端粉白拖动光标、滑条尾拖拉折返、网页设置与单行顶栏及客户端秒退修复（PWA v49 + 桌面端 v1.0.8）

2026-11-29 13:52:38（北京时间，UTC `2026-11-29T05:52:38Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `3420a28d-0cb5-4e96-a7a9-3b773fbd03dc`，100% 流量已接管（覆盖 2026-11-28 16:39:05 的 `f18e01d3-01c0-484d-9a58-eb27bbedfc77`）。桌面客户端同步发布 `v1.0.8`。

## 改动内容
- **双端统一粉白拖动与缩放光标（`src/lib/customCursors.ts` / `src/styles/customCursors.css` / `src/components/CustomCursorLayer.tsx`）**：
  - 统一客户端与网页端 32×32 粉白圆润 osu!lazer 风格硬件缩放/抓取光标（`ew-resize`、`ns-resize`、`nwse-resize`、`nesw-resize`、`grab`、`grabbing`），悬停与按住拖动时间轴底沿、滑条尾部、全览条、侧栏分隔线及浮动面板边角时均保持对应光标形态。
- **时间轴滑条尾直接拖拉折返（`src/editor/timeline/TimelineCanvas.ts`）**：
  - 物件编辑模式下，无需先选中滑条，直接悬停时间轴上任意滑条尾部即可显示左右拖动光标并直接拖拉增减折返次数（拖动时自动选中，纯点击不拖动保留原有选中交互）。
- **网页端个人头像「设置」弹窗（`src/lib/webSettings.ts` / `src/components/WebSettingsDialog.tsx` / `src/components/WebCustomCursor.tsx` / `src/components/TopBar.tsx`）**：
  - 在网页端头像下拉菜单新增「设置」入口与弹窗，支持独立开关自定义拖动光标（默认开启）、网页主题光标（默认关闭）及谱面下载源偏好，与客户端设置互相隔离。
- **网页端单行编辑器顶栏与完整空间导航（`src/editor/EditorView.tsx` / `src/editor/ui/EditorAppNavigation.tsx` / `src/editor/ui/chrome.css` / `EditorControls.css`）**：
  - 合并网页端编辑器顶部为紧凑单行顶栏，保留左侧「返回」与「HitsoundBox」Logo 下拉按钮并移除右侧「布局」和「全屏」按钮及独立状态按钮；Logo 下拉菜单补齐全部已有页面（首页、音效工坊、Mod Queue、更新日志、客户端）。
- **桌面客户端未保存退出与关窗卡顿修复（`src/desktop/DesktopShell.tsx` / `UpdateModal.tsx` / `src/editor/EditorView.tsx` / `useProjectOps.ts` / `localStore.ts` / `src/lib/desktopBridge.ts` / `src/pages/WorkshopPage.tsx`）**：
  - 分离保存与放弃退出状态，点击「不保存退出」时仅该按钮显示 `退出中…`，右侧「保存并退出」不再误显 `保存中…`（同步修复更新弹窗「不保存直接更新」按钮状态）；
  - 点「不保存退出」先取消待执行自动缓存并串行回滚本机草稿至上次保存点，使下次重开不再恢复已放弃修改；
  - 将关闭生命周期消息设为非队列化并返回投递状态，允许后台 Keep-Alive 挂载的音效工坊在非工坊页面也立即响应 `flushWorkshopDraft`，消除关窗 1.5 秒等待卡顿。
- **公开更新日志、PWA 版本与桌面客户端 `v1.0.8`**：
  - 同步更新双端 `src/data/changelog.ts` 与网页端 `history-coverage.json`（新增 `custom-drag-cursors-web-settings-and-editor-topbar` 条目共 4 项，`publicEntries: 277`）；
  - 缓存版本由 `osl-pwa-v48` 升至 `osl-pwa-v49`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）；
  - 上传 `releases/desktop/v1.0.8/HitsoundBox_1.0.8_x64-setup.exe`（9,422,574 bytes，SHA-256 `628a1f482991724e4188246e891ba7f002bd30d53c63ff15d8fbbb55cd55eabd`）与 `releases/desktop/latest.json` 至 R2 `osl-sounds`。

## 验证结果
- 桌面端：`npm.cmd run typecheck`、`npm.cmd test`（26 组 / 195 项）、`eslint` 与 `node scripts/publish-release.mjs` 全部通过。
- 网页端 + 云端：`tsc -b && vite build`（4,078 产物隔离校验通过；上传 48 个新增/变更静态文件，4,029 复用）、`vitest run`（7 组 / 50 项：`pwa.test.ts`、`changelog.test.ts`、`customCursors.test.ts`、`webSettings.test.ts`、`deployEntry.test.ts`、`wranglerAssets.test.ts`、`productionArtifacts.test.ts`）与 `cloud/tsc --noEmit` 全部通过。
- 线上只读核验全部通过：
  - `/` 返回 `200` 且引用新版 `/assets/index-CJFGt-PB.js` 与 `/assets/index-D116grOb.css`；
  - `/sw.js` 返回 `200`（含 `osl-pwa-v49`，SHA-256 `20d5fb9e6a31fb89f6c92c9f2994ae4d77bad9253269b89f30f9fb48640301c3`），与本地 `dist/sw.js` 逐字节一致；
  - `/assets/index-CJFGt-PB.js`（SHA-256 `7cf554c002cf90652b90d6d1657e3d096ebb3b02752b5a738b6737cc183941a6`）、`/assets/index-D116grOb.css`（SHA-256 `f584c65bfada40ed2fa366c84416f99454e690a38850124f61afc317e567d6e5`）及 `/assets/EditorView-GkNO_Pxa.js`（SHA-256 `ab2d198014a57bf5e4a1fb2106133a5f14abc122f8e7b5765751e277af0adf23`）均返回 `200` 且与本地 `dist` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；
  - `/api/changelog` 返回 `200`（首条为 `custom-drag-cursors-web-settings-and-editor-topbar`，共 4 项）；
  - `/api/desktop/latest` 与 `/api/desktop/updater/latest.json` 均返回 `200` 及 `v1.0.8`（`HitsoundBox_1.0.8_x64-setup.exe`，SHA-256 `628a1f482991724e4188246e891ba7f002bd30d53c63ff15d8fbbb55cd55eabd`）。

## 回退版本
- 兼容回退 Worker 为 `f18e01d3-01c0-484d-9a58-eb27bbedfc77`（2026-11-28 16:39:05 版本）。
