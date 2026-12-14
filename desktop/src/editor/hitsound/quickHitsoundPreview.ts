// 右键功能开启时，预设/当前选中控件变更的试听规格。纯函数沿用实际发声的继承规则。

import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { HitObject, HitSample, HitSoundFlags } from '../beatmap/types';
import type { EditorDerivedState } from '../playfield/derivedState';
import { buildAuditionSpec, type AuditionPreviewSpec, type AuditionSampleName } from './audition';
import { CONTROL_POINT_LENIENCY, sliderNodeSampleSpecs } from './eventTable';
import type { PartFocus } from './nodeFocus';
import type { QuickHitsoundPreset } from './quickHitsound';
import { sliderLoopSpecs } from './slideLoop';

export interface QuickHitsoundPreviewOptions {
  beatmap: EditorBeatmap;
  derived: EditorDerivedState;
  /** 控件修改后的当前物件；多选用首个目标作代表，不叠加所有选中物件。 */
  selected: readonly HitObject[];
  focus: PartFocus | null;
  /** 没有选中物件时使用刚更新的预设。 */
  preset: QuickHitsoundPreset;
  timeMs: number;
}

function sampleNames(flags: HitSoundFlags): AuditionSampleName[] {
  const names: AuditionSampleName[] = ['hitnormal'];
  if (flags.finish) names.push('hitfinish');
  if (flags.whistle) names.push('hitwhistle');
  if (flags.clap) names.push('hitclap');
  return names;
}

/** 更新后完整组合（含关闭某附加音效后的剩余组合），无选中时继承当前位置控制点。 */
export function quickHitsoundPreviewSpecs(options: QuickHitsoundPreviewOptions): AuditionPreviewSpec[] {
  const { beatmap, derived, selected, focus, preset, timeMs } = options;
  const object = selected[0];
  if (object?.kind === 'slider') {
    const d = derived.objects.find((candidate) => candidate.object.id === object.id);
    if (!d) return [];
    if (selected.length === 1 && focus?.kind === 'body') {
      // 身子只发 slide/whistle；有限样本文件自然播完，不启动 playLoop 或遗留计时器。
      return sliderLoopSpecs(beatmap, d).map((spec) => ({
        name: spec.name,
        bank: spec.bank,
        customIndex: spec.customIndex ?? 0,
        volume: spec.volume,
        layered: false,
        via: 'inherited',
      }));
    }
    const focusedNode = selected.length === 1 && focus?.kind === 'nodes'
      ? focus.nodeIndices.find((index) => Number.isInteger(index) && index >= 0 && index <= object.spanCount)
      : undefined;
    return sliderNodeSampleSpecs(beatmap, d, focusedNode ?? 0);
  }

  const flags = object?.hitSound ?? preset.hitSound;
  const sample: HitSample = object?.hitSample ?? { ...preset.hitSample, customIndex: 0, volume: 0 };
  const at = object?.kind === 'spinner' ? object.endTime : object?.time ?? timeMs;
  const point = beatmap.controlPoints.samplePointAt(at + CONTROL_POINT_LENIENCY, beatmap.data.general);
  return sampleNames(flags).map((name) => ({
    ...buildAuditionSpec(name, sample, point),
    layered: name === 'hitnormal' && (flags.whistle || flags.finish || flags.clap),
  }));
}
