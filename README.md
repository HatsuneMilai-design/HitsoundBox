<div align="center">

<img src="./docs/assets/readme-banner.png" alt="HitsoundBox Banner" width="100%" />

<h1>HitsoundBox</h1>

<p>
  <strong>面向 <em>osu!</em> 制图者的音效工坊、谱面音效编辑器与实时协同直播平台</strong>
</p>

<p>
  <strong>简体中文</strong> · <a href="./README_EN.md">English</a>
</p>

<p>
  <a href="https://hitsoundbox.com">
    <img src="https://img.shields.io/badge/Web%20App-hitsoundbox.com-ff66ab?style=flat-square&logo=googlechrome&logoColor=white" alt="Web App" />
  </a>
  <a href="https://github.com/lhm980815-design/HitsoundBox/releases">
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

**HitsoundBox** 是一套专为 *osu!* 谱面制图与音效制作打造的开源工具集，提供开箱即用的网页端（[hitsoundbox.com](https://hitsoundbox.com)）与功能完整的 Windows 桌面客户端。无论你是寻找高质量免费鼓组/乐器采样、精细编排整张谱面的 Hitsound，还是与好友远程同屏看图、画笔标注与实时协作调音，都可以在同一套统一工作流中完成。

## 核心特性

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎛️ 音效库与乐器工坊</h3>
      <ul>
        <li>内置精选开源鼓组、钢琴、吉他与弦乐采样，支持即点试听、分类筛选与关键词检索。</li>
        <li>支持自定义采样上传、波形预览与云端工坊项目整理，快速构建专属音效包。</li>
        <li>集成 <strong>MIDI 钢琴卷帘与导出</strong>，辅助音高编排与旋律向 Hitsound 制作。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🎼 谱面音效编辑器</h3>
      <ul>
        <li>原生支持 <code>.osz</code> 与 <code>.hsb</code> 工程导入导出，提供 60fps Playfield、详细时间轴与整曲全览条。</li>
        <li>针对高效配音打磨：右键快捷增删改音效、径向备用音效序号转盘、滑条节点精细控制。</li>
        <li>内置 <strong>Signalsmith Stretch</strong> 音频引擎，支持变速不变调（Rate Pitch Preservation）试听。</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📡 实时协同直播模式</h3>
      <ul>
        <li>一键生成房间短链，支持访客免登录观看；主播可细粒度开关编辑、画笔与聊天权限。</li>
        <li>基于 <strong>WebRTC DataChannel（主机星型直连）</strong> 承载高频光标、选区高亮与音频/谱面资产传输。</li>
        <li>配备游玩区自动消失画笔、时间轴成员标记与视角跟随、透明胶囊聊天室（支持时间戳点击跳转）。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>💻 双端同步与桌面增强</h3>
      <ul>
        <li>桌面端（Tauri v2）与网页端共享核心编辑器逻辑与统一动效界面规范。</li>
        <li>桌面端支持直接桥接本地 <em>osu!</em> 谱面库与皮肤目录，内置离线默认参考音效包。</li>
        <li>支持轻量级前端 OTA 热更新与整壳自动更新，兼顾迭代速度与本地性能。</li>
      </ul>
    </td>
  </tr>
</table>

## 快速体验

| 平台 | 适用场景 | 获取与访问 |
| :--- | :--- | :--- |
| **网页端（Web / PWA）** | 免安装即开即用，随时试听采样、在线编辑谱面或开启/加入协同直播 | [https://hitsoundbox.com](https://hitsoundbox.com) |
| **桌面端（Windows）** | 需要直读本地 *osu!* 谱面库、调用本地皮肤资源与更高离线性能 | [GitHub Releases](https://github.com/lhm980815-design/HitsoundBox/releases) |

<details>
<summary><strong>网页端 vs 桌面端能力对照</strong></summary>

| 能力项 | 网页端 | Windows 桌面端 |
| :--- | :---: | :---: |
| 在线音效库试听与检索 | ✅ | ✅ |
| <code>.osz</code> / <code>.hsb</code> 导入导出与完整音效编辑 | ✅ | ✅ |
| 实时协同直播（主播 / 访客 / WebRTC P2P） | ✅ | ✅ |
| 本地 <em>osu!</em> 歌曲库与皮肤目录直连桥接 | — | ✅ |
| 离线内置默认参考音效与前端 OTA 热更新 | — | ✅ |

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
