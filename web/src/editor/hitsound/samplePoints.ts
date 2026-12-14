// 样本点跳转（2026-10-08，Ctrl+Shift+←/→）：逐条移植 lazer Editor.seekSamplePoint。
//
// - 播放头在某条滑条内部（向后：start ≤ t < end；向前：start < t ≤ end）→ 在该滑条的样本点间走：
//   头、主样本点（第一段中点——lazer 把物件本体 Samples 画在头与第一个折返之间 = 本编辑器的「身子」）、
//   每个折返、尾；
// - 否则 → 向后跳到下一个物件起点；向前跳到上一个物件（滑条取 EndTime = 尾，圈 / 转盘取 StartTime）。
// lazer 跳到后在该点弹音效浮窗；本编辑器的音效编辑就是 Hitsound 面板，所以结果带上「选中谁、聚焦哪个部位」。
// 比较带 1ms 容差：seek 后播放头与样本点可能差亚毫秒，不容差会原地打转。

import type { HitObject, Slider } from '../beatmap/types';
import type { PartFocus } from './nodeFocus';

/** DerivedObject 的子集（按时间排序）。 */
export interface SamplePointObject {
  object: HitObject;
  time: number;
  endTime: number;
}

export interface SamplePointTarget {
  time: number;
  objectId: string;
  /** 滑条部位（头 / 折返 / 尾 = 节点；主样本点 = 身子）；圈 / 转盘 = null（整物件）。 */
  focus: PartFocus | null;
}

const EPS = 1;
const lt = (a: number, b: number) => a < b - EPS;
const gt = (a: number, b: number) => a > b + EPS;

/** 滑条样本点（升序）：[头, 主样本点, 折返 1…, 尾]，与聚焦部位一一对应。 */
function sliderSamplePoints(d: SamplePointObject): { time: number; focus: PartFocus }[] {
  const spanCount = Math.max(1, (d.object as Slider).spanCount);
  const duration = d.endTime - d.time;
  const points: { time: number; focus: PartFocus }[] = [
    { time: d.time, focus: { kind: 'nodes', nodeIndices: [0] } },
    { time: d.time + duration / spanCount / 2, focus: { kind: 'body' } },
  ];
  for (let i = 0; i < spanCount; i++) {
    points.push({ time: d.time + (duration * (i + 1)) / spanCount, focus: { kind: 'nodes', nodeIndices: [i + 1] } });
  }
  return points;
}

export function findSamplePoint(objects: readonly SamplePointObject[], t: number, dir: 1 | -1): SamplePointTarget | null {
  // lazer：LastOrDefault(p => p is IHasRepeats && …)——取起点最晚的、包住播放头的滑条。
  let current: SamplePointObject | null = null;
  for (const d of objects) {
    if (d.object.kind !== 'slider') continue;
    const inside = dir < 0 ? lt(d.time, t) && !lt(d.endTime, t) : !gt(d.time, t) && gt(d.endTime, t);
    if (inside) current = d;
  }

  if (current) {
    const points = sliderSamplePoints(current);
    const found = dir < 0 ? points.filter((p) => lt(p.time, t)).pop() : points.find((p) => gt(p.time, t));
    return found ? { time: found.time, objectId: current.object.id, focus: found.focus } : null;
  }

  if (dir < 0) {
    const prev = objects.filter((d) => lt(d.time, t)).pop();
    if (!prev) return null;
    if (prev.object.kind === 'slider') {
      const spanCount = (prev.object as Slider).spanCount;
      return { time: prev.endTime, objectId: prev.object.id, focus: { kind: 'nodes', nodeIndices: [spanCount] } };
    }
    return { time: prev.time, objectId: prev.object.id, focus: null };
  }

  const next = objects.find((d) => gt(d.time, t));
  if (!next) return null;
  return {
    time: next.time,
    objectId: next.object.id,
    focus: next.object.kind === 'slider' ? { kind: 'nodes', nodeIndices: [0] } : null,
  };
}
