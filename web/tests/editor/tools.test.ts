// input/tools.ts 放置状态机测试。
// 基准谱面：红线 1000ms@500ms（120 BPM 4/4），SM 1.4，divisor 4 → 网格 125ms，拍距格 35px。
// 物件编辑必须显式启用；stable 连续左击加点、右击完成和红点文件兼容。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitSample, type HitSoundFlags, type TimingPointRow } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { PlacementController, REPLACE_LENIENCY_MS, type PlacementServices } from '@/editor/input/tools';
import { createCircle } from '@/editor/objects/hitObject';
import { computeSliderPath, segmentControlPoints } from '@/editor/objects/sliderPath';
import { parseOsu } from '@/editor/import/osuParser';
import { serializeOsu } from '@/editor/export/osuWriter';
import { buildHitSoundEvents } from '@/editor/hitsound/eventTable';
import { EditorDerivedState } from '@/editor/playfield/derivedState';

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

interface SetupOptions {
  placementDefaults?: { hitSound: HitSoundFlags; hitSample: HitSample } | null;
  soundMode?: boolean;
}

function setup(options: SetupOptions = {}) {
  const data = createEmptyBeatmapData();
  data.timingPoints = [row(1000, 500)];
  const bm = new EditorBeatmap(data);
  const history = new EditorHistory(bm);
  let playhead = 1000;
  const notifications: string[] = [];
  const services: PlacementServices = {
    beatmap: bm,
    history,
    getDivisor: () => 4,
    getPlayheadTime: () => playhead,
    getSliderMultiplier: () => bm.data.difficulty.sliderMultiplier,
    getPlacementDefaults: () => options.placementDefaults ?? null,
    notify: (m) => notifications.push(m),
  };
  const pc = new PlacementController(services);
  if (!options.soundMode) pc.setEditMode('objects');
  return {
    bm,
    history,
    pc,
    notifications,
    setPlayhead: (t: number) => {
      playhead = t;
    },
  };
}

describe('New Combo 放置预设', () => {
  it.each(['slider', 'spinner'] as const)('%s 开始及无长度取消都通知 UI，NC 预设保持', (tool) => {
    const { pc } = setup();
    pc.setTool(tool);
    pc.setPendingNewCombo(true);
    const states: Array<[boolean, boolean]> = [];
    pc.subscribe(() => states.push([pc.isPlacing, pc.pendingNewCombo]));
    pc.primaryClick(100, 100);
    expect(pc.secondaryClick()).toBe('cancelled');
    expect(states).toEqual([[true, true], [false, true]]);
  });

  it('默认关闭，设置不置脏；成功圆圈只消耗一次，撤销重做保留已提交 NC', () => {
    const { bm, pc, history, setPlayhead } = setup();
    const states: boolean[] = [];
    pc.subscribe(() => states.push(pc.pendingNewCombo));
    expect(pc.pendingNewCombo).toBe(false);
    pc.setPendingNewCombo(true);
    expect(history.dirty).toBe(false);
    expect(states).toEqual([true]);
    pc.setTool('circle');
    pc.primaryClick(100, 100);
    const id = bm.objects[0].id;
    expect(bm.objects[0].newCombo).toBe(true);
    expect(pc.pendingNewCombo).toBe(false);
    expect(states.at(-1)).toBe(false);
    history.undo();
    history.redo();
    expect(bm.getObject(id)?.newCombo).toBe(true);
    expect(pc.pendingNewCombo).toBe(false);
    setPlayhead(1250);
    pc.primaryClick(200, 100);
    expect(bm.objects[1].newCombo).toBe(false);
  });

  it('进行中的滑条可设置 NC，取消或无长度收尾不消耗，成功收尾才应用', () => {
    const { bm, pc } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.setPendingNewCombo(true);
    pc.cancel();
    expect(pc.pendingNewCombo).toBe(true);
    pc.primaryClick(100, 100);
    expect(pc.secondaryClick()).toBe('cancelled');
    expect(pc.pendingNewCombo).toBe(true);
    pc.primaryClick(100, 100);
    pc.updateCursor(300, 100);
    expect(pc.secondaryClick()).toBe('committed');
    expect(bm.objects[0].newCombo).toBe(true);
    expect(pc.pendingNewCombo).toBe(false);
  });

  it('无效时间拒绝放置时保留预设', () => {
    const { bm, pc, setPlayhead } = setup();
    pc.setTool('circle');
    pc.setPendingNewCombo(true);
    setPlayhead(0);
    expect(pc.primaryClick(100, 100)).toBe('invalid');
    expect(pc.pendingNewCombo).toBe(true);
    expect(bm.objects).toHaveLength(0);
  });

  it('转盘不应用 NC 且不消耗，之后的圆圈继续使用预设', () => {
    const { bm, pc, setPlayhead } = setup();
    pc.setPendingNewCombo(true);
    pc.setTool('spinner');
    pc.primaryClick(100, 100);
    setPlayhead(1500);
    pc.secondaryClick();
    expect(bm.objects[0].kind).toBe('spinner');
    expect(bm.objects[0].newCombo).toBe(false);
    expect(pc.pendingNewCombo).toBe(true);
    pc.setTool('circle');
    pc.primaryClick(100, 100);
    expect(bm.objects[1].newCombo).toBe(true);
    expect(pc.pendingNewCombo).toBe(false);
  });

  it('专注模式不能更改 NC 预设，模式取消草稿保留已设预设', () => {
    const { pc } = setup({ soundMode: true });
    pc.setPendingNewCombo(true);
    expect(pc.pendingNewCombo).toBe(false);
    pc.setEditMode('objects');
    pc.setPendingNewCombo(true);
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.setEditMode('sound');
    pc.setPendingNewCombo(false);
    expect(pc.pendingNewCombo).toBe(true);
    expect(pc.isPlacing).toBe(false);
  });
});

describe('编辑模式隔离', () => {
  it('默认音效模式不接受放置工具、点击或 ghost', () => {
    const { bm, pc, history } = setup({ soundMode: true });
    expect(pc.editMode).toBe('sound');
    for (const tool of ['circle', 'slider', 'spinner'] as const) {
      pc.setTool(tool);
      expect(pc.activeTool).toBe('select');
      expect(pc.primaryClick(100, 100)).toBe('ignored');
      expect(pc.secondaryClick()).toBe('ignored');
      expect(pc.getGhost()).toBeNull();
    }
    expect(bm.objects).toHaveLength(0);
    expect(history.canUndo).toBe(false);
  });

  it.each(['slider', 'spinner'] as const)('切回音效模式取消 %s 草稿，恢复物件模式不复活草稿', (tool) => {
    const { bm, pc } = setup();
    pc.setTool(tool);
    pc.primaryClick(100, 100);
    expect(pc.isPlacing).toBe(true);
    pc.setEditMode('sound');
    expect(pc.activeTool).toBe('select');
    expect(pc.isPlacing).toBe(false);
    expect(pc.getGhost()).toBeNull();
    pc.setEditMode('objects');
    expect(pc.activeTool).toBe('select');
    expect(pc.secondaryClick()).toBe('ignored');
    expect(bm.objects).toHaveLength(0);
  });

  it('模式和工具订阅可取消，帮助输入层在切换时中止拖动', () => {
    const { pc } = setup({ soundMode: true });
    const states: string[] = [];
    const unsubscribe = pc.subscribe(() => states.push(`${pc.editMode}:${pc.activeTool}`));
    pc.setEditMode('objects');
    pc.setTool('circle');
    pc.setEditMode('sound');
    expect(states).toEqual(['objects:select', 'objects:circle', 'sound:select']);
    unsubscribe();
    pc.setEditMode('objects');
    expect(states).toHaveLength(3);
  });
});

describe('circle 放置', () => {
  it('单击放置：time = snapTime(播放头)，位置 = 鼠标', () => {
    const { bm, pc, setPlayhead } = setup();
    pc.setTool('circle');
    setPlayhead(1100); // 吸附到 1125（(1100−1000)/125 = 0.8 → 1 格）
    expect(pc.primaryClick(100, 200)).toBe('committed');
    expect(bm.objects).toHaveLength(1);
    const o = bm.objects[0];
    expect(o.kind).toBe('circle');
    expect(o.time).toBe(1125);
    expect(o.x).toBe(100);
    expect(o.y).toBe(200);
  });

  it('位置无任何吸附：鼠标原样落点（含小数）', () => {
    const { bm, pc } = setup();
    pc.setTool('circle');
    pc.primaryClick(130.5, 70.25);
    expect(bm.objects[0].x).toBe(130.5);
    expect(bm.objects[0].y).toBe(70.25);
  });

  it('一次放置 = 一步 undo', () => {
    const { bm, history, pc } = setup();
    pc.setTool('circle');
    pc.primaryClick(100, 100);
    expect(bm.objects).toHaveLength(1);
    history.undo();
    expect(bm.objects).toHaveLength(0);
    expect(history.canUndo).toBe(false);
  });

  it('±2ms 内已有物件被替换，且与新物件同为一步 undo', () => {
    const { bm, history, pc, setPlayhead } = setup();
    const old = createCircle({ x: 50, y: 50, time: 1125 + REPLACE_LENIENCY_MS });
    bm.addObject(old);
    pc.setTool('circle');
    setPlayhead(1100); // 吸附 1125
    pc.primaryClick(100, 100);

    expect(bm.objects).toHaveLength(1);
    expect(bm.objects[0].id).not.toBe(old.id);
    expect(bm.objects[0].x).toBe(100);

    history.undo(); // 一步：新物件消失 + 旧物件还原
    expect(bm.objects).toHaveLength(1);
    expect(bm.objects[0].id).toBe(old.id);
    expect(history.canUndo).toBe(false);
  });

  it('StartTime < 首条红线 → 拒绝并提示', () => {
    const { bm, pc, notifications, setPlayhead } = setup();
    pc.setTool('circle');
    setPlayhead(500); // < 1000
    expect(pc.primaryClick(100, 100)).toBe('invalid');
    expect(bm.objects).toHaveLength(0);
    expect(notifications.length).toBeGreaterThan(0);
  });

  it('恰好在首条红线 → 允许', () => {
    const { bm, pc } = setup();
    pc.setTool('circle');
    pc.primaryClick(100, 100); // 播放头 1000 = 红线
    expect(bm.objects).toHaveLength(1);
  });

  it('位置 clamp 进 512×384', () => {
    const { bm, pc } = setup();
    pc.setTool('circle');
    pc.primaryClick(9999, -50);
    expect(bm.objects[0].x).toBe(512);
    expect(bm.objects[0].y).toBe(0);
  });

  it('新物件继承上一物件 hitSample 的 bank/volume', () => {
    const { bm, pc, setPlayhead } = setup();
    const prev = createCircle({ x: 10, y: 10, time: 1000 });
    prev.hitSample = { normalSet: 'soft', additionSet: 'drum', customIndex: 0, volume: 40 };
    bm.addObject(prev);

    pc.setTool('circle');
    setPlayhead(2000);
    pc.primaryClick(100, 100);
    const placed = bm.objects.find((o) => o.id !== prev.id)!;
    expect(placed.hitSample.normalSet).toBe('soft');
    expect(placed.hitSample.additionSet).toBe('drum');
    expect(placed.hitSample.volume).toBe(40);
    expect(placed.hitSample.normalSetInherit).toBe(false);
    expect(placed.hitSample.additionSetInherit).toBe(false);
    const event = buildHitSoundEvents(bm, new EditorDerivedState(bm)).find((item) => item.objectId === placed.id);
    expect(event?.samples[0].bank).toBe('soft');

    // 无上一物件 → 默认值
    const { bm: bm2, pc: pc2 } = setup();
    pc2.setTool('circle');
    pc2.primaryClick(100, 100);
    expect(bm2.objects[0].hitSample.normalSet).toBe('normal');
    expect(bm2.objects[0].hitSample.volume).toBe(0);
  });

  it('放置默认值（无选中时面板写入）覆盖上一物件继承，且为拷贝非引用', () => {
    const defaults = {
      hitSound: { whistle: true, finish: false, clap: true },
      hitSample: { normalSet: 'drum' as const, additionSet: 'soft' as const, customIndex: 0, volume: 70 },
    };
    const { bm, pc, setPlayhead } = setup({ placementDefaults: defaults });
    const prev = createCircle({ x: 10, y: 10, time: 1000 });
    prev.hitSample = { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 20 };
    bm.addObject(prev);

    pc.setTool('circle');
    setPlayhead(2000);
    pc.primaryClick(100, 100);
    const placed = bm.objects.find((o) => o.id !== prev.id)!;
    expect(placed.hitSample.normalSet).toBe('drum');
    expect(placed.hitSample.additionSet).toBe('soft');
    expect(placed.hitSample.volume).toBe(70);
    expect(placed.hitSound).toEqual({ whistle: true, finish: false, clap: true });
    expect(placed.hitSample).not.toBe(defaults.hitSample);
    expect(placed.hitSound).not.toBe(defaults.hitSound);
  });
});

describe('stable slider 放置（左键加点，右键完成）', () => {
  it('新滑条头尾实际发声与当前音效预设一致，落盘后依然保留', () => {
    const defaults = {
      hitSound: { whistle: true, finish: false, clap: true },
      hitSample: { normalSet: 'drum' as const, additionSet: 'soft' as const, customIndex: 0, volume: 70 },
    };
    const { bm, pc } = setup({ placementDefaults: defaults });
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.updateCursor(240, 100);
    pc.secondaryClick();
    const slider = bm.objects[0];
    if (slider.kind !== 'slider') throw new Error('应为 slider');
    expect(slider.edgeSounds).toEqual([defaults.hitSound, defaults.hitSound]);
    expect(slider.edgeSounds[0]).not.toBe(slider.edgeSounds[1]);
    expect(slider.edgeSounds[0]).not.toBe(defaults.hitSound);
    for (const beatmap of [bm, new EditorBeatmap(parseOsu(serializeOsu(bm.data)).data)]) {
      const nodes = buildHitSoundEvents(beatmap, new EditorDerivedState(beatmap)).filter((event) => event.kind === 'slider-node');
      expect(nodes).toHaveLength(2);
      for (const node of nodes) {
        expect(node.samples.map((sample) => [sample.name, sample.bank])).toEqual([
          ['hitnormal', 'drum'], ['hitwhistle', 'soft'], ['hitclap', 'soft'],
        ]);
      }
    }
  });

  it('三点为 stable 圆弧，实时预览和落盘使用同一路径及长度', () => {
    const { bm, pc, history } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.primaryClick(200, 200);
    pc.updateCursor(300, 100);
    const ghost = pc.getGhost();
    if (ghost?.kind !== 'slider') throw new Error('应为 slider ghost');
    expect(ghost.curvePoints[0].type).toBe('P');
    expect(ghost.curvePoints).toHaveLength(3);
    expect(pc.secondaryClick()).toBe('committed');
    const slider = bm.objects[0];
    if (slider.kind !== 'slider') throw new Error('应为 slider');
    expect(slider.curvePoints).toEqual(ghost.curvePoints);
    expect(slider.pixelLength).toBe(ghost.pixelLength);
    history.undo();
    expect(bm.objects).toHaveLength(0);
    history.redo();
    expect(bm.objects[0]).toEqual(slider);
  });

  it('四个以上控制点为 Bézier，不把中间白锚点当作折线转角', () => {
    const { bm, pc } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.primaryClick(150, 250);
    pc.primaryClick(250, 250);
    pc.updateCursor(300, 100);
    pc.secondaryClick();
    const slider = bm.objects[0];
    if (slider.kind !== 'slider') throw new Error('应为 slider');
    expect(slider.curvePoints[0].type).toBe('B');
    expect(segmentControlPoints(slider.curvePoints, 14)).toHaveLength(1);
    expect(computeSliderPath(slider.curvePoints).calculatedDistance).toBeLessThan(400);
  });

  it('重复点击造红锚点，整条 B 且导出/再导入保留两个独立 Bézier 段', () => {
    const { bm, pc } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.primaryClick(150, 180);
    pc.primaryClick(200, 100);
    pc.primaryClick(200, 100); // 红点，不新增可见锚点。
    pc.primaryClick(250, 20);
    pc.updateCursor(300, 100);
    const ghost = pc.getGhost();
    if (ghost?.kind !== 'slider') throw new Error('应为 slider ghost');
    expect(ghost.anchors).toHaveLength(4);
    expect(ghost.anchors[2].red).toBe(true);
    expect(ghost.curvePoints.filter((point) => point.type)).toHaveLength(1);
    pc.secondaryClick();
    const slider = bm.objects[0];
    if (slider.kind !== 'slider') throw new Error('应为 slider');
    expect(slider.curvePoints).toEqual(ghost.curvePoints);
    const segments = segmentControlPoints(slider.curvePoints, 14);
    expect(segments.map((segment) => [segment.type, segment.points.length])).toEqual([['B', 3], ['B', 3]]);
    const output = serializeOsu(bm.data);
    expect(output).toContain('B|150:180|200:100|200:100|250:20|300:100');
    const imported = parseOsu(output).data.hitObjects[0];
    if (imported.kind !== 'slider') throw new Error('应为 slider');
    expect(segmentControlPoints(imported.curvePoints, 14)).toEqual(segments);
  });

  it('最后确认点处右键不重复加尾点，末端红标不产生空段', () => {
    const { bm, pc } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.primaryClick(200, 100);
    pc.primaryClick(200, 100);
    pc.secondaryClick();
    const slider = bm.objects[0];
    if (slider.kind !== 'slider') throw new Error('应为 slider');
    expect(slider.curvePoints).toEqual([{ x: 100, y: 100, type: 'L' }, { x: 200, y: 100 }]);
  });

  it('已确认 3 个锚点后右键前微小手抖（≤4px）不追加第 4 点，保持 P 圆弧', () => {
    const { bm, pc } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.primaryClick(200, 200);
    pc.primaryClick(300, 100);
    pc.updateCursor(302, 101);
    expect(pc.secondaryClick()).toBe('committed');
    const slider = bm.objects[0];
    if (slider.kind !== 'slider') throw new Error('应为 slider');
    expect(slider.curvePoints).toHaveLength(3);
    expect(slider.curvePoints[0].type).toBe('P');
  });

  it('放置成功触发 onObjectPlaced 回调（用于自动选中新物件）', () => {
    const placedIds: string[] = [];
    const data = createEmptyBeatmapData();
    data.timingPoints = [row(1000, 500)];
    const bm = new EditorBeatmap(data);
    const history = new EditorHistory(bm);
    const pc = new PlacementController({
      beatmap: bm,
      history,
      getDivisor: () => 4,
      getPlayheadTime: () => 1000,
      getSliderMultiplier: () => 1.4,
      onObjectPlaced: (obj) => placedIds.push(obj.id),
    });
    pc.setEditMode('objects');
    pc.setTool('circle');
    expect(pc.primaryClick(150, 150)).toBe('committed');
    expect(placedIds).toEqual([bm.objects[0].id]);
  });

  it('草稿锁定起始时间，播放头推进只影响之后的新物件', () => {
    const { bm, pc, setPlayhead } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    setPlayhead(2000);
    pc.primaryClick(200, 100);
    pc.updateCursor(300, 100);
    pc.secondaryClick();
    expect(bm.objects[0].time).toBe(1000);
  });

  it('左键不会提前完成；右键完成且长度按拍网格向下取整', () => {
    const { bm, pc } = setup();
    pc.setTool('slider');
    expect(pc.primaryClick(100, 100)).toBe('ignored'); // 头部
    expect(pc.isPlacing).toBe(true);
    expect(pc.primaryClick(300, 100)).toBe('ignored');
    expect(bm.objects).toHaveLength(0);
    expect(pc.isPlacing).toBe(true);
    expect(pc.secondaryClick()).toBe('committed');
    expect(pc.isPlacing).toBe(false);

    expect(bm.objects).toHaveLength(1);
    const s = bm.objects[0];
    if (s.kind !== 'slider') throw new Error('应为 slider');
    expect(s.time).toBe(1000);
    expect(s.curvePoints).toHaveLength(2);
    expect(s.curvePoints[0]).toMatchObject({ x: 100, y: 100, type: 'L' });
    expect(s.curvePoints[1]).toMatchObject({ x: 300, y: 100 });
    // 路径长 200px → 714ms → 最近 6 格（750ms）超额 → 回退 5 格（625ms）→ 175px
    expect(s.pixelLength).toBeCloseTo(175);
    expect(s.spanCount).toBe(1);
  });

  it('长度恰好整数格 → 原长；不足一格 → 回退为实际路径长', () => {
    const { bm, pc } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.primaryClick(240, 100); // 140px = 4 格整 → 140
    pc.secondaryClick();
    const s = bm.objects[0];
    if (s.kind !== 'slider') throw new Error('应为 slider');
    expect(s.pixelLength).toBeCloseTo(140);

    const { bm: bm2, pc: pc2 } = setup();
    pc2.setTool('slider');
    pc2.primaryClick(100, 100);
    pc2.primaryClick(110, 100); // 10px → 吸附为 0 → 回退实际路径长
    pc2.secondaryClick();
    const s2 = bm2.objects[0];
    if (s2.kind !== 'slider') throw new Error('应为 slider');
    expect(s2.pixelLength).toBeCloseTo(10);
  });

  it('头尾位置均为鼠标原样（无吸附），且 clamp 进 512×384', () => {
    const { bm, pc } = setup();
    pc.setTool('slider');
    pc.primaryClick(9999, -50); // 头 clamp
    pc.primaryClick(130.5, 70.25); // 尾原样
    pc.secondaryClick();
    const s = bm.objects[0];
    if (s.kind !== 'slider') throw new Error('应为 slider');
    expect(s.curvePoints[0]).toMatchObject({ x: 512, y: 0 });
    expect(s.curvePoints[1]).toMatchObject({ x: 130.5, y: 70.25 });
    expect(s.x).toBe(512);
    expect(s.y).toBe(0);
  });

  it('右键 = 以当前游标为尾部收尾，无需先左键确认末点', () => {
    const { bm, pc } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.updateCursor(300, 100);
    expect(pc.secondaryClick()).toBe('committed');
    const s = bm.objects[0];
    if (s.kind !== 'slider') throw new Error('应为 slider');
    expect(s.curvePoints).toHaveLength(2);
    expect(s.curvePoints[1]).toMatchObject({ x: 300, y: 100 });
  });

  it('尾部与头部同点（距离 0）→ 放弃', () => {
    const { bm, pc } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.primaryClick(100, 100);
    expect(pc.isPlacing).toBe(true);
    expect(pc.secondaryClick()).toBe('cancelled');
    expect(pc.isPlacing).toBe(false);
    expect(bm.objects).toHaveLength(0);
  });

  it('Esc 取消：不入图', () => {
    const { bm, pc } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    expect(pc.cancel()).toBe(true);
    expect(pc.isPlacing).toBe(false);
    expect(bm.objects).toHaveLength(0);
  });

  it('首红线之前开始 → 拒绝且不进入放置状态', () => {
    const { bm, pc, notifications, setPlayhead } = setup();
    pc.setTool('slider');
    setPlayhead(500);
    expect(pc.primaryClick(100, 100)).toBe('invalid');
    expect(pc.isPlacing).toBe(false);
    expect(notifications.length).toBeGreaterThan(0);
    expect(bm.objects).toHaveLength(0);
  });

  it('滑条放置替换同时间圆圈，连同旧物件音效一步 undo', () => {
    const { bm, history, pc } = setup();
    const old = createCircle({ x: 50, y: 50, time: 1001 });
    old.hitSound.clap = true;
    old.hitSample = { normalSet: 'soft', additionSet: 'drum', customIndex: 3, volume: 45 };
    bm.addObject(old);
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.primaryClick(300, 100);
    pc.secondaryClick();
    expect(bm.objects).toHaveLength(1);
    expect(bm.objects[0].kind).toBe('slider');
    history.undo();
    expect(bm.objects).toHaveLength(1);
    expect(bm.objects[0].id).toBe(old.id);
    expect(bm.objects[0].hitSound.clap).toBe(true);
    expect(bm.objects[0].hitSample).toEqual(old.hitSample);
  });

  it('滑条继承上一物件 bank/volume', () => {
    const { bm, pc, setPlayhead } = setup();
    const prev = createCircle({ x: 10, y: 10, time: 1000 });
    prev.hitSample = { normalSet: 'drum', additionSet: 'normal', customIndex: 0, volume: 55 };
    bm.addObject(prev);
    pc.setTool('slider');
    setPlayhead(2000);
    pc.primaryClick(100, 100);
    pc.primaryClick(300, 100);
    pc.secondaryClick();
    const s = bm.objects.find((o) => o.kind === 'slider')!;
    expect(s.hitSample.normalSet).toBe('drum');
    expect(s.hitSample.volume).toBe(55);
  });

  it('完成后立即可放新滑条，草稿不混入上一根', () => {
    const { bm, pc, setPlayhead } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.primaryClick(300, 100);
    pc.secondaryClick();
    expect(bm.objects).toHaveLength(1);
    setPlayhead(2000);
    expect(pc.primaryClick(50, 50)).toBe('ignored'); // 新滑条头部
    expect(pc.isPlacing).toBe(true);
    pc.updateCursor(150, 150);
    expect(pc.secondaryClick()).toBe('committed');
    expect(bm.objects).toHaveLength(2);
  });
});

describe('spinner 放置状态机', () => {
  it('点开始（time=播放头）→ 播放头推进 → 再点结束', () => {
    const { bm, pc, setPlayhead } = setup();
    pc.setTool('spinner');
    pc.primaryClick(300, 200); // 位置无关（spinner 固定中心）
    expect(pc.isPlacing).toBe(true);
    setPlayhead(2000);
    expect(pc.primaryClick(300, 200)).toBe('committed');
    const s = bm.objects[0];
    if (s.kind !== 'spinner') throw new Error('应为 spinner');
    expect(s.time).toBe(1000);
    expect(s.endTime).toBe(2000);
    expect(s.x).toBe(256);
    expect(s.y).toBe(192);
  });

  it('右键同样结束', () => {
    const { bm, pc, setPlayhead } = setup();
    pc.setTool('spinner');
    pc.primaryClick(0, 0);
    setPlayhead(1500);
    expect(pc.secondaryClick()).toBe('committed');
    expect(bm.objects[0].kind === 'spinner' && bm.objects[0].endTime).toBe(1500);
  });

  it('endTime ≤ startTime → 放弃', () => {
    const { bm, pc } = setup();
    pc.setTool('spinner');
    pc.primaryClick(0, 0); // start 1000
    expect(pc.primaryClick(0, 0)).toBe('cancelled'); // 播放头未动
    expect(bm.objects).toHaveLength(0);
    expect(pc.isPlacing).toBe(false);
  });

  it('Esc 取消', () => {
    const { bm, pc } = setup();
    pc.setTool('spinner');
    pc.primaryClick(0, 0);
    expect(pc.cancel()).toBe(true);
    expect(bm.objects).toHaveLength(0);
  });
});

describe('ghost 预览状态', () => {
  it('静止滑条草稿复用预览，锚点/游标/拍长变更会更新', () => {
    const { pc, bm } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    pc.updateCursor(300, 100);
    const first = pc.getGhost();
    expect(pc.getGhost()).toBe(first);
    pc.updateCursor(300, 100);
    expect(pc.getGhost()).toBe(first);
    bm.setDifficultyField('sliderMultiplier', 2);
    const faster = pc.getGhost();
    expect(faster).not.toBe(first);
    if (faster?.kind !== 'slider') throw new Error('应为 slider ghost');
    expect(faster.pixelLength).toBe(200);
    pc.primaryClick(200, 150);
    const anchored = pc.getGhost();
    expect(anchored).not.toBe(faster);
    pc.updateCursor(350, 100);
    expect(pc.getGhost()).not.toBe(anchored);
  });

  it('select 工具无 ghost；circle 工具 ghost 跟随鼠标原样位置与时间（无吸附）', () => {
    const { pc, setPlayhead } = setup();
    expect(pc.getGhost()).toBeNull();
    pc.setTool('circle');
    pc.updateCursor(130.5, 70.25);
    setPlayhead(1100);
    const ghost = pc.getGhost();
    if (ghost?.kind !== 'circle') throw new Error('应为 circle ghost');
    expect(ghost.x).toBe(130.5);
    expect(ghost.y).toBe(70.25);
    expect(ghost.time).toBe(1125);
    expect(ghost.valid).toBe(true);
  });

  it('首红线之前 ghost 标红（valid=false）', () => {
    const { pc, setPlayhead } = setup();
    pc.setTool('circle');
    setPlayhead(500);
    const ghost = pc.getGhost();
    if (ghost?.kind !== 'circle') throw new Error('应为 circle ghost');
    expect(ghost.valid).toBe(false);
    expect(ghost.time).toBe(500);
  });

  it('slider 工具 ghost：未点击 = 仅游标；点击头部后 = 头部点 + 游标（无吸附）', () => {
    const { pc } = setup();
    pc.setTool('slider');
    pc.updateCursor(133.7, 71.2);
    const idle = pc.getGhost();
    if (idle?.kind !== 'slider') throw new Error('应为 slider ghost');
    expect(idle.points).toHaveLength(0);
    expect(idle.cursor).toEqual({ x: 133.7, y: 71.2 });

    pc.primaryClick(100, 100);
    pc.updateCursor(400, 200);
    const placing = pc.getGhost();
    if (placing?.kind !== 'slider') throw new Error('应为 slider ghost');
    expect(placing.anchors).toEqual([{ x: 100, y: 100 }]);
    expect(placing.cursor).toEqual({ x: 400, y: 200 });
    expect(placing.time).toBe(1000);
    expect(placing.valid).toBe(true);
  });

  it('spinner 放置中 ghost 的 endTime 跟随播放头', () => {
    const { pc, setPlayhead } = setup();
    pc.setTool('spinner');
    pc.primaryClick(0, 0);
    setPlayhead(1750);
    const ghost = pc.getGhost();
    if (ghost?.kind !== 'spinner') throw new Error('应为 spinner ghost');
    expect(ghost.startTime).toBe(1000);
    expect(ghost.endTime).toBe(1750);
  });

  it('切换工具取消进行中的放置', () => {
    const { pc } = setup();
    pc.setTool('slider');
    pc.primaryClick(100, 100);
    expect(pc.isPlacing).toBe(true);
    pc.setTool('circle');
    expect(pc.isPlacing).toBe(false);
    expect(pc.activeTool).toBe('circle');
  });
});
