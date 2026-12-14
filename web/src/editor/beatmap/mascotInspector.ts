import type { OffscreenObjectItem } from '../playfield/offscreenHighlight';
import { inspectBeatmapSnap } from './snapInspector';
import type { HitObject, TimingPointRow } from './types';

export type MascotBeatmapIssueKind =
  | 'overlapping-green-lines'
  | 'offscreen-objects'
  | 'overlapping-objects'
  | 'missing-red-line'
  | 'unsnapped-objects';

export interface MascotBeatmapIssue {
  kind: MascotBeatmapIssueKind;
  signature: string;
  count: number;
  firstTimeMs: number;
  firstObjectId?: string;
  summary: string;
}

import { formatEditorTimestamp } from '@shared/lib/formatEditorTimestamp';
export { formatEditorTimestamp };

export function inspectBeatmapIssues(params: {
  timingPoints: readonly TimingPointRow[];
  objects: readonly HitObject[];
  offscreenObjects: readonly OffscreenObjectItem[];
  sliderMultiplier?: number;
}): MascotBeatmapIssue[] {
  const { timingPoints, objects, offscreenObjects, sliderMultiplier } = params;
  const issues: MascotBeatmapIssue[] = [];

  // 1. 绿线重叠：同一时刻（<= 0.5ms）存在 2 条及以上继承控制点
  const greenPoints = timingPoints
    .filter((tp) => !tp.uninherited && Number.isFinite(tp.time))
    .slice()
    .sort((a, b) => a.time - b.time);

  const overlappingGreenTimes: number[] = [];
  for (let i = 0; i < greenPoints.length; ) {
    const startTime = greenPoints[i].time;
    let j = i + 1;
    while (j < greenPoints.length && Math.abs(greenPoints[j].time - startTime) <= 0.5) {
      j += 1;
    }
    if (j - i >= 2) {
      overlappingGreenTimes.push(Math.round(startTime));
    }
    i = j;
  }
  if (overlappingGreenTimes.length > 0) {
    const sampleTimes = overlappingGreenTimes.slice(0, 3).map(formatEditorTimestamp).join('、');
    issues.push({
      kind: 'overlapping-green-lines',
      signature: `gl:${overlappingGreenTimes.length}:${overlappingGreenTimes.slice(0, 6).join(',')}`,
      count: overlappingGreenTimes.length,
      firstTimeMs: overlappingGreenTimes[0],
      summary: `有 ${overlappingGreenTimes.length} 处绿线时间重叠（位置：${sampleTimes}${overlappingGreenTimes.length > 3 ? ' 等' : ''}）`,
    });
  }

  // 2. 物件超出 4:3 屏幕
  if (offscreenObjects.length > 0) {
    const first = offscreenObjects[0];
    const sampleTimes = offscreenObjects.slice(0, 3).map((item) => formatEditorTimestamp(item.time)).join('、');
    issues.push({
      kind: 'offscreen-objects',
      signature: `off:${offscreenObjects.length}:${first.id}:${Math.round(first.time)}`,
      count: offscreenObjects.length,
      firstTimeMs: first.time,
      firstObjectId: first.id,
      summary: `有 ${offscreenObjects.length} 个物件超出屏幕（位置：${sampleTimes}${offscreenObjects.length > 3 ? ' 等' : ''}）`,
    });
  }

  // 3. 非转盘物件几乎同时间同坐标叠在一起（误放重复物件）
  const nonSpinners = objects
    .filter((o) => o.kind !== 'spinner')
    .slice()
    .sort((a, b) => a.time - b.time);
  const overlapPairs: { time: number; id: string }[] = [];
  for (let i = 0; i < nonSpinners.length - 1; i++) {
    const a = nonSpinners[i];
    for (let j = i + 1; j < nonSpinners.length; j++) {
      const b = nonSpinners[j];
      if (b.time - a.time > 2) break;
      if (Math.hypot(b.x - a.x, b.y - a.y) <= 4) {
        overlapPairs.push({ time: a.time, id: b.id });
        break;
      }
    }
  }
  if (overlapPairs.length > 0) {
    const sampleTimes = overlapPairs.slice(0, 3).map((item) => formatEditorTimestamp(item.time)).join('、');
    issues.push({
      kind: 'overlapping-objects',
      signature: `oo:${overlapPairs.length}:${overlapPairs[0].id}:${Math.round(overlapPairs[0].time)}`,
      count: overlapPairs.length,
      firstTimeMs: overlapPairs[0].time,
      firstObjectId: overlapPairs[0].id,
      summary: `发现 ${overlapPairs.length} 处几乎同坐标同时间的重叠物件（位置：${sampleTimes}${overlapPairs.length > 3 ? ' 等' : ''}）`,
    });
  }

  // 4. 缺少红线或绿线跑在首条红线前面
  if (objects.length > 0) {
    const redPoints = timingPoints.filter((tp) => tp.uninherited).sort((a, b) => a.time - b.time);
    const earliestRed = redPoints[0]?.time ?? null;
    const earliestGreen = greenPoints[0]?.time ?? null;
    if (earliestRed === null) {
      issues.push({
        kind: 'missing-red-line',
        signature: `mr:none:${Math.round(objects[0].time)}`,
        count: 1,
        firstTimeMs: objects[0].time,
        summary: '整张图还没有红线（基准 BPM）',
      });
    } else if (earliestGreen !== null && earliestGreen < earliestRed - 0.5) {
      issues.push({
        kind: 'missing-red-line',
        signature: `mr:before:${Math.round(earliestGreen)}`,
        count: 1,
        firstTimeMs: earliestGreen,
        summary: `首条绿线跑在第一条红线前面了（${formatEditorTimestamp(earliestGreen)}）`,
      });
    }
  }

  // 5. 物件或滑条尾/转盘起止未对齐合法节拍细分（>= 2ms）
  const snapReport = inspectBeatmapSnap({
    timingPoints: [...timingPoints],
    hitObjects: [...objects],
    sliderMultiplier,
  });
  if (snapReport.totalIssues > 0) {
    const first = snapReport.items[0];
    const sampleTimes = snapReport.items
      .slice(0, 3)
      .map((item) => item.timestamp)
      .join('、');
    issues.push({
      kind: 'unsnapped-objects',
      signature: `snap:${snapReport.totalIssues}:${first.objectId}:${Math.round(first.timeMs)}`,
      count: snapReport.totalIssues,
      firstTimeMs: first.timeMs,
      firstObjectId: first.objectId,
      summary: `有 ${snapReport.totalIssues} 处物件或滑条尾未对齐节拍线（位置：${sampleTimes}${snapReport.totalIssues > 3 ? ' 等' : ''}）`,
    });
  }

  return issues;
}
