import { describe, expect, it } from 'vitest';
import { createEmptyBeatmapData, type EditorBeatmapData } from '@/editor/beatmap/types';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { ControlPoints } from '@/editor/beatmap/controlPoints';
import { PREDEFINED_DIVISORS } from '@/editor/timeline/grid';
import {
  SNAP_DETECT_DIVISORS,
  inspectBeatmapSnap,
  planSnapAlignment,
  sliderDurationFromParams,
} from '@/editor/beatmap/snapInspector';

function makeBeatmap(): EditorBeatmapData {
  const data = createEmptyBeatmapData();
  data.difficulty.sliderMultiplier = 1.4; // 120 BPM (beatLength=500) => pxPerMs = 140 / 500 = 0.28
  data.timingPoints.push({
    time: 1000,
    beatLength: 500,
    meter: 4,
    sampleSet: 'normal',
    sampleIndex: 0,
    volume: 100,
    uninherited: true,
    effects: 0,
  });
  return data;
}

describe('snapInspector (全物件 Snap 偏移检查与时间轴对齐规划)', () => {
  it('检查圆圈、滑条头尾与转盘起止点：< 2ms 容差放行，>= 2ms 精确报出', () => {
    const data = makeBeatmap();
    // 1000ms 为 1/1 红线点；1250ms 为 1/2 合法点
    data.hitObjects.push(
      createCircle({ id: 'c-ok', x: 100, y: 100, time: 1001 }), // +1ms 容差内
      createCircle({ id: 'c-bad', x: 150, y: 100, time: 1255 }), // 距 1250ms 差 5ms
      createSlider({
        id: 'sl-tail-bad',
        x: 200,
        y: 120,
        time: 1500, // 头对齐 1/1 (1500ms)
        curvePoints: [{ x: 200, y: 120 }, { x: 280, y: 120 }],
        spanCount: 1,
        pixelLength: 71.4, // 71.4 / 0.28 = 255ms -> tail=1755ms (距 1750ms 差 5ms)
      }),
      createSpinner({
        id: 'sp-both-bad',
        time: 2004, // 距 2000ms 差 4ms
        endTime: 3006, // 距 3000ms 差 6ms
      }),
    );

    const report = inspectBeatmapSnap({
      timingPoints: data.timingPoints,
      hitObjects: data.hitObjects,
      sliderMultiplier: data.difficulty.sliderMultiplier,
    });
    expect(report.hasRedLine).toBe(true);
    expect(report.totalIssues).toBe(4);
    expect(report.affectedObjectCount).toBe(3);
    expect(report.countsByPart).toEqual({
      circle: 1,
      slider_head: 0,
      slider_tail: 1,
      spinner_start: 1,
      spinner_end: 1,
    });
    expect(report.items.some((x) => x.objectId === 'c-ok')).toBe(false);
    expect(report.items.map((x) => `${x.objectId}:${x.part}`)).toEqual([
      'c-bad:circle',
      'sl-tail-bad:slider_tail',
      'sp-both-bad:spinner_start',
      'sp-both-bad:spinner_end',
    ]);
  });

  it('智能分档默认对齐优先吸附到粗拍（含编辑器当前 beatDivisor），不被 1/12 或 1/16 拉偏', () => {
    const data = makeBeatmap();
    // 1/16 在 1000ms 后第一拍为 1000 + 500/16 = 1031.25 (round 1031)
    // 在 1000 + 3ms = 1003ms（仅偏移 3ms）：智能常用分档 [1,2,3,4,6,8] + 当前 4 分音 => 应回到 1000ms，而非 1031ms
    data.hitObjects.push(
      createCircle({ id: 'c-near-downbeat', x: 100, y: 100, time: 1003 }),
    );
    const plan = planSnapAlignment(data, { currentDivisor: 4 });
    expect(plan.alignDivisors).toEqual([1, 2, 3, 4, 6, 8]);
    expect(plan.timeChanges).toEqual([{ id: 'c-near-downbeat', time: 1000 }]);

    // 1167ms 是 1/3 (1000 + 500/3 = 1166.67) 合法点，若明确指定按 1/4 对齐则应收束到 1125ms
    const dataTriplet = makeBeatmap();
    dataTriplet.hitObjects.push(createCircle({ id: 'c-trip', x: 120, y: 120, time: 1167 }));
    const explicitPlan = planSnapAlignment(dataTriplet, { divisors: [4] });
    expect(explicitPlan.alignDivisors).toEqual([4]);
    expect(explicitPlan.timeChanges).toEqual([{ id: 'c-trip', time: 1125 }]);
  });

  it('对齐后保证滑条 pixelLength > 0 且转盘 endTime > time', () => {
    const data = makeBeatmap();
    data.hitObjects.push(
      createSlider({
        id: 'sl-short',
        x: 100,
        y: 100,
        time: 1004,
        curvePoints: [{ x: 100, y: 100 }, { x: 120, y: 100 }],
        spanCount: 1,
        pixelLength: 4.2, // 约 15ms，如果直接四舍五入可能 <= start，需自动推进到下一个节拍点保证 > 0
      }),
      createSpinner({
        id: 'sp-short',
        time: 2003,
        endTime: 2015, // 起止接近同一节拍，校准后 endTime 必须严格大于 time
      }),
    );

    const plan = planSnapAlignment(data, { currentDivisor: 4 });
    const slLen = plan.sliderLengthChanges.find((c) => c.id === 'sl-short');
    expect(slLen && slLen.afterPixelLength).toBeGreaterThan(0);

    const spTime = plan.timeChanges.find((c) => c.id === 'sp-short');
    expect(spTime).toBeDefined();
    expect(spTime!.endTime!).toBeGreaterThan(spTime!.time);
  });

  it('SNAP_DETECT_DIVISORS 覆盖全部 PREDEFINED_DIVISORS 且导出的 sliderDurationFromParams 计算折返滑条时长', () => {
    expect(SNAP_DETECT_DIVISORS).toEqual(PREDEFINED_DIVISORS);

    const data = makeBeatmap();
    // 1/5 拍 = 100ms, 1/7 拍 ≈ 71.43ms
    data.hitObjects.push(
      createCircle({ id: 'c-5th', x: 100, y: 100, time: 1100 }),
      createCircle({ id: 'c-7th', x: 120, y: 120, time: 1071 }),
    );
    const report = inspectBeatmapSnap({
      timingPoints: data.timingPoints,
      hitObjects: data.hitObjects,
      sliderMultiplier: data.difficulty.sliderMultiplier,
    });
    expect(report.totalIssues).toBe(0);

    const sl = createSlider({
      id: 'sl-dur',
      x: 100,
      y: 100,
      time: 1000,
      curvePoints: [{ x: 100, y: 100 }, { x: 240, y: 100 }],
      spanCount: 3,
      pixelLength: 140,
    });
    const cp = new ControlPoints(data.timingPoints);
    expect(sliderDurationFromParams(sl, sl.time, data.difficulty.sliderMultiplier, cp)).toBeCloseTo(1500, 6);
  });
});
