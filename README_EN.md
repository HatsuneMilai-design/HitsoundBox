<div align="center">

<img src="./docs/assets/readme-banner.png" alt="HitsoundBox Banner" width="100%" />

<h1>HitsoundBox</h1>

<p>
  <strong>An <em>osu!</em> Hitsound Workshop, Beatmap Audio Editor &amp; Real-Time Collaborative Live Studio</strong>
</p>

<p>
  <a href="./README.md">简体中文</a> · <strong>English</strong>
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
  <a href="#development-approach">
    <img src="https://img.shields.io/badge/Built%20with-AI--Assisted%20Dev-c084fc?style=flat-square" alt="Built with AI-Assisted Development" />
  </a>
</p>

<p>
  <a href="#core-features">Core Features</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#architecture-overview">Architecture</a> ·
  <a href="#local-development--build">Development</a> ·
  <a href="#development-approach">AI Collaboration</a> ·
  <a href="#license--copyright-notices">License &amp; Notices</a>
</p>

</div>

---

**HitsoundBox** is an open-source toolkit built for *osu!* mappers and hitsounders, delivered as both an instant-access web app ([hitsoundbox.com](https://hitsoundbox.com)) and a native Windows desktop client. Whether you are browsing open-source drum/instrument samples, arranging beatmap hitsounds in detail, or hosting a live collaborative session with annotations and synced playback, everything runs in one unified workflow.

## Core Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎛️ Sound Library &amp; Instrument Workshop</h3>
      <ul>
        <li>Built-in open-source drums, pianos, guitars, and strings with instant preview, category filtering, and search.</li>
        <li>Custom sample uploads, waveform inspection, and cloud workshop organization for personal sound packs.</li>
        <li>Integrated <strong>MIDI Piano Roll &amp; Export</strong> to assist pitched and melodic hitsound authoring.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🎼 Beatmap Hitsound Editor</h3>
      <ul>
        <li>Supports <code>.osz</code> and <code>.hsb</code> project import/export with a 60fps playfield, detailed timeline, and song overview bar.</li>
        <li>Tailored for fast hitsounding: right-click quick toggles, radial sample-index wheel, and slider node controls.</li>
        <li>Powered by <strong>Signalsmith Stretch</strong> for pitch-preserved rate preview during playback.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📡 Real-Time Collaborative Live Mode</h3>
      <ul>
        <li>One-click short room links with guest viewing; hosts control edit, drawing, and chat permissions granularly.</li>
        <li>Host-star <strong>WebRTC DataChannel</strong> mesh for low-latency cursors, selection highlights, and direct asset transfer.</li>
        <li>Includes auto-fading playfield pen strokes, overview pin markers with follow mode, and a translucent chat overlay with clickable timestamps.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>💻 Dual-Platform &amp; Desktop Enhancements</h3>
      <ul>
        <li>Desktop (Tauri v2) and Web share core editor logic, unified UI primitives, and motion tokens.</li>
        <li>Windows client bridges directly to your local <em>osu!</em> Songs &amp; Skins directories with bundled offline reference assets.</li>
        <li>Supports lightweight frontend OTA updates alongside full native installer releases.</li>
      </ul>
    </td>
  </tr>
</table>

## Quick Start

| Platform | Best For | Link |
| :--- | :--- | :--- |
| **Web App (PWA)** | Zero-install access for sample browsing, online hitsound editing, and live collaboration | [https://hitsoundbox.com](https://hitsoundbox.com) |
| **Desktop (Windows)** | Direct local *osu!* beatmap/skin bridging, offline assets, and native performance | [GitHub Releases](https://github.com/lhm980815-design/HitsoundBox/releases) |

<details>
<summary><strong>Web vs. Windows Desktop Comparison</strong></summary>

| Capability | Web App | Windows Desktop |
| :--- | :---: | :---: |
| Online sound library preview &amp; search | ✅ | ✅ |
| <code>.osz</code> / <code>.hsb</code> import/export &amp; full hitsound editing | ✅ | ✅ |
| Live collaboration (Host / Guest / WebRTC P2P) | ✅ | ✅ |
| Local <em>osu!</em> Songs &amp; Skins directory bridge | — | ✅ |
| Offline bundled reference sounds &amp; frontend OTA updates | — | ✅ |

</details>

## Architecture Overview

| Directory | Stack | Responsibility |
| :--- | :--- | :--- |
| [`desktop/`](./desktop) | Tauri v2 · Rust · React 19 | Windows desktop client, local filesystem/skin bridge, and updater scripts |
| [`web/`](./web) | React 19 · Vite · TypeScript | Primary web application and PWA frontend |
| [`web/cloud/`](./web/cloud) | Cloudflare Workers · D1 · R2 · Durable Objects | Backend API, archive extraction workers, and <code>LiveRoomDO</code> state coordinator |
| [`packages/shared/`](./packages/shared) | TypeScript · CSS | Shared UI primitives, motion system, and core utilities across Web &amp; Desktop |
| [`docs/`](./docs) | Markdown · JSON | Design documents, security/feature audits, and release archives |

## Local Development &amp; Build

<details>
<summary><strong>Expand for prerequisites, dependency installation, and common scripts</strong></summary>

### Prerequisites
- **Node.js**: `24.x` (On Windows PowerShell, prefer `npm.cmd` / `npx.cmd`)
- **Rust toolchain &amp; Windows build tools** (required only when building the desktop shell)

### Install Dependencies

```powershell
npm.cmd ci
npm.cmd --prefix web ci
npm.cmd --prefix desktop ci
npm.cmd --prefix web/cloud ci
```

### Common Commands

| Task | Command |
| :--- | :--- |
| Start Web dev server | `npm.cmd run dev:web` |
| Start local Cloud Worker | `npm.cmd run dev:cloud` |
| Start Desktop Tauri dev | `npm.cmd run tauri:dev` |
| Verify shared shims &amp; UI rules | `npm.cmd run verify:shared` and `npm.cmd run verify:ui` |
| Verify Web / Desktop / Cloud | `npm.cmd run verify:web` / `npm.cmd run verify:desktop` / `npm.cmd run verify:cloud` |
| Run full verification suite | `npm.cmd run test:all` |
| Build Desktop installer | `npm.cmd run tauri:build` |

</details>

## Development Approach

This project is built through a **Human-in-the-Loop + AI-assisted workflow**: the human maintainer leads product direction, feature design, UX/UI decisions, system architecture, and final verification, while collaborating extensively with **AI coding assistants** for cross-platform implementation, automated testing, security audits, and documentation.

## License &amp; Copyright Notices

### 1. Original Code &amp; Artwork
Original source code and original visual assets in this repository are licensed under the **[MIT License](./LICENSE)**:

> Copyright © 2026 HitsoundBox Contributors

**Scope Note**: The MIT License applies **only** to original source code and original artwork created by the HitsoundBox project. Third-party libraries, ported code, fonts, audio samples, and bundled reference assets remain governed by their respective licenses.

### 2. Third-Party Components &amp; Ported Code
- **Beatmap &amp; Gameplay Logic**: Slider path approximation, slider event generation, stacking, follow-circle easing, interpolating framed clock, and sample point lookup logic are ported from [`ppy/osu`](https://github.com/ppy/osu) and [`ppy/osu-framework`](https://github.com/ppy/osu-framework) (**MIT Licence**, Copyright © ppy Pty Ltd).
- **Core Frameworks &amp; Audio DSP**:
  - [Tauri v2](https://tauri.app/) &amp; official plugins (`Apache-2.0 OR MIT`)
  - [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/) (`MIT`, Copyright © 2022 Geraint Luff / Signalsmith Audio Ltd)
  - React, Vite, Tailwind CSS, Zustand, Radix UI, Lucide Icons (`MIT` / `Apache-2.0` / `ISC` / `BSD`)
- **Archive Decoders &amp; Desktop Platform Components**:
  - `web/cloud/` archive decoders: `xz-decompress` (`MIT` / Public Domain), `7z-wasm` (`GNU LGPL-2.1-or-later` + unRAR restriction), `node-unrar-js` (`MIT` + Alexander L. Roshal unRAR freeware license prohibiting recreating RAR compression or developing RAR-compatible archivers), and `boundedBzip2.ts` adapted from `bz2` (`MIT`, SheetJS LLC).
  - Desktop runtime notices: `option-ext` (`MPL-2.0`), Unicode/ICU4X crates (`Unicode-3.0`), `webpki-roots` (`CDLA-Permissive-2.0`), Microsoft Edge WebView2 Loader/Runtime (Microsoft proprietary SDK license), and NSIS (`Zlib/libpng` + `CPL-1.0` with special linking exception).

### 3. Bundled Fonts, Audio Samples &amp; Reference Assets

| Category | Asset / Source | License | Terms &amp; Notes |
| :--- | :--- | :---: | :--- |
| **Combo Numerals Font** | [Nunito Bold](https://github.com/google/fonts/tree/main/ofl/nunito) (The Nunito Project Authors) | **SIL OFL 1.1** | See [`desktop/licenses/combo-font/OFL.txt`](./desktop/licenses/combo-font/OFL.txt) |
| **Editor Icon Glyph** | Font Awesome 5 Free Solid Atlas (via `ppy/osu-framework`) | **SIL OFL 1.1 / CC BY 4.0** | Font files under SIL OFL 1.1; icons under CC BY 4.0 |
| **Workshop Drums** | Black Pearl &amp; Red Zeppelin (Glen MacArthur / AVL Drumkits) | **CC-BY-SA 3.0** | Derivative adaptations and exports must retain attribution and be shared under **CC-BY-SA 3.0** |
| **Workshop Drums** | Gogodze Phu Vol II (Karoryfer Lecolds / Karoryfer Samples) | **CC0 1.0** | Public domain dedication |
| **Workshop Instruments &amp; MIDI Piano** | FreePats KW Upright Piano &amp; Spanish Classical Guitar, Karoryfer Black And Green Guitars, Versilian Studios VSCO 2 CE Violin | **CC0 1.0** | Public domain dedication |
| **Default Reference Hitsounds** | 45 reference audio files extracted from `emersion/osu-skin-default` | **All Rights Reserved (Non-Open-Source)** | **NOT** open-source or CC0 assets; included solely as default reference preview sounds in this free, non-commercial community tool |

For complete package-by-package attributions and license texts, see [`THIRD-PARTY-NOTICES.txt`](./THIRD-PARTY-NOTICES.txt) and [`desktop/licenses/THIRD-PARTY-NOTICES.txt`](./desktop/licenses/THIRD-PARTY-NOTICES.txt).

### 4. Non-Affiliation Disclaimer
**HitsoundBox** is an independent, free, and non-commercial community tool. It is not affiliated with, endorsed by, or sponsored by **osu!** or **ppy Pty Ltd**. *osu!* and related assets remain the property of their respective copyright holders.
