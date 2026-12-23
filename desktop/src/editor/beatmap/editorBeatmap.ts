import { compareObjects } from './types';
// 可变谱面模型：物件按 time 稳定有序插入；增/删/改后重算 combo；
// 控制点走 ControlPoints 统一模型；对外发订阅事件供未来 UI 层使用。

import {
  clampDifficultyValue,
  clampSliderMultiplier,
  clampSliderTickRate,
} from '../core/difficulty';
import { compareTimingPoints, ControlPoints } from './controlPoints';
import { comboColourOf as resolveComboColour, computeCombo, DEFAULT_COMBO_COLOURS } from './combo';
import { reserveObjectIds } from '../objects/hitObject';
import type { TransformObjectState } from '../playfield/selectionTransforms';
import { normalizeBookmarks } from './bookmarks';
import { parseSampleFileKey } from '../hitsound/beatmapSamples';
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
  | { type: 'objects-updated'; objects: HitObject[]; before: HitObject[] }
  | { type: 'combo-recalculated' }
  | { type: 'control-points-changed'; added: TimingPointRow[]; updated: TimingPointRow[]; removedIds: string[]; orderedIds?: ReadonlySet<string> }
  | { type: 'sample-files-changed'; changedKeys?: string[] }
  | { type: 'bookmarks-changed'; before: number[] }
  | { type: 'difficulty-changed' }
  | { type: 'metadata-changed' }
  | { type: 'general-changed' | 'colours-changed' | 'background-changed' };

export type EditorBeatmapListener = (event: EditorBeatmapEvent) => void;

export const DIFFICULTY_CLAMPS: Record<keyof DifficultySettings, (v: number) => number> = {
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
  const orderedIds = new Set<string>();
  const timing = new Map<string, { existed: boolean; row?: TimingPointRow }>();
  const before = new Map<string, HitObject>();
  const samples = new Set<string>();
  for (const e of events) {
    if (e.type === 'control-points-changed') {
      for (const id of e.orderedIds ?? []) orderedIds.add(id);
      for (const id of e.removedIds) timing.set(id, { existed: timing.get(id)?.existed ?? true });
      for (const row of e.added) {
        const existed = timing.get(row.id!)?.existed ?? false;
        if (existed) orderedIds.add(row.id!);
        timing.set(row.id!, { existed, row });
      }
      for (const row of e.updated) timing.set(row.id!, { existed: timing.get(row.id!)?.existed ?? true, row });
    }
    if (e.type === 'objects-updated') for (const obj of e.before) {
      if (!before.has(obj.id)) before.set(obj.id, obj);
    }
    if (e.type === 'sample-files-changed') for (const key of e.changedKeys ?? []) samples.add(key);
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
  if (timing.size) {
    const added: TimingPointRow[] = [], updated: TimingPointRow[] = [], removedIds: string[] = [];
    for (const [id, { existed, row }] of timing) {
      if (row) (existed ? updated : added).push(row);
      else if (existed) removedIds.push(id);
    }
    byType.set('control-points-changed', { type: 'control-points-changed', added, updated, removedIds,
      ...(orderedIds.size ? { orderedIds } : {}) });
  }
  const changes = byType.get('objects-updated');
  if (changes?.type === 'objects-updated') changes.before = [...before.values()];
  if (samples.size) byType.set('sample-files-changed', { type: 'sample-files-changed', changedKeys: [...samples] });
  return [...byType.values()];
}

function insertionIndex(objects: readonly HitObject[], obj: HitObject): number {
  let lo = 0;
  let hi = objects.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (compareObjects(objects[mid], obj) <= 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 转盘起止时间成对生效。只传起点时也必须校验保留的终点。 */
export function validObjectTime(obj: HitObject, time: number, endTime?: number): boolean {
  if (!Number.isFinite(time)) return false;
  if (obj.kind !== 'spinner') return true;
  const end = endTime === undefined ? obj.endTime : endTime;
  return Number.isFinite(end) && end >= time;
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
  private nextOrder = 0;
  private readonly removedTiming = new Map<string, number>();

  captureRemovedTiming(): Map<string, number> {
    return new Map(this.removedTiming);
  }

  restoreRemovedTiming(snapshot: ReadonlyMap<string, number>): void {
    this.removedTiming.clear();
    for (const [id, v] of snapshot) this.removedTiming.set(id, v);
  }

  timingRemovalVersion(id: string): number {
    return this.removedTiming.get(id) ?? 0;
  }

  private indexObjects(): void {
    this.objectIndex.clear();
    this.nextOrder = 0;
    for (const o of this.data.hitObjects) {
      o.sortOrder ??= this.nextOrder;
      this.nextOrder = Math.max(this.nextOrder, o.sortOrder + 1);
      this.objectIndex.set(o.id, o);
    }
    this.data.hitObjects.sort(compareObjects);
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
    this.indexObjects();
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
    const changeListeners = [...this.changeListeners];
    const listeners = [...this.listeners];
    let hasError = false;
    let firstError: unknown;
    const invoke = <T>(listener: (value: T) => void, value: T) => {
      try {
        listener(value);
      } catch (error) {
        if (!hasError) {
          firstError = error;
          hasError = true;
        }
      }
    };
    for (const listener of changeListeners) invoke(listener, events);
    for (const event of events) for (const listener of listeners) invoke(listener, event);
    if (hasError) throw firstError;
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

  addObject(obj: HitObject): boolean {
    if (this.objectIndex.has(obj.id)) return false;
    obj.sortOrder ??= this.nextOrder;
    this.nextOrder = Math.max(this.nextOrder, obj.sortOrder + 1);
    this.data.hitObjects.splice(insertionIndex(this.data.hitObjects, obj), 0, obj);
    this.objectIndex.set(obj.id, obj);
    this.emit({ type: 'objects-added', objects: [obj] });
    this.recalculateCombo();
    return true;
  }

  // Older callers still pass the deletion index. It cannot describe the current time order.
  restoreObject(obj: HitObject, index?: number): boolean;
  restoreObject(obj: HitObject): boolean {
    return this.addObject(obj);
  }

  /** Commit remote field patches without replacing unrelated object references. */
  applyPatchedObjects(objects: HitObject[]): void {
    const before: HitObject[] = [], updated: HitObject[] = [];
    for (const next of objects) {
      const cur = this.objectIndex.get(next.id);
      if (!cur) continue;
      before.push({ ...cur });
      if (cur.kind === next.kind) {
        if (!next.raw) delete cur.raw;
        Object.assign(cur, next);
      } else {
        this.data.hitObjects[this.data.hitObjects.indexOf(cur)] = next;
        this.objectIndex.set(next.id, next);
      }
      this.nextOrder = Math.max(this.nextOrder, (next.sortOrder ?? 0) + 1);
      updated.push(this.objectIndex.get(next.id)!);
    }
    if (!updated.length) return;
    this.data.hitObjects.sort(compareObjects);
    this.emit({ type: 'objects-updated', objects: updated, before });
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
  replaceData(next: EditorBeatmapData, options?: { preserveTimingHistory?: boolean }): void {
    const d = this.data;
    d.hitObjects.length = 0;
    d.hitObjects.push(...next.hitObjects);
    this.indexObjects();
    // 同一工程的协作校正仍有可撤销的删除操作，其版本号必须与历史命令一致。
    if (!options?.preserveTimingHistory) this.removedTiming.clear();
    reserveObjectIds(next.hitObjects.map((o) => o.id));
    const oldTiming = this.controlPoints.rows.slice();
    const oldBookmarks = d.editor.bookmarks;
    this.controlPoints.replaceAll(next.timingPoints);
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
    if (next.unmountedSampleKeys?.length) d.unmountedSampleKeys = [...next.unmountedSampleKeys];
    else delete d.unmountedSampleKeys;
    d.raw = next.raw;
    this.beginBatch();
    try {
      this.emit({ type: 'objects-removed', objects: [] });
      this.emit({ type: 'objects-added', objects: [...d.hitObjects] });
      this.emitTimingDiff(oldTiming);
      this.emit({ type: 'sample-files-changed' });
      this.emit({ type: 'bookmarks-changed', before: oldBookmarks });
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
    const before = current.slice();
    current.splice(0, current.length, ...next);
    this.emit({ type: 'bookmarks-changed', before });
    return true;
  }

  /**
   * 设置物件位置（osu!px）。slider 的 curvePoints 为绝对坐标，随头部一同平移
   * （MoveObjectsCommand 依赖此语义；模型层保留，UI 位置编辑手势已删除）。
   */
  setObjectPosition(id: string, x: number, y: number): void {
    const obj = this.getObject(id);
    if (!obj) return;
    const before = [{ ...obj }];
    const dx = x - obj.x;
    const dy = y - obj.y;
    obj.x = x;
    obj.y = y;
    if (obj.kind === 'slider') {
      obj.curvePoints = obj.curvePoints.map(p => ({ ...p, x: p.x + dx, y: p.y + dy }));
    }
    this.emit({ type: 'objects-updated', before, objects: [obj] });
  }

  setObjectTime(id: string, time: number): void {
    const obj = this.getObject(id);
    if (!obj || !validObjectTime(obj, time)) return;
    const before = [{ ...obj }];
    this.data.hitObjects.splice(this.data.hitObjects.indexOf(obj), 1);
    obj.time = time;
    this.data.hitObjects.splice(insertionIndex(this.data.hitObjects, obj), 0, obj);
    this.emit({ type: 'objects-updated', before, objects: [obj] });
    this.recalculateCombo();
  }

  /**
   * 选区变换批量写入：时间、转盘 endTime、位置/滑条路径、New Combo 一次完成。
   * 同刻按物件的稳定排序锚点和 ID 排序。
   * 整批只派发一轮 objects-updated + combo 重算。
   */
  applyTransformStates(
    states: readonly { id: string; state: TransformObjectState }[],
  ): void {
    if (!states.length) return;
    const byId = new Map(states.map(({ id, state }) => [id, state]));
    const before: HitObject[] = [];
    const updated: HitObject[] = [];
    this.beginBatch();
    try {
      for (const object of this.data.hitObjects) {
        const state = byId.get(object.id);
        if (!state || !validObjectTime(object, state.time, state.endTime)) continue;
        before.push({ ...object });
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
      this.data.hitObjects.sort(compareObjects);
      this.emit({ type: 'objects-updated', objects: updated, before });
      this.recalculateCombo();
    } finally {
      this.endBatch();
    }
  }

  /** 时间轴整组平移：一次排序和通知；同刻顺序按手势开始前的列表保留，撤销也不倒序。 */
  setObjectTimes(changes: readonly { id: string; time: number; endTime?: number }[]): void {
    const before: HitObject[] = [];
    const byId = new Map(changes.map(change => [change.id, change]));
    const updated: HitObject[] = [];
    for (const object of this.data.hitObjects) {
      const change = byId.get(object.id);
      if (!change || !validObjectTime(object, change.time, change.endTime)) continue;
      before.push({ ...object });
      object.time = change.time;
      if (object.kind === 'spinner' && change.endTime !== undefined) object.endTime = change.endTime;
      updated.push(object);
    }
    if (!updated.length) return;
    this.data.hitObjects.sort(compareObjects);
    this.beginBatch();
    try {
      this.emit({ type: 'objects-updated', objects: updated, before });
      this.recalculateCombo();
    } finally { this.endBatch(); }
  }

  /** Replace slider geometry without touching its sound settings, references or node banks. */
  setSliderGeometry(id: string, curvePoints: readonly PathPoint[], pixelLength: number | null): void {
    const object = this.getObject(id);
    if (!object || object.kind !== 'slider' || curvePoints.length < 2) return;
    const before = [{ ...object }];
    object.curvePoints = curvePoints.map((point) => ({ ...point }));
    object.x = curvePoints[0].x;
    object.y = curvePoints[0].y;
    object.pixelLength = pixelLength;
    this.emit({ type: 'objects-updated', before, objects: [object] });
  }

  setNewCombo(id: string, value: boolean): void {
    const obj = this.getObject(id);
    if (!obj) return;
    const before = [{ ...obj }];
    obj.newCombo = value;
    this.emit({ type: 'objects-updated', before, objects: [obj] });
    this.recalculateCombo();
  }

  /** 改滑条 spanCount；edgeSounds/edgeSets 跟随调整为 spanCount+1 项（截断或补默认值）。 */
  setSliderSpanCount(id: string, spanCount: number): void {
    const obj = this.getObject(id);
    if (!obj || obj.kind !== 'slider') return;
    const before = [{ ...obj }];
    const next = Math.max(1, Math.round(spanCount));
    obj.edgeSounds = obj.edgeSounds.slice();
    obj.edgeSets = obj.edgeSets.slice();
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
    this.emit({ type: 'objects-updated', before, objects: [obj] });
  }

  /** 拖尾提交：spanCount/pixelLength 与完整节点音效表一次写入、一次事件（撤还原表不丢自定义节点音效）。 */
  setSliderSpanState(
    id: string,
    spanCount: number,
    pixelLength: number | null,
    edgeSounds: readonly HitSoundFlags[],
    edgeSets: readonly EdgeSets[],
    rawNodes?: Pick<NonNullable<HitObject['raw']>, 'edgeSounds' | 'edgeSets'>,
  ): void {
    const obj = this.getObject(id);
    if (!obj || obj.kind !== 'slider') return;
    const before = [{ ...obj }];
    const nextSpans = Math.max(1, Math.round(spanCount));
    if (obj.spanCount !== nextSpans) {
      invalidateRawNodeStrings(obj);
      if (rawNodes?.edgeSounds !== undefined || rawNodes?.edgeSets !== undefined) {
        obj.raw = { ...obj.raw, ...rawNodes };
      }
    }
    obj.spanCount = nextSpans;
    obj.pixelLength = pixelLength;
    obj.edgeSounds = edgeSounds.map((flags) => ({ ...flags }));
    obj.edgeSets = edgeSets.map((sets) => ({ ...sets }));
    this.emit({ type: 'objects-updated', before, objects: [obj] });
  }

  setHitSound(id: string, hitSound: HitSoundFlags): void {
    const obj = this.getObject(id);
    if (!obj) return;
    const before = [{ ...obj }];
    obj.hitSound = { ...hitSound };
    this.emit({ type: 'objects-updated', before, objects: [obj] });
  }

  /** 滑条节点级 hitSound（edgeSounds[nodeIndex]）；越界/非滑条无操作。 */
  setSliderEdgeSound(id: string, nodeIndex: number, flags: HitSoundFlags): void {
    const obj = this.getObject(id);
    if (!obj || obj.kind !== 'slider') return;
    if (nodeIndex < 0 || nodeIndex >= obj.edgeSounds.length) return;
    const before = [{ ...obj }];
    obj.edgeSounds = obj.edgeSounds.slice();
    obj.edgeSounds[nodeIndex] = { ...flags };
    this.emit({ type: 'objects-updated', before, objects: [obj] });
  }

  /** 滑条节点级 bank 组（edgeSets[nodeIndex]）；越界/非滑条无操作。 */
  setSliderEdgeSets(id: string, nodeIndex: number, sets: EdgeSets): void {
    const obj = this.getObject(id);
    if (!obj || obj.kind !== 'slider') return;
    if (nodeIndex < 0 || nodeIndex >= obj.edgeSets.length) return;
    const before = [{ ...obj }];
    obj.edgeSets = obj.edgeSets.slice();
    obj.edgeSets[nodeIndex] = { ...sets };
    this.emit({ type: 'objects-updated', before, objects: [obj] });
  }

  setHitSample(id: string, hitSample: HitSample): void {
    const obj = this.getObject(id);
    if (!obj) return;
    const before = [{ ...obj }];
    obj.hitSample = { ...hitSample };
    this.emit({ type: 'objects-updated', before, objects: [obj] });
  }

  /**
   * 写谱面音效文件表（2026-10-08）：key = 查找键（小写文件名去扩展名，如 soft-hitclap2）；
   * source = null → 删除该文件。来源按值拷贝。
   */
  setSampleFile(key: string, source: BeatmapSampleSource | null, opts?: { recordUnmounted?: boolean }): void {
    if (source) {
      this.data.sampleFiles[key] = structuredClone(source);
      if (this.data.unmountedSampleKeys?.length) {
        const next = this.data.unmountedSampleKeys.filter((k) => k !== key);
        if (next.length > 0) this.data.unmountedSampleKeys = next;
        else delete this.data.unmountedSampleKeys;
      }
    } else {
      delete this.data.sampleFiles[key];
      if (opts?.recordUnmounted === false) {
        if (this.data.unmountedSampleKeys?.length) {
          const next = this.data.unmountedSampleKeys.filter((k) => k !== key);
          if (next.length > 0) this.data.unmountedSampleKeys = next;
          else delete this.data.unmountedSampleKeys;
        }
      } else if (parseSampleFileKey(key) !== null) {
        const prev = this.data.unmountedSampleKeys ?? [];
        if (!prev.includes(key)) {
          this.data.unmountedSampleKeys = [...prev, key];
        }
      }
    }
    this.emit({ type: 'sample-files-changed', changedKeys: [key] });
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

  getTimingPointById(id: string) { return this.controlPoints.getTimingPointById(id); }

  addTimingPoint(row: TimingPointRow, slot = -1): boolean {
    const added = this.controlPoints.addAtSlot(row, slot);
    this.emit({ type: 'control-points-changed', added: [added], updated: [], removedIds: [] });
    return true;
  }

  private emitTimingDiff(previous: TimingPointRow[]): void {
    const old = new Map(previous.map(row => [row.id, row]));
    const rows = this.controlPoints.rows;
    this.emit({
      type: 'control-points-changed',
      added: rows.filter(row => !old.has(row.id)),
      updated: rows.filter(row => old.has(row.id) && JSON.stringify(old.get(row.id)) !== JSON.stringify(row)),
      orderedIds: new Set(rows.filter(row => old.has(row.id) && compareTimingPoints(old.get(row.id)!, row) !== 0)
        .map(row => row.id!)),
      removedIds: previous.filter(row => !this.getTimingPointById(row.id!)).map(row => row.id!),
    });
  }

  replaceTimingPoints(rows: TimingPointRow[]): void {
    const previous = this.controlPoints.rows.slice();
    this.controlPoints.replaceAll(structuredClone(rows));
    const removed = new Set<string>();
    for (const { id } of previous) {
      if (id && !removed.has(id) && !this.getTimingPointById(id)) {
        removed.add(id);
        this.removedTiming.set(id, this.timingRemovalVersion(id) + 1);
      }
    }
    this.emitTimingDiff(previous);
  }

  removeTimingPoint(row: TimingPointRow): boolean {
    return !!row.id && this.removeTimingPointById(row.id);
  }

  removeTimingPointById(id: string): boolean {
    if (!this.controlPoints.removeTimingPointById(id)) return false;
    this.removedTiming.set(id, this.timingRemovalVersion(id) + 1);
    this.emit({ type: 'control-points-changed', added: [], updated: [], removedIds: [id] });
    return true;
  }

  recordRemoteTimingRemoval(id: string): boolean {
    if (this.removeTimingPointById(id)) return true;
    // Invalidate a pending local undo without tracking unknown remote IDs.
    if (this.removedTiming.has(id)) this.removedTiming.set(id, this.timingRemovalVersion(id) + 1);
    return false;
  }

  pruneRemovedTiming(retainedIds: ReadonlySet<string>): void {
    for (const id of this.removedTiming.keys()) if (!retainedIds.has(id)) this.removedTiming.delete(id);
  }

  updateTimingPoints(updates: ReadonlyMap<string, { after: TimingPointRow; slot?: number }>): Map<string, number> {
    const orderedIds = new Set<string>();
    for (const [id, { after }] of updates) {
      const before = this.getTimingPointById(id);
      if (before && compareTimingPoints(before, after) !== 0) orderedIds.add(id);
    }
    const slots = this.controlPoints.updateTimingPoints(updates);
    const updated = [...slots.keys()].map(id => this.getTimingPointById(id)!);
    if (updated.length) this.emit({ type: 'control-points-changed', added: [], removedIds: [], updated, orderedIds });
    return slots;
  }

  updateTimingPoint(before: TimingPointRow, after: TimingPointRow): boolean {
    return !!before.id && this.updateTimingPointById(before.id, after);
  }

  updateTimingPointById(id: string, after: TimingPointRow): boolean {
    const before = this.getTimingPointById(id);
    if (!before || !this.controlPoints.updateTimingPointById(id, after)) return false;
    this.emit({ type: 'control-points-changed', added: [], updated: [this.getTimingPointById(id)!], removedIds: [],
      ...(compareTimingPoints(before, after) !== 0 ? { orderedIds: new Set([id]) } : {}) });
    return true;
  }

  restoreTimingPointAtSlot(before: TimingPointRow, after: TimingPointRow, slot: number): boolean {
    return !!before.id && this.restoreTimingPointAtSlotById(before.id, after, slot);
  }

  restoreTimingPointAtSlotById(id: string, after: TimingPointRow, slot: number): boolean {
    if (!this.controlPoints.restoreTimingPointAtSlotById(id, after, slot)) return false;
    this.emit({ type: 'control-points-changed', added: [], updated: [this.getTimingPointById(id)!], removedIds: [], orderedIds: new Set([id]) });
    return true;
  }

  restoreTimingPointById(id: string, after: TimingPointRow, slot = -1): boolean {
    return this.restoreTimingPointAtSlotById(id, after, slot);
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
    const general = this.data.general as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete general[key];
      else general[key] = value;
    }
    this.emit({ type: 'general-changed' });
  }

  /** Live sends the full General section, omitting unset optional fields. */
  replaceGeneralSettings(next: GeneralSettings): void {
    this.data.general = structuredClone(next);
    for (const key of Object.keys(this.data.general) as (keyof GeneralSettings)[]) {
      if (this.data.general[key] === undefined) delete this.data.general[key];
    }
    this.emit({ type: 'general-changed' });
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
