// 编辑器布局数据模型（布局整改 v2：顶部选项卡栏目 + 大按钮分组减量；
// 参考 osu!stable compose/design/timing 顶 tab——主选项卡只留音效相关，
// 其余功能按「工程」「设置」分类收编）。
// 纯数据模块（零 React 依赖，可 vitest 单测）：EditorView 按 id → handler 装配，
// 装配处用 Record<Id, handler> 类型强制穷尽——清单里有的 id 没有接线就是编译错误。
// 完整性核对见 tests/editor/toolbarLayout.test.ts（整改前功能一个不少，仅搬家）。
// 2026-10-08（ppy 编辑器菜单栏）：顶部选项卡改为点击弹出的下拉菜单（不再整页跳转）；设置页删除——
// 主音量 → Alt+滚轮音量条，变速 / 循环 → 底部播放行，快捷键面板 / 帮助 → 帮助菜单。
// 2026-10-08 新增「难度」菜单 = 谱面集难度列表（lazer 文件 → 切换难度；本站菜单栏无二级菜单，且用户要
// 「快捷选」，故单列为顶层菜单）。
// 2026-10-08 新增「视图」菜单（可拆卡片）：三块面板开关（打勾 = 显示中）| 时间轴波形 / 底栏自动收起 | 重置布局。
// 2026-10-08 新增「功能」菜单 = 鼠标右键快速加音效开关（默认关，featurePrefs.ts）；顶栏加全屏按钮（用户要求）。

import { EDITOR_DIVISORS } from './timeline/grid';
import type { EditorTool } from './input/tools';
import { PANEL_IDS, PANEL_TITLES, type PanelId } from './layout/panelLayout';

// ---- 顶部菜单栏（ppy 编辑器 File / Edit … 式下拉菜单）----

// 2026-10-08 用户定：「工程」菜单改名「文件」，去掉新建 / 打开本地工程 / 删除当前工程；只留保存（本机缓存，登录后
// 同时存云端）+ 云端历史记录（动态段：点一条读回 / 删除）+ 导入 / 导出。界面文案不再出现「工程」。
export type EditorMenuId = 'file' | 'edit' | 'difficulty' | 'view' | 'feature' | 'help' | 'dev';

/** 顶栏白名单：返回 / 菜单栏 / 谱面链接调取 / 全屏（2026-10-10 用户新增链接框）。 */
export const TOPBAR_ALLOWED = ['back', 'menus', 'beatmap-link', 'fullscreen', 'edit-mode'] as const;

export type FileMenuItemId =
  | 'file.save'
  | 'file.save-cloud'
  | 'file.local-history'
  | 'file.history'
  | 'file.send'
  | 'file.inbox'
  | 'file.new-difficulty'
  | 'file.song-setup'
  | 'file.beatmap-files'
  | 'file.import-osz'
  | 'file.import-osu'
  | 'file.import-hsb'
  | 'file.export-osu'
  | 'file.export-osz'
  | 'file.export-hsb';
export type DifficultyMenuItemId = 'difficulty.list';
/** 编辑菜单（2026-10-14，ppy stable 作曲菜单）：选区变换。 */
export type EditMenuItemId =
  | 'edit.reverse'
  | 'edit.flip-h'
  | 'edit.flip-v'
  | 'edit.rotate-cw'
  | 'edit.rotate-ccw'
  | 'edit.rotate'
  | 'edit.scale';
/** 视图菜单（2026-10-08 可拆卡片）：面板开关 / 时间轴波形 / 底栏自动收起 / 重置布局。 */
export type ViewMenuItemId = `view.panel.${PanelId}` | 'view.timeline-waveform' | 'view.timeline-volume' | 'view.timeline-instant-seek' | 'view.footer-autohide' | 'view.reset-layout' | 'custom-skin';
/** 功能菜单（2026-10-08）：功能开关。 */
export type FeatureMenuItemId =
  | 'feature.position-grid'
  | 'feature.grid-spacing'
  | 'feature.distance-snap'
  | 'feature.quick-hitsound'
  | 'feature.bookmark-toggle'
  | 'feature.mapset-tools'
  | 'feature.live-broadcast'
  | 'feature.live-join';
export type HelpMenuItemId = 'help.shortcuts' | 'help.guide' | 'help.changelog';
export type DevMenuItemId = 'dev.demo-track' | 'dev.local-audio' | 'dev.fixture-list';
export type MenuItemId =
  | FileMenuItemId
  | EditMenuItemId
  | DifficultyMenuItemId
  | ViewMenuItemId
  | FeatureMenuItemId
  | HelpMenuItemId
  | DevMenuItemId;

export interface MenuItemDef<TId extends string = MenuItemId> {
  id: TId;
  label: string;
  /** 副标题说明（悬停提示）。 */
  desc?: string;
  /** true = 危险操作（删除工程，红色显示）。 */
  danger?: boolean;
  /** 动态段（工程列表 / dev fixture 列表由 EditorView 运行时填充，不是可点项）。 */
  dynamic?: boolean;
  /** 本项之前画分隔线。 */
  separatorBefore?: boolean;
  /** 开关项（左侧打勾显示当前状态，见 EditorMenuBar checkedOf）。 */
  checkable?: boolean;
}

export interface EditorMenuDef {
  id: EditorMenuId;
  label: string;
  /** 只在 DEV 构建显示。 */
  devOnly?: boolean;
  /** 独立触发器（当前难度），不再占用左侧菜单栏。 */
  standalone?: boolean;
  items: MenuItemDef[];
}

export const EDITOR_MENUS: EditorMenuDef[] = [
  {
    id: 'file',
    label: '文件',
    items: [
      { id: 'file.save', label: '保存', desc: '存到本机（客户端支持选择 Hitsound 客户端或源路径）' },
      { id: 'file.save-cloud', label: '保存到云端', desc: '手动上传当前版本到云端历史记录' },
      { id: 'file.local-history', label: '缓存图谱', desc: '浏览、切换与清理本机缓存的图谱（保存后同步写入 Songs 目录）', dynamic: true },
      { id: 'file.history', label: '云端图谱', desc: '浏览已上传到云端的图谱与历史版本', dynamic: true },
      { id: 'file.send', label: '发送给玩家', desc: '发送一份云端保存的版本' },
      { id: 'file.inbox', label: '收到的地图', desc: '接收或拒收玩家发送的地图' },
      { id: 'file.new-difficulty', label: '新建难度…', desc: '清空或复制当前难度并按官方设置初始化新难度', separatorBefore: true },
      { id: 'file.song-setup', label: '谱面设置…', desc: '修改当前难度的常规、元数据、难度与颜色设置' },
      { id: 'file.beatmap-files', label: '查看当前图谱文件…', desc: '查看缩略图、试听音频、管理谱面集资源文件' },
      { id: 'file.import-osz', label: '导入 .osz', desc: '谱面 + 音频 + 背景（音频唯一来源）', separatorBefore: true },
      { id: 'file.import-osu', label: '导入 .osu', desc: '仅谱面文本（无音频）' },
      { id: 'file.import-hsb', label: '导入 .hsb', desc: '专属完整存档（原谱面 + 音效 + MIDI 多合成器）' },
      { id: 'file.export-osu', label: '导出 .osu', desc: '统一 v14 文本', separatorBefore: true },
      { id: 'file.export-osz', label: '导出 .osz', desc: '.osu + 音频 + 背景 + 谱面音效组' },
      { id: 'file.export-hsb', label: '导出 .hsb', desc: '打包原谱面、全部难度、音效与 MIDI，换设备可继续编辑' },
    ],
  },
  {
    id: 'edit',
    label: '编辑',
    items: [
      { id: 'edit.reverse', label: '反选', desc: '时间区间镜像 + 滑条路径反转（Ctrl+G）' },
      { id: 'edit.flip-h', label: '左右翻转', desc: '绕纵轴镜像（Ctrl+H）', separatorBefore: true },
      { id: 'edit.flip-v', label: '上下翻转', desc: '绕横轴镜像（Ctrl+J）' },
      { id: 'edit.rotate-cw', label: '顺时针旋转 90°', desc: '绕编辑区中心（Ctrl+>）', separatorBefore: true },
      { id: 'edit.rotate-ccw', label: '逆时针旋转 90°', desc: '绕编辑区中心（Ctrl+<）' },
      { id: 'edit.rotate', label: '旋转', desc: '悬浮胶囊滑块／数字（Ctrl+Shift+R）', separatorBefore: true },
      { id: 'edit.scale', label: '缩放', desc: '悬浮胶囊滑块／数字（Ctrl+Shift+S）' },
    ],
  },
  {
    id: 'difficulty',
    label: '难度',
    standalone: true,
    items: [{ id: 'difficulty.list', label: '切换难度', desc: '当前谱面集的全部难度', dynamic: true }],
  },
  {
    id: 'view',
    label: '视图',
    items: [
      ...PANEL_IDS.map((p): MenuItemDef => ({
        id: `view.panel.${p}`,
        label: PANEL_TITLES[p],
        desc: '显示 / 关闭这块面板（关闭后从这里重新打开，回到原来的位置）',
        checkable: true,
      })),
      { id: 'view.timeline-waveform', label: '时间轴波形', desc: '关掉后时间轴只留红绿线标签道 + 物件轨', checkable: true, separatorBefore: true },
      { id: 'view.timeline-volume', label: '时间轴音量', desc: '在时间轴下方显示物件音量调节条（5% 步进）', checkable: true },
      {
        id: 'view.timeline-instant-seek',
        label: '时间轴瞬间跳转',
        desc: '开启后滚轮与快捷跳转立即到位，关闭时保留平滑滚动动画',
        checkable: true,
      },
      { id: 'view.footer-autohide', label: '底栏自动收起', desc: '收起时只留细进度条，鼠标靠近底部时展开', checkable: true },
      { id: 'custom-skin', label: '自定义皮肤…', separatorBefore: true },
      { id: 'view.reset-layout', label: '重置布局', desc: '面板、侧栏宽度、时间轴、底栏恢复默认', separatorBefore: true },
    ],
  },
  {
    id: 'feature',
    label: '功能',
    items: [
      // 用法写在帮助里（helpContent.ts），菜单不挂长说明（用户定）。
      { id: 'feature.quick-hitsound', label: '鼠标右键快速加音效', checkable: true },
      { id: 'feature.position-grid', label: '位置网格与吸附', checkable: true, separatorBefore: true },
      { id: 'feature.grid-spacing', label: '切换网格间距' },
      { id: 'feature.distance-snap', label: '固定间距吸附（DS）', checkable: true },
      { id: 'feature.bookmark-toggle', label: '添加/移除当前书签', separatorBefore: true },
      { id: 'feature.mapset-tools', label: '图集工具与自检…', separatorBefore: true },
      { id: 'feature.live-broadcast', label: '开始直播', checkable: true, separatorBefore: true },
      { id: 'feature.live-join', label: '加入直播间…' },
    ],
  },
  {
    id: 'help',
    label: '帮助',
    items: [
      { id: 'help.shortcuts', label: '快捷键面板', desc: '查看 / 搜索 / 自定义全部键位' },
      { id: 'help.guide', label: '使用帮助', desc: '布局、滚轮 / 预览条与音量操作说明' },
      { id: 'help.changelog', label: '更新日志', separatorBefore: true },
    ],
  },
  ...(import.meta.env.DEV ? [{
    id: 'dev',
    label: '开发',
    devOnly: true,
    items: [
      { id: 'dev.demo-track', label: '演示音轨（节拍器 120 BPM）' },
      { id: 'dev.local-audio', label: '本地音频…' },
      { id: 'dev.fixture-list', label: '导入测试图', dynamic: true },
    ],
  } satisfies EditorMenuDef] : []),
];

/** 视图菜单的面板开关项 → 面板 id（其他项 = null）。 */
export function viewMenuPanel(id: MenuItemId): PanelId | null {
  const p = id.startsWith('view.panel.') ? id.slice('view.panel.'.length) : null;
  return p !== null && (PANEL_IDS as readonly string[]).includes(p) ? (p as PanelId) : null;
}

export function menuItemIds(menu: { items: { id: string }[] }): string[] {
  return menu.items.map((i) => i.id);
}

/**
 * 菜单栏开合（ppy / 桌面菜单栏语义）：点击菜单 = 开 / 关 / 切换；已有菜单打开时悬停另一个菜单
 * 直接切换（未开时悬停不打开）；选中项 / 点外面 / Esc = 关闭。状态 = 当前打开的菜单（null = 都关）。
 */
export type MenuBarAction = { type: 'click'; id: EditorMenuId } | { type: 'hover'; id: EditorMenuId } | { type: 'open'; id: EditorMenuId } | { type: 'close' };

export function menuBarReducer(open: EditorMenuId | null, action: MenuBarAction): EditorMenuId | null {
  switch (action.type) {
    case 'open':
      return action.id;
    case 'click':
      return open === action.id ? null : action.id;
    case 'hover':
      return open === null ? null : action.id;
    case 'close':
      return null;
  }
}

/** 菜单项可点判定所需的编辑器状态。 */
export interface MenuState {
  /** 谱面有内容（物件或红绿线）——还没导入 = false。 */
  hasContent: boolean;
  selectedCount?: number;
  /** 物件编辑模式（2026-10-14）：变换类菜单项在非物件模式灰掉。 */
  objectEditing?: boolean;
  /** 协同直播开关判定。 */
  liveLoggedIn?: boolean;
  liveActive?: boolean;
  liveIsHost?: boolean;
  /** 云端保存登录判定（省略时不强制灰掉，兼容旧调用）。 */
  cloudLoggedIn?: boolean;
}

export function isMenuItemVisible(id: MenuItemId, s?: Pick<MenuState, 'objectEditing'>): boolean {
  return !(id === 'feature.quick-hitsound' && Boolean(s?.objectEditing));
}

export function visibleMenusForState(
  menus: readonly EditorMenuDef[],
  s?: Pick<MenuState, 'objectEditing'>,
): EditorMenuDef[] {
  return menus.map((menu) => ({
    ...menu,
    items: menu.items.filter((item) => isMenuItemVisible(item.id, s)),
  }));
}

/**
 * 菜单项是否可点（2026-10-08 用户定：点了也没用的就灰掉）：null = 可点；字符串 = 灰掉的原因（悬停提示）。
 * 还没有谱面时保存 / 导出没有意义；内容没变时再「保存」由云端判定「已是最新」（不新增版本），不灰。
 * 导入 / 历史记录 / 帮助 / 开发项永远可点。
 */
export function menuItemDisabledReason(id: MenuItemId, s: MenuState): string | null {
  switch (id) {
    case 'edit.reverse':
    case 'edit.flip-h':
    case 'edit.flip-v':
    case 'edit.rotate-cw':
    case 'edit.rotate-ccw':
    case 'edit.rotate':
    case 'edit.scale':
      if (s.objectEditing === false) return '请切换到物件编辑模式后再变换选区';
      if (!s.selectedCount) return '请先选中物件';
      return null;
    case 'feature.quick-hitsound':
      if (s.objectEditing) return '仅音效专注模式可用';
      return null;
    case 'feature.live-broadcast':
      if (s.liveActive && !s.liveIsHost) return '正在观看他人直播，请先退出当前直播间';
      if (!s.liveActive && !s.liveLoggedIn) return '请先登录 osu! 账号后再开启直播';
      return null;
    case 'file.save':
      return s.hasContent ? null : '还没有谱面可保存（先导入 .osz / .osu）';
    case 'file.save-cloud':
      if (!s.hasContent) return '还没有谱面可保存（先导入 .osz / .osu）';
      if (s.cloudLoggedIn === false) return '请先登录 osu! 账号后再保存到云端';
      return null;
    case 'file.export-osu':
    case 'file.export-osz':
    case 'file.export-hsb':
      return s.hasContent ? null : '还没有谱面可导出（先导入 .osz / .osu）';
    case 'file.new-difficulty':
    case 'file.song-setup':
      if (!s.hasContent) return '还没有谱面（先导入 .osz / .osu）';
      if (s.liveActive && !s.liveIsHost) return '正在观看他人直播，不能修改谱面设置';
      return null;
    case 'feature.mapset-tools':
      return s.hasContent ? null : '还没有谱面（先导入 .osz / .osu）';
    case 'file.beatmap-files':
      return s.hasContent ? null : '还没有谱面文件（先导入 .osz / .osu）';
    default:
      return null;
  }
}

/** divisor 下拉选项（不再平铺小圆点；放详细时间轴右端缩放排，覆盖完整 11 档预设）。 */
export const DIVISOR_OPTIONS: { value: number; label: string }[] = EDITOR_DIVISORS.map((v) => ({
  value: v,
  label: `1/${v}`,
}));

/**
 * 返回节奏细分下拉选项：始终包含标准 11 档 `DIVISOR_OPTIONS`；
 * 若谱面自带非预设细分值（如 10 / 24 / 32），按升序临时插入该档，
 * 避免下拉触发框因找不到匹配项而回退误显为 1/1。
 */
export function divisorOptionsFor(currentDivisor: number): { value: number; label: string }[] {
  if (!Number.isInteger(currentDivisor) || currentDivisor < 1) return DIVISOR_OPTIONS;
  if (DIVISOR_OPTIONS.some((o) => o.value === currentDivisor)) return DIVISOR_OPTIONS;
  return [...DIVISOR_OPTIONS, { value: currentDivisor, label: `1/${currentDivisor}` }].sort((a, b) => a.value - b.value);
}

/** 工具大按钮竖排（Playfield 左缘；快捷键 1）。2026-10-07 用户定：圈/滑条/转盘放置工具删除（音效编辑器不需要摆物件）。 */
export const TOOL_RAIL_ITEMS: { tool: EditorTool; label: string; hotkey: string }[] = [
  { tool: 'select', label: '选择', hotkey: '1' },
  { tool: 'circle', label: '圆圈', hotkey: '2' },
  { tool: 'slider', label: '滑条', hotkey: '3' },
  { tool: 'spinner', label: '转盘', hotkey: '4' },
];

/** 工具竖排追加的编辑动作（撤销/重做独立大按钮；顶栏白名单之外）。 */
export const TOOL_RAIL_ACTIONS: { id: 'undo' | 'redo'; label: string }[] = [
  { id: 'undo', label: '撤销' },
  { id: 'redo', label: '重做' },
];

/**
 * 渲染模式切换（工具竖排底部独立大按钮，2026-10-05 双模式规格）：
 * gameplay = 游玩动画；editor = 物件常显 + 编辑装饰（音效编辑器主模式，默认）。
 * 状态会话内保留（EditorView useState），点击在两模式间切换。
 */
export const TOOL_RAIL_MODE_TOGGLE: {
  id: 'view.render-mode';
  labels: Record<'gameplay' | 'editor', string>;
  defaultMode: 'gameplay' | 'editor';
} = {
  id: 'view.render-mode',
  labels: { gameplay: '游玩', editor: '编辑' },
  defaultMode: 'editor',
};

/** 底部播放控制大行（整曲预览条下方；按钮 ≥40px）。音量 2026-10-08 起改为 Alt+滚轮音量条。 */
export type BottomBarControlId =
  | 'play-toggle'
  | 'stop'
  | 'time-display'
  | 'rate-25'
  | 'rate-50'
  | 'rate-75'
  | 'rate-100'
  | 'loop';

export const BOTTOM_BAR_CONTROLS: { id: BottomBarControlId; label: string }[] = [
  { id: 'play-toggle', label: '播放/暂停' },
  { id: 'stop', label: '停止' },
  { id: 'time-display', label: '当前时间/总时长' },
  { id: 'rate-25', label: '25%' },
  { id: 'rate-50', label: '50%' },
  { id: 'rate-75', label: '75%' },
  { id: 'rate-100', label: '100%' },
  { id: 'loop', label: '循环' },
];

/** 变速选项（与原 RATE_CHOICES 一致）。 */
export const RATE_OPTIONS = [0.25, 0.5, 0.75, 1] as const;

/** 详细时间轴缩放控件（大按钮，时间轴右端竖排）。 */
export const TIMELINE_ZOOM_CONTROLS: { id: 'zoom-in' | 'zoom-reset' | 'zoom-out'; label: string }[] = [
  { id: 'zoom-in', label: '＋' },
  { id: 'zoom-reset', label: '×' },
  { id: 'zoom-out', label: '−' },
];
