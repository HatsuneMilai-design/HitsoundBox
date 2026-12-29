// 物件编辑模式的放置状态机。音效专注模式在入口处禁止放置。
// 时间沿用当前播放头拍吸附；位置 clamp 后按共享 nearby-object 规则吸附，新物件保留音效预设/继承。
// stable 滑条：左键连续加锚点，重复点击末点变红，右键在游标处完成。
// 整条三点无红点为圆弧；红点复合路径为 B，红点以重复坐标存储。

import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { HitObject, HitSample, HitSoundFlags, PathPoint } from '../beatmap/types';
import { AddObjectCommand, RemoveObjectsCommand } from '../history/commands';
import type { EditorHistory } from '../history/history';
import { createCircle, createSlider, createSpinner, defaultHitSample, defaultHitSound } from '../objects/hitObject';
import { computeSliderPath } from '../objects/sliderPath';
import { PLAYFIELD_HEIGHT, PLAYFIELD_WIDTH } from '../playfield/PlayfieldCanvas';
import { buildSliderCurvePoints, encodeSliderAnchors, snapSliderLength, type SliderAnchor } from './sliderConstruction';

export type EditorTool = 'select' | 'circle' | 'slider' | 'spinner';
export type EditorEditMode = 'sound' | 'objects';
export const EDITOR_TOOLS: readonly EditorTool[] = ['select', 'circle', 'slider', 'spinner'];
/** 已有同刻替换容差；用户确认新放置覆盖当前时间的旧物件。 */
export const REPLACE_LENIENCY_MS = 2;

export type PlacementResult = 'committed' | 'cancelled' | 'ignored' | 'invalid';

export interface PositionSnapContext {
  time: number;
  stage: 'circle' | 'slider-head' | 'slider-anchor';
}

export interface PlacementServices {
  beatmap: EditorBeatmap;
  history: EditorHistory;
  /** 当前拍细分（工具栏状态）。 */
  getDivisor(): number;
  /** 当前播放头时间（ms）。 */
  getPlayheadTime(): number;
  getSliderMultiplier(): number;
  /** 可见物件重叠吸附 / 固定间距 / 网格吸附；ghost 与实际放置共用，返回未堆叠坐标，null 表示不吸附。 */
  getPositionSnap?(position: { x: number; y: number }, context?: PositionSnapContext): { x: number; y: number } | null;
  /**
   * 放置默认值（无选中时 Hitsound 面板写入）：设置后新物件用它替代
   * 「上一物件继承」（ppy PlacementStateManager 无选中即默认值的语义）。
   */
  getPlacementDefaults?(): { hitSound: HitSoundFlags; hitSample: HitSample } | null;
  /** 拒绝提示（UI toast）。 */
  notify?(message: string): void;
  /** 新物件提交成功回调（ppy stable：放完自动选中刚放置的物件）。 */
  onObjectPlaced?(object: HitObject): void;
}

export interface CircleGhost {
  kind: 'circle';
  x: number;
  y: number;
  time: number;
  valid: boolean;
  newCombo?: boolean;
}

export interface SliderGhost {
  kind: 'slider';
  /** 已确认的控制点（stable 红锚点编码为重复坐标）。 */
  points: PathPoint[];
  /** 可见锚点，红点不重复；供控制多边形渲染。 */
  anchors: SliderAnchor[];
  /** 含实时游标的完整预览路径，与提交使用同一构造。 */
  curvePoints: PathPoint[];
  /** 拍吸附后的实际长度。 */
  pixelLength: number;
  /** 游标（clamp 与物件重叠吸附后）。 */
  cursor: { x: number; y: number } | null;
  time: number;
  valid: boolean;
  newCombo?: boolean;
}

export interface SpinnerGhost {
  kind: 'spinner';
  startTime: number;
  /** 放置中 = 当前播放头吸附值（实时）。 */
  endTime: number | null;
  valid: boolean;
}

export type GhostState = CircleGhost | SliderGhost | SpinnerGhost | null;

interface SliderPlacement {
  anchors: SliderAnchor[];
  time: number;
}

interface SpinnerPlacement {
  time: number;
}

function clampX(x: number): number {
  return Math.min(PLAYFIELD_WIDTH, Math.max(0, x));
}

function clampY(y: number): number {
  return Math.min(PLAYFIELD_HEIGHT, Math.max(0, y));
}

export class PlacementController {
  private services: PlacementServices;
  private mode: EditorEditMode = 'sound';
  private tool: EditorTool = 'select';
  private readonly listeners = new Set<() => void>();
  private cursor: { x: number; y: number } = { x: PLAYFIELD_WIDTH / 2, y: PLAYFIELD_HEIGHT / 2 };
  private slider: SliderPlacement | null = null;
  private spinner: SpinnerPlacement | null = null;
  private nextNewCombo = false;
  private sliderGhostCache: { key: string; ghost: SliderGhost } | null = null;

  constructor(services: PlacementServices) {
    this.services = services;
  }

  /** 更新动态读取器（供 React 宿主在 effect 中挂载，避免在渲染期向构造函数传入 ref）。 */
  setHooks(hooks: Partial<Pick<PlacementServices, 'getDivisor' | 'getPositionSnap' | 'getPlacementDefaults'>>): void {
    this.services = { ...this.services, ...hooks };
  }

  get activeTool(): EditorTool {
    return this.tool;
  }

  get editMode(): EditorEditMode {
    return this.mode;
  }

  /** 下一个成功放置的圆圈／滑条开启新 combo；转盘和取消不会消耗。 */
  get pendingNewCombo(): boolean {
    return this.nextNewCombo;
  }

  setPendingNewCombo(enabled: boolean): void {
    if (this.mode !== 'objects' || this.nextNewCombo === enabled) return;
    this.nextNewCombo = enabled;
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(): void {
    this.sliderGhostCache = null;
    for (const listener of this.listeners) listener();
  }

  /** 模式仅影响物件几何操作；回到音效模式时取消草稿并恢复选择工具。 */
  setEditMode(mode: EditorEditMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.slider = null;
    this.spinner = null;
    this.tool = 'select';
    this.emit();
  }

  get isPlacing(): boolean {
    return this.slider !== null || this.spinner !== null;
  }

  /** 切换工具；进行中的放置取消（ppy 为提交，差异已记录：避免误生成物件）。 */
  setTool(tool: EditorTool): void {
    if (this.mode !== 'objects' && tool !== 'select') return;
    if (tool === this.tool) return;
    this.cancel();
    this.tool = tool;
    this.emit();
  }

  /** 保留原始鼠标位置；ghost 与点击读取时共用 clamp／物件吸附，离开目标可立即解除。 */
  updateCursor(x: number, y: number): void {
    this.cursor = { x, y };
  }

  /** 左键。坐标 = osu!px（原样）。 */
  primaryClick(x: number, y: number): PlacementResult {
    if (this.mode !== 'objects') return 'ignored';
    this.updateCursor(x, y);
    switch (this.tool) {
      case 'circle':
        return this.placeCircle();
      case 'slider':
        return this.sliderClick();
      case 'spinner':
        return this.spinnerClick();
      default:
        return 'ignored';
    }
  }

  /** 右键：滑条以当前游标为尾部收尾 / 转盘结束。输入层必须优先调用。 */
  secondaryClick(): PlacementResult {
    if (this.mode !== 'objects') return 'ignored';
    if (this.slider) return this.commitSlider(this.clampedCursor({ time: this.slider.time, stage: 'slider-anchor' }));
    if (this.spinner) return this.finishSpinner();
    return 'ignored';
  }

  /** Esc：取消进行中的放置。返回是否取消了什么。 */
  cancel(): boolean {
    const had = this.isPlacing;
    this.slider = null;
    this.spinner = null;
    if (had) this.emit();
    return had;
  }

  /** 当前 ghost（渲染层每帧调用）。 */
  getGhost(): GhostState {
    if (this.mode !== 'objects') return null;
    if (this.slider) {
      const cursor = this.clampedCursor({ time: this.slider.time, stage: 'slider-anchor' });
      const services = this.services;
      const controlPoints = services.beatmap.controlPoints;
      const timing = controlPoints.timingPointAt(this.slider.time);
      // 同一静止草稿在绘制签名和实际渲染中会各读取一次，避免每帧重复求曲线。
      // 红线/SV/细分/SM 改动即使鼠标未动也必须重算拍长。
      const key = [cursor.x, cursor.y, this.slider.time, services.getDivisor(), services.getSliderMultiplier(),
        timing.time, timing.beatLength, controlPoints.svAt(this.slider.time), this.firstRedLineTime(), this.nextNewCombo ? 1 : 0].join('|');
      if (this.sliderGhostCache?.key === key) return this.sliderGhostCache.ghost;
      const curvePoints = buildSliderCurvePoints(this.slider.anchors, cursor);
      const distance = computeSliderPath(curvePoints).calculatedDistance;
      const ghost: SliderGhost = {
        kind: 'slider',
        points: encodeSliderAnchors(this.slider.anchors, 'B'),
        anchors: this.slider.anchors.map((anchor) => ({ ...anchor })),
        curvePoints,
        pixelLength: this.snapSliderLength(distance, this.slider.time),
        cursor,
        time: this.slider.time,
        valid: this.isValidTime(this.slider.time),
        newCombo: this.nextNewCombo,
      };
      this.sliderGhostCache = { key, ghost };
      return ghost;
    }
    if (this.spinner) {
      const end = this.placementTime();
      return {
        kind: 'spinner',
        startTime: this.spinner.time,
        endTime: end,
        valid: this.isValidTime(this.spinner.time),
      };
    }
    switch (this.tool) {
      case 'circle': {
        const time = this.placementTime();
        const p = this.clampedCursor({ time, stage: 'circle' });
        return { kind: 'circle', x: p.x, y: p.y, time, valid: this.isValidTime(time), newCombo: this.nextNewCombo };
      }
      case 'slider': {
        const time = this.placementTime();
        return {
          kind: 'slider',
          points: [],
          anchors: [],
          curvePoints: [],
          pixelLength: 0,
          cursor: this.clampedCursor({ time, stage: 'slider-head' }),
          time,
          valid: this.isValidTime(time),
          newCombo: this.nextNewCombo,
        };
      }
      case 'spinner': {
        const time = this.placementTime();
        return { kind: 'spinner', startTime: time, endTime: null, valid: this.isValidTime(time) };
      }
      default:
        return null;
    }
  }

  // ---- 内部 ----

  /** 放置时间 = snapTime(播放头, divisor)（编辑器惯例，见文件头注释）。 */
  private placementTime(): number {
    const s = this.services;
    return s.beatmap.controlPoints.snapTime(Math.max(0, s.getPlayheadTime()), s.getDivisor());
  }

  /** 保留场内放置边界；只吸附位置，不借用目标物件的时间。 */
  private clampedCursor(context?: PositionSnapContext): { x: number; y: number } {
    const free = { x: clampX(this.cursor.x), y: clampY(this.cursor.y) };
    const snapped = this.services.getPositionSnap?.(free, context);
    return snapped && snapped.x >= 0 && snapped.x <= PLAYFIELD_WIDTH && snapped.y >= 0 && snapped.y <= PLAYFIELD_HEIGHT ? snapped : free;
  }

  /** 新建与已有滑条锚点编辑使用相同的拍长规则。 */
  snapSliderLength(distance: number, time: number, options?: { minGridStep?: boolean; spanCount?: number }): number {
    const s = this.services;
    return snapSliderLength(distance, time, s.beatmap.controlPoints, s.getSliderMultiplier(), s.getDivisor(), options);
  }

  /** ppy IsValidForPlacement：StartTime ≥ 首条红线。 */
  private isValidTime(time: number): boolean {
    const first = this.firstRedLineTime();
    return first === null || time >= first;
  }

  private firstRedLineTime(): number | null {
    const row = this.services.beatmap.controlPoints.rows.find((r) => r.uninherited);
    return row ? row.time : null;
  }

  /** 继承上一物件（startTime < 放置时间的最后一个）的 hitSample bank/volume。 */
  private inheritedSample(time: number): HitSample {
    const objects = this.services.beatmap.objects;
    let prev: HitObject | null = null;
    for (let i = objects.length - 1; i >= 0; i--) {
      if (objects[i].time < time) {
        prev = objects[i];
        break;
      }
    }
    const base = defaultHitSample();
    if (!prev) return base;
    return {
      ...base,
      normalSet: prev.hitSample.normalSet,
      additionSet: prev.hitSample.additionSet,
      normalSetInherit: prev.hitSample.normalSetInherit === true,
      additionSetInherit: prev.hitSample.additionSetInherit === true,
      volume: prev.hitSample.volume,
    };
  }

  /** 放置用 hitSample：放置默认值（无选中面板写入）优先，否则上一物件继承。返回拷贝。 */
  private placementHitSample(time: number): HitSample {
    const defaults = this.services.getPlacementDefaults?.();
    if (defaults) return structuredClone(defaults.hitSample);
    return this.inheritedSample(time);
  }

  /** 放置用 hitSound：放置默认值优先，否则全空。返回拷贝。 */
  private placementHitSound(): HitSoundFlags {
    const defaults = this.services.getPlacementDefaults?.();
    if (defaults) return { ...defaults.hitSound };
    return defaultHitSound();
  }

  /** 同刻旧物件替换与添加同属一次事务；一步 undo 完整还原旧物件及其音效。 */
  private commit(obj: HitObject): PlacementResult {
    const { beatmap, history } = this.services;
    if (obj.kind !== 'spinner') obj.newCombo = this.nextNewCombo;
    history.begin('放置物件');
    const replaced = beatmap.objects.filter((existing) => Math.abs(existing.time - obj.time) <= REPLACE_LENIENCY_MS);
    if (replaced.length > 0) history.execute(new RemoveObjectsCommand(replaced));
    history.execute(new AddObjectCommand(obj));
    history.end();
    const placed = beatmap.getObject(obj.id);
    if (obj.kind !== 'spinner' && placed) this.nextNewCombo = false;
    if (placed) this.services.onObjectPlaced?.(placed);
    this.emit();
    return 'committed';
  }

  private rejectInvalidTime(): PlacementResult {
    this.services.notify?.('不能放置：物件时间早于第一条红线');
    return 'invalid';
  }

  private placeCircle(): PlacementResult {
    const time = this.placementTime();
    if (!this.isValidTime(time)) return this.rejectInvalidTime();
    const p = this.clampedCursor({ time, stage: 'circle' });
    return this.commit(
      createCircle({ x: p.x, y: p.y, time, hitSound: this.placementHitSound(), hitSample: this.placementHitSample(time) }),
    );
  }

  /** 左键确认锚点；再次点击末点会将其标为红点，直到右键才完成整条。 */
  private sliderClick(): PlacementResult {
    if (!this.slider) {
      const time = this.placementTime();
      if (!this.isValidTime(time)) return this.rejectInvalidTime();
      const p = this.clampedCursor({ time, stage: 'slider-head' });
      this.slider = { anchors: [{ x: p.x, y: p.y }], time };
      this.emit();
      return 'ignored';
    }
    const p = this.clampedCursor({ time: this.slider.time, stage: 'slider-anchor' });
    const anchors = this.slider.anchors;
    const last = anchors[anchors.length - 1];
    // 双击难免有微小手抖；容差仅用于重复点，不吸附普通落点。
    if (Math.hypot(p.x - last.x, p.y - last.y) <= 3) {
      if (anchors.length > 1) last.red = true;
      this.cursor = { x: last.x, y: last.y };
    } else {
      anchors.push({ x: p.x, y: p.y });
    }
    this.emit();
    return 'ignored';
  }

  private commitSlider(tail: { x: number; y: number }): PlacementResult {
    const pl = this.slider;
    this.slider = null;
    if (!pl) return 'ignored';

    const points = buildSliderCurvePoints(pl.anchors, tail);
    const path = computeSliderPath(points, {});
    if (!(path.calculatedDistance > 0)) {
      this.emit();
      return 'cancelled'; // 头尾同点
    }
    const pixelLength = this.snapSliderLength(path.calculatedDistance, pl.time);
    const hitSound = this.placementHitSound();

    return this.commit(
      createSlider({
        x: points[0].x,
        y: points[0].y,
        time: pl.time,
        curvePoints: points,
        pixelLength,
        hitSound,
        edgeSounds: [{ ...hitSound }, { ...hitSound }],
        hitSample: this.placementHitSample(pl.time),
      }),
    );
  }

  private spinnerClick(): PlacementResult {
    if (!this.spinner) {
      const time = this.placementTime();
      if (!this.isValidTime(time)) return this.rejectInvalidTime();
      this.spinner = { time };
      this.emit();
      return 'ignored';
    }
    return this.finishSpinner();
  }

  private finishSpinner(): PlacementResult {
    const sp = this.spinner;
    this.spinner = null;
    if (!sp) return 'ignored';
    const endTime = this.placementTime();
    if (!(endTime > sp.time)) {
      this.emit();
      return 'cancelled';
    }
    return this.commit(
      createSpinner({ time: sp.time, endTime, hitSound: this.placementHitSound(), hitSample: this.placementHitSample(sp.time) }),
    );
  }
}
