// 物件 id 跨会话冲突回归（Phase 10 浏览器实测发现的真实 bug）。
// createObjectId 是模块级计数器，页面刷新归 1；工程恢复把上一会话持久化的
// ho_1..ho_N 原样带入 → 新放置物件领到撞车 id。removeObjects 按 id 集合删除，
// 撞车导致「改 A 连带删 B」、undo 恢复错位（浏览器实测：放置后拖拽/undo 逐个
// 丢失当时排在最前的物件）。修复：EditorBeatmap 构造 / replaceData 时用
// reserveObjectIds 把计数器抬到已有 ho_N 之上；createObjectId 另用会话前缀
// ho_<8hex>_N，避免书签异步加载前的新物件与旧会话 id 冲突。
//
// 注意：模块计数器在测试文件内单调推进，各用例使用互不重叠的 id 号段。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { PlacementController, type PlacementServices } from '@/editor/input/tools';
import { createCircle, createObjectId, createSlider, createSpinner, reserveObjectIds } from '@/editor/objects/hitObject';

function row(time: number, beatLength: number): TimingPointRow {
  return {
    time,
    beatLength,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 0,
    uninherited: beatLength > 0,
    effects: 0,
  };
}

/** 模拟「上一会话保存、本会话恢复」的谱面：物件带持久化 id（前缀 ho_ 号段）。 */
function restoredData(idBase: number) {
  const data = createEmptyBeatmapData();
  data.timingPoints = [row(0, 500)];
  const id = (n: number) => `ho_${idBase + n}`;
  data.hitObjects = [
    createCircle({ id: id(1), x: 256, y: 192, time: 1000 }),
    createCircle({ id: id(2), x: 320, y: 192, time: 1500 }),
    createCircle({ id: id(3), x: 192, y: 192, time: 2000 }),
    createSlider({ id: id(4), x: 256, y: 128, time: 2500, curvePoints: [{ x: 256, y: 128 }, { x: 384, y: 160 }], spanCount: 1, pixelLength: 150 }),
    createSpinner({ id: id(5), time: 4000, endTime: 6000 }),
  ];
  return data;
}

function makePlacement(bm: EditorBeatmap, history: EditorHistory): PlacementController {
  const playhead = 13000;
  const services: PlacementServices = {
    beatmap: bm,
    history,
    getDivisor: () => 4,
    getPlayheadTime: () => playhead,
    getSliderMultiplier: () => bm.data.difficulty.sliderMultiplier,
    notify: () => {},
  };
  const placement = new PlacementController(services);
  placement.setEditMode('objects');
  return placement;
}

const timesOf = (bm: EditorBeatmap) => bm.objects.map((o) => o.time).sort((a, b) => a - b);
const generatedNumber = (id: string) => Number(id.slice(id.lastIndexOf('_') + 1));

describe('物件 id 跨会话冲突', () => {
  // 本用例依赖「文件内首个测试、计数器=1」：恢复 ho_1..ho_5 后首次放置
  // 在无修复时会领到 ho_1 与 1000ms 圈撞车。
  it('恢复工程后放置 + ±2ms 替换：不牵连同 id 的旧物件', () => {
    const bm = new EditorBeatmap(restoredData(0));
    const history = new EditorHistory(bm);
    const pc = makePlacement(bm, history);
    pc.setTool('circle');

    expect(pc.primaryClick(248, 124)).toBe('committed'); // 放置 @13000
    expect(bm.objects).toHaveLength(6);
    expect(pc.primaryClick(248, 124)).toBe('committed'); // 同刻新放置替换
    expect(timesOf(bm)).toEqual([1000, 1500, 2000, 2500, 4000, 13000]);

    history.undo(); // 撤销替换事务 → 精确还原，不多删不漏恢
    expect(timesOf(bm)).toEqual([1000, 1500, 2000, 2500, 4000, 13000]);
    history.redo();
    expect(timesOf(bm)).toEqual([1000, 1500, 2000, 2500, 4000, 13000]);
  });

  it('replaceData 抬计数器：后续生成的 id 不撞恢复物件', () => {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    bm.replaceData(restoredData(1000)); // ho_1001..ho_1005
    const generated = createObjectId();
    expect(bm.objects.some((o) => o.id === generated)).toBe(false);
    expect(generatedNumber(generated)).toBeGreaterThan(1005);
  });

  it('新会话前缀格式不会与旧格式 ho_100 冲突', () => {
    reserveObjectIds(['ho_100']);
    const generated = createObjectId();
    expect(generated).toMatch(/^ho_[0-9a-f]{8}_\d+$/);
    expect(generated).not.toBe('ho_100');
    expect(generatedNumber(generated)).toBeGreaterThan(100);
  });

  it('构造抬计数器：delete 键删除语义（按 id）只删目标', () => {
    const bm = new EditorBeatmap(restoredData(2000)); // ho_2001..ho_2005
    const history = new EditorHistory(bm);
    const pc = makePlacement(bm, history);
    pc.setTool('circle');
    pc.primaryClick(248, 124); // 放置 @13000
    const placed = bm.objects.find((o) => o.time === 13000);
    expect(placed).toBeDefined();
    bm.removeObject(placed!.id);
    expect(timesOf(bm)).toEqual([1000, 1500, 2000, 2500, 4000]);
  });
});

// 顺序敏感：本 describe 依赖文件内计数器已推进到前面用例之上，故放在最后；
// 使用远高于前面号段的 9001，避免与既有用例抢占同一个 ho_N。
describe('书签引用已删除物件 id', () => {
  it('reserveObjectIds 抬高计数器后，createObjectId 不再生成被书签引用的旧 id', () => {
    reserveObjectIds(['ho_9001']);
    const generated = createObjectId();
    expect(generated).not.toBe('ho_9001');
    expect(generatedNumber(generated)).toBeGreaterThan(9001);
  });
});

describe('超大 ID 不污染计数器', () => {
  it('超过安全整数的后缀被忽略，后续 id 不重复', () => {
    reserveObjectIds(['ho_' + '9'.repeat(400)]);
    const a = createObjectId(), b = createObjectId();
    expect(a).not.toBe(b);
    expect(a).not.toContain('Infinity');
  });
});
