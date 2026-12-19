// 可变谱面模型：物件按 time 稳定有序插入；增/删/改后重算 combo；
// 控制点走 ControlPoints 统一模型；对外发订阅事件供未来 UI 层使用。

import {
  clampDifficultyValue,
  clampSliderMultiplier,
  clampSliderTickRate,
} from '../core/difficulty';
import { ControlPoints } from './controlPoints';
import { comboColourOf as resolveComboColour, computeCombo, DEFAULT_COMBO_COLOURS } from './combo';
import { reserveObjectIds } from '../objects/hitObject';
import type { TransformObjectState } from '../playfield/selectionTransforms';
import { normalizeBookmarks } from './bookmarks';
import type {
  BeatmapMetadata,
  BeatmapSampleSource,
  ComboInfo,
  DifficultySettings,
  EditorBeatmapData,
  GeneralSettings,
  HitObject,
  HitSample,
  HitSoundFlags,
  PathPoint,
  SampleSetName,
  TimingPointRow,
} from './types';

/** 滑条节点级 bank 组（edgeSets 元素类型）。 */
export type EdgeSets = { normalSet: SampleSetName; additionSet: SampleSetName };

export type EditorBeatmapEvent =
  | { type: 'objects-added'; objects: HitObject[] }
  | { type: 'objects-removed'; objects: HitObject[] }
  | { type: 'objects-updated'; objects: HitObject[] }
  | { type: 'combo-recalculated' }
  | { type: 'control-points-changed' }
  | { type: 'sample-files-changed' }
  | { type: 'bookmarks-changed' }
  | { type: 'difficulty-changed' }
  | { type: 'metadata-changed' }
  | { type: 'general-changed' | 'colours-changed' | 'background-changed' };

export type EditorBeatmapListener = (event: EditorBeatmapEvent) => void;

const DIFFICULTY_CLAMPS: Record<keyof DifficultySettings, (v: number) => number> = {
  hp: clampDifficultyValue,
  cs: clampDifficultyValue,
  od: clampDifficultyValue,
  ar: clampDifficultyValue,
  sliderMultiplier: clampSliderMultiplier,
  sliderTickRate: clampSliderTickRate,
};

/** 批处理事件合并：同类型一条（首次出现顺序）；带物件列表的类型拼接并按身份去重。 */
function mergeEvents(events: readonly EditorBeatmapEvent[]): EditorBeatmapEvent[] {
  const byType = new Map<EditorBeatmapEvent['type'], EditorBeatmapEvent>();
  const seen = new Map<EditorBeatmapEvent['type'], Set<HitObject>>();
  for (const e of events) {
    let merged = byType.get(e.type);
    if (!merged) {
      merged = 'objects' in e ? { ...e, objects: [] } : e;
      byType.set(e.type, merged);
    }
    if ('objects' in merged && 'objects' in e) {
      let set = seen.get(e.type);
      if (!set) seen.set(e.type, (set = new Set()));
      for (const o of e.objects) {
        if (set.has(o)) continue;
        set.add(o);
        merged.objects.push(o);
      }
    }
  }
  return [...byType.values()];
}

/** 第一个 time > obj.time 的下标（等时插到已有物件之后，保持稳定序）。 */
function insertionIndex(objects: readonly HitObject[], time: number): number {
  let lo = 0;
  let hi = objects.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (objects[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 节点数变化后原始尾串不再对应模型；保留会被导出 raw 直通按旧节点数原样写回（osuWriter rawEdgeSoundsIntact 按模型长度截取解析，多余项不可见）。 */
function invalidateRawNodeStrings(obj: HitObject): void {
  const raw = obj.raw;
  if (!raw) return;
  if (raw.hitSample === undefined) {
    obj.raw = undefined;
    return;
  }
  obj.raw = { hitSample: raw.hitSample };
}

export class EditorBeatmap {
  /**
   * 共享数据载体。data.hitObjects 与 data.timingPoints 分别就是内部
   * 有序数组 / controlPoints.rows 的同一引用（就地 splice，身份不变）。
   */
  readonly data: EditorBeatmapData;
  readonly controlPoints: ControlPoints;
  private timingGeneration = 0;

  /** Only wholesale replacements invalidate earlier add/remove history. */
  get timingPointGeneration(): number {
    return this.timingGeneration;
  }

  private comboInfo = new Map<string, ComboInfo>();
  private readonly objectIndex = new Map<string, HitObject>();
  private readonly listeners = new Set<EditorBeatmapListener>();
  private readonly changeListeners = new Set<(events: readonly EditorBeatmapEvent[]) => void>();
  /** 批处理深度与缓存事件（beginBatch / endBatch）。 */
  private readonly batchStarts: number[] = [];
  private pendingEvents: EditorBeatmapEvent[] = [];

  constructor(data: EditorBeatmapData) {
    this.data = data;
    this.controlPoints = new ControlPoints(data.timingPoints);
    data.timingPoints = this.controlPoints.rows;
    data.hitObjects.sort((a, b) => a.time - b.time);
    for (const o of data.hitObjects) this.objectIndex.set(o.id, o);
    reserveObjectIds(data.hitObjects.map((o) => o.id));
    this.recalculateCombo();
  }

  /** 更新 [Editor] 元信息字段（不入撤销栈，供拍点细分 / 固定间距倍率等交互状态同步）。 */
  setEditorField<K extends keyof EditorBeatmapData['editor']>(key: K, value: EditorBeatmapData['editor'][K]): void {
    this.data.editor[key] = value;
  }

  get objects(): readonly HitObject[] {
    return this.data.hitObjects;
  }

  subscribe(listener: EditorBeatmapListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * 变更集订阅：每次派发收到这一轮的全部事件（单条 emit = 1 条；批结束 = 合并后的多条），
   * 适合「任何变化都整体重算一次」的订阅方（派生状态）。先于逐条订阅方调用——逐条订阅方
   * 读派生状态时已是最新。
   */
  subscribeChanges(listener: (events: readonly EditorBeatmapEvent[]) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private emit(event: EditorBeatmapEvent): void {
    if (this.batchStarts.length > 0) {
      this.pendingEvents.push(event);
      return;
    }
    this.dispatch([event]);
  }

  private dispatch(events: readonly EditorBeatmapEvent[]): void {
    for (const l of this.changeListeners) l(events);
    for (const e of events) for (const l of this.listeners) l(e);
  }

  /**
   * 同步批量编辑（2026-10-08 性能整改）：批内事件先缓存，最外层 endBatch 时按类型合并
   * （同类只派发一条；物件列表拼接去重，按首次出现顺序）再派发——订阅方（派生状态的滑条几何 +
   * 堆叠全量重算、选择清理、面板版本号）一次批量编辑只跑一次。批内模型数据本身照常即时更新，
   * 只是通知延后；批内不要依赖订阅方的副作用（派生状态等）。可嵌套。
   */
  beginBatch(): void {
    this.batchStarts.push(this.pendingEvents.length);
  }

  /** A rolled-back batch must not publish its forward or inverse edits to Live. */
  endBatch(rolledBack = false): void {
    const start = this.batchStarts.pop();
    if (start === undefined) throw new Error('endBatch() 没有匹配的 beginBatch()');
    if (rolledBack) this.pendingEvents.length = start;
    if (this.batchStarts.length > 0 || this.pendingEvents.length === 0) return;
    const merged = mergeEvents(this.pendingEvents);
    this.pendingEvents = [];
    this.dispatch(merged);
  }

  private recalculateCombo(): void {
    this.comboInfo = new Map([...computeCombo(this.data.hitObjects)].map(([object, info]) => [object.id, info]));
    this.emit({ type: 'combo-recalculated' });
  }

  comboInfoOf(obj: HitObject): ComboInfo | undefined {
    return this.comboInfo.get(obj.id);
  }

  /** 显示用 combo 色：始终默认四色（2026-10-08 用户定屏蔽谱面自带 [Colours]；data.colours 原样保留随导出写回）。 */
  comboColourOf(obj: HitObject): [number, number, number] | undefined {
    const info = this.comboInfoOf(obj);
    return info ? resolveComboColour(info, DEFAULT_COMBO_COLOURS) : undefined;
  }

  // ---- 物件增删改 ----

  addObject(obj: HitObject): void {
    this.data.hitObjects.splice(insertionIndex(this.data.hitObjects, obj.time), 0, obj);
    this.objectIndex.set(obj.id, obj);
    this.emit({ type: 'objects-added', objects: [obj] });
    this.recalculateCombo();
  }

  /** 按原下标恢复（undo 删除用），保持等时物件的原始相对顺序。 */
  restoreObject(obj: HitObject, index: number): void {
    this.data.hitObjects.splice(Math.min(index, this.data.hitObjects.length), 0, obj);
    this.objectIndex.set(obj.id, obj);
    this.emit({ type: 'objects-added', objects: [obj] });
    this.recalculateCombo();
  }

  removeObject(id: string): HitObject | undefined {
    const removed = this.removeObjects([id]);
    return removed[0]?.obj;
  }

  /** 批量删除（单个事件）。单遍 O(N) 原地压缩并返回被删物件及其原下标，供 undo 按原位恢复。 */
  removeObjects(ids: readonly string[]): { obj: HitObject; index: number }[] {
    if (ids.length === 0) return [];
    const byId = new Set(ids);
    const list = this.data.hitObjects;
    const removed: { obj: HitObject; index: number }[] = [];
    let write = 0;
    for (let i = 0; i < list.length; i++) {
      const obj = list[i];
      if (byId.has(obj.id)) {
        removed.push({ obj, index: i });
        this.objectIndex.delete(obj.id);
      } else {
        if (write !== i) list[write] = obj;
        write++;
      }
    }
    if (removed.length === 0) return [];
    list.length = write;
    this.emit({ type: 'objects-removed', objects: removed.map((r) => r.obj) });
    this.recalculateCombo();
    return removed;
  }

  getObject(id: string): HitObject | undefined {
    const indexed = this.objectIndex.get(id);
    if (indexed) return indexed;
    // 防御外部直接向 data.hitObjects 注入时的兜底
    const found = this.data.hitObjects.find((o) => o.id === id);
    if (found) this.objectIndex.set(found.id, found);
    return found;
  }

  /**
   * 整体替换谱面内容（Phase 8 导入/工程恢复）。就地变更以保持 data.hitObjects 与
   * data.timingPoints 的数组身份（共享引用语义）；调用方负责清空 history/selection。
   */
  replaceData(next: EditorBeatmapData): void {
    const d = this.data;
    d.hitObjects.length = 0;
    d.hitObjects.push(...[...next.hitObjects].sort((a, b) => a.time - b.time));
    this.objectIndex.clear();
    for (const o of d.hitObjects) this.objectIndex.set(o.id, o);
    reserveObjectIds(next.hitObjects.map((o) => o.id));
    this.controlPoints.replaceAll(next.timingPoints);
    this.timingGeneration++;
    d.general = next.general;
    d.editor = next.editor;
    d.metadata = next.metadata;
    d.difficulty = next.difficulty;
    d.colours = next.colours;
    d.events = next.events;
    d.sampleFiles = next.sampleFiles ?? {};
    if (next.sampleGroupNames) d.sampleGroupNames = { ...next.sampleGroupNames };
    else delete d.sampleGroupNames;
    if (next.pinnedSampleIndices) d.pinnedSampleIndices = [...next.pinnedSampleIndices];
    else delete d.pinnedSampleIndices;
    d.raw = next.raw;
    this.beginBatch();
    try {
      this.emit({ type: 'objects-removed', objects: [] });
      this.emit({ type: 'objects-added', objects: [...d.hitObjects] });
      this.emit({ type: 'control-points-changed' });
      this.emit({ type: 'sample-files-changed' });
      this.emit({ type: 'bookmarks-changed' });
      this.recalculateCombo();
    } finally {
      this.endBatch();
    }
  }

  /** 设置标准书签；不触及物件、控制点或播放排程。无实际变化时不派发事件。 */
  setBookmarks(bookmarks: readonly number[]): boolean {
    const next = normalizeBookmarks(bookmarks);
    const current = this.data.editor.bookmarks;
    if (current.length === next.length && current.every((time, index) => time === next[index])) return false;
    current.splice(0, current.length, ...next);
    this.emit({ type: 'bookmarks-changed' });
    return true;
  }

  /**
   * 设置物件位置（osu!px）。slider 的 curvePoints 为绝对坐标，随头部一同平移
   * （MoveObjectsCommand 依赖此语义；模型层保留，UI 位置编辑手势已删除）。
   */
  setObjectPosition(id: string, x: number, y: number): void {
    const obj = this.getObject(id);
    if (!obj) return;
    const dx = x - obj.x;
    const dy = y - obj.y;
    obj.x = x;
    obj.y = y;
    if (obj.kind === 'slider') {
      for (const p of obj.curvePoints) {
        p.x += dx;
        p.y += dy;
      }
    }
    this.emit({ type: 'objects-updated', objects: [obj] });
  }

  setObjectTime(id: string, time: number): void {
    const obj = this.getObject(id);
    if (!obj) return;
    this.data.hitObjects.splice(this.data.hitObjects.indexOf(obj), 1);
    obj.time = time;
    this.data.hitObjects.splice(insertionIndex(this.data.hitObjects, time), 0, obj);
    this.emit({ type: 'objects-updated', objects: [obj] });
    this.recalculateCombo();
  }

  /**
   * 选区变换批量写入：时间、转盘 endTime、位置/滑条路径、New Combo 一次完成。
   * 同刻排序 rank 默认取调用前数组顺序；传入 order（操作前 id 顺序）可让 undo 恢复同刻原顺序。
   * 整批只派发一轮 objects-updated + combo 重算。
   */
  applyTransformStates(
    states: readonly { id: string; state: TransformObjectState }[],
    order?: readonly string[],
  ): void {
    if (!states.length) return;
    const byId = new Map(states.map(({ id, state }) => [id, state]));
    const orderIds = order ?? this.data.hitObjects.map((object) => object.id);
    const rank = new Map(orderIds.map((id, index) => [id, index]));
    const updated: HitObject[] = [];
    this.beginBatch();
    try {
      for (const object of this.data.hitObjects) {
        const state = byId.get(object.id);
        if (!state) continue;
        object.time = state.time;
        object.newCombo = state.newCombo;
        object.x = state.x;
        object.y = state.y;
        if (object.kind === 'spinner') {
          if (state.endTime !== undefined) object.endTime = state.endTime;
        } else if (object.kind === 'slider' && state.curvePoints) {
          object.curvePoints = state.curvePoints.map((point) => ({ ...point }));
          object.x = object.curvePoints[0].x;
          object.y = object.curvePoints[0].y;
          if (state.pixelLength !== undefined) object.pixelLength = state.pixelLength;
        }
        updated.push(object);
      }
      if (!updated.length) return;
      this.data.hitObjects.sort(
        (a, b) => a.time - b.time || (rank.get(a.id) ?? orderIds.length) - (rank.get(b.id) ?? orderIds.length),
      );
      this.emit({ type: 'objects-updated', objects: updated });
      this.recalculateCombo();
    } finally {
      this.endBatch();
    }
  }

  /** 时间轴整组平移：一次排序和通知；同刻顺序按手势开始前的列表保留，撤销也不倒序。 */
  setObjectTimes(changes: readonly { id: string; time: number; endTime?: number }[], order: readonly string[]): void {
    const byId = new Map(changes.map(change => [change.id, change]));
    const updated: HitObject[] = [];
    for (const object of this.data.hitObjects) {
      const change = byId.get(object.id);
      if (!change) continue;
      object.time = change.time;
      if (object.kind === 'spinner' && change.endTime !== undefined) object.endTime = change.endTime;
      updated.push(object);
    }
    if (!updated.length) return;
    const rank = new Map(order.map((id, index) => [id, index]));
    this.data.hitObjects.sort((a, b) => a.time - b.time || (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length));
    this.beginBatch();
    try {
      this.emit({ type: 'objects-updated', objects: updated });
      this.recalculateCombo();
    } finally { this.endBatch(); }
  }

  /** Replace slider geometry without touching its sound settings, references or node banks. */
  setSliderGeometry(id: string, curvePoints: readonly PathPoint[], pixelLength: number | null): void {
    const object = this.getObject(id);
    if (!object || object.kind !== 'slider' || curvePoints.length < 2) return;
    object.curvePoints = curvePoints.map((point) => ({ ...point }));
    object.x = curvePoints[0].x;
    object.y = curvePoints[0].y;
    object.pixelLength = pixelLength;
    this.emit({ type: 'objects-updated', objects: [object] });
  }

  setNewCombo(id: string, value: boolean): void {
    const obj = this.getObject(id);
    if (!obj) return;
    obj.newCombo = value;
    this.emit({ type: 'objects-updated', objects: [obj] });
    this.recalculateCombo();
  }

  /** 改滑条 spanCount；edgeSounds/edgeSets 跟随调整为 spanCount+1 项（截断或补默认值）。 */
  setSliderSpanCount(id: string, spanCount: number): void {
    const obj = this.getObject(id);
    if (!obj || obj.kind !== 'slider') return;
    const next = Math.max(1, Math.round(spanCount));
    const previous = obj.spanCount;
    obj.spanCount = next;
    if (previous !== next) invalidateRawNodeStrings(obj);
    while (obj.edgeSounds.length < next + 1) obj.edgeSounds.push({ whistle: false, finish: false, clap: false });
    obj.edgeSounds.length = next + 1;
    // 新增节点 bank 跟随本体 hitSample（ppy PopulateNodeSamples：节点缺省=本体拷贝；含 inherit 标志）。
    while (obj.edgeSets.length < next + 1)
      obj.edgeSets.push({
        normalSet: obj.hitSample.normalSet,
        additionSet: obj.hitSample.additionSet,
        ...(obj.hitSample.normalSetInherit ? { normalSetInherit: true } : null),
        ...(obj.hitSample.additionSetInherit ? { additionSetInherit: true } : null),
      });
    obj.edgeSets.length = next + 1;
    this.emit({ type: 'objects-updated', objects: [obj] });
  }

  /** 拖尾提交：spanCount/pixelLength 与完整节点音效表一次写入、一次事件（撤还原表不丢自定义节点音效）。 */
  setSliderSpanState(
    id: string,
    spanCount: number,
    pixelLength: number | null,
    edgeSounds: readonly HitSoundFlags[],
    edgeSets: readonly EdgeSets[],
  ): void {
    const obj = this.getObject(id);
    if (!obj || obj.kind !== 'slider') return;
    const nextSpans = Math.max(1, Math.round(spanCount));
    if (obj.raw && obj.spanCount !== nextSpans) invalidateRawNodeStrings(obj);
    obj.spanCount = nextSpans;
    obj.pixelLength = pixelLength;
    obj.edgeSounds = edgeSounds.map((flags) => ({ ...flags }));
    obj.edgeSets = edgeSets.map((sets) => ({ ...sets }));
    this.emit({ type: 'objects-updated', objects: [obj] });
  }

  setHitSound(id: string, hitSound: HitSoundFlags): void {
    const obj = this.getObject(id);
    if (!obj) return;
    obj.hitSound = { ...hitSound };
    this.emit({ type: 'objects-updated', objects: [obj] });
  }

  /** 滑条节点级 hitSound（edgeSounds[nodeIndex]）；越界/非滑条无操作。 */
  setSliderEdgeSound(id: string, nodeIndex: number, flags: HitSoundFlags): void {
    const obj = this.getObject(id);
    if (!obj || obj.kind !== 'slider') return;
    if (nodeIndex < 0 || nodeIndex >= obj.edgeSounds.length) return;
    obj.edgeSounds[nodeIndex] = { ...flags };
    this.emit({ type: 'objects-updated', objects: [obj] });
  }

  /** 滑条节点级 bank 组（edgeSets[nodeIndex]）；越界/非滑条无操作。 */
  setSliderEdgeSets(id: string, nodeIndex: number, sets: EdgeSets): void {
    const obj = this.getObject(id);
    if (!obj || obj.kind !== 'slider') return;
    if (nodeIndex < 0 || nodeIndex >= obj.edgeSets.length) return;
    obj.edgeSets[nodeIndex] = { ...sets };
    this.emit({ type: 'objects-updated', objects: [obj] });
  }

  setHitSample(id: string, hitSample: HitSample): void {
    const obj = this.getObject(id);
    if (!obj) return;
    obj.hitSample = { ...hitSample };
    this.emit({ type: 'objects-updated', objects: [obj] });
  }

  /**
   * 写谱面音效文件表（2026-10-08）：key = 查找键（小写文件名去扩展名，如 soft-hitclap2）；
   * source = null → 删除该文件。来源按值拷贝。
   */
  setSampleFile(key: string, source: BeatmapSampleSource | null): void {
    if (source) this.data.sampleFiles[key] = structuredClone(source);
    else delete this.data.sampleFiles[key];
    this.emit({ type: 'sample-files-changed' });
  }

  /** 设置或清除音效序号组自定义名称（编辑器扩展，触发面板/圆盘刷新）。 */
  setSampleGroupName(index: number, name: string | null): void {
    const nextMap = { ...(this.data.sampleGroupNames ?? {}) };
    const trimmed = name?.trim().slice(0, 32) ?? '';
    if (trimmed) nextMap[String(index)] = trimmed;
    else delete nextMap[String(index)];
    if (Object.keys(nextMap).length > 0) this.data.sampleGroupNames = nextMap;
    else delete this.data.sampleGroupNames;
    this.emit({ type: 'sample-files-changed' });
  }

  /** 更新固定到 Tab 圆盘的常用音效序号列表（编辑器扩展，触发面板/圆盘刷新）。 */
  setPinnedSampleIndices(indices: readonly number[]): void {
    const unique = [...new Set(indices.filter((n) => Number.isInteger(n) && n > 0))];
    if (unique.length > 0) this.data.pinnedSampleIndices = unique;
    else delete this.data.pinnedSampleIndices;
    this.emit({ type: 'sample-files-changed' });
  }

  // ---- 控制点 ----

  addTimingPoint(row: TimingPointRow): void {
    this.controlPoints.add(row);
    this.emit({ type: 'control-points-changed' });
  }

  replaceTimingPoints(rows: TimingPointRow[]): void {
    this.controlPoints.replaceAll(structuredClone(rows));
    this.timingGeneration++;
    this.emit({ type: 'control-points-changed' });
  }

  removeTimingPoint(row: TimingPointRow): boolean {
    if (!this.controlPoints.remove(row)) return false;
    this.emit({ type: 'control-points-changed' });
    return true;
  }

  updateTimingPoint(before: TimingPointRow, after: TimingPointRow): boolean {
    if (!this.controlPoints.remove(before)) return false;
    this.controlPoints.add(after);
    this.emit({ type: 'control-points-changed' });
    return true;
  }

  restoreTimingPointAtSlot(before: TimingPointRow, after: TimingPointRow, slotIndex: number): boolean {
    if (!this.controlPoints.remove(before)) return false;
    this.controlPoints.addAtSlot(after, slotIndex);
    this.emit({ type: 'control-points-changed' });
    return true;
  }

  // ---- 元数据 / 难度 ----

  setMetadataField<K extends keyof BeatmapMetadata>(key: K, value: BeatmapMetadata[K]): void {
    this.data.metadata[key] = value;
    this.emit({ type: 'metadata-changed' });
  }

  setDifficultyField(key: keyof DifficultySettings, value: number): void {
    this.data.difficulty[key] = DIFFICULTY_CLAMPS[key](value);
    this.emit({ type: 'difficulty-changed' });
  }

  /** 更新 [General] 谱面常规设置。 */
  setGeneralSettings(patch: Partial<GeneralSettings>): void {
    const prevStack = this.data.general.stackLeniency;
    Object.assign(this.data.general, patch);
    this.emit({ type: 'general-changed' });
    if (this.data.general.stackLeniency !== prevStack) {
      this.emit({ type: 'difficulty-changed' });
    } else {
      this.emit({ type: 'metadata-changed' });
    }
  }

  /** 更新 [Colours] Combo 与自定义滑条配色。 */
  setColours(colours: { combo: [number, number, number][]; custom: Record<string, string> }): void {
    const safeCustom = Object.create(null) as Record<string, string>;
    for (const [k, v] of Object.entries(colours.custom)) {
      if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') safeCustom[k] = v;
    }
    this.data.colours = {
      combo: colours.combo.map(([r, g, b]) => [r, g, b]),
      custom: safeCustom,
    };
    this.recalculateCombo();
    this.emit({ type: 'colours-changed' });
    this.emit({ type: 'metadata-changed' });
  }

  /** 更新当前难度 [Events] 背景文件名（undefined = 清除）。 */
  setBackgroundFilename(filename: string | undefined): void {
    this.data.events.background = filename;
    this.emit({ type: 'background-changed' });
    this.emit({ type: 'metadata-changed' });
  }
}
