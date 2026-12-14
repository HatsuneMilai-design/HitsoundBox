// 模型事件批处理（2026-10-08 性能整改）：一次同步批量编辑（事务内 N 条命令 / 撤销重做复合步）
// 期间模型事件先缓存，结束时按类型合并（物件列表拼接去重、首次出现顺序）一次派发——
// 派生状态（滑条几何 + 堆叠）只重算一次。修复前：全选 645 物件按 W = 1113 次全量重算、页面卡 1s。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap, type EditorBeatmapEvent } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitObject, type TimingPointRow } from '@/editor/beatmap/types';
import { AddObjectCommand, RemoveObjectsCommand, SetHitSoundCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { applyOpsAsTransaction, setAdditionOps, uniformSliderFlagOps } from '@/editor/hitsound/soundEditOps';
import { createCircle, createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import type { Slider } from '@/editor/beatmap/types';

const red: TimingPointRow = {
  time: 0,
  beatLength: 500,
  meter: 4,
  sampleSet: 'normal',
  sampleIndex: 0,
  volume: 100,
  uninherited: true,
  effects: 0,
};

function makeBeatmap(circles: number, sliders: number) {
  const data = createEmptyBeatmapData();
  data.timingPoints = [{ ...red }];
  for (let i = 0; i < circles; i++) data.hitObjects.push(createCircle({ id: `c${i}`, x: 100, y: 100, time: 1000 + i * 100 }));
  for (let i = 0; i < sliders; i++) {
    data.hitObjects.push(
      createSlider({
        id: `s${i}`,
        x: 100,
        y: 100,
        time: 100000 + i * 1000,
        spanCount: 2,
        curvePoints: [
          { x: 100, y: 100, type: 'B' },
          { x: 200, y: 150 },
          { x: 300, y: 100 },
        ],
        pixelLength: 220,
      }),
    );
  }
  return new EditorBeatmap(data);
}

function recordEvents(bm: EditorBeatmap) {
  const events: EditorBeatmapEvent[] = [];
  bm.subscribe((e) => events.push(e));
  return events;
}

describe('EditorBeatmap.beginBatch / endBatch', () => {
  it('批内不派发；结束时同类事件合并为一条（物件列表拼接、去重、首次出现顺序）', () => {
    const bm = makeBeatmap(3, 0);
    const events = recordEvents(bm);
    const [a, b, c] = bm.objects;
    bm.beginBatch();
    bm.setHitSound(a.id, { whistle: true, finish: false, clap: false });
    bm.setHitSound(b.id, { whistle: true, finish: false, clap: false });
    bm.setNewCombo(c.id, true); // objects-updated + combo-recalculated
    bm.setHitSound(a.id, { whistle: false, finish: false, clap: false }); // a 重复
    expect(events).toHaveLength(0);
    bm.endBatch();
    expect(events.map((e) => e.type)).toEqual(['objects-updated', 'combo-recalculated']);
    const updated = events[0] as { objects: HitObject[] };
    expect(updated.objects).toEqual([a, b, c]);
  });

  it('嵌套：只在最外层结束时派发；批外照常同步派发', () => {
    const bm = makeBeatmap(2, 0);
    const events = recordEvents(bm);
    bm.beginBatch();
    bm.beginBatch();
    bm.setHitSound(bm.objects[0].id, { whistle: true, finish: false, clap: false });
    bm.endBatch();
    expect(events).toHaveLength(0);
    bm.endBatch();
    expect(events).toHaveLength(1);
    bm.setHitSound(bm.objects[1].id, { whistle: true, finish: false, clap: false });
    expect(events).toHaveLength(2);
  });

  it('增删合并：removed / added 各自拼接，保留首次出现顺序', () => {
    const bm = makeBeatmap(2, 0);
    const events = recordEvents(bm);
    const extra = createCircle({ id: 'x', x: 0, y: 0, time: 50 });
    bm.beginBatch();
    bm.removeObjects([bm.objects[0].id]);
    bm.addObject(extra);
    bm.removeObjects([bm.objects[1].id]);
    bm.endBatch();
    expect(events.map((e) => e.type)).toEqual(['objects-removed', 'combo-recalculated', 'objects-added']);
    expect((events[0] as { objects: HitObject[] }).objects.map((o) => o.id)).toEqual(['c0', 'c1']);
  });

  it('endBatch 无匹配 beginBatch → 抛错', () => {
    expect(() => makeBeatmap(1, 0).endBatch()).toThrow();
  });
});

describe('EditorHistory：批量执行 / 撤销重做只让派生状态重算一次', () => {
  function setup() {
    const bm = makeBeatmap(200, 50);
    const history = new EditorHistory(bm);
    const derived = new EditorDerivedState(bm);
    let notified = 0;
    derived.subscribe(() => notified++);
    return { bm, history, derived, count: () => notified, reset: () => (notified = 0) };
  }

  it('applyOpsAsTransaction（全选按 W 的同款命令批）：派生状态通知 1 次', () => {
    const { bm, history, count } = setup();
    const circles = bm.objects.filter((o) => o.kind === 'circle');
    const sliders = bm.objects.filter((o) => o.kind === 'slider') as Slider[];
    const ops = [...setAdditionOps(circles, 'whistle', true), ...sliders.flatMap((s) => uniformSliderFlagOps(s, 'whistle', true))];
    expect(ops.length).toBeGreaterThan(300);
    applyOpsAsTransaction(history, '切换 Addition', ops);
    expect(count()).toBe(1);
    expect(bm.objects.filter((o) => o.kind === 'circle').every((o) => o.hitSound.whistle)).toBe(true);
    expect(history.undoLabel).toBe('切换 Addition');
  });

  it('撤销 / 重做复合步：各通知 1 次，数据正确往返', () => {
    const { bm, history, count, reset } = setup();
    const circles = bm.objects.filter((o) => o.kind === 'circle');
    applyOpsAsTransaction(history, '切换 Addition', setAdditionOps(circles, 'clap', true));
    reset();
    history.undo();
    expect(count()).toBe(1);
    expect(bm.objects.some((o) => o.hitSound.clap)).toBe(false);
    reset();
    history.redo();
    expect(count()).toBe(1);
    expect(bm.objects.filter((o) => o.kind === 'circle').every((o) => o.hitSound.clap)).toBe(true);
  });

  it('executeBatch：多条增删命令一次通知；派生状态读到最终结果', () => {
    const { bm, history, derived, count } = setup();
    const before = bm.objects.length;
    history.begin('粘贴');
    history.executeBatch([
      new AddObjectCommand(createCircle({ id: 'p1', x: 10, y: 10, time: 10 })),
      new AddObjectCommand(createCircle({ id: 'p2', x: 20, y: 20, time: 20 })),
      new RemoveObjectsCommand([bm.objects[5]]),
    ]);
    history.end();
    expect(count()).toBe(1);
    expect(derived.objects).toHaveLength(before + 1);
    expect(derived.objects[0].object.id).toBe('p1');
  });

  it('单条 execute（批外）照旧同步通知', () => {
    const { bm, history, count } = setup();
    history.execute(new SetHitSoundCommand(bm.objects[0].id, bm.objects[0].hitSound, { whistle: true, finish: false, clap: false }));
    expect(count()).toBe(1);
  });
});

it('replaces the entire map with one derived recomputation while keeping individual notifications', () => {
  const bm = makeBeatmap(4, 3);
  const derived = new EditorDerivedState(bm);
  const before = derived.revision;
  const events = recordEvents(bm);
  bm.replaceData(makeBeatmap(2, 1).data);
  expect(derived.revision).toBe(before + 1);
  expect(derived.objects).toHaveLength(3);
  expect(events.map(e => e.type)).toEqual(['objects-removed', 'objects-added', 'control-points-changed', 'sample-files-changed', 'bookmarks-changed', 'combo-recalculated']);
  derived.dispose();
});
