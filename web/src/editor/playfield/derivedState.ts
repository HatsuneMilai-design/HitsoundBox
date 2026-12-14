// 编辑器派生状态：订阅 EditorBeatmap 事件，按物件缓存滑条几何（computeSliderPath +
// sliderEvents + endTime/endPosition）、堆叠高度、难度派生量，并提供可见窗查询。
// 任何变更都全量重算（6503 物件约 20ms）；同步批量编辑（事务 / 撤销重做）经
// EditorBeatmap.subscribeChanges 合并为一次重算（2026-10-08 性能整改）。

import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { HitObject, Slider } from '../beatmap/types';
import { approachFadeIn, approachPreempt, circleRadius, circleScale } from '../core/difficulty';
import { applyStacking, type StackingSubject } from '../core/stacking';
import { sliderVelocityAt } from '../objects/hitObject';
import { generateSliderEventsFor, type SliderEvent } from '../objects/sliderEvents';
import { computeSliderPath, LAZER_FORMAT_VERSION, type ComputedSliderPath } from '../objects/sliderPath';
import { EDITOR_FADE_MS } from './objectRenderer';

export interface DerivedObject {
  object: HitObject;
  /** = object.time（TimelineObjectLike 结构兼容，时间轴二分用）。 */
  time: number;
  /** ppy GetEndTime()。 */
  endTime: number;
  /** ppy EndPosition（slider=末 span 终点，circle/spinner=自身）。 */
  endX: number;
  endY: number;
  /** 堆叠高度（负值=下压）。 */
  stackHeight: number;
  /** 以下仅 slider 非空。 */
  path: ComputedSliderPath | null;
  events: SliderEvent[] | null;
  /** 单 span 时长（ms）。 */
  spanDuration: number;
}

export interface DerivedStateOptions {
  /**
   * .osu 格式版本：影响 legacy 路径规则（sliderPath，<128）与堆叠算法（<6 旧算法）。
   * types.ts 尚无该字段（Phase 8 解析器再传入真实版本），此处作为构造选项注入。
   * 默认 128（lazer 语义 + 新堆叠算法）。
   */
  formatVersion?: number;
}

/** 滑条路径内容键：computeSliderPath 的全部输入（控制点含段类型、期望长度、格式版本）。 */
export function sliderPathKey(slider: Pick<Slider, 'curvePoints' | 'pixelLength'>, formatVersion: number): string {
  let key = `${formatVersion}|${slider.pixelLength}|`;
  for (const p of slider.curvePoints) key += `${p.x},${p.y},${p.type ?? ''};`;
  return key;
}

export class EditorDerivedState {
  readonly beatmap: EditorBeatmap;

  private _formatVersion: number;
  private derivedObjects: DerivedObject[] = [];
  /**
   * 滑条路径按内容缓存（2026-10-10 性能）：键 = 格式版本 + 长度 + 控制点（sliderPathKey），
   * 每次重算只保留本轮用到的条目（不会无限增长）。音效编辑不动几何 → 路径对象原样复用，
   * 下游按路径对象认身子贴图（SliderBodyCache）也随之复用。
   */
  private pathCache = new Map<string, ComputedSliderPath>();
  private _revision = 0;
  private readonly unsubscribeBeatmap: () => void;
  private readonly listeners = new Set<() => void>();

  constructor(beatmap: EditorBeatmap, options: DerivedStateOptions = {}) {
    this.beatmap = beatmap;
    this._formatVersion = options.formatVersion ?? LAZER_FORMAT_VERSION;
    this.recompute();
    // 变更集订阅：一轮派发（单条事件或批量编辑合并后的多条）只重算一次（2026-10-08 性能整改）。
    this.unsubscribeBeatmap = beatmap.subscribeChanges(() => {
      this.recompute();
      for (const l of this.listeners) l();
    });
  }

  /** 派生数据重算计数（每次 recompute +1；画布空闲跳帧签名用）。 */
  get revision(): number {
    return this._revision;
  }

  get formatVersion(): number {
    return this._formatVersion;
  }

  /** Phase 8：导入真实格式版本后切换（legacy 路径规则/旧堆叠算法），立即重算并通知。 */
  setFormatVersion(v: number): void {
    if (v === this._formatVersion) return;
    this._formatVersion = v;
    this.recompute();
    for (const l of this.listeners) l();
  }

  /** 派生数据变更订阅（渲染层刷新用）。 */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.unsubscribeBeatmap();
    this.listeners.clear();
  }

  get objects(): readonly DerivedObject[] {
    return this.derivedObjects;
  }

  get preempt(): number {
    return approachPreempt(this.beatmap.data.difficulty.ar);
  }

  get fadeIn(): number {
    return approachFadeIn(this.preempt);
  }

  get circleScale(): number {
    return circleScale(this.beatmap.data.difficulty.cs);
  }

  get circleRadius(): number {
    return circleRadius(this.beatmap.data.difficulty.cs);
  }

  private cachedMaxEndTime = 0;
  private cachedMaxDuration = 0;

  /** 末个物件的结束时间（scrub 范围用，随 recompute 缓存）。 */
  get maxEndTime(): number {
    return this.cachedMaxEndTime;
  }

  /** max(endTime − time) 上界（时间轴可见窗二分回溯用，随 recompute 缓存）。 */
  get maxDuration(): number {
    return this.cachedMaxDuration;
  }

  /**
   * 当前时刻需要绘制的物件。
   * gameplay（缺省）：startTime − preempt ≤ t ≤ endTime + 700（击打后淡出窗）；
   * editor（2026-10-06 规格）：t ≥ time − preempt（到达前可见起点与 gameplay 一致）
   * 且 t − endTime ≤ EDITOR_FADE_MS(700)（圆圈/spinner/滑条节点统一 700 渐隐窗——
   * 尾圈 700 为最晚组件；滑条 body 240 在 objectRenderer.sliderBodyAlphaAt）。
   * 返回顺序为时间倒序（早物件后画 = 早物件压晚物件，osu! 哲学）。
   */
  visibleAt(t: number, mode: 'gameplay' | 'editor' = 'gameplay', objects: readonly DerivedObject[] = this.derivedObjects): DerivedObject[] {
    const preempt = this.preempt;
    const fadeMs = mode === 'editor' ? EDITOR_FADE_MS : 700;
    const result: DerivedObject[] = [];

    if (objects === this.derivedObjects) {
      if (objects.length === 0) return result;
      const minStartTime = t - fadeMs - this.cachedMaxDuration;
      const maxStartTime = t + preempt;
      let lo = 0;
      let hi = objects.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (objects[mid].time < minStartTime) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < objects.length; i++) {
        const d = objects[i];
        if (d.time > maxStartTime) break;
        if (mode === 'editor') {
          if (t < d.object.time - preempt) continue;
          if (t - d.endTime > EDITOR_FADE_MS) continue;
        } else {
          if (d.object.time - preempt > t || t > d.endTime + 700) continue;
        }
        result.push(d);
      }
      return result.reverse();
    }

    if (mode === 'editor') {
      for (const d of objects) {
        if (t < d.object.time - preempt) continue; // 到达前可见起点 = time − preempt（与 gameplay 一致）
        if (t - d.endTime > EDITOR_FADE_MS) continue; // editor 700 渐隐窗（全物件统一）
        result.push(d);
      }
      return result.reverse();
    }
    for (const d of objects) {
      if (d.object.time - preempt <= t && t <= d.endTime + 700) result.push(d);
    }
    return result.reverse();
  }

  private recompute(): void {
    const { difficulty, general } = this.beatmap.data;
    const cps = this.beatmap.controlPoints;

    // 第一遍：几何与时长。
    const prevPaths = this.pathCache;
    const nextPaths = new Map<string, ComputedSliderPath>();
    const out: DerivedObject[] = this.beatmap.objects.map((object) => {
      if (object.kind === 'slider') {
        const slider = object as Slider;
        const pathKey = sliderPathKey(slider, this.formatVersion);
        let path = nextPaths.get(pathKey) ?? prevPaths.get(pathKey);
        if (!path) {
          path = computeSliderPath(slider.curvePoints, {
            expectedDistance: slider.pixelLength,
            formatVersion: this.formatVersion,
          });
        }
        nextPaths.set(pathKey, path);
        const velocity = sliderVelocityAt(slider.time, difficulty.sliderMultiplier, cps);
        const spanDuration = path.distance / velocity;
        const events = generateSliderEventsFor(slider, path.distance, {
          controlPoints: cps,
          sliderMultiplier: difficulty.sliderMultiplier,
          sliderTickRate: difficulty.sliderTickRate,
        });
        const endProgress = slider.spanCount % 2 === 1 ? 1 : 0;
        // EndPosition = Position + Path.PositionAt(末 span 进度)（ppy CurvePositionAt(1) 奇偶语义）。
        const endPos =
          path.path.length === 0
            ? { x: slider.x, y: slider.y }
            : endProgress === 1
              ? path.path[path.path.length - 1]
              : path.path[0];
        return {
          object,
          time: object.time,
          endTime: slider.time + slider.spanCount * spanDuration,
          endX: endPos.x,
          endY: endPos.y,
          stackHeight: 0,
          path,
          events,
          spanDuration,
        };
      }
      if (object.kind === 'spinner') {
        return {
          object,
          time: object.time,
          endTime: object.endTime,
          endX: object.x,
          endY: object.y,
          stackHeight: 0,
          path: null,
          events: null,
          spanDuration: 0,
        };
      }
      return {
        object,
        time: object.time,
        endTime: object.time,
        endX: object.x,
        endY: object.y,
        stackHeight: 0,
        path: null,
        events: null,
        spanDuration: 0,
      };
    });

    // 第二遍：堆叠（ppy OsuBeatmapProcessor）。
    const subjects: StackingSubject[] = out.map((d) => ({
      startTime: d.object.time,
      endTime: d.endTime,
      x: d.object.x,
      y: d.object.y,
      endX: d.endX,
      endY: d.endY,
      kind: d.object.kind,
      stackHeight: 0,
    }));
    applyStacking(subjects, {
      version: this.formatVersion,
      stackLeniency: general.stackLeniency,
      timePreempt: approachPreempt(difficulty.ar),
    });
    for (let i = 0; i < out.length; i++) out[i].stackHeight = subjects[i].stackHeight;

    let maxEnd = 0;
    let maxDur = 0;
    for (const d of out) {
      if (d.endTime > maxEnd) maxEnd = d.endTime;
      const dur = d.endTime - d.object.time;
      if (dur > maxDur) maxDur = dur;
    }
    this.cachedMaxEndTime = maxEnd;
    this.cachedMaxDuration = maxDur;
    this.derivedObjects = out;
    this.pathCache = nextPaths;
    this._revision++;
  }
}
