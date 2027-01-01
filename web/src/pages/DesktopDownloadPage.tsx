import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  AudioLines,
  Disc3,
  Download,
  Folder,
  Heart,
  Pause,
  Play,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import TopBar from '@/components/TopBar';
import { useStore } from '@/store';
import { usePageReady } from '@/lib/pageTransition';
import { fetchAdminDesktopReleaseApi, type AdminDesktopReleaseInfo } from '@/lib/api';
import { DEFAULT_PUBLIC_RELEASE_NOTES, separateDesktopReleaseNotes } from '@/lib/releaseNotes';
import {
  fetchLatestDesktopRelease,
  formatReleaseDate,
  formatReleaseSize,
  type PublicDesktopRelease,
} from '@/lib/desktopRelease';
import './DesktopDownloadPage.css';

const HIGHLIGHTS = [
  {
    title: '本地 Songs 秒级索引',
    desc: '自动识别 osu!stable 与 lazer 谱面目录，按模式与关键词即时检索，无需反复上传 .osz。',
  },
  {
    title: '直接写回谱面目录',
    desc: '在编辑器完成音效编排后一键保存回本地文件夹，异常中断自动回滚保护原图安全。',
  },
  {
    title: '本地 Skins 皮肤直读',
    desc: '自动读取你的 osu! 皮肤目录，预览面板与音效试听即刻还原熟悉手感。',
  },
  {
    title: '原生下载与自动更新',
    desc: '多线程直连拉取谱面并自动切换国内镜像；内置离线原声，启动静默检查并支持应用内升级。',
  },
] as const;

const FAQS = [
  {
    q: 'Windows 提示「Windows 已保护你的电脑」（SmartScreen）怎么办？',
    a: '桌面客户端使用开源签名机制保护更新包完整性、暂未购买商业代码签名证书，首次运行安装程序时 Windows 可能会弹出提示。点击弹窗中的「更多信息」→「仍要运行」即可正常安装。',
  },
  {
    q: '需要提前安装 WebView2 或其他运行库吗？',
    a: 'Windows 10（版本 1803 及以上）和 Windows 11 通常已自带 WebView2。若系统缺少运行环境，安装程序会自动引导补齐，无需手动寻找安装包。',
  },
  {
    q: '后续发布新版本时如何更新？',
    a: '客户端启动后会自动检查更新，也可以在左侧边栏底部头像菜单或「设置 → 软件更新」中点击「检查更新」。所有更新包均经过本地加密签名校验，可直接在应用内完成下载并重启升级。',
  },
  {
    q: '客户端的本地数据与保存文件放在哪里？',
    a: '配置、索引缓存与登录凭据保存在系统的应用数据目录中（可在「设置 → 运行信息」查看路径）；也可以自定义本地 Songs / Skins 及导出保存目录。',
  },
] as const;

const DEMO_CREATORS = [
  'Kuroha',
  'Natsume',
  'Aoi_HS',
  'Mizuha',
  'SoraLab',
  'TowaKit',
  'HaruWorks',
  'Ren_Audio',
  'YukiKit',
  'ShiroSound',
] as const;

const DEMO_PACK_TITLES = [
  '官方音效',
  '柔和打击组',
  '鼓组精选',
  '原声层叠包',
  '清脆滑条套组',
] as const;

const DEMO_SOUNDS = [
  { name: 'soft-hitnormal.wav', path: 'soft / standard', format: 'WAV', duration: '0:00.28', size: '24.6 KB' },
  { name: 'drum-hitclap.wav', path: 'drum / percussion', format: 'WAV', duration: '0:00.34', size: '31.2 KB' },
  { name: 'normal-hitfinish.ogg', path: 'normal / accent', format: 'OGG', duration: '0:00.82', size: '42.8 KB' },
  { name: 'soft-hitwhistle.wav', path: 'soft / whistle', format: 'WAV', duration: '0:00.46', size: '28.4 KB' },
  { name: 'drum-sliderslide.wav', path: 'drum / slider', format: 'WAV', duration: '0:01.14', size: '68.0 KB' },
  { name: 'taiko-normal-hitclap.wav', path: 'taiko / normal', format: 'WAV', duration: '0:00.22', size: '19.5 KB' },
  { name: 'soft-slidertick.wav', path: 'soft / slider', format: 'WAV', duration: '0:00.14', size: '11.2 KB' },
  { name: 'normal-hitnormal2.wav', path: 'normal / layer', format: 'WAV', duration: '0:00.31', size: '26.1 KB' },
  { name: 'drum-hitfinish.wav', path: 'drum / crash', format: 'WAV', duration: '0:01.06', size: '58.4 KB' },
  { name: 'applause.mp3', path: 'other / ranking', format: 'MP3', duration: '0:02.18', size: '138.0 KB' },
  { name: 'sectionpass.wav', path: 'other / cue', format: 'WAV', duration: '0:00.94', size: '51.9 KB' },
  { name: 'soft-hitclap3.ogg', path: 'soft / variant', format: 'OGG', duration: '0:00.37', size: '18.7 KB' },
  { name: 'normal-hitwhistle4.wav', path: 'normal / airy', format: 'WAV', duration: '0:00.52', size: '34.9 KB' },
] as const;

function pickRandom<T>(pool: readonly T[], count: number): T[] {
  const copy = [...pool];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
}

function createRandomDesktopPreview() {
  const creators = pickRandom(DEMO_CREATORS, 3);
  const activeTreeIndex = Math.floor(Math.random() * 4);
  const activePack =
    activeTreeIndex === 0
      ? DEMO_PACK_TITLES[Math.floor(Math.random() * DEMO_PACK_TITLES.length)]
      : `${creators[activeTreeIndex - 1]} · 精选`;

  return {
    beatmapCount: 840 + Math.floor(Math.random() * 1641),
    totalCount: 32 + Math.floor(Math.random() * 65),
    creators,
    activeTreeIndex,
    activePack,
    sounds: pickRandom(DEMO_SOUNDS, 5),
    playingIndex: Math.floor(Math.random() * 4),
  };
}

export default function DesktopDownloadPage() {
  usePageReady(true);
  const setView = useStore((s) => s.setView);
  const user = useStore((s) => s.user);
  const isAdmin = user?.role === 'admin' || user?.role === 'superadmin';
  const [release, setRelease] = useState<PublicDesktopRelease | null>(null);
  const [adminRelease, setAdminRelease] = useState<AdminDesktopReleaseInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [releaseAttempt, setReleaseAttempt] = useState(0);
  const [preview] = useState(() => createRandomDesktopPreview());

  useEffect(() => {
    let alive = true;
    void fetchLatestDesktopRelease()
      .then((data) => {
        if (alive) setRelease(data);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [releaseAttempt]);

  useEffect(() => {
    if (!isAdmin) return;
    let alive = true;
    void fetchAdminDesktopReleaseApi()
      .then((data) => {
        if (alive) setAdminRelease(data);
      })
      .catch(() => {
        if (alive) setAdminRelease(null);
      });
    return () => {
      alive = false;
    };
  }, [isAdmin, user?.id]);

  const versionLabel = release ? `v${release.version}` : null;
  const downloadHref = release?.downloadUrl ?? '/api/desktop/download';
  const sizeLabel = release ? formatReleaseSize(release.size) : null;
  const dateLabel = release ? formatReleaseDate(release.pubDate) : null;
  const osLabel = release?.minOs ?? 'Windows 10 / 11 (64-bit)';
  const activeAdminRelease = isAdmin && adminRelease?.version === release?.version ? adminRelease : null;
  const separatedNotes = release
    ? separateDesktopReleaseNotes(release.notes, activeAdminRelease?.adminNotes)
    : null;
  const hasPublicNotes = activeAdminRelease
    ? activeAdminRelease.hasPublicNotes && (separatedNotes?.hasPublicNotes ?? false)
    : (separatedNotes?.hasPublicNotes ?? false);

  return (
    <div className="dl-page flex h-dvh w-screen flex-col overflow-hidden">
      <TopBar />
      <main className="dl-scroll osu-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="dl-container">
          {/* Hero */}
          <section className="dl-hero" aria-labelledby="dl-hero-title">
            <div className="dl-hero-body">
              <p className="dl-eyebrow hsb-card-eyebrow">WINDOWS DESKTOP CLIENT</p>
              <h1 id="dl-hero-title" className="dl-title">
                HitsoundBox
                <span className="dl-title-sub">桌面级谱面音效工作站</span>
              </h1>
              <p className="dl-lead">
                直连本地 Songs 与 Skins 目录，编辑后一键写回谱面，云端数据实时同步。
              </p>

              <div className="dl-actions">
                <a
                  href={downloadHref}
                  download={release?.filename ?? true}
                  className="dl-primary-btn"
                  data-testid="desktop-download-cta"
                >
                  <Download size={16} strokeWidth={1.75} />
                  <span>{versionLabel ? `下载安装包 (${versionLabel})` : '下载 Windows 版'}</span>
                </a>
                <button
                  type="button"
                  className="dl-secondary-btn"
                  onClick={() => setView('changelog')}
                >
                  <span>查看更新日志</span>
                  <ArrowUpRight size={14} strokeWidth={1.75} />
                </button>
              </div>

              <div className="dl-hero-meta hsb-num">
                {loading ? (
                  <span>正在获取版本信息…</span>
                ) : release ? (
                  <span>{`${versionLabel} · ${sizeLabel} · ${dateLabel} · ${osLabel}`}</span>
                ) : (
                  <>
                    <span>暂时无法获取版本信息</span>
                    <button
                      type="button"
                      className="dl-retry-btn"
                      onClick={() => {
                        setLoading(true);
                        setReleaseAttempt((n) => n + 1);
                      }}
                    >
                      重试
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="dl-hero-visual" aria-hidden="true">
              <div className="dl-shot-stage">
                <div className="dl-shot-frame">
                  <div className="dl-win">
                    <aside className="dl-win-sidebar">
                      <span className="dl-win-brand">
                        <AudioLines size={13} />
                      </span>
                      <span className="dl-win-nav is-active">
                        <Folder size={12} />
                      </span>
                      <span className="dl-win-nav">
                        <SlidersHorizontal size={12} />
                      </span>
                      <span className="dl-win-nav">
                        <Sparkles size={12} />
                      </span>
                      <span className="dl-win-nav">
                        <Disc3 size={12} />
                      </span>
                      <span className="dl-win-spacer" />
                      <span className="dl-win-nav">
                        <Settings size={11} />
                      </span>
                    </aside>

                    <div className="dl-win-main">
                      <div className="dl-win-titlebar">
                        <span>本地已索引 {preview.beatmapCount.toLocaleString()} 套谱面</span>
                        <div className="dl-win-controls">
                          <span />
                          <span />
                          <span className="is-close" />
                        </div>
                      </div>

                      <div className="dl-win-search">
                        <Search size={11} />
                        <span>音效、谱面、曲风或官方标签</span>
                        <kbd>Ctrl K</kbd>
                      </div>

                      <div className="dl-win-heading">
                        <strong>音效库</strong>
                        <span>官方原声与社区收藏</span>
                      </div>

                      <div className="dl-win-split">
                        <div className="dl-win-tree">
                          <div className="dl-win-tree-label">音效目录</div>
                          <div
                            className={`dl-win-tree-item ${preview.activeTreeIndex === 0 ? 'is-active' : ''}`}
                          >
                            <span className="dl-win-avatar is-official">
                              <AudioLines size={9} />
                            </span>
                            <span>官方音效库</span>
                          </div>
                          {preview.creators.map((creator, idx) => (
                            <div
                              key={creator}
                              className={`dl-win-tree-item ${preview.activeTreeIndex === idx + 1 ? 'is-active' : ''}`}
                            >
                              <span className="dl-win-avatar">{creator[0]}</span>
                              <span>{creator}</span>
                            </div>
                          ))}
                        </div>

                        <div className="dl-win-panel">
                          <div className="dl-win-panel-head">
                            <strong>{preview.activePack}</strong>
                            <span>{preview.totalCount} 个音效</span>
                          </div>
                          <div className="dl-win-rows">
                            {preview.sounds.map((sound, idx) => {
                              const isPlaying = idx === preview.playingIndex;
                              return (
                                <div
                                  key={sound.name}
                                  className={`dl-win-row ${isPlaying ? 'is-playing' : ''}`}
                                >
                                  <span className="dl-win-play">
                                    {isPlaying ? <Pause size={9} /> : <Play size={9} />}
                                  </span>
                                  <div className="dl-win-sound-meta">
                                    <strong>{sound.name}</strong>
                                    <span>{sound.path}</span>
                                  </div>
                                  <span className="dl-win-fmt">{sound.format}</span>
                                  <span className="dl-win-dur">{sound.duration}</span>
                                  <span className="dl-win-size">{sound.size}</span>
                                  <Heart size={10} className="dl-win-heart" />
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

          </section>

          <section className="dl-bento-section" aria-labelledby="dl-features-title">
            <header className="dl-section-head">
              <p className="dl-section-eyebrow hsb-card-eyebrow">DESKTOP CAPABILITIES</p>
              <h2 id="dl-features-title">桌面端独有体验</h2>
              <p>保留网页端全部音效库与云端协同，打通本地目录与原生下载。</p>
            </header>

            <div className="dl-bento-grid">
              {HIGHLIGHTS.map((item, idx) => (
                <article
                  key={item.title}
                  className={`dl-bento-card ${idx === 0 || idx === 3 ? 'is-wide' : 'is-compact'}`}
                >
                  <div className="dl-bento-card-head">
                    <span className="dl-bento-index hsb-num">{String(idx + 1).padStart(2, '0')}</span>
                    <span className="dl-bento-icon" aria-hidden="true">
                      {idx === 0 ? (
                        <Folder size={18} strokeWidth={1.65} />
                      ) : idx === 1 ? (
                        <SlidersHorizontal size={18} strokeWidth={1.65} />
                      ) : idx === 2 ? (
                        <Sparkles size={18} strokeWidth={1.65} />
                      ) : (
                        <Download size={18} strokeWidth={1.65} />
                      )}
                    </span>
                  </div>
                  <h3>{item.title}</h3>
                  <p>{item.desc}</p>
                </article>
              ))}
            </div>
          </section>

          <section className="dl-bento-section" aria-labelledby="dl-release-title">
            <header className="dl-section-head">
              <p className="dl-section-eyebrow hsb-card-eyebrow">RELEASE &amp; FAQ</p>
              <h2 id="dl-release-title">发行与说明</h2>
              <p>更新包经本地签名校验，支持应用内一键升级。</p>
            </header>

            <div className="dl-info-bento">
              <article className="dl-info-card">
                <div className="dl-info-card-head">
                  <h3 className="dl-subhead hsb-num">{versionLabel ? `当前版本 · ${versionLabel}` : '版本信息'}</h3>
                  {release && (
                    <span className="dl-version-pill hsb-num">{`${sizeLabel} · ${dateLabel}`}</span>
                  )}
                </div>
                {separatedNotes ? (
                  <>
                    {isAdmin && separatedNotes.adminLines.length > 0 ? (
                      <>
                        {hasPublicNotes && (
                          <ul className="dl-notes-list">
                            {separatedNotes.publicLines.map((line, i) => (
                              <li key={i}>{line.replace(/^[-•]\s*/, '')}</li>
                            ))}
                          </ul>
                        )}
                        <div className={hasPublicNotes ? 'dl-admin-notes' : undefined}>
                          <span className="dl-admin-badge">仅管理员可见</span>
                          <ul className="dl-notes-list">
                            {separatedNotes.adminLines.map((line, i) => (
                              <li key={`admin-${i}`}>{line.replace(/^[-•]\s*/, '')}</li>
                            ))}
                          </ul>
                          {!hasPublicNotes && (
                            <p className="dl-public-hint">非管理员显示：{DEFAULT_PUBLIC_RELEASE_NOTES}</p>
                          )}
                        </div>
                      </>
                    ) : (
                      <ul className="dl-notes-list">
                        {separatedNotes.publicLines.map((line, i) => (
                          <li key={i}>{line.replace(/^[-•]\s*/, '')}</li>
                        ))}
                      </ul>
                    )}
                  </>
                ) : (
                  <p className="dl-notes-empty">{loading ? '正在获取更新说明…' : '暂时无法获取此版本的更新说明。'}</p>
                )}
              </article>

              <article className="dl-info-card">
                <div className="dl-info-card-head">
                  <h3 className="dl-subhead">常见问题</h3>
                </div>
                <div className="dl-faq-list">
                  {FAQS.map((item) => (
                    <details key={item.q} className="dl-faq-item">
                      <summary>{item.q}</summary>
                      <p>{item.a}</p>
                    </details>
                  ))}
                </div>
              </article>
            </div>
          </section>

          <footer className="dl-footer">
            <div>
              <strong>HitsoundBox</strong>
              <span>每一个好声音，都值得被听见。</span>
            </div>
            <div className="dl-footer-links">
              <button type="button" onClick={() => setView('library')}>
                返回音效库
              </button>
              <button type="button" onClick={() => setView('changelog')}>
                <span>更新日志</span>
                <ArrowUpRight size={13} />
              </button>
            </div>
          </footer>
        </div>
      </main>
    </div>
  );
}
