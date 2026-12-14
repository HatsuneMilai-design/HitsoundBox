// hitsound 编辑命令测试：节点级（edge sound/edge sets）命令 undo/redo、
// hitsound 复制粘贴（含滑条逐节点；跨类型粘贴降级为物件级）。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type Slider } from '@/editor/beatmap/types';
import {
  SetHitSoundCommand,
  SetSliderEdgeSetsCommand,
  SetSliderEdgeSoundCommand,
} from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { buildPasteHitSoundCommands, copyHitSoundFrom } from '@/editor/hitsound/hitsoundClipboard';
import { createCircle, createSlider } from '@/editor/objects/hitObject';

function setup() {
  const bm = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(bm);
  return { bm, history };
}

function addSlider(bm: EditorBeatmap): Slider {
  const s = createSlider({
    x: 100,
    y: 100,
    time: 1000,
    spanCount: 2,
    curvePoints: [
      { x: 100, y: 100, type: 'L' },
      { x: 300, y: 100 },
    ],
    pixelLength: 200,
  });
  bm.addObject(s);
  return s;
}

describe('SetHitSound / SetHitSample 命令（已存在，回归）', () => {
  it('undo/redo 恢复 flags 与 hitSample', () => {
    const { bm, history } = setup();
    const c = createCircle({ x: 0, y: 0, time: 100 });
    bm.addObject(c);
    history.execute(new SetHitSoundCommand(c.id, c.hitSound, { whistle: true, finish: false, clap: true }));
    expect(bm.getObject(c.id)!.hitSound).toEqual({ whistle: true, finish: false, clap: true });
    history.undo();
    expect(bm.getObject(c.id)!.hitSound).toEqual({ whistle: false, finish: false, clap: false });
    history.redo();
    expect(bm.getObject(c.id)!.hitSound.whistle).toBe(true);
  });
});

describe('滑条节点级命令', () => {
  it('SetSliderEdgeSoundCommand：改指定节点 flags，undo/redo', () => {
    const { bm, history } = setup();
    const s = addSlider(bm);
    const before = s.edgeSounds[1];
    history.execute(new SetSliderEdgeSoundCommand(s.id, 1, before, { whistle: true, finish: true, clap: false }));
    const cur = bm.getObject(s.id) as Slider;
    expect(cur.edgeSounds[1]).toEqual({ whistle: true, finish: true, clap: false });
    expect(cur.edgeSounds[0]).toEqual({ whistle: false, finish: false, clap: false });
    history.undo();
    expect((bm.getObject(s.id) as Slider).edgeSounds[1]).toEqual(before);
    history.redo();
    expect((bm.getObject(s.id) as Slider).edgeSounds[1].finish).toBe(true);
  });

  it('SetSliderEdgeSetsCommand：改指定节点 bank 组，undo/redo', () => {
    const { bm, history } = setup();
    const s = addSlider(bm);
    history.execute(
      new SetSliderEdgeSetsCommand(s.id, 2, s.edgeSets[2], { normalSet: 'drum', additionSet: 'soft' }),
    );
    expect((bm.getObject(s.id) as Slider).edgeSets[2]).toEqual({ normalSet: 'drum', additionSet: 'soft' });
    history.undo();
    expect((bm.getObject(s.id) as Slider).edgeSets[2]).toEqual({
      normalSet: 'normal',
      additionSet: 'normal',
      normalSetInherit: true,
      additionSetInherit: true,
    });
  });

  it('越界节点下标 / 非滑条 → 无操作不报错', () => {
    const { bm, history } = setup();
    const s = addSlider(bm);
    const c = createCircle({ x: 0, y: 0, time: 10 });
    bm.addObject(c);
    bm.setSliderEdgeSound(s.id, 9, { whistle: true, finish: false, clap: false });
    bm.setSliderEdgeSound(c.id, 0, { whistle: true, finish: false, clap: false });
    expect((bm.getObject(s.id) as Slider).edgeSounds.every((f) => !f.whistle)).toBe(true);
    expect(history.canUndo).toBe(false);
  });
});

describe('hitsound 复制粘贴', () => {
  it('圈 → 圈：hitSound + hitSample 深拷贝', () => {
    const { bm, history } = setup();
    const a = createCircle({
      x: 0,
      y: 0,
      time: 100,
      hitSound: { whistle: true, finish: false, clap: true },
      hitSample: { normalSet: 'soft', additionSet: 'drum', customIndex: 2, volume: 65 },
    });
    const b = createCircle({ x: 0, y: 0, time: 200 });
    bm.addObject(a);
    bm.addObject(b);

    const clip = copyHitSoundFrom(a);
    history.begin('粘贴 hitsound');
    for (const cmd of buildPasteHitSoundCommands([b], clip)) history.execute(cmd);
    history.end();

    const tb = bm.getObject(b.id)!;
    expect(tb.hitSound).toEqual(a.hitSound);
    expect(tb.hitSample).toEqual(a.hitSample);
    expect(tb.hitSample).not.toBe(a.hitSample); // 深拷贝
    history.undo();
    expect(bm.getObject(b.id)!.hitSound.whistle).toBe(false);
    expect(bm.getObject(b.id)!.hitSample.normalSet).toBe('normal');
  });

  it('滑条 → 滑条：逐节点 edgeSounds/edgeSets 一并粘贴（目标节点少则截断）', () => {
    const { bm, history } = setup();
    const src = addSlider(bm); // spanCount 2 → 3 节点
    bm.setSliderEdgeSound(src.id, 0, { whistle: true, finish: false, clap: false });
    bm.setSliderEdgeSound(src.id, 1, { whistle: false, finish: true, clap: false });
    bm.setSliderEdgeSets(src.id, 1, { normalSet: 'drum', additionSet: 'drum' });

    const dst = createSlider({
      x: 0,
      y: 0,
      time: 5000,
      spanCount: 1, // 2 节点
      curvePoints: [
        { x: 0, y: 0, type: 'L' },
        { x: 100, y: 0 },
      ],
      pixelLength: 100,
    });
    bm.addObject(dst);

    const clip = copyHitSoundFrom(bm.getObject(src.id)!);
    history.begin('粘贴 hitsound');
    for (const cmd of buildPasteHitSoundCommands([dst], clip)) history.execute(cmd);
    history.end();

    const td = bm.getObject(dst.id) as Slider;
    expect(td.edgeSounds[0].whistle).toBe(true);
    expect(td.edgeSounds[1].finish).toBe(true);
    expect(td.edgeSets[1]).toEqual({ normalSet: 'drum', additionSet: 'drum' });
    expect(td.edgeSounds).toHaveLength(2); // 不越界写入
    history.undo();
    const reverted = bm.getObject(dst.id) as Slider;
    expect(reverted.edgeSounds[0].whistle).toBe(false);
    expect(reverted.edgeSets[1]).toEqual({
      normalSet: 'normal',
      additionSet: 'normal',
      normalSetInherit: true,
      additionSetInherit: true,
    });
  });

  it('滑条 → 圈：只贴物件级；圈 → 滑条：节点不动', () => {
    const { bm, history } = setup();
    const s = addSlider(bm);
    bm.setSliderEdgeSound(s.id, 0, { whistle: true, finish: true, clap: true });
    bm.setHitSound(s.id, { whistle: false, finish: true, clap: false });
    const c = createCircle({ x: 0, y: 0, time: 200 });
    bm.addObject(c);

    // slider → circle
    const clipFromSlider = copyHitSoundFrom(bm.getObject(s.id)!);
    for (const cmd of buildPasteHitSoundCommands([c], clipFromSlider)) history.execute(cmd);
    expect(bm.getObject(c.id)!.hitSound).toEqual({ whistle: false, finish: true, clap: false });

    // circle → slider：只动本体
    bm.setHitSound(c.id, { whistle: true, finish: false, clap: true });
    const clipFromCircle = copyHitSoundFrom(bm.getObject(c.id)!);
    for (const cmd of buildPasteHitSoundCommands([s], clipFromCircle)) history.execute(cmd);
    const ts = bm.getObject(s.id) as Slider;
    expect(ts.hitSound).toEqual({ whistle: true, finish: false, clap: true });
    expect(ts.edgeSounds[0]).toEqual({ whistle: true, finish: true, clap: true }); // 节点未动
  });
});
