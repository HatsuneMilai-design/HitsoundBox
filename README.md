<div align="center">

<img src="./docs/assets/readme-banner.png" alt="HitsoundBox Banner" width="100%" />

<h1>HitsoundBox</h1>

<p>
  <strong>因实在受不了ppy编辑器，所以用AI自己开发了一个符合<a href=https://osu.ppy.sh/users/3045895>我</a>个人工作流的在线编辑器</strong>
</p>

<p>
  <strong>简体中文</strong> · <a href="./README_EN.md">English</a>
</p>

<p>
  <a href="https://hitsoundbox.com">
    <img src="https://img.shields.io/badge/Web%20App-hitsoundbox.com-ff66ab?style=flat-square&logo=googlechrome&logoColor=white" alt="Web App" />
  </a>
  <a href="https://github.com/HatsuneMilai-design/HitsoundBox/releases">
    <img src="https://img.shields.io/badge/Desktop-Tauri%20v2%20(Windows)-a78bfa?style=flat-square&logo=tauri&logoColor=white" alt="Desktop Tauri v2" />
  </a>
  <img src="https://img.shields.io/badge/Frontend-React%2019%20%2B%20Vite-38bdf8?style=flat-square&logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/Cloud-Cloudflare%20Workers-f97316?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-34d399?style=flat-square" alt="MIT License" />
  </a>
  <a href="#关于开发方式">
    <img src="https://img.shields.io/badge/Built%20with-AI--Assisted%20Dev-c084fc?style=flat-square" alt="Built with AI-Assisted Development" />
  </a>
</p>

<p>
  <a href="#核心特性">核心特性</a> ·
  <a href="#快速体验">快速体验</a> ·
  <a href="#架构概览">架构概览</a> ·
  <a href="#本地开发与构建">本地开发与构建</a> ·
  <a href="#关于开发方式">开发方式</a> ·
  <a href="#开源许可与版权声明">开源许可与版权声明</a>
</p>

</div>

---

**HitsoundBox** 是一套专为 *osu!* 音效制作与协同看图打造的开源工具，提供免安装网页端（[hitsoundbox.com](https://hitsoundbox.com)）与 Windows 桌面客户端，整合在线音效库、采样调制工坊、自定义 Hitsound 编辑器与实时协同直播。

## 核心特性

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎛️ 音效库与乐器工坊</h3>
      <ul>
        <li>聚合社区音效库与内置开源鼓组、钢琴、吉他、弦乐采样，在编辑器内即可直接挑选、试听与管理自定义采样包。</li>
        <li>内置采样调制与波形处理工坊，支持云端保存工坊工程并一键导出成品音效。</li>
        <li>集成 <strong>MIDI 钢琴卷帘与导出</strong>，方便音高编排与旋律向 Hitsound 制作。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🎼 专属 Hitsound 工作流编辑器</h3>
      <ul>
        <li>针对高频配音痛点重构操作：右键快捷覆盖/切换音效、<strong>径向备用音效序号转盘</strong>与直观的音效文件映射面板，告别繁琐弹窗点选。</li>
        <li>支持 <code>.osz</code> 与专属 <code>.hsb</code> 工程归档导入导出，打开浏览器即可直接编辑谱面音效。</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📡 实时协同直播模式</h3>
      <ul>
        <li>一键生成房间短链，访客免登录即可观摩；主播可细粒度开关编辑、画笔与聊天权限。</li>
        <li>基于 <strong>WebRTC DataChannel（主机星型直连）</strong> 承载高频光标、选区高亮与音频/谱面资产直传，并支持官网镜像加速拉取。</li>
        <li>配备游玩区自动消失画笔、时间轴成员标记、视角跟随与透明胶囊聊天室。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>💻 桌面端本地桥接与热更新</h3>
      <ul>
        <li>Windows 客户端（Tauri v2）可直接桥接本地 <em>osu!</em> Songs 与 Skins 目录，免去手动打包与导回步骤。</li>
        <li>支持轻量级前端 OTA 热更新，无需频繁重装整壳即可同步最新功能。</li>
      </ul>
    </td>
  </tr>
</table>

## 快速体验

| 平台 | 适用场景 | 获取与访问 |
| :--- | :--- | :--- |
| **网页端（Web / PWA）** | 免安装即开即用，在线挑选采样、编排谱面音效或开启协同直播 | [https://hitsoundbox.com](https://hitsoundbox.com) |
| **桌面端（Windows）** | 需要直读本地 *osu!* Songs 谱面库与 Skins 目录的离线增强工作流 | [GitHub Releases](https://github.com/HatsuneMilai-design/HitsoundBox/releases) |

<details>
<summary><strong>网页端 vs 桌面端能力对照</strong></summary>

| 能力项 | 网页端 | Windows 桌面端 |
| :--- | :---: | :---: |
| 在线音效库、采样调制工坊与 MIDI 卷帘 | ✅ | ✅ |
| <code>.osz</code> / <code>.hsb</code> 工程与快捷 Hitsound 工作流 | ✅ | ✅ |
| 实时协同直播（主播 / 访客 / WebRTC P2P） | ✅ | ✅ |
| 本地 <em>osu!</em> Songs 与 Skins 目录直连桥接 | — | ✅ |
| 前端 OTA 热更新 | — | ✅ |

</details>

## 架构概览

仓库采用双端共享为核心的 Monorepo 组织方式：

| 目录 | 技术栈 | 职责说明 |
| :--- | :--- | :--- |
| [`desktop/`](./desktop) | Tauri v2 · Rust · React 19 | Windows 桌面客户端、本地文件/皮肤桥接与热更新机制 |
| [`web/`](./web) | React 19 · Vite · TypeScript | 网页端主应用（含 PWA 支持与统一前端工作台） |
| [`web/cloud/`](./web/cloud) | Cloudflare Workers · D1 · R2 · Durable Objects | 后端 API、归档解压服务及协同直播房间 <code>LiveRoomDO</code> |
| [`packages/shared/`](./packages/shared) | TypeScript · CSS | 双端共用的 UI 原语、动效 Token 与核心工具模块 |
| [`docs/`](./docs) | Markdown · JSON | 设计方案、安全/功能审计报告与历史发布归档 |

## 本地开发与构建

<details>
<summary><strong>展开查看环境要求、依赖安装与常用开发/校验命令</strong></summary>

### 环境要求
- **Node.js**：`24.x`（Windows PowerShell 下请统一使用 `npm.cmd` / `npx.cmd`）
- **Rust 工具链 & Windows 构建环境**（仅构建桌面端时需要）

### 安装依赖
在仓库根目录及对应子工程目录安装依赖：

```powershell
npm.cmd ci
npm.cmd --prefix web ci
npm.cmd --prefix desktop ci
npm.cmd --prefix web/cloud ci
```

### 常用脚本

| 场景 | 命令 |
| :--- | :--- |
| 启动网页端开发服务器 | `npm.cmd run dev:web` |
| 启动云端 Worker 本地调试 | `npm.cmd run dev:cloud` |
| 启动桌面端开发模式 | `npm.cmd run tauri:dev` |
| 校验共享 UI 与 Shim 规范 | `npm.cmd run verify:shared` 与 `npm.cmd run verify:ui` |
| 分别验证 Web / Desktop / Cloud | `npm.cmd run verify:web` / `npm.cmd run verify:desktop` / `npm.cmd run verify:cloud` |
| 运行全量检查与测试 | `npm.cmd run test:all` |
| 构建桌面端安装包 | `npm.cmd run tauri:build` |

</details>

## 关于开发方式

本项目是一次 **Human-in-the-Loop + AI 协同开发** 实践：由人类作者主导产品定位、功能设计、交互体验、系统架构决策与真机/线上验收测试，并深度借助 **AI 编程助手** 完成跨端源码编写、单元测试补齐、安全审计与文档整理。

## 开源许可与版权声明

### 1. 原创代码与美术许可
本项目原创源代码与原创视觉设计采用 **[MIT License](./LICENSE)** 开源授权：

> Copyright © 2026 HitsoundBox Contributors

**适用边界声明**：上述 MIT 许可**仅适用于 HitsoundBox 项目原创源代码与原创美术资产**。仓库中包含或依赖的第三方开源库、移植逻辑、字体、音频采样及参考素材，均继续受各自原许可证条款约束。

### 2. 第三方开源组件与移植代码
- **谱面与编辑器核心算法移植**：部分滑条路径近似、滑条事件生成、堆叠计算、跟随圈缓动、插值时钟与采样点查询逻辑移植自 [`ppy/osu`](https://github.com/ppy/osu) 与 [`ppy/osu-framework`](https://github.com/ppy/osu-framework)（**MIT Licence**, Copyright © ppy Pty Ltd）。
- **核心引擎与框架**：
  - [Tauri v2](https://tauri.app/) 及官方插件（`Apache-2.0 OR MIT`）
  - [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/)（`MIT`, Copyright © 2022 Geraint Luff / Signalsmith Audio Ltd）
  - React / Vite / Tailwind CSS / Zustand / Radix UI / Lucide Icons（分别采用 `MIT`、`Apache-2.0`、`ISC`、`BSD` 等宽松开源协议）
- **云端归档解压与桌面运行时组件**：
  - `web/cloud/` 归档解码组件：`xz-decompress`（`MIT` / Public Domain）、`7z-wasm`（`GNU LGPL-2.1-or-later` + unRAR 限制条款）、`node-unrar-js`（`MIT` + Alexander L. Roshal unRAR 免费软件限制条款，禁止用于重建专有 RAR 压缩算法或开发兼容归档器）、`boundedBzip2.ts` 改编自 `bz2`（`MIT`, SheetJS LLC）。
  - 桌面端特定依赖提示：`option-ext`（`MPL-2.0`）、Unicode / ICU4X crates（`Unicode-3.0`）、`webpki-roots`（`CDLA-Permissive-2.0`）、Microsoft Edge WebView2 Loader/Runtime（适用 Microsoft WebView2 SDK 专有条款）与 NSIS（`Zlib/libpng` + `CPL-1.0` 特殊链接例外）。

### 3. 内置字体、采样与参考素材声明

| 类别 | 素材名称 / 来源 | 许可协议 | 使用约束说明 |
| :--- | :--- | :---: | :--- |
| **Combo 数字字体** | [Nunito Bold](https://github.com/google/fonts/tree/main/ofl/nunito)（The Nunito Project Authors） | **SIL OFL 1.1** | 详见 [`desktop/licenses/combo-font/OFL.txt`](./desktop/licenses/combo-font/OFL.txt) |
| **编辑器图标字形** | Font Awesome 5 Free Solid Atlas（源自 `ppy/osu-framework`） | **SIL OFL 1.1 / CC BY 4.0** | 字体受 OFL 1.1 约束，图标受 CC BY 4.0 约束 |
| **工坊鼓组采样** | Black Pearl & Red Zeppelin（Glen MacArthur / AVL Drumkits） | **CC-BY-SA 3.0** | 衍生改编与导出作品须保留原作者署名并以 **CC-BY-SA 3.0** 相同协议共享 |
| **工坊鼓组采样** | Gogodze Phu Vol II（Karoryfer Lecolds / Karoryfer Samples） | **CC0 1.0** | 公共领域贡献 |
| **工坊乐器与 MIDI 钢琴** | FreePats KW Upright Piano & Spanish Classical Guitar、Karoryfer Black And Green Guitars、Versilian Studios VSCO 2 CE Violin | **CC0 1.0** | 公共领域贡献 |
| **默认参考 Hitsound** | 45 个默认预览音效文件（提取自 `emersion/osu-skin-default`） | **非开源 / 原权利人版权所有** | **不属于开源或 CC0 素材**，仅作为本免费、非商业社区工具的默认参考试听音内置 |

完整逐项第三方许可证文本与归属明细请参阅仓库根目录的 [`THIRD-PARTY-NOTICES.txt`](./THIRD-PARTY-NOTICES.txt) 与桌面端清单 [`desktop/licenses/THIRD-PARTY-NOTICES.txt`](./desktop/licenses/THIRD-PARTY-NOTICES.txt)。

### 4. 非官方免责声明
**HitsoundBox** 是一个独立的免费开源社区辅助工具，与 **osu!** 及 **ppy Pty Ltd** 无任何官方隶属、合作、授权或背书关系。*osu!* 为其各自权利人的注册商标或版权资产。
