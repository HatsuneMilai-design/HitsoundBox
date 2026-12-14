// 2026-10-08 时间轴红 / 绿线标签（取代贯穿全高的细线 + 悬停浮窗）：timeline/timingMarkers.ts。
// 红线 = BPM / 绿线 = 音效（组首字母 + 序号 · 音量，lazer SamplePointPiece 写法）；
// 2026-10-09 用户定：默认都在标签道正中一行，只有重叠（红绿 / 绿绿 / 红红挤不开）才分上下两行；
// 标签放不下时退短文字、再退小色块（悬停展开）；视图右缘翻转；标签 + 短引线都可点；悬停动画平滑推进。

import { describe, expect, it } from 'vitest';
import type { TimingPointRow } from '@/editor/beatmap/types';
import {
  approachHover,
  layoutTimingMarkers,
  MARKER,
  markerInk,
  pickTimingMarker,
  timingMarkerKey,
  timingMarkerLabels,
} from '@/editor/timeline/timingMarkers';

function row(partial: Partial<TimingPointRow>): TimingPointRow {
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

/** 等宽测量：每字 6px。 */
const measure = (t: string) => t.length * 6;
const toX = (t: number) => t / 10; // 10ms = 1px

describe('timingMarkerLabels', () => {
  it('红线 = BPM（最多两位小数）', () => {
    expect(timingMarkerLabels(row({ beatLength: 60000 / 172 }))).toEqual({ full: '172 BPM', short: '172' });
    expect(timingMarkerLabels(row({ beatLength: 60000 / 170.25 }))).toEqual({ full: '170.25 BPM', short: '170.25' });
  });
  it('绿线 = 音效组首字母 + 序号（0 不写）· 音量', () => {
    expect(timingMarkerLabels(row({ uninherited: false, beatLength: -100, sampleSet: 'soft', sampleIndex: 2, volume: 70 }))).toEqual({ full: 'S2 · 70%', short: 'S2' });
    expect(timingMarkerLabels(row({ uninherited: false, beatLength: -100, sampleSet: 'normal', sampleIndex: 0, volume: 60 }))).toEqual({ full: 'N · 60%', short: 'N' });
    expect(timingMarkerLabels(row({ uninherited: false, beatLength: -100, sampleSet: 'drum', sampleIndex: 0, volume: 5 })).short).toBe('D');
  });
  it('键 = 类型 + 时间（编辑后行对象换新，键不变）', () => {
    expect(timingMarkerKey(row({ time: 1200 }))).toBe('r|1200');
    expect(timingMarkerKey(row({ time: 1200, uninherited: false }))).toBe('g|1200');
  });
});

describe('layoutTimingMarkers', () => {
  const green = (time: number, over: Partial<TimingPointRow> = {}) =>
    row({ time, uninherited: false, beatLength: -100, sampleSet: 'soft', volume: 70, ...over });
  /** 标签道内容区 0..31（31 是底边线）。 */
  const centerOf = (y: number) => y + MARKER.pillH / 2;

  it('三行纵坐标：正中行在整条标签道中间；上 / 下行各在上半 / 下半中间；都落在半像素上（描边不发虚）', () => {
    expect(centerOf(MARKER.rowY.center)).toBe(15.5);
    expect(centerOf(MARKER.rowY.top)).toBe(7.5);
    expect(centerOf(MARKER.rowY.bottom)).toBe(23.5);
    for (const y of Object.values(MARKER.rowY)) expect(y % 1).toBe(0.5);
  });

  it('单独一条线（红或绿）→ 标签在正中一行；空间足够 → 完整文字，宽 = 文字 + 两侧内边距', () => {
    const m = layoutTimingMarkers([row({ time: 1000 }), green(3000)], { toX, viewW: 1000, measure });
    const red = m.find((x) => x.kind === 'red')!;
    const g = m.find((x) => x.kind === 'green')!;
    expect(red.pillY).toBe(MARKER.rowY.center);
    expect(g.pillY).toBe(MARKER.rowY.center);
    expect(red.text).toBe('120 BPM');
    expect(red.pillW).toBe(measure('120 BPM') + MARKER.padX * 2);
    expect(red.pillX).toBe(100);
    expect(g.compact).toBe(false);
  });

  it('红线和绿线重叠（同一时间）→ 分上下：红上绿下，各自完整文字', () => {
    const m = layoutTimingMarkers([green(1000), row({ time: 1000 })], { toX, viewW: 1000, measure });
    expect(m.find((x) => x.kind === 'red')!.pillY).toBe(MARKER.rowY.top);
    const g = m.find((x) => x.kind === 'green')!;
    expect(g.pillY).toBe(MARKER.rowY.bottom);
    expect(g.text).toBe('S · 70%');
  });

  it('两条绿线重叠（误加也能看见两条，用户自己挑删哪条）→ 分上下：先的在上', () => {
    const m = layoutTimingMarkers([green(1004, { volume: 40 }), green(1000)], { toX, viewW: 1000, measure });
    const first = m.find((x) => x.row.time === 1000)!;
    const second = m.find((x) => x.row.time === 1004)!;
    expect(first.pillY).toBe(MARKER.rowY.top);
    expect(second.pillY).toBe(MARKER.rowY.bottom);
    expect(second.text).toBe('S · 40%');
  });

  it('离得近但没重叠（≥ 小色块 + 间距）→ 仍在正中一行', () => {
    const m = layoutTimingMarkers([green(1000), green(1000 + (MARKER.compactW + MARKER.gap) * 10)], { toX, viewW: 1000, measure });
    expect(m.every((x) => x.pillY === MARKER.rowY.center)).toBe(true);
  });

  it('正中行的标签遇到后面分上下的一组 → 宽度只到那组为止；上下两行之间不互相挤', () => {
    // 1000 正中；1300 红绿重叠分上下；上下两行各自后面没人 → 完整文字
    const m = layoutTimingMarkers([green(1000), row({ time: 1300 }), green(1300)], { toX, viewW: 1000, measure });
    const lone = m.find((x) => x.row.time === 1000)!;
    expect(lone.pillY).toBe(MARKER.rowY.center);
    expect(lone.pillW).toBeLessThanOrEqual(30 - MARKER.gap);
    for (const x of m.filter((x) => x.row.time === 1300)) expect(x.compact).toBe(false);
  });

  it('同道下一个标签挤着 → 退短文字；再挤 → 小色块（完整文字留给悬停展开）', () => {
    const g = (time: number) => row({ time, uninherited: false, beatLength: -100, sampleSet: 'soft', sampleIndex: 2, volume: 70 });
    // 'S2 · 70%' = 8 字 → 48 + 8 = 56px；'S2' = 2 字 → 12 + 8 = 20px
    const m = layoutTimingMarkers([g(1000), g(1300), g(1500)], { toX, viewW: 1000, measure });
    expect(m[0].text).toBe('S2'); // 下一个在 30px 外：放不下完整，放得下短
    expect(m[0].compact).toBe(false);
    expect(m[1].compact).toBe(true); // 下一个在 20px 外：短的也放不下
    expect(m[1].pillW).toBe(MARKER.compactW);
    expect(m[1].fullText).toBe('S2 · 70%');
    expect(m[2].text).toBe('S2 · 70%'); // 末个：后面没有标签
  });

  it('视图右缘放不下 → 标签翻到线的左侧（引线位置不变）', () => {
    const m = layoutTimingMarkers([row({ time: 9900 })], { toX, viewW: 1000, measure });
    expect(m[0].x).toBe(990);
    expect(m[0].pillX + m[0].pillW).toBeLessThanOrEqual(1000);
    expect(m[0].pillX).toBeLessThan(m[0].x);
  });

  it('视图外的线不出标签（左侧留一个标签宽的余量，避免贴边的标签突然消失）', () => {
    const m = layoutTimingMarkers([row({ time: -5000 }), row({ time: 500 }), row({ time: 20000 })], { toX, viewW: 1000, measure });
    expect(m.map((x) => x.row.time)).toEqual([500]);
  });
});

describe('pickTimingMarker', () => {
  const markers = layoutTimingMarkers(
    [row({ time: 1000 }), row({ time: 3000, uninherited: false, beatLength: -100, sampleSet: 'soft', volume: 70 })],
    { toX, viewW: 1000, measure },
  );
  const stemBottom = 60;

  it('点在标签上 → 命中该线', () => {
    expect(pickTimingMarker(markers, { x: 110, y: MARKER.rowY.center + 4 }, { stemBottom })?.row.time).toBe(1000);
    expect(pickTimingMarker(markers, { x: 310, y: MARKER.rowY.center + 4 }, { stemBottom })?.row.time).toBe(3000);
  });

  it('点在短引线附近（±容差）→ 命中；引线以下 / 远处 → 不命中', () => {
    expect(pickTimingMarker(markers, { x: 102, y: 45 }, { stemBottom })?.row.time).toBe(1000);
    expect(pickTimingMarker(markers, { x: 102, y: 80 }, { stemBottom })).toBeNull();
    expect(pickTimingMarker(markers, { x: 200, y: 45 }, { stemBottom })).toBeNull();
  });

  it('悬停中的小色块按展开后的宽度判定（鼠标移到展开部分不丢失悬停）', () => {
    const g = (time: number) => row({ time, uninherited: false, beatLength: -100, sampleSet: 'soft', sampleIndex: 2, volume: 70 });
    const m = layoutTimingMarkers([g(1000), g(1100), g(1500)], { toX, viewW: 1000, measure });
    const compact = m[0];
    expect(compact.compact).toBe(true);
    const p = { x: compact.pillX + 30, y: compact.pillY + 4 };
    expect(pickTimingMarker(m, p, { stemBottom })?.row.time).not.toBe(1000);
    expect(pickTimingMarker(m, p, { stemBottom, expandedKey: timingMarkerKey(compact.row) })?.row.time).toBe(1000);
  });
});

describe('approachHover', () => {
  it('朝目标平滑推进，约 5 个时间常数内到位；dt = 0 不变', () => {
    expect(approachHover(0.3, 1, 0)).toBe(0.3);
    let p = 0;
    let prev = 0;
    for (let i = 0; i < 20; i++) {
      p = approachHover(p, 1, 16.7);
      expect(p).toBeGreaterThanOrEqual(prev);
      prev = p;
    }
    expect(p).toBeGreaterThan(0.99);
    expect(approachHover(1, 0, 1000)).toBeLessThan(0.01);
  });
});

describe('markerInk（标签文字色，2026-10-08 线上实测修：原嵌套混色把 rgb() 当十六进制解析 → 无效色被画布忽略）', () => {
  it('静止 = 线色；悬停 → 白；打开 → 深色（不论悬停）；中间值线性混合', () => {
    expect(markerInk('#66cc66', 0, 0)).toBe('rgb(102,204,102)');
    expect(markerInk('#66cc66', 1, 0)).toBe('rgb(255,255,255)');
    expect(markerInk('#66cc66', 1, 1)).toBe('rgb(11,11,17)');
    expect(markerInk('#ff6666', 0, 1)).toBe('rgb(11,11,17)');
    expect(markerInk('#000000', 0.5, 0)).toBe('rgb(128,128,128)');
  });
  it('输出永远是合法 rgb()（不出 NaN）', () => {
    for (const h of [0, 0.3, 1]) for (const a of [0, 0.6, 1]) expect(markerInk('#ff6666', h, a)).toMatch(/^rgb\(\d+,\d+,\d+\)$/);
  });
});
