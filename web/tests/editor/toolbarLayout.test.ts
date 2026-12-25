// 布局数据模型完整性（布局整改 v2：顶部选项卡栏目 + 大按钮分组减量）。
// 核对清单 = 整改前全部功能项（一个不少，仅按选项卡分类搬家）。
// 2026-10-08（ppy 编辑器菜单栏）：顶部选项卡改为点击弹出的下拉菜单（工程 / 帮助 / 开发），不再整页跳转；
// 设置页删除——主音量 → Alt+滚轮音量条（volumeOverlay），变速 / 循环 → 底部播放行，快捷键 / 帮助 → 帮助菜单。
// 数据模型在 src/editor/toolbarLayout.ts；EditorView 按 id → handler 装配
// （Record 类型强制穷尽，缺接线即编译错误）。

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EditorMenuBar } from '@/editor/EditorMenuBar';
import { describe, expect, it } from 'vitest';
import { EDITOR_DIVISORS } from '@/editor/timeline/grid';
import {
  BOTTOM_BAR_CONTROLS,
  DIVISOR_OPTIONS,
  divisorOptionsFor,
  EDITOR_MENUS,
  RATE_OPTIONS,
  TIMELINE_ZOOM_CONTROLS,
  TOOL_RAIL_ACTIONS,
  TOOL_RAIL_ITEMS,
  TOPBAR_ALLOWED,
  isMenuItemVisible,
  visibleMenusForState,
  menuBarReducer,
  menuItemDisabledReason,
  menuItemIds,
  viewMenuPanel,
  type BottomBarControlId,
  type EditorMenuId,
  type MenuItemId,
  type MenuState,
} from '@/editor/toolbarLayout';
import { PANEL_IDS, PANEL_TITLES } from '@/editor/layout/panelLayout';

/** 整改前全部功能 id（一个不少）。 */
const REQUIRED_FEATURE_IDS = [
  // 文件（2026-10-08 用户定：工程 → 文件；去掉新建 / 打开本地工程 / 删除当前工程，保存 + 云端历史记录）
  'file.save',
  'file.local-history',
  'file.history',
  // 文件导入导出
  'file.import-osu',
  'file.import-osz',
  'file.import-hsb',
  'file.export-osu',
  'file.export-osz',
  'file.export-hsb',
  // 开发 dev-only
  'dev.demo-track',
  'dev.local-audio',
  'dev.fixture-list',
  // 原设置页的快捷键面板 / 帮助 → 帮助菜单
  'help.shortcuts',
  'help.guide',
];

const allActionIds = EDITOR_MENUS.flatMap((m) => menuItemIds(m));
const menu = (id: EditorMenuId) => EDITOR_MENUS.find((m) => m.id === id)!;

describe('顶部菜单栏（ppy 编辑器：点击弹出下拉菜单，不整页跳转）', () => {
  it('左侧六个菜单，难度仅使用当前难度独立入口；开发仅 DEV 构建', () => {
    expect(EDITOR_MENUS.map((m) => m.id)).toEqual(['file', 'edit', 'difficulty', 'view', 'feature', 'help', 'dev'] satisfies EditorMenuId[]);
    expect(EDITOR_MENUS.map((m) => m.label)).toEqual(['文件', '编辑', '难度', '视图', '功能', '帮助', '开发']);
    expect(menu('view').devOnly).toBeFalsy();
    expect(menu('feature').devOnly).toBeFalsy();
    expect(menu('difficulty').standalone).toBe(true);
    expect(EDITOR_MENUS.filter(m => !m.standalone).map(m => m.id)).toEqual(['file', 'edit', 'view', 'feature', 'help', 'dev']);
    expect(menu('dev').devOnly).toBe(true);
    expect(menu('file').devOnly).toBeFalsy();
    expect(menu('edit').devOnly).toBeFalsy();
    expect(allActionIds.some((id) => id.startsWith('settings.'))).toBe(false);
  });

  it('编辑菜单（2026-10-14，ppy stable 作曲菜单）= 反选 | 翻转 | 90° 旋转 | 旋转 / 缩放', () => {
    expect(menuItemIds(menu('edit'))).toEqual([
      'edit.reverse',
      'edit.flip-h',
      'edit.flip-v',
      'edit.rotate-cw',
      'edit.rotate-ccw',
      'edit.rotate',
      'edit.scale',
    ]);
    const items = menu('edit').items;
    expect(items.filter((i) => i.separatorBefore).map((i) => i.id)).toEqual(['edit.flip-h', 'edit.rotate-cw', 'edit.rotate']);
  });

  it('变换项在未选物件或音效专注模式灰掉并给原因', () => {
    const ids = ['edit.reverse', 'edit.flip-h', 'edit.flip-v', 'edit.rotate-cw', 'edit.rotate-ccw', 'edit.rotate', 'edit.scale'] satisfies MenuItemId[];
    for (const id of ids) {
      expect(menuItemDisabledReason(id, { hasContent: true }), id).toContain('选中');
      expect(menuItemDisabledReason(id, { hasContent: true, selectedCount: 2, objectEditing: false }), id).toContain('物件编辑');
      expect(menuItemDisabledReason(id, { hasContent: true, selectedCount: 2, objectEditing: true }), id).toBeNull();
    }
  });

  it('顶栏白名单：只放 返回 / 菜单栏 / 全屏（2026-10-08 用户要求加全屏按钮）', () => {
    expect([...TOPBAR_ALLOWED]).toEqual(['back', 'menus', 'beatmap-link', 'fullscreen', 'edit-mode']);
  });

  it('物件编辑只隐藏快速音效，切回音效专注恢复原菜单', () => {
    const feature = menu('feature');
    const id = 'feature.quick-hitsound';
    const original = menuItemIds(feature);
    expect(isMenuItemVisible(id)).toBe(true);
    expect(isMenuItemVisible(id, { objectEditing: true })).toBe(false);
    expect(isMenuItemVisible(id, { objectEditing: false })).toBe(true);
    const [objects] = visibleMenusForState([feature], { objectEditing: true });
    expect(menuItemIds(objects)).toEqual(original.slice(1));
    const [sound] = visibleMenusForState([feature], { objectEditing: false });
    expect(menuItemIds(sound)).toEqual(original);
  });

  it('快速音效的禁用原因只取决于编辑模式', () => {
    expect(menuItemDisabledReason('feature.quick-hitsound', { hasContent: true, objectEditing: true })).toBe('仅音效专注模式可用');
    expect(menuItemDisabledReason('feature.quick-hitsound', { hasContent: true, objectEditing: false })).toBeNull();
  });

  it('功能菜单从位置网格开始时，首项前没有分隔线', () => {
    const feature = menu('feature');
    const html = renderToStaticMarkup(createElement(EditorMenuBar, {
      menus: [{ ...feature, items: feature.items.slice(1) }],
      demoOpen: 'feature',
      onItem: () => {},
      renderDynamic: () => null,
    }));
    expect(html).toMatch(/data-testid="menu-panel-feature"[^>]*><button[^>]*data-testid="menu-item-feature\.position-grid"/);
  });

  it('功能菜单（2026-10-08）= 鼠标右键快速加音效开关、位置网格、纯本地 ppy 基础书签、图集工具与自检、协同直播', () => {
    expect(menuItemIds(menu('feature'))).toEqual([
      'feature.quick-hitsound',
      'feature.position-grid',
      'feature.grid-spacing',
      'feature.distance-snap',
      'feature.bookmark-toggle',
      'feature.mapset-tools',
      'feature.live-broadcast',
      'feature.live-join',
    ]);
    const item = menu('feature').items[0];
    expect(item.checkable).toBe(true);
    expect(item.label).toBe('鼠标右键快速加音效');
    expect(item.desc).toBeUndefined(); // 用法写在帮助里，菜单不挂长说明（用户定）
    expect(menuItemDisabledReason('feature.quick-hitsound', { hasContent: false })).toBeNull();
    expect(menuItemDisabledReason('feature.bookmark-toggle', { hasContent: false })).toBeNull();
    const liveItem = menu('feature').items.find((i) => i.id === 'feature.live-broadcast')!;
    expect(liveItem.checkable).toBe(true);
    expect(liveItem.label).toBe('开始直播');
    expect(menuItemDisabledReason('feature.live-broadcast', { hasContent: true, liveLoggedIn: false })).toBe('请先登录 osu! 账号后再开启直播');
    expect(menuItemDisabledReason('feature.live-broadcast', { hasContent: true, liveLoggedIn: true })).toBeNull();
    expect(menuItemDisabledReason('feature.live-broadcast', { hasContent: true, liveLoggedIn: true, liveActive: true, liveIsHost: false })).toContain('先退出');
    expect(menuItemDisabledReason('feature.live-join', { hasContent: false })).toBeNull();
  });

  it('文件菜单：保存 / 历史记录 | 新建难度 / 谱面设置 / 查看当前图谱文件 | 导入 | 导出；不出现「工程」字样', () => {
    expect(menuItemIds(menu('file'))).toEqual([
      'file.save',
      'file.save-cloud',
      'file.local-history',
      'file.history',
      'file.send',
      'file.inbox',
      'file.new-difficulty',
      'file.song-setup',
      'file.beatmap-files',
      'file.import-osz',
      'file.import-osu',
      'file.import-hsb',
      'file.export-osu',
      'file.export-osz',
      'file.export-hsb',
    ]);
    const items = menu('file').items;
    expect(items.find((i) => i.id === 'file.local-history')?.dynamic).toBe(true);
    expect(items.find((i) => i.id === 'file.history')?.dynamic).toBe(true);
    expect(items.filter((i) => i.separatorBefore).map((i) => i.id)).toEqual([
      'file.new-difficulty',
      'file.import-osz',
      'file.export-osu',
    ]);
    expect(items.some((i) => i.danger)).toBe(false);
    for (const i of items) {
      expect(i.label, i.id).not.toContain('工程');
      expect(i.desc ?? '', i.id).not.toContain('工程');
    }
  });

  it('难度菜单（2026-10-08，lazer 文件 → 切换难度）= 谱面集难度列表（动态段）', () => {
    expect(menuItemIds(menu('difficulty'))).toEqual(['difficulty.list']);
    expect(menu('difficulty').items[0].dynamic).toBe(true);
  });

  it('视图菜单（2026-10-08 可拆卡片）：三块面板开关 | 时间轴波形 / 底栏自动收起 | 重置布局；开关项可打勾', () => {
    expect(menuItemIds(menu('view'))).toEqual([
      'view.panel.sounds',
      'view.panel.hitsound',
      'view.panel.samples',
      'view.panel.timing',
      'view.panel.queue',
      'view.panel.review',
      'view.timeline-waveform',
      'view.timeline-volume',
      'view.timeline-instant-seek',
      'view.footer-autohide',
      'custom-skin',
      'view.reset-layout',
    ]);
    const items = menu('view').items;
    expect(items.filter((i) => i.separatorBefore).map((i) => i.id)).toEqual(['view.timeline-waveform', 'custom-skin', 'view.reset-layout']);
    expect(items.filter((i) => i.checkable).map((i) => i.id)).toEqual(menuItemIds(menu('view')).slice(0, 10));
    expect(items.find((i) => i.id === 'view.panel.sounds')?.label).toBe(PANEL_TITLES.sounds);
    expect(PANEL_IDS.map((p) => viewMenuPanel(`view.panel.${p}` as MenuItemId))).toEqual([...PANEL_IDS]);
    expect(viewMenuPanel('view.reset-layout')).toBeNull();
  });

  it('帮助菜单 = 快捷键面板 / 使用帮助；开发菜单 = 演示音轨 / 本地音频 / 测试图列表', () => {
    expect(menuItemIds(menu('help'))).toEqual(['help.shortcuts', 'help.guide', 'help.changelog']);
    expect(menuItemIds(menu('dev'))).toEqual(['dev.demo-track', 'dev.local-audio', 'dev.fixture-list']);
  });
});

describe('menuBarReducer（菜单栏开合：ppy / 桌面菜单栏语义）', () => {
  it('快捷键打开难度菜单，已打开时不会反向关闭', () => {
    expect(menuBarReducer(null, { type: 'open', id: 'difficulty' })).toBe('difficulty');
    expect(menuBarReducer('file', { type: 'open', id: 'difficulty' })).toBe('difficulty');
    expect(menuBarReducer('difficulty', { type: 'open', id: 'difficulty' })).toBe('difficulty');
  });

  it('点击菜单：未开 → 打开；再点同一个 → 关闭；点另一个 → 切换', () => {
    let s = menuBarReducer(null, { type: 'click', id: 'file' });
    expect(s).toBe('file');
    expect(menuBarReducer(s, { type: 'click', id: 'file' })).toBeNull();
    s = menuBarReducer(s, { type: 'click', id: 'help' });
    expect(s).toBe('help');
  });

  it('有菜单打开时悬停另一个菜单 → 直接切换；都没开时悬停不打开', () => {
    expect(menuBarReducer('file', { type: 'hover', id: 'help' })).toBe('help');
    expect(menuBarReducer(null, { type: 'hover', id: 'help' })).toBeNull();
  });

  it('选中菜单项 / 点外面 / Esc → 关闭', () => {
    expect(menuBarReducer('file', { type: 'close' })).toBeNull();
    expect(menuBarReducer(null, { type: 'close' })).toBeNull();
  });
});

describe('原功能一个不少（仅按选项卡分类搬家）', () => {
  it.each(REQUIRED_FEATURE_IDS)('功能 id 存在：%s', (id) => {
    expect(allActionIds).toContain(id);
  });

  it('原设置页的变速 / 循环 → 底部播放行', () => {
    const bottom = BOTTOM_BAR_CONTROLS.map((c) => c.id);
    for (const id of ['rate-25', 'rate-50', 'rate-75', 'rate-100', 'loop'] satisfies BottomBarControlId[]) expect(bottom).toContain(id);
  });

  it('撤销/重做进工具竖排（顶栏白名单之外的独立大按钮）', () => {
    expect(TOOL_RAIL_ACTIONS.map((a) => a.id)).toEqual(['undo', 'redo']);
  });

  it('divisor 下拉选项与 EDITOR_DIVISORS 一致（含 1/5、1/7、1/9 共 11 档）', () => {
    expect(DIVISOR_OPTIONS.map((o) => o.value)).toEqual([...EDITOR_DIVISORS]);
    expect(DIVISOR_OPTIONS.map((o) => o.value)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 16]);
  });

  it('divisorOptionsFor 对预设与非法值返回原列表，对非预设值按升序临时插入', () => {
    expect(divisorOptionsFor(4)).toBe(DIVISOR_OPTIONS);
    expect(divisorOptionsFor(5)).toBe(DIVISOR_OPTIONS);
    expect(divisorOptionsFor(0)).toBe(DIVISOR_OPTIONS);
    expect(divisorOptionsFor(Number.NaN)).toBe(DIVISOR_OPTIONS);
    const custom10 = divisorOptionsFor(10);
    expect(custom10.map((o) => o.value)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 16]);
    expect(custom10.find((o) => o.value === 10)?.label).toBe('1/10');
    expect(divisorOptionsFor(24).map((o) => o.value)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 16, 24]);
  });

  it('物件模式的工具按选择、圆圈、滑条、转盘顺序排列', () => {
    expect(TOOL_RAIL_ITEMS.map((t) => t.tool)).toEqual(['select', 'circle', 'slider', 'spinner']);
  });

  it('时间轴缩放控件 −/×/＋ 齐备', () => {
    expect(TIMELINE_ZOOM_CONTROLS.map((c) => c.id)).toEqual(['zoom-in', 'zoom-reset', 'zoom-out']);
  });

  it('底部播放控制大行齐备', () => {
    const REQUIRED_BOTTOM: BottomBarControlId[] = [
      'play-toggle',
      'stop',
      'time-display',
      'rate-25',
      'rate-50',
      'rate-75',
      'rate-100',
      'loop',
    ];
    for (const id of REQUIRED_BOTTOM) expect(BOTTOM_BAR_CONTROLS.map((c) => c.id)).toContain(id);
    expect(RATE_OPTIONS).toEqual([0.25, 0.5, 0.75, 1]);
  });
});

describe('menuItemDisabledReason（2026-10-08：点了也没用的菜单项灰掉，悬停给原因）', () => {
  const blank: MenuState = { hasContent: false };
  const loaded: MenuState = { hasContent: true };
  const enabled = (id: MenuItemId, s: MenuState) => menuItemDisabledReason(id, s) === null;

  it('导入 / 历史记录 / 视图 / 帮助 / 开发项永远可点', () => {
    for (const id of ['file.import-osz', 'file.import-osu', 'file.import-hsb', 'file.history', 'view.panel.sounds', 'view.timeline-instant-seek', 'view.reset-layout', 'help.shortcuts', 'help.guide', 'help.changelog', 'dev.demo-track', 'dev.local-audio'] satisfies MenuItemId[]) {
      expect(enabled(id, blank), id).toBe(true);
      expect(enabled(id, loaded), id).toBe(true);
    }
  });

  it('还没有谱面：保存 / 新建难度 / 谱面设置 / 查看图谱文件 / 导出灰掉，并给出原因', () => {
    for (const id of [
      'file.save',
      'file.new-difficulty',
      'file.song-setup',
      'file.beatmap-files',
      'file.export-osu',
      'file.export-osz',
      'file.export-hsb',
    ] satisfies MenuItemId[]) {
      const reason = menuItemDisabledReason(id, blank);
      expect(reason, id).toBeTypeOf('string');
      expect(reason!.length, id).toBeGreaterThan(0);
      expect(reason, id).not.toContain('工程');
    }
  });

  it('有谱面：新建难度 / 谱面设置 / 查看图谱文件在普通与房主模式下可点，实时房间访客侧禁用新建与设置', () => {
    for (const id of [
      'file.save',
      'file.new-difficulty',
      'file.song-setup',
      'file.beatmap-files',
      'file.export-osu',
      'file.export-osz',
      'file.export-hsb',
    ] satisfies MenuItemId[]) {
      expect(enabled(id, loaded), id).toBe(true);
    }
    const viewer: MenuState = { hasContent: true, liveActive: true, liveIsHost: false };
    expect(menuItemDisabledReason('file.new-difficulty', viewer)).toContain('直播');
    expect(menuItemDisabledReason('file.song-setup', viewer)).toContain('直播');
    expect(enabled('file.beatmap-files', viewer)).toBe(true);
    const host: MenuState = { hasContent: true, liveActive: true, liveIsHost: true };
    expect(enabled('file.new-difficulty', host)).toBe(true);
    expect(enabled('file.song-setup', host)).toBe(true);
  });

  it('功能菜单包含「图集工具与自检…」，无谱面时禁用、有谱面时可点', () => {
    expect(menuItemIds(menu('feature'))).toContain('feature.mapset-tools');
    expect(menuItemDisabledReason('feature.mapset-tools', blank)).toContain('还没有谱面');
    expect(enabled('feature.mapset-tools', loaded)).toBe(true);
  });
});
