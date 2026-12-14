/**
 * tutorial.ts — 客户端分页使用引导（纯逻辑，无 React / DOM 依赖，可单测）。
 *
 * v5（桌面客户端针对性优化）：
 *  - 移除桌面端已隐藏/不存在的网页顶栏目标（volume / upload-library / user-avatar / editor-navigation）
 *    与已下线功能文案（云端书签与评论 / 公开链接与图主权限 / 右下角浮动「?」）。
 *  - 接入桌面左侧边栏展开演示（sidebar-expand）、本地谱面库（beatmaps）引导，
 *    并统一支持游客与登录账号重看非个人页引导。
 */

export const TUTORIAL_VERSION = 5;

export type TutorialPageId = 'library' | 'profile' | 'editor' | 'workshop' | 'beatmaps';
export type TutorialIdentity = number | 'guest';
/** 编辑器快捷键／滚轮监听在此元素存在时挂起，与窗口捕获器的注册顺序无关。 */
export const TUTORIAL_ACTIVE_SELECTOR = '[data-tutorial-active="true"]';

/** 定位前通知响应式页面把目标所在的可折叠面板切到前台；不改变持久化布局。 */
export const TUTORIAL_FOCUS_EVENT = 'osu-sound-lib:tutorial-focus';
export interface TutorialFocusDetail {
  targets: string[];
}

/** 演示：引导到这一步时，页面临时调出平时要悬停 / 点开才看得到的界面，离开这一步就收起。 */
export type TutorialDemoId =
  | 'quick-timing'
  | 'footer-reveal'
  | 'drag-sample'
  | 'feature-menu'
  | 'right-click'
  | 'right-box'
  | 'sidebar-expand';
export const TUTORIAL_DEMO_EVENT = 'osu-sound-lib:tutorial-demo';
export interface TutorialDemoDetail {
  demo: TutorialDemoId | null;
  /** 这一步高亮的元素所在的编辑器卡片：关着的临时打开（不改保存的布局），离开这一步就恢复。 */
  panels: TutorialPanelId[];
}

/** 编辑器可拆卡片（与 editor/layout/panelLayout 的 PanelId 一致）。 */
export type TutorialPanelId = 'sounds' | 'hitsound' | 'samples';
const TOUR_PANELS: readonly (readonly [string, TutorialPanelId])[] = [
  ['editor-library', 'sounds'],
  ['editor-hitsounds', 'hitsound'],
  ['editor-additions', 'hitsound'],
  ['editor-samplefiles', 'samples'],
];
/** 目标选择器 → 所在卡片（去重、按出现顺序）。卡片关着时目标不在页面上，引导会跳过这一步，所以要先打开。 */
export function tutorialPanelsOf(targets: readonly string[]): TutorialPanelId[] {
  const out: TutorialPanelId[] = [];
  for (const t of targets) {
    for (const [anchor, id] of TOUR_PANELS) {
      if (t.includes(`"${anchor}"`) && !out.includes(id)) out.push(id);
    }
  }
  return out;
}

/** 每页等待就绪后再弹出引导的可见锚点选择器（配合桌面端 Keep-Alive 与异步首屏加载）。 */
export const TUTORIAL_READY_ANCHOR: Record<TutorialPageId, string> = {
  library: '[data-tour="search-input"]',
  editor: '[data-tour="editor-file"]',
  workshop: '[data-tour="workshop-rack"]',
  beatmaps: '[data-tour="beatmaps-folder"]',
  profile: '[data-tour="profile-info"]',
};

export interface TutorialStep {
  /** `[data-tour="..."]` 选择器或选择器数组（数组 = 同时高亮多处）；null = 居中卡片无聚焦 */
  target: string | string[] | null;
  title: string;
  desc: string;
  /** 「原来 → 现在」对照（键帽显示），只在确实改了按键时用。 */
  change?: { from: string; to: string };
  demo?: TutorialDemoId;
}

const KEY_PREFIX = 'osu-sound-lib.tutorial:';

export function tutorialKey(identity: TutorialIdentity, page: TutorialPageId): string {
  return `${KEY_PREFIX}v${TUTORIAL_VERSION}:${identity}:${page}`;
}

export function isTutorialPage(view: string): view is TutorialPageId {
  return (
    view === 'library' ||
    view === 'profile' ||
    view === 'editor' ||
    view === 'workshop' ||
    view === 'beatmaps'
  );
}

/** 判断某页在当前身份下是否可触发/重看引导（仅个人主页需要登录，其余页面游客与登录均可用）。 */
export function canShowTutorial(view: string, osuId: number | null): view is TutorialPageId {
  if (!isTutorialPage(view)) return false;
  return view === 'profile' ? osuId !== null : true;
}

/** 测试或非浏览器环境下 localStorage 可能不存在，一律容错。 */
function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function isTutorialDone(identity: TutorialIdentity, page: TutorialPageId): boolean {
  const s = storage();
  if (!s) return false;
  try {
    return s.getItem(tutorialKey(identity, page)) === 'done';
  } catch {
    return false;
  }
}

export function markTutorialDone(identity: TutorialIdentity, page: TutorialPageId): void {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(tutorialKey(identity, page), 'done');
  } catch {
    /* 隐私模式等写失败：下次进入再出现一次，可接受 */
  }
}

/** 清除某页的完成标记（帮助弹窗「重新看一遍本页引导」）：该页教程随之重新出现。 */
export function resetTutorial(identity: TutorialIdentity, page: TutorialPageId): void {
  const s = storage();
  if (!s) return;
  try {
    s.removeItem(tutorialKey(identity, page));
  } catch {
    /* 删除失败就保持原样，不影响主流程 */
  }
}

/** 帮助弹窗请求重看教程时派发 / TutorialGate 监听的窗口事件名 */
export const TUTORIAL_RESTART_EVENT = 'osu-sound-lib:tutorial-restart';
export function cleanupLegacyTutorialKeys(osuId?: number | null): void {
  void osuId; // 清理不限定用户：本机上的旧版 key 一并移除
  const s = storage();
  if (!s) return;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (
        k &&
        k.startsWith(KEY_PREFIX) &&
        !k.startsWith(`${KEY_PREFIX}v${TUTORIAL_VERSION}:`)
      ) {
        doomed.push(k);
      }
    }
    doomed.forEach((k) => s.removeItem(k));
  } catch {
    /* 读取失败就放弃清理，不影响主流程 */
  }
}

/**
 * 教程步骤表（按页分组）。target 指向桌面客户端真实渲染的 `[data-tour="..."]` 元素；
 * 某步元素不存在时引擎会自动跳过该步（容错，不卡死）。
 */
export const TUTORIAL_STEPS: Record<TutorialPageId, TutorialStep[]> = {
  // ── 编辑器：只讲与 osu! 编辑器不同的地方以及客户端原生工作流 ──────────────────
  editor: [
    {
      target: null,
      title: '和 osu! 编辑器有哪些不同',
      desc: '默认「音效专注」保护物件位置与形状；顶部切换到「物件编辑」可放置圆圈、滑条和转盘，并保留全部音效功能。',
    },
    {
      target: '[data-tour="sidebar-modules"]',
      title: '无缝切换模块与本地导入',
      desc: '左侧边栏可随时切换音效库、本地谱面库与工坊，编辑进度会常驻保留；也可从本地谱面库直开或拖入 .osz / .osu / .osk。',
      demo: 'sidebar-expand',
    },
    {
      target: '[data-tour="editor-link"]',
      title: '读取谱面链接与直播码',
      desc: '粘贴 osu! 谱面链接即可下载并加载无视频谱面，也可直接输入协同直播短链或 6 位房间码加入。',
    },
    {
      target: '[data-tour="editor-quick-timing"]',
      title: '快速添加红绿线',
      desc: '鼠标停在细分线上，时间轴下方会出现「+」添加红线或绿线；靠近已有线条则变为「−」，用来删除。',
      demo: 'quick-timing',
    },
    {
      target: '[data-tour="editor-overview"]',
      title: '全览轴与本地书签',
      desc: '底部全览条可拖动定位整曲，蓝线标出标准 .osu 本地书签（无需联网，随谱面保存导出，可在功能菜单或用快捷键增删）。',
      demo: 'footer-reveal',
    },
    {
      target: '[data-tour="editor-menu-feature"]',
      title: '功能菜单与协同直播',
      desc: '在「功能」菜单可开启协同直播生成短链（支持多难度浏览、画笔批注与右下角聊天），也能切换位置网格与当前书签。',
    },
    {
      target: ['[data-tour="editor-library"]', '[data-tour="editor-playfield"]'],
      title: '谱面音效组',
      desc: '拖入音效或点条目旁「+」加入自定义音效。应用序号从此处持续生效，可先预览高亮范围。',
      demo: 'drag-sample',
    },
    {
      target: '[data-tour="editor-file"]',
      title: '本地与云端保存',
      desc: '按 Ctrl+S 默认将完整谱面保存到客户端本地 Songs 文件夹；需要云端备份时，可在左上角「文件 → 保存到云端」手动上传。',
    },
    // 右键快速加音效是这里独有的操作，分步带一遍
    {
      target: ['[data-tour="editor-menu-feature"]', '[data-tour="editor-menu-panel-feature"]'],
      title: '右键快速加音效 ① 开启',
      desc: '这是这里独有的操作。先在「功能」菜单勾选「鼠标右键快速加音效」（默认关闭）。',
      demo: 'feature-menu',
    },
    {
      target: '[data-tour="editor-hitsounds"]',
      title: '右键快速加音效 ② 设好预设',
      desc: '不选中任何物件，在 Hitsound 面板选好右键预设。开启功能后，切换设置会实时试听音效组合。',
    },
    {
      target: '[data-tour="editor-playfield"]',
      title: '右键快速加音效 ③ 右键点物件',
      desc: '右键点击覆盖预设，再次点击恢复原音效。滑条点头、折返或尾只改那一处，点身子改整条。',
      demo: 'right-click',
    },
    {
      target: '[data-tour="editor-playfield"]',
      title: '右键快速加音效 ④ 右键拖框',
      desc: '按住右键拖出粉色框：首次框到的覆盖预设，再次框到的恢复原音效。每次操作都能撤销。',
      demo: 'right-box',
    },
  ],

  // ── 首页（音效库）：客户端首次进入即触发（支持游客与登录账号） ──────────────
  library: [
    {
      target: null,
      title: '欢迎使用 HitsoundBox 客户端',
      desc: '这里集成了官方与社区音效库、本地谱面库、音效工坊和谱面编辑器。先花十几秒认识一下主界面。',
    },
    {
      target: '[data-tour="desktop-sidebar"]',
      title: '左侧导航、通知与账号',
      desc: '悬停左侧边栏即可展开：上方切换音效库、编辑器、工坊与本地谱面库；下方直达更新日志与设置；点击底部头像菜单可登录或进个人主页，并打开帮助、快捷键与检查更新；顶部铃铛看通知。',
      demo: 'sidebar-expand',
    },
    {
      target: '[data-tour="search-input"]',
      title: '全站搜索',
      desc: '按 Ctrl+K 或直接输入关键词，可同时搜索音效、音效库、玩家、站内推荐与 osu! 官网谱面；支持曲名、谱师、官方标签和曲风（如「电子」）。',
    },
    {
      target: ['[data-tour="home-directory-trigger"]', '[data-tour="category-tree"]'],
      title: '音效目录',
      desc: '官方音效库随客户端内置、离线可直接试听；社区音效按「用户 → 分类」合并浏览，选择末级文件夹加载右侧列表。',
    },
    {
      target: ['[data-tour="sound-toolbar"]', '[data-tour="sound-list"]'],
      title: '试听、下载与送入工坊',
      desc: '右侧可按文件名过滤或排序；点播放键试听，支持下载、收藏（需登录），也可一键发送到音效工坊编辑独立副本。',
    },
    {
      target: '[data-tour="beatmap-recs"]',
      title: '玩家推荐谱面',
      desc: '下方卡片可试听玩家推荐的谱面、查看推荐人主页、跳转官网、下载无视频谱面或在编辑器中直接打开。管理自己的推荐请前往个人主页。',
    },
    {
      target: '[data-tour="sidebar-account"]',
      title: '随时打开帮助与重看引导',
      desc: '首页引导完成！之后在任意页面点击左侧边栏底部头像菜单中的「帮助」可查看当前页详细说明并随时重看引导；点「快捷键」可全局自定义编辑器键位。',
      demo: 'sidebar-expand',
    },
  ],

  // ── 本地谱面库（桌面客户端专属） ────────────────────────────────────────────
  beatmaps: [
    {
      target: '[data-tour="beatmaps-folder"]',
      title: '指定 osu! Songs 目录',
      desc: '未配置时会自动检测本机 osu! Songs 目录，也可点击「选择文件夹」手动指定。建立缓存后再次进入瞬开浏览，并支持随时重新扫描。',
    },
    {
      target: '[data-tour="beatmaps-toolbar"]',
      title: '高速检索与筛选语法',
      desc: '按 Ctrl+K 搜索曲名、曲师、谱师或标签，支持 ar>=9、bpm>=180、stars>=5、status=ranked 等语法；工具栏提供玩法、状态筛选与 8 种排序。',
    },
    {
      target: '[data-tour="beatmaps-list"]',
      title: '展开难度与本地试听',
      desc: '点击谱面卡片展开全部难度，点击封面播放按钮即可本地试听音乐；双击任意难度可直接载入编辑器。',
    },
    {
      target: '[data-tour="beatmaps-detail"]',
      title: '详情面板与一键编辑',
      desc: '右侧展示所选难度的 AR / CS / OD / HP、BPM、时长与游玩状态；点击「在编辑器中打开」会自动打包同音频谱面集并定位到该难度。',
    },
  ],

  // ── 个人主页：登录后首次进入触发 ────────────────────────────────────────────
  profile: [
    {
      target: ['[data-tour="profile-info"]', '[data-tour="profile-stats"]', '[data-tour="profile-bio"]'],
      title: '个人资料',
      desc: '头像与 osu! 账号数据（PP、排名、准确率）都在这里，可跳转 osu! 官方主页；下方可编辑简介，也会自动显示你在官网上传的 Ranked、Pending 谱面和坟图。',
    },
    {
      target: '[data-tour="profile-favorites"]',
      title: '我的收藏',
      desc: '左侧集中管理收藏的音效库与音效文件：音效文件可直接试听、下载或取消收藏，点击文件名跳转到对应目录。',
    },
    {
      target: '[data-tour="profile-favorite-beatmaps"]',
      title: '收藏谱面',
      desc: '收藏谱面单独显示为卡片，可以试听、跳转官网、下载无视频谱面或直接载入编辑器；点爱心取消收藏。',
    },
    {
      target: '[data-tour="profile-recs"]',
      title: '推荐谱面',
      desc: '粘贴 osu! 谱面链接即可推荐谱面，推荐会展示在首页「玩家推荐谱面」中；也可在这里修改推荐语或删除自己的推荐。',
    },
    {
      target: '[data-tour="profile-content"]',
      title: '我的音效库',
      desc: '在这里管理你上传的音效库：编辑信息、管理库内文件、维护版本、更换封面或删除；首次分享时可直接上传音效包。',
    },
  ],

  // ── 音效工坊：游客与登录账号均可触发 ────────────────────────────────────────
  workshop: [
    {
      target: null,
      title: '欢迎使用音效工坊',
      desc: '这里可以把多个合成或采样音效组合成一条成品，独立调整音量、声像、音高与效果，再导出 WAV / ZIP / 混音。草稿自动保存在本机。',
    },
    {
      target: '[data-tour="workshop-rack"]',
      title: '音效组合与试听音量',
      desc: '上方可新增合成音效、添加本地音频、管理工程文件、检查混音峰值并调整试听音量；每条音效可独立勾选是否加入组合。',
    },
    {
      target: '[data-tour="workshop-tracks"]',
      title: '音效卡片与结构撤销',
      desc: '点卡片切换当前音效；右上角可撤销参数、调整顺序、复制或删除。顶部结构撤销只影响增删、换素材、顺序与加入组合。',
    },
    {
      target: '[data-tour="workshop-keyboard"]',
      title: '琴键、MIDI 与音效调整',
      desc: '可用屏幕琴键、电脑键盘或实体 MIDI 试听当前音效的不同音高；下方紧接当前音效的全部调音参数。',
    },
    {
      target: '[data-tour="workshop-export"]',
      title: '导出与云保存',
      desc: '右上角可将当前处理好的音效保存到自己的云端音效库；导出菜单支持单条 WAV、所选独立 WAV 的 ZIP 与完整混音。',
    },
  ],
};
