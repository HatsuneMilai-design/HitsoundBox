// input/clipboard.ts 测试：复制/剪切/粘贴的时间偏移、stable 剪贴板文本、Ctrl+D 复制语义。

import { describe, expect, it } from 'vitest';
import { ControlPoints } from '@/editor/beatmap/controlPoints';
import type { TimingPointRow } from '@/editor/beatmap/types';
import {
  copyObjects,
  duplicateObjects,
  formatStableTimestamp,
  pasteObjects,
  serializeClipboardText,
} from '@/editor/input/clipboard';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';

function redRow(time: number, beatLength: number): TimingPointRow {
  return { time, beatLength, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 0, uninherited: true, effects: 0 };
}

describe('formatStableTimestamp（stable mm:ss:ms）', () => {
  it('格式化', () => {
    expect(formatStableTimestamp(0)).toBe('00:00:000');
    expect(formatStableTimestamp(83456)).toBe('01:23:456');
    expect(formatStableTimestamp(60000)).toBe('01:00:000');
  });

  it('负值 clamp 到 0', () => {
    expect(formatStableTimestamp(-5)).toBe('00:00:000');
  });
});

describe('serializeClipboardText', () => {
  const circles = Array.from({ length: 14 }, (_, i) =>
    createCircle({ x: 0, y: 0, time: i < 12 ? 6017 + i : 6030 }),
  );
  circles[7].newCombo = true;
  circles[12].newCombo = true;
  const [fifth, first, second] = circles.slice(11);
  const spinner = createSpinner({ time: 1000, endTime: 2000 });

  it('uses the current combo number for the twelfth object', () => {
    expect(serializeClipboardText([fifth], circles)).toBe('00:06:028 (5) -');
  });

  it('preserves combo resets in chronological order', () => {
    expect(serializeClipboardText([fifth, first, second], circles)).toBe('00:06:028 (5,1,2) -');
  });

  it('orders shuffled selections by time and breaks ties by beatmap order', () => {
    expect(serializeClipboardText([second, first, fifth], circles)).toBe('00:06:028 (5,1,2) -');
  });

  it('omits parentheses for a spinner alone', () => {
    expect(serializeClipboardText([spinner], [spinner])).toBe('00:01:000 -');
  });

  it('keeps the earliest spinner time while skipping its number', () => {
    expect(serializeClipboardText([fifth, spinner], [spinner, ...circles])).toBe('00:01:000 (5) -');
  });

  it('uses the supplied combo lookup and skips missing entries', () => {
    const info = { comboIndex: 1, comboIndexWithOffsets: 1, indexInCurrentCombo: 8, lastInCombo: false };
    expect(serializeClipboardText([fifth, first], circles, o => o === first ? info : undefined))
      .toBe('00:06:028 (9) -');
  });

  it('returns an empty string for an empty selection', () => {
    expect(serializeClipboardText([], [])).toBe('');
  });
});

describe('copy/paste（时间整体平移，保持相对间隔）', () => {
  it('粘贴偏移 = 目标时间 − min(选中 time)；逐个新 id', () => {
    const a = createCircle({ x: 10, y: 10, time: 1000 });
    const s = createSpinner({ time: 1500, endTime: 2300 });
    const clip = copyObjects([a, s]);
    const pasted = pasteObjects(clip, 5000);

    expect(pasted).toHaveLength(2);
    expect(pasted[0].time).toBe(5000); // 1000 → 5000（offset 4000）
    expect(pasted[1].time).toBe(5500); // 1500 → 5500
    expect(pasted[1].kind === 'spinner' && pasted[1].endTime).toBe(6300); // 2300 → 6300
    expect(pasted[0].id).not.toBe(a.id);
    expect(pasted[1].id).not.toBe(s.id);
    // 位置不动
    expect(pasted[0].x).toBe(10);
  });

  it('slider curvePoints 与时间字段一同复制（位置不动）', () => {
    const slider = createSlider({
      x: 100,
      y: 100,
      time: 2000,
      curvePoints: [
        { x: 100, y: 100, type: 'L' },
        { x: 300, y: 100 },
      ],
      pixelLength: 200,
    });
    const [pasted] = pasteObjects(copyObjects([slider]), 4000);
    expect(pasted.time).toBe(4000);
    expect(pasted.kind === 'slider' && pasted.curvePoints[1].x).toBe(300);
  });

  it('空剪贴板 → 空数组', () => {
    expect(pasteObjects(copyObjects([]), 1000)).toEqual([]);
  });

  it('剪贴板内容与源物件解耦（深拷贝）', () => {
    const a = createCircle({ x: 10, y: 10, time: 1000 });
    const clip = copyObjects([a]);
    a.x = 999;
    expect(clip.objects[0].x).toBe(10);
  });
});

describe('duplicateObjects（ppy/stable：原组合末尾 + 1 拍后量化到拍网格）', () => {
  const cps = new ControlPoints([redRow(1000, 500)]);

  it('选中 [2000,2500] → 目标 = snapTime(2500+500) = 3000 → 顺延 [3000,3500]', () => {
    const a = createCircle({ x: 10, y: 10, time: 2000 });
    const b = createCircle({ x: 50, y: 50, time: 2500 });
    const dup = duplicateObjects([a, b], cps, 4);
    expect(dup.map((o) => o.time)).toEqual([3000, 3500]);
    expect(dup[0].id).not.toBe(a.id);
  });

  it('单物件 → 顺延一拍（量化到 divisor 网格）', () => {
    const a = createCircle({ x: 10, y: 10, time: 2100 });
    const dup = duplicateObjects([a], cps, 4);
    // max=2100 → +500=2600 → snapTime(2600,4)：(2600−1000)/125=12.8 → 13 格 = 2625
    expect(dup[0].time).toBe(2625);
  });

  it('spinner 的 endTime 一并顺延', () => {
    const s = createSpinner({ time: 2000, endTime: 2800 });
    const dup = duplicateObjects([s], cps, 4);
    // 目标 = snapTime(2000+500) = 2500 → offset 500
    expect(dup[0].time).toBe(2500);
    expect(dup[0].kind === 'spinner' && dup[0].endTime).toBe(3300);
  });

  it('空选择 → 空数组', () => {
    expect(duplicateObjects([], cps, 4)).toEqual([]);
  });
});
