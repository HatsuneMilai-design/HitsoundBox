# 2026-11-28 16:39 发布：全站实时静默自动刷新、零延迟本地音效与右键菜单屏蔽（PWA v48 + 桌面端 v1.0.7）

2026-11-28 16:39:05（北京时间，UTC `2026-11-28T08:39:05Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `f18e01d3-01c0-484d-9a58-eb27bbedfc77`，100% 流量已接管（覆盖 2026-11-28 13:42:49 的 `d5ed231e-4346-4d51-8f4a-93b4b8bbae78`）。桌面客户端同步发布 `v1.0.7`。

## 改动内容
- **全站实时静默自动刷新（`cloud/src/siteEvents.ts` / `cloud/src/worker.ts` / `src/lib/siteEvents.ts` / `src/store.ts` / 全站页面）**：
  - 云端新增单例 SQLite Durable Object `SiteEventsDO`（WebSocket Hibernation API）与 `POST /api/events/ticket`、`GET /api/events/ws`，在库/文件/推荐/评论/Mod Queue/更新日志/通知/管理操作等写请求成功后异步广播轻量级作用域失效信号（零私有载荷，按登录态与管理员权限过滤）；
  - 双端全站页面接入 `useActivePageRefresh` / `useSiteEvents`，当前激活页面收到失效信号后静默热更新数据，保留分页数量、滚动位置、展开目录与在播音频，后台 Keep-Alive 页面仅标脏并在切回时同步。
- **桌面端零延迟本地已下载用户音效 & 屏蔽原生右键菜单（仅桌面客户端）**：
  - 已下载的用户音效目录支持离线预水合与零网络展开，试听及编辑器/工坊优先零延迟读取本地缓存音频；
  - 新增 `src/lib/contextMenuGuard.ts`，正式版屏蔽非文本输入区原生右键菜单（保留输入框文本编辑与编辑器原有右键交互）。
- **公开更新日志、PWA 版本与桌面客户端 `v1.0.7`**：
  - 同步新增 `realtime-site-auto-refresh` 条目至双端 `src/data/changelog.ts` 与 `history-coverage.json`（`publicEntries: 276`）；
  - 缓存版本由 `osl-pwa-v47` 升至 `osl-pwa-v48`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）；
  - 上传 `releases/desktop/v1.0.7/HitsoundBox_1.0.7_x64-setup.exe`（9,420,576 bytes，SHA-256 `a84f8ecf7f4d78b1592ba04ab415d1a245d2b1a036229f35a647b0721cd14d45`）与 `releases/desktop/latest.json` 至 R2 `osl-sounds`。

## 验证结果
- 桌面端：`npm.cmd run typecheck`、`npm.cmd test`（24 组 / 177 项）与 `tauri:build` 通过。
- 网页端 + 云端：`vitest run`（5 组 / 27 项）、`tsc -b && vite build`（4,078 产物隔离校验；上传 47 个新增/变更静态文件，4,030 复用）与 `cloud/scripts/build.mjs` 通过。
- 线上只读核验全部通过：
  - `/` 引用新版 `assets/index-DAY78kPT.js` 与 `assets/index-C6MD0xcW.css`；
  - `/sw.js` 返回 `osl-pwa-v48`（SHA-256 `CC141018D19849EC81AFB86B52F8FC01A5BCC71B7AA98087BB0EF207A8565FC5`），与本地 `dist/sw.js` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；`POST /api/events/ticket` 返回 `200` 及 `wss://hitsoundbox.com/api/events/ws`；
  - `/api/changelog` 首条为 `realtime-site-auto-refresh`；
  - `/api/desktop/latest` 与 `/api/desktop/updater/latest.json` 均返回 `1.0.7` 及匹配 SHA-256 `a84f8ecf7f4d78b1592ba04ab415d1a245d2b1a036229f35a647b0721cd14d45`。

## 回退版本
- 兼容回退 Worker 为 `d5ed231e-4346-4d51-8f4a-93b4b8bbae78`（2026-11-28 13:42:49 版本）。

---

# 2026-11-28 13:42 发布：修复桌面端用户音效下载 403 与双端浮窗遮挡（PWA v47 + 桌面端 v1.0.6）

2026-11-28 13:42:49（北京时间，UTC `2026-11-28T05:42:49Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `d5ed231e-4346-4d51-8f4a-93b4b8bbae78`，100% 流量已接管（覆盖 2026-11-28 13:27:46 的 `f97facb5-8a74-4375-bd7a-54a2b5decf64`）。桌面客户端同步发布 `v1.0.6`。

## 改动内容
- **桌面端回环鉴权修复（`src-tauri/src/user_sound_download.rs` / `commands.rs`）**：
  - 修复 `download_user_sounds` 请求本地回环代理 `/community/*` 等路由时未携带 `Cookie: hsb_local_token=<session_token>` 导致返回 `HTTP 403` 的问题，并补充测试校验 `403` 拦截。
- **双端进度浮窗避让 Toast（`src/components/UserSoundDownloadTray.css`）**：
  - 将 `.hsb-usd-tray` 的 `bottom` 从 `18px` 调整为 `78px`，避免完成或错误提示弹出时遮挡进度浮窗操作按钮。
- **PWA 版本与桌面客户端 `v1.0.6`**：
  - 缓存版本由 `osl-pwa-v46` 升至 `osl-pwa-v47`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）。
  - 上传 `releases/desktop/v1.0.6/HitsoundBox_1.0.6_x64-setup.exe`（9,380,742 bytes，SHA-256 `fa3f722b51791d02202748ffa74e736f754c0149f27b35573002b81f8bf24683`）与 `releases/desktop/latest.json` 至 R2 `osl-sounds`。

## 验证结果
- 桌面端：`npm.cmd run test:rust`（57 项）与 `tauri:build` 通过。
- 网页端：`vitest run`（4 组 / 45 项）与 `tsc -b && vite build`（4,078 产物隔离校验；上传 47 个新增/变更静态文件，4,030 复用）通过。
- 线上只读核验全部通过：
  - `/` 引用新版 `assets/index-CbgTf1Cu.js`（SHA-256 `5b7c5514d63902d6bffcd64cbc958b6c913d7b439a17535b28100c62d57c6a73`）与 `assets/index-C6MD0xcW.css`（SHA-256 `32b110a48d8048d3d2161b5e660569b4acd99462388bf8c29024d7c46eaa997b`），与本地 `dist` 逐字节一致；
  - `/sw.js` 返回 `osl-pwa-v47`（SHA-256 `fdce20abe13c3148ba909d1325679487f62a5f9b9079edf42ba7d8df0fd97874`），与本地 `dist/sw.js` 一致；
  - `/api/health` 返回 `200 {"ok":true}`；`/api/changelog` 首条为 `download-all-user-sounds`；
  - `/api/desktop/latest` 与 `/api/desktop/updater/latest.json` 均返回 `1.0.6` 及匹配 SHA-256 `fa3f722b51791d02202748ffa74e736f754c0149f27b35573002b81f8bf24683`。

## 回退版本
- 兼容回退 Worker 为 `f97facb5-8a74-4375-bd7a-54a2b5decf64`（2026-11-28 13:27:46 版本）。

---

# 2026-11-28 13:27 发布：新增「下载用户全部音效」功能（PWA v46 + 桌面端 v1.0.5）

2026-11-28 13:27:46（北京时间，UTC `2026-11-28T05:27:46Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `f97facb5-8a74-4375-bd7a-54a2b5decf64`，100% 流量已接管（覆盖 2026-11-28 11:36:53 的 `11688f8d-354a-4a8a-987b-328f908b7ade`）。桌面客户端同步发布 `v1.0.5`。

## 改动内容
- **下载用户全部音效（`src/lib/userSoundDownload.ts` / `src/components/UserSoundDownloadTray.tsx` / `src/components/UserSoundDownloadTray.css`）**：
  - 首页目录树（`CategoryTree.tsx`）用户行与官方音效库行右侧、公开主页（`UserProfilePage.tsx`）与个人主页（`ProfilePage.tsx`）音效库标题栏右侧新增一键下载入口；
  - 网页端采用浏览器端 6 并发拉取 + `fflate` Stored ZIP 流式打包下载（`<用户名>-hitsounds.zip`，按 `<库名>/<分类>/<文件名>` 组织，重名库自动 `(#id)` 消歧）；
  - 挂载于双端 `App.tsx` 的右下角全局下载进度浮窗支持跨页不中断、取消、失败条目重试与桌面端一键打开文件夹。
- **桌面客户端原生落盘（`src-tauri/src/user_sound_download.rs` / `commands.rs` / `lib.rs` / `desktop-commands.toml` / `DesktopShell.tsx` / `tauriApi.ts`）**：
  - 通过本地回环 `127.0.0.1` 并发下载至 `<程序根目录>/Hitsound/<用户名>/<库名>/<分类>/<文件名>`（官方音效库落盘至 `Hitsound/官方音效库/`），支持 Windows 路径与保留名清洗、符号链接拒绝、同大小文件增量跳过与 `.hsb-part.*` 原子替换；`open_local_folder_cmd` 放行 `Hitsound` 子目录。
- **公开更新日志与 PWA 版本**：
  - 同步双端 `src/data/changelog.ts` 与 `history-coverage.json`（新增 `download-all-user-sounds` 条目）；
  - 缓存版本由 `osl-pwa-v45` 升至 `osl-pwa-v46`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）。
- **桌面客户端 `v1.0.5`**：
  - 上传 `releases/desktop/v1.0.5/HitsoundBox_1.0.5_x64-setup.exe`（9,376,296 bytes，SHA-256 `ab6159d2951ffaee0940c9a2e1e656f56e7e71a217562f5a670cef8535001782`）与 `releases/desktop/latest.json` 至 R2 `osl-sounds`。

## 验证结果
- 桌面端全量：`typecheck`、`lint`、`vitest`（20 组 / 166 项）与 `cargo test`（57 项）全部通过。
- 网页端关联测试与构建：`vitest run`（4 组 / 45 项，含 `pwa.test.ts`、`changelog.test.ts`、`userSoundDownload.test.ts`、`productionArtifacts.test.ts`）与 `tsc -b && vite build`（4,078 产物隔离校验；上传 48 个新增/变更静态文件，4,029 复用）全部通过。
- 线上只读核验全部通过：
  - `/` 返回 `200` 且引用新版入口 `assets/index-CXQi2Fh-.js` 与 `assets/index-Dz4EZ2y5.css`；
  - `/sw.js`（`osl-pwa-v46`，SHA-256 `4f13d390589d23fd74f496609f46e512b81f771f8ef61e88034d14296422a8eb`）、`/assets/index-CXQi2Fh-.js`（`03ad6112577613638d5634c31ad4115cbc2c9bc5c9dff9ea5448e04cd2188a1b`）与 `/assets/index-Dz4EZ2y5.css`（`7313ca382cc3a4a1fac8ec00139f7b3b13febdb1271652b56245ba11d95b9004`）均返回 `200` 且与本机 `dist` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；`/api/changelog` 返回 `200`（首条 `download-all-user-sounds`）；
  - `/api/desktop/latest` 返回 `200`（`1.0.5` / `HitsoundBox_1.0.5_x64-setup.exe` / SHA-256 `ab6159d2951ffaee0940c9a2e1e656f56e7e71a217562f5a670cef8535001782`）；`/api/desktop/updater/latest.json` 返回 `200`（`1.0.5` 及 `windows-x86_64` 签名与下载地址）。

## 回退版本
- 兼容回退 Worker 为 `11688f8d-354a-4a8a-987b-328f908b7ade`（2026-11-28 11:36:53 版本）。

---

# 2026-11-28 11:36 发布：双端安全加固、协同直播优化与稳定性更新（PWA v45 + 桌面端 v1.0.4）

2026-11-28 11:36:53（北京时间，UTC `2026-11-28T03:36:53Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `11688f8d-354a-4a8a-987b-328f908b7ade`，100% 流量已接管（覆盖 2026-11-28 10:40:41 的 `eaeb9571-bc06-4c17-ac0f-5e15740cb44e`）。桌面客户端同步发布 `v1.0.4`。

## 改动内容
- **门禁与样式一致性（`src/index.css` / `tests/adminChangelog.test.ts` / `tests/cloud/changelogNotifications.test.ts`）**：
  - 双端 `src/index.css` `@theme` 补齐 `--color-violet-300` 与 `--color-violet-500` 的 Tailwind v3 sRGB 色值钉定；修复 `adminChangelog.test.ts` ESLint `no-this-alias` 与 `changelogNotifications.test.ts` 对 `apiChangelog(request, env)` 签名的测试滞后。
- **云端安全与性能（`cloud/src/worker.ts` / `cloud/src/modQueues.ts` / `cloud/src/liveRoom.ts`）**：
  - `worker.ts` 管理端更新日志路由增加 `safeDecodePathParam`，畸形编码返回 `400`；Mod Queue 投稿纳入 `CONTENT_ROUTES` 并移除处理器内重复限流扣减；`apiModQueueSubmit` 对分块 `multipart/form-data` 强制流式字节上限（`413`）与原子条件配额插入（`409` 并清理 R2）；`HEAD` 下载走 `R2.head()`。
  - `LiveRoomDO` 在非主播成员断连时立即吊销 `editToken`，并引入增量 `oplog`（≤32 条 / ≤32 KiB 写增量，超限压缩回 `map` 快照并在休眠唤醒后重放）。
- **桌面客户端安全与体验（`src-tauri/src/*` / `src/desktop/updater.ts` / `scripts/publish-release.mjs`）**：
  - `open_local_beatmap_in_editor` 校验 `.osu` 扩展名与配置目录边界；启动时过滤本地目录配置；`scanner.rs` 跳过 `.hsb-save-*`；`local_save.rs` 清理孤儿暂存目录；`server.rs` 为 401 / 空 `/api/me` 刷新增加单飞去重。
  - `updater.ts` 修复静默/手动检查并发升级与安装失败重试不重复下载；`publish-release.mjs` 兼容双目标产物路径。
- **PWA 版本**：
  - 缓存版本由 `osl-pwa-v44` 升至 `osl-pwa-v45`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）。
- **桌面客户端 `v1.0.4`**：
  - 上传 `releases/desktop/v1.0.4/HitsoundBox_1.0.4_x64-setup.exe`（9,350,691 bytes，SHA-256 `8e009e33bf7a213f5021bbb2b4bbb988c2308589575baa7d79c56718b811bfd7`）与 `releases/desktop/latest.json` 至 R2 `osl-sounds`。

## 验证结果
- 桌面端全量：`typecheck`、`lint`、`vitest`（19 组 / 160 项）、`cargo test`（53 项）与 `cargo clippy --all-targets` 全部通过。
- 网页端与云端全量：`tsc -b --noEmit`、`lint`、`vitest`（345 组 / 4471 项，含 `productionArtifacts.test.ts` 4,078 产物隔离检查）与 `cloud/tsc --noEmit` 全部通过。
- 线上只读核验全部通过：
  - `/` 返回 `200` 且引用新版入口 `assets/index-CRvsQvLd.js`；
  - `/sw.js`（`osl-pwa-v45`，SHA-256 `23eb2cf7045ae04b94c2bd790169a424946b4340ee635fc0ea0669beaf98236b`）、`/assets/index-CRvsQvLd.js`（`82f36bbe536980db7614ec5c8d7cdf52b4f3f3913386d9e60ff9f0184dac4da0`）与 `/assets/index-B3nNyIbv.css`（`e5176ca2059963ed2b9f64aff920d7894aa5e532e0627dc99bf06679f1f8c7d3`）均返回 `200` 且与本机 `dist` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；`/api/changelog` 返回 `200`（`Cache-Control: private, max-age=15, must-revalidate`、`Vary: Cookie`）；`/api/admin/changelog` 匿名返回 `401`；
  - `/api/desktop/latest` 返回 `200`（`1.0.4` / `HitsoundBox_1.0.4_x64-setup.exe` / SHA-256 `8e009e33bf7a213f5021bbb2b4bbb988c2308589575baa7d79c56718b811bfd7`）；`/api/desktop/updater/latest.json` 返回 `200`（`1.0.4` 及 `windows-x86_64` 签名与下载地址）。

## 回退版本
- 兼容回退 Worker 为 `eaeb9571-bc06-4c17-ac0f-5e15740cb44e`（2026-11-28 10:40:41 版本）。

---

# 2026-11-28 10:40 发布：自定义皮肤时间轴转盘与滑条尾渲染修复（PWA v44 + 桌面端 v1.0.3）

2026-11-28 10:40:41（北京时间，UTC `2026-11-28T02:40:41Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `eaeb9571-bc06-4c17-ac0f-5e15740cb44e`，100% 流量已接管（覆盖 2026-11-28 09:58:50 的 `167dbf62-d458-4ac8-a1ab-d70297ed5d50`）。桌面客户端同步发布 `v1.0.3`。

## 改动内容
- **自定义皮肤时间轴转盘样式（`src/editor/timeline/objectRowRender.ts`）**：
  - 自定义皮肤下转盘改为调用 `drawTimelineSliderBody`，与滑条身子共用 Legacy 材质、`sliderBorder` / `sliderTrackOverride` 配色、圆角端点与选中蓝边 `#4da3ff`；默认皮肤保留窄深色轨道。
- **自定义皮肤时间轴滑条尾与折返圈（`src/editor/timeline/objectRowRender.ts`）**：
  - 时间轴滑条折返与尾圈固定使用 `hitcircle` + `hitcircleoverlay`，不再读取 `sliderendcircle`，确保游玩隐藏滑条尾圈的自定义皮肤在时间轴上仍可见圆圈；游玩区 `objectRenderer.ts` 保持不变。
- **PWA 版本**：
  - 缓存版本由 `osl-pwa-v43` 升至 `osl-pwa-v44`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）。
- **桌面客户端 `v1.0.3`**：
  - 上传 `releases/desktop/v1.0.3/HitsoundBox_1.0.3_x64-setup.exe`（9,347,990 bytes，SHA-256 `0db31b03a4589fea5304e8716529d1a6cada9b61da0a2850b438bfdb5fcbaf95`）与 `releases/desktop/latest.json` 至 R2 `osl-sounds`。

## 验证结果
- 关联测试：`vitest run` 8 套 / 76 项全部通过（含 `customSkinTimeline.test.ts`、`objectRowRender.test.ts`、`customSkinRender.test.ts`、`timelineSliderBody.test.ts`、`pwa.test.ts`、`deployEntry.test.ts`、`wranglerAssets.test.ts`、`productionArtifacts.test.ts`）。
- 构建与上传：`tsc -b && vite build`（4,019 正式静态资源 / 4,078 产物隔离检查通过；上传 46 个新增/变更静态文件，4,031 复用）与 `cloud/tsc --noEmit` 全部通过。
- 线上只读核验全部通过：
  - `/` 返回 `200` 且引用新版入口 `assets/index-CjH8Acld.js`；
  - `/sw.js`（`osl-pwa-v44`，SHA-256 `05e649bbc3e16da61fab227870743811ecb290a0ccb20529be2f68be8caf0d61`）与 `/assets/EditorView-wRcmKx7A.js`（SHA-256 `082436559a745015bab8b08500c7d215690b1371971a62e5ae60dc829c15112b`）均返回 `200` 且与本机 `dist` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；`/api/desktop/latest` 返回 `200`（`1.0.3` / `HitsoundBox_1.0.3_x64-setup.exe` / SHA-256 `0db31b03a4589fea5304e8716529d1a6cada9b61da0a2850b438bfdb5fcbaf95`）；`/api/desktop/updater/latest.json` 返回 `200`（`1.0.3` 及 `windows-x86_64` 签名与下载地址）。

## 回退版本
- 兼容回退 Worker 为 `167dbf62-d458-4ac8-a1ab-d70297ed5d50`（2026-11-28 09:58:50 版本）。

---

# 2026-11-28 02:19 发布：客户端下载宣传页 3D 演示重构、后台更新日志管理与日志撤回（PWA v42）

2026-11-28 02:19:11（北京时间，UTC `2026-11-27T18:19:11Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `7f95d177-ea39-4819-9b52-cda521c9f397`，100% 流量已接管（覆盖 2026-11-28 01:28:17 的 `74ed9b9e-bfcf-411d-87ca-df663310624f`）。

## 改动内容
- **客户端下载宣传页排版与 3D 代码演示（`src/pages/DesktopDownloadPage.tsx` / `DesktopDownloadPage.css` / `src/styles/lazer.css`）**：
  - 统一接入全站 `lazer` 背景壳与设计语言，保持大留白左窄右宽编集排版；首屏右侧嵌入代码渲染的 3D 立体桌面端界面演示，每次刷新随机生成展示内容。
- **管理员后台更新日志管理（`AdminChangelog.tsx` / `AdminPage.tsx` / `cloud/src/changelogNotifications.ts` / `0020_changelog_overrides.sql`）**：
  - 新增 `/admin/changelog` 后台页面与 `/api/admin/changelog*` 云端接口，支持管理员在线新增（可选全员通知推送）、编辑、删除及恢复内置更新日志；`/api/changelog` 与前端 `mergeChangelogEntries` 自动合并 D1 覆盖与删除标记。
- **撤回样式变更更新日志与 PWA 版本**：
  - 撤回 `desktop-download-page-minimal-redesign` 条目，公开更新日志恢复为 274 条（同步 `src/data/changelog.ts` 与 `history-coverage.json`）。
  - PWA 缓存版本由 `osl-pwa-v41` 升至 `osl-pwa-v42`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）。

## 验证结果
- 关联测试：`vitest run` 8 套 / 66 项全部通过（含 `adminChangelog.test.ts`、`changelog.test.ts`、`pwa.test.ts`、`route.test.ts`、`desktopReleases.test.ts`、`deployEntry.test.ts`、`wranglerAssets.test.ts`、`productionArtifacts.test.ts`）。
- 构建与上传：`tsc -b && vite build`（4,019 正式静态资源 / 4,078 产物隔离检查通过；上传 48 个新增/变更静态文件，4,029 复用）与 `cloud/tsc --noEmit` 全部通过。
- 线上只读核验全部通过（`VERIFY_FAILED=0`）：
  - `/` 与 `/download` 均返回 `200` 且引用新版入口 `assets/index-AaTc15-m.js`；
  - `/sw.js`（`osl-pwa-v42`，SHA-256 `63075b1146c7678485f63fc5d6905c68d94fa7c219ab348880903f5d2c2d2f8f`）、`/assets/DesktopDownloadPage-CeFWx91k.js`（`b24565c32e1db282ac30cd2cd89f7d7a2a22f9b7904d476d89160e81066f81dd`）、`/assets/DesktopDownloadPage-B-OPZ7TJ.css`（`b39b071d53cd24834a16eafffab0b473bb3bb2ee10ff50d251949b58649a5d16`）、`/assets/AdminPage-BVqakJyx.js`（`8b38377acf3ef38ede4ea4a339c2d021bce719e57bd4c3aa12cce3b844bff0aa`）均返回 `200` 且与本机 `dist` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；`/api/desktop/latest` 返回 `200`（`1.0.0`）；`/api/changelog` 返回 `200`（274 条，首条 `desktop-v1-release-and-auto-update`）；`/api/admin/changelog` 匿名返回 `401`。

## 回退版本
- 兼容回退 Worker 为 `74ed9b9e-bfcf-411d-87ca-df663310624f`（2026-11-28 01:28:17 版本）。

---

# 2026-11-28 01:28 发布：客户端下载宣传页日式极简重构与公开更新日志同步（PWA v41）

2026-11-28 01:28:17（北京时间，UTC `2026-11-27T17:28:17Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `74ed9b9e-bfcf-411d-87ca-df663310624f`，100% 流量已接管（覆盖 2026-11-28 00:20:36 的 `48be06a1-64fd-40b6-8448-e9d76cd8a211`）。

## 改动内容
- **客户端下载宣传页日式极简重构（`src/pages/DesktopDownloadPage.tsx` / `src/pages/DesktopDownloadPage.css`）**：
  - 移除高饱和霓虹渐变、发光阴影、磨砂玻璃卡片与模拟窗口预览，改用低眩光哑光炭黑底色（`#111115`）、温润米白文字（`#ebe8e0`）与细线分隔排版。
  - 首屏右侧收拢为产品规格清单（版本、系统、体积、发布日期、SHA-256 复制与 SmartScreen 提示），主体按 `01` 本地工作流、`02` 网页版与桌面端对比、`03` 发行与常见疑问编排。
- **公开更新日志与 PWA 版本**：
  - 新增公开更新日志条目 `desktop-download-page-minimal-redesign`（总计 275 条），同步更新 `src/data/changelog.ts` 与 `ui-audit/2026-10-15/changelog-release/history-coverage.json`。
  - PWA 缓存版本由 `osl-pwa-v40` 升至 `osl-pwa-v41`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）。

## 验证结果
- 关联测试：`vitest run` 6 套 / 48 项全部通过（`changelog.test.ts`、`pwa.test.ts`、`desktopReleases.test.ts`、`deployEntry.test.ts`、`wranglerAssets.test.ts`、`productionArtifacts.test.ts`）。
- 构建与上传：`tsc -b && vite build`（4,019 正式静态资源 / 4,076 产物隔离检查通过；上传 45 个新增/变更静态文件，4,030 复用）与 `cloud/tsc --noEmit` 全部通过。
- 线上只读核验全部通过（未写入任何生产业务数据）：
  - `/` 与 `/download` 均返回 `200`，引用新版主包 `assets/index-Bz_-GVpN.js`（线上 HTML 由 Cloudflare 自动附加 Insights beacon 脚本，其余字节一致）；
  - `/sw.js` 返回 `200`（`osl-pwa-v41`，SHA-256 `272a94c702ad6b71a89a21d49012c3ec6e6e022cf20bf8e5bae9de812f88110f`，与本机 `dist/sw.js` 逐字节一致）；
  - `/assets/DesktopDownloadPage-C5AefpxK.js`（SHA-256 `c85f53de44643ac5cc2548322c486ba86c56d4aa5217ebcf9be704248265b7a2`）与 `/assets/DesktopDownloadPage-DBFR-qaS.css`（SHA-256 `be4accfcd09a06bec27e17d03e3feb8adaf0a0fbfff0d7399e319f808031340b`）均返回 `200` 且与本机 `dist` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；`/api/desktop/latest` 返回 `200`（`v1.0.0` / `HitsoundBox_1.0.0_x64-setup.exe`）；`/api/changelog` 返回 `200`（275 条，首条 `desktop-download-page-minimal-redesign`）。

## 回退版本
- 兼容回退 Worker 为 `48be06a1-64fd-40b6-8448-e9d76cd8a211`（2026-11-28 00:20:36 版本）。

---

# 2026-11-28 00:20 发布：编辑器谱面打包后台化、音频延迟回退修复与双端同步（PWA v39）

2026-11-28 00:20:36（北京时间，UTC `2026-11-27T16:20:36Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `48be06a1-64fd-40b6-8448-e9d76cd8a211`，100% 流量已接管（覆盖 2026-11-25 17:35:23 的 `7acb61e2-c6a9-444f-ad02-14b23d2b0bf1`）。

## 改动内容
- **编辑器 `.osz` 后台解包/打包与取消控制（`src/editor/oszArchive.ts` / `oszArchive.worker.ts` / `oszWorker.ts` / `useImportExport.ts` / `export/oszExport.ts` / `live/liveMirror.ts`）**：
  - 引入独立 Web Worker 处理 `.osz` 解包与 Stored ZIP 打包，支持导入与导出链路中的异步取消；在 transfer `ArrayBuffer` 前校验并拷贝 sub-view，防止共享底层缓冲被意外 detach。
  - 更新 `scripts/productionArtifacts.mjs` 生产产物命名校验正则以放行 `.worker-*.js` 构建产物。
- **音频时钟回退与总览键盘控制（`src/editor/audio/heardClock.ts` / `src/editor/timeline/OverviewCanvas.ts` / `src/lib/audioCache.ts`）**：
  - 同步桌面端已验证的音频输出延迟失效回退机制与总览进度条键盘步进控制边界，并同步音频缓存保留策略。
- **公开更新日志与 PWA 版本**：
  - 新增公开更新日志条目 `editor-archive-and-local-save-recovery-fix`（总计 273 条），同步更新 `src/data/changelog.ts` 与 `ui-audit/2026-10-15/changelog-release/history-coverage.json`。
  - PWA 缓存版本由 `osl-pwa-v38` 升至 `osl-pwa-v39`（同步更新 `public/sw.js` 与 `tests/pwa.test.ts`）。

## 验证结果
- 关联测试：`vitest run` 7 套 / 57 项全部通过（含 `wranglerAssets.test.ts`、`deployEntry.test.ts`、`changelog.test.ts`、`pwa.test.ts`、`auditRegressions.test.ts`、`cloud/changelogNotifications.test.ts`、`productionArtifacts.test.ts`），此前全量 `npm.cmd test` 及 `heardClock.test.ts`、`overviewFrame.test.ts`、`linkedOszImport.test.ts` 均已通过。
- 构建与预检：`tsc -b && vite build`（4,019 正式静态资源 / 4,074 产物隔离检查通过；上传 46 个新增/变更静态文件，4,027 复用）、`cloud/tsc --noEmit`、`cloud/scripts/build.mjs`（`dist-out/worker.mjs` SHA-256 `0fa12b1cf7ce6c42fedbfda981d605cfc6658f91b9ddf40af53052438e650f3f`）与 `wrangler deploy --dry-run` 全部通过。
- 线上只读核验全部通过（`VERIFY_FAILED=0`）：
  - `/` 返回 `200`（SHA-256 `6c28f26d59e19fea6ea505e18eb695dc27afed38595026b8e5903e122192e68d`，与本机 `dist/index.html` 逐字节一致）；
  - `/sw.js` 返回 `200`（`osl-pwa-v39`，SHA-256 `e782157027a8cc4a366cad7d04732496d8191f384359e1ebbf44dbdca0fdae94`，一致）；
  - `/assets/index-iXeUk0PE.js`（`9dcfe7308ab74d5332620afcc2db32c316bd32a01eb964a4e04e8c47b7f4ff97`）、`index-jPJy_v7s.css`（`1dc74b87c50fe08e983af82dacacc7f54486f76bd3538af248c6d44290757187`）、`EditorView-To-6kl7N.js`（`c64a9c376ccf612398ec414f0d66185154b0f9dcb9090cb6e53c1f8403e50ce7`）、`EditorView-DQOOASq0.css`（`dc61326a060d603b3897fcc227091ab8b6f8e8d0628dff2fad75051a8afe9d79`）、`oszArchive.worker-BhGYGXwY.js`（`f95f9c8a5560159beff3f3d26a09208375db4d56a884274d7c92c5c840972190`）、`WorkshopPage-vjQRuLZG.js`（`204a95e578ba5f0773abe22f0ff836c57ba8758c31e95eff956339601cee0d11`）、`ChangelogPage-x-vTv-9b.js`（`ae87d1229b3fec8d6bc4ef498e98e9024be87006b957edc18c0ff0816d2a6e43`）均返回 `200` 且 SHA-256 与本机 `dist` 逐字节一致；
  - `/api/health` 返回 `200 {"ok":true}`；`/api/changelog` 返回 `200`（273 条，首条 `editor-archive-and-local-save-recovery-fix`）；`/changelog?entry=editor-archive-and-local-save-recovery-fix` 返回 `200` SPA 壳且与 `dist/index.html` 一致；`/api/libraries` 返回 `200`；`/api/notifications` 匿名返回 `401`。未写入任何生产业务数据。

## 回退版本
- 兼容回退 Worker 为 `7acb61e2-c6a9-444f-ad02-14b23d2b0bf1`（2026-11-25 17:35:23 版本）。
