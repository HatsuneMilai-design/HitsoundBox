import { describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorSelection } from '@/editor/core/selection';
import { createCircle } from '@/editor/objects/hitObject';

function setup() {
  const bm = new EditorBeatmap(createEmptyBeatmapData());
  const selection = new EditorSelection(bm);
  return { bm, selection };
}

describe('EditorSelection 基本操作', () => {
  it('初始为空', () => {
    const { selection } = setup();
    expect(selection.size).toBe(0);
    expect([...selection.ids]).toEqual([]);
  });

  it('select 单选（替换整个选择集）', () => {
    const { selection } = setup();
    selection.select('a');
    selection.select('b');
    expect([...selection.ids]).toEqual(['b']);
  });

  it('toggle 加选/取消', () => {
    const { selection } = setup();
    selection.toggle('a');
    selection.toggle('b');
    expect(selection.has('a')).toBe(true);
    expect(selection.has('b')).toBe(true);
    selection.toggle('a');
    expect(selection.has('a')).toBe(false);
    expect(selection.has('b')).toBe(true);
  });

  it('add 并入多个', () => {
    const { selection } = setup();
    selection.select('a');
    selection.add(['b', 'c']);
    expect(selection.size).toBe(3);
  });

  it('setRange 整体替换（框选语义）', () => {
    const { selection } = setup();
    selection.select('a');
    selection.setRange(['x', 'y']);
    expect(selection.has('a')).toBe(false);
    expect(selection.has('x')).toBe(true);
    expect(selection.has('y')).toBe(true);
  });

  it('clear 清空', () => {
    const { selection } = setup();
    selection.setRange(['a', 'b']);
    selection.clear();
    expect(selection.size).toBe(0);
  });
});

describe('EditorSelection 订阅事件', () => {
  it('变更时通知，监听器收到当前 id 集', () => {
    const { selection } = setup();
    const listener = vi.fn();
    selection.subscribe(listener);
    selection.select('a');
    expect(listener).toHaveBeenCalledTimes(1);
    expect([...listener.mock.calls[0][0]]).toEqual(['a']);
  });

  it('无实际变化不通知', () => {
    const { selection } = setup();
    selection.select('a');
    const listener = vi.fn();
    selection.subscribe(listener);
    selection.select('a'); // 相同集合
    selection.clear(); // 有变化
    selection.clear(); // 已空，无变化
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('退订后不再通知', () => {
    const { selection } = setup();
    const listener = vi.fn();
    const unsub = selection.subscribe(listener);
    unsub();
    selection.select('a');
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('EditorSelection 与 EditorBeatmap 删除联动', () => {
  it('被删物件自动移出选择集', () => {
    const { bm, selection } = setup();
    const a = createCircle({ x: 0, y: 0, time: 100 });
    const b = createCircle({ x: 10, y: 10, time: 200 });
    bm.addObject(a);
    bm.addObject(b);
    selection.setRange([a.id, b.id]);

    const listener = vi.fn();
    selection.subscribe(listener);
    bm.removeObject(a.id);
    expect(selection.has(a.id)).toBe(false);
    expect(selection.has(b.id)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('批量删除只触发一次选择事件', () => {
    const { bm, selection } = setup();
    const a = createCircle({ x: 0, y: 0, time: 100 });
    const b = createCircle({ x: 10, y: 10, time: 200 });
    bm.addObject(a);
    bm.addObject(b);
    selection.setRange([a.id, b.id]);

    const listener = vi.fn();
    selection.subscribe(listener);
    bm.removeObjects([a.id, b.id]);
    expect(selection.size).toBe(0);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('删除未选中物件不影响选择集、不通知', () => {
    const { bm, selection } = setup();
    const a = createCircle({ x: 0, y: 0, time: 100 });
    const b = createCircle({ x: 10, y: 10, time: 200 });
    bm.addObject(a);
    bm.addObject(b);
    selection.select(a.id);

    const listener = vi.fn();
    selection.subscribe(listener);
    bm.removeObject(b.id);
    expect(selection.has(a.id)).toBe(true);
    expect(listener).not.toHaveBeenCalled();
  });

  it('dispose 后断开联动', () => {
    const { bm, selection } = setup();
    const a = createCircle({ x: 0, y: 0, time: 100 });
    bm.addObject(a);
    selection.select(a.id);
    selection.dispose();
    bm.removeObject(a.id);
    expect(selection.has(a.id)).toBe(true); // 不再同步
  });
});
