import { describe, expect, it } from 'vitest';
import type { TimingPointRow } from '@/editor/beatmap/types';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { createCircle } from '@/editor/objects/hitObject';
import {
  AddObjectCommand,
  AddTimingPointCommand,
  MoveObjectsCommand,
  RemoveObjectsCommand,
  RemoveTimingPointCommand,
  SetDifficultyFieldCommand,
  SetHitSampleCommand,
  SetHitSoundCommand,
  SetMetadataFieldCommand,
  SetNewComboCommand,
  SetObjectTimeCommand,
  UpdateTimingPointCommand,
} from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';

function row(time: number, beatLength: number, overrides: Partial<TimingPointRow> = {}): TimingPointRow {
  return {
    time,
    beatLength,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 0,
    uninherited: beatLength > 0,
    effects: 0,
    ...overrides,
  };
}

function setup(): { bm: EditorBeatmap; history: EditorHistory } {
  const bm = new EditorBeatmap(createEmptyBeatmapData());
  return { bm, history: new EditorHistory(bm) };
}

describe('基础 do / undo / redo', () => {
  it('服务器纠正谱面时丢弃旧命令，同时允许当前拖动事务正常结束', () => {
    const { bm, history } = setup();
    history.execute(new AddObjectCommand(createCircle({ x: 0, y: 0, time: 10 })));
    history.begin('drag');
    history.execute(new AddObjectCommand(createCircle({ x: 1, y: 1, time: 20 })));
    bm.replaceData(createEmptyBeatmapData());
    history.discardReplacedModelCommands();
    history.end();
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
    expect(history.dirty).toBe(true);
    expect(bm.objects).toHaveLength(0);
  });
  it('AddObject：do 加入、undo 移除、redo 再加回', () => {
    const { bm, history } = setup();
    const c = createCircle({ x: 10, y: 20, time: 100 });
    history.execute(new AddObjectCommand(c));
    expect(bm.objects.map((o) => o.id)).toEqual([c.id]);
    history.undo();
    expect(bm.objects).toHaveLength(0);
    history.redo();
    expect(bm.objects.map((o) => o.id)).toEqual([c.id]);
  });

  it('新命令入栈截断 redo 尾', () => {
    const { history } = setup();
    history.execute(new AddObjectCommand(createCircle({ x: 0, y: 0, time: 0 })));
    history.undo();
    expect(history.canRedo).toBe(true);
    history.execute(new AddObjectCommand(createCircle({ x: 0, y: 0, time: 50 })));
    expect(history.canRedo).toBe(false);
  });

  it('undoLabel / redoLabel 暴露栈顶命令标签', () => {
    const { history } = setup();
    expect(history.undoLabel).toBeUndefined();
    history.execute(new AddObjectCommand(createCircle({ x: 0, y: 0, time: 0 })));
    expect(history.undoLabel).toBe('添加物件');
    history.undo();
    expect(history.redoLabel).toBe('添加物件');
  });
});

describe('RemoveObjects 携带被删深拷贝', () => {
  it('undo 恢复原位，且恢复的是深拷贝（之后改原件不影响历史）', () => {
    const { bm, history } = setup();
    const a = createCircle({ x: 1, y: 2, time: 100 });
    const b = createCircle({ x: 3, y: 4, time: 200 });
    bm.addObject(a);
    bm.addObject(b);
    history.execute(new RemoveObjectsCommand([a, b]));
    expect(bm.objects).toHaveLength(0);
    // 删除后篡改原对象引用，不应影响历史里的深拷贝
    a.x = 999;
    history.undo();
    expect(bm.objects.map((o) => o.id)).toEqual([a.id, b.id]);
    expect(bm.objects[0].x).toBe(1);
  });

  it('等时物件删除后 undo 保持原始相对顺序', () => {
    const { bm, history } = setup();
    const a = createCircle({ x: 0, y: 0, time: 100 });
    const b = createCircle({ x: 0, y: 0, time: 100 });
    const c = createCircle({ x: 0, y: 0, time: 100 });
    for (const o of [a, b, c]) bm.addObject(o);
    history.execute(new RemoveObjectsCommand([a, c]));
    expect(bm.objects.map((o) => o.id)).toEqual([b.id]);
    history.undo();
    expect(bm.objects.map((o) => o.id)).toEqual([a.id, b.id, c.id]);
  });

  it('redo 再次删除', () => {
    const { bm, history } = setup();
    const a = createCircle({ x: 0, y: 0, time: 100 });
    bm.addObject(a);
    history.execute(new RemoveObjectsCommand([a]));
    history.undo();
    history.redo();
    expect(bm.objects).toHaveLength(0);
  });
});

describe('移动 / 改时间 / newCombo / hitsound', () => {
  it('MoveObjects 一次移动多物件，undo 全部还原', () => {
    const { bm, history } = setup();
    const a = createCircle({ x: 0, y: 0, time: 0 });
    const b = createCircle({ x: 10, y: 10, time: 50 });
    bm.addObject(a);
    bm.addObject(b);
    history.execute(
      new MoveObjectsCommand([
        { id: a.id, from: { x: 0, y: 0 }, to: { x: 100, y: 200 } },
        { id: b.id, from: { x: 10, y: 10 }, to: { x: 110, y: 210 } },
      ]),
    );
    expect([a.x, a.y, b.x, b.y]).toEqual([100, 200, 110, 210]);
    history.undo();
    expect([a.x, a.y, b.x, b.y]).toEqual([0, 0, 10, 10]);
  });

  it('SetObjectTime 重排序，undo 还原时间与顺序', () => {
    const { bm, history } = setup();
    const a = createCircle({ x: 0, y: 0, time: 100 });
    const b = createCircle({ x: 0, y: 0, time: 300 });
    bm.addObject(a);
    bm.addObject(b);
    history.execute(new SetObjectTimeCommand(a.id, 100, 500));
    expect(bm.objects.map((o) => o.id)).toEqual([b.id, a.id]);
    history.undo();
    expect(a.time).toBe(100);
    expect(bm.objects.map((o) => o.id)).toEqual([a.id, b.id]);
  });

  it('SetNewCombo 翻转标记并触发 combo 重算，undo 还原', () => {
    const { bm, history } = setup();
    const a = createCircle({ x: 0, y: 0, time: 0 });
    const b = createCircle({ x: 0, y: 0, time: 100 });
    bm.addObject(a);
    bm.addObject(b);
    history.execute(new SetNewComboCommand(b.id, false, true));
    expect(bm.comboInfoOf(b)?.comboIndex).toBe(2);
    history.undo();
    expect(b.newCombo).toBe(false);
    expect(bm.comboInfoOf(b)?.comboIndex).toBe(1);
  });

  it('SetHitSound / SetHitSample 往返', () => {
    const { bm, history } = setup();
    const a = createCircle({ x: 0, y: 0, time: 0 });
    bm.addObject(a);
    const fromSound = { ...a.hitSound };
    const toSound = { whistle: true, finish: false, clap: true };
    history.execute(new SetHitSoundCommand(a.id, fromSound, toSound));
    expect(a.hitSound).toEqual(toSound);
    history.undo();
    expect(a.hitSound).toEqual(fromSound);

    const fromSample = { ...a.hitSample };
    const toSample = { normalSet: 'soft' as const, additionSet: 'drum' as const, customIndex: 2, volume: 80 };
    history.execute(new SetHitSampleCommand(a.id, fromSample, toSample));
    expect(a.hitSample).toEqual(toSample);
    history.undo();
    expect(a.hitSample.volume).toBe(0);
  });
});

describe('timing 命令', () => {
  it('AddTimingPoint / RemoveTimingPoint 往返', () => {
    const { bm, history } = setup();
    const r = row(0, 500);
    history.execute(new AddTimingPointCommand(r));
    expect(bm.controlPoints.timingPointAt(0).beatLength).toBe(500);
    history.undo();
    expect(bm.controlPoints.rows).toHaveLength(0);

    history.execute(new AddTimingPointCommand(r));
    history.execute(new RemoveTimingPointCommand(r));
    expect(bm.controlPoints.rows).toHaveLength(0);
    history.undo();
    expect(bm.controlPoints.timingPointAt(0).beatLength).toBe(500);
  });

  it('UpdateTimingPoint 替换行，undo 还原', () => {
    const { bm, history } = setup();
    const before = row(0, 500);
    const after = row(0, 250, { meter: 3 });
    bm.addTimingPoint(before);
    history.execute(new UpdateTimingPointCommand(before, after));
    expect(bm.controlPoints.timingPointAt(0).beatLength).toBe(250);
    expect(bm.controlPoints.timingPointAt(0).meter).toBe(3);
    history.undo();
    expect(bm.controlPoints.timingPointAt(0).beatLength).toBe(500);
  });
});

describe('元数据 / 难度字段命令', () => {
  it('SetMetadataField 往返', () => {
    const { bm, history } = setup();
    history.execute(new SetMetadataFieldCommand('title', '', '夜航星'));
    expect(bm.data.metadata.title).toBe('夜航星');
    history.undo();
    expect(bm.data.metadata.title).toBe('');
  });

  it('SetDifficultyField 应用 clamp（od 12 → 10），undo 还原', () => {
    const { bm, history } = setup();
    history.execute(new SetDifficultyFieldCommand('od', 5, 12));
    expect(bm.data.difficulty.od).toBe(10);
    history.undo();
    expect(bm.data.difficulty.od).toBe(5);
  });
});

describe('事务（拖拽折叠）', () => {
  it('begin/end 内多次操作折叠为一步', () => {
    const { bm, history } = setup();
    const a = createCircle({ x: 0, y: 0, time: 0 });
    bm.addObject(a);
    history.begin('拖拽');
    history.execute(new MoveObjectsCommand([{ id: a.id, from: { x: 0, y: 0 }, to: { x: 10, y: 0 } }]));
    history.execute(new MoveObjectsCommand([{ id: a.id, from: { x: 10, y: 0 }, to: { x: 20, y: 0 } }]));
    history.execute(new MoveObjectsCommand([{ id: a.id, from: { x: 20, y: 0 }, to: { x: 30, y: 5 } }]));
    history.end();
    expect(a.x).toBe(30);
    history.undo();
    expect([a.x, a.y]).toEqual([0, 0]);
    expect(history.canUndo).toBe(false);
    history.redo();
    expect([a.x, a.y]).toEqual([30, 5]);
  });

  it('事务内无操作则不入栈', () => {
    const { history } = setup();
    history.begin();
    history.end();
    expect(history.canUndo).toBe(false);
  });

  it('嵌套事务引用计数，最外层 end 才入栈', () => {
    const { bm, history } = setup();
    const a = createCircle({ x: 0, y: 0, time: 0 });
    bm.addObject(a);
    history.begin();
    history.execute(new MoveObjectsCommand([{ id: a.id, from: { x: 0, y: 0 }, to: { x: 5, y: 5 } }]));
    history.begin();
    history.execute(new MoveObjectsCommand([{ id: a.id, from: { x: 5, y: 5 }, to: { x: 9, y: 9 } }]));
    history.end();
    history.end();
    expect(history.canUndo).toBe(true);
    history.undo();
    expect([a.x, a.y]).toEqual([0, 0]);
    expect(history.canUndo).toBe(false);
  });

  it('事务标签取 begin 参数', () => {
    const { bm, history } = setup();
    const a = createCircle({ x: 0, y: 0, time: 0 });
    bm.addObject(a);
    history.begin('拖拽滑条');
    history.execute(new MoveObjectsCommand([{ id: a.id, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }]));
    history.end();
    expect(history.undoLabel).toBe('拖拽滑条');
  });

  it('事务中 undo 抛错', () => {
    const { bm, history } = setup();
    bm.addObject(createCircle({ x: 0, y: 0, time: 0 }));
    history.begin();
    expect(() => history.undo()).toThrow();
    history.end();
  });

  it('end 无匹配 begin 抛错', () => {
    const { history } = setup();
    expect(() => history.end()).toThrow();
  });
});

describe('容量上限与 dirty 标记', () => {
  it('容量 100，超出丢最旧', () => {
    const { bm, history } = setup();
    for (let i = 0; i < 105; i++) {
      history.execute(new AddObjectCommand(createCircle({ x: 0, y: 0, time: i * 100 })));
    }
    let undoCount = 0;
    while (history.canUndo) {
      history.undo();
      undoCount++;
    }
    expect(undoCount).toBe(100);
    // 最旧的 5 步已丢失，对应物件留存
    expect(bm.objects).toHaveLength(5);
  });

  it('dirty：执行/undo/redo 置脏，markSaved 清除', () => {
    const { history } = setup();
    expect(history.dirty).toBe(false);
    history.execute(new AddObjectCommand(createCircle({ x: 0, y: 0, time: 0 })));
    expect(history.dirty).toBe(true);
    history.markSaved();
    expect(history.dirty).toBe(false);
    history.undo();
    expect(history.dirty).toBe(true);
    history.markSaved();
    history.redo();
    expect(history.dirty).toBe(true);
  });
});

describe('订阅（操作落定后通知；UI 刷新 canUndo/canRedo 用）', () => {
  it('execute / undo / redo 后各通知一次，读到的是最终态', () => {
    const { history } = setup();
    const seen: { canUndo: boolean; canRedo: boolean }[] = [];
    history.subscribe(() => seen.push({ canUndo: history.canUndo, canRedo: history.canRedo }));
    history.execute(new AddObjectCommand(createCircle({ x: 0, y: 0, time: 0 })));
    expect(seen.at(-1)).toEqual({ canUndo: true, canRedo: false });
    history.undo();
    expect(seen.at(-1)).toEqual({ canUndo: false, canRedo: true });
    history.redo();
    expect(seen.at(-1)).toEqual({ canUndo: true, canRedo: false });
  });

  it('事务：end 折叠入栈后再通知一次（最终 canUndo=true）', () => {
    const { history } = setup();
    const seen: boolean[] = [];
    history.subscribe(() => seen.push(history.canUndo));
    history.begin('批量');
    history.execute(new AddObjectCommand(createCircle({ x: 0, y: 0, time: 0 })));
    history.execute(new AddObjectCommand(createCircle({ x: 0, y: 0, time: 100 })));
    history.end();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.at(-1)).toBe(true); // 末次通知必为事务落定后的最终态
  });

  it('退订后不再通知', () => {
    const { history } = setup();
    let count = 0;
    const unsub = history.subscribe(() => count++);
    history.execute(new AddObjectCommand(createCircle({ x: 0, y: 0, time: 0 })));
    const after = count;
    unsub();
    history.undo();
    expect(count).toBe(after);
  });
});

describe('history.clear（Phase 8：导入/恢复 = 新基线）', () => {
  it('清空双栈与 dirty；后续可正常 execute/undo', () => {
    const { bm, history } = setup();
    const a = createCircle({ x: 0, y: 0, time: 0 });
    history.execute(new AddObjectCommand(a));
    expect(history.canUndo).toBe(true);
    expect(history.dirty).toBe(true);
    history.clear();
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
    expect(history.dirty).toBe(false);
    const b = createCircle({ x: 10, y: 10, time: 100 });
    history.execute(new AddObjectCommand(b));
    expect(history.canUndo).toBe(true);
    expect(history.dirty).toBe(true);
    history.undo();
    expect(bm.getObject(b.id)).toBeUndefined();
  });
});

describe('markUnsaved（2026-10-08 云端保存：切换难度清栈后，上一难度的改动仍算未保存）', () => {
  it('clear 后 markUnsaved → dirty = true 且通知订阅者；markSaved 清除', () => {
    const history = new EditorHistory(new EditorBeatmap(createEmptyBeatmapData()));
    let notified = 0;
    history.subscribe(() => notified++);
    history.clear();
    expect(history.dirty).toBe(false);
    history.markUnsaved();
    expect(history.dirty).toBe(true);
    expect(notified).toBe(2);
    history.markSaved();
    expect(history.dirty).toBe(false);
  });
});
