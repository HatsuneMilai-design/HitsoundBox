# 编辑器直播协作胶囊聊天发布

2026-11-23 12:54:20（北京时间，UTC `2026-11-23T04:54:20.899Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `cea9b2c3-9a4f-4549-8097-1d53fec56dca`，100% 流量已接管（覆盖 2026-11-22 21:27:15 的 `9c3985a7-7f7e-4382-940f-defb373ecca2`）。

## 发布范围与基线
- 基于 2026-11-22 直播协作正式发布目录构建发布，保留既有域名、OAuth、D1/R2/Durable Object `LIVE_ROOMS` 绑定与 `*/15 * * * *` 定时触发器，无需新增 D1 数据库迁移。
- **游玩区右下角透明胶囊聊天层（`LiveChatOverlay` / `LiveChatOverlay.css` / `liveChatFormat.ts`）**：
  - 直播连接后在游玩区右下角缓动浮现，无聊天背景面板；发言以深色半透明磨砂胶囊右对齐呈现，胶囊内上方右对齐展示对应成员颜色的发言人昵称（主播带极简 `主播` 标识）。
  - 未聚焦时默认折叠保留约 4–5 条消息并对更早记录顶部渐变隐藏，消息区点击穿透（`pointer-events: none`）且不拦截游玩区滚轮跳时；点击输入框或按 `Enter` 后输入框右锚定展开，消息列表流畅展高至接近游玩区全高并支持隐藏滚动条的滚轮翻阅（`data-wheel-scroll`），点击消息区不误收起，点击外部 / `Esc` / 空内容按 `Enter` 收起。
  - 支持识别消息内的 osu! 时间戳（`01:23:456` / `01:23.456`），展开状态下点击可直接跳转定位播放头；发送后保持输入框聚焦便于连发。
- **顶部直播栏与快捷键集成（`LiveTopBarControl` / `shortcutManager.ts` / `EditorView.tsx` / `VolumeControl.tsx` / `helpContent.ts`）**：
  - 顶部直播栏新增聊天显示/隐藏图标开关与隐藏期间新消息粉红未读点；主播房间菜单新增「允许观众发言」开关（默认开启，主播始终可发言）。
  - 注册可自定义快捷键 `live-chat`（默认 `Enter`），仅在直播态且焦点不在按钮/链接/菜单/弹窗时触发聚焦聊天；音量叠层提升至 `z-30` 避免被聊天层遮挡。
- **云端 Durable Object 聊天协议与存储（`cloud/src/liveRoom.ts` / `src/editor/live/protocol.ts` / `src/editor/live/liveSession.ts`）**：
  - 新增可靠 WebSocket `chat` 协议（单条上限 200 字符、单房保留 200 条、350ms 发言冷却、`clientMsgId` 乐观上屏与权威对账/拒发回滚），聊天记录随 `KEY_CHAT` 持久化于 `LiveRoomDO` 存储，在切图/切难度/断线重连后保留并在关闭房间时清理。
  - `welcome` 携带 `chatHistory` 与 `room.allowViewerChat`，支持晚进观众立即回放本场聊天记录。
- **PWA 与更新日志**：PWA 缓存版本由 `osl-pwa-v26` 升至 `osl-pwa-v27`；公开更新日志新增第 256 条 `live-capsule-chat` 并同步审计依据。

## 验证结果
- 完整测试：`vitest run` 331 套 / 4,378 项全部通过（含新增 `tests/editor/liveChat.test.ts` 与 `tests/cloud/liveRoom.test.ts` 直播聊天端到端测试、`tests/pwa.test.ts`、`tests/changelog.test.ts`、`tests/editor/shortcutManager.test.ts`）。
- 静态检查与构建：变更模块与测试文件 `eslint` 0 错误、`tsc -b`、`cloud/tsc --noEmit`、Vite 生产构建（4,019 正式静态资源 / 4,067 产物隔离检查通过）、`cloud/scripts/build.mjs` 与 `wrangler deploy --dry-run` 全部通过。
- Worker 构建入口 `dist-out/worker.mjs` SHA-256 为 `df943912759dcd096c992bb2d97c57fe8f32e21d2321d13c72e293f5ef26a867`。
- 线上只读核验全部通过：`/` 返回 `200` 并引用新入口 `index-BQjTERqm.js` 与 `index-CRg9KyzD.css`；`/sw.js` 返回 `200` 且版本为 `osl-pwa-v27`、SHA-256 与本机 `dist` 一致；`/assets/EditorView-D2H361JS.js`、`EditorView-B9GS2IX8.css`、`ChangelogPage-DQjz6Wo-.js` 全部返回 `200` 且 SHA-256 与本机 `dist` 逐字节一致（含 `live-chat-overlay`、`allowViewerChat`、`.live-chat-capsule`、`live-capsule-chat` 标记）；`/api/health` 返回 `200 {"ok":true}`；`/api/libraries` 返回 `200`；`/l/nonexistent` 返回 `200` SPA 壳；`/api/live/rooms/000000/ticket` 返回 `404`。未写入任何生产业务数据。

## 回退版本
- 兼容回退 Worker 为 `9c3985a7-7f7e-4382-940f-defb373ecca2`（2026-11-22 21:27:15 直播协作版本）。

---

# 2026-11-23 视觉微调发布：直播胶囊聊天对齐游玩区边框水平线与焦点/滚动条修正

2026-11-23 13:31:50（北京时间，UTC `2026-11-23T05:31:50Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `1686b58a-e583-42be-bf5e-3f0739e9c0eb`，100% 流量已接管（覆盖 2026-11-23 12:54:20 的 `cea9b2c3-9a4f-4549-8097-1d53fec56dca`）。

## 改动内容
- **对齐 512×384 游玩区边框水平线**：`LiveChatOverlay` 监听父容器尺寸并通过 `playfieldTransform(w, h).oy` 动态设置 `--live-chat-inset-y`，使胶囊输入框底边与游玩区下边框水平齐平、展开高度对齐游玩区上下边框线（并保留小视口下限保护）。
- **移除输入框内部方形粉框**：提高 `.live-chat-overlay .live-chat-input:focus-visible` 优先级以覆盖 `tokens.css` 全局矩形描边，聚焦反馈统一由外层胶囊边框呈现。
- **锁定无滚动条**：提高 `.live-chat-overlay .live-chat-scroll` 优先级避免被全局 `[data-wheel-scroll]` 的 `scrollbar-width: thin` 覆盖。
- **PWA 版本**：升至 `osl-pwa-v28` 清理旧前端分包缓存。

## 验证结果
- 6 套关联测试（133 项）、`tsc -b && vite build`、`cloud/scripts/build.mjs` 全部通过。
- 线上只读核验通过：`/` 引用 `index-DLFlWDow.js`、`/sw.js` 为 `osl-pwa-v28`、`/assets/EditorView-dpgGW8qK.js` 与 `/assets/EditorView-B-1TXjnm.css` SHA-256 与本机 `dist` 一致且包含 `--live-chat-inset-y` / `:focus-visible` / 无滚动条规则、`/api/health` 返回 `200 {"ok":true}`。

## 回退版本
- 兼容回退 Worker 为 `cea9b2c3-9a4f-4549-8097-1d53fec56dca`（2026-11-23 12:54:20 版本）。

---

# 2026-11-23 功能发布：直播观看支持读取谱面集其他难度

2026-11-23 15:00:14（北京时间，UTC `2026-11-23T07:00:14Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `2643db8f-c53e-421e-9534-0823df42cf0d`，100% 流量已接管（覆盖 2026-11-23 13:31:50 的 `1686b58a-e583-42be-bf5e-3f0739e9c0eb`）。

## 改动内容
- **直播协议与云端房间扩展（`protocol.ts` / `cloud/src/liveRoom.ts` / `cloud/src/liveApi.ts`）**：
  - `LiveMapSnapshot` 携带 `setId` 与校验后的 `difficultySet`；`LiveAssetManifest` 扩展 `difficulties`（其余标准难度 `StoredDifficulty` JSON，单房上限 64 个、单文件上限 8 MiB）与 `backgroundFiles`（其余难度独立背景图）；`LiveParticipant` / `presence` 透传 `difficultyId`。
  - `apiLiveBlobPut` 放行 `application/json`，使其余难度通过既有内容寻址直播临时 R2 池按需分发，不增加 Durable Object 单条快照体积。
- **按需读取、状态隔离与画布过滤（`liveDifficulty.ts` / `liveSession.ts` / `liveCanvasOverlay.ts` / `LiveTopBarControl.tsx` / `EditorView.tsx` / `useProjectOps.ts` / `useImportExport.ts`）**：
  - 主播开播/切图时按优先级上传音频、主背景、内嵌音效、其余标准难度 JSON 与其余难度背景图；观众切换难度时按需拉取、做 SHA-256 校验与内存缓存，同谱面集切难度复用已下载音频/背景/内嵌采样。
  - 观众切换到其他难度自动进入本端只读浏览（禁用编辑与画笔、暂停跟随、不打断主播及其他观众），游玩区与时间轴自动过滤不同难度的光标、选区、拖拽预览与笔迹；期间主播新 `op` 持续合并至权威快照，点击「回到主播当前难度并跟随」或重新跟随主播即零延迟切回并带上最新编辑。
  - 直播结束后已缓存到本地内存的难度仍可离线切换查看；通过独立 `liveViewerMapRef` 隔离直播远端谱面，防止自动缓存与导出误读本地多难度存档。
- **PWA 与更新日志**：PWA 缓存版本升至 `osl-pwa-v29`；公开更新日志新增第 257 条 `live-multi-difficulty-view` 并同步审计依据。

## 验证结果
- 关联测试：`vitest run` 8 套 / 62 项全部通过（`liveRoom.test.ts`、`liveSync.test.ts`、`liveChat.test.ts`、`difficultySet.test.ts`、`difficultySwitch.test.ts`、`pwa.test.ts`、`changelog.test.ts`、`wranglerAssets.test.ts`）。
- 静态检查与构建：变更文件 `eslint` 0 错误、`cloud/tsc --noEmit`、`tsc -b && vite build`（4,019 正式静态资源 / 4,067 产物隔离检查通过）、`cloud/scripts/build.mjs`（`dist-out/worker.mjs` SHA-256 `d8452fa39fce51126b6a8d201164cf82d27c308d40d593d50652a79a324a74fa`）与 `wrangler deploy --dry-run` 全部通过。
- 线上只读核验全部通过：`/` 返回 `200`（引用 `index-B6w5nX0_.js` 与 `index-CEIHhRXS.css`，SHA-256 与本机 `dist` 一致）；`/sw.js` 返回 `200`（`osl-pwa-v29`，SHA-256 一致）；`/assets/EditorView-agtNSfmZ.js` 与 `/assets/ChangelogPage-jsTUrjUR.js` 均返回 `200` 且 SHA-256 逐字节一致（含多难度切换与第 257 条更新日志标记）；`/api/health` 返回 `200 {"ok":true}`；`/api/libraries` 返回 `200`；`/l/nonexistent` 返回 `200` SPA 壳；`/api/live/rooms/000000/ticket` 返回 `404`。未写入任何生产业务数据。

## 回退版本
- 兼容回退 Worker 为 `1686b58a-e583-42be-bf5e-3f0739e9c0eb`（2026-11-23 13:31:50 版本）。

---

# 2026-11-23 性能与功能发布：直播同步全面提速与官网谱面镜像直连加载

2026-11-23 21:27:00（北京时间，UTC `2026-11-23T13:27:00Z`），正式站 https://hitsoundbox.com 切换至 Cloudflare Worker `293a08bd-3d99-45bd-86fc-e5d5db1339aa`，100% 流量已接管（覆盖 2026-11-23 15:00:14 的 `2643db8f-c53e-421e-9534-0823df42cf0d`）。

## 改动内容
- **官网谱面直播镜像直连加载（`liveMirror.ts` / `beatmapLinkCache.ts` / `useImportExport.ts` / `EditorView.tsx` / `liveSession.ts` / `cloud/src/liveRoom.ts`）**：
  - 链接导入或本地打开且已上传 osu! 官网的谱面，主播直接携带或探测 `mirrorSetId`，跳过本地音频、背景、原包音效与同包多难度上传，仅上传主播本地额外新增或替换的自定义音效。
  - 观众端优先直连 Sayo（失败自动回退 `osu.direct`）拉取 `.osz` 并本机解包全部音频、背景、原包音效与兄弟难度（零 R2 拉取即可秒切同包难度）；若镜像拉取失败或缺失主播本地自定义音效，自动发送 `asset-fallback` 触发主播按需补传或 R2 兜底。
- **非官网谱面全链路同步加速（`liveAssetTransfer.ts` / `liveApi.ts` / `rtcMesh.ts` / `liveSession.ts` / `LiveTopBarControl.tsx` / `cloud/src/liveApi.ts` / `cloud/src/worker.ts` / `cloud/src/guards.ts`）**：
  - 修复观众收到重复 `assets-updated` 时反复中断重启音频下载的问题；上传、下载与 SHA-256 计算均改为 4 并发，按唯一 SHA 去重并支持 ≤512 KiB 小文件经 `POST /api/live/rooms/:code/blobs/batch` 打包上传（404/405 自动回退单文件 `PUT`）。
  - 云端新增同主播账号 R2 服务端零上传复用（历史未过期直播房与个人云存档 `editor_blobs`，严格隔离跨账号与协作者 token）、合并 D1 查询并启用 `Cache-Control: immutable`。
  - 双方支持时通过 `assetChannel: true` 协商独立的 WebRTC 二进制通道 `hsb-live-assets`（`id: 10`，向下兼容老客户端）优先直传音频/采样并做 SHA-256 校验，与高频光标/画笔通道隔离；同步在顶部直播控制栏展示百分比进度条、镜像直连与 P2P 加速提示。
- **PWA 与更新日志**：PWA 缓存版本由 `osl-pwa-v30` 升至 `osl-pwa-v31`；公开更新日志新增第 258 条 `live-mirror-direct-and-fast-sync` 并同步审计依据。

## 验证结果
- 关联测试：`vitest run` 8 套 / 74 项全部通过（`liveRoom.test.ts`、`crossRequestPromiseIsolation.test.ts`、`liveSync.test.ts`、`liveFastSync.test.ts`、`liveChat.test.ts`、`beatmapLinkCache.test.ts`、`pwa.test.ts`、`changelog.test.ts`）。
- 静态检查与构建：变更文件 `eslint` 0 错误、`cloud/tsc --noEmit`、`tsc -b && vite build`（4,019 正式静态资源 / 4,067 产物隔离检查通过）、`cloud/scripts/build.mjs`（`dist-out/worker.mjs` SHA-256 `a027dafc91e49c3dc48cfd18cd7af75063baa0976bffdc73623e1487e7b74400`）与 `wrangler deploy --dry-run` 全部通过。
- 线上只读核验全部通过：`/` 返回 `200`（引用 `index-BY6GEnUl.js` 与 `index-BkTXHRbl.css`）；`/sw.js` 返回 `200`（`osl-pwa-v31`，SHA-256 逐字节一致）；`/assets/EditorView-BS7ifaoc.js` 与 `/assets/ChangelogPage-BXn3SMDB.js` 返回 `200` 且 SHA-256 逐字节一致（含 `hsb-live-assets`、`mirrorSetId`、`asset-fallback`、`/blobs/batch` 与第 258 条更新日志标记）；`/api/health` 返回 `200 {"ok":true}`；`/api/libraries` 返回 `200`；`/l/nonexistent` 返回 `200` SPA 壳；`POST /api/live/rooms/000000/blobs/batch` 返回 `404`。未写入任何生产业务数据。

## 回退版本
- 兼容回退 Worker 为 `2643db8f-c53e-421e-9534-0823df42cf0d`（2026-11-23 15:00:14 版本）。
