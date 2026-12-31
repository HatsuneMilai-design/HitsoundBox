// playfield/interaction.ts 指针交互测试（node 环境无 DOM：伪造 canvas 捕获监听器手动派发）。
// Sound Editor 收缩（Phase 2）：物件拖动改位置手势已删除——
// 点选 / Ctrl 加选 / 框选保留；在物件上按下并拖动只选中，不移动、不产生历史。
// 2026-10-08：右键删除物件删除，改为右键快速加音效（单击 / 按住右键框选 → onQuickHitsound）。

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { QuickHitsoundGesture } from '@/editor/hitsound/quickHitsound';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { EditorClock } from '@/editor/core/editorClock';
import { EditorSelection } from '@/editor/core/selection';
import { EditorHistory } from '@/editor/history/history';
import { PlacementController } from '@/editor/input/tools';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { attachPlayfieldInteraction } from '@/editor/playfield/interaction';

type Handler = (e: never) => void;

/** 伪造 canvas：512×384 视口（scale 0.92、ox 20.48、oy 15.36，见 playfieldTransform）。 */
function fakeCanvas() {
  const listeners = new Map<string, Handler[]>();
  const canvas = {
    addEventListener: (type: string, fn: Handler) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    removeEventListener: (type: string, fn: Handler) =>
      listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn)),
    setPointerCapture: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 512, height: 384 }),
  } as unknown as HTMLCanvasElement;
  const fire = (type: string, event: object) => {
    for (const fn of listeners.get(type) ?? []) (fn as (e: object) => void)(event);
  };
  return { canvas, fire };
}

// playfieldTransform(512, 384)：scale = 0.92，ox = 20.48，oy = 15.36。
const css = (x: number, y: number) => ({ clientX: x * 0.92 + 20.48, clientY: y * 0.92 + 15.36 });

function row(time: number, beatLength: number): TimingPointRow {
  return {
    time,
    beatLength,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 0,
    uninherited: beatLength > 0,
    effects: 0,
  };
}

type BoxRect = { x0: number; y0: number; x1: number; y1: number; quick?: boolean } | null;
it('书签讨论：物件单选、长按、Ctrl多选和空白起拖框选均不关，只有空白单击关闭', () => {
  const close = vi.fn(), s = setup({ onEmptyClick: close });
  s.down(100,100); s.up(100,100); s.down(300,200,{ctrl:true}); s.up(300,200);
  s.down(100,100); expect(close).not.toHaveBeenCalled(); s.up(100,100);
  s.down(30,30); expect(close).not.toHaveBeenCalled(); s.move(400,300); s.up(400,300);
  expect(close).not.toHaveBeenCalled(); s.down(30,30); s.up(30,30); expect(close).toHaveBeenCalledOnce();
  s.interaction.dispose();
});

function setup(
  opts: {
    onBoxChange?: (rect: BoxRect) => void;
    onEmptyClick?: () => void;
    isQuickHitsoundEnabled?: () => boolean;
    onQuickHitsound?: (g: QuickHitsoundGesture) => void;
  } = {},
) {
  const data = createEmptyBeatmapData();
  data.timingPoints = [row(0, 500)];
  const bm = new EditorBeatmap(data);
  const a = createCircle({ x: 100, y: 100, time: 1000 });
  const b = createCircle({ x: 300, y: 200, time: 1000 });
  bm.addObject(a);
  bm.addObject(b);
  const derived = new EditorDerivedState(bm);
  const selection = new EditorSelection(bm);
  const history = new EditorHistory(bm);
  const clock = new EditorClock();
  clock.seek(1000); // 两物件均可见（preempt 窗内）
  const placement = new PlacementController({
    beatmap: bm,
    history,
    getDivisor: () => 4,
    getPlayheadTime: () => clock.currentTime,
    getSliderMultiplier: () => bm.data.difficulty.sliderMultiplier,
  });
  const fake = fakeCanvas();
  const interaction = attachPlayfieldInteraction(fake.canvas, {
    derived,
    selection,
    clock,
    placement,
    history,
    onBoxChange: opts.onBoxChange,
    onEmptyClick: opts.onEmptyClick,
    isQuickHitsoundEnabled: opts.isQuickHitsoundEnabled,
    onQuickHitsound: opts.onQuickHitsound,
  });
  const down = (x: number, y: number, mods: { ctrl?: boolean } = {}) =>
    fake.fire('pointerdown', { button: 0, pointerId: 1, ...css(x, y), ctrlKey: mods.ctrl ?? false, metaKey: false });
  const move = (x: number, y: number) => fake.fire('pointermove', { pointerId: 1, ...css(x, y) });
  const up = (x: number, y: number) => fake.fire('pointerup', { pointerId: 1, ...css(x, y) });
  const rdown = (x: number, y: number) =>
    fake.fire('pointerdown', { button: 2, pointerId: 1, ...css(x, y), ctrlKey: false, metaKey: false });
  const rup = (x: number, y: number) => fake.fire('pointerup', { button: 2, pointerId: 1, ...css(x, y) });
  const contextMenu = (x: number, y: number) => {
    const preventDefault = vi.fn();
    fake.fire('contextmenu', { ...css(x, y), preventDefault });
    return preventDefault;
  };
  /** 右键单击：浏览器顺序 pointerdown → pointerup → contextmenu（Windows）。 */
  const rightClick = (x: number, y: number) => {
    rdown(x, y);
    rup(x, y);
    return contextMenu(x, y);
  };

  return {
    bm,
    selection,
    history,
    clock,
    placement,
    interaction,
    down,
    move,
    up,
    rdown,
    rup,
    rightClick,
    contextMenu,
    fire: fake.fire,
    ids: { a: a.id, b: b.id },
  };
}

describe('点选 / Ctrl 加选', () => {
  it('点击物件 → 选中；再点另一件 → 单选切换', () => {
    const { selection, down, up, ids } = setup();
    down(100, 100);
    up(100, 100);
    expect([...selection.ids]).toEqual([ids.a]);

    down(300, 200);
    up(300, 200);
    expect([...selection.ids]).toEqual([ids.b]);
  });

  it('Ctrl+点击 → 加选；Ctrl+点击已选件 → 取消该件', () => {
    const { selection, down, up, ids } = setup();
    down(100, 100);
    up(100, 100);
    down(300, 200, { ctrl: true });
    up(300, 200);
    expect(new Set(selection.ids)).toEqual(new Set([ids.a, ids.b]));

    down(100, 100, { ctrl: true });
    up(100, 100);
    expect([...selection.ids]).toEqual([ids.b]);
  });

  it('多选后单击其中已选物件（无 Ctrl）→ 收窄为仅选中该物件（ppy 行为）', () => {
    const { selection, down, up, ids } = setup();
    down(100, 100);
    up(100, 100);
    down(300, 200, { ctrl: true });
    up(300, 200);
    expect(new Set(selection.ids)).toEqual(new Set([ids.a, ids.b]));
    down(100, 100);
    up(100, 100);
    expect([...selection.ids]).toEqual([ids.a]);
  });

  it('点击空白（不移动）→ 清空选择', () => {
    const { selection, down, up } = setup();
    down(100, 100);
    up(100, 100);
    expect(selection.ids.size).toBe(1);
    down(450, 350);
    up(450, 350);
    expect(selection.ids.size).toBe(0);
  });
});

describe('框选', () => {
  it('空白处拖出矩形 → 选中框内物件', () => {
    const { selection, down, move, up, ids } = setup();
    down(50, 50);
    move(350, 250);
    up(350, 250);
    expect(new Set(selection.ids)).toEqual(new Set([ids.a, ids.b]));
  });

  it('位移小于阈值 → 不算框选（清空选择）', () => {
    const { selection, down, move, up } = setup();
    down(50, 50);
    move(51, 51); // < 4 CSS px
    up(51, 51);
    expect(selection.ids.size).toBe(0);
  });

  it('Ctrl 框选 = 加选；普通框选 = 替换', () => {
    const { selection, down, move, up, ids } = setup();
    // 先框选 a
    down(50, 50);
    move(150, 150);
    up(150, 150);
    expect([...selection.ids]).toEqual([ids.a]);
    // Ctrl 框选 b → 加选
    down(250, 150, { ctrl: true });
    move(350, 250);
    up(350, 250);
    expect(new Set(selection.ids)).toEqual(new Set([ids.a, ids.b]));
    // 普通框选 b → 替换
    down(250, 150);
    move(350, 250);
    up(350, 250);
    expect([...selection.ids]).toEqual([ids.b]);
  });

  it('框选拖动中实时更新选区；取消时恢复原选区；滑条路径进入框内即可选中', () => {
    const { bm, selection, down, move, up, fire, ids } = setup();
    const slider = createSlider({
      id: 's_box',
      x: 40,
      y: 40,
      time: 1000,
      curvePoints: [{ x: 40, y: 40, type: 'L' }, { x: 240, y: 40 }],
      pixelLength: 200,
    });
    bm.addObject(slider);
    selection.select(ids.b);
    // 空白处起拖框住滑条尾部区域（不含滑条头部 40,40）→ 拖动中实时命中滑条
    down(180, 120);
    move(260, 35);
    expect([...selection.ids]).toEqual([slider.id]);
    // 中途 pointercancel → 恢复框选前的原选区
    fire('pointercancel', { type: 'pointercancel', pointerId: 1, ...css(260, 35) });
    expect([...selection.ids]).toEqual([ids.b]);
    // 正常松手 → 保留实时结果
    down(180, 120);
    move(260, 35);
    up(260, 35);
    expect([...selection.ids]).toEqual([slider.id]);
  });
});

describe('框选矩形上报（onBoxChange，2026-10-06 新增：PlayfieldCanvas 框选矩形数据源）', () => {
  type Rect = { x0: number; y0: number; x1: number; y1: number } | null;
  const expectRect = (r: Rect, x0: number, y0: number, x1: number, y1: number) => {
    expect(r).not.toBeNull();
    const rect = r as NonNullable<Rect>;
    expect(rect.x0).toBeCloseTo(x0, 6);
    expect(rect.y0).toBeCloseTo(y0, 6);
    expect(rect.x1).toBeCloseTo(x1, 6);
    expect(rect.y1).toBeCloseTo(y1, 6);
  };

  it('拖动超阈值 → 每次移动报当前两对角（osu 坐标）；抬起 → null', () => {
    const rects: Rect[] = [];
    const { down, move, up } = setup({ onBoxChange: (r) => rects.push(r) });
    down(50, 50);
    move(150, 120); // css 位移 > 4px → 开始框选
    move(350, 250);
    up(350, 250);
    expect(rects.length).toBeGreaterThanOrEqual(3); // 两次移动矩形 + 抬起 null
    expectRect(rects[0], 50, 50, 150, 120);
    expectRect(rects[1], 50, 50, 350, 250);
    expect(rects[rects.length - 1]).toBeNull();
  });

  it('位移小于阈值 → 不报矩形（全程无矩形调用或仅 null）', () => {
    const rects: Rect[] = [];
    const { down, move, up } = setup({ onBoxChange: (r) => rects.push(r) });
    down(50, 50);
    move(51, 51); // < 4 CSS px
    up(51, 51);
    expect(rects.every((r) => r === null)).toBe(true);
  });

  it('物件上按下拖动（不进入框选）→ 不报矩形', () => {
    const rects: Rect[] = [];
    const { down, move, up } = setup({ onBoxChange: (r) => rects.push(r) });
    down(100, 100); // 物件 a 上
    move(350, 250);
    up(350, 250);
    expect(rects.every((r) => r === null)).toBe(true);
  });
});

describe('右键不再删除物件（2026-10-08 用户定）', () => {
  it('右键物件：物件还在、不产生历史；浏览器右键菜单被阻止', () => {
    const { bm, history, rightClick } = setup();
    const prevented = rightClick(100, 100);
    expect(bm.objects).toHaveLength(2);
    expect(history.canUndo).toBe(false);
    expect(prevented).toHaveBeenCalled();
  });
});

describe('右键快速加音效（2026-10-08：右键单击物件 / 按住右键框选 → onQuickHitsound）', () => {
  it.each(['web', 'desktop'])('%s 两个画布与音效写入、试听共用当前模式判断，切换时不写偏好', (client) => {
    const view = readFileSync(new URL(`../../../${client}/src/editor/EditorView.tsx`, import.meta.url), 'utf8');
    const hitsoundOps = readFileSync(new URL('../../../packages/shared/src/editor/useHitsoundEditOps.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const canvasWheelOps = readFileSync(new URL('../../../packages/shared/src/editor/useEditorCanvasAndWheel.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(view.match(/const isQuickHitsoundActive = (.*);/)?.[1]).toBe("() => editModeRef.current === 'sound' && quickHitsoundEnabledRef.current");
    expect(view).toMatch(/useEditorCanvasAndWheel\(\{[\s\S]*?\n\s+isQuickHitsoundActive,/);
    expect(view).toMatch(/useHitsoundEditOps\(\{[\s\S]*?\n\s+isQuickHitsoundActive,/);
    expect(canvasWheelOps.match(/isQuickHitsoundEnabled: \(\) => isQuickHitsoundActive\(\)/g)).toHaveLength(2);
    expect(hitsoundOps.match(/if \(!isQuickHitsoundActive\(\)\) return;/g)).toHaveLength(2);
    expect(hitsoundOps.match(/const toggleQuickHitsound = \(\) => \{\s*(.*)/)?.[1]).toBe("if (editModeRef.current !== 'sound') return;");
    const switchMode = view.slice(view.indexOf('const setEditMode ='), view.indexOf('setEditModeState(mode)'));
    expect(switchMode).toContain('cancelPlayfieldGestureRef.current()');
    expect(switchMode).toContain('if (isQuickHitsoundActive()) auditioner.stopUrl();');
    expect(switchMode).not.toMatch(/saveFeaturePrefs|setFeaturePrefs|quickHitsoundEnabledRef/);
  });

  it('同一画布在物件编辑时右键删除，回到音效专注后右键恢复快速音效', () => {
    const onQuickHitsound = vi.fn();
    let enabled = false;
    const s = setup({ isQuickHitsoundEnabled: () => enabled, onQuickHitsound });
    s.placement.setEditMode('objects');
    s.rightClick(100, 100);
    expect(onQuickHitsound).not.toHaveBeenCalled();
    expect(s.bm.objects.map(o => o.id)).toEqual([s.ids.b]);

    s.placement.setEditMode('sound');
    enabled = true;
    s.rightClick(300, 200);
    expect(onQuickHitsound).toHaveBeenCalledExactlyOnceWith({ kind: 'part', hit: { objectId: s.ids.b, part: { kind: 'whole' } } });
    expect(s.bm.objects.map(o => o.id)).toEqual([s.ids.b]);
    s.interaction.dispose();
  });

  function setupQuick(enabled = true) {
    const gestures: QuickHitsoundGesture[] = [];
    const rects: BoxRect[] = [];
    const s = setup({
      isQuickHitsoundEnabled: () => enabled,
      onQuickHitsound: (g) => gestures.push(g),
      onBoxChange: (r) => rects.push(r),
    });
    return { ...s, gestures, rects };
  }

  it('右键单击物件 → 选中该物件（替换原选择）并报部位手势；不删除、不自己写历史', () => {
    const { bm, selection, history, rightClick, gestures, ids } = setupQuick();
    selection.select(ids.b);
    rightClick(100, 100);
    expect(gestures).toEqual([{ kind: 'part', hit: { objectId: ids.a, part: { kind: 'whole' } } }]);
    expect([...selection.ids]).toEqual([ids.a]);
    expect(bm.objects).toHaveLength(2);
    expect(history.canUndo).toBe(false);
  });

  it('右键单击空白 → 不报、选择不变', () => {
    const { selection, rightClick, gestures, ids } = setupQuick();
    selection.select(ids.b);
    rightClick(450, 350);
    expect(gestures).toEqual([]);
    expect([...selection.ids]).toEqual([ids.b]);
  });

  it('按住右键拖框 → 拖动中矩形带 quick 标记；松手选中框内物件并报手势、矩形清空', () => {
    const { selection, rdown, move, rup, gestures, rects, ids } = setupQuick();
    rdown(50, 50);
    move(350, 250);
    rup(350, 250);
    expect(gestures).toHaveLength(1);
    const g = gestures[0];
    expect(g.kind).toBe('box');
    expect(new Set(g.kind === 'box' ? g.objectIds : [])).toEqual(new Set([ids.a, ids.b]));
    expect(rects.some((r) => r?.quick === true)).toBe(true);
    expect(rects[rects.length - 1]).toBeNull();
    expect(new Set(selection.ids)).toEqual(new Set([ids.a, ids.b]));
  });

  it('从物件上按下右键拖框也算框选（右键没有拖动物件的语义）', () => {
    const { rdown, move, rup, gestures, ids } = setupQuick();
    rdown(90, 90); // 物件 a 圈内（圆心 100,100）
    move(350, 250);
    rup(350, 250);
    expect(gestures).toHaveLength(1);
    expect(gestures[0].kind === 'box' && new Set(gestures[0].objectIds)).toEqual(new Set([ids.a, ids.b]));
  });

  it('框里没物件 → 不报、选择不变', () => {
    const { selection, rdown, move, rup, gestures, ids } = setupQuick();
    selection.select(ids.a);
    rdown(400, 300);
    move(500, 380);
    rup(500, 380);
    expect(gestures).toEqual([]);
    expect([...selection.ids]).toEqual([ids.a]);
  });

  it('开关关闭 → 右键单击 / 拖框都不报、不画框、不改选择，浏览器菜单仍被阻止', () => {
    const { selection, rdown, move, rup, contextMenu, gestures, rects } = setupQuick(false);
    rdown(100, 100);
    rup(100, 100);
    expect(contextMenu(100, 100)).toHaveBeenCalled();
    rdown(50, 50);
    move(350, 250);
    rup(350, 250);
    expect(gestures).toEqual([]);
    expect(rects.every((r) => r === null)).toBe(true);
    expect(selection.ids.size).toBe(0);
  });

  it('右键之后左键框选照常', () => {
    const { selection, rightClick, down, move, up, ids } = setupQuick();
    rightClick(100, 100);
    down(50, 50);
    move(350, 250);
    up(350, 250);
    expect(new Set(selection.ids)).toEqual(new Set([ids.a, ids.b]));
  });
});

describe('拖动改位置手势已删除', () => {
  it('在物件上按下并拖动：不移动、不产生历史、选择不变', () => {
    const { bm, selection, history, down, move, up, ids } = setup();
    down(100, 100);
    move(250, 200); // 远超 4px 阈值
    up(250, 200);
    const a = bm.objects.find((o) => o.id === ids.a)!;
    expect(a.x).toBe(100);
    expect(a.y).toBe(100);
    expect(history.canUndo).toBe(false);
    expect([...selection.ids]).toEqual([ids.a]);
  });

  it('多选时拖动其中一件：整组都不动', () => {
    const { bm, selection, history, down, move, up, ids } = setup();
    selection.setRange([ids.a, ids.b]);
    down(100, 100);
    move(400, 300);
    up(400, 300);
    expect(bm.objects.find((o) => o.id === ids.a)).toMatchObject({ x: 100, y: 100 });
    expect(bm.objects.find((o) => o.id === ids.b)).toMatchObject({ x: 300, y: 200 });
    expect(history.canUndo).toBe(false);
  });
});

describe('放置工具转发', () => {
  it('非 select 工具：pointerdown 直接转发放置（坐标 = 鼠标原样）', () => {
    const { bm, clock, placement, down } = setup();
    clock.seek(2000); // 避开既有物件的 ±2ms 替换窗
    placement.setEditMode('objects');
    placement.setTool('circle');
    down(256, 192);
    expect(bm.objects).toHaveLength(3);
    const placed = bm.objects[2];
    expect(placed.kind).toBe('circle');
    expect(placed.x).toBeCloseTo(256);
    expect(placed.y).toBeCloseTo(192);
    expect(placed.time).toBe(2000); // snapTime(播放头 2000, divisor 4)
  });

  it('dispose 后事件不再响应', () => {
    const { selection, interaction, down, up } = setup();
    interaction.dispose();
    down(100, 100);
    up(100, 100);
    expect(selection.ids.size).toBe(0);
  });
});

// ---- 部位级命中（Playfield 直点部位编辑）：点击滑条头/折返/尾/身子 →
// 选中该滑条（物件级）+ onPartHit 回调部位与「点前是否已整选」标记（wasSoleSelected，
// 2026-10-07 起：首次点 = 整滑条不聚焦，再点 = 聚焦部位）；circle/spinner → whole；空白 → 清除选择。----

describe('部位级点选（滑条头/折返/尾/身子）', () => {
  function setupSlider() {
    const data = createEmptyBeatmapData();
    data.timingPoints = [row(0, 500)];
    const bm = new EditorBeatmap(data);
    const s = createSlider({
      id: 's1',
      x: 100,
      y: 100,
      time: 1000,
      spanCount: 3,
      curvePoints: [
        { x: 100, y: 100, type: 'L' },
        { x: 300, y: 100 },
      ],
      pixelLength: 200,
    });
    bm.addObject(s);
    const derived = new EditorDerivedState(bm);
    const selection = new EditorSelection(bm);
    const history = new EditorHistory(bm);
    const clock = new EditorClock();
    clock.seek(1000);
    const placement = new PlacementController({
      beatmap: bm,
      history,
      getDivisor: () => 4,
      getPlayheadTime: () => clock.currentTime,
      getSliderMultiplier: () => bm.data.difficulty.sliderMultiplier,
    });
    const fake = fakeCanvas();
    const hits: { objectId: string; part: unknown }[] = [];
    const soles: boolean[] = [];
    const interaction = attachPlayfieldInteraction(fake.canvas, {
      derived,
      selection,
      clock,
      placement,
      onPartHit: (hit, wasSoleSelected) => {
        hits.push(hit);
        soles.push(wasSoleSelected);
      },
    });
    const down = (x: number, y: number, mods: { ctrl?: boolean } = {}) =>
      fake.fire('pointerdown', { button: 0, pointerId: 1, ...css(x, y), ctrlKey: mods.ctrl ?? false, metaKey: false });
    const up = (x: number, y: number) => fake.fire('pointerup', { pointerId: 1, ...css(x, y) });
    return { selection, interaction, down, up, hits, soles, id: s.id };
  }

  it('点头 → 选中滑条 + part=head；点折返 → repeat 1；点身子中段 → body', () => {
    const { selection, down, up, hits, id } = setupSlider();
    down(100, 100); // 头（折返2 重合，头优先）
    up(100, 100);
    expect([...selection.ids]).toEqual([id]);
    expect(hits).toEqual([{ objectId: id, part: { kind: 'head' } }]);

    down(300, 100); // 折返1（尾重合，折返优先）
    up(300, 100);
    expect(hits[1]).toEqual({ objectId: id, part: { kind: 'repeat', index: 1 } });

    down(200, 100); // 身子中段
    up(200, 100);
    expect(hits[2]).toEqual({ objectId: id, part: { kind: 'body' } });
    // 全程选择保持该滑条。
    expect([...selection.ids]).toEqual([id]);
  });

  it('wasSoleSelected 标记：首次点 = false（整滑条），已整选后再点 = true（聚焦部位）', () => {
    const { down, up, soles } = setupSlider();
    down(100, 100);
    up(100, 100);
    down(300, 100);
    up(300, 100);
    down(200, 100);
    up(200, 100);
    expect(soles).toEqual([false, true, true]);
  });

  it('整选后 Ctrl+点 = 取消选中：wasSoleSelected 按点前状态报 true（调用方按选择落空收敛）', () => {
    const { selection, down, up, soles } = setupSlider();
    down(100, 100);
    up(100, 100);
    down(300, 100, { ctrl: true });
    up(300, 100);
    expect(selection.ids.size).toBe(0);
    expect(soles).toEqual([false, true]);
  });

  it('点空白 → 清除选择且不再发部位回调', () => {
    const { selection, down, up, hits } = setupSlider();
    down(100, 100);
    up(100, 100);
    expect(selection.ids.size).toBe(1);
    down(450, 350);
    up(450, 350);
    expect(selection.ids.size).toBe(0);
    expect(hits).toHaveLength(1); // 空白不触发部位回调
  });

  it('Ctrl+点部位 → 加选/取消语义不变，部位回调照常（聚焦收敛由调用方决定）', () => {
    const { selection, down, up, hits, id } = setupSlider();
    down(100, 100);
    up(100, 100);
    down(300, 100, { ctrl: true }); // Ctrl+点折返 = 取消选中该滑条
    up(300, 100);
    expect(selection.ids.size).toBe(0);
    expect(hits[1]).toEqual({ objectId: id, part: { kind: 'repeat', index: 1 } });
  });
});

describe('拖框指针捕获丢失兜底（2026-10-12）', () => {
  it('拖框中 buttons=0（窗口外松手）→ onPointerMove 兜底结束拖框，发出 null 且 box 清空', () => {
    const boxRects: ({ x0: number; y0: number; x1: number; y1: number; quick?: boolean } | null)[] = [];
    const { fire, down, move } = setup({ onBoxChange: (r) => boxRects.push(r) });
    down(50, 50);
    move(150, 150); // 超阈值，开始框选
    expect(boxRects.some((r) => r !== null)).toBe(true);
    // 模拟 buttons=0（拖到浏览器外松手）：pointermove 仍到达，但 buttons 已是 0
    fire('pointermove', { pointerId: 1, buttons: 0, ...css(200, 200) });
    // onBoxChange 应收到 null（框选已结束）
    expect(boxRects[boxRects.length - 1]).toBeNull();
  });
});
