// 编辑器面板布局（2026-10-08 用户需求：音效库 / Hitsound / 谱面音效组改为独立卡片——可停靠左右侧栏
// （同侧上下堆叠、分隔线调比例）、拖出成浮窗（任意拖动 / 改大小）、拖近左右边缘吸附停靠、单独关闭后从
// 「视图」菜单重新打开；时间轴可关波形并调高度（最小留红绿线标签道 + 物件轨）；底栏可自动收起）。
// 纯数据模块 src/editor/layout/panelLayout.ts：状态迁移 / 吸附判定 / 分隔线比例 / 持久化解析。

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAYOUT,
  FLOAT_MIN,
  FOOTER_KEEP_PX,
  FOOTER_REVEAL_PX,
  PANEL_IDS,
  SIDE_WIDTH,
  SNAP_PX,
  TIMELINE_HEIGHTS,
  TIMELINE_VOLUME_LANE_HEIGHT,
  clampRect,
  dividerWeights,
  dockFlexWeights,
  footerReveal,
  layoutReducer,
  panelPlace,
  resizeRect,
  parseLayout,
  snapTarget,
  timelineDrag,
  timelineHeight,
  type EditorLayout,
  type LayoutAction,
} from '@/editor/layout/panelLayout';

const box = { width: 1600, height: 900 };
const run = (actions: LayoutAction[], from: EditorLayout = DEFAULT_LAYOUT) => actions.reduce(layoutReducer, from);

describe('默认布局 = 现有布局', () => {
  it('左栏音效库；右栏 Hitsound 在上、谱面音效组在下；没有浮窗', () => {
    expect(DEFAULT_LAYOUT.docks.left).toEqual(['sounds']);
    expect(DEFAULT_LAYOUT.docks.right).toEqual(['hitsound', 'samples']);
    expect(DEFAULT_LAYOUT.floating).toEqual([]);
    expect(PANEL_IDS.map((id) => panelPlace(DEFAULT_LAYOUT, id))).toEqual(['left', 'right', 'right', 'closed', 'closed', 'closed']);
  });

  it('时间轴显示波形、高 124、默认展开音量条（68px）；底栏不自动收起', () => {
    expect(DEFAULT_LAYOUT.timeline).toEqual({ waveform: true, height: 124, volumeLane: true });
    expect(timelineHeight(DEFAULT_LAYOUT)).toBe(124);
    expect(TIMELINE_VOLUME_LANE_HEIGHT).toBe(TIMELINE_HEIGHTS.compact);
    expect(DEFAULT_LAYOUT.footerAutoHide).toBe(false);
  });
});

describe('关闭 / 重新打开', () => {
  it('停靠的面板关闭后从侧栏移除；重新打开回到原来的侧栏和位置', () => {
    const closed = run([{ type: 'close', id: 'hitsound' }]);
    expect(closed.docks.right).toEqual(['samples']);
    expect(panelPlace(closed, 'hitsound')).toBe('closed');
    const reopened = layoutReducer(closed, { type: 'open', id: 'hitsound' });
    expect(reopened.docks.right).toEqual(['hitsound', 'samples']);
  });

  it('侧栏面板全关 → 该侧栏为空（编辑区占满）', () => {
    const l = run([{ type: 'close', id: 'sounds' }]);
    expect(l.docks.left).toEqual([]);
  });

  it('浮窗关闭后重新打开：仍是浮窗、位置大小不变、在最上层', () => {
    const rect = { x: 300, y: 120, w: 320, h: 400 };
    const l = run([
      { type: 'float', id: 'samples', rect, container: box },
      { type: 'float', id: 'sounds', rect: { x: 10, y: 10, w: 260, h: 300 }, container: box },
      { type: 'close', id: 'samples' },
      { type: 'open', id: 'samples' },
    ]);
    expect(panelPlace(l, 'samples')).toBe('float');
    expect(l.floatRects.samples).toEqual(rect);
    expect(l.floating.at(-1)).toBe('samples');
  });

  it('toggle：开着就关、关着就开；open 一个已开的浮窗 = 提到最上层', () => {
    const closed = run([{ type: 'toggle', id: 'sounds' }]);
    expect(panelPlace(closed, 'sounds')).toBe('closed');
    expect(panelPlace(layoutReducer(closed, { type: 'toggle', id: 'sounds' }), 'sounds')).toBe('left');
    const floats = run([
      { type: 'float', id: 'sounds', rect: { x: 0, y: 0, w: 300, h: 300 }, container: box },
      { type: 'float', id: 'samples', rect: { x: 50, y: 50, w: 300, h: 300 }, container: box },
      { type: 'open', id: 'sounds' },
    ]);
    expect(floats.floating).toEqual(['samples', 'sounds']);
  });
});

describe('浮出 / 停靠', () => {
  it('停靠的面板浮出：离开侧栏，成为最上层浮窗', () => {
    const l = run([{ type: 'float', id: 'hitsound', rect: { x: 400, y: 100, w: 300, h: 500 }, container: box }]);
    expect(l.docks.right).toEqual(['samples']);
    expect(l.floating).toEqual(['hitsound']);
    expect(l.floatRects.hitsound).toEqual({ x: 400, y: 100, w: 300, h: 500 });
  });

  it('浮窗拖到容器外 / 缩到过小 → 钳回容器内、不小于最小尺寸', () => {
    const l = run([{ type: 'float', id: 'hitsound', rect: { x: 1500, y: -40, w: 50, h: 30 }, container: box }]);
    expect(l.floatRects.hitsound).toEqual({ x: 1600 - FLOAT_MIN.w, y: 0, w: FLOAT_MIN.w, h: FLOAT_MIN.h });
  });

  it('浮窗停靠到指定侧栏的指定位置（上下堆叠插入）', () => {
    const l = run([
      { type: 'float', id: 'sounds', rect: { x: 400, y: 100, w: 300, h: 500 }, container: box },
      { type: 'dock', id: 'sounds', side: 'right', index: 1 },
    ]);
    expect(l.docks.left).toEqual([]);
    expect(l.docks.right).toEqual(['hitsound', 'sounds', 'samples']);
    expect(l.floating).toEqual([]);
  });

  it('跨侧停靠与同侧换位', () => {
    const moved = run([{ type: 'dock', id: 'samples', side: 'left', index: 0 }]);
    expect(moved.docks).toEqual({ left: ['samples', 'sounds'], right: ['hitsound'] });
    const swapped = run([{ type: 'dock', id: 'hitsound', side: 'right', index: 2 }]);
    expect(swapped.docks.right).toEqual(['samples', 'hitsound']);
  });

  it('停靠后再关闭再打开 → 回到新的停靠位置', () => {
    const l = run([
      { type: 'dock', id: 'samples', side: 'left', index: 0 },
      { type: 'close', id: 'samples' },
      { type: 'open', id: 'samples' },
    ]);
    expect(l.docks.left).toEqual(['samples', 'sounds']);
  });

  it('raise：点浮窗提到最上层', () => {
    const l = run([
      { type: 'float', id: 'sounds', rect: { x: 0, y: 0, w: 300, h: 300 }, container: box },
      { type: 'float', id: 'hitsound', rect: { x: 0, y: 0, w: 300, h: 300 }, container: box },
      { type: 'raise', id: 'sounds' },
    ]);
    expect(l.floating).toEqual(['hitsound', 'sounds']);
  });

  it('clampRect：容器比最小尺寸还小时贴左上角、尺寸取容器', () => {
    expect(clampRect({ x: 50, y: 50, w: 400, h: 400 }, { width: 150, height: 100 })).toEqual({ x: 0, y: 0, w: 150, h: 100 });
  });
});

describe('浮窗拖边改大小（resizeRect）', () => {
  const start = { x: 400, y: 200, w: 300, h: 400 };

  it('右 / 下边：只改宽高，左上角不动', () => {
    expect(resizeRect(start, { r: true }, 50, 0, box)).toEqual({ x: 400, y: 200, w: 350, h: 400 });
    expect(resizeRect(start, { r: true, b: true }, 20, 30, box)).toEqual({ x: 400, y: 200, w: 320, h: 430 });
  });

  it('左 / 上边：对边不动（x / y 跟着变）', () => {
    expect(resizeRect(start, { l: true }, -30, 0, box)).toEqual({ x: 370, y: 200, w: 330, h: 400 });
    expect(resizeRect(start, { t: true }, 0, 40, box)).toEqual({ x: 400, y: 240, w: 300, h: 360 });
  });

  it('缩到最小尺寸为止，对边仍不动', () => {
    expect(resizeRect(start, { l: true }, 1000, 0, box)).toEqual({ x: 700 - FLOAT_MIN.w, y: 200, w: FLOAT_MIN.w, h: 400 });
    expect(resizeRect(start, { b: true }, 0, -1000, box).h).toBe(FLOAT_MIN.h);
  });

  it('拉不出容器：左 / 上边止于 0，右 / 下边止于容器边', () => {
    expect(resizeRect(start, { l: true, t: true }, -900, -900, box)).toEqual({ x: 0, y: 0, w: 700, h: 600 });
    expect(resizeRect(start, { r: true, b: true }, 5000, 5000, box)).toEqual({ x: 400, y: 200, w: 1200, h: 700 });
  });
});

describe('吸附判定（拖近左右边缘 → 停靠提示）', () => {
  const stacks = {
    left: [{ id: 'sounds' as const, top: 0, bottom: 700 }],
    right: [
      { id: 'hitsound' as const, top: 0, bottom: 400 },
      { id: 'samples' as const, top: 400, bottom: 700 },
    ],
  };

  it('指针离左 / 右边缘不超过 SNAP_PX → 对应侧栏；中间 → 不吸附', () => {
    expect(snapTarget({ x: SNAP_PX, y: 100 }, box, stacks)?.side).toBe('left');
    expect(snapTarget({ x: box.width - SNAP_PX, y: 100 }, box, stacks)?.side).toBe('right');
    expect(snapTarget({ x: SNAP_PX + 1, y: 100 }, box, stacks)).toBeNull();
    expect(snapTarget({ x: 800, y: 100 }, box, stacks)).toBeNull();
  });

  it('插入位置按指针高度相对已停靠面板的中线决定', () => {
    expect(snapTarget({ x: 1590, y: 100 }, box, stacks)?.index).toBe(0);
    expect(snapTarget({ x: 1590, y: 300 }, box, stacks)?.index).toBe(1);
    expect(snapTarget({ x: 1590, y: 600 }, box, stacks)?.index).toBe(2);
  });

  it('空侧栏 → 插到 0', () => {
    expect(snapTarget({ x: 5, y: 300 }, box, { left: [], right: stacks.right })).toEqual({ side: 'left', index: 0 });
  });
});

describe('同侧分隔线拖动（上下比例）', () => {
  it('向下拖 = 上面变高、下面变矮，权重总和不变', () => {
    const r = dividerWeights({ weights: [3, 2], heights: [300, 200], delta: 50 });
    expect(r[0] + r[1]).toBeCloseTo(5);
    expect(r[0] / (r[0] + r[1])).toBeCloseTo(350 / 500);
  });

  it('任何一块不小于最小高度', () => {
    const r = dividerWeights({ weights: [1, 1], heights: [250, 250], delta: 1000, minHeight: 80 });
    expect((r[1] / (r[0] + r[1])) * 500).toBeCloseTo(80);
  });

  it('setWeights 动作写回两块面板的权重', () => {
    const l = run([{ type: 'setWeights', ids: ['hitsound', 'samples'], weights: [4, 1] }]);
    expect([l.weights.hitsound, l.weights.samples]).toEqual([4, 1]);
  });
});

describe('侧栏宽度 / 时间轴 / 底栏', () => {
  it('侧栏宽度钳在 [min, max]', () => {
    expect(run([{ type: 'sideWidth', side: 'left', width: 10 }]).sideWidth.left).toBe(SIDE_WIDTH.min);
    expect(run([{ type: 'sideWidth', side: 'right', width: 9999 }]).sideWidth.right).toBe(SIDE_WIDTH.max);
  });

  it('关波形 → 时间轴只剩红绿线标签道 + 物件轨；再开回到原高度', () => {
    const off = run([
      { type: 'timeline', height: 200 },
      { type: 'timeline', waveform: false },
    ]);
    expect(timelineHeight(off)).toBe(TIMELINE_HEIGHTS.compact);
    expect(TIMELINE_HEIGHTS.compact).toBe(32 + 36);
    expect(timelineHeight(layoutReducer(off, { type: 'timeline', waveform: true }))).toBe(200);
  });

  it('时间轴高度钳在 [带波形最小, 最大]', () => {
    expect(timelineHeight(run([{ type: 'timeline', height: 0 }]))).toBe(TIMELINE_HEIGHTS.minWithWaveform);
    expect(timelineHeight(run([{ type: 'timeline', height: 5000 }]))).toBe(TIMELINE_HEIGHTS.max);
  });

  it('拖时间轴下沿：带波形时高度跟手（钳在范围内）；拖到带波形最小值以下继续缩 = 关波形，只留标签道 + 物件轨', () => {
    expect(timelineDrag(200)).toEqual({ waveform: true, height: 200 });
    expect(timelineDrag(5000)).toEqual({ waveform: true, height: TIMELINE_HEIGHTS.max });
    // 最小值附近仍带波形（不抖动地关掉）
    expect(timelineDrag(TIMELINE_HEIGHTS.minWithWaveform - 5)).toEqual({ waveform: true, height: TIMELINE_HEIGHTS.minWithWaveform });
    // 越过「带波形最小值」与「紧凑高度」的中点 → 关波形
    expect(timelineDrag(TIMELINE_HEIGHTS.compact + 4)).toEqual({ waveform: false, height: TIMELINE_HEIGHTS.compact });
    expect(timelineDrag(0)).toEqual({ waveform: false, height: TIMELINE_HEIGHTS.compact });
  });

  it('底栏自动收起开关与时间轴音量条开关', () => {
    expect(run([{ type: 'footerAutoHide', value: true }]).footerAutoHide).toBe(true);
    expect(run([{ type: 'timeline', volumeLane: false }]).timeline.volumeLane).toBe(false);
  });

  it('底栏自动收起：收起时指针到编辑器底部 FOOTER_REVEAL_PX 内才展开；展开后指针离开底栏上方 FOOTER_KEEP_PX 才收起', () => {
    const geo = { bottom: 900, left: 0, right: 1600, panelTop: 840 };
    expect(footerReveal(false, { x: 800, y: 900 - FOOTER_REVEAL_PX }, geo)).toBe(true);
    expect(footerReveal(false, { x: 800, y: 900 - FOOTER_REVEAL_PX - 1 }, geo)).toBe(false);
    expect(footerReveal(false, { x: 1700, y: 899 }, geo)).toBe(false); // 横向不在编辑器内
    expect(footerReveal(true, { x: 800, y: 840 - FOOTER_KEEP_PX }, geo)).toBe(true);
    expect(footerReveal(true, { x: 800, y: 840 - FOOTER_KEEP_PX - 1 }, geo)).toBe(false);
  });

  it('reset → 默认布局', () => {
    const l = run([
      { type: 'close', id: 'sounds' },
      { type: 'timeline', waveform: false },
      { type: 'reset' },
    ]);
    expect(l).toEqual(DEFAULT_LAYOUT);
  });
});

describe('持久化解析（localStorage 里的旧 / 坏数据不致命）', () => {
  it('往返不变', () => {
    const l = run([
      { type: 'float', id: 'samples', rect: { x: 300, y: 120, w: 320, h: 400 }, container: box },
      { type: 'close', id: 'sounds' },
      { type: 'timeline', waveform: false },
    ]);
    expect(parseLayout(JSON.parse(JSON.stringify(l)))).toEqual(l);
  });

  it('非对象 / 版本不符 → 默认布局', () => {
    expect(parseLayout(null)).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout('x')).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout({ ...DEFAULT_LAYOUT, version: 99 })).toEqual(DEFAULT_LAYOUT);
  });

  it('未知面板丢弃、重复面板只留第一次出现', () => {
    const l = parseLayout({
      ...DEFAULT_LAYOUT,
      docks: { left: ['sounds', 'bogus', 'hitsound'], right: ['hitsound', 'samples'] },
    });
    expect(l.docks).toEqual({ left: ['sounds', 'hitsound'], right: ['samples'] });
  });

  it('数值字段非法 → 回默认值', () => {
    const l = parseLayout({
      ...DEFAULT_LAYOUT,
      sideWidth: { left: 'wide', right: -5 },
      timeline: { waveform: 'yes', height: NaN },
      weights: { sounds: -1, hitsound: 2, samples: 'x' },
    });
    expect(l.sideWidth).toEqual({ left: DEFAULT_LAYOUT.sideWidth.left, right: SIDE_WIDTH.min });
    expect(l.timeline).toEqual(DEFAULT_LAYOUT.timeline);
    expect(l.weights).toEqual({ ...DEFAULT_LAYOUT.weights, hitsound: 2 });
  });
});

describe('同侧停靠 flex-grow 归一化（dockFlexWeights）', () => {
  it('单面板即使历史权重 < 1 也必须返回 [1] 以撑满整栏高度', () => {
    expect(dockFlexWeights(['sounds'], () => 0.4)).toEqual([1]);
    expect(dockFlexWeights(['sounds'], () => 0)).toEqual([1]);
  });

  it('多面板总权重 < 1 时按比例放大至总和为 1；总权重 >= 1 时保持原值', () => {
    const scaled = dockFlexWeights(['sounds', 'queue'], (id) => (id === 'sounds' ? 0.2 : 0.3));
    expect(scaled[0]).toBeCloseTo(0.4);
    expect(scaled[1]).toBeCloseTo(0.6);
    expect(dockFlexWeights(['hitsound', 'samples'], (id) => (id === 'hitsound' ? 3 : 2))).toEqual([3, 2]);
  });

  it('非法或非正权重回退为 1，空列表返回空数组', () => {
    expect(dockFlexWeights([], () => 1)).toEqual([]);
    expect(dockFlexWeights(['sounds', 'queue'], () => Number.NaN)).toEqual([1, 1]);
  });
});
