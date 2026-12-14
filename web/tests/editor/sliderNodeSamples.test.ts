// Sound Editor Phase 7（用户 §二十二契约）逐节点音效复核测试。
// 契约例：Head=Soft+Whistle、Repeat=Drum+Clap、Tail=Normal+Finish。
// 固定：事件表逐节点样本组合（edgeSounds + edgeSets 双侧）、tick 恒随本体
// SampleSet（hitnormal 改名 slidertick，不可独立设置）、以及节点试听复用的
// sliderNodeSampleSpecs 与事件表同源一致（含 normal/addition 侧拆分的场景）。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type EditorBeatmapData, type TimingPointRow } from '@/editor/beatmap/types';
import { buildHitSoundEvents, sliderNodeSampleSpecs, type HitSoundSampleSpec } from '@/editor/hitsound/eventTable';
import { createSlider } from '@/editor/objects/hitObject';
import { EditorDerivedState, type DerivedObject } from '@/editor/playfield/derivedState';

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

function makeBeatmap(edit?: (data: EditorBeatmapData) => void): EditorBeatmap {
  const data = createEmptyBeatmapData();
  data.difficulty = { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 };
  data.timingPoints = [redLine({ time: 0 })];
  edit?.(data);
  return new EditorBeatmap(data);
}

/** §二十二示例图：spanCount=2 滑条，Head=Soft+Whistle、Repeat=Drum+Clap、Tail=Normal+Finish。 */
function contractBeatmap(): EditorBeatmap {
  return makeBeatmap((d) => {
    d.hitObjects.push(
      createSlider({
        x: 100,
        y: 100,
        time: 1000,
        id: 's1',
        spanCount: 2,
        curvePoints: [
          { x: 100, y: 100, type: 'L' },
          { x: 380, y: 100 },
        ],
        pixelLength: 280,
        edgeSounds: [
          { whistle: true, finish: false, clap: false }, // Head：Whistle
          { whistle: false, finish: false, clap: true }, // Repeat：Clap
          { whistle: false, finish: true, clap: false }, // Tail：Finish
        ],
        edgeSets: [
          { normalSet: 'soft', additionSet: 'soft' }, // Head：Soft
          { normalSet: 'drum', additionSet: 'drum' }, // Repeat：Drum
          { normalSet: 'normal', additionSet: 'normal' }, // Tail：Normal
        ],
      }),
    );
  });
}

function derivedObjectOf(bm: EditorBeatmap, derived: EditorDerivedState, id: string): DerivedObject {
  return derived.objects.find((o) => o.object.id === id)!;
}

function namesBanks(specs: readonly HitSoundSampleSpec[]): [string, string][] {
  return specs.map((s) => [s.name, s.bank]);
}

describe('§二十二契约例：Head=Soft+Whistle / Repeat=Drum+Clap / Tail=Normal+Finish', () => {
  it('事件表逐节点样本组合与契约一致（时间 1000/2000/3000）', () => {
    const bm = contractBeatmap();
    const events = buildHitSoundEvents(bm, new EditorDerivedState(bm)).filter((e) => e.kind === 'slider-node');
    expect(events.map((e) => [e.nodeIndex, e.time])).toEqual([
      [0, 1000],
      [1, 2000],
      [2, 3000],
    ]);
    expect(namesBanks(events[0].samples)).toEqual([
      ['hitnormal', 'soft'],
      ['hitwhistle', 'soft'],
    ]);
    expect(namesBanks(events[1].samples)).toEqual([
      ['hitnormal', 'drum'],
      ['hitclap', 'drum'],
    ]);
    expect(namesBanks(events[2].samples)).toEqual([
      ['hitnormal', 'normal'],
      ['hitfinish', 'normal'],
    ]);
  });

  it('tick 恒随本体 SampleSet（不可独立设置）：slidertick = 本体有效 normal bank', () => {
    const bm = contractBeatmap(); // 本体 hitSample 默认全继承 → 控制点 normal
    const ticks = buildHitSoundEvents(bm, new EditorDerivedState(bm)).filter((e) => e.kind === 'slider-tick');
    expect(ticks.length).toBeGreaterThan(0);
    for (const t of ticks) {
      expect(t.samples).toHaveLength(1);
      expect(t.samples[0].name).toBe('slidertick');
      expect(t.samples[0].bank).toBe('normal'); // 控制点 sampleSet
    }
  });

  it('sliderNodeSampleSpecs 与该节点事件 samples 同源一致（节点试听 = 实际发声组合）', () => {
    const bm = contractBeatmap();
    const derived = new EditorDerivedState(bm);
    const d = derivedObjectOf(bm, derived, 's1');
    const events = buildHitSoundEvents(bm, derived).filter((e) => e.kind === 'slider-node' && e.objectId === 's1');
    for (let i = 0; i <= 2; i++) {
      const specs = sliderNodeSampleSpecs(bm, d, i);
      const ev = events.find((e) => e.nodeIndex === i)!;
      expect(specs).toEqual(ev.samples);
    }
  });
});

describe('节点 normal/addition 侧拆分（面板新增能力）', () => {
  it('Head：normal=soft + addition=drum → hitnormal soft + hitwhistle drum', () => {
    const bm = makeBeatmap((d) => {
      d.hitObjects.push(
        createSlider({
          x: 100,
          y: 100,
          time: 1000,
          id: 's2',
          spanCount: 1,
          curvePoints: [
            { x: 100, y: 100, type: 'L' },
            { x: 380, y: 100 },
          ],
          pixelLength: 280,
          edgeSounds: [
            { whistle: true, finish: false, clap: false },
            { whistle: false, finish: false, clap: false },
          ],
          edgeSets: [
            { normalSet: 'soft', additionSet: 'drum' },
            { normalSet: 'normal', additionSet: 'normal' },
          ],
        }),
      );
    });
    const derived = new EditorDerivedState(bm);
    const specs = sliderNodeSampleSpecs(bm, derivedObjectOf(bm, derived, 's2'), 0);
    expect(namesBanks(specs)).toEqual([
      ['hitnormal', 'soft'],
      ['hitwhistle', 'drum'],
    ]);
  });

  it('节点 inherit 标记保留时走控制点（sliderNodeSampleSpecs 与事件表同语义）', () => {
    const bm = makeBeatmap((d) => {
      d.timingPoints.push(redLine({ time: 500, sampleSet: 'drum', uninherited: false, beatLength: -100 }));
      d.hitObjects.push(
        createSlider({
          x: 100,
          y: 100,
          time: 1000,
          id: 's3',
          spanCount: 1,
          curvePoints: [
            { x: 100, y: 100, type: 'L' },
            { x: 380, y: 100 },
          ],
          pixelLength: 280,
          edgeSounds: [
            { whistle: true, finish: false, clap: false },
            { whistle: false, finish: false, clap: false },
          ],
          edgeSets: [
            { normalSet: 'normal', additionSet: 'normal', normalSetInherit: true, additionSetInherit: true },
            { normalSet: 'soft', additionSet: 'soft' },
          ],
        }),
      );
    });
    const derived = new EditorDerivedState(bm);
    const d = derivedObjectOf(bm, derived, 's3');
    expect(namesBanks(sliderNodeSampleSpecs(bm, d, 0))).toEqual([
      ['hitnormal', 'drum'], // inherit → 控制点 drum
      ['hitwhistle', 'drum'], // additionSetInherit → 有效 normal
    ]);
    expect(namesBanks(sliderNodeSampleSpecs(bm, d, 1))).toEqual([['hitnormal', 'soft']]); // 显式节点不受控制点影响
  });
});
