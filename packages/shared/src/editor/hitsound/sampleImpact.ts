import { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { HitObject } from '../beatmap/types';
import { EditorHistory } from '../history/history';
import { applySampleIndex, type ApplySampleIndexResult } from './sampleIndexOps';

export interface SampleImpact {
  ranges: { start: number; end: number }[];
  changes: ApplySampleIndexResult;
  selected: number;
}

/** Run the real command against an isolated model. Never edits the live history. */
export function previewSampleIndex(bm: EditorBeatmap, targets: readonly HitObject[], index: number, contentEnd: number): SampleImpact {
  const copy = new EditorBeatmap(structuredClone(bm.data));
  const ids = new Set(targets.map(o => o.id));
  const changes = applySampleIndex(new EditorHistory(copy), copy, copy.objects.filter(o => ids.has(o.id)), index);
  const end = bm.objects.reduce((n, o) => Math.max(n, o.kind === 'spinner' ? o.endTime : o.time), Math.max(0, contentEnd)) + 1;
  const times = [...new Set([0, end, ...bm.controlPoints.rows.map(r => r.time), ...copy.controlPoints.rows.map(r => r.time)])]
    .filter(t => t >= 0 && t <= end).sort((a, b) => a - b);
  const ranges: SampleImpact['ranges'] = [];
  for (let i = 0; i + 1 < times.length; i++) {
    const start = times[i], stop = times[i + 1];
    if (bm.controlPoints.samplePointAt(start, bm.data.general).sampleIndex === copy.controlPoints.samplePointAt(start, copy.data.general).sampleIndex) continue;
    const previous = ranges.at(-1);
    if (previous?.end === start) previous.end = stop;
    else ranges.push({ start, end: stop });
  }
  return { ranges, changes, selected: ids.size };
}
