import { DEFAULT_BEAT_LENGTH, DEFAULT_METER } from '../beatmap/controlPoints';
import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { HitObject } from '../beatmap/types';
import { canApplyObjectTime, objectTimeKeys, outcome, type EditorCommand } from '../history/commands';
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
  private edits: { from: ObjectTimeChange; to: ObjectTimeChange }[] = [];

  constructor(beatmap: Pick<EditorBeatmap, 'getObject'>, after: readonly ObjectTimeChange[]) {
    for (const { id, time, endTime } of after) {
      const obj = beatmap.getObject(id);
      if (!obj) continue;
      const from: ObjectTimeChange = { id, time: obj.time };
      const to: ObjectTimeChange = { id, time };
      if (obj.kind === 'spinner') {
        from.endTime = obj.endTime;
        to.endTime = endTime ?? obj.endTime;
      }
      if (from.time !== to.time || from.endTime !== to.endTime) this.edits.push({ from, to });
    }
  }
  retainUnconflicted(conflicts: (key: string) => boolean) {
    this.edits = this.edits.filter(({ from }) => !objectTimeKeys(from.id, from).some(conflicts));
    return !!this.edits.length;
  }
  get conflictKeys() { return this.edits.flatMap(({ from }) => objectTimeKeys(from.id, from)); }
  do(bm: EditorBeatmap) { return this.apply(bm, false); }
  undo(bm: EditorBeatmap) { return this.apply(bm, true); }
  private apply(bm: EditorBeatmap, reverse: boolean) {
    const count = this.edits.length;
    this.edits = this.edits.filter(({ from, to }) => {
      const obj = bm.getObject(from.id);
      return obj && canApplyObjectTime(obj, reverse ? to : from, reverse ? from : to);
    });
    if (this.edits.length) bm.setObjectTimes(this.edits.map(edit => reverse ? edit.from : edit.to));
    return outcome(!!this.edits.length, count - this.edits.length);
  }
}
