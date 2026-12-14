// 滑条路径按内容缓存（2026-10-10 性能）：派生状态重算时，控制点 / 长度 / 格式版本都没变的滑条
// 直接复用上一轮的路径对象（音效编辑不再重算全部滑条几何）；几何一变就重算。
// 身子贴图缓存按路径对象认，路径复用 → 贴图复用；路径换了 / 半径 / 颜色变了 → 重画。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState, sliderPathKey } from '@/editor/playfield/derivedState';
import { SliderBodyCache, type SliderBodySprite } from '@/editor/playfield/sliderBody';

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

function makeBeatmap() {
  const data = createEmptyBeatmapData();
  data.timingPoints = [{ ...red }];
  for (let i = 0; i < 3; i++) {
    data.hitObjects.push(
      createSlider({
        id: `s${i}`,
        x: 100,
        y: 100,
        time: 1000 + i * 1000,
        spanCount: 1,
        curvePoints: [
          { x: 100, y: 100, type: 'B' },
          { x: 200, y: 150 + i },
          { x: 300, y: 100 },
        ],
        pixelLength: 220,
      }),
    );
  }
  return new EditorBeatmap(data);
}

const pathOf = (d: EditorDerivedState, id: string) => d.objects.find((o) => o.object.id === id)!.path;

describe('派生状态：滑条路径按内容复用', () => {
  it('音效编辑后全部滑条路径对象不变、revision 加一', () => {
    const bm = makeBeatmap();
    const d = new EditorDerivedState(bm);
    const before = ['s0', 's1', 's2'].map((id) => pathOf(d, id));
    const rev = d.revision;
    bm.setHitSound('s1', { whistle: true, finish: false, clap: false });
    expect(d.revision).toBe(rev + 1);
    expect(['s0', 's1', 's2'].map((id) => pathOf(d, id))).toEqual(before);
    ['s0', 's1', 's2'].forEach((id, i) => expect(pathOf(d, id)).toBe(before[i]));
  });

  it('改了几何的滑条重算，其余照旧复用', () => {
    const bm = makeBeatmap();
    const d = new EditorDerivedState(bm);
    const p0 = pathOf(d, 's0');
    const p1 = pathOf(d, 's1');
    bm.setObjectPosition('s1', 150, 120);
    expect(pathOf(d, 's0')).toBe(p0);
    expect(pathOf(d, 's1')).not.toBe(p1);
    expect(pathOf(d, 's1')!.path[0]).toEqual({ x: 150, y: 120 });
  });

  it('改了长度 / 格式版本也重算', () => {
    const bm = makeBeatmap();
    const d = new EditorDerivedState(bm);
    const p0 = pathOf(d, 's0');
    d.setFormatVersion(9);
    expect(pathOf(d, 's0')).not.toBe(p0);
    const s0 = bm.objects.find((o) => o.id === 's0')!;
    expect(s0.kind).toBe('slider');
    if (s0.kind === 'slider') {
      expect(sliderPathKey(s0, 9)).not.toBe(sliderPathKey({ ...s0, pixelLength: 100 }, 9));
      expect(sliderPathKey(s0, 9)).not.toBe(
        sliderPathKey({ ...s0, curvePoints: s0.curvePoints.map((p, i) => (i === 0 ? { ...p, type: 'L' as const } : p)) }, 9),
      );
    }
  });
});

describe('SliderBodyCache：按路径对象 / 半径 / 颜色判断过期', () => {
  function counting() {
    let calls = 0;
    const render = (): SliderBodySprite => {
      calls++;
      return { canvas: { width: 10, height: 10 } as HTMLCanvasElement, minX: 0, minY: 0, width: 5, height: 5 };
    };
    return { render, calls: () => calls };
  }

  it('同一路径对象 → 复用；换了路径对象 / 半径 / 颜色 → 重画且像素总量不重复计', () => {
    const f = counting();
    const c = new SliderBodyCache({ render: f.render });
    const a = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
    const b = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
    c.get('s', a, 10, [1, 2, 3]);
    c.get('s', a, 10, [1, 2, 3]);
    expect(f.calls()).toBe(1);
    c.get('s', b, 10, [1, 2, 3]);
    expect(f.calls()).toBe(2);
    c.get('s', b, 11, [1, 2, 3]);
    expect(f.calls()).toBe(3);
    c.get('s', b, 11, [9, 2, 3]);
    expect(f.calls()).toBe(4);
    expect(c.pixels).toBe(100);
  });
});
