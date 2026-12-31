import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { ControlPoints } from '@/editor/beatmap/controlPoints';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitObject } from '@/editor/beatmap/types';
import { EditorClock } from '@/editor/core/editorClock';
import { EditorSelection } from '@/editor/core/selection';
import { EditorHistory } from '@/editor/history/history';
import { CommandGroup, AddTimingPointCommand, SetDifficultyFieldCommand } from '@/editor/history/commands';
import { attachEditorShortcuts, ShortcutManager } from '@/editor/input/shortcutManager';
import { PlacementController } from '@/editor/input/tools';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import type { GeometryPreview } from '@/editor/playfield/geometryEditing';
import { applyGeometryPreview } from '@/editor/playfield/geometryEditing';
import { attachPlayfieldInteraction } from '@/editor/playfield/interaction';
import { padSelectionBounds, selectedSpatialBounds } from '@/editor/playfield/selectionBounds';
import { cursorForTransformHandle, hitTestTransformBox, type TransformBoxOverlay } from '@/editor/playfield/transformBox';

const circle = (id: string, x: number, y: number) => createCircle({ id, x, y, time: 1000 });
const line = (x: number, y: number, pixelLength = 100) => createSlider({
  id: 'slider', x: 100, y: 100, time: 1000, pixelLength,
  curvePoints: [{ x: 100, y: 100, type: 'L' }, { x, y }],
});

function setup(objects: HitObject[] = [circle('a', 100, 100), circle('b', 200, 200)], dataset = true) {
  const data = createEmptyBeatmapData();
  data.hitObjects = objects;
  const beatmap = new EditorBeatmap(data);
  const derived = new EditorDerivedState(beatmap);
  const clock = new EditorClock();
  clock.seek(1000);
  const selection = new EditorSelection(beatmap);
  selection.setRange(objects.map(o => o.id));
  const history = new EditorHistory(beatmap);
  const placement = new PlacementController({ beatmap, history, getDivisor: () => 4,
    getPlayheadTime: () => clock.currentTime, getSliderMultiplier: () => beatmap.data.difficulty.sliderMultiplier });
  placement.setEditMode('objects');
  const host = new EventTarget();
  const root = { dataset: {} as DOMStringMap };
  const canvas = Object.assign(new EventTarget(), {
    dataset: dataset ? {} as DOMStringMap : undefined,
    ownerDocument: { defaultView: host, documentElement: root },
    setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(),
    getBoundingClientRect: () => ({ width: 512 / 0.92, height: 384 / 0.92, left: 0, top: 0 }),
  });
  const state = { blocked: false, focused: false, preview: null as GeometryPreview | null,
    overlay: null as TransformBoxOverlay | null };
  const onEmptyClick = vi.fn();
  const overlay = vi.fn((value: TransformBoxOverlay | null) => { state.overlay = value; });
  const interaction = attachPlayfieldInteraction(canvas as unknown as HTMLCanvasElement, {
    derived, selection, placement, history, clock, onEmptyClick,
    getRenderMode: () => 'editor', getCircleRadius: () => 28,
    getPartFocus: () => state.focused ? { kind: 'body' } : null,
    isInputBlocked: () => state.blocked,
    onGeometryPreview: value => { state.preview = value; },
    onTransformBoxOverlay: overlay,
  });
  const fire = (type: string, x = 0, y = 0, extra: object = {}) => {
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, button: 0, buttons: 1,
      clientX: x + (rect.width - 512) / 2, clientY: y + (rect.height - 384) / 2, ...extra }));
  };
  const key = (key: string, down = true) => host.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { key }));
  return { state, beatmap, derived, selection, history, placement, root, canvas, host, interaction, overlay, fire, key, onEmptyClick };
}

describe('变换框命中与悬停', () => {
  it('区分四角、边线、中点、外旋转带和空白', () => {
    const rect = { minX: 60, minY: 60, maxX: 240, maxY: 240 };
    for (const [x, y, handle, cursor] of [
      [60, 60, 'nw', 'nwse-resize'], [240, 60, 'ne', 'nesw-resize'],
      [60, 240, 'sw', 'nesw-resize'], [240, 240, 'se', 'nwse-resize'],
      [90, 60, 'n', 'ns-resize'], [150, 245, 's', 'ns-resize'],
      [60, 150, 'w', 'ew-resize'], [240, 90, 'e', 'ew-resize'], [254, 150, 'rotate', 'rotate'],
    ] as const) {
      expect(hitTestTransformBox(rect, x, y, 2)).toBe(handle);
      expect(cursorForTransformHandle(handle)).toBe(cursor);
    }
    expect(hitTestTransformBox(rect, 150, 150, 2)).toBeNull();
    expect(hitTestTransformBox(rect, 255, 150, 2)).toBeNull();
  });

  it.each(['pointerleave', 'pointercancel', 'cancel', 'dispose', 'tool', 'mode', 'replace', 'selection'])(
    '悬停只在变化时通知，%s 清除指针和高亮', reason => {
      const s = setup();
      s.fire('pointermove', 240, 150);
      s.fire('pointermove', 240, 151);
      expect(s.overlay).toHaveBeenCalledTimes(1);
      expect(s.state.overlay?.hoveredHandle).toBe('e');
      expect(s.canvas.dataset?.hsbCursor).toBe('ew-resize');
      if (reason === 'tool') s.placement.setTool('circle');
      else if (reason === 'mode') s.placement.setEditMode('sound');
      else if (reason === 'replace') s.beatmap.replaceData(createEmptyBeatmapData());
      else if (reason === 'selection') s.selection.clear();
      else if (reason === 'cancel' || reason === 'dispose') s.interaction[reason]();
      else s.fire(reason);
      expect(s.canvas.dataset?.hsbCursor).toBeUndefined();
      expect(s.state.overlay).toBeNull();
    });

  it('无 dataset 仍支持悬停，部位聚焦时禁用手柄', () => {
    const s = setup([line(200, 100)], false);
    s.fire('pointermove', 240, 100);
    expect(s.state.overlay?.hoveredHandle).toBe('e');
    s.state.focused = true;
    s.fire('pointermove', 240, 100);
    expect(s.state.overlay).toBeNull();
  });

  it('截短滑条的端点与右侧手柄重合时优先编辑锚点', () => {
    const s = setup([line(240, 100)]);
    s.fire('pointermove', 240, 100);
    expect(s.state.overlay).toBeNull();
    s.fire('pointerdown', 240, 100);
    s.fire('pointermove', 260, 130);
    expect(s.state.preview?.objects[0]).toMatchObject({ curvePoints: [{ x: 100 }, { x: 260, y: 130 }] });
    expect(s.state.overlay).toBeNull();
  });

  it('旋转带让位给未选中的可见物件，边线仍优先', () => {
    const s = setup();
    s.beatmap.addObject(circle('c', 260, 150));
    s.fire('pointermove', 240, 150);
    expect(s.state.overlay?.hoveredHandle).toBe('e');
    s.fire('pointermove', 260, 150);
    expect(s.state.overlay).toBeNull();
    s.fire('pointerdown', 260, 150);
    s.fire('pointerup', 260, 150);
    expect([...s.selection.ids]).toEqual(['c']);
  });
});

describe('拖动变换框', () => {
  it('边线从对边缩放，Shift 中心对称，越过对边镜像，一步撤销和重做', () => {
    const s = setup();
    s.fire('pointerdown', 240, 120);
    expect(s.canvas.setPointerCapture).toHaveBeenCalledWith(1);
    expect(s.root.dataset.hsbDragCursor).toBe('ew-resize');
    s.fire('pointermove', 243, 120);
    expect(s.state.preview).toBeNull();
    s.fire('pointermove', 290, 120);
    expect(s.state.overlay).toMatchObject({ activeHandle: 'e', pivot: { x: 100, y: 150 },
      activeRect: { minX: 60, minY: 60, maxX: 290, maxY: 240 } });
    s.fire('pointermove', 150, 120);
    expect(s.state.overlay).toMatchObject({ activeHandle: 'e',
      activeRect: { minX: 60, minY: 60, maxX: 150, maxY: 240 } });
    s.key('Shift');
    expect(s.state.preview?.objects).toMatchObject([{ x: 190, y: 100 }, { x: 110, y: 200 }]);
    s.fire('pointermove', 290, 120);
    expect(s.state.preview?.objects).toMatchObject([{ x: 50, y: 100 }, { x: 250, y: 200 }]);
    s.key('Shift', false);
    s.fire('pointermove', 40, 120);
    expect(s.state.overlay).toMatchObject({ activeHandle: 'w',
      activeRect: { minX: -40, minY: 60, maxX: 140, maxY: 240 } });
    expect(s.beatmap.getObject('b')?.x).toBe(200);
    s.fire('pointerup', 40, 120);
    expect(s.beatmap.getObject('b')?.x).toBeCloseTo(0);
    expect(s.state.preview).toBeNull();
    expect(s.state.overlay).toBeNull();
    expect(s.root.dataset.hsbDragCursor).toBeUndefined();
    s.history.undo();
    expect(s.history.canUndo).toBe(false);
    expect(s.beatmap.getObject('b')?.x).toBe(200);
    s.history.redo();
    expect(s.beatmap.getObject('b')?.x).toBeCloseTo(0);
  });

  it('角点拖动时按下与释放 Shift、Alt 立即从原稿重算', () => {
    const s = setup();
    s.fire('pointerdown', 240, 240);
    s.fire('pointermove', 290, 240);
    expect(s.state.preview?.objects).toMatchObject([{ id: 'b', x: 250, y: 200 }]);
    s.key('Alt');
    expect(s.state.preview?.objects).toMatchObject([{ id: 'b', x: 225, y: 225 }]);
    s.key('Shift');
    expect(s.state.preview?.objects).toMatchObject([{ x: 75, y: 75 }, { x: 225, y: 225 }]);
    s.key('Alt', false);
    expect(s.state.preview?.objects).toMatchObject([{ x: 50, y: 100 }, { x: 250, y: 200 }]);
    s.key('Shift', false);
    expect(s.state.preview?.objects).toMatchObject([{ id: 'b', x: 250, y: 200 }]);
    s.fire('pointermove', 240, 240);
    s.fire('pointerup', 240, 240);
    expect(s.history.canUndo).toBe(false);
  });

  it.each([[100, 200], [200, 100]])('零宽或零高滑条 (%i,%i) 仍等比缩放并按细分吸附', (x, y) => {
    const s = setup([line(x, y)]);
    s.fire('pointerdown', x + 40, y + 40, { altKey: true });
    s.fire('pointermove', x + 90, y + 90);
    expect(s.state.preview?.objects[0]).toMatchObject({ pixelLength: expect.closeTo(140, 8),
      curvePoints: [{ x: 100, y: 100 }, { x: expect.closeTo(100 + (x - 100) * 1.5, 8), y: expect.closeTo(100 + (y - 100) * 1.5, 8) }] });
    s.fire('pointerup', x + 90, y + 90);
    expect(s.beatmap.getObject('slider')).toMatchObject({ pixelLength: expect.closeTo(140, 8) });
  });

  it('缩放滑条时预览与提交同步吸附到当前节奏细分线（含非等比、缩至极小保底一格、细分切换与多折返 SV）', () => {
    const data = createEmptyBeatmapData();
    data.difficulty.sliderMultiplier = 1.4;
    data.timingPoints = [
      { time: 1000, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 },
      { time: 1000, beatLength: -50, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: false, effects: 0 },
    ];
    const s = createSlider({
      id: 'slider', x: 100, y: 100, time: 1000, spanCount: 3, pixelLength: 140,
      curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 240, y: 100 }],
    });
    data.hitObjects = [s];
    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap);
    const clock = new EditorClock();
    clock.seek(1000);
    const selection = new EditorSelection(beatmap);
    selection.select('slider');
    const history = new EditorHistory(beatmap);
    let divisor = 4;
    const placement = new PlacementController({ beatmap, history, getDivisor: () => divisor,
      getPlayheadTime: () => clock.currentTime, getSliderMultiplier: () => 1.4 });
    placement.setEditMode('objects');
    const host = new EventTarget();
    const root = { dataset: {} as DOMStringMap };
    const canvas = Object.assign(new EventTarget(), {
      dataset: {} as DOMStringMap,
      ownerDocument: { defaultView: host, documentElement: root },
      setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(),
      getBoundingClientRect: () => ({ width: 512 / 0.92, height: 384 / 0.92, left: 0, top: 0 }),
    });
    let preview: GeometryPreview | null = null;
    const interaction = attachPlayfieldInteraction(canvas as unknown as HTMLCanvasElement, {
      derived, selection, placement, history, clock,
      getRenderMode: () => 'editor', getCircleRadius: () => 28,
      onGeometryPreview: (value) => { preview = value; },
    });
    const fire = (type: string, x: number, y: number, extra: object = {}) => {
      const rect = canvas.getBoundingClientRect();
      canvas.dispatchEvent(Object.assign(new Event(type), {
        pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1,
        clientX: x + (rect.width - 512) / 2, clientY: y + (rect.height - 384) / 2, ...extra,
      }));
    };
    const rightEdge = 240 + 28 + 12 / 0.92;
    const midY = 100;
    fire('pointerdown', rightEdge, midY);
    fire('pointermove', rightEdge + 115, midY);
    const previewLen4 = ((preview as unknown as GeometryPreview).objects[0] as ReturnType<typeof createSlider>).pixelLength;
    expect(previewLen4).toBeCloseTo(210, 6);
    fire('pointerup', rightEdge + 115, midY);
    const committed4 = beatmap.getObject('slider') as ReturnType<typeof createSlider>;
    expect(history.canUndo).toBe(true);
    expect(committed4.pixelLength).toBeCloseTo(210, 6);
    expect(committed4.curvePoints[1].x).toBeCloseTo(355, 6);
    history.undo();
    expect((beatmap.getObject('slider') as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(140, 6);
    expect((beatmap.getObject('slider') as ReturnType<typeof createSlider>).curvePoints[1].x).toBeCloseTo(240, 6);
    history.redo();
    expect((beatmap.getObject('slider') as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(210, 6);
    history.undo();

    fire('pointerdown', rightEdge, midY);
    fire('pointermove', rightEdge + 115, midY);
    expect(((preview as unknown as GeometryPreview).objects[0] as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(210, 6);
    divisor = 2;
    interaction.refreshDrag();
    expect(((preview as unknown as GeometryPreview).objects[0] as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(140, 6);
    fire('pointerup', rightEdge + 115, midY);
    const committed = beatmap.getObject('slider') as ReturnType<typeof createSlider>;
    expect(committed.pixelLength).toBeCloseTo(140, 6);
    expect(committed.curvePoints[1].x).toBeCloseTo(355, 6);
    const derivedAfterDiv2 = derived.objects.find(item => item.object.id === 'slider')!;
    expect(derivedAfterDiv2.path?.distance).toBeCloseTo(140, 6);
    const tickMs = 500 / 2;
    const beatSnapPx = (100 * 2 * 1.4) / 2;
    expect((committed.pixelLength! / beatSnapPx) * tickMs * committed.spanCount % tickMs).toBeCloseTo(0, 6);
    expect((derivedAfterDiv2.endTime - 1000) % tickMs).toBeCloseTo(0, 6);
    history.undo();
    expect((beatmap.getObject('slider') as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(140, 6);
    expect((beatmap.getObject('slider') as ReturnType<typeof createSlider>).curvePoints[1].x).toBeCloseTo(240, 6);

    divisor = 4;
    const leftEdge = 100 - 28 - 12 / 0.92;
    fire('pointerdown', rightEdge, midY);
    fire('pointermove', leftEdge + 15, midY);
    expect(((preview as unknown as GeometryPreview).objects[0] as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(70, 6);
    fire('pointerup', leftEdge + 15, midY);
    expect((beatmap.getObject('slider') as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(70, 6);
  });

  it('无实际缩放或纯镜像翻转时不误吸附滑条长度', () => {
    const horizontal = line(200, 100, 100);
    const s = setup([horizontal]);
    s.fire('pointerdown', 240, 100);
    s.fire('pointermove', 240, 115);
    expect(s.state.preview).toBeNull();
    s.fire('pointerup', 240, 115);
    expect(horizontal.pixelLength).toBe(100);
    expect(s.history.canUndo).toBe(false);

    s.fire('pointerdown', 240, 100);
    s.fire('pointermove', 40, 100);
    const flipped = s.state.preview?.objects[0] as ReturnType<typeof createSlider>;
    expect(flipped.pixelLength).toBe(100);
    expect(flipped.curvePoints[1].x).toBeCloseTo(0, 6);
    s.fire('pointerup', 40, 100);
    expect(horizontal.pixelLength).toBe(100);
    expect(horizontal.curvePoints[1].x).toBeCloseTo(0, 6);
    expect(s.history.canUndo).toBe(true);
  });

  it('旋转原始框，Alt 按 5° 步进并阻止默认焦点切换，Shift 不再吸附', () => {
    const s = setup();
    const rawDeg = (Math.atan2(15, 110) * 180) / Math.PI;
    s.fire('pointerdown', 260, 150);
    s.fire('pointermove', 260, 165);
    expect(s.state.overlay).toMatchObject({ pivot: { x: 150, y: 150 },
      activeRect: { minX: 60, minY: 60, maxX: 240, maxY: 240 } });
    expect(s.state.overlay?.rotationDeg).toBeCloseTo(rawDeg, 2);
    s.key('Shift');
    expect(s.state.overlay?.rotationDeg).toBeCloseTo(rawDeg, 2);
    s.key('Shift', false);
    expect(s.state.overlay?.rotationDeg).toBeCloseTo(rawDeg, 2);
    const altDown = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Alt' });
    s.host.dispatchEvent(altDown);
    expect(altDown.defaultPrevented).toBe(true);
    expect(s.state.overlay?.rotationDeg).toBe(10);
    const altUp = Object.assign(new Event('keyup', { cancelable: true }), { key: 'Alt' });
    s.host.dispatchEvent(altUp);
    expect(altUp.defaultPrevented).toBe(true);
    expect(s.state.overlay?.rotationDeg).toBeCloseTo(rawDeg, 2);
    s.fire('pointermove', 150, 260, { altKey: true });
    s.fire('pointerup', 150, 260);
    expect(s.beatmap.getObject('a')).toMatchObject({ x: 200, y: 100 });
    s.history.undo();
    expect(s.beatmap.getObject('a')).toMatchObject({ x: 100, y: 100 });
  });

  it('不足阈值时手柄无操作，空旋转带清空选择', () => {
    const s = setup();
    for (const x of [240, 260]) {
      s.fire('pointerdown', x, 150);
      s.fire('pointermove', x + 3, 150);
      s.fire('pointerup', x + 3, 150);
      expect(s.selection.size).toBe(x === 240 ? 2 : 0);
    }
    expect(s.onEmptyClick).toHaveBeenCalledOnce();
    expect(s.history.canUndo).toBe(false);
  });

  it('gameplay 堆叠偏移下围绕可见框中心旋转 90°', () => {
    const s = setup();
    s.derived.objects.forEach((item) => { item.stackHeight = 2; });
    const data = createEmptyBeatmapData();
    data.hitObjects = [circle('a', 100, 100), circle('b', 200, 200)];
    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap);
    derived.objects.forEach((item) => { item.stackHeight = 2; });
    const clock = new EditorClock();
    clock.seek(1000);
    const selection = new EditorSelection(beatmap);
    selection.setRange(['a', 'b']);
    const history = new EditorHistory(beatmap);
    const placement = new PlacementController({ beatmap, history, getDivisor: () => 4,
      getPlayheadTime: () => clock.currentTime, getSliderMultiplier: () => 1.4 });
    placement.setEditMode('objects');
    const host = new EventTarget();
    const root = { dataset: {} as DOMStringMap };
    const canvas = Object.assign(new EventTarget(), {
      dataset: {} as DOMStringMap,
      ownerDocument: { defaultView: host, documentElement: root },
      setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(),
      getBoundingClientRect: () => ({ width: 512 / 0.92, height: 384 / 0.92, left: 0, top: 0 }),
    });
    let overlay: TransformBoxOverlay | null = null;
    attachPlayfieldInteraction(canvas as unknown as HTMLCanvasElement, {
      derived, selection, placement, history, clock,
      getRenderMode: () => 'gameplay', getCircleRadius: () => 28,
      onTransformBoxOverlay: (value) => { overlay = value; },
    });
    const bounds = selectedSpatialBounds(derived.objects, selection.ids, 28, derived.circleScale, 'gameplay')!;
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    const r = (bounds.maxX - bounds.minX) / 2 + 12 / 0.92 + 14;
    const fire = (type: string, x: number, y: number) => {
      const rect = canvas.getBoundingClientRect();
      canvas.dispatchEvent(Object.assign(new Event(type), {
        pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1,
        clientX: x + (rect.width - 512) / 2, clientY: y + (rect.height - 384) / 2,
      }));
    };
    fire('pointerdown', cx + r, cy);
    fire('pointermove', cx, cy + r);
    expect(overlay).toMatchObject({ pivot: { x: expect.closeTo(cx, 6), y: expect.closeTo(cy, 6) } });
    expect((overlay as unknown as TransformBoxOverlay).rotationDeg).toBeCloseTo(90, 6);
  });

  it('左键释放但右键仍按住时立即结束变换；左键按住时右键释放不中断', () => {
    const s = setup();
    s.fire('pointerdown', 240, 150);
    s.fire('pointermove', 290, 150);
    s.fire('pointermove', 290, 150, { button: 2, buttons: 3 });
    s.fire('pointerup', 290, 150, { button: 2, buttons: 1 });
    expect(s.root.dataset.hsbDragCursor).toBe('ew-resize');
    expect(s.history.canUndo).toBe(false);
    s.fire('pointermove', 340, 150, { button: 0, buttons: 2 });
    expect(s.root.dataset.hsbDragCursor).toBeUndefined();
    expect(s.beatmap.getObject('b')?.x).toBeCloseTo(250, 6);
    expect(s.history.canUndo).toBe(true);
  });

  it('不同堆叠高度下水平缩放不引起垂直框跳动；按住 Shift 水平翻转角点同步更新光标方向', () => {
    const data = createEmptyBeatmapData();
    data.hitObjects = [circle('a', 100, 200), circle('b', 200, 100)];
    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap);
    derived.objects[0].stackHeight = 2;
    derived.objects[1].stackHeight = 0;
    const clock = new EditorClock();
    clock.seek(1000);
    const selection = new EditorSelection(beatmap);
    selection.setRange(['a', 'b']);
    const history = new EditorHistory(beatmap);
    const placement = new PlacementController({ beatmap, history, getDivisor: () => 4,
      getPlayheadTime: () => clock.currentTime, getSliderMultiplier: () => 1.4 });
    placement.setEditMode('objects');
    const host = new EventTarget();
    const root = { dataset: {} as DOMStringMap };
    const canvas = Object.assign(new EventTarget(), {
      dataset: {} as DOMStringMap,
      ownerDocument: { defaultView: host, documentElement: root },
      setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(),
      getBoundingClientRect: () => ({ width: 512 / 0.92, height: 384 / 0.92, left: 0, top: 0 }),
    });
    let overlay: TransformBoxOverlay | null = null;
    attachPlayfieldInteraction(canvas as unknown as HTMLCanvasElement, {
      derived, selection, placement, history, clock,
      getRenderMode: () => 'gameplay', getCircleRadius: () => 28,
      onTransformBoxOverlay: (value) => { overlay = value; },
    });
    const bounds = selectedSpatialBounds(derived.objects, selection.ids, 28, derived.circleScale, 'gameplay')!;
    const pad = 12;
    const fire = (type: string, x: number, y: number, extra: object = {}) => {
      const rect = canvas.getBoundingClientRect();
      canvas.dispatchEvent(Object.assign(new Event(type), {
        pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1,
        clientX: x + (rect.width - 512) / 2, clientY: y + (rect.height - 384) / 2, ...extra,
      }));
    };
    fire('pointerdown', bounds.maxX + pad, (bounds.minY + bounds.maxY) / 2);
    fire('pointermove', bounds.maxX + pad + 10, (bounds.minY + bounds.maxY) / 2);
    expect((overlay as unknown as TransformBoxOverlay).activeRect?.minY).toBeCloseTo(bounds.minY - pad, 6);
    expect((overlay as unknown as TransformBoxOverlay).activeRect?.maxY).toBeCloseTo(bounds.maxY + pad, 6);
    fire('pointerup', bounds.maxX + pad + 10, (bounds.minY + bounds.maxY) / 2);

    const s = setup();
    s.fire('pointerdown', 240, 240);
    expect(s.root.dataset.hsbDragCursor).toBe('nwse-resize');
    s.fire('pointermove', 40, 240, { shiftKey: true });
    expect(s.state.overlay?.activeHandle).toBe('sw');
    expect(s.root.dataset.hsbDragCursor).toBe('nesw-resize');
    s.fire('pointerup', 40, 240, { buttons: 0 });
    expect(s.root.dataset.hsbDragCursor).toBeUndefined();
  });

  it('丢失 pointerup 后 buttons=0 的兜底 pointermove 不按重新进入位置提交变换', () => {
    const s = setup();
    s.fire('pointerdown', 240, 150);
    s.fire('pointermove', 440, 150, { buttons: 0 });
    expect(s.beatmap.getObject('b')?.x).toBe(200);
    expect(s.history.canUndo).toBe(false);
    expect(s.root.dataset.hsbDragCursor).toBeUndefined();
  });

  it('pointerup 使用最终坐标重算，回到起点不提交，直接远点松手也提交', () => {
    const s = setup();
    s.fire('pointerdown', 240, 150);
    s.fire('pointermove', 290, 150);
    s.fire('pointerup', 240, 150, { buttons: 0 });
    expect(s.beatmap.getObject('b')?.x).toBe(200);
    expect(s.history.canUndo).toBe(false);
    s.fire('pointerdown', 240, 150);
    s.fire('pointerup', 290, 150, { buttons: 0 });
    expect(s.beatmap.getObject('b')?.x).toBeCloseTo(250, 6);
    expect(s.history.canUndo).toBe(true);
  });

  it.each(['Escape', 'pointercancel', 'lostpointercapture', 'blur', 'mode', 'tool', 'mutation', 'blocked', 'replace', 'dispose'])(
    '%s 取消预览、光标和提交', reason => {
      const s = setup();
      s.fire('pointerdown', 240, 240);
      s.fire('pointermove', 290, 290);
      expect(s.state.preview).not.toBeNull();
      if (reason === 'Escape') s.key('Escape');
      else if (reason === 'blur') s.host.dispatchEvent(new Event('blur'));
      else if (reason === 'mode') s.placement.setEditMode('sound');
      else if (reason === 'tool') s.placement.setTool('circle');
      else if (reason === 'mutation') s.beatmap.setObjectPosition('a', 110, 120);
      else if (reason === 'blocked') { s.state.blocked = true; s.key('Shift'); }
      else if (reason === 'replace') s.beatmap.replaceData(createEmptyBeatmapData());
      else if (reason === 'dispose') s.interaction.dispose();
      else s.fire(reason);
      expect(s.state.preview).toBeNull();
      expect(s.state.overlay).toBeNull();
      expect(s.root.dataset.hsbDragCursor).toBeUndefined();
      expect(s.canvas.releasePointerCapture).toHaveBeenCalledWith(1);
      s.fire('pointerup', 290, 290);
      expect(s.history.canUndo).toBe(false);
    });
  it.each(['pointerup', 'buttons0'] as const)('拖动中撤销 SV 后预览即时刷新且 %s 提交一致', endMode => {
    const s = setup([line(240, 100, 140)]);
    s.history.execute(new AddTimingPointCommand({
      time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0,
    }));
    s.history.execute(new AddTimingPointCommand({
      time: 500, beatLength: -50, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: false, effects: 0,
    }));
    s.fire('pointerdown', 280, 100);
    s.fire('pointermove', 395, 100);
    expect((s.state.preview?.objects[0] as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(210, 6);
    s.history.undo();
    expect(s.beatmap.controlPoints.svAt(1000)).toBeCloseTo(1, 6);
    expect((s.state.preview?.objects[0] as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(245, 6);
    if (endMode === 'pointerup') {
      s.fire('pointerup', 395, 100, { buttons: 0 });
    } else {
      s.fire('pointermove', 395, 100, { buttons: 0 });
    }
    const committed = s.beatmap.getObject('slider') as ReturnType<typeof createSlider>;
    expect(committed.pixelLength).toBeCloseTo(245, 6);
    const item = s.derived.objects.find(candidate => candidate.object.id === 'slider')!;
    expect(item.path?.distance).toBeCloseTo(245, 6);
    expect((item.endTime - 1000) % 125).toBeCloseTo(0, 6);
  });

  it('双程滑条跨红线缩放时预览与提交均对齐 1475ms', () => {
    const slider = line(200, 100);
    slider.spanCount = 2;
    const s = setup([slider]);
    for (const [time, beatLength] of [[1000, 500], [1000, -50], [1400, 300]]) {
      s.history.execute(new AddTimingPointCommand({
        time, beatLength, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: beatLength > 0, effects: 0,
      }));
    }
    s.beatmap.setDifficultyField('sliderMultiplier', 1.4);
    s.fire('pointerdown', 240, 100);
    s.fire('pointermove', 290, 100);
    expect((s.state.preview?.objects[0] as typeof slider).pixelLength).toBeCloseTo(133, 6);
    s.fire('pointerup', 290, 100, { buttons: 0 });
    const committed = s.beatmap.getObject('slider') as typeof slider;
    expect(committed.time + committed.pixelLength! * committed.spanCount / 0.56).toBeCloseTo(1475, 6);
  });

  it('拖动中修改 sliderMultiplier 后预览与提交同步刷新', () => {
    const s = setup([line(240, 100, 140)]);
    s.history.execute(new AddTimingPointCommand({
      time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0,
    }));
    s.beatmap.setDifficultyField('sliderMultiplier', 1.4);
    s.fire('pointerdown', 280, 100);
    s.fire('pointermove', 395, 100);
    expect((s.state.preview?.objects[0] as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(245, 6);
    s.history.execute(new SetDifficultyFieldCommand('sliderMultiplier', 1.4, 2.8));
    expect((s.state.preview?.objects[0] as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(210, 6);
    s.fire('pointermove', 395, 100, { buttons: 0 });
    expect((s.beatmap.getObject('slider') as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(210, 6);
  });

  it('滑条缩至极小吸附时预览 activeRect 与松手后真实边界一致无跳变', () => {
    const s = setup([line(200, 100, 100)]);
    s.history.execute(new AddTimingPointCommand({
      time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0,
    }));
    s.fire('pointerdown', 240, 100);
    s.fire('pointermove', 150, 100);
    const previewRect = s.state.overlay?.activeRect;
    expect(previewRect).toBeDefined();
    expect((s.state.preview?.objects[0] as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(35, 6);
    s.fire('pointerup', 150, 100, { buttons: 0 });
    const committedBounds = selectedSpatialBounds(s.derived.objects, s.selection.ids, 28, s.derived.circleScale, 'editor')!;
    const committedRect = padSelectionBounds(committedBounds, 1);
    expect(previewRect!.minX).toBeCloseTo(committedRect.minX, 6);
    expect(previewRect!.maxX).toBeCloseTo(committedRect.maxX, 6);
    expect(previewRect!.minY).toBeCloseTo(committedRect.minY, 6);
    expect(previewRect!.maxY).toBeCloseTo(committedRect.maxY, 6);
  });

  it.each([
    { label: 'Escape', mods: {} },
    { label: 'Shift+Escape', mods: { shiftKey: true } },
    { label: 'Alt+Escape', mods: { altKey: true } },
  ])('拖拽变换框时按 $label 取消预览、清选区、解光标且保留 redo', ({ mods }) => {
    const s = setup([line(240, 100, 140)]);
    s.history.execute(new AddTimingPointCommand({
      time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0,
    }));
    s.history.execute(new AddTimingPointCommand({
      time: 500, beatLength: -50, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: false, effects: 0,
    }));
    s.history.undo();
    const disposeShortcuts = attachEditorShortcuts(s.host as unknown as Window, new ShortcutManager(), {
      onUndo: () => { if (!s.placement.cancel()) s.history.undo(); },
      onRedo: () => { if (!s.placement.isPlacing) s.history.redo(); },
      onCancel: () => { if (!s.placement.cancel()) s.selection.clear(); },
    });
    try {
      s.fire('pointerdown', 280, 100);
      s.fire('pointermove', 395, 100, mods);
      expect(s.state.preview).not.toBeNull();
      expect(s.selection.size).toBe(1);
      const escapeEvent = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', ...mods });
      s.host.dispatchEvent(escapeEvent);
      expect(s.state.preview).toBeNull();
      expect(s.state.overlay).toBeNull();
      expect(s.root.dataset.hsbDragCursor).toBeUndefined();
      expect(escapeEvent.defaultPrevented).toBe(true);
      expect(s.canvas.releasePointerCapture).toHaveBeenCalledWith(1);
      expect(s.selection.size).toBe(0);
      s.fire('pointerup', 395, 100, { buttons: 0 });
      expect((s.beatmap.getObject('slider') as ReturnType<typeof createSlider>).pixelLength).toBeCloseTo(140, 6);
      expect(s.history.canRedo).toBe(true);
    } finally {
      disposeShortcuts();
    }
  });

  it.each([{}, { shiftKey: true }, { altKey: true }])('输入挂起时按 Escape 仅取消预览而不清空选区 (%o)', (mods) => {
    const s = setup();
    const disposeShortcuts = attachEditorShortcuts(
      s.host as unknown as Window,
      new ShortcutManager(),
      { onCancel: () => s.selection.clear() },
      { isSuspended: () => s.state.blocked },
    );
    try {
      s.fire('pointerdown', 240, 150);
      s.fire('pointermove', 300, 150);
      expect(s.state.preview).not.toBeNull();
      s.state.blocked = true;
      const escapeEvent = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', ...mods });
      s.host.dispatchEvent(escapeEvent);
      expect(s.state.preview).toBeNull();
      expect(s.state.overlay).toBeNull();
      expect(escapeEvent.defaultPrevented).toBe(false);
      expect(s.selection.size).toBe(2);
    } finally {
      disposeShortcuts();
    }
  });

  it('gameplay 水平翻转时 activeRect 逐物件应用堆叠偏移，与实际预览边界一致', () => {
    const objects = [
      createCircle({ id: 'a', x: 250, y: 100, time: 1000 }),
      createCircle({ id: 'b', x: 250, y: 100, time: 1100 }),
      createCircle({ id: 'c', x: 350, y: 100, time: 1200 }),
    ];
    const data = createEmptyBeatmapData();
    data.hitObjects = objects;
    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap);
    const clock = new EditorClock();
    clock.seek(1000);
    const selection = new EditorSelection(beatmap);
    selection.setRange(objects.map(o => o.id));
    const history = new EditorHistory(beatmap);
    const placement = new PlacementController({
      beatmap, history, getDivisor: () => 4, getPlayheadTime: () => clock.currentTime,
      getSliderMultiplier: () => beatmap.data.difficulty.sliderMultiplier,
    });
    placement.setEditMode('objects');
    const host = new EventTarget();
    const root = { dataset: {} as DOMStringMap };
    const canvas = Object.assign(new EventTarget(), {
      dataset: {} as DOMStringMap,
      ownerDocument: { defaultView: host, documentElement: root },
      setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(),
      getBoundingClientRect: () => ({ width: 512 / 0.92, height: 384 / 0.92, left: 0, top: 0 }),
    });
    let preview: GeometryPreview | null = null;
    let overlay: TransformBoxOverlay | null = null;
    attachPlayfieldInteraction(canvas as unknown as HTMLCanvasElement, {
      derived, selection, placement, history, clock,
      getRenderMode: () => 'gameplay', getCircleRadius: () => 28,
      onGeometryPreview: (v) => { preview = v; },
      onTransformBoxOverlay: (v) => { overlay = v; },
    });
    const fire = (type: string, x: number, y: number) => {
      const rect = canvas.getBoundingClientRect();
      canvas.dispatchEvent(Object.assign(new Event(type), {
        pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1,
        clientX: x + (rect.width - 512) / 2, clientY: y + (rect.height - 384) / 2,
      }));
    };
    const startRect = padSelectionBounds(selectedSpatialBounds(derived.objects, selection.ids, 28, derived.circleScale, 'gameplay')!, 1);
    const midY = (startRect.minY + startRect.maxY) / 2;
    fire('pointerdown', startRect.maxX, midY);
    fire('pointermove', startRect.maxX - 200, midY);
    const renderedRect = padSelectionBounds(
      selectedSpatialBounds(applyGeometryPreview(derived, preview!), selection.ids, 28, derived.circleScale, 'gameplay')!,
      1,
    );
    expect(overlay!.activeRect!.minX).toBeCloseTo(renderedRect.minX, 6);
    expect(overlay!.activeRect!.maxX).toBeCloseTo(renderedRect.maxX, 6);
    expect(overlay!.activeRect!.minY).toBeCloseTo(renderedRect.minY, 6);
    expect(overlay!.activeRect!.maxY).toBeCloseTo(renderedRect.maxY, 6);
  });
});

it.each(['web', 'desktop'])('%s 编辑器不再引入或渲染 TransformPopover 且切换细分刷新拖拽预览', client => {
  const source = readFileSync(new URL('../../../' + client + '/src/editor/EditorView.tsx', import.meta.url), 'utf8');
  const canvasWheelSource = readFileSync(new URL('../../../packages/shared/src/editor/useEditorCanvasAndWheel.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  expect(source).not.toMatch(/TransformPopover|transformPopover|rotate-popover|scale-popover|tfInteractingRef|tfBoundsStore/);
  expect(source).toMatch(/useEffect\(\(\) => \{\s*divisorRef\.current = divisor;\s*playfieldInteractionRef\.current\?\.refreshDrag\(\);\s*\}, \[divisor\]\);/);
  const canvasCall = source.match(/useEditorCanvasAndWheel\(\{[\s\S]*?\n {2}\}\);/)?.[0] ?? '';
  expect(canvasCall).toMatch(/\n\s+playfieldInteractionRef,/);
  expect(canvasCall).toMatch(/\n\s+setDivisor,/);
  expect(canvasCall).toMatch(/\n\s+divisorRef,/);
  expect(canvasWheelSource).toMatch(/beatmap\.setEditorField\('beatDivisor', next\);\s*divisorRef\.current = next;\s*playfieldInteractionRef\.current\?\.refreshDrag\(\);\s*setDivisor\(next\);/);
  if (client === 'desktop') {
    expect(source).toMatch(/placement\.setHooks\(\{\s*getDivisor:\s*\(\)\s*=>\s*divisorRef\.current/);
  } else {
    expect(source).toMatch(/new PlacementController\(\{[\s\S]*?getDivisor:\s*\(\)\s*=>\s*divisorRef\.current/);
  }
});

describe('Ctrl / Meta 变换框', () => {
  it.each(['ctrlKey', 'metaKey'])('%s 可悬停和按下全部缩放手柄但不能启动旋转', modifier => {
    const mods = { [modifier]: true };
    for (const [x, y, handle] of [
      [60, 60, 'nw'], [150, 60, 'n'], [240, 60, 'ne'], [240, 150, 'e'],
      [240, 240, 'se'], [150, 240, 's'], [60, 240, 'sw'], [60, 150, 'w'],
    ] as const) {
      const s = setup();
      s.fire('pointermove', x, y, mods);
      expect(s.state.overlay?.hoveredHandle).toBe(handle);
      s.fire('pointerdown', x, y, mods);
      expect(s.state.overlay?.activeHandle).toBe(handle);
      s.fire('pointercancel');
    }
    const s = setup();
    s.fire('pointermove', 260, 150, mods);
    expect(s.state.overlay).toBeNull();
    s.fire('pointerdown', 260, 150, mods);
    s.fire('pointerup', 260, 150, mods);
    expect(s.selection.size).toBe(2);
    expect(s.history.canUndo).toBe(false);
  });

  it.each(['Control', 'Meta'])('%s 拖动中切换立即刷新，缺失修饰键的合成事件保留状态', key => {
    const s = setup([line(200, 100)]);
    s.fire('pointerdown', 240, 100);
    s.fire('pointermove', 290, 100);
    expect(s.state.preview?.objects[0]).toMatchObject({ pixelLength: 140 });
    s.key(key);
    expect(s.state.preview?.controlPoints?.svAt(1000)).toBeCloseTo(1.5);
    s.key(key, false);
    expect(s.state.preview?.controlPoints).toBeUndefined();
    expect(s.state.preview?.objects[0]).toMatchObject({ pixelLength: 140 });
    s.key(key);
    s.fire('pointermove', 190, 100);
    expect(s.state.preview?.objects[0]).toMatchObject({ pixelLength: expect.closeTo(50, 5) });
    s.fire('pointerup', 190, 100);
    expect(s.beatmap.controlPoints.svAt(1000)).toBeCloseTo(0.5);
  });

  it.each(['pointerup', 'buttons0'])('%s 提交一次批处理，预览、重做均维持单段、尾时与 Tick', end => {
    const slider = line(380, 100, 280);
    slider.spanCount = 3;
    const s = setup([slider]);
    const before = s.derived.objects[0];
    const changes = vi.fn();
    s.beatmap.subscribeChanges(changes);
    const execute = vi.spyOn(s.history, 'execute');
    const snap = vi.spyOn(s.placement, 'snapSliderLength');
    s.fire('pointerdown', 420, 100, { ctrlKey: true });
    s.fire('pointermove', 550, 100);
    const preview = applyGeometryPreview(s.derived, s.state.preview)[0];
    expect(preview.path?.distance).toBeCloseTo(410, 4);
    expect(preview.spanDuration).toBeCloseTo(before.spanDuration, 8);
    expect(preview.endTime).toBeCloseTo(before.endTime, 8);
    expect(preview.events?.map(e => e.time)).toEqual(before.events?.map(e => expect.closeTo(e.time, 5)));
    expect(changes).not.toHaveBeenCalled();
    expect(s.beatmap.controlPoints.rows).toHaveLength(0);
    if (end === 'pointerup') s.fire('pointerup', 550, 100);
    else s.fire('pointermove', 600, 100, { buttons: 0 });
    expect(snap).not.toHaveBeenCalled();
    expect(execute.mock.calls[0][0]).toBeInstanceOf(CommandGroup);
    expect(s.history.undoLabel).toBe('缩放选区');
    expect(changes).toHaveBeenCalledTimes(1);
    const rows = structuredClone(s.beatmap.controlPoints.rows);
    expect(rows.map(r => r.time)).toEqual([1000, Math.round(before.endTime)]);
    expect(slider.pixelLength).toBeCloseTo(410, 4);
    expect(s.derived.objects[0].endTime).toBeCloseTo(before.endTime, 8);
    s.history.undo();
    expect(s.history.canUndo).toBe(false);
    expect(changes).toHaveBeenCalledTimes(2);
    expect(slider.pixelLength).toBe(280);
    expect(s.beatmap.controlPoints.rows).toHaveLength(0);
    s.history.redo();
    expect(changes).toHaveBeenCalledTimes(3);
    expect(s.beatmap.controlPoints.rows).toEqual(rows);
    expect(slider.pixelLength).toBeCloseTo(410, 4);
    expect(s.derived.objects[0].endTime).toBeCloseTo(before.endTime, 8);
  });

  it('连续 Ctrl 缩放复用头尾行，更新命令和几何可逐步撤销与重做', () => {
    const slider = line(200, 100);
    const s = setup([slider]);
    const endTime = s.derived.objects[0].endTime;
    const changes = vi.fn();
    s.beatmap.subscribeChanges(changes);
    s.fire('pointerdown', 240, 100, { ctrlKey: true });
    s.fire('pointerup', 340, 100);
    const first = structuredClone(s.beatmap.controlPoints.rows);
    expect(first).toHaveLength(2);
    expect(first[0].beatLength).toBeCloseTo(-50);
    s.fire('pointerdown', 340, 100);
    s.fire('pointerup', 190, 100, { ctrlKey: true });
    expect(changes).toHaveBeenCalledTimes(2);
    expect(slider.pixelLength).toBeCloseTo(50);
    expect(s.beatmap.controlPoints.rows).toEqual([{ ...first[0], beatLength: -200 }, first[1]]);
    expect(s.derived.objects[0].endTime).toBeCloseTo(endTime, 9);
    s.history.undo();
    expect(s.beatmap.controlPoints.rows).toEqual(first);
    expect(slider.pixelLength).toBeCloseTo(200);
    s.history.undo();
    expect(s.beatmap.controlPoints.rows).toEqual([]);
    expect(slider.pixelLength).toBeCloseTo(100);
    s.history.redo();
    s.history.redo();
    expect(changes).toHaveBeenCalledTimes(6);
    expect(s.beatmap.controlPoints.rows).toEqual([{ ...first[0], beatLength: -200 }, first[1]]);
    expect(slider.pixelLength).toBeCloseTo(50);
  });

  it('显式指针修饰键覆盖键盘状态，取消与旋转中按 Ctrl 不写绿线', () => {
    const s = setup([line(200, 100)]);
    s.fire('pointerdown', 240, 100);
    s.fire('pointermove', 290, 100, { metaKey: true });
    expect(s.state.preview?.controlPoints).toBeDefined();
    s.fire('pointerup', 290, 100, { metaKey: false });
    expect(s.beatmap.getObject('slider')).toMatchObject({ pixelLength: 140 });
    s.history.undo();
    s.fire('pointerdown', 240, 100, { ctrlKey: true });
    s.fire('pointermove', 290, 100);
    s.fire('pointercancel');
    expect(s.history.canUndo).toBe(false);
    s.fire('pointerdown', 260, 100);
    s.key('Control');
    s.fire('pointermove', 150, 210);
    expect(s.state.overlay?.rotationDeg).toBeCloseTo(90);
    s.fire('pointerup', 150, 210, { ctrlKey: true });
    expect(s.history.undoLabel).toBe('旋转选区');
    expect(s.beatmap.controlPoints.rows).toEqual([]);
  });

  it('Ctrl 命中与手柄重叠的内部锚点时优先切换红锚点', () => {
    const slider = line(300, 100);
    slider.curvePoints.splice(1, 0, { x: 240, y: 100 });
    const s = setup([slider]);
    s.fire('pointermove', 240, 100, { ctrlKey: true });
    expect(s.state.overlay).toBeNull();
    s.fire('pointerdown', 240, 100, { ctrlKey: true });
    expect(s.history.undoLabel).toBe('切换滑条红锚点');
    expect(s.state.overlay).toBeNull();
  });

  it.each([
    [false, 1200], [true, 1200], [false, 1000.75],
  ] as const)('交错滑条选中状态 %s 起点 %s 预览和提交均保持原时值', (selected, time) => {
    const a = line(200, 100);
    const b = { ...line(100, 200), id: 'vertical', time };
    const s = setup([a, b]);
    s.history.execute(new AddTimingPointCommand({
      time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0,
    }));
    if (!selected) s.selection.select(a.id);
    const y = selected ? 150 : 100;
    const before = s.derived.objects.map(item => item.endTime);
    s.fire('pointerdown', 240, y, { ctrlKey: true });
    s.fire('pointermove', 340, y, { ctrlKey: true });
    const preview = applyGeometryPreview(s.derived, s.state.preview);
    expect(preview[0].path?.distance).toBeCloseTo(200, 8);
    s.fire('pointerup', 340, y, { ctrlKey: true });
    for (const [i, item] of s.derived.objects.entries()) {
      expect(item.endTime).toBeCloseTo(before[i], 9);
      expect(preview[i].endTime).toBeCloseTo(item.endTime, 9);
      expect(preview[i].events).toEqual(item.events);
    }
    expect(s.beatmap.controlPoints.rows.map(r => r.time)).toEqual([0, 1000, time]);
  });

  it('重合末点 Ctrl 缩放 1.5 倍时预览、提交和重做的尾时均取整到 1323ms', () => {
    const slider = line(205, 100, 150);
    slider.curvePoints.push({ x: 205, y: 100 });
    const s = setup([slider]);
    s.history.execute(new AddTimingPointCommand({
      time: 0, beatLength: 430, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0,
    }));
    expect(s.derived.objects[0].endTime).toBe(1322.5);
    s.fire('pointerdown', 245, 100, { ctrlKey: true });
    s.fire('pointermove', 297.5, 100, { ctrlKey: true });
    const [preview] = applyGeometryPreview(s.derived, s.state.preview);
    expect(preview.path?.distance).toBeCloseTo(157.500006008, 8);
    s.fire('pointerup', 297.5, 100, { ctrlKey: true });
    const committed = s.derived.objects[0];
    expect(s.beatmap.controlPoints.rows.map(r => r.time)).toEqual([0, 1000, 1323]);
    s.history.undo();
    expect(slider.pixelLength).toBe(150);
    s.history.redo();
    for (const item of [preview, committed, s.derived.objects[0]]) {
      expect(Math.round(item.endTime)).toBe(1323);
      expect(item.endTime).toBeCloseTo(1322.5, 9);
      expect(item.path?.distance).toBeCloseTo(slider.pixelLength!, 9);
    }
  });

  it('虚拟时间点重算未替换滑条的时值与事件，不污染原模型', () => {
    const s = setup([line(380, 100, 280)]);
    const base = s.derived.objects[0];
    const controlPoints = new ControlPoints([{
      time: 1000, beatLength: -50, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: false, effects: 0,
    }]);
    const [preview] = applyGeometryPreview(s.derived, { objects: [], controlPoints });
    expect(preview.spanDuration).toBeCloseTo(base.spanDuration / 2, 9);
    expect(preview.events?.find(e => e.type === 'tail')?.time).toBeCloseTo(preview.time + base.spanDuration / 2, 9);
    expect(s.derived.objects[0]).toBe(base);
    expect(s.beatmap.controlPoints.rows).toEqual([]);
  });

  it.each(['Control', 'Meta'])('松开一侧 %s 时另一侧仍按下，继续保时值预览', key => {
    const s = setup([line(200, 100)]);
    s.fire('pointerdown', 240, 100);
    s.fire('pointermove', 290, 100);
    s.key(key);
    s.key(key);
    s.host.dispatchEvent(Object.assign(new Event('keyup'), {
      key, ctrlKey: key === 'Control', metaKey: key === 'Meta',
    }));
    expect(s.state.preview?.controlPoints?.svAt(1000)).toBeCloseTo(1.5);
    s.key(key, false);
    expect(s.state.preview?.controlPoints).toBeUndefined();
    expect(s.state.preview?.objects[0]).toMatchObject({ pixelLength: 140 });
  });

  it.each([true, false])('buttons=0 兜底沿用末次有效拖动的 Ctrl 状态 %s', ctrlKey => {
    const slider = line(200, 100);
    const s = setup([slider]);
    s.fire('pointerdown', 240, 100, { ctrlKey });
    s.fire('pointermove', 290, 100, { ctrlKey });
    const preview = applyGeometryPreview(s.derived, s.state.preview)[0];
    s.fire('pointermove', 400, 100, { buttons: 0, ctrlKey: !ctrlKey, shiftKey: true });
    expect(slider.pixelLength).toBeCloseTo(preview.path!.distance, 9);
    expect(s.derived.objects[0].endTime).toBeCloseTo(preview.endTime, 9);
    expect(s.beatmap.controlPoints.svAt(1000)).toBeCloseTo(ctrlKey ? 1.5 : 1);
  });
});
