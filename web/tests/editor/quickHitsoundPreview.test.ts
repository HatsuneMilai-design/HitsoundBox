import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitObject, type HitSample } from '@/editor/beatmap/types';
import { quickHitsoundPreviewSpecs } from '@/editor/hitsound/quickHitsoundPreview';
import type { PartFocus } from '@/editor/hitsound/nodeFocus';
import type { QuickHitsoundPreset } from '@/editor/hitsound/quickHitsound';
import { createCircle, createSlider, createSpinner, defaultHitSample, defaultHitSound } from '@/editor/objects/hitObject';
import { EditorDerivedState } from '@/editor/playfield/derivedState';

function setup() {
  const data = createEmptyBeatmapData();
  data.timingPoints = [
    { time: 0, beatLength: 500, meter: 4, sampleSet: 'soft', sampleIndex: 3, volume: 64, uninherited: true, effects: 0 },
    { time: 1500, beatLength: -100, meter: 4, sampleSet: 'drum', sampleIndex: 4, volume: 40, uninherited: false, effects: 0 },
  ];
  const circle = createCircle({ x: 0, y: 0, time: 1000 });
  const slider = createSlider({
    x: 0, y: 0, time: 1000, spanCount: 2,
    curvePoints: [{ x: 0, y: 0, type: 'L' }, { x: 140, y: 0 }], pixelLength: 140,
  });
  const spinner = createSpinner({ time: 1000, endTime: 2000 });
  data.hitObjects = [circle, slider, spinner];
  const beatmap = new EditorBeatmap(data);
  const derived = new EditorDerivedState(beatmap);
  const preset: QuickHitsoundPreset = { hitSound: defaultHitSound(), hitSample: defaultHitSample() };
  const preview = (selected: readonly HitObject[] = [], focus: PartFocus | null = null, timeMs = 1000, nextPreset = preset) =>
    quickHitsoundPreviewSpecs({ beatmap, derived, selected, focus, timeMs, preset: nextPreset });
  return { beatmap, derived, circle, slider, spinner, preset, preview };
}

describe('quickHitsoundPreviewSpecs：预设控件试听', () => {
  it('无选中：Auto 继承当前时间+5 的 bank/序号/音量，hitnormal 恒在', () => {
    const { preview } = setup();
    expect(preview([], null, 1496)).toEqual([
      { name: 'hitnormal', bank: 'drum', customIndex: 4, volume: 40, sampleRef: undefined, rawFilename: undefined, layered: false, via: 'explicit' },
    ]);
  });

  it('SampleSet/Additions 变更试听更新后的各侧 bank，附加音效按实际发声次序叠加', () => {
    const { preview, preset } = setup();
    const updated: QuickHitsoundPreset = {
      hitSample: { normalSet: 'drum', additionSet: 'normal' },
      hitSound: { ...preset.hitSound, whistle: true, finish: true, clap: true },
    };
    const specs = preview([], null, 1000, updated);
    expect(specs.map((spec) => [spec.name, spec.bank])).toEqual([
      ['hitnormal', 'drum'], ['hitfinish', 'normal'], ['hitwhistle', 'normal'], ['hitclap', 'normal'],
    ]);
    expect(specs.map((spec) => spec.layered)).toEqual([true, false, false, false]);
  });

  it('关闭每个 addition 后试听剩余组合；最后一个关闭仍试听 hitnormal', () => {
    const { preview, preset } = setup();
    const flags = { whistle: true, finish: true, clap: true };
    for (const flag of ['whistle', 'finish', 'clap'] as const) {
      flags[flag] = false;
      const names = preview([], null, 1000, { ...preset, hitSound: { ...flags } }).map((spec) => spec.name);
      expect(names).not.toContain(`hit${flag}`);
      expect(names[0]).toBe('hitnormal');
      expect(names).toHaveLength(1 + Object.values(flags).filter(Boolean).length);
    }
  });

  it('Additions Auto 跟随修改后的显式 SampleSet', () => {
    const { preview, preset } = setup();
    const specs = preview([], null, 1000, {
      hitSample: { normalSet: 'normal', additionSet: 'drum', additionSetInherit: true },
      hitSound: { ...preset.hitSound, whistle: true },
    });
    expect(specs.map((spec) => spec.bank)).toEqual(['normal', 'normal']);
  });
});

describe('quickHitsoundPreviewSpecs：选中物件使用实际发声规格', () => {
  it('圈用物件时间+5，保留物件音量/序号/自定义文件及绑定', () => {
    const { preview, circle } = setup();
    const sample: HitSample = {
      normalSet: 'normal', additionSet: 'drum', customIndex: 7, volume: 35,
      sampleRef: { kind: 'library', entryKey: '/sounds|dir/kick.wav' }, rawFilename: 'kick.wav',
    };
    circle.hitSample = sample;
    circle.hitSound.clap = true;
    const specs = preview([circle], null, 2000);
    expect(specs.map((spec) => [spec.name, spec.bank, spec.customIndex, spec.volume])).toEqual([
      ['hitnormal', 'normal', 7, 35], ['hitclap', 'drum', 7, 35],
    ]);
    expect(specs.every((spec) => spec.sampleRef === sample.sampleRef && spec.rawFilename === 'kick.wav')).toBe(true);
  });

  it('转盘用结束时间+5 的控制点，不用开始时间或当前时钟', () => {
    const { preview, spinner } = setup();
    spinner.hitSound.finish = true;
    expect(preview([spinner], null, 500).map((spec) => [spec.name, spec.bank, spec.customIndex, spec.volume])).toEqual([
      ['hitnormal', 'drum', 4, 40], ['hitfinish', 'drum', 4, 40],
    ]);
  });

  it('滑条聚焦取首个有效节点，按该节点时间、edgeSounds 与 edgeSets 发声', () => {
    const { preview, slider } = setup();
    slider.edgeSounds[2].clap = true;
    slider.edgeSets[2] = { normalSet: 'normal', additionSet: 'soft' };
    const specs = preview([slider], { kind: 'nodes', nodeIndices: [9, 2, 0] });
    expect(specs.map((spec) => [spec.name, spec.bank, spec.customIndex, spec.volume])).toEqual([
      ['hitnormal', 'normal', 4, 40], ['hitclap', 'soft', 4, 40],
    ]);
  });

  it('滑条忽略行尾的序号/音量/绑定，自定义音效组与音量由节点控制点决定', () => {
    const { preview, slider } = setup();
    slider.hitSample = {
      ...defaultHitSample(), customIndex: 9, volume: 20,
      sampleRef: { kind: 'library', entryKey: '/sounds|wrong.wav' }, rawFilename: 'wrong.wav',
    };
    const specs = preview([slider], { kind: 'nodes', nodeIndices: [2] });
    expect(specs[0]).toMatchObject({ bank: 'drum', customIndex: 4, volume: 40 });
    expect(specs[0].sampleRef).toBeUndefined();
    expect(specs[0].rawFilename).toBeUndefined();
  });

  it('整选滑条/过期节点聚焦用头节点作代表，控制点序号与音量跟随头节点', () => {
    const { preview, slider } = setup();
    slider.edgeSounds[0].whistle = true;
    expect(preview([slider]).map((spec) => [spec.name, spec.bank, spec.customIndex, spec.volume])).toEqual([
      ['hitnormal', 'soft', 3, 64], ['hitwhistle', 'soft', 3, 64],
    ]);
    expect(preview([slider], { kind: 'nodes', nodeIndices: [-1, 99, NaN] })).toEqual(preview([slider]));
  });

  it('滑条身子只有 sliderslide 与已开启的 sliderwhistle，不试听节点 Finish/Clap', () => {
    const { preview, slider } = setup();
    slider.hitSample = { normalSet: 'normal', additionSet: 'drum', customIndex: 8, volume: 15 };
    slider.hitSound = { whistle: true, finish: true, clap: true };
    const focus: PartFocus = { kind: 'body' };
    expect(preview([slider], focus).map((spec) => [spec.name, spec.bank, spec.customIndex, spec.volume])).toEqual([
      ['sliderslide', 'normal', 3, 64], ['sliderwhistle', 'drum', 3, 64],
    ]);
    slider.hitSound.whistle = false;
    expect(preview([slider], focus).map((spec) => spec.name)).toEqual(['sliderslide']);
  });

  it('多选只试听首个目标，节点/body 聚焦不误作用于多选', () => {
    const { preview, slider, circle } = setup();
    slider.edgeSounds[0].finish = true;
    const selected = [slider, circle];
    expect(preview(selected, { kind: 'body' })).toEqual(preview([slider]));
    expect(preview(selected, { kind: 'nodes', nodeIndices: [2] })).toEqual(preview([slider]));
  });

  it('纯规格生成不修改预设、选中物件或聚焦集合，缺失派生物件安全跳过', () => {
    const { preview, slider, circle, preset, derived } = setup();
    const focus: PartFocus = { kind: 'nodes', nodeIndices: [2, 0] };
    const before = structuredClone({ slider, circle, preset, focus });
    preview([slider], focus);
    preview([], null, 1000, preset);
    expect({ slider, circle, preset, focus }).toEqual(before);
    const detached = createSlider({ x: 0, y: 0, time: 0 });
    expect(derived.objects.some((d) => d.object.id === detached.id)).toBe(false);
    expect(preview([detached])).toEqual([]);
  });
});
