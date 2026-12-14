# 2026-11-30 发布记录（Web + Cloud + Desktop v1.0.12）

## 1. 发布概览

- **发布日期**：2026-11-30
- **网页端正式发布目录**：`F:\AI\所有项目\osu-sound-library\发布`
- **Cloudflare Worker Version ID**：`0e2ef8bf-5011-42b8-9d6d-d7c4cd603ac5`（前一版本：`8ddb001d-95ed-4f12-8216-eecd640292a3`）
- **PWA Cache 版本**：`osl-pwa-v54`
- **桌面客户端发布版本**：`v1.0.12`（NSIS 安装包 + Tauri 自动更新清单已上传至 R2 `osl-sounds`）

## 2. 变更内容

### 网页端与 Cloud
1. **网页端设置对所有用户可见**
   - `src/components/TopBar.tsx`：顶栏新增通用设置图标按钮（`data-testid="topbar-web-settings-btn"`），访客与已登录用户均可无条件打开 `<WebSettingsDialog />`。
   - `src/components/WebSettingsDialog.tsx`：弹窗标记 `data-editor-modal="true"` 并更新标题为「外观、光标与看板娘」，内置「看板娘『十云』」可见性开关（`web-setting-mascot-enabled`）。
   - `src/editor/ui/EditorAppNavigation.tsx` & `src/editor/EditorView.tsx`：编辑器左上角菜单新增「网页端设置」入口（`data-testid="editor-open-web-settings"`）直连 `<WebSettingsDialog />`。
2. **编辑器难度切换实时识别与防串上下文**
   - `src/lib/mascotEditorBridge.ts`、`src/editor/EditorView.tsx`、`src/editor/beatmap/mascotMapsetReader.ts`、`src/lib/api.ts`、`src/components/mascot/MascotWidget.tsx` 及 `cloud/src/mascot.ts`：新增 `difficultyId` / `difficultyVersion` / `getLiveState`、`currentDifficulty` 与 `switchedFromDifficulty` 传递，并在切换当前编辑难度时即时发布状态、隔离历史对话难度上下文。
3. **「十云」立绘轮廓判定与快捷交互**
   - `src/components/mascot/MascotWidget.css` & `MascotWidget.tsx`：使用 62 点角色立绘 `clip-path: polygon(...)` 替换整块矩形判定，左悬停弹出快捷对话按钮（支持右侧翻转兜底），底部输入条点击页面空白自动收起而保留回复气泡。
4. **更新日志与 PWA 缓存**
   - `src/data/changelog.ts` 与 `ui-audit/2026-10-15/changelog-release/history-coverage.json`：更新条目 `mascot-mapset-rc-knowledge-and-toggle`（`2026-11-30 08:15:00` / `2026-11-30T00:15:00.000Z`）。
   - `public/sw.js` 与 `tests/pwa.test.ts`：升级至 `osl-pwa-v54`。

### 桌面客户端（`v1.0.12`）
- 同步上述「十云」编辑器实时难度切换识别、`runDesktopOfflineFallback` 当前难度传递及立绘轮廓命中/左悬停快捷对话/空白点击收起输入栏。
- `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 版本递增至 `1.0.12`。
- 通过 `node scripts/publish-release.mjs` 完成构建、签名并上传：
  - 安装包：`HitsoundBox_1.0.12_x64-setup.exe`（`9,623,200 bytes` / `9.18 MiB`）
  - SHA-256：`078d9bb7d68611ce826c082b9eacfaad962d493389d0e1c94fc0a305912e57e1`
  - R2 Key：`releases/desktop/v1.0.12/HitsoundBox_1.0.12_x64-setup.exe` 与 `releases/desktop/latest.json`

## 3. 构建、测试与线上核验记录

### 本地验证
- **网页端（`codex`）**：
  - `eslint` 检查通过
  - `vitest run tests/pwa.test.ts tests/webSettings.test.ts tests/changelog.test.ts tests/mascot.test.ts`：4 个测试文件 / 28 个用例全部通过（前期全量相关套件 9 个文件 / 67 个用例通过）
  - `tsc -b && vite build` 通过
- **桌面端（`Hitsoundbox客户端`）**：
  - `npm.cmd run typecheck` 通过
  - 变更文件 `eslint`（12 个文件）通过
  - `npm.cmd test`：29 个测试文件 / 212 个用例全部通过

### 线上只读核验（`https://hitsoundbox.com`）
- `/`：`200`，HTML 引用 `index-Bo7Fsmgz.js` 与 `index-DpArsXbg.css`
- `/sw.js`：`200`，`osl-pwa-v54`，SHA-256 `a76603049f8f43d3c0e1b05171fc617c605b4a43dd1270ab0445d08c5b64e76d`
- `/assets/index-Bo7Fsmgz.js`：`200`，SHA-256 `63a35c6abd6f6f02049d3fe00edf22eb8366ace7ddc8a00a596299ca9a3ed2e5`
- `/assets/index-DpArsXbg.css`：`200`，SHA-256 `876ef04b8e7150ce52676e1bb4806b070f1f6bb4dbd73f1aab1e8ef9daf7afba`
- `/assets/EditorView-DDwUhUjE.js`：`200`，SHA-256 `a4278a7c462070462408bb4d2c703f2d8ae1e724d421854e84b9aee84f7d728a`
- `/api/health`：`200`（`{"ok":true}`）
- `/api/changelog`：`200`，`changelog[0].id = "mascot-mapset-rc-knowledge-and-toggle"`
- `/api/desktop/latest`：`200`，`version = "1.0.12"`，`filename = "HitsoundBox_1.0.12_x64-setup.exe"`，`size = 9623200`，`sha256 = "078d9bb7d68611ce826c082b9eacfaad962d493389d0e1c94fc0a305912e57e1"`
- `/api/desktop/updater/latest.json`：`200`，`version = "1.0.12"`，`platforms["windows-x86_64"].url = "https://hitsoundbox.com/api/desktop/download/v1.0.12/HitsoundBox_1.0.12_x64-setup.exe"`，`signature` 非空
