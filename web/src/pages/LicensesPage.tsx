import { useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  FileText,
  Scale,
} from 'lucide-react';
import { toast } from 'sonner';
import TopBar from '@/components/TopBar';
import {
  CollapsePanel,
  RevealGroup,
  StatusBadge,
  SurfaceCard,
  type StatusBadgeTone,
} from '@/components/ui';
import { usePageReady } from '@/lib/pageTransition';
import { useStore } from '@/store';
import './LicensesPage.css';

import rootLicenseRaw from '../../../LICENSE?raw';
import thirdPartyNoticesRaw from '../../../THIRD-PARTY-NOTICES.txt?raw';
import desktopSourceNoticeRaw from '../../../desktop/licenses/SOURCE-NOTICE.txt?raw';
import comboFontOflRaw from '../../../desktop/licenses/combo-font/OFL.txt?raw';
import comboFontSourcesRaw from '../../../desktop/licenses/combo-font/SOURCES.txt?raw';
import fontAwesomeLicenseRaw from '../../../desktop/licenses/lazer-fonts/FontAwesome-LICENSE.txt?raw';
import osuFrameworkLicenseRaw from '../../../desktop/licenses/lazer-fonts/osu-framework-LICENCE.txt?raw';
import lazerFontsSourcesRaw from '../../../desktop/licenses/lazer-fonts/SOURCES.txt?raw';
import lucideLicenseRaw from '../../../desktop/licenses/Lucide/LICENSE?raw';
import drumsSourcesRaw from '../../../desktop/licenses/samples/drums/SOURCES.txt?raw';
import ccBySa30Raw from '../../../desktop/licenses/samples/drums/cc-by-sa-3.0.txt?raw';
import cc010Raw from '../../../desktop/licenses/samples/drums/cc0-1.0.txt?raw';
import instrumentsSourcesRaw from '../../../desktop/licenses/samples/instruments/SOURCES.txt?raw';
import uprightKwLicenseRaw from '../../../desktop/licenses/samples/instruments/upright-kw-license.txt?raw';
import classicalGuitarLicenseRaw from '../../../desktop/licenses/samples/instruments/classical-guitar-license.txt?raw';
import blackGreenGuitarsLicenseRaw from '../../../desktop/licenses/samples/instruments/black-green-guitars-license.txt?raw';
import vscoViolinLicenseRaw from '../../../desktop/licenses/samples/instruments/vsco-violin-license.txt?raw';
import midiPianoLicenseRaw from '../../public/midi/piano/LICENSE.txt?raw';

interface LicenseSummaryItem {
  name: string;
  license: string;
  tone: StatusBadgeTone;
  detail: string;
}

interface LicenseCategory {
  id: string;
  title: string;
  subtitle: string;
  items: readonly LicenseSummaryItem[];
}

interface RawLicenseDocument {
  id: string;
  title: string;
  path: string;
  license: string;
  tone: StatusBadgeTone;
  description: string;
  content: string;
}

const CATEGORIES: readonly LicenseCategory[] = [
  {
    id: 'frameworks',
    title: '1. 核心框架与前端依赖',
    subtitle: '构成网页端、桌面端与实时音频处理引擎的基础开源库。',
    items: [
      {
        name: 'Tauri v2 & 官方插件',
        license: 'Apache-2.0 OR MIT',
        tone: 'info',
        detail: '桌面端壳体、IPC 通信与对话框 / 打开器 / 单实例 / 更新器插件（Copyright © 2017 - Present Tauri Apps Contributors）。',
      },
      {
        name: 'React / Vite / Tailwind / Zustand / Radix UI / Sonner / fflate / idb / music-metadata',
        license: 'MIT / Apache-2.0 / ISC / BSD',
        tone: 'success',
        detail: '前端渲染、状态管理、音频解析与压缩包处理库（详见 web/package-lock.json 与 desktop/package-lock.json）。',
      },
      {
        name: 'Signalsmith Stretch (WASM / AudioWorklet)',
        license: 'MIT',
        tone: 'success',
        detail: 'Copyright © 2022 Geraint Luff / Signalsmith Audio Ltd. 用于音频变速不变调处理。',
      },
      {
        name: 'Lucide Icons (lucide-react 0.562.0)',
        license: 'ISC / MIT',
        tone: 'success',
        detail: '全站界面矢量图标库（部分继承自 Feather MIT；其余版权归 Lucide Contributors 2025）。',
      },
    ],
  },
  {
    id: 'ported',
    title: '2. 移植与改编源代码',
    subtitle: '遵循原仓库许可证移植或适配的谱面与解压核心逻辑。',
    items: [
      {
        name: 'ppy/osu & ppy/osu-framework 谱面与玩法算法',
        license: 'MIT Licence',
        tone: 'accent',
        detail: 'Copyright © ppy Pty Ltd <contact@ppy.sh>。移植范围涵盖滑条路径近似、滑条事件生成、物件堆叠、跟随圈缓动、插值时钟及采样点查找。',
      },
      {
        name: 'web/cloud/src/boundedBzip2.ts',
        license: 'MIT',
        tone: 'success',
        detail: '改编自 bz2 1.0.1（Copyright © 2019 SheetJS LLC），用于安全有界的 bzip2 流解压。',
      },
    ],
  },
  {
    id: 'runtime-decoders',
    title: '3. 服务端归档解码与桌面运行时组件',
    subtitle: 'Cloudflare Worker 归档解压器及 Windows 桌面端平台组件（含非 MIT 许可提示）。',
    items: [
      {
        name: 'xz-decompress 0.2.3 (xz.wasm)',
        license: 'MIT / Public Domain',
        tone: 'info',
        detail: '基于 xzwasm（Steve Sanderson, MIT）、walloc（Igalia, S.L., MIT）与 xz-embedded（Lasse Collin / Igor Pavlov, Public Domain）。',
      },
      {
        name: '7z-wasm 1.2.0 & node-unrar-js 2.0.2',
        license: 'LGPL-2.1+ / unRAR 限制',
        tone: 'warning',
        detail: '包含 7-Zip（LGPL-2.1-or-later）与 Alexander L. Roshal 的 unRAR 免费软件限制条款：严禁利用 unRAR 源码重建专有 RAR 压缩算法或开发 RAR 兼容归档软件。',
      },
      {
        name: 'option-ext 0.2.0（Rust 传递依赖）',
        license: 'MPL-2.0',
        tone: 'warning',
        detail: '通过 tauri -> dirs -> dirs-sys 引入，依据 MPL-2.0 第 3.2 条提供源码地址：crates.io/crates/option-ext 与 github.com/soc/option-ext。',
      },
      {
        name: 'ICU4X / Unicode crates · webpki-roots · ring · encoding_rs · zlib-rs · rusqlite',
        license: 'Unicode-3.0 / CDLA-Permissive-2.0 / Apache-2.0 / ISC / BSD-3 / Zlib',
        tone: 'info',
        detail: 'Rust 桌面后端依赖的国际化数据、Mozilla 根证书、加密原语（含 BoringSSL/WHATWG 声明）与内置 SQLite（Public Domain）。',
      },
      {
        name: 'Microsoft Edge WebView2 Runtime & Loader · NSIS',
        license: 'Microsoft 专有许可 / Zlib + CPL-1.0',
        tone: 'neutral',
        detail: '静态链接的 WebView2LoaderStatic.lib 与运行库归 Microsoft Corporation 专有条款；NSIS 安装器含官方特殊链接例外的 CPL-1.0 LZMA 模块。',
      },
    ],
  },
  {
    id: 'fonts-icons',
    title: '4. 字体与视觉图集资源',
    subtitle: '编辑器 Playfield 数字图集与界面字体归属声明。',
    items: [
      {
        name: 'Combo 数字图集 (ComboNumerals-Bold)',
        license: 'SIL OFL 1.1',
        tone: 'info',
        detail: '基于 The Nunito Project Authors 的 Nunito Bold（google/fonts ofl/nunito）在 SIL Open Font License 1.1 下生成。',
      },
      {
        name: 'Font Awesome 5 Free Solid 字形 (U+F054)',
        license: 'SIL OFL 1.1 / CC BY 4.0',
        tone: 'info',
        detail: '字形图集源自 ppy/osu-framework（MIT）；Fonticons, Inc. 字体文件遵循 SIL OFL 1.1，图标遵循 CC BY 4.0。',
      },
      {
        name: 'HitsoundBox 原创图标、看板娘立绘与徽章美术',
        license: 'MIT',
        tone: 'accent',
        detail: '包含加音图标、应用图标、游客默认头像与站内徽章，随本项目原创资源按 MIT License 授权。',
      },
    ],
  },
  {
    id: 'audio-samples',
    title: '5. 音频采样与默认参考素材',
    subtitle: '工坊内置开源音源包及默认试听参考音效的版权边界。',
    items: [
      {
        name: '工坊鼓组：AVL Drumkits (Black Pearl & Red Zeppelin)',
        license: 'CC-BY-SA 3.0 Unported',
        tone: 'warning',
        detail: 'Glen MacArthur / AVL Drumkits 制作。任何基于此鼓组改编、混音或导出的衍生作品，必须保留原作者署名并以 CC-BY-SA 3.0 相同协议共享。',
      },
      {
        name: '工坊鼓组：Gogodze Phu Vol II',
        license: 'CC0 1.0 Universal',
        tone: 'success',
        detail: 'Karoryfer Lecolds / Karoryfer Samples 发布于公共领域（CC0 1.0）。',
      },
      {
        name: '工坊乐器与 MIDI 钢琴采样（4 套）',
        license: 'CC0 1.0 Universal',
        tone: 'success',
        detail: 'FreePats KW Upright Piano（含 MIDI 钢琴转码音频）& Spanish Classical Guitar、Karoryfer Black And Green Guitars、Versilian Studios VSCO 2 CE Violin。',
      },
      {
        name: '默认参考 Hitsound（45 个音频文件）',
        license: '非开源 · 原权利人保留版权',
        tone: 'danger',
        detail: '提取自 osu!stable 默认皮肤（emersion/osu-skin-default）。这些音频并非开源或 CC0 素材，仅作为本免费、非商业社区工具的默认参考试听音提供。',
      },
    ],
  },
];

const RAW_DOCUMENTS: readonly RawLicenseDocument[] = [
  {
    id: 'root-license',
    title: 'LICENSE（HitsoundBox 项目主许可）',
    path: 'LICENSE',
    license: 'MIT + Scope Note',
    tone: 'accent',
    description: 'HitsoundBox 原创源码与原创美术的 MIT 许可文本及适用范围界定。',
    content: rootLicenseRaw,
  },
  {
    id: 'third-party-notices',
    title: 'THIRD-PARTY-NOTICES.txt（第三方授权总清单）',
    path: 'THIRD-PARTY-NOTICES.txt',
    license: '完整归属清单',
    tone: 'info',
    description: '覆盖前端框架、Rust Crate、WebView2/NSIS、移植代码、Worker 解码器与全部音字体资源的完整声明。',
    content: thirdPartyNoticesRaw,
  },
  {
    id: 'desktop-source-notice',
    title: 'SOURCE-NOTICE.txt（桌面端运行时与离线资源声明）',
    path: 'desktop/licenses/SOURCE-NOTICE.txt',
    license: 'Desktop Attribution',
    tone: 'info',
    description: 'Tauri v2 桌面端运行时、WebView2 静态加载器、离线资源包与历史组件移除说明。',
    content: desktopSourceNoticeRaw,
  },
  {
    id: 'combo-font-ofl',
    title: 'Nunito Bold · SIL Open Font License 1.1',
    path: 'desktop/licenses/combo-font/OFL.txt',
    license: 'SIL OFL 1.1',
    tone: 'info',
    description: 'Combo 数字字体图集所用 Nunito Bold 的 SIL 开放字体许可证全文。',
    content: comboFontOflRaw,
  },
  {
    id: 'combo-font-sources',
    title: 'Combo 数字图集来源与生成说明',
    path: 'desktop/licenses/combo-font/SOURCES.txt',
    license: 'SIL OFL 1.1',
    tone: 'info',
    description: 'ComboNumerals-Bold 图集生成来源与上游版本记录。',
    content: comboFontSourcesRaw,
  },
  {
    id: 'osu-framework-licence',
    title: 'ppy/osu-framework · MIT Licence',
    path: 'desktop/licenses/lazer-fonts/osu-framework-LICENCE.txt',
    license: 'MIT Licence',
    tone: 'accent',
    description: '移植谱面逻辑及 Lazer 字形图集上游 ppy/osu-framework 的许可证原文。',
    content: osuFrameworkLicenseRaw,
  },
  {
    id: 'fontawesome-license',
    title: 'Font Awesome 5 Free 许可证原文',
    path: 'desktop/licenses/lazer-fonts/FontAwesome-LICENSE.txt',
    license: 'SIL OFL 1.1 / CC BY 4.0',
    tone: 'info',
    description: 'Font Awesome Free 图标与字体的双许可原文（CC BY 4.0 + SIL OFL 1.1 + MIT）。',
    content: fontAwesomeLicenseRaw,
  },
  {
    id: 'lazer-fonts-sources',
    title: 'Lazer 字体图集来源说明',
    path: 'desktop/licenses/lazer-fonts/SOURCES.txt',
    license: 'MIT / OFL 1.1 / CC BY 4.0',
    tone: 'info',
    description: 'FontAwesome-Solid_7.png 字形图集提取与归属记录。',
    content: lazerFontsSourcesRaw,
  },
  {
    id: 'lucide-license',
    title: 'Lucide Icons · ISC / MIT License',
    path: 'desktop/licenses/Lucide/LICENSE',
    license: 'ISC / MIT',
    tone: 'success',
    description: '全站界面图标库 lucide-react 的 ISC 许可证与 Feather MIT 原作者声明。',
    content: lucideLicenseRaw,
  },
  {
    id: 'drums-sources',
    title: '工坊鼓组采样来源清单',
    path: 'desktop/licenses/samples/drums/SOURCES.txt',
    license: 'CC-BY-SA 3.0 / CC0 1.0',
    tone: 'warning',
    description: 'AVL Drumkits（Black Pearl / Red Zeppelin）与 Karoryfer（Gogodze Phu Vol II）鼓组归属明细。',
    content: drumsSourcesRaw,
  },
  {
    id: 'cc-by-sa-30',
    title: 'Creative Commons Attribution-ShareAlike 3.0 Unported',
    path: 'desktop/licenses/samples/drums/cc-by-sa-3.0.txt',
    license: 'CC-BY-SA 3.0',
    tone: 'warning',
    description: 'AVL Drumkits 鼓组采样适用的 CC-BY-SA 3.0 完整法律条款文本。',
    content: ccBySa30Raw,
  },
  {
    id: 'cc0-10',
    title: 'Creative Commons Zero v1.0 Universal (CC0 1.0)',
    path: 'desktop/licenses/samples/drums/cc0-1.0.txt',
    license: 'CC0 1.0',
    tone: 'success',
    description: 'CC0 公共领域贡献协议完整法律条款文本（适用于 Gogodze 鼓组及全部内置乐器采样）。',
    content: cc010Raw,
  },
  {
    id: 'instruments-sources',
    title: '工坊乐器采样来源清单',
    path: 'desktop/licenses/samples/instruments/SOURCES.txt',
    license: 'CC0 1.0',
    tone: 'success',
    description: '4 套 CC0 乐器采样包来源、作者、原始协议与打包校验说明。',
    content: instrumentsSourcesRaw,
  },
  {
    id: 'upright-kw-license',
    title: 'FreePats KW Upright Piano 授权声明',
    path: 'desktop/licenses/samples/instruments/upright-kw-license.txt',
    license: 'CC0 1.0',
    tone: 'success',
    description: 'Gonzalo & Roberto 录制的立式钢琴采样授权文本。',
    content: uprightKwLicenseRaw,
  },
  {
    id: 'classical-guitar-license',
    title: 'FreePats Spanish Classical Guitar 授权声明',
    path: 'desktop/licenses/samples/instruments/classical-guitar-license.txt',
    license: 'CC0 1.0',
    tone: 'success',
    description: 'FreePats 西班牙古典吉他采样授权文本。',
    content: classicalGuitarLicenseRaw,
  },
  {
    id: 'black-green-guitars-license',
    title: 'Karoryfer Black And Green Guitars 授权声明',
    path: 'desktop/licenses/samples/instruments/black-green-guitars-license.txt',
    license: 'CC0 1.0',
    tone: 'success',
    description: 'Brian Wood / Karoryfer Samples 吉他采样授权文本。',
    content: blackGreenGuitarsLicenseRaw,
  },
  {
    id: 'vsco-violin-license',
    title: 'Versilian Studios VSCO 2 CE Violin 授权声明',
    path: 'desktop/licenses/samples/instruments/vsco-violin-license.txt',
    license: 'CC0 1.0',
    tone: 'success',
    description: 'Sam Gossner / Versilian Studios 小提琴采样授权文本。',
    content: vscoViolinLicenseRaw,
  },
  {
    id: 'midi-piano-license',
    title: 'MIDI 钢琴卷帘采样授权声明',
    path: 'web/public/midi/piano/LICENSE.txt',
    license: 'CC0 1.0',
    tone: 'success',
    description: 'MIDI 钢琴试听音色（转码自 FreePats UprightPianoKW）授权与来源说明。',
    content: midiPianoLicenseRaw,
  },
];

export default function LicensesPage() {
  usePageReady(true);
  const navigateLibrary = useStore((s) => s.navigateLibrary);
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set(['root-license']));
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const toggleDoc = (id: string) => {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const expandAll = () => setOpenIds(new Set(RAW_DOCUMENTS.map((doc) => doc.id)));
  const collapseAll = () => setOpenIds(new Set());

  const copyDocument = async (doc: RawLicenseDocument) => {
    try {
      await navigator.clipboard.writeText(doc.content);
      setCopiedId(doc.id);
      toast.success(`已复制 ${doc.path}`);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === doc.id ? null : cur));
      }, 1800);
    } catch {
      toast.error('复制失败，请手动展开文本选中复制');
    }
  };

  return (
    <div className="lic-page flex h-dvh w-screen flex-col overflow-hidden">
      <TopBar />
      <main className="lic-scroll osu-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="lic-container">
          <header className="lic-hero">
            <button
              type="button"
              className="lic-back-btn"
              onClick={() => navigateLibrary('official')}
            >
              <ArrowLeft size={14} />
              <span>返回首页</span>
            </button>

            <div className="lic-hero-head">
              <div>
                <p className="lic-eyebrow hsb-card-eyebrow">OPEN SOURCE LICENSES &amp; THIRD-PARTY NOTICES</p>
                <h1 className="lic-title">
                  <Scale size={26} strokeWidth={1.65} className="lic-title-icon" aria-hidden="true" />
                  <span>版权声明与第三方开源授权</span>
                </h1>
                <p className="lic-lead">
                  本页完整公示 HitsoundBox 原创源码与美术许可范围，以及仓库内所包含或依赖的全部第三方软件、移植算法、字体、音频采样与参考素材的原始授权文本。
                </p>
              </div>
              <div className="lic-hero-actions">
                <a
                  href="/THIRD-PARTY-NOTICES.txt"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="lic-action-link"
                >
                  <FileText size={14} />
                  <span>纯文本总表</span>
                  <ArrowUpRight size={13} />
                </a>
                <a
                  href="https://github.com/HatsuneMilai-design/HitsoundBox"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="lic-action-link is-primary"
                >
                  <span>GitHub 仓库</span>
                  <ArrowUpRight size={13} />
                </a>
              </div>
            </div>
          </header>

          <section aria-labelledby="lic-scope-heading">
            <SurfaceCard as="article" variant="solid" className="lic-scope-card">
              <div className="lic-scope-top">
                <h2 id="lic-scope-heading">本项目许可范围与非官方免责声明</h2>
                <StatusBadge tone="accent">MIT License · Original Code &amp; Artwork</StatusBadge>
              </div>
              <div className="lic-scope-grid">
                <div className="lic-scope-block">
                  <h3>HitsoundBox 原创内容</h3>
                  <p>
                    HitsoundBox 项目原创源代码与原创视觉美术采用 <strong>MIT License</strong>（Copyright © 2026 HitsoundBox Contributors）开源。上述 MIT 许可仅适用于本项目原创部分；第三方依赖库、移植代码、字体、音频采样包及默认参考素材均继续受各自原始许可证约束。
                  </p>
                </div>
                <div className="lic-scope-block">
                  <h3>非官方社区工具声明</h3>
                  <p>
                    HitsoundBox 是面向 <em>osu!</em> 制图者的独立免费开源社区工具，与 <strong>osu!</strong> 及 <strong>ppy Pty Ltd</strong> 无任何官方隶属、合作、授权或背书关系。内置的 45 个默认参考 Hitsound 仅作免费非商业参考试听用途，版权仍归原权利人所有。
                  </p>
                </div>
              </div>
            </SurfaceCard>
          </section>

          <section className="lic-section" aria-labelledby="lic-summary-heading">
            <div className="lic-section-head">
              <div>
                <h2 id="lic-summary-heading">分类授权总览</h2>
                <p>按软件依赖、移植逻辑、运行时组件、字体图标与音频采样分门别类汇总核心归属与合规约束。</p>
              </div>
            </div>

            <RevealGroup className="lic-category-stack">
              {CATEGORIES.map((category) => (
                <SurfaceCard key={category.id} as="article" variant="solid" className="lic-category-card">
                  <div className="lic-category-head">
                    <h3>{category.title}</h3>
                    <p>{category.subtitle}</p>
                  </div>
                  <div className="lic-item-list">
                    {category.items.map((item) => (
                      <div key={item.name} className="lic-item-row">
                        <div className="lic-item-main">
                          <div className="lic-item-title-row">
                            <strong>{item.name}</strong>
                            <StatusBadge tone={item.tone} size="sm">{item.license}</StatusBadge>
                          </div>
                          <p>{item.detail}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </SurfaceCard>
              ))}
            </RevealGroup>
          </section>

          <section className="lic-section" aria-labelledby="lic-raw-heading">
            <div className="lic-section-head">
              <div>
                <h2 id="lic-raw-heading">全部原始授权全文档案（共 <span className="hsb-num">{RAW_DOCUMENTS.length}</span> 份）</h2>
                <p>逐份完整保留仓库内每一份 LICENSE、THIRD-PARTY-NOTICES、SOURCES 与各采样包授权原文。</p>
              </div>
              <div className="lic-raw-controls">
                <button type="button" className="lic-ctrl-btn" onClick={expandAll}>
                  全部展开
                </button>
                <button type="button" className="lic-ctrl-btn" onClick={collapseAll}>
                  全部收起
                </button>
              </div>
            </div>

            <div className="lic-raw-list">
              {RAW_DOCUMENTS.map((doc) => {
                const isOpen = openIds.has(doc.id);
                const isCopied = copiedId === doc.id;
                return (
                  <SurfaceCard
                    key={doc.id}
                    as="article"
                    variant="solid"
                    active={isOpen}
                    className="lic-raw-card"
                    data-testid={`license-doc-${doc.id}`}
                  >
                    <div className="lic-raw-header">
                      <button
                        type="button"
                        className="lic-raw-toggle"
                        aria-expanded={isOpen}
                        onClick={() => toggleDoc(doc.id)}
                      >
                        <ChevronDown
                          size={16}
                          className={`lic-raw-chevron${isOpen ? ' is-open' : ''}`}
                          aria-hidden="true"
                        />
                        <div className="lic-raw-meta">
                          <div className="lic-raw-title-row">
                            <strong>{doc.title}</strong>
                            <StatusBadge tone={doc.tone} size="sm">{doc.license}</StatusBadge>
                          </div>
                          <span className="lic-raw-path">
                            <code>{doc.path}</code> · {doc.description}
                          </span>
                        </div>
                      </button>

                      <button
                        type="button"
                        className="lic-copy-btn"
                        aria-label={`复制 ${doc.path} 原文`}
                        onClick={() => void copyDocument(doc)}
                      >
                        {isCopied ? <Check size={14} /> : <Copy size={14} />}
                        <span>{isCopied ? '已复制' : '复制原文'}</span>
                      </button>
                    </div>

                    <CollapsePanel open={isOpen}>
                      <div className="lic-raw-body">
                        <pre className="lic-raw-pre osu-scroll">{doc.content}</pre>
                      </div>
                    </CollapsePanel>
                  </SurfaceCard>
                );
              })}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
