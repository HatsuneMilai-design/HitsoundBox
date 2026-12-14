import { DEFAULT_BEAT_LENGTH, DEFAULT_METER } from '../beatmap/controlPoints';
import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { HitObject } from '../beatmap/types';
import type { EditorCommand } from '../history/commands';
import { snapTimeToGridLine, type GridRedLine } from './grid';

export interface ObjectTimeChange {
  id: string;
  time: number;
  endTime?: number;
}

/** 抓取偏移保留：吸附被抓物件的起点，其余物件保持相对时间，不逐个吸附。 */
export function objectTimeDragDelta(anchorTime: number, earliestTime: number, pointerDelta: number,
  redLines: readonly GridRedLine[], divisor: number): number {
  const reds = redLines.length ? redLines : [{ time: 0, beatLength: DEFAULT_BEAT_LENGTH, meter: DEFAULT_METER }];
  const snapped = Math.round(snapTimeToGridLine(anchorTime + pointerDelta, reds, divisor));
  return Math.max(-earliestTime, snapped - anchorTime);
}

/** 只改起点；转盘同时平移终点，滑条路径／像素长／折返和音效保持原样。 */
export function previewObjectTimes(originals: readonly HitObject[], delta: number): HitObject[] {
  return originals.map(object => object.kind === 'spinner'
    ? { ...object, time: object.time + delta, endTime: object.endTime + delta }
    : { ...object, time: object.time + delta });
}

/** 批量时间变更一次通知／一次撤销；记录同刻物件原顺序，移走再撤销不倒序。 */
export class MoveObjectTimesCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label = '拖动物件时间';
  private before: readonly ObjectTimeChange[] | null;
  private readonly after: readonly ObjectTimeChange[];
  private order: readonly string[];

  constructor(beatmap: EditorBeatmap, after: readonly ObjectTimeChange[]) {
    this.after = after.map(item => ({ ...item }));
    this.before = after.every(({ id }) => beatmap.getObject(id)) ? after.map(({ id }) => {
      const object = beatmap.getObject(id)!;
      return object.kind === 'spinner' ? { id, time: object.time, endTime: object.endTime } : { id, time: object.time };
    }) : null;
    this.order = beatmap.objects.map(object => object.id);
  }

  do(beatmap: EditorBeatmap): void {
    if (!this.before) { this.before = this.after.flatMap(({ id }) => { const o = beatmap.getObject(id); return !o ? [] : [o.kind === 'spinner' ? { id, time: o.time, endTime: o.endTime } : { id, time: o.time }]; }); this.order = beatmap.objects.map(o => o.id); }
    beatmap.setObjectTimes(this.after, this.order);
  }
  undo(beatmap: EditorBeatmap): void { beatmap.setObjectTimes(this.before ?? [], this.order); }
}
