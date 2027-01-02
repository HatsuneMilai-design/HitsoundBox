// Geometry is previewed outside the live beatmap and committed once on pointer-up.
import type { ControlPoints } from '../beatmap/controlPoints';
import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { HitObject, PathPoint, Slider } from '../beatmap/types';
import { canApplyObjectTime, getSlider, objectTimeKeys, outcome, sameValue, SliderSpanEdit, type EditorCommand, type SpanState } from '../history/commands';
import { decodeSliderAnchors, encodeSliderAnchors, sliderAnchorPointIndices, type SliderAnchor } from '../input/sliderConstruction';
import { stackOffset } from '../core/stacking';
import { sliderVelocityAt } from '../objects/hitObject';
import { generateSliderEventsFor } from '../objects/sliderEvents';
import { computeSliderPath, positionAt } from '../objects/sliderPath';
import type { DerivedObject, EditorDerivedState } from './derivedState';
import type { TransformEntry, TransformObjectState } from './selectionTransforms';

export interface GeometryPreview {
  controlPoints?: ControlPoints;
  objects: readonly HitObject[];
  /** Whole-map shifts preserve slider velocity because timing points move with the objects. */
  timeShiftDelta?: number;
  added?: readonly HitObject[];
  removedIds?: readonly string[];
}

export interface SliderGeometry {
  curvePoints: PathPoint[];
  pixelLength: number | null;
}

export function snapshotSliderGeometry(slider: Slider): SliderGeometry {
  return { curvePoints: slider.curvePoints.map((point) => ({ ...point })), pixelLength: slider.pixelLength };
}

export class SetSliderGeometryCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label: string;
  private readonly id: string;
  private readonly before: SliderGeometry;
  private readonly after: SliderGeometry;

  constructor(slider: Slider, after: SliderGeometry, label = '修改滑条锚点') {
    this.id = slider.id;
    this.before = snapshotSliderGeometry(slider);
    this.after = structuredClone(after);
    this.label = label;
  }

  get conflictKeys() { return [`object:${this.id}:sliderGeom`, `object:${this.id}:position`]; }
  private path = true;
  private length = true;
  do(bm: EditorBeatmap) { return this.apply(bm, this.before, this.after); }
  undo(bm: EditorBeatmap) { return this.apply(bm, this.after, this.before); }
  private apply(bm: EditorBeatmap, from: SliderGeometry, to: SliderGeometry) {
    const cur = getSlider(bm, this.id);
    if (!cur) return outcome(false, 1);
    let skipped = 0;
    this.path &&= !sameValue(from.curvePoints, to.curvePoints);
    this.length &&= from.pixelLength !== to.pixelLength;
    if (this.path && !sameValue(cur.curvePoints, from.curvePoints)) { this.path = false; skipped++; }
    if (this.length && cur.pixelLength !== from.pixelLength) { this.length = false; skipped++; }
    if (!this.path && !this.length) return outcome(false, skipped);
    bm.setSliderGeometry(this.id, this.path ? to.curvePoints : cur.curvePoints, this.length ? to.pixelLength : cur.pixelLength);
    return outcome(true, skipped);
  }
}

function isCollinearOvershoot(a: SliderAnchor, b: SliderAnchor, c: SliderAnchor): boolean {
  const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  if (Math.abs(cross) > 1e-3) return false;
  return (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) < 0;
}

export function editedSliderGeometry(slider: Slider, anchors: readonly SliderAnchor[]): SliderGeometry {
  const beforeAnchors = decodeSliderAnchors(slider.curvePoints);
  const hasInternalRed = anchors.some((anchor, index) => index > 0 && index < anchors.length - 1 && anchor.red);
  if (!hasInternalRed && beforeAnchors.length === 2 && anchors.length === 3) {
    const nextType = isCollinearOvershoot(anchors[0], anchors[1], anchors[2]) ? 'L' : 'P';
    return { curvePoints: encodeSliderAnchors(anchors, nextType), pixelLength: slider.pixelLength };
  }
  // Imported lazer mixed paths have per-segment types. Structural edits must not flatten
  // unrelated P/C/L segments into one Bezier just because their starts look like red handles.
  if (slider.curvePoints.slice(1).some((point) => point.type !== undefined)) {
    return { curvePoints: editMixedPath(slider.curvePoints, anchors), pixelLength: slider.pixelLength };
  }
  let type = slider.curvePoints[0]?.type ?? 'B';
  if (hasInternalRed || (type === 'L' && beforeAnchors.length === 2 && anchors.length > 3)) type = 'B';
  else if (type === 'P' && anchors.length !== 3) type = anchors.length <= 2 ? 'L' : 'B';
  const curvePoints = encodeSliderAnchors(anchors, type);
  // The input layer applies the current beat snap to this new path before committing.
  return { curvePoints, pixelLength: slider.pixelLength };
}

function editMixedPath(points: readonly PathPoint[], anchors: readonly SliderAnchor[]): PathPoint[] {
  const groups = sliderAnchorPointIndices(points);
  const before = decodeSliderAnchors(points);
  const samePosition = (a: SliderAnchor, b: SliderAnchor): boolean => a.x === b.x && a.y === b.y;
  let changed = 0;
  while (changed < Math.min(before.length, anchors.length) && samePosition(before[changed], anchors[changed])) changed++;
  const output: PathPoint[] = [];
  anchors.forEach((anchor, index) => {
    let originalIndex: number | null = index;
    if (anchors.length > before.length) originalIndex = index === changed ? null : index > changed ? index - 1 : index;
    else if (anchors.length < before.length) originalIndex = index >= changed ? index + 1 : index;
    const originals = originalIndex === null ? [] : (groups[originalIndex] ?? []).map((rawIndex) => ({ ...points[rawIndex] }));
    const wasRed = originalIndex !== null && !!before[originalIndex]?.red;
    if (!originals.length) output.push({ x: anchor.x, y: anchor.y });
    else if (wasRed !== !!anchor.red && index > 0 && index < anchors.length - 1) {
      const point: PathPoint = { x: anchor.x, y: anchor.y };
      output.push(point);
      if (anchor.red) {
        // Splitting a P/C span at an ordinary control point explicitly makes that affected span B.
        for (let previous = output.length - 2; previous >= 0; previous--) {
          if (output[previous].type) { output[previous].type = 'B'; break; }
        }
        output.push({ ...point });
      }
    } else output.push(...originals);
  });
  if (output[0] && !output[0].type) output[0].type = points[0]?.type ?? 'B';
  // A changed perfect-arc segment must still have exactly three control points.
  for (let start = 0; start < output.length; start++) {
    if (output[start].type !== 'P') continue;
    let end = start + 1;
    while (end < output.length && !output[end].type) end++;
    const count = end - start + (end < output.length ? 1 : 0);
    if (count !== 3) output[start].type = 'B';
  }
  return output;
}

/** A drag changes coordinates only, including duplicate red points and imported mixed segment types. */
export function moveSliderAnchorGeometry(slider: Slider, anchorIndex: number, x: number, y: number): SliderGeometry {
  const geometry = snapshotSliderGeometry(slider);
  for (const rawIndex of sliderAnchorPointIndices(slider.curvePoints)[anchorIndex] ?? []) {
    geometry.curvePoints[rawIndex].x = x;
    geometry.curvePoints[rawIndex].y = y;
  }
  return geometry;
}

export interface AnchorHit {
  slider: Slider;
  index: number;
  offset: number;
}

export function pickSliderAnchor(
  derived: EditorDerivedState,
  selectedIds: ReadonlySet<string>,
  x: number,
  y: number,
  radius: number,
  mode: 'gameplay' | 'editor',
  time: number,
): AnchorHit | null {
  if (selectedIds.size !== 1) return null;
  const item = derived.objects.find((candidate) => selectedIds.has(candidate.object.id));
  if (!item || item.object.kind !== 'slider') return null;
  if (!derived.isVisibleAt(item, time, mode)) return null;
  const offset = mode === 'editor' ? 0 : stackOffset(item.stackHeight, derived.circleScale);
  const anchors = decodeSliderAnchors(item.object.curvePoints);
  let result: AnchorHit | null = null;
  let distance = radius;
  anchors.forEach((anchor, index) => {
    const next = Math.hypot(anchor.x + offset - x, anchor.y + offset - y);
    if (next <= distance) {
      distance = next;
      result = { slider: item.object as Slider, index, offset };
    }
  });
  return result;
}

/** Insert into the closest control-polygon segment, retaining its two neighbouring anchors. */
export function insertSliderAnchor(anchors: readonly SliderAnchor[], x: number, y: number): SliderAnchor[] {
  let insertion = anchors.length;
  let nearest = Number.POSITIVE_INFINITY;
  for (let index = 1; index < anchors.length; index++) {
    const a = anchors[index - 1];
    const b = anchors[index];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    const t = length > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length)) : 0;
    const distance = Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
    if (distance < nearest) {
      nearest = distance;
      insertion = index;
    }
  }
  const result = anchors.map((anchor) => ({ ...anchor }));
  result.splice(insertion, 0, { x: Math.round(x), y: Math.round(y) });
  return result;
}

export type SliderSpanSnapshot = SpanState;

export function snapshotSliderSpans(slider: Slider): SliderSpanSnapshot {
  return {
    spanCount: slider.spanCount,
    pixelLength: slider.pixelLength,
    ...(slider.raw && { raw: { ...slider.raw } }),
    edgeSounds: slider.edgeSounds.map((flags) => ({ ...flags })),
    edgeSets: slider.edgeSets.map((sets) => ({ ...sets })),
  };
}

/** 拖尾一步恢复 spanCount/pixelLength 与完整节点音效表（setSliderSpanCount 补默认值会丢自定义节点音效）。 */
export class SetSliderSpanStateCommand extends SliderSpanEdit {
  constructor(slider: Slider, after: SliderSpanSnapshot) {
    super(slider.id, snapshotSliderSpans(slider), after);
  }
}

/** 预览用：逐节点音效表缩放到 spanCount+1；新增节点按本体默认（ppy PopulateNodeSamples），提交走命令快照。 */
export function resizeSliderSpanArrays(slider: Slider, spanCount: number): void {
  while (slider.edgeSounds.length < spanCount + 1) slider.edgeSounds.push({ whistle: false, finish: false, clap: false });
  slider.edgeSounds.length = spanCount + 1;
  while (slider.edgeSets.length < spanCount + 1)
    slider.edgeSets.push({
      normalSet: slider.hitSample.normalSet,
      additionSet: slider.hitSample.additionSet,
      ...(slider.hitSample.normalSetInherit ? { normalSetInherit: true } : null),
      ...(slider.hitSample.additionSetInherit ? { additionSetInherit: true } : null),
    });
  slider.edgeSets.length = spanCount + 1;
}

export const MAX_SLIDER_SPAN_COUNT = 100;

/** Compute just the previewed objects; playback, autosave and the actual model stay untouched. */
const geometryPreviewCache = new WeakMap<EditorDerivedState, {
  revision: number;
  preview: GeometryPreview;
  objects: DerivedObject[];
}>();

export function applyGeometryPreview(
  derived: EditorDerivedState,
  preview: GeometryPreview | null,
): readonly DerivedObject[] {
  if (!preview) return derived.objects;
  const cached = geometryPreviewCache.get(derived);
  if (cached?.revision === derived.revision && cached.preview === preview) return cached.objects;
  let needsSort = preview.timeShiftDelta !== undefined || !!preview.added?.length;
  const replacements = new Map(preview.objects.map((object) => [object.id, object]));
  const removed = preview.removedIds?.length ? new Set(preview.removedIds) : null;
  const difficulty = derived.beatmap.data.difficulty;
  const controlPoints = preview.controlPoints ?? derived.beatmap.controlPoints;

  const toDerived = (object: HitObject, base?: DerivedObject): DerivedObject => {
    if (preview.timeShiftDelta !== undefined && base && !preview.controlPoints) {
      const delta = preview.timeShiftDelta;
      return {
        ...base,
        object,
        time: object.time,
        endTime: base.endTime + delta,
        events: base.events ? base.events.map(ev => ({
          ...ev, time: ev.time + delta, spanStartTime: ev.spanStartTime + delta,
        })) : null,
      };
    }
    if (object.kind !== 'slider') {
      return {
        object,
        time: object.time,
        endTime: object.kind === 'spinner' ? object.endTime : object.time,
        endX: object.x,
        endY: object.y,
        stackHeight: base?.stackHeight ?? 0,
        path: null,
        events: null,
        spanDuration: 0,
      };
    }
    if (base?.object.kind === 'slider' && base.path && !preview.controlPoints &&
        object.time === base.object.time && object.pixelLength === base.object.pixelLength && object.spanCount === base.object.spanCount) {
      const from = base.object.curvePoints, to = object.curvePoints;
      if (from.length && from.length === to.length) {
        const dx = to[0].x - from[0].x, dy = to[0].y - from[0].y;
        if (to.every((p, i) => p.type === from[i].type && Math.abs(p.x - from[i].x - dx) <= 1e-6 &&
            Math.abs(p.y - from[i].y - dy) <= 1e-6)) {
          const path = { ...base.path, path: base.path.path.map(p => ({ x: p.x + dx, y: p.y + dy })) };
          return { ...base, object, path, endX: base.endX + dx, endY: base.endY + dy };
        }
      }
    }
    const path = computeSliderPath(object.curvePoints, {
      expectedDistance: object.pixelLength,
      formatVersion: derived.formatVersion,
    });
    const spanDuration = path.distance / sliderVelocityAt(object.time, difficulty.sliderMultiplier, controlPoints);
    const end = positionAt(path, object.spanCount % 2);
    return {
      object,
      time: object.time,
      endTime: object.time + object.spanCount * spanDuration,
      endX: end.x,
      endY: end.y,
      stackHeight: base?.stackHeight ?? 0,
      path,
      events: generateSliderEventsFor(object, path.distance, {
        controlPoints,
        sliderMultiplier: difficulty.sliderMultiplier,
        sliderTickRate: difficulty.sliderTickRate,
      }),
      spanDuration,
    };
  };

  const next: DerivedObject[] = [];
  for (const item of derived.objects) {
    if (removed?.has(item.object.id)) continue;
    const replacement = replacements.get(item.object.id);
    if (replacement && replacement.time !== item.time) needsSort = true;
    const refreshSlider = preview.controlPoints && item.object.kind === 'slider';
    next.push(replacement || refreshSlider ? toDerived(replacement ?? item.object, item) : item);
  }
  if (preview.added?.length) {
    for (const added of preview.added) {
      next.push(toDerived(added));
    }
  }
  if (needsSort) next.sort((a, b) => a.object.time - b.object.time);
  geometryPreviewCache.set(derived, { revision: derived.revision, preview, objects: next });
  return next;
}

/** 选区变换命令（翻转 / 旋转 / 缩放 / 反选）：整批一次撤销，构造时深拷防外部改动。 */
export class TransformObjectsCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label: string;
  private edits: { entry: TransformEntry; field: keyof TransformObjectState; keys: string[] }[] = [];

  constructor(label: string, entries: readonly TransformEntry[]) {
    this.label = label;
    for (const entry of structuredClone(entries)) {
      const { before, after, id } = entry;
      if (before.time !== after.time || before.endTime !== after.endTime) {
        this.edits.push({ entry, field: 'time', keys: objectTimeKeys(id, before) });
      }
      for (const field of ['newCombo', 'x', 'y', 'curvePoints', 'pixelLength'] as const) {
        if (before.curvePoints && (field === 'x' || field === 'y')) continue;
        if (sameValue(before[field], after[field])) continue;
        const key = field === 'x' || field === 'y' ? 'position' : field === 'newCombo' ? 'newCombo' : 'sliderGeom';
        this.edits.push({ entry, field, keys: ['object:' + id + ':' + key] });
      }
    }
  }

  retainUnconflicted(conflicts: (key: string) => boolean) {
    this.edits = this.edits.filter(({ keys }) => !keys.some(conflicts));
    return !!this.edits.length;
  }

  get conflictKeys() { return this.edits.flatMap(edit => edit.keys); }

  do(bm: EditorBeatmap) { return this.apply(bm, false); }
  undo(bm: EditorBeatmap) { return this.apply(bm, true); }
  private apply(bm: EditorBeatmap, reverse: boolean) {
    const count = this.edits.length;
    const changes = new Map<string, TransformObjectState>();
    this.edits = this.edits.filter(({ entry: { id, before, after }, field }) => {
      const obj = bm.getObject(id);
      if (!obj || !(field in obj)) return false;
      const state: TransformObjectState = changes.get(id) ?? {
        time: obj.time, x: obj.x, y: obj.y, newCombo: obj.newCombo,
        ...(obj.kind === 'slider' && snapshotSliderGeometry(obj)),
        ...(obj.kind === 'spinner' && { endTime: obj.endTime }),
      };
      const from = reverse ? after : before, to = reverse ? before : after;
      if (field === 'time') {
        if (!canApplyObjectTime(obj, from, to)) return false;
        state.time = to.time;
        if (obj.kind === 'spinner') state.endTime = to.endTime;
      } else {
        if (!sameValue(state[field], from[field])) return false;
        Object.assign(state, { [field]: to[field] });
      }
      changes.set(id, state);
      return true;
    });
    bm.applyTransformStates([...changes].map(([id, state]) => ({ id, state })));
    return outcome(!!changes.size, count - this.edits.length);
  }
}
