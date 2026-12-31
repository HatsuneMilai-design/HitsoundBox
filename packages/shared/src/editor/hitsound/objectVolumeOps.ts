import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import { effectiveTimingVolume } from '../beatmap/controlPoints';
import type { TimingPointRow } from '../beatmap/types';
import { outcome, AddTimingPointCommand, UpdateTimingPointCommand, type EditorCommand } from '../history/commands';
import type { VolumeLaneObject } from '../layout/TimelineVolumeLane';
import { beatLengthFromSv } from '../timing/timingPanelModel';
import { CONTROL_POINT_LENIENCY } from './eventTable';

export function objectVolumeCommands(beatmap: EditorBeatmap, targets: readonly VolumeLaneObject[], volumePct: number): EditorCommand[] {
  if (effectiveTimingVolume(volumePct) !== volumePct) return [];
  const cp = beatmap.controlPoints;
  const cmds: EditorCommand[] = [];
  const seenExisting = new Set<TimingPointRow>();
  const insertedTimes = new Set<number>();
  const clearedIds = new Set<string>();
  for (const target of targets) {
    const objectId = target.objectId ?? target.id;
    const obj = beatmap.getObject(objectId);
    if (!obj) continue;
    const time = obj.kind === 'spinner' ? obj.endTime : obj.kind === 'slider' ? target.time : obj.time;
    const timeMs = Math.round(time);
    const queryTime = time + CONTROL_POINT_LENIENCY;
    const winner = cp.winnerRowAt(queryTime);
    // winnerRowAt falls back to the first row even if it is beyond the playback window.
    const existing = winner && winner.time <= queryTime && winner.time >= timeMs - 1 ? winner : null;
    if (existing && !existing.uninherited) {
      if (!seenExisting.has(existing) && existing.volume !== volumePct) {
        seenExisting.add(existing);
        cmds.push(new UpdateTimingPointCommand(existing, { ...existing, volume: volumePct }));
      }
    } else {
      // A later red line would override a green at the object. Pair it with a green instead.
      const insertAt = Math.max(timeMs, existing?.time ?? timeMs);
      if (!insertedTimes.has(insertAt)) {
        insertedTimes.add(insertAt);
        const sample = cp.samplePointAt(insertAt, beatmap.data.general);
        cmds.push(new AddTimingPointCommand({
          time: insertAt,
          beatLength: beatLengthFromSv(cp.svAt(insertAt)),
          meter: cp.timingPointAt(insertAt).meter,
          sampleSet: sample.sampleSet,
          sampleIndex: sample.sampleIndex,
          volume: volumePct,
          uninherited: false,
          effects: cp.kiaiAt(insertAt) ? 1 : 0,
        }));
      }
    }
    if (obj.kind === 'slider' || !obj.hitSample.volume || clearedIds.has(objectId)) continue;
    clearedIds.add(objectId);
    let hasExecuted = false;
    let clearedOnLastDo = false;
    let previousVolume: number | null = null;
    cmds.push({
      label: '修改 HitSample',
      conflictKeys: [`object:${objectId}:hitSample`],
      do(bm) {
        clearedOnLastDo = false;
        const first = !hasExecuted;
        hasExecuted = true;
        if (bm.controlPoints.samplePointAt(queryTime, bm.data.general).volume !== volumePct) return outcome(false, 1);
        const cur = bm.getObject(objectId);
        if (!cur || cur.hitSample.volume <= 0) return outcome(false, 1);
        if (first) previousVolume = cur.hitSample.volume;
        else if (previousVolume === null || cur.hitSample.volume !== previousVolume) return outcome(false, 1);
        bm.setHitSample(objectId, { ...structuredClone(cur.hitSample), volume: 0 });
        clearedOnLastDo = true;
        return outcome(true);
      },
      undo(bm) {
        if (!clearedOnLastDo || previousVolume === null) return outcome(false, 1);
        clearedOnLastDo = false;
        const cur = bm.getObject(objectId);
        if (!cur || cur.hitSample.volume !== 0) return outcome(false, 1);
        bm.setHitSample(objectId, { ...structuredClone(cur.hitSample), volume: previousVolume });
        return outcome(true);
      },
    });
  }
  return cmds;
}
