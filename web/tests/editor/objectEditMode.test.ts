import { describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import {
  AddObjectCommand,
  MoveObjectsCommand,
  RemoveObjectsCommand,
  SetHitSampleCommand,
  SetHitSoundCommand,
  SetObjectTimeCommand,
  SetSliderSpanCountCommand,
  type EditorCommand,
} from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { createCircle, createSlider } from '@/editor/objects/hitObject';

function fixture() {
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  const circle = createCircle({ x: 64, y: 96, time: 1000 });
  const slider = createSlider({
    x: 128, y: 128, time: 2000, pixelLength: 100,
    curvePoints: [{ x: 128, y: 128, type: 'L' }, { x: 228, y: 128 }],
  });
  beatmap.addObject(circle);
  beatmap.addObject(slider);
  const history = new EditorHistory(beatmap);
  return { beatmap, circle, slider, history };
}

describe('音效专注模式的历史操作边界', () => {
  it.each(['add', 'remove', 'move', 'time', 'repeat'] as const)('专注模式拒绝 %s，既不改图也不置脏或清除 redo', (operation) => {
    const { beatmap, circle, slider, history } = fixture();
    history.execute(new SetHitSoundCommand(circle.id, circle.hitSound, { whistle: true, finish: false, clap: false }));
    history.undo();
    history.markSaved();
    history.setObjectEditingEnabled(false);
    const before = structuredClone(beatmap.objects);
    const commands: Record<typeof operation, EditorCommand> = {
      add: new AddObjectCommand(createCircle({ x: 400, y: 200, time: 3000 })),
      remove: new RemoveObjectsCommand([circle, slider]),
      move: new MoveObjectsCommand([{ id: slider.id, from: { x: slider.x, y: slider.y }, to: { x: 300, y: 240 } }]),
      time: new SetObjectTimeCommand(circle.id, circle.time, 1250),
      repeat: new SetSliderSpanCountCommand(slider.id, 1, 3),
    };
    const changed = vi.fn();
    history.subscribe(changed);
    history.execute(commands[operation]);
    expect(beatmap.objects).toEqual(before);
    expect(history.dirty).toBe(false);
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });

  it('专注模式保留音效与样本编辑，及其整组撤销和重做', () => {
    const { beatmap, circle, history } = fixture();
    history.setObjectEditingEnabled(false);
    const original = structuredClone(circle);
    history.begin('修改音效');
    history.executeBatch([
      new SetHitSoundCommand(circle.id, circle.hitSound, { whistle: true, finish: false, clap: true }),
      new SetHitSampleCommand(circle.id, circle.hitSample, { ...circle.hitSample, normalSet: 'soft', volume: 60 }),
    ]);
    history.end();
    expect(history.canUndo).toBe(true);
    expect(beatmap.getObject(circle.id)?.hitSample).toMatchObject({ normalSet: 'soft', volume: 60 });
    history.undo();
    expect(beatmap.getObject(circle.id)).toEqual(original);
    history.redo();
    expect(beatmap.getObject(circle.id)?.hitSound).toEqual({ whistle: true, finish: false, clap: true });
    expect(beatmap.getObject(circle.id)?.x).toBe(original.x);
  });

  it('切回专注不能撤销或重做几何步骤，重新开启物件模式恢复原历史', () => {
    const { beatmap, circle, history } = fixture();
    history.execute(new RemoveObjectsCommand([circle]));
    history.setObjectEditingEnabled(false);
    expect(history.canUndo).toBe(false);
    history.undo();
    expect(beatmap.getObject(circle.id)).toBeUndefined();
    history.setObjectEditingEnabled(true);
    history.undo();
    expect(beatmap.getObject(circle.id)).toBeDefined();
    history.setObjectEditingEnabled(false);
    expect(history.canRedo).toBe(false);
    history.redo();
    expect(beatmap.getObject(circle.id)).toBeDefined();
    history.setObjectEditingEnabled(true);
    history.redo();
    expect(beatmap.getObject(circle.id)).toBeUndefined();
  });

  it('混合嵌套事务传播几何标记，不能从音效专注模式局部回放', () => {
    const { beatmap, circle, history } = fixture();
    const original = structuredClone(circle);
    history.begin('移动并加音效');
    history.execute(new SetHitSoundCommand(circle.id, circle.hitSound, { whistle: true, finish: true, clap: false }));
    history.begin('移动');
    history.execute(new MoveObjectsCommand([{ id: circle.id, from: { x: circle.x, y: circle.y }, to: { x: 256, y: 192 } }]));
    history.end();
    history.end();
    history.setObjectEditingEnabled(false);
    history.undo();
    expect(beatmap.getObject(circle.id)).toMatchObject({ x: 256, y: 192, hitSound: { whistle: true, finish: true } });
    history.setObjectEditingEnabled(true);
    history.undo();
    expect(beatmap.getObject(circle.id)).toEqual(original);
    history.setObjectEditingEnabled(false);
    history.redo();
    expect(beatmap.getObject(circle.id)).toEqual(original);
    history.setObjectEditingEnabled(true);
    history.redo();
    expect(beatmap.getObject(circle.id)).toMatchObject({ x: 256, y: 192, hitSound: { whistle: true, finish: true } });
  });

  it('音效撤销到几何步骤时停下，不越过它修改更早的历史', () => {
    const { circle, history } = fixture();
    history.execute(new MoveObjectsCommand([{ id: circle.id, from: { x: circle.x, y: circle.y }, to: { x: 200, y: 200 } }]));
    history.execute(new SetHitSoundCommand(circle.id, circle.hitSound, { whistle: true, finish: false, clap: false }));
    history.setObjectEditingEnabled(false);
    expect(history.canUndo).toBe(true);
    history.undo();
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(true);
    history.undo();
    expect(circle.x).toBe(200);
    history.redo();
    expect(circle.hitSound.whistle).toBe(true);
  });

  it('物件模式允许新增、移动和删除，且滑条整条移动的历史可逆', () => {
    const { beatmap, slider, history } = fixture();
    history.setObjectEditingEnabled(false);
    history.setObjectEditingEnabled(true);
    const added = createCircle({ x: 300, y: 200, time: 4000 });
    const originalPoints = structuredClone(slider.curvePoints);
    history.execute(new AddObjectCommand(added));
    history.execute(new MoveObjectsCommand([{ id: slider.id, from: { x: slider.x, y: slider.y }, to: { x: 148, y: 158 } }]));
    expect(slider.curvePoints).toEqual(originalPoints.map((point) => ({ ...point, x: point.x + 20, y: point.y + 30 })));
    history.execute(new RemoveObjectsCommand([added]));
    expect(beatmap.getObject(added.id)).toBeUndefined();
    history.undo();
    history.undo();
    expect(slider.curvePoints).toEqual(originalPoints);
    expect(beatmap.getObject(added.id)).toBeDefined();
    history.undo();
    expect(beatmap.getObject(added.id)).toBeUndefined();
  });
});
