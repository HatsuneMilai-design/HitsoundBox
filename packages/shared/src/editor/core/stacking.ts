// OsuBeatmapProcessor 堆叠算法移植（纯函数，原地改 StackingSubject.stackHeight）。
// 语义逐行对照 ppy/osu osu.Game.Rulesets.Osu/Beatmaps/OsuBeatmapProcessor.cs：
// - ApplyStacking：先清 0，version ≥ 6 走新算法（forward extendedEnd 扩展 + 反向扫描），否则旧算法。
// - calculateStackThreshold = (int)TimePreempt × StackLeniency（preempt 向零截断，结果保持 float）。
// - 新算法圈分支对时间差做 (int) 截断（stable 兼容），滑条分支不截断。
// - 旧算法内层用 j.StartTime 更新窗口（stable bug，ppy 注释明确保留）；旧算法不排除 spinner。
// 偏移公式 StackedPosition = Position + StackHeight × Scale × (−6.4, −6.4)
// 见 osu.Game.Rulesets.Osu/Objects/OsuHitObject.cs。

/** ppy OsuBeatmapProcessor.STACK_DISTANCE。 */
export const STACK_DISTANCE = 3;

/** 参与堆叠计算的最小物件视图（由调用方从编辑器物件+路径几何构建）。 */
export interface StackingSubject {
  startTime: number;
  /** GetEndTime()：circle=startTime，spinner=endTime 字段，slider=startTime+时长。 */
  endTime: number;
  /** Position。 */
  x: number;
  y: number;
  /** EndPosition：circle/spinner=Position，slider=末 span 终点。 */
  endX: number;
  endY: number;
  kind: 'circle' | 'slider' | 'spinner';
  /** 输出：堆叠高度（负值 = 下压）。 */
  stackHeight: number;
}

export interface StackingOptions {
  /** .osu 格式版本：≥6 新算法，<6 旧算法。 */
  version: number;
  /** General.StackLeniency。 */
  stackLeniency: number;
  /** 物件 TimePreempt（取整前的浮点值；ppy 在阈值计算处做 (int) 截断）。 */
  timePreempt: number;
}

/** ppy OsuHitObject.StackOffset：StackHeight × Scale × −6.4f（两轴同值，单精度乘积）。 */
export function stackOffset(stackHeight: number, scale: number): number {
  return Math.fround(Math.fround(stackHeight * scale) * Math.fround(-6.4));
}

function distance(x1: number, y1: number, x2: number, y2: number): number {
  return Math.hypot(x1 - x2, y1 - y2);
}

export function applyStacking(
  objects: StackingSubject[],
  options: StackingOptions,
  startIndex = 0,
  endIndex = objects.length - 1,
): void {
  if (objects.length === 0) return;

  // Reset stacking（ppy 对全量清 0；范围更新时只需清范围内，范围外由算法的
  // extendedStart/extendedEnd 机制按需清）。
  for (let i = startIndex; i <= endIndex; i++) objects[i].stackHeight = 0;

  if (options.version >= 6) applyStackingNew(objects, options, startIndex, endIndex);
  else applyStackingOld(objects, options);
}

function applyStackingNew(objects: StackingSubject[], options: StackingOptions, startIndex: number, endIndex: number): void {
  const stackThreshold = Math.trunc(options.timePreempt) * options.stackLeniency;

  let extendedEndIndex = endIndex;

  if (endIndex < objects.length - 1) {
    // 前向扩展 end index，把堆在范围物件之上的后续物件纳入更新。
    for (let i = endIndex; i >= startIndex; i--) {
      let stackBaseIndex = i;

      for (let n = stackBaseIndex + 1; n < objects.length; n++) {
        const stackBaseObject = objects[stackBaseIndex];
        if (stackBaseObject.kind === 'spinner') break;

        const objectN = objects[n];
        if (objectN.kind === 'spinner') continue;

        const endTime = stackBaseObject.endTime;

        if (objectN.startTime - endTime > stackThreshold) break;

        if (
          distance(stackBaseObject.x, stackBaseObject.y, objectN.x, objectN.y) < STACK_DISTANCE ||
          (stackBaseObject.kind === 'slider' && distance(stackBaseObject.endX, stackBaseObject.endY, objectN.x, objectN.y) < STACK_DISTANCE)
        ) {
          stackBaseIndex = n;
          // 范围外物件尚未清 0
          objectN.stackHeight = 0;
        }
      }

      if (stackBaseIndex > extendedEndIndex) {
        extendedEndIndex = stackBaseIndex;
        if (extendedEndIndex === objects.length - 1) break;
      }
    }
  }

  // 反向扫描计算堆叠。
  let extendedStartIndex = startIndex;

  for (let i = extendedEndIndex; i > startIndex; i--) {
    let n = i;

    const objectI0 = objects[i];
    if (objectI0.stackHeight !== 0 || objectI0.kind === 'spinner') continue;

    if (objectI0.kind === 'circle') {
      let objectI = objectI0;

      while (--n >= 0) {
        const objectN = objects[n];
        if (objectN.kind === 'spinner') continue;

        const endTime = objectN.endTime;

        // 与 stable 一致，两个时间都截断为 int 再相减。
        if (Math.trunc(objectI.startTime) - Math.trunc(endTime) > stackThreshold) break;

        if (n < extendedStartIndex) {
          objectN.stackHeight = 0;
          extendedStartIndex = n;
        }

        // 滑条尾下方的圈向下（负方向）堆叠。
        if (objectN.kind === 'slider' && distance(objectN.endX, objectN.endY, objectI.x, objectI.y) < STACK_DISTANCE) {
          const offset = objectI.stackHeight - objectN.stackHeight + 1;

          for (let j = n + 1; j <= i; j++) {
            const objectJ = objects[j];
            if (distance(objectN.endX, objectN.endY, objectJ.x, objectJ.y) < STACK_DISTANCE) objectJ.stackHeight -= offset;
          }

          break;
        }

        if (distance(objectN.x, objectN.y, objectI.x, objectI.y) < STACK_DISTANCE) {
          objectN.stackHeight = objectI.stackHeight + 1;
          objectI = objectN;
        }
      }
    } else if (objectI0.kind === 'slider') {
      let objectI = objectI0;

      // 首个滑条起的堆叠总是正向。
      while (--n >= startIndex) {
        const objectN = objects[n];
        if (objectN.kind === 'spinner') continue;

        // 注意：这里不做 (int) 截断（与圈分支不同）。
        if (objectI.startTime - objectN.startTime > stackThreshold) break;

        if (distance(objectN.endX, objectN.endY, objectI.x, objectI.y) < STACK_DISTANCE) {
          objectN.stackHeight = objectI.stackHeight + 1;
          objectI = objectN;
        }
      }
    }
  }
}

function applyStackingOld(objects: StackingSubject[], options: StackingOptions): void {
  const stackThreshold = Math.trunc(options.timePreempt) * options.stackLeniency;

  for (let i = 0; i < objects.length; i++) {
    const currHitObject = objects[i];

    if (currHitObject.stackHeight !== 0 && currHitObject.kind !== 'slider') continue;

    let startTime = currHitObject.endTime;
    let sliderStack = 0;

    for (let j = i + 1; j < objects.length; j++) {
      if (objects[j].startTime - stackThreshold > startTime) break;

      // 物件起点；curr 为滑条时取其路径末端。
      const position2x = currHitObject.kind === 'slider' ? currHitObject.endX : currHitObject.x;
      const position2y = currHitObject.kind === 'slider' ? currHitObject.endY : currHitObject.y;

      // 注意这里用 StartTime 而非 EndTime：stable 中内层物件的 EndTime 未被更新，
      // 恒等于 StartTime，ppy 保留该行为。
      if (distance(objects[j].x, objects[j].y, currHitObject.x, currHitObject.y) < STACK_DISTANCE) {
        currHitObject.stackHeight++;
        startTime = objects[j].startTime;
      } else if (distance(objects[j].x, objects[j].y, position2x, position2y) < STACK_DISTANCE) {
        // 滑条情形：向下（负方向）堆叠。
        sliderStack++;
        objects[j].stackHeight -= sliderStack;
        startTime = objects[j].startTime;
      }
    }
  }
}
