// 右键快速加音效（2026-10-08 用户定）：没选中物件时在音效面板设好的「放置默认值」= 右键预设；
// 右键单击物件 / 按住右键框选 → 预设**覆盖**到物件（Whistle/Finish/Clap 整组换成预设，
// SampleSet / Additions 换成预设，Auto = 继承）；音量 / 序号 / 自定义音效引用不动。
// 滑条：点到节点只改该节点（Playfield 上重合的节点一起改），点身子 = 整条（本体 + 全部节点），框选 = 整条。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitSample, type Slider } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { RemoveObjectsCommand, SetHitSampleCommand, SetHitSoundCommand } from '@/editor/history/commands';
import { applyOpsAsTransaction } from '@/editor/hitsound/soundEditOps';
import {
  quickHitsoundFocus,
  quickHitsoundOps,
  quickHitsoundPresetSummary,
  QuickHitsoundToggle,
  resolveQuickHitsoundTargets,
  type QuickHitsoundPreset,
} from '@/editor/hitsound/quickHitsound';
import { createCircle, createSlider, createSpinner, defaultHitSample, defaultHitSound } from '@/editor/objects/hitObject';

const explicit = (normalSet: HitSample['normalSet'], additionSet: HitSample['additionSet']): HitSample => ({
  normalSet,
  additionSet,
  customIndex: 3,
  volume: 70,
});

const preset = (p: Partial<QuickHitsoundPreset['hitSound']>, normal: string, addition: string): QuickHitsoundPreset => {
  const hitSample = defaultHitSample();
  if (normal !== 'auto') Object.assign(hitSample, { normalSet: normal, normalSetInherit: undefined });
  if (addition !== 'auto') Object.assign(hitSample, { additionSet: addition, additionSetInherit: undefined });
  return { hitSound: { ...defaultHitSound(), ...p }, hitSample };
};

function setup() {
  const bm = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(bm);
  const circle = createCircle({ x: 0, y: 0, time: 1000, hitSound: { whistle: true, finish: false, clap: false }, hitSample: explicit('normal', 'normal') });
  const slider = createSlider({
    x: 100,
    y: 100,
    time: 2000,
    spanCount: 2,
    curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 300, y: 100 }],
    pixelLength: 200,
    hitSample: explicit('normal', 'normal'),
  });
  slider.edgeSounds = [
    { whistle: true, finish: false, clap: false },
    { whistle: false, finish: true, clap: false },
    { whistle: false, finish: false, clap: false },
  ];
  slider.edgeSets = [explicit('normal', 'normal'), explicit('normal', 'normal'), explicit('normal', 'normal')];
  const spinner = createSpinner({ time: 4000, endTime: 5000 });
  bm.addObject(circle);
  bm.addObject(slider);
  bm.addObject(spinner);
  const get = (id: string) => bm.getObject(id)!;
  const apply = (targets: Parameters<typeof quickHitsoundOps>[0], p: QuickHitsoundPreset) =>
    applyOpsAsTransaction(history, '右键加音效', quickHitsoundOps(targets, p));
  return { bm, history, get, apply, ids: { circle: circle.id, slider: slider.id, spinner: spinner.id } };
}

function toggleSetup() {
  const fixture = setup();
  const toggle = new QuickHitsoundToggle();
  const apply = (targets: Parameters<typeof quickHitsoundOps>[0], p = preset({ clap: true }, 'soft', 'drum')) =>
    applyOpsAsTransaction(fixture.history, '右键加音效', toggle.ops(targets, p));
  return { ...fixture, toggle, apply };
}

describe('QuickHitsoundToggle：首次覆盖，再次恢复原音效', () => {
  it('圆圈反复右键覆盖 / 恢复；恢复包含原 bank、flag 和继承字段', () => {
    const { get, apply, ids } = toggleSetup();
    const c = get(ids.circle);
    c.hitSample.normalSetInherit = true;
    c.hitSample.additionSetInherit = false;
    const original = structuredClone(c);
    const p = preset({ finish: true }, 'drum', 'auto');
    apply([{ object: c }], p);
    expect(c.hitSound).toEqual(p.hitSound);
    expect(c.hitSample.normalSet).toBe('drum');
    expect(c.hitSample.additionSetInherit).toBe(true);
    apply([{ object: c }], p);
    expect(c.hitSound).toStrictEqual(original.hitSound);
    expect(c.hitSample).toStrictEqual(original.hitSample);
    apply([{ object: c }], p);
    expect(c.hitSound).toEqual(p.hitSound);
    apply([{ object: c }], p);
    expect(c.hitSample).toStrictEqual(original.hitSample);
  });

  it('预设改变后再次点击仍恢复该物件覆盖前的值，第三次使用新预设', () => {
    const { get, apply, ids } = toggleSetup();
    const c = get(ids.circle);
    const original = structuredClone(c);
    apply([{ object: c }]);
    const nextPreset = preset({ finish: true }, 'drum', 'soft');
    apply([{ object: c }], nextPreset);
    expect(c.hitSound).toEqual(original.hitSound);
    expect(c.hitSample).toStrictEqual(original.hitSample);
    apply([{ object: c }], nextPreset);
    expect(c.hitSound).toEqual(nextPreset.hitSound);
    expect(c.hitSample).toMatchObject({ normalSet: 'drum', additionSet: 'soft' });
  });

  it('整条滑条两次框选恢复本体和每个节点各自独立的原音效', () => {
    const { get, apply, ids } = toggleSetup();
    const s = get(ids.slider) as Slider;
    s.edgeSets[1] = { normalSet: 'soft', additionSet: 'normal', additionSetInherit: true };
    s.edgeSets[2] = { normalSet: 'normal', additionSet: 'soft', normalSetInherit: false };
    const original = structuredClone(s);
    apply([{ object: s }]);
    for (const flags of s.edgeSounds) expect(flags).toEqual({ whistle: false, finish: false, clap: true });
    apply([{ object: s }]);
    expect(s.hitSound).toStrictEqual(original.hitSound);
    expect(s.hitSample).toStrictEqual(original.hitSample);
    expect(s.edgeSounds).toStrictEqual(original.edgeSounds);
    expect(s.edgeSets).toStrictEqual(original.edgeSets);
  });

  it('重叠框选逐物件切换：已覆盖的恢复，首次框到的覆盖；混合批一步撤销 / 重做', () => {
    const { history, get, apply, ids } = toggleSetup();
    const c = get(ids.circle);
    const s = get(ids.slider) as Slider;
    const spinner = get(ids.spinner);
    const original = { circle: structuredClone(c), slider: structuredClone(s), spinner: structuredClone(spinner) };
    apply([{ object: c }, { object: s }]);
    const sApplied = structuredClone(s);
    apply([{ object: s }, { object: spinner }]);
    expect(c.hitSound.clap).toBe(true);
    expect(s.hitSample).toStrictEqual(original.slider.hitSample);
    expect(s.edgeSounds).toStrictEqual(original.slider.edgeSounds);
    expect(spinner.hitSound.clap).toBe(true);
    history.undo();
    expect(s.hitSample).toStrictEqual(sApplied.hitSample);
    expect(s.edgeSounds).toStrictEqual(sApplied.edgeSounds);
    expect(spinner.hitSound).toStrictEqual(original.spinner.hitSound);
    history.redo();
    expect(s.edgeSounds).toStrictEqual(original.slider.edgeSounds);
    apply([{ object: c }, { object: spinner }]);
    expect(c.hitSound).toStrictEqual(original.circle.hitSound);
    expect(spinner.hitSound).toStrictEqual(original.spinner.hitSound);
  });

  it('单节点 / 整选共用恢复记录；再次框选覆盖的节点和首次框到的节点独立切换', () => {
    const { get, apply, ids } = toggleSetup();
    const s = get(ids.slider) as Slider;
    const original = structuredClone(s);
    apply([{ object: s, nodeIndices: [1] }]);
    expect(s.edgeSounds[1].clap).toBe(true);
    apply([{ object: s }]);
    expect(s.edgeSounds[1]).toStrictEqual(original.edgeSounds[1]);
    expect(s.edgeSets[1]).toStrictEqual(original.edgeSets[1]);
    expect(s.edgeSounds[0].clap).toBe(true);
    expect(s.edgeSounds[2].clap).toBe(true);
    expect(s.hitSound.clap).toBe(true);
    apply([{ object: s, nodeIndices: [0, 2] }]);
    expect(s.edgeSounds).toStrictEqual(original.edgeSounds);
    expect(s.edgeSets).toStrictEqual(original.edgeSets);
    apply([{ object: s, nodeIndices: [1] }]);
    apply([{ object: s, nodeIndices: [1] }]);
    expect(s.edgeSounds[1]).toStrictEqual(original.edgeSounds[1]);
    expect(s.hitSound.clap).toBe(true);
  });

  it('覆盖 / 恢复的撤销和重做同步切换记录；撤销覆盖后新点击不会把预设当原值', () => {
    const { history, get, apply, ids } = toggleSetup();
    const c = get(ids.circle);
    const original = structuredClone(c);
    apply([{ object: c }]);
    history.undo();
    apply([{ object: c }]);
    expect(c.hitSound.clap).toBe(true);
    apply([{ object: c }]);
    expect(c.hitSound).toStrictEqual(original.hitSound);
    history.undo();
    expect(c.hitSound.clap).toBe(true);
    history.redo();
    expect(c.hitSound).toStrictEqual(original.hitSound);
    apply([{ object: c }]);
    expect(c.hitSound.clap).toBe(true);
    history.undo();
    history.undo();
    expect(c.hitSound.clap).toBe(true);
    apply([{ object: c }]);
    expect(c.hitSound).toStrictEqual(original.hitSound);
  });

  it('其它入口改过 flag / bank 后右键以当前音效为新基线，不恢复到较旧音效', () => {
    const { history, get, apply, ids } = toggleSetup();
    const c = get(ids.circle);
    apply([{ object: c }]);
    history.execute(new SetHitSoundCommand(c.id, c.hitSound, { whistle: true, finish: true, clap: false }));
    history.execute(new SetHitSampleCommand(c.id, c.hitSample, { ...c.hitSample, normalSet: 'drum' }));
    const edited = structuredClone(c);
    apply([{ object: c }]);
    expect(c.hitSound.clap).toBe(true);
    expect(c.hitSample.normalSet).toBe('soft');
    apply([{ object: c }]);
    expect(c.hitSound).toStrictEqual(edited.hitSound);
    expect(c.hitSample).toStrictEqual(edited.hitSample);
  });

  it('覆盖后其它入口修改音量、序号、文件名或音效库绑定，恢复时保留这些当前字段', () => {
    const { history, get, apply, ids } = toggleSetup();
    const c = get(ids.circle);
    const original = structuredClone(c);
    apply([{ object: c }]);
    const changedSample: HitSample = {
      ...c.hitSample, customIndex: 7, volume: 24, rawFilename: 'new.wav',
      sampleRef: { kind: 'library', entryKey: '/sounds|new.wav' },
    };
    history.execute(new SetHitSampleCommand(c.id, c.hitSample, changedSample));
    apply([{ object: c }]);
    expect(c.hitSound).toStrictEqual(original.hitSound);
    expect(c.hitSample).toStrictEqual({ ...original.hitSample, customIndex: 7, volume: 24, rawFilename: 'new.wav', sampleRef: changedSample.sampleRef });
    history.undo();
    expect(c.hitSample).toStrictEqual(changedSample);
    apply([{ object: c }]);
    expect(c.hitSound).toStrictEqual(original.hitSound);
    expect(c.hitSample.customIndex).toBe(7);
  });

  it('删除后撤销恢复物件，原覆盖记录仍能按物件 ID 恢复', () => {
    const { history, get, apply, ids } = toggleSetup();
    const original = structuredClone(get(ids.circle));
    apply([{ object: get(ids.circle) }]);
    history.execute(new RemoveObjectsCommand([get(ids.circle)]));
    history.undo();
    apply([{ object: get(ids.circle) }]);
    expect(get(ids.circle).hitSound).toStrictEqual(original.hitSound);
    expect(get(ids.circle).hitSample).toStrictEqual(original.hitSample);
  });

  it('重复目标 / 节点及整选重叠只切换一次；越界与小数节点跳过', () => {
    const { get, apply, toggle, ids } = toggleSetup();
    const s = get(ids.slider) as Slider;
    const original = structuredClone(s);
    const targets = [{ object: s, nodeIndices: [0, 0, 1, 9, -1, 1.5] }, { object: s }, { object: s }];
    apply(targets);
    expect(s.edgeSounds.every(flags => flags.clap)).toBe(true);
    apply(targets);
    expect(s.hitSound).toStrictEqual(original.hitSound);
    expect(s.edgeSounds).toStrictEqual(original.edgeSounds);
    expect(s.edgeSets).toStrictEqual(original.edgeSets);
    expect(toggle.ops([{ object: s, nodeIndices: [9, -1, 1.5] }], preset({}, 'soft', 'soft'))).toEqual([]);
  });

  it('已与预设一致时不产生撤销步 / 恢复记录；新预设仍以当前值为基线', () => {
    const { history, get, apply, toggle, ids } = toggleSetup();
    const c = get(ids.circle);
    const unchanged = preset(c.hitSound, 'normal', 'normal');
    expect(toggle.ops([{ object: c }], unchanged)).toEqual([]);
    apply([{ object: c }], unchanged);
    expect(history.canUndo).toBe(false);
    const original = structuredClone(c);
    apply([{ object: c }]);
    apply([{ object: c }]);
    expect(c.hitSound).toStrictEqual(original.hitSound);
  });

  it('生成命令不立即记为已覆盖；没有执行的计划不改变下次点击', () => {
    const { get, apply, toggle, ids } = toggleSetup();
    const c = get(ids.circle);
    const original = structuredClone(c);
    expect(toggle.ops([{ object: c }], preset({ clap: true }, 'soft', 'drum'))).toHaveLength(1);
    apply([{ object: c }]);
    expect(c.hitSound.clap).toBe(true);
    apply([{ object: c }]);
    expect(c.hitSound).toStrictEqual(original.hitSound);
  });

  it('新文件 / 难度基线清空记录；旧命令回放不复活旧恢复状态', () => {
    const { bm, history, get, apply, toggle, ids } = toggleSetup();
    apply([{ object: get(ids.circle) }]);
    const loaded = structuredClone(get(ids.circle));
    toggle.clear();
    history.undo();
    history.redo();
    const nextPreset = preset({ finish: true }, 'drum', 'soft');
    apply([{ object: get(ids.circle) }], nextPreset);
    expect(get(ids.circle).hitSound.finish).toBe(true);
    apply([{ object: get(ids.circle) }], nextPreset);
    expect(get(ids.circle).hitSound).toStrictEqual(loaded.hitSound);
    const replacement = createEmptyBeatmapData();
    replacement.hitObjects = [loaded];
    bm.replaceData(replacement);
    history.clear();
    toggle.clear();
    apply([{ object: get(ids.circle) }], nextPreset);
    expect(get(ids.circle).hitSound).toStrictEqual(nextPreset.hitSound);
    apply([{ object: get(ids.circle) }], nextPreset);
    expect(get(ids.circle).hitSound).toStrictEqual(loaded.hitSound);
  });
});

describe('quickHitsoundOps：预设覆盖到物件', () => {
  it('圆圈：Whistle/Finish/Clap 整组换成预设，SampleSet / Additions 换成预设；音量 / 序号不动；一步撤销', () => {
    const { history, get, apply, ids } = setup();
    apply([{ object: get(ids.circle) }], preset({ clap: true }, 'soft', 'drum'));
    const c = get(ids.circle);
    expect(c.hitSound).toEqual({ whistle: false, finish: false, clap: true });
    expect(c.hitSample).toMatchObject({ normalSet: 'soft', additionSet: 'drum', customIndex: 3, volume: 70 });
    expect(c.hitSample.normalSetInherit).toBeFalsy();
    expect(c.hitSample.additionSetInherit).toBeFalsy();
    history.undo();
    expect(get(ids.circle).hitSound).toEqual({ whistle: true, finish: false, clap: false });
    expect(get(ids.circle).hitSample).toMatchObject({ normalSet: 'normal', additionSet: 'normal' });
  });

  it('预设 Auto → 物件对应一侧改为继承（Auto）', () => {
    const { get, apply, ids } = setup();
    apply([{ object: get(ids.circle) }], preset({}, 'auto', 'auto'));
    const c = get(ids.circle);
    expect(c.hitSound).toEqual(defaultHitSound()); // 全默认预设 = 清空附加音效
    expect(c.hitSample.normalSetInherit).toBe(true);
    expect(c.hitSample.additionSetInherit).toBe(true);
  });

  it('整条滑条：本体 + 全部节点都换成预设', () => {
    const { get, apply, ids } = setup();
    apply([{ object: get(ids.slider) }], preset({ whistle: true, clap: true }, 'drum', 'auto'));
    const s = get(ids.slider) as Slider;
    const flags = { whistle: true, finish: false, clap: true };
    expect(s.hitSound).toEqual(flags);
    expect(s.edgeSounds).toEqual([flags, flags, flags]);
    for (const pair of [s.hitSample, ...s.edgeSets]) {
      expect(pair.normalSet).toBe('drum');
      expect(pair.normalSetInherit).toBeFalsy();
      expect(pair.additionSetInherit).toBe(true);
    }
  });

  it('滑条指定节点：只改这些节点，本体与其它节点不动', () => {
    const { get, apply, ids } = setup();
    const before = structuredClone(get(ids.slider) as Slider);
    apply([{ object: get(ids.slider), nodeIndices: [2] }], preset({ finish: true }, 'soft', 'soft'));
    const s = get(ids.slider) as Slider;
    expect(s.edgeSounds[2]).toEqual({ whistle: false, finish: true, clap: false });
    expect(s.edgeSets[2]).toMatchObject({ normalSet: 'soft', additionSet: 'soft' });
    expect(s.hitSound).toEqual(before.hitSound);
    expect(s.hitSample).toEqual(before.hitSample);
    expect(s.edgeSounds.slice(0, 2)).toEqual(before.edgeSounds.slice(0, 2));
    expect(s.edgeSets.slice(0, 2)).toEqual(before.edgeSets.slice(0, 2));
  });

  it('转盘同圆圈；多个目标一起改', () => {
    const { get, apply, ids } = setup();
    apply([{ object: get(ids.circle) }, { object: get(ids.spinner) }], preset({ finish: true }, 'normal', 'soft'));
    for (const id of [ids.circle, ids.spinner]) {
      expect(get(id).hitSound).toEqual({ whistle: false, finish: true, clap: false });
      expect(get(id).hitSample).toMatchObject({ normalSet: 'normal', additionSet: 'soft' });
    }
  });

  it('物件已与预设一致 → 不出命令（不留空的撤销步）', () => {
    const { history, get, apply, ids } = setup();
    const p = preset({ clap: true }, 'soft', 'drum');
    apply([{ object: get(ids.circle) }], p);
    expect(quickHitsoundOps([{ object: get(ids.circle) }], p)).toEqual([]);
    history.undo();
    expect(history.canUndo).toBe(false);
  });

  it('越界节点下标跳过', () => {
    const { get, ids } = setup();
    expect(quickHitsoundOps([{ object: get(ids.slider), nodeIndices: [9] }], preset({ clap: true }, 'soft', 'soft'))).toEqual([]);
  });
});

describe('resolveQuickHitsoundTargets：右键手势 → 目标', () => {
  it('框选 → 每个物件整条；找不到的 id 跳过', () => {
    const { get, ids } = setup();
    const targets = resolveQuickHitsoundTargets({ kind: 'box', objectIds: [ids.circle, 'gone', ids.slider] }, { getObject: get });
    expect(targets.map((t) => [t.object.id, t.nodeIndices])).toEqual([
      [ids.circle, undefined],
      [ids.slider, undefined],
    ]);
  });

  it('点滑条头 / 折返 / 尾 → 对应节点；Playfield 用重合节点集合', () => {
    const { get, ids } = setup();
    const lookup = { getObject: (id: string) => get(id) };
    const at = (part: Parameters<typeof resolveQuickHitsoundTargets>[0] & { kind: 'part' }) =>
      resolveQuickHitsoundTargets(part, lookup)[0]?.nodeIndices;
    expect(at({ kind: 'part', hit: { objectId: ids.slider, part: { kind: 'head' } } })).toEqual([0]);
    expect(at({ kind: 'part', hit: { objectId: ids.slider, part: { kind: 'repeat', index: 1 } } })).toEqual([1]);
    expect(at({ kind: 'part', hit: { objectId: ids.slider, part: { kind: 'tail' } } })).toEqual([2]);
    const withCoincident = resolveQuickHitsoundTargets(
      { kind: 'part', hit: { objectId: ids.slider, part: { kind: 'head' } } },
      { ...lookup, coincidentNodes: (_id, nodeIndex) => (nodeIndex === 0 ? [0, 2] : [nodeIndex]) },
    );
    expect(withCoincident[0].nodeIndices).toEqual([0, 2]);
  });

  it('点滑条身子 → 整条；点圆圈 → 整个；物件不存在 → 空', () => {
    const { get, ids } = setup();
    const lookup = { getObject: (id: string) => get(id) };
    expect(resolveQuickHitsoundTargets({ kind: 'part', hit: { objectId: ids.slider, part: { kind: 'body' } } }, lookup)).toEqual([
      { object: get(ids.slider) },
    ]);
    expect(resolveQuickHitsoundTargets({ kind: 'part', hit: { objectId: ids.circle, part: { kind: 'whole' } } }, lookup)).toEqual([
      { object: get(ids.circle) },
    ]);
    expect(resolveQuickHitsoundTargets({ kind: 'part', hit: { objectId: 'gone', part: { kind: 'whole' } } }, lookup)).toEqual([]);
  });
});

describe('quickHitsoundPresetSummary：面板上显示的预设文案', () => {
  it('列出 SampleSet / Additions / 点亮的音效', () => {
    expect(quickHitsoundPresetSummary(preset({ whistle: true, clap: true }, 'soft', 'auto'))).toBe(
      'SampleSet Soft · Additions Auto · Whistle + Clap',
    );
    expect(quickHitsoundPresetSummary(preset({}, 'auto', 'drum'))).toBe('SampleSet Auto · Additions Drum · 无附加音效');
  });
});

describe('quickHitsoundFocus：右键后选中物件的部位聚焦（2026-10-08 用户要求右键也触发选中效果）', () => {
  it('右键单击滑条节点 → 聚焦这些节点（面板直接显示刚改的节点）', () => {
    const { get, ids } = setup();
    const gesture = { kind: 'part', hit: { objectId: ids.slider, part: { kind: 'head' } } } as const;
    expect(quickHitsoundFocus(gesture, [{ object: get(ids.slider), nodeIndices: [0, 2] }])).toEqual({ kind: 'nodes', nodeIndices: [0, 2] });
  });

  it('右键单击滑条身子 / 圆圈、框选 → 不聚焦部位（整选）', () => {
    const { get, ids } = setup();
    expect(quickHitsoundFocus({ kind: 'part', hit: { objectId: ids.slider, part: { kind: 'body' } } }, [{ object: get(ids.slider) }])).toBeNull();
    expect(quickHitsoundFocus({ kind: 'part', hit: { objectId: ids.circle, part: { kind: 'whole' } } }, [{ object: get(ids.circle) }])).toBeNull();
    expect(
      quickHitsoundFocus({ kind: 'box', objectIds: [ids.slider] }, [{ object: get(ids.slider) }]),
    ).toBeNull();
  });
});
