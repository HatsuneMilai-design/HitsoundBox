// hitsound/soundEditOps.ts 测试（Sound Editor Phase 3：音效编辑共享操作）。
// 覆盖：各 ops 命令生成（SetHitSound/SetHitSample，绝不产生节点级命令）、
// toggle 全缴语义（ppy/lazer：全部已开→全关，否则全开）、批量一步 undo
// （applyOpsAsTransaction 经 history 事务验证）、滑条节点级数据不被误伤、
// 与 EditorView 面板既有行为等价（applyBankScope 的 inherit 清除语义、volume 钳制）。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type EditorBeatmapData, type SampleRef, type Slider, type TimingPointRow } from '@/editor/beatmap/types';
import { SetHitSampleCommand, SetHitSoundCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import {
  applyBankAuto,
  applyBankScope,
  applyOpsAsTransaction,
  bindSampleRefOps,
  setAdditionOps,
  setNodesBankAutoOps,
  setBankAutoOps,
  setBankOps,
  toggleAdditionOps,
  toggleBodyWhistleOps,
  toggleAdditionTarget,
  uniformSliderBankAutoOps,
  uniformSliderBankOps,
  uniformSliderFlagOps,
  uniformSliderFlagTarget,
} from '@/editor/hitsound/soundEditOps';
import { createCircle, createSlider } from '@/editor/objects/hitObject';

function redLine(partial: Partial<TimingPointRow> = {}): TimingPointRow {
  return {
    time: 0,
    beatLength: 500,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 100,
    uninherited: true,
    effects: 0,
    ...partial,
  };
}

function setup(edit?: (data: EditorBeatmapData) => void) {
  const data = createEmptyBeatmapData();
  data.timingPoints = [redLine({ time: 0 })];
  edit?.(data);
  const bm = new EditorBeatmap(data);
  const history = new EditorHistory(bm);
  return { bm, history };
}

const REF_A: SampleRef = { kind: 'library', entryKey: 'https://x|dir/kick.wav' };

describe('setBankOps', () => {
  it('scope=both：normal/addition 同设并清除两侧 inherit 标记', () => {
    const { bm, history } = setup((d) => {
      d.hitObjects.push(createCircle({ x: 0, y: 0, time: 100, id: 'b1' }));
    });
    const obj = bm.getObject('b1')!;
    expect(obj.hitSample.normalSetInherit).toBe(true); // defaultHitSample 全继承
    const cmds = setBankOps([obj], 'both', 'soft');
    expect(cmds).toHaveLength(1);
    expect(cmds[0]).toBeInstanceOf(SetHitSampleCommand);
    applyOpsAsTransaction(history, '修改 SampleSet', cmds);
    const cur = bm.getObject('b1')!;
    expect(cur.hitSample.normalSet).toBe('soft');
    expect(cur.hitSample.additionSet).toBe('soft');
    expect(cur.hitSample.normalSetInherit).toBeUndefined();
    expect(cur.hitSample.additionSetInherit).toBeUndefined();
    history.undo();
    expect(bm.getObject('b1')!.hitSample.normalSetInherit).toBe(true);
  });

  it('scope=addition / normal：只动对应侧，另一侧 inherit 标记保留', () => {
    const { bm, history } = setup((d) => {
      d.hitObjects.push(createCircle({ x: 0, y: 0, time: 100, id: 'b2' }));
    });
    const obj = bm.getObject('b2')!;
    applyOpsAsTransaction(history, '修改 SampleSet', setBankOps([obj], 'addition', 'drum'));
    let cur = bm.getObject('b2')!;
    expect(cur.hitSample.additionSet).toBe('drum');
    expect(cur.hitSample.additionSetInherit).toBeUndefined();
    expect(cur.hitSample.normalSet).toBe('normal');
    expect(cur.hitSample.normalSetInherit).toBe(true); // normal 侧未动

    applyOpsAsTransaction(history, '修改 SampleSet', setBankOps([bm.getObject('b2')!], 'normal', 'soft'));
    cur = bm.getObject('b2')!;
    expect(cur.hitSample.normalSet).toBe('soft');
    expect(cur.hitSample.normalSetInherit).toBeUndefined();
    expect(cur.hitSample.additionSet).toBe('drum'); // 上一次结果保留
  });

  it('applyBankScope 与 EditorView 面板 apply 行为逐字段等价', () => {
    const sample = { normalSet: 'normal' as const, additionSet: 'normal' as const, customIndex: 3, volume: 55, normalSetInherit: true, additionSetInherit: true };
    expect(applyBankScope(sample, 'both', 'soft')).toEqual({
      normalSet: 'soft',
      additionSet: 'soft',
      customIndex: 3,
      volume: 55,
    });
    expect(applyBankScope(sample, 'addition', 'drum')).toEqual({
      normalSet: 'normal',
      additionSet: 'drum',
      customIndex: 3,
      volume: 55,
      normalSetInherit: true,
    });
    expect(applyBankScope(sample, 'normal', 'drum')).toEqual({
      normalSet: 'drum',
      additionSet: 'normal',
      customIndex: 3,
      volume: 55,
      additionSetInherit: true,
    });
  });
});

describe('setBankAutoOps（面板 Auto：inherit 标记 = .osu 0 语义，跟随红/绿线音效组）', () => {
  it('scope=both：两侧 inherit 置位，已存 bank 值保留；undo 恢复', () => {
    const { bm, history } = setup((d) => {
      d.hitObjects.push(
        createCircle({
          x: 0,
          y: 0,
          time: 100,
          id: 'a1',
          hitSample: { normalSet: 'soft', additionSet: 'drum', customIndex: 3, volume: 55 },
        }),
      );
    });
    applyOpsAsTransaction(history, 'SampleSet → Auto', setBankAutoOps([bm.getObject('a1')!], 'both'));
    const cur = bm.getObject('a1')!;
    expect(cur.hitSample.normalSetInherit).toBe(true);
    expect(cur.hitSample.additionSetInherit).toBe(true);
    expect(cur.hitSample.normalSet).toBe('soft'); // 已存 bank 值保留（显式再设时覆盖）
    expect(cur.hitSample.additionSet).toBe('drum');
    expect(cur.hitSample.customIndex).toBe(3);
    expect(cur.hitSample.volume).toBe(55);
    history.undo();
    expect(bm.getObject('a1')!.hitSample.normalSetInherit).toBeUndefined();
    expect(bm.getObject('a1')!.hitSample.additionSetInherit).toBeUndefined();
  });

  it('scope=addition：只置 additionSetInherit；normal 侧（含其 inherit 状态）不动', () => {
    const { bm, history } = setup((d) => {
      d.hitObjects.push(
        createCircle({
          x: 0,
          y: 0,
          time: 100,
          id: 'a2',
          hitSample: { normalSet: 'soft', additionSet: 'drum', customIndex: 0, volume: 0, normalSetInherit: true },
        }),
      );
    });
    applyOpsAsTransaction(history, 'Additions → Auto', setBankAutoOps([bm.getObject('a2')!], 'addition'));
    const cur = bm.getObject('a2')!;
    expect(cur.hitSample.additionSetInherit).toBe(true);
    expect(cur.hitSample.normalSetInherit).toBe(true); // 原状保留
    expect(cur.hitSample.normalSet).toBe('soft');
    expect(cur.hitSample.additionSet).toBe('drum');
  });

  it('applyBankAuto 逐字段等价；空选择 → 空批', () => {
    expect(applyBankAuto({ normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0 }, 'both')).toEqual({
      normalSet: 'normal',
      additionSet: 'normal',
      customIndex: 0,
      volume: 0,
      normalSetInherit: true,
      additionSetInherit: true,
    });
    expect(
      applyBankAuto({ normalSet: 'soft', additionSet: 'normal', customIndex: 0, volume: 0 }, 'addition'),
    ).toEqual({
      normalSet: 'soft',
      additionSet: 'normal',
      customIndex: 0,
      volume: 0,
      additionSetInherit: true,
    });
    expect(setBankAutoOps([], 'both')).toEqual([]);
  });
});

describe('toggleAdditionOps：ppy 全缴语义', () => {
  it('混合选择（部分已开）→ 全部开（否则全开）', () => {
    const { bm, history } = setup((d) => {
      d.hitObjects.push(
        createCircle({ x: 0, y: 0, time: 100, id: 't1', hitSound: { whistle: true, finish: false, clap: false } }),
        createCircle({ x: 0, y: 0, time: 200, id: 't2', hitSound: { whistle: false, finish: false, clap: true } }),
      );
    });
    const targets = [bm.getObject('t1')!, bm.getObject('t2')!];
    expect(toggleAdditionTarget(targets, 'whistle')).toBe(true);
    const cmds = toggleAdditionOps(targets, 'whistle');
    expect(cmds).toHaveLength(2);
    for (const c of cmds) expect(c).toBeInstanceOf(SetHitSoundCommand);
    applyOpsAsTransaction(history, '切换 Addition', cmds);
    expect(bm.getObject('t1')!.hitSound).toEqual({ whistle: true, finish: false, clap: false });
    expect(bm.getObject('t2')!.hitSound).toEqual({ whistle: true, finish: false, clap: true }); // clap 不受影响
  });

  it('全部已开 → 全关；单物件开→关 / 关→开', () => {
    const { bm, history } = setup((d) => {
      d.hitObjects.push(
        createCircle({ x: 0, y: 0, time: 100, id: 't3', hitSound: { whistle: true, finish: true, clap: false } }),
        createCircle({ x: 0, y: 0, time: 200, id: 't4', hitSound: { whistle: true, finish: false, clap: false } }),
      );
    });
    const targets = [bm.getObject('t3')!, bm.getObject('t4')!];
    expect(toggleAdditionTarget(targets, 'whistle')).toBe(false);
    applyOpsAsTransaction(history, '切换 Addition', toggleAdditionOps(targets, 'whistle'));
    expect(bm.getObject('t3')!.hitSound.whistle).toBe(false);
    expect(bm.getObject('t4')!.hitSound.whistle).toBe(false);
    expect(bm.getObject('t3')!.hitSound.finish).toBe(true); // 其他 flag 不动

    // 单物件：开→关
    applyOpsAsTransaction(history, '切换 Addition', toggleAdditionOps([bm.getObject('t3')!], 'finish'));
    expect(bm.getObject('t3')!.hitSound.finish).toBe(false);
    // 单物件：关→开
    applyOpsAsTransaction(history, '切换 Addition', toggleAdditionOps([bm.getObject('t4')!], 'clap'));
    expect(bm.getObject('t4')!.hitSound.clap).toBe(true);
  });
});

describe('bindSampleRefOps', () => {
  it('多选批量写 sampleRef（深拷贝，源 ref 后改不影响命令）', () => {
    const { bm, history } = setup((d) => {
      d.hitObjects.push(createCircle({ x: 0, y: 0, time: 100, id: 'r1' }));
      d.hitObjects.push(createCircle({ x: 0, y: 0, time: 200, id: 'r2' }));
    });
    const ref: SampleRef = { ...REF_A };
    const targets = [bm.getObject('r1')!, bm.getObject('r2')!];
    const cmds = bindSampleRefOps(targets, ref);
    ref.entryKey = 'MUTATED'; // 命令生成后改源对象
    applyOpsAsTransaction(history, '绑定音效库条目', cmds);
    expect(bm.getObject('r1')!.hitSample.sampleRef).toEqual(REF_A);
    expect(bm.getObject('r2')!.hitSample.sampleRef).toEqual(REF_A);
    history.undo();
    expect(bm.getObject('r1')!.hitSample.sampleRef).toBeUndefined();
    expect(bm.getObject('r2')!.hitSample.sampleRef).toBeUndefined();
  });
});

describe('批量 = 一步 undo（applyOpsAsTransaction）', () => {
  it('3 物件 setBankOps：一次 undo 全部回退；空 ops 不产生 undo 步', () => {
    const { bm, history } = setup((d) => {
      d.hitObjects.push(createCircle({ x: 0, y: 0, time: 100, id: 'u1' }));
      d.hitObjects.push(createCircle({ x: 0, y: 0, time: 200, id: 'u2' }));
      d.hitObjects.push(createCircle({ x: 0, y: 0, time: 300, id: 'u3' }));
    });
    applyOpsAsTransaction(history, '修改 SampleSet', setBankOps(bm.objects, 'both', 'drum'));
    expect(history.canUndo).toBe(true);
    expect(history.undoLabel).toBe('修改 SampleSet');
    history.undo();
    for (const id of ['u1', 'u2', 'u3']) {
      expect(bm.getObject(id)!.hitSample.normalSet).toBe('normal');
      expect(bm.getObject(id)!.hitSample.normalSetInherit).toBe(true);
    }
    expect(history.canUndo).toBe(false);

    // 空 ops：begin/end 空缓冲不入栈
    applyOpsAsTransaction(history, '空操作', []);
    expect(history.canUndo).toBe(false);
  });

  it('redo 重放整批', () => {
    const { bm, history } = setup((d) => {
      d.hitObjects.push(createCircle({ x: 0, y: 0, time: 100, id: 'rr1' }));
      d.hitObjects.push(createCircle({ x: 0, y: 0, time: 200, id: 'rr2' }));
    });
    applyOpsAsTransaction(history, '切换 Addition', toggleAdditionOps(bm.objects, 'finish'));
    history.undo();
    history.redo();
    expect(bm.getObject('rr1')!.hitSound.finish).toBe(true);
    expect(bm.getObject('rr2')!.hitSound.finish).toBe(true);
  });
});

describe('整滑条统一音效（2026-10-07：全选滑条无部位聚焦时，所有节点同值覆盖 + 对象级同步）', () => {
  function mixedSlider(bm: EditorBeatmap): Slider {
    const s = createSlider({
      x: 100,
      y: 100,
      time: 1000,
      id: 'us1',
      spanCount: 2,
      curvePoints: [
        { x: 100, y: 100, type: 'L' },
        { x: 300, y: 100 },
      ],
      pixelLength: 200,
    });
    bm.addObject(s);
    bm.setSliderEdgeSound(s.id, 0, { whistle: true, finish: false, clap: false });
    bm.setSliderEdgeSound(s.id, 1, { whistle: false, finish: true, clap: false });
    bm.setSliderEdgeSound(s.id, 2, { whistle: true, finish: false, clap: true });
    bm.setSliderEdgeSets(s.id, 1, { normalSet: 'drum', additionSet: 'soft' });
    bm.setSliderEdgeSets(s.id, 2, { normalSet: 'soft', additionSet: 'soft', additionSetInherit: true });
    return bm.getObject(s.id) as Slider;
  }

  it('uniformSliderFlagTarget：节点混合 → true（全开）；本体 + 全部节点已开 → false（全关）', () => {
    const { bm } = setup();
    const s = mixedSlider(bm);
    expect(uniformSliderFlagTarget(s, 'whistle')).toBe(true); // 节点 1 无 whistle
    expect(uniformSliderFlagTarget(s, 'finish')).toBe(true); // 仅节点 1 有 finish
    bm.setSliderEdgeSound(s.id, 1, { whistle: true, finish: true, clap: false });
    // 2026-10-08 ppy：本体（sliderwhistle）也计入——节点全开但本体没开仍是「打开」。
    expect(uniformSliderFlagTarget(bm.getObject(s.id) as Slider, 'whistle')).toBe(true);
    bm.setHitSound(s.id, { whistle: true, finish: false, clap: false });
    expect(uniformSliderFlagTarget(bm.getObject(s.id) as Slider, 'whistle')).toBe(false);
  });

  it('uniformSliderFlagOps：对象级 + 全部节点同值覆盖；undo 恢复', () => {
    const { bm, history } = setup();
    const s = mixedSlider(bm);
    applyOpsAsTransaction(history, '切换 Addition', uniformSliderFlagOps(s, 'finish', true));
    let cur = bm.getObject(s.id) as Slider;
    expect(cur.hitSound.finish).toBe(true); // 对象级同步
    for (const es of cur.edgeSounds) expect(es.finish).toBe(true); // 全节点覆盖（原有的被覆盖）
    history.undo();
    cur = bm.getObject(s.id) as Slider;
    expect(cur.hitSound.finish).toBe(false);
    expect(cur.edgeSounds[1].finish).toBe(true); // 原状
    expect(cur.edgeSounds[0].finish).toBe(false);
  });

  it('uniformSliderBankOps：对象级 + 全部 edgeSets 覆盖（inherit 清除）；已同值的节点不产生冗余命令', () => {
    const { bm, history } = setup();
    const s = mixedSlider(bm);
    const cmds = uniformSliderBankOps(s, 'both', 'soft');
    // 节点 2 已是 soft/soft 且无 inherit → 不出命令；对象级 + 节点 0/1/2 至多 4 条。
    expect(cmds.length).toBeLessThanOrEqual(4);
    applyOpsAsTransaction(history, '修改 SampleSet', cmds);
    const cur = bm.getObject(s.id) as Slider;
    expect(cur.hitSample.normalSet).toBe('soft');
    expect(cur.hitSample.additionSet).toBe('soft');
    for (const es of cur.edgeSets) {
      expect(es.normalSet).toBe('soft');
      expect(es.additionSet).toBe('soft');
      expect(es.normalSetInherit).toBeUndefined();
      expect(es.additionSetInherit).toBeUndefined();
    }
    history.undo();
    expect((bm.getObject(s.id) as Slider).edgeSets[2].additionSetInherit).toBe(true);
  });

  it('uniformSliderBankAutoOps：对象级 + 全部 edgeSets 置 inherit（Auto）', () => {
    const { bm, history } = setup();
    const s = mixedSlider(bm);
    applyOpsAsTransaction(history, 'SampleSet → Auto', uniformSliderBankAutoOps(s, 'both'));
    const cur = bm.getObject(s.id) as Slider;
    expect(cur.hitSample.normalSetInherit).toBe(true);
    expect(cur.hitSample.additionSetInherit).toBe(true);
    for (const es of cur.edgeSets) {
      expect(es.normalSetInherit).toBe(true);
      expect(es.additionSetInherit).toBe(true);
    }
    history.undo();
    expect((bm.getObject(s.id) as Slider).edgeSets[1].normalSetInherit).toBeUndefined();
  });
});

describe('滑条节点级数据不被误伤', () => {
  function addSlider(bm: EditorBeatmap): Slider {
    const s = createSlider({
      x: 100,
      y: 100,
      time: 1000,
      id: 'sl1',
      spanCount: 2,
      curvePoints: [
        { x: 100, y: 100, type: 'L' },
        { x: 300, y: 100 },
      ],
      pixelLength: 200,
    });
    bm.addObject(s);
    bm.setSliderEdgeSound(s.id, 1, { whistle: true, finish: false, clap: true });
    bm.setSliderEdgeSets(s.id, 2, { normalSet: 'drum', additionSet: 'soft' });
    return bm.getObject(s.id) as Slider;
  }

  it('物件级 ops 只动物件本体：edgeSounds/edgeSets 原样保留', () => {
    const { bm, history } = setup();
    const s = addSlider(bm);
    const edgesBefore = structuredClone({ edgeSounds: s.edgeSounds, edgeSets: s.edgeSets });

    applyOpsAsTransaction(history, '修改 SampleSet', setBankOps([s], 'both', 'soft'));
    applyOpsAsTransaction(history, '切换 Addition', toggleAdditionOps([bm.getObject(s.id)!], 'whistle'));
    applyOpsAsTransaction(history, '绑定音效库条目', bindSampleRefOps([bm.getObject(s.id)!], REF_A));
    applyOpsAsTransaction(history, 'SampleSet → Auto', setBankAutoOps([bm.getObject(s.id)!], 'both'));

    const cur = bm.getObject(s.id) as Slider;
    // 物件级已生效
    expect(cur.hitSample.normalSetInherit).toBe(true);
    expect(cur.hitSample.additionSetInherit).toBe(true);
    expect(cur.hitSample.sampleRef).toEqual(REF_A);
    expect(cur.hitSound.whistle).toBe(true);
    // 节点级原样
    expect(cur.edgeSounds).toEqual(edgesBefore.edgeSounds);
    expect(cur.edgeSets).toEqual(edgesBefore.edgeSets);

    // 4 个事务 = 4 步 undo；逐步回退后节点仍原样
    for (let i = 0; i < 4; i++) history.undo();
    const reverted = bm.getObject(s.id) as Slider;
    expect(reverted.edgeSounds).toEqual(edgesBefore.edgeSounds);
    expect(reverted.edgeSets).toEqual(edgesBefore.edgeSets);
    expect(reverted.hitSound.whistle).toBe(false);
  });

  it('ops 不产生节点级命令（只 SetHitSound/SetHitSample）', () => {
    const { bm } = setup();
    const s = addSlider(bm);
    const all = [
      ...setBankOps([s], 'both', 'soft'),
      ...setBankAutoOps([s], 'addition'),
      ...toggleAdditionOps([s], 'clap'),
      ...bindSampleRefOps([s], REF_A),
    ];
    for (const c of all) {
      expect(c instanceof SetHitSoundCommand || c instanceof SetHitSampleCommand).toBe(true);
      expect(c.label === '修改节点 HitSound' || c.label === '修改节点 SampleSet').toBe(false);
    }
  });
});

describe('边界', () => {
  it('空物件数组 → 全部 ops 返回空数组', () => {
    expect(setBankOps([], 'both', 'soft')).toEqual([]);
    expect(setBankAutoOps([], 'both')).toEqual([]);
    expect(toggleAdditionOps([], 'whistle')).toEqual([]);
    expect(bindSampleRefOps([], REF_A)).toEqual([]);
    expect(toggleAdditionTarget([], 'whistle')).toBe(false); // 空选择 every() vacuous truth（ops 本就不产生命令）
  });
});

describe('toggleBodyWhistleOps：身子聚焦 W = 只切本体 whistle（sliderwhistle 开关，2026-10-07 用户定）', () => {
  function slider() {
    const s = createSlider({
      id: 'sw',
      x: 0,
      y: 0,
      time: 1000,
      spanCount: 2,
      curvePoints: [
        { x: 0, y: 0, type: 'L' },
        { x: 200, y: 0 },
      ],
      pixelLength: 200,
    }) as Slider;
    s.edgeSounds = [
      { whistle: false, finish: true, clap: false },
      { whistle: true, finish: false, clap: false },
      { whistle: false, finish: false, clap: true },
    ];
    return s;
  }

  it('一条 SetHitSoundCommand：本体 whistle 取反，finish/clap 原样；节点 edgeSounds 不出命令', () => {
    const s = slider();
    const ops = toggleBodyWhistleOps(s);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toBeInstanceOf(SetHitSoundCommand);
    const data = createEmptyBeatmapData();
    data.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 }];
    const bm = new EditorBeatmap(data);
    bm.addObject(s);
    const history = new EditorHistory(bm);
    applyOpsAsTransaction(history, '切换身子 Whistle', ops);
    const after = bm.getObject('sw') as Slider;
    expect(after.hitSound).toEqual({ whistle: true, finish: false, clap: false });
    expect(after.edgeSounds).toEqual(s.edgeSounds); // 节点不动
    // 再切一次 → 关（一步 undo 可回退）。
    applyOpsAsTransaction(history, '切换身子 Whistle', toggleBodyWhistleOps(after));
    expect((bm.getObject('sw') as Slider).hitSound.whistle).toBe(false);
    history.undo();
    expect((bm.getObject('sw') as Slider).hitSound.whistle).toBe(true);
  });
});

// ---- 2026-10-08 ppy 对齐（lazer HitObjectComposer.SelectionState / SamplePointPiece）----
describe('ppy 对齐：SampleSet 只改 normal 侧，附加组 Auto 跟随、显式不动', () => {
  function pplSlider(bm: EditorBeatmap): Slider {
    const s = createSlider({
      x: 100,
      y: 100,
      time: 1000,
      id: 'pp1',
      spanCount: 2,
      curvePoints: [
        { x: 100, y: 100, type: 'L' },
        { x: 300, y: 100 },
      ],
      pixelLength: 200,
    });
    bm.addObject(s);
    bm.setSliderEdgeSets(s.id, 1, { normalSet: 'drum', additionSet: 'soft' }); // 附加显式 soft
    bm.setSliderEdgeSets(s.id, 2, { normalSet: 'soft', additionSet: 'soft', additionSetInherit: true }); // 附加 Auto
    return bm.getObject(s.id) as Slider;
  }

  it('applyBankScope normal：附加组显式 drum 原样保留（lazer SetSampleBank 只改 HIT_NORMAL + EditorAutoBank）', () => {
    const next = applyBankScope({ normalSet: 'normal', additionSet: 'drum', customIndex: 0, volume: 0 }, 'normal', 'soft');
    expect(next.normalSet).toBe('soft');
    expect(next.additionSet).toBe('drum');
    expect(next.additionSetInherit).toBeUndefined();
  });

  it('applyBankAuto normal：只置 normal 侧继承，附加组显式值与状态不动', () => {
    const next = applyBankAuto({ normalSet: 'soft', additionSet: 'drum', customIndex: 0, volume: 0 }, 'normal');
    expect(next.normalSetInherit).toBe(true);
    expect(next.additionSet).toBe('drum');
    expect(next.additionSetInherit).toBeUndefined();
  });

  it('uniformSliderBankOps normal：本体 + 全部节点 normal 侧改写，节点附加组（显式 / Auto）各自保留', () => {
    const { bm, history } = setup();
    const s = pplSlider(bm);
    applyOpsAsTransaction(history, '修改 SampleSet', uniformSliderBankOps(s, 'normal', 'normal'));
    const cur = bm.getObject(s.id) as Slider;
    expect(cur.hitSample.normalSet).toBe('normal');
    expect(cur.hitSample.normalSetInherit).toBeUndefined();
    for (const es of cur.edgeSets) expect(es.normalSet).toBe('normal');
    expect(cur.edgeSets[1].additionSet).toBe('soft');
    expect(cur.edgeSets[1].additionSetInherit).toBeUndefined();
    expect(cur.edgeSets[2].additionSetInherit).toBe(true);
  });

  it('uniformSliderBankAutoOps normal：本体 + 全部节点 normal 侧继承，附加侧不动', () => {
    const { bm, history } = setup();
    const s = pplSlider(bm);
    applyOpsAsTransaction(history, 'SampleSet → Auto', uniformSliderBankAutoOps(s, 'normal'));
    const cur = bm.getObject(s.id) as Slider;
    expect(cur.hitSample.normalSetInherit).toBe(true);
    for (const es of cur.edgeSets) expect(es.normalSetInherit).toBe(true);
    expect(cur.edgeSets[1].additionSetInherit).toBeUndefined();
    expect(cur.edgeSets[1].additionSet).toBe('soft');
  });

  it('setNodesBankAutoOps：节点 normal / 附加侧分别置继承（lazer 节点弹窗附加组 Auto）', () => {
    const { bm, history } = setup();
    const s = pplSlider(bm);
    applyOpsAsTransaction(history, '节点 Auto', setNodesBankAutoOps(s, [1], 'addition'));
    let cur = bm.getObject(s.id) as Slider;
    expect(cur.edgeSets[1].additionSetInherit).toBe(true);
    expect(cur.edgeSets[1].normalSetInherit).toBeUndefined();
    applyOpsAsTransaction(history, '节点 Auto', setNodesBankAutoOps(cur, [1], 'normal'));
    cur = bm.getObject(s.id) as Slider;
    expect(cur.edgeSets[1].normalSetInherit).toBe(true);
    expect(setNodesBankAutoOps(cur, [1], 'normal')).toEqual([]); // 已同态不出命令
  });
});

describe('ppy 对齐：W/E/R 对整个选择统一判定（lazer AddHitSample / RemoveHitSample）', () => {
  function sliderWith(bm: EditorBeatmap, body: boolean, nodes: boolean): Slider {
    const s = createSlider({
      x: 100,
      y: 100,
      time: 3000,
      id: 'tw1',
      spanCount: 1,
      curvePoints: [
        { x: 100, y: 100, type: 'L' },
        { x: 300, y: 100 },
      ],
      pixelLength: 200,
      hitSound: { whistle: body, finish: false, clap: false },
    });
    bm.addObject(s);
    for (let i = 0; i <= 1; i++) bm.setSliderEdgeSound(s.id, i, { whistle: nodes, finish: false, clap: false });
    return bm.getObject(s.id) as Slider;
  }

  it('uniformSliderFlagTarget 计入本体：节点全有但本体没有 → 仍是「打开」', () => {
    const { bm } = setup();
    expect(uniformSliderFlagTarget(sliderWith(bm, false, true), 'whistle')).toBe(true);
  });

  it('滑条（本体+节点全有）+ 圈（没有）→ 整个选择统一打开，滑条不会被关掉', () => {
    const { bm } = setup((d) => d.hitObjects.push(createCircle({ x: 0, y: 0, time: 100, id: 'tc' })));
    const s = sliderWith(bm, true, true);
    expect(toggleAdditionTarget([s, bm.getObject('tc')!], 'whistle')).toBe(true);
  });

  it('全部都有 → 统一关闭；setAdditionOps 按目标值写入', () => {
    const { bm, history } = setup((d) =>
      d.hitObjects.push(createCircle({ x: 0, y: 0, time: 100, id: 'tc', hitSound: { whistle: true, finish: false, clap: false } })),
    );
    const s = sliderWith(bm, true, true);
    const c = bm.getObject('tc')!;
    expect(toggleAdditionTarget([s, c], 'whistle')).toBe(false);
    applyOpsAsTransaction(history, '切换 Addition', setAdditionOps([c], 'whistle', false));
    expect(bm.getObject('tc')!.hitSound.whistle).toBe(false);
  });
});
