import { describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type Slider } from '@/editor/beatmap/types';
import { EditorClock } from '@/editor/core/editorClock';
import { EditorSelection } from '@/editor/core/selection';
import { EditorHistory } from '@/editor/history/history';
import { PlacementController } from '@/editor/input/tools';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { computeSliderPath, positionAt } from '@/editor/objects/sliderPath';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { attachPlayfieldInteraction } from '@/editor/playfield/interaction';
import { applyGeometryPreview, editedSliderGeometry, insertSliderAnchor, moveSliderAnchorGeometry, resizeSliderSpanArrays, SetSliderSpanStateCommand, snapshotSliderSpans, type GeometryPreview } from '@/editor/playfield/geometryEditing';
import { decodeSliderAnchors } from '@/editor/input/sliderConstruction';

function setup(gridEnabled = false, mode: 'gameplay' | 'editor' = 'editor') {
  const data = createEmptyBeatmapData();
  data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }];
  const beatmap = new EditorBeatmap(data);
  const circle = createCircle({ x: 70, y: 260, time: 1000 });
  const slider = createSlider({
    x: 100, y: 100, time: 1000, pixelLength: 240,
    curvePoints: [{ x: 100, y: 100, type: 'B' }, { x: 180, y: 180 }, { x: 280, y: 100 }],
  });
  slider.hitSound.clap = true;
  slider.hitSample.customIndex = 5;
  beatmap.addObject(circle);
  beatmap.addObject(slider);
  const clock = new EditorClock();
  clock.seek(1000);
  const selection = new EditorSelection(beatmap);
  const history = new EditorHistory(beatmap);
  const derived = new EditorDerivedState(beatmap);
  const placement = new PlacementController({ beatmap, history, getDivisor: () => 4, getPlayheadTime: () => clock.currentTime, getSliderMultiplier: () => 1.4 });
  placement.setEditMode('objects');
  let preview: GeometryPreview | null = null;
  let quick = false;
  let blocked = false;
  const quickGesture = vi.fn();
  const partHit = vi.fn();
  const handlers = new Map<string, Set<(event: unknown) => void>>();
  const windowHandlers = new Map<string, Set<(event: unknown) => void>>();
  const target = (map: typeof handlers) => ({
    addEventListener(type: string, handler: (event: unknown) => void) { if (!map.has(type)) map.set(type, new Set()); map.get(type)!.add(handler); },
    removeEventListener(type: string, handler: (event: unknown) => void) { map.get(type)?.delete(handler); },
  });
  const canvas = {
    ...target(handlers), ownerDocument: { defaultView: target(windowHandlers) },
    setPointerCapture() {}, releasePointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 512, height: 384 }),
  } as unknown as HTMLCanvasElement;
  const interaction = attachPlayfieldInteraction(canvas, {
    derived, selection, clock, placement, history,
    getRenderMode: () => mode,
    getPositionGrid: () => ({ enabled: gridEnabled, spacing: 16 }),
    onGeometryPreview: (value) => { preview = value; },
    isQuickHitsoundEnabled: () => quick,
    isInputBlocked: () => blocked,
    onQuickHitsound: quickGesture,
    onPartHit: partHit,
  });
  const fire = (type: string, x = 0, y = 0, extra: object = {}) => {
    const event = { type, pointerId: 1, button: 0, buttons: 1, clientX: x * .92 + 20.48, clientY: y * .92 + 15.36, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...extra };
    handlers.get(type)?.forEach((handler) => handler(event));
    return event;
  };
  const right = (x: number, y: number, extra: object = {}) => {
    fire('pointerdown', x, y, { button: 2, ...extra });
    fire('pointerup', x, y, { button: 2, buttons: 0 });
    fire('contextmenu', x, y);
  };
  const windowEvent = (type: string, extra: object = {}) => windowHandlers.get(type)?.forEach((handler) => handler({ type, ...extra }));
  return { beatmap, circle, slider, clock, selection, history, derived, placement, interaction, fire, right, partHit, quickGesture, windowEvent,
    get preview() { return preview; }, set quick(value: boolean) { quick = value; }, set blocked(value: boolean) { blocked = value; } };
}

describe('消失后的蓝虚线选中环', () => {
  it('滚出可见窗保留选区，单击消失的圆圈按空白清空选区', () => {
    const s = setup();
    s.selection.setRange([s.circle.id, s.slider.id]);
    s.clock.seek(5000);
    expect(s.derived.visibleAt(5000, 'editor')).toHaveLength(0);
    expect(s.selection.ids).toEqual(new Set([s.circle.id, s.slider.id]));
    s.fire('pointerdown', 96, 260);
    s.fire('pointerup', 96, 260);
    expect(s.selection.size).toBe(0);
    expect(s.partHit).not.toHaveBeenCalled();
    expect(s.history.canUndo).toBe(false);
  });

  it.each([[70, 260], [100, 100]])('消失的选中环 (%i, %i) 让位给重叠的可见物件', (x, y) => {
    const s = setup();
    const visible = createCircle({ x, y, time: 5000 });
    s.beatmap.addObject(visible);
    s.selection.select(x === 70 ? s.circle.id : s.slider.id);
    s.clock.seek(5000);
    s.fire('pointerdown', x, y);
    s.fire('pointermove', x + 40, y + 30);
    expect([...s.selection.ids]).toEqual([visible.id]);
    expect(s.preview?.objects).toMatchObject([{ id: visible.id, x: x + 40, y: y + 30 }]);
    s.fire('pointerup', x + 40, y + 30);
    expect(visible).toMatchObject({ x: x + 40, y: y + 30 });
    expect(s.circle).toMatchObject({ x: 70, y: 260 });
    expect(s.slider).toMatchObject({ x: 100, y: 100 });
    s.history.undo();
    expect(visible).toMatchObject({ x, y });
    expect(s.history.canUndo).toBe(false);
  });

  it.each([[96, 260], [100, 100], [280, 100]])('从消失的环 (%i, %i) 拖动只框选可见物件', (x, y) => {
    const s = setup();
    s.beatmap.setSliderGeometry(s.slider.id, [{ x: 100, y: 100, type: 'L' }, { x: 280, y: 100 }], 180);
    const visible = createCircle({ x: x + 60, y: y + 50, time: 5000 });
    s.beatmap.addObject(visible);
    s.selection.select(y === 260 ? s.circle.id : s.slider.id);
    s.clock.seek(5000);
    s.fire('pointerdown', x, y);
    s.fire('pointermove', x + 80, y + 70);
    expect(s.preview).toBeNull();
    s.fire('pointerup', x + 80, y + 70);
    expect([...s.selection.ids]).toEqual([visible.id]);
    expect(s.partHit).not.toHaveBeenCalled();
    expect(s.history.canUndo).toBe(false);
  });

  it.each(['拖动', '右键删除', 'Ctrl 切红', 'Ctrl 插入'])('消失滑条禁止锚点操作 %s', action => {
    const s = setup();
    const before = structuredClone(s.slider);
    s.selection.select(s.slider.id);
    s.clock.seek(5000);
    if (action === '右键删除') s.right(180, 180);
    else {
      const x = action === 'Ctrl 插入' ? 220 : 180;
      const ctrlKey = action !== '拖动';
      s.fire('pointerdown', x, 180, { ctrlKey });
      if (!ctrlKey) s.fire('pointermove', 220, 210);
      expect(s.preview).toBeNull();
      s.fire('pointerup', ctrlKey ? x : 220, ctrlKey ? 180 : 210, { ctrlKey });
    }
    expect(s.beatmap.getObject(s.slider.id)).toEqual(before);
    expect(s.history.canUndo).toBe(false);
  });

  function boxAt(s: ReturnType<typeof setup>, x: number, y: number) {
    s.fire('pointerdown', x - 10, y - 80);
    s.fire('pointermove', x + 10, y + 10);
    s.fire('pointerup', x + 10, y + 10);
    return [...s.selection.ids];
  }

  function boundaryScene(mode: 'gameplay' | 'editor') {
    const s = setup(false, mode);
    s.beatmap.setSliderGeometry(s.slider.id, [{ x: 100, y: 100, type: 'L' }, { x: 170, y: 100 }, { x: 240, y: 100 }], 140);
    const spinner = createSpinner({ time: 3000, endTime: 4000 });
    s.beatmap.addObject(spinner);
    return { s, spinner };
  }

  it.each(['circle', 'slider', 'spinner'] as const)('gameplay 框选 %s 在结束后 240ms 失效', kind => {
    const { s } = boundaryScene('gameplay');
    const d = s.derived.objects.find(item => item.object.kind === kind)!;
    s.clock.seek(d.endTime + 239);
    expect(boxAt(s, d.object.x, d.object.y)).toEqual([d.object.id]);
    s.clock.seek(d.endTime + 240);
    expect(boxAt(s, d.object.x, d.object.y)).toEqual([]);
  });

  it.each([240, 699])('editor 结束后 %ims 框选仅命中仍可见的尾节点', dt => {
    const { s } = boundaryScene('editor');
    s.clock.seek(1500 + 239);
    expect(boxAt(s, 170, 100)).toEqual([s.slider.id]);
    s.clock.seek(1500 + dt);
    expect(boxAt(s, 170, 100)).toEqual([]);
    expect(boxAt(s, 100, 100)).toEqual([]);
    expect(boxAt(s, 240, 100)).toEqual([s.slider.id]);
    s.clock.seek(1500 + 700);
    expect(boxAt(s, 240, 100)).toEqual([]);
  });

  it.each(['gameplay', 'editor'] as const)('%s 右键删除和 quick-hitsound 均跳过已消失物件', mode => {
    const { s, spinner } = boundaryScene(mode);
    const fade = mode === 'gameplay' ? 240 : 700;
    for (const [end, x, y, ms] of [[1000, 70, 260, fade], [1500, 240, 100, fade], [spinner.endTime, 256, 192, 240]]) {
      s.quick = true;
      s.clock.seek(end + ms - 1);
      s.right(x, y);
      expect(s.quickGesture).toHaveBeenCalledTimes(1);
      s.quickGesture.mockClear();
      s.clock.seek(end + ms);
      s.right(x, y);
      expect(s.quickGesture).not.toHaveBeenCalled();
      s.quick = false;
      s.right(x, y);
      expect(s.beatmap.objects).toHaveLength(3);
      expect(s.history.canUndo).toBe(false);
    }
  });

  it('音效专注模式单击消失选中环按空白清空选择', () => {
    const s = setup();
    s.placement.setEditMode('sound');
    s.selection.select(s.circle.id);
    s.clock.seek(5000);
    s.fire('pointerdown', 96, 260);
    s.fire('pointerup', 96, 260);
    expect(s.selection.size).toBe(0);
    expect(s.partHit).not.toHaveBeenCalled();
    expect(s.preview).toBeNull();
    expect(s.history.canUndo).toBe(false);
  });
});

describe('位置网格手势', () => {
  it('按抓取物件对齐网格，保留抓取偏移与多选相对位置，松手一步撤销', () => {
    const s = setup(true);
    s.selection.setRange([s.slider.id, s.circle.id]);
    s.fire('pointerdown', 80, 270);
    s.fire('pointermove', 121, 301);
    expect(s.preview?.objects.find(o => o.id === s.circle.id)).toMatchObject({ x: 112, y: 288 });
    expect(s.preview?.objects.find(o => o.id === s.slider.id)).toMatchObject({ x: 142, y: 128, pixelLength: 240 });
    expect(s.circle).toMatchObject({ x: 70, y: 260 });
    s.fire('pointerup', 121, 301);
    expect(s.circle).toMatchObject({ x: 112, y: 288, time: 1000 });
    s.history.undo();
    expect(s.circle).toMatchObject({ x: 70, y: 260 });
    expect(s.history.canUndo).toBe(false);
  });
  it('物件吸附优先于网格，不把非网格物件强制移到交点', () => {
    const s = setup(true);
    s.beatmap.addObject(createCircle({ x: 301, y: 251, time: 1100 }));
    s.fire('pointerdown', 70, 260);
    s.fire('pointermove', 302, 252);
    expect(s.preview?.objects[0]).toMatchObject({ x: 301, y: 251 });
    s.fire('pointercancel', 302, 252);
    expect(s.history.canUndo).toBe(false);
  });
  it('锚点移动对齐网格；取消不提交；音效专注不改变几何', () => {
    const s = setup(true);
    s.selection.select(s.slider.id);
    s.fire('pointerdown', 180, 180);
    s.fire('pointermove', 213, 229);
    expect((s.preview?.objects[0] as Slider).curvePoints[1]).toMatchObject({ x: 208, y: 224 });
    s.fire('pointercancel', 213, 229);
    expect(s.slider.curvePoints[1]).toMatchObject({ x: 180, y: 180 });
    s.placement.setEditMode('sound');
    s.fire('pointerdown', 70, 260);
    s.fire('pointermove', 121, 301);
    s.fire('pointerup', 121, 301);
    expect(s.circle).toMatchObject({ x: 70, y: 260 });
    expect(s.history.canUndo).toBe(false);
  });
  it('Ctrl插入锚点对齐网格', () => {
    const s = setup(true);
    s.selection.select(s.slider.id);
    s.fire('pointerdown', 213, 229, { ctrlKey: true });
    expect(s.slider.curvePoints).toContainEqual(expect.objectContaining({ x: 208, y: 224 }));
    s.history.undo();
    expect(s.slider.curvePoints).toHaveLength(3);
  });
});

describe('物件模式手势与音效专注隔离', () => {
  it('拖动靠近可见圆心时吸附准确坐标，保留抓取偏移及音效，松手一步撤销', () => {
    const s = setup();
    const target = createCircle({ x: 300.25, y: 250.75, time: 1100 });
    s.beatmap.addObject(target);
    s.selection.select(s.circle.id);
    s.fire('pointerdown', 80, 270); // 从圆心外10px抓取，不把指针直接当物件中心。
    s.fire('pointermove', 312, 262);
    expect(s.preview?.objects[0]).toMatchObject({ x: target.x, y: target.y });
    expect(s.circle).toMatchObject({ x: 70, y: 260 });
    expect(s.history.canUndo).toBe(false);
    s.fire('pointerup', 312, 262);
    expect(s.circle).toMatchObject({ x: target.x, y: target.y, time: 1000 });
    expect(s.circle.hitSound).toEqual({ whistle: false, finish: false, clap: false });
    s.history.undo();
    expect(s.circle).toMatchObject({ x: 70, y: 260 });
    expect(s.history.canUndo).toBe(false);
    s.history.redo();
    expect(s.circle).toMatchObject({ x: target.x, y: target.y });
  });

  it('多选中非抓取物件也能吸附，整组平移且滑条形状与长度不变', () => {
    const s = setup();
    const target = createCircle({ x: 280, y: 200, time: 1100 });
    s.beatmap.addObject(target);
    s.selection.setRange([s.slider.id, s.circle.id]);
    s.fire('pointerdown', 70, 260);
    s.fire('pointermove', 248, 362); // delta178,102：第二个选中物件的头接近目标。
    expect(s.preview?.objects.find(o => o.id === s.circle.id)).toMatchObject({ x: 250, y: 360 });
    const previewSlider = s.preview?.objects.find(o => o.id === s.slider.id) as Slider;
    expect(previewSlider).toMatchObject({ x: 280, y: 200, pixelLength: 240 });
    expect(previewSlider.curvePoints).toEqual(s.slider.curvePoints.map(p => ({ ...p, x: p.x + 180, y: p.y + 100 })));
    s.fire('pointerup', 248, 362);
    expect(s.slider).toMatchObject({ x: 280, y: 200, pixelLength: 240 });
    expect(s.slider.hitSound.clap).toBe(true);
    expect(s.slider.hitSample.customIndex).toBe(5);
    s.history.undo();
    expect(s.circle).toMatchObject({ x: 70, y: 260 });
    expect(s.slider).toMatchObject({ x: 100, y: 100, pixelLength: 240 });
    expect(s.history.canUndo).toBe(false);
  });

  it('离开吸附半径立即恢复自由拖动；未显示的物件不参与吸附', () => {
    const s = setup();
    const target = createCircle({ x: 300, y: 250, time: 1100 });
    s.beatmap.addObject(target);
    s.beatmap.addObject(createCircle({ x: 325, y: 280, time: 9000 }));
    s.fire('pointerdown', 70, 260);
    s.fire('pointermove', 302, 252);
    expect(s.preview?.objects[0]).toMatchObject({ x: 300, y: 250 });
    s.fire('pointermove', 327, 282);
    expect(s.preview?.objects[0]).toMatchObject({ x: 327, y: 282 });
    s.fire('pointercancel', 327, 282);
    s.fire('pointerup', 327, 282);
    expect(s.circle).toMatchObject({ x: 70, y: 260 });
    expect(s.history.canUndo).toBe(false);
  });

  it('拖动仅预览，松手一次提交，可撤销重做；音效字段保持', () => {
    const s = setup();
    s.selection.setRange([s.circle.id, s.slider.id]);
    s.fire('pointerdown', 70, 260);
    s.fire('pointermove', 100, 290);
    expect(s.circle).toMatchObject({ x: 70, y: 260 });
    expect(s.slider.curvePoints[0]).toMatchObject({ x: 100, y: 100 });
    expect(s.history.dirty).toBe(false);
    expect(s.preview?.objects[0]).toMatchObject({ x: 100, y: 290 });
    s.fire('pointerup', 100, 290);
    expect(s.circle).toMatchObject({ x: 100, y: 290 });
    expect(s.slider.curvePoints[0]).toMatchObject({ x: 130, y: 130 });
    expect(s.slider.pixelLength).toBe(240); // whole-object translation keeps the existing beat duration
    expect(s.partHit).not.toHaveBeenCalled();
    expect(s.preview).toBeNull();
    s.history.undo();
    expect(s.circle).toMatchObject({ x: 70, y: 260 });
    expect(s.history.canUndo).toBe(false);
    s.history.redo();
    expect(s.slider.hitSound.clap).toBe(true);
    expect(s.slider.hitSample.customIndex).toBe(5);
  });

  it('未超阈值仍然是音效部位点选，没有几何历史', () => {
    const s = setup();
    s.fire('pointerdown', 100, 100);
    s.fire('pointermove', 101, 101);
    s.fire('pointerup', 101, 101);
    expect(s.partHit).toHaveBeenCalledWith({ objectId: s.slider.id, part: { kind: 'head' } }, false);
    expect(s.history.canUndo).toBe(false);
  });

  it('音效模式禁止拖动、Ctrl加锚点与右键删除', () => {
    const s = setup();
    s.placement.setEditMode('sound');
    s.selection.select(s.slider.id);
    const before = structuredClone(s.beatmap.data.hitObjects);
    s.fire('pointerdown', 100, 100);
    s.fire('pointermove', 200, 200);
    s.fire('pointerup', 200, 200);
    s.right(70, 260);
    s.fire('pointerdown', 400, 300, { ctrlKey: true });
    s.fire('pointerup', 400, 300, { ctrlKey: true });
    expect(s.beatmap.objects).toEqual(before);
    expect(s.history.canUndo).toBe(false);
    expect(s.preview).toBeNull();
  });

  it('物件模式右键删除物件，quick打开后只发音效手势', () => {
    const s = setup();
    s.quick = true;
    s.right(70, 260);
    expect(s.quickGesture).toHaveBeenCalledTimes(1);
    expect(s.beatmap.objects).toHaveLength(2);
    s.quick = false;
    s.right(70, 260);
    expect(s.beatmap.getObject(s.circle.id)).toBeUndefined();
    s.history.undo();
    expect(s.beatmap.getObject(s.circle.id)).toBeDefined();
  });

  it('多选后点击其中已选物件未拖动松手 → 收窄为单选（拖动仍整组平移）', () => {
    const s = setup();
    s.selection.setRange([s.circle.id, s.slider.id]);
    s.fire('pointerdown', 70, 260);
    // 按下阶段保留多选以支持整组拖动
    expect(s.selection.size).toBe(2);
    s.fire('pointerup', 70, 260);
    expect([...s.selection.ids]).toEqual([s.circle.id]);
    expect(s.history.canUndo).toBe(false);
  });

  it('放置工具下右键空白：圆圈/滑条切换 New Combo，转盘切回选择工具；右键物件仍删除', () => {
    const s = setup();
    s.placement.setTool('circle');
    expect(s.placement.pendingNewCombo).toBe(false);
    s.right(450, 350);
    expect(s.placement.pendingNewCombo).toBe(true);
    s.right(450, 350);
    expect(s.placement.pendingNewCombo).toBe(false);

    s.placement.setTool('slider');
    s.right(450, 350);
    expect(s.placement.pendingNewCombo).toBe(true);

    s.placement.setTool('spinner');
    s.right(450, 350);
    expect(s.placement.activeTool).toBe('select');

    s.placement.setTool('circle');
    s.right(70, 260);
    expect(s.beatmap.getObject(s.circle.id)).toBeUndefined();
  });

  it.each([{ ctrlKey: true }, { altKey: true }, { shiftKey: true }, { ctrlKey: true, altKey: true, shiftKey: true }])('拉滑条右键优先于quick和修饰键 %j', (mods) => {
    const s = setup();
    s.quick = true;
    s.clock.seek(2000);
    s.placement.setTool('slider');
    s.fire('pointerdown', 100, 100);
    s.fire('pointerdown', 180, 180);
    expect(s.beatmap.objects).toHaveLength(2);
    s.right(280, 100, mods);
    expect(s.placement.isPlacing).toBe(false);
    expect(s.beatmap.objects).toHaveLength(3);
    expect(s.quickGesture).not.toHaveBeenCalled();
    s.history.undo();
    expect(s.beatmap.objects).toHaveLength(2);
    expect(s.history.canUndo).toBe(false);
  });

  it.each(['pointercancel', 'lostpointercapture', 'blur', 'Escape', 'mode', 'tool', 'replace', 'block'])('%s 取消拖动预览，不改模型', (reason) => {
    const s = setup();
    s.fire('pointerdown', 70, 260);
    s.fire('pointermove', 110, 280);
    expect(s.preview).not.toBeNull();
    if (reason === 'blur') s.windowEvent('blur');
    else if (reason === 'Escape') s.windowEvent('keydown', { key: 'Escape' });
    else if (reason === 'mode') s.placement.setEditMode('sound');
    else if (reason === 'tool') s.placement.setTool('circle');
    else if (reason === 'replace') s.beatmap.replaceData(structuredClone(s.beatmap.data));
    else if (reason === 'block') { s.blocked = true; s.fire('pointermove', 120, 290); }
    else s.fire(reason, 110, 280);
    s.fire('pointerup', 110, 280);
    expect(s.circle).toMatchObject({ x: 70, y: 260 });
    expect(s.preview).toBeNull();
    expect(s.history.canUndo).toBe(false);
  });

  it('按住左键后再按右键的 chorded pointermove 也先完成滑条且不重复触发quick', () => {
    const s = setup();
    s.quick = true;
    s.clock.seek(2000);
    s.placement.setTool('slider');
    s.fire('pointerdown', 100, 100);
    s.fire('pointermove', 280, 100, { button: 2, buttons: 3, ctrlKey: true, altKey: true });
    expect(s.placement.isPlacing).toBe(false);
    expect(s.beatmap.objects).toHaveLength(3);
    s.fire('contextmenu', 280, 100);
    s.fire('pointerup', 280, 100, { button: 2, buttons: 0 });
    expect(s.quickGesture).not.toHaveBeenCalled();
    s.history.undo();
    expect(s.beatmap.objects).toHaveLength(2);
  });
});

describe('两点滑条插入第三个普通锚点', () => {
  function insertThird(type: 'L' | 'B' | 'P' | 'C', redundant = false) {
    const s = setup();
    s.beatmap.setSliderGeometry(s.slider.id, [
      { x: 100, y: 100, type },
      { x: 280, y: 100, ...(redundant ? { type } : {}) },
    ], 180);
    s.selection.select(s.slider.id);
    s.fire('pointerdown', 190, 100, { ctrlKey: true });
    s.fire('pointerup', 190, 100, { ctrlKey: true });
    expect(s.slider.curvePoints).toEqual([{ x: 100, y: 100, type: 'P' }, { x: 190, y: 100 }, { x: 280, y: 100 }]);
    return s;
  }

  it('L 共线插点后拖弯保持 P，圆弧经过中间锚点', () => {
    const s = insertThird('L');
    s.fire('pointerdown', 190, 100);
    s.fire('pointermove', 190, 190);
    s.fire('pointerup', 190, 190);
    expect(s.slider.curvePoints[0].type).toBe('P');
    expect(s.slider.curvePoints[1]).toEqual({ x: 190, y: 190 });
    const path = s.derived.objects.find(d => d.object.id === s.slider.id)!.path!.path;
    expect(Math.max(...path.map(p => p.y))).toBeCloseTo(190, 0);
  });

  it.each(['B', 'P', 'C'] as const)('%s 两点共线插点转 P', type => {
    insertThird(type);
  });

  it('第二点带冗余类型仍转为单段 P', () => {
    insertThird('L', true);
  });

  it('两点 L 线段外共线插点保持 L 以对齐 v128 与 v14 导出，偏离直线 1px 或线段内仍转 P', () => {
    const overshoot = setup();
    overshoot.beatmap.setSliderGeometry(overshoot.slider.id, [
      { x: 100, y: 100, type: 'L' },
      { x: 200, y: 100 },
    ], 100);
    overshoot.selection.select(overshoot.slider.id);
    overshoot.fire('pointerdown', 400, 100, { ctrlKey: true });
    expect(overshoot.slider.curvePoints[0].type).toBe('L');
    const v128 = computeSliderPath(overshoot.slider.curvePoints, { expectedDistance: overshoot.slider.pixelLength, formatVersion: 128 });
    const v14 = computeSliderPath(overshoot.slider.curvePoints, { expectedDistance: overshoot.slider.pixelLength, formatVersion: 14 });
    expect(v128.distance).toBeCloseTo(v14.distance, 6);
    expect(positionAt(v128, 1)).toEqual(positionAt(v14, 1));

    const offLine = setup();
    offLine.beatmap.setSliderGeometry(offLine.slider.id, [
      { x: 100, y: 100, type: 'L' },
      { x: 200, y: 100 },
    ], 100);
    offLine.selection.select(offLine.slider.id);
    offLine.fire('pointerdown', 400, 101, { ctrlKey: true });
    expect(offLine.slider.curvePoints[0].type).toBe('P');

    const inside = setup();
    inside.beatmap.setSliderGeometry(inside.slider.id, [
      { x: 100, y: 100, type: 'L' },
      { x: 200, y: 100 },
    ], 100);
    inside.selection.select(inside.slider.id);
    inside.fire('pointerdown', 150, 100, { ctrlKey: true });
    expect(inside.slider.curvePoints[0].type).toBe('P');
  });

  it('已有三点 B 拖动保留 B，删回两点后再插点转 P', () => {
    const s = setup();
    s.selection.select(s.slider.id);
    s.fire('pointerdown', 180, 180);
    s.fire('pointermove', 190, 190);
    s.fire('pointerup', 190, 190);
    expect(s.slider.curvePoints[0].type).toBe('B');
    expect(s.slider.curvePoints[1]).toEqual({ x: 190, y: 190 });
    s.right(190, 190);
    expect(s.slider.curvePoints).toHaveLength(2);
    expect(s.slider.curvePoints[0].type).toBe('B');
    s.fire('pointerdown', 190, 100, { ctrlKey: true });
    expect(s.slider.curvePoints).toHaveLength(3);
    expect(s.slider.curvePoints[0].type).toBe('P');
  });

  it.each([true, false])('三点 P 切红或再插点转 B，切红=%s', red => {
    const s = insertThird('P');
    s.fire('pointerdown', red ? 190 : 230, 100, { ctrlKey: true });
    expect(s.slider.curvePoints[0].type).toBe('B');
    const anchors = decodeSliderAnchors(s.slider.curvePoints);
    expect(anchors).toHaveLength(red ? 3 : 4);
    expect(!!anchors[1].red).toBe(red);
  });

  it('三点 P 删除中间锚点回到 L', () => {
    const s = insertThird('P');
    s.right(190, 100);
    expect(s.slider.curvePoints).toEqual([{ x: 100, y: 100, type: 'L' }, { x: 280, y: 100 }]);
  });
});

describe('滑条控制点与红锚点', () => {
  it.each(['切红', '拖动', '删除', '添加'])('%s锚点时按原滑条的折返段数吸附', action => {
    const s = setup();
    s.slider.spanCount = 3;
    s.selection.select(s.slider.id);
    const snap = vi.spyOn(s.placement, 'snapSliderLength');
    if (action === '删除') s.right(180, 180);
    else if (action === '拖动') {
      s.fire('pointerdown', 180, 180);
      s.fire('pointermove', 200, 220);
      s.fire('pointerup', 200, 220);
    } else if (action === '切红') s.fire('pointerdown', 180, 180, { ctrlKey: true });
    else s.fire('pointerdown', 200, 250, { ctrlKey: true });
    expect(snap).toHaveBeenCalledWith(expect.any(Number), 1000, { spanCount: 3 });
  });

  it('拖动滑条锚点接近其它物件时准确吸附，拍长规则与单步撤销保持', () => {
    const s = setup();
    s.selection.select(s.slider.id);
    s.fire('pointerdown', 180, 180);
    s.fire('pointermove', 73, 262);
    expect((s.preview?.objects[0] as Slider).curvePoints[1]).toEqual({ x: 70, y: 260 });
    s.fire('pointerup', 73, 262);
    expect(s.slider.curvePoints[1]).toEqual({ x: 70, y: 260 });
    expect(s.slider.pixelLength! / 35).toBeCloseTo(Math.round(s.slider.pixelLength! / 35));
    s.history.undo();
    expect(s.slider.curvePoints[1]).toEqual({ x: 180, y: 180 });
    expect(s.slider.pixelLength).toBe(240);
    expect(s.history.canUndo).toBe(false);
  });

  it('Ctrl切红后重复坐标编码，拖红点同时移动两份坐标并重吸附长度，音效不变', () => {
    const s = setup();
    s.selection.select(s.slider.id);
    s.fire('pointerdown', 180, 180, { ctrlKey: true });
    expect(s.slider.curvePoints).toHaveLength(4);
    expect(decodeSliderAnchors(s.slider.curvePoints)[1].red).toBe(true);
    expect(s.slider.pixelLength).toBeCloseTo(210, 12);
    s.fire('pointerdown', 180, 180);
    s.fire('pointermove', 200, 220);
    const preview = applyGeometryPreview(s.derived, s.preview).find((item) => item.object.id === s.slider.id)!;
    expect((preview.object as Slider).curvePoints.slice(1, 3)).toEqual([{ x: 200, y: 220 }, { x: 200, y: 220 }]);
    expect(s.slider.curvePoints[1]).toMatchObject({ x: 180, y: 180 });
    s.fire('pointerup', 200, 220);
    expect(s.slider.pixelLength).toBe(280);
    expect(s.slider.hitSample.customIndex).toBe(5);
    s.history.undo();
    expect(s.slider.curvePoints[1]).toMatchObject({ x: 180, y: 180 });
    expect(s.slider.pixelLength).toBeCloseTo(210, 12);
    s.history.undo();
    expect(s.slider.curvePoints).toHaveLength(3);
    expect(s.slider.pixelLength).toBe(240);
  });

  it('右击选中锚点删锚点，quick开启不删除；两点滑条则删除整条并可撤销', () => {
    const s = setup();
    s.selection.select(s.slider.id);
    s.quick = true;
    s.right(180, 180);
    expect(s.slider.curvePoints).toHaveLength(3);
    s.quick = false;
    s.right(180, 180);
    expect(s.slider.curvePoints).toHaveLength(2);
    expect(s.slider.pixelLength).toBeCloseTo(175, 12);
    s.right(100, 100);
    expect(s.beatmap.getObject(s.slider.id)).toBeUndefined();
    expect(s.beatmap.objects).toHaveLength(1);
    s.history.undo();
    expect(s.beatmap.objects).toHaveLength(2);
    expect((s.beatmap.getObject(s.slider.id) as Slider).curvePoints).toHaveLength(2);
    s.history.undo();
    expect((s.beatmap.getObject(s.slider.id) as Slider).curvePoints).toHaveLength(3);
    expect((s.beatmap.getObject(s.slider.id) as Slider).pixelLength).toBe(240);
  });

  it('Ctrl空白插锚点；拖头同步object与curve坐标', () => {
    const s = setup();
    s.selection.select(s.slider.id);
    s.fire('pointerdown', 200, 250, { ctrlKey: true });
    expect(decodeSliderAnchors(s.slider.curvePoints)).toHaveLength(4);
    s.fire('pointerdown', 100, 100);
    s.fire('pointermove', 110, 120);
    s.fire('pointerup', 110, 120);
    expect(s.slider).toMatchObject({ x: 110, y: 120 });
    expect(s.slider.curvePoints[0]).toMatchObject({ x: 110, y: 120 });
    expect(s.slider.pixelLength).not.toBe(240);
    expect(s.slider.pixelLength! / 35).toBeCloseTo(Math.round(s.slider.pixelLength! / 35));
  });

  it('导入混合路径拖动只改目标坐标，段类型完整保留', () => {
    const s = setup();
    s.slider.curvePoints = [{ x: 100, y: 100, type: 'P' }, { x: 180, y: 180 }, { x: 280, y: 100, type: 'C' }, { x: 340, y: 180 }];
    const geometry = moveSliderAnchorGeometry(s.slider, 1, 190, 200);
    expect(geometry.curvePoints).toEqual([{ x: 100, y: 100, type: 'P' }, { x: 190, y: 200 }, { x: 280, y: 100, type: 'C' }, { x: 340, y: 180 }]);
  });

  it('Ctrl点击选中滑条身子插点，两点L变非共线三点P且不取消选择', () => {
    const s = setup();
    s.beatmap.setSliderGeometry(s.slider.id, [{ x: 100, y: 100, type: 'L' }, { x: 280, y: 100 }], 180);
    s.selection.select(s.slider.id);
    s.fire('pointerdown', 200, 112, { ctrlKey: true });
    expect(s.selection.has(s.slider.id)).toBe(true);
    expect(s.slider.curvePoints).toHaveLength(3);
    expect(s.slider.curvePoints[0].type).toBe('P');
  });

  it('legacy Catmull重复控制点单独可拖，不被红点折叠', () => {
    const s = setup();
    s.slider.curvePoints = [{ x: 100, y: 100, type: 'C' }, { x: 180, y: 180 }, { x: 180, y: 180 }, { x: 280, y: 100 }];
    expect(decodeSliderAnchors(s.slider.curvePoints)).toHaveLength(4);
    const geometry = moveSliderAnchorGeometry(s.slider, 2, 190, 200);
    expect(geometry.curvePoints[1]).toEqual({ x: 180, y: 180 });
    expect(geometry.curvePoints[2]).toEqual({ x: 190, y: 200 });
  });

  it('导入混合路径插点保留未编辑的P段和C段', () => {
    const s = setup();
    s.slider.curvePoints = [{ x: 100, y: 100, type: 'P' }, { x: 180, y: 180 }, { x: 280, y: 100, type: 'C' }, { x: 340, y: 180 }, { x: 400, y: 100 }];
    const anchors = insertSliderAnchor(decodeSliderAnchors(s.slider.curvePoints), 380, 180);
    const geometry = editedSliderGeometry(s.slider, anchors);
    expect(geometry.curvePoints[0].type).toBe('P');
    expect(geometry.curvePoints[2].type).toBe('C');
    expect(geometry.curvePoints).toHaveLength(6);
  });

  it('拖尾提交改折返数后丢弃导入 raw 尾串，节点项不泄漏旧折返（时间轴回调同一模型路径）', () => {
    const s = setup();
    s.beatmap.setSliderGeometry(s.slider.id, [{ x: 100, y: 100, type: 'L' }, { x: 240, y: 100 }], 140);
    s.slider.spanCount = 2;
    s.slider.edgeSounds = [
      { whistle: false, finish: false, clap: false },
      { whistle: false, finish: false, clap: true },
      { whistle: true, finish: false, clap: false },
    ];
    s.slider.edgeSets = [
      { normalSet: 'normal', additionSet: 'normal' },
      { normalSet: 'soft', additionSet: 'normal' },
      { normalSet: 'drum', additionSet: 'normal' },
    ];
    s.slider.raw = { edgeSounds: '0|4|2', edgeSets: '0:0|1:0|2:0' };
    const updated = structuredClone(s.slider);
    updated.spanCount = 1;
    resizeSliderSpanArrays(updated, 1);
    s.history.execute(new SetSliderSpanStateCommand(s.slider, snapshotSliderSpans(updated)));
    expect(s.slider.spanCount).toBe(1);
    expect(s.slider.edgeSounds).toEqual([
      { whistle: false, finish: false, clap: false },
      { whistle: false, finish: false, clap: true },
    ]);
    expect(s.slider.raw).toBeUndefined();
    s.history.undo();
    expect(s.slider.spanCount).toBe(2);
    expect(s.slider.edgeSounds).toHaveLength(3);
    expect(s.slider.edgeSets[2]).toEqual({ normalSet: 'drum', additionSet: 'normal' });
    expect(s.slider.pixelLength).toBe(140);
    expect(s.history.canUndo).toBe(false);
    s.history.redo();
    expect(s.slider.spanCount).toBe(1);
    expect(s.slider.edgeSounds).toHaveLength(2);
  });

  it('拖中间点改变实际路径长度和duration，不再被旧ExpectedDistance截断', () => {
    const s = setup();
    s.selection.select(s.slider.id);
    const before = structuredClone(s.slider);
    const previousEnd = s.derived.objects.find((item) => item.object.id === s.slider.id)!.endTime;
    s.fire('pointerdown', 180, 180);
    s.fire('pointermove', 180, 340);
    s.fire('pointerup', 180, 340);
    expect(s.slider.pixelLength).toBeGreaterThan(240);
    expect(s.derived.objects.find((item) => item.object.id === s.slider.id)!.endTime).toBeGreaterThan(previousEnd);
    s.history.undo();
    expect(s.slider).toEqual(before);
  });

  it('拖头锚点缩短滑条，同步首坐标和长度，撤销完全恢复', () => {
    const s = setup();
    s.beatmap.setSliderGeometry(s.slider.id, [{ x: 100, y: 100, type: 'L' }, { x: 310, y: 100 }], 210);
    s.selection.select(s.slider.id);
    const before = structuredClone(s.slider);
    s.fire('pointerdown', 100, 100);
    s.fire('pointermove', 170, 100);
    s.fire('pointerup', 170, 100);
    expect(s.slider).toMatchObject({ x: 170, y: 100, pixelLength: 140 });
    expect(s.derived.objects.find((item) => item.object.id === s.slider.id)!.spanDuration).toBeCloseTo(500);
    s.history.undo();
    expect(s.slider).toEqual(before);
  });
});

describe('选中物件不被上层重叠物件影响', () => {
  it('上层滑条（更早时刻）叠在选中滑条上：普通点击命中选中滑条部位并平移，Ctrl 才点上层', () => {
    const s = setup();
    // Playfield 早物件压晚物件：更早时刻的 B 完全盖住选中的 A。
    const top = createSlider({ x: 100, y: 100, time: 900, pixelLength: 140, curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 240, y: 100 }] });
    s.beatmap.addObject(top);
    s.beatmap.setSliderGeometry(s.slider.id, [{ x: 100, y: 100, type: 'L' }, { x: 240, y: 100 }], 140);
    s.selection.select(s.slider.id);
    // 重叠的尾：普通点击仍命中选中滑条的尾（部位聚焦），上层滑条不入选（2026-10-14 起物件区无拖尾手势）
    s.fire('pointerdown', 240, 100);
    s.fire('pointerup', 240, 100);
    expect(s.partHit).toHaveBeenCalledWith({ objectId: s.slider.id, part: { kind: 'tail' } }, true);
    expect(s.selection.has(s.slider.id)).toBe(true);
    expect(s.selection.has(top.id)).toBe(false);
    expect(top.spanCount).toBe(1);
    expect(top.pixelLength).toBe(140);
    expect(s.history.canUndo).toBe(false);
    // 重叠的身子：普通拖动平移的是选中滑条
    s.fire('pointerdown', 170, 100);
    s.fire('pointermove', 200, 100);
    s.fire('pointerup', 200, 100);
    expect(s.slider.x).toBe(130);
    expect(s.slider.curvePoints[0]).toMatchObject({ x: 130, y: 100 });
    expect(top.x).toBe(100);
    // Ctrl 显式点上层滑条 → 加选
    s.fire('pointerdown', 170, 100, { ctrlKey: true });
    expect(s.selection.has(top.id)).toBe(true);
    expect(s.selection.has(s.slider.id)).toBe(true);
  });
});

describe('多选固定间距（DS）拖动', () => {
  function setupMultiDs(opts: { dsEnabled?: boolean; gridEnabled?: boolean } = {}) {
    const data = createEmptyBeatmapData();
    data.difficulty.sliderMultiplier = 1.4;
    data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }];
    const beatmap = new EditorBeatmap(data);
    const c3 = createCircle({ id: 'c3', x: 100, y: 192, time: 500 });
    const c4 = createCircle({ id: 'c4', x: 200, y: 192, time: 1000 });
    const c5 = createCircle({ id: 'c5', x: 250, y: 242, time: 1500 });
    beatmap.addObject(c3);
    beatmap.addObject(c4);
    beatmap.addObject(c5);
    const clock = new EditorClock();
    clock.seek(1000);
    const selection = new EditorSelection(beatmap);
    const history = new EditorHistory(beatmap);
    const derived = new EditorDerivedState(beatmap);
    const placement = new PlacementController({ beatmap, history, getDivisor: () => 4, getPlayheadTime: () => clock.currentTime, getSliderMultiplier: () => 1.4 });
    placement.setEditMode('objects');
    let dsEnabled = opts.dsEnabled ?? true;
    let preview: GeometryPreview | null = null;
    const onDistanceSnapDrag = vi.fn();
    const handlers = new Map<string, Set<(event: unknown) => void>>();
    const windowHandlers = new Map<string, Set<(event: unknown) => void>>();
    const target = (map: typeof handlers) => ({
      addEventListener(type: string, handler: (event: unknown) => void) { if (!map.has(type)) map.set(type, new Set()); map.get(type)!.add(handler); },
      removeEventListener(type: string, handler: (event: unknown) => void) { map.get(type)?.delete(handler); },
    });
    const canvas = {
      ...target(handlers), ownerDocument: { defaultView: target(windowHandlers) },
      setPointerCapture() {}, releasePointerCapture() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 512, height: 384 }),
    } as unknown as HTMLCanvasElement;
    const interaction = attachPlayfieldInteraction(canvas, {
      derived, selection, clock, placement, history,
      getRenderMode: () => 'editor',
      getPositionGrid: () => ({ enabled: opts.gridEnabled ?? false, spacing: 16 }),
      getDistanceSnap: () => ({ enabled: dsEnabled, spacing: 1 }),
      onDistanceSnapDrag,
      onGeometryPreview: (value) => { preview = value; },
    });
    const fire = (type: string, x: number, y: number, extra: object = {}) => {
      const event = { type, pointerId: 1, button: 0, buttons: 1, clientX: x * .92 + 20.48, clientY: y * .92 + 15.36, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...extra };
      handlers.get(type)?.forEach((handler) => handler(event));
    };
    return { beatmap, c3, c4, c5, selection, history, interaction, fire, onDistanceSnapDrag,
      get preview() { return preview; }, setDsEnabled(next: boolean) { dsEnabled = next; } };
  }

  it('多选无论抓取最早物件还是后续物件，均以最早物件对齐前驱间距环并整组平移，松手一步撤销', () => {
    const s = setupMultiDs();
    s.selection.setRange([s.c5.id, s.c4.id]);

    s.fire('pointerdown', 200, 192);
    s.fire('pointermove', 300, 192);
    expect(s.preview?.objects.find(o => o.id === s.c4.id)).toMatchObject({ x: 240, y: 192 });
    expect(s.preview?.objects.find(o => o.id === s.c5.id)).toMatchObject({ x: 290, y: 242 });
    expect(s.onDistanceSnapDrag).toHaveBeenLastCalledWith({
      time: 1000,
      excludeIds: new Set([s.c4.id, s.c5.id]),
      targetPoint: { x: 240, y: 192 },
    });
    s.fire('pointerup', 300, 192);
    expect(s.c4).toMatchObject({ x: 240, y: 192 });
    expect(s.c5).toMatchObject({ x: 290, y: 242 });

    s.history.undo();
    expect(s.c4).toMatchObject({ x: 200, y: 192 });
    expect(s.c5).toMatchObject({ x: 250, y: 242 });
    expect(s.history.canUndo).toBe(false);

    s.selection.setRange([s.c5.id, s.c4.id]);
    s.fire('pointerdown', 250, 242);
    s.fire('pointermove', 250, 342);
    const p4 = s.preview?.objects.find(o => o.id === s.c4.id);
    const p5 = s.preview?.objects.find(o => o.id === s.c5.id);
    expect(p4).toBeDefined();
    expect(p5).toBeDefined();
    if (!p4 || !p5) throw new Error('expected preview objects');
    expect(Math.hypot(p4.x - s.c3.x, p4.y - s.c3.y)).toBeCloseTo(140, 5);
    expect(p5.x - p4.x).toBeCloseTo(50, 5);
    expect(p5.y - p4.y).toBeCloseTo(50, 5);
    s.fire('pointercancel', 250, 342);
  });

  it('重叠吸附优先于 DS，关闭 DS 刷新回退位置网格，出界仅沿环收敛锚点', () => {
    const s = setupMultiDs({ gridEnabled: true });
    s.beatmap.addObject(createCircle({ id: 'cTarget', x: 310, y: 192, time: 2000 }));
    s.selection.setRange([s.c4.id, s.c5.id]);

    s.fire('pointerdown', 250, 242);
    s.fire('pointermove', 360, 242);
    expect(s.preview?.objects.find(o => o.id === s.c4.id)).toMatchObject({ x: 310, y: 192 });
    expect(s.preview?.objects.find(o => o.id === s.c5.id)).toMatchObject({ x: 360, y: 242 });
    expect(s.onDistanceSnapDrag).toHaveBeenLastCalledWith({
      time: 1000,
      excludeIds: new Set([s.c4.id, s.c5.id]),
      targetPoint: null,
    });

    s.fire('pointermove', 295, 240);
    s.setDsEnabled(false);
    s.interaction.refreshDrag();
    expect(s.onDistanceSnapDrag).toHaveBeenLastCalledWith(null);
    expect(s.preview?.objects.find(o => o.id === s.c5.id)).toMatchObject({ x: 288, y: 240 });
    expect(s.preview?.objects.find(o => o.id === s.c4.id)).toMatchObject({ x: 238, y: 190 });
    s.fire('pointercancel', 295, 240);

    const edge = setupMultiDs();
    edge.beatmap.removeObject(edge.c3.id);
    edge.beatmap.removeObject(edge.c4.id);
    edge.beatmap.removeObject(edge.c5.id);
    const e3 = createCircle({ id: 'e3', x: 256, y: 50, time: 500 });
    const e4 = createCircle({ id: 'e4', x: 256, y: 150, time: 1000 });
    const e5 = createCircle({ id: 'e5', x: 306, y: 170, time: 1500 });
    edge.beatmap.addObject(e3);
    edge.beatmap.addObject(e4);
    edge.beatmap.addObject(e5);
    edge.selection.setRange([e4.id, e5.id]);
    edge.fire('pointerdown', 256, 150);
    edge.fire('pointermove', 256, -150);
    const ep4 = edge.preview?.objects.find(o => o.id === e4.id);
    const ep5 = edge.preview?.objects.find(o => o.id === e5.id);
    expect(ep4).toBeDefined();
    expect(ep5).toBeDefined();
    if (!ep4 || !ep5) throw new Error('expected preview objects');
    expect(ep4.y).toBe(0);
    expect(Math.hypot(ep4.x - e3.x, ep4.y - e3.y)).toBeCloseTo(140, 5);
    expect(ep5.x - ep4.x).toBeCloseTo(50, 5);
    expect(ep5.y - ep4.y).toBeCloseTo(20, 5);
    edge.fire('pointercancel', 256, -150);
  });
});
