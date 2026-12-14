/**
 * tutorial.ts — 新用户使用教程（纯逻辑，无 React / DOM 依赖，可单测）。
 *
 * v3：教程按页面分别触发 —— 登录后只出首页教程；个人主页的教程
 * 等用户第一次自己进入该页时才开始。完成标记按页独立持久化，key 形如
 * `osu-sound-lib.tutorial:v3:<osuId>:<page>`。一步可同时聚焦多个元素
 * （target 为数组）：文案里提到几处就高亮几处。版本升级后所有用户会
 * 重新看到调整后的教程一次；旧版本 key 由 cleanupLegacyTutorialKeys 清理。
 * 编辑器首次引导追加到 v3，匿名使用 guest 身份；不重置既有页面标记。
 * v4（2026-10-11）：修正各页与现状不符的文案；编辑器只介绍与 osu!（stable / lazer）编辑器不同的地方，
 * 平时藏着的界面（「+」、菜单、拖动）在对应步骤临时演示出来。
 */

export const TUTORIAL_VERSION = 4;

export type TutorialPageId = 'library' | 'profile' | 'editor' | 'workshop';
export type TutorialIdentity = number | 'guest';
/** 编辑器快捷键／滚轮监听在此元素存在时挂起，与窗口捕获器的注册顺序无关。 */
export const TUTORIAL_ACTIVE_SELECTOR = '[data-tutorial-active="true"]';

/** 定位前通知响应式页面把目标所在的可折叠面板切到前台；不改变持久化布局。 */
export const TUTORIAL_FOCUS_EVENT = 'osu-sound-lib:tutorial-focus';
export interface TutorialFocusDetail {
  targets: string[];
}

/** 演示：引导到这一步时，页面临时调出平时要悬停 / 点开才看得到的界面，离开这一步就收起。 */
export type TutorialDemoId = 'quick-timing' | 'footer-reveal' | 'drag-sample' | 'feature-menu' | 'right-click' | 'right-box';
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
  return view === 'library' || view === 'profile' || view === 'editor' || view === 'workshop';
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

/** 清除某页的完成标记（帮助弹窗「重新看一遍教程」）：该页教程随之重新出现。 */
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
export function cleanupLegacyTutorialKeys(osuId: number): void {
  void osuId; // 清理不限定用户：本浏览器上的旧版 key 一并移除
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
 * 教程步骤表（按页分组）。target 指向页面上的 `[data-tour="..."]` 元素；
 * 某步元素不存在时引擎会自动跳过该步（容错，不卡死）。
 */
export const TUTORIAL_STEPS: Record<TutorialPageId, TutorialStep[]> = {
  // ── 编辑器：匿名和登录账号分别记录首次进入；只讲与 osu! 编辑器不同的地方 ──────
  editor: [
    {
      target: null,
      title: '和 osu! 编辑器有哪些不同',
      desc: '默认音效专注模式保护物件数量与形状；上方「物件编辑」可放置圆圈、滑条和转盘，并保留全部音效功能。',
    },
    {
      target: '[data-tour="editor-navigation"]',
      title: '随时切换工作空间',
      desc: '左上角导航可前往首页、工坊、队列、日志与客户端。「返回」回原页；离开时选「仅保留本机」，回来继续编辑。',
    },
    {
      target: '[data-tour="editor-link"]',
      title: '读取谱面链接',
      desc: '粘贴 osu! 谱面链接，直接下载并打开谱面。',
    },
    {
      target: '[data-tour="editor-additions"]',
      title: 'Additions 快捷键改用 Alt',
      desc: '与 lazer 一致——浏览器里 Ctrl+W 会关闭页面。',
      change: { from: 'Ctrl + Q/W/E/R', to: 'Alt + Q/W/E/R' },
    },
    {
      target: '[data-tour="editor-quick-timing"]',
      title: '快速添加红绿线',
      desc: '鼠标停在细分线上，时间轴下方会出现「+」，点开即可添加红线或绿线；靠近已有的线则变成「−」，用来删除。',
      demo: 'quick-timing',
    },
    {
      target: '[data-tour="editor-overview"]',
      title: '云端书签与评论',
      desc: '云端图的蓝色书签位于底部全览条。悬停预览最新评语，点击跳转、高亮绑定物件，并在上方展开评论和回复。',
      demo: 'footer-reveal',
    },
    {
      target: '[data-tour="editor-menu-feature"]',
      title: '公开链接与图主权限',
      desc: '云端图默认公开并获得固定链接。官网图主经核验、登录本站后可设为私人；保留官网身份的副本沿用该设置。',
    },
    {
      target: ['[data-tour="editor-library"]', '[data-tour="editor-playfield"]'],
      title: '谱面音效组',
      desc: '拖入音效或点条目旁「+」加入自定义音效。应用序号从此处持续生效，可先查看高亮范围。',
      demo: 'drag-sample',
    },
    {
      target: '[data-tour="editor-file"]',
      title: '本机与云端保存',
      desc: '打开左上角「文件」菜单可查看保存状态、手动保存到云端或导出谱面；本机改动会自动暂存。',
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
      desc: '不选中任何物件，在 Hitsound 面板选好右键预设。开启功能后，切换设置会试听音效组合。',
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
  // ── 首页（音效库）：登录后即触发 ─────────────────────────────────────────
  library: [
    {
      target: null,
      title: '欢迎使用 HitsoundBox',
      desc: '这里可以在线试听、下载、分享 osu! 音效。先花十几秒认识一下首页。',
    },
    {
      target: ['[data-tour="home-directory-trigger"]', '[data-tour="category-tree"]'],
      title: '音效目录',
      desc: '目录和推荐并行加载，准备好后一起显示。官方音效可直接试听；用户音效按「用户 → 分类」浏览。手机点目录按钮展开，选择末级文件夹。',
    },
    {
      target: '[data-tour="search-input"]',
      title: '全站搜索',
      desc: '页面顶部可搜索音效、玩家和谱面，并自动查找 osu! 官网的公开谱面。可输入曲名、谱师、官方标签或曲风，如「电子」；官网和站内结果分别加载更多。音效筛选只用于音效和音效库。',
    },
    {
      target: ['[data-tour="sound-toolbar"]', '[data-tour="sound-list"]'],
      title: '试听与下载',
      desc: '右侧每条音效一行：点播放键试听，还能下载或收藏；顶部可以按文件名过滤当前目录。',
    },
    {
      target: null,
      title: '全局音量',
      desc: '在任意页面按 Alt + 滚轮即可呼出底部胶囊音量条调整主音量（编辑器内同步弹出音乐与音效音量），点图标可一键静音。',
    },
    {
      target: '[data-tour="upload-library"]',
      title: '上传音效库',
      desc: '点顶栏「上传音效库」上传自己的音效包，支持 .zip / .rar / .7z / .tar（含 .tar.gz 等）压缩包；不支持 .osz 谱面包。相同内容直接复用站内音效，保留本库文件名和目录，并显示可查看的来源音效库。',
    },
    {
      target: '[data-tour="user-avatar"]',
      title: '个人主页入口',
      desc: '点右上角头像打开菜单：进入个人主页管理你的音效库、收藏和推荐谱面，或退出登录。',
    },
    {
      target: '[data-tour="beatmap-recs"]',
      title: '玩家推荐谱面',
      desc: '下方卡片可以试听玩家推荐的谱面；点击推荐人的头像或名字可查看其主页。卡片底部可打开官网、下载无视频谱面或在编辑器里打开。添加和删除自己的推荐，请到个人主页。',
    },
    {
      target: null,
      title: '首页教程完成 🎉',
      desc: '之后可随时点右下角「?」按钮重看本页使用方法；个人主页的教程会在你首次进入时自动开始。',
    },
  ],

  // ── 个人主页：首次进入时触发 ─────────────────────────────────────────────
  profile: [
    {
      target: ['[data-tour="profile-info"]', '[data-tour="profile-stats"]', '[data-tour="profile-bio"]'],
      title: '个人资料',
      desc: '头像与 osu! 账号数据（PP、排名、准确率）都在这里，可跳转 osu! 官方主页；下方可编辑简介，也会自动显示你在官网上传的 Ranked、Pending 谱面和坟图，没有对应谱面时隐藏该栏。',
    },
    {
      target: '[data-tour="profile-content"]',
      title: '我的上传',
      desc: '在这里管理上传的音效库：编辑信息、更换封面、管理版本或删除。',
    },
    {
      target: '[data-tour="profile-favorites"]',
      title: '音效收藏',
      desc: '收藏的音效可以直接试听、下载或取消收藏；点文件名打开所在目录。',
    },
    {
      target: '[data-tour="profile-favorite-beatmaps"]',
      title: '收藏谱面',
      desc: '收藏谱面单独显示为卡片，可以试听、下载或在编辑器里打开；点爱心取消收藏。',
    },
    {
      target: '[data-tour="profile-recs"]',
      title: '推荐谱面',
      desc: '粘贴 osu! 谱面链接即可推荐谱面，推荐会显示在首页的「玩家推荐谱面」里；只有在这里才能添加和删除自己的推荐。',
    },
  ],

  // ── 音效工坊：可匿名使用，首次进入时触发 ─────────────────────────────
  workshop: [
    {
      target: null,
      title: '欢迎使用音效工坊',
      desc: '这里可以把多个音效组合成一条成品，调整音量、声像、音高与效果，再导出 WAV / ZIP / 混音。所有草稿先存本机。',
    },
    {
      target: '[data-tour="workshop-rack"]',
      title: '音效组合',
      desc: '上方可以新增合成音效、添加音频或从素材库选音；每个音效都有独立参数，可勾选是否加入组合。',
    },
    {
      target: '[data-tour="workshop-tracks"]',
      title: '音效卡片与结构撤销',
      desc: '点卡片切换当前音效；右上角的上下箭头调整顺序，复制保留独立参数，删除前请确认。顶部撤销结构操作只影响增删 / 顺序 / 加入组合。',
    },
    {
      target: '[data-tour="workshop-keyboard"]',
      title: '琴键与 MIDI',
      desc: '电脑键盘或实体 MIDI 可以直接试听当前音效的不同音高；右侧同时显示当前音效的全部调音参数。',
    },
    {
      target: '[data-tour="workshop-export"]',
      title: '导出与云保存',
      desc: '右上角可保存当前成品到自己的云端音效库；导出菜单支持单条 WAV、独立 WAV ZIP 和完整混音。',
    },
  ],
};
