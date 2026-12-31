import { DIFFICULTY_CLAMPS, validObjectTime, type EditorBeatmap, type EdgeSets } from '../beatmap/editorBeatmap';
import { compareTimingPoints, ensureTimingPointId, timingSlotKey } from '../beatmap/controlPoints';
import { normalizeBookmarks } from '../beatmap/bookmarks';
import { parseSampleFileKey } from '../hitsound/beatmapSamples';
import type {
  BeatmapMetadata, BeatmapSampleSource, DifficultySettings, EditorBeatmapData, GeneralSettings,
  HitObject, HitSample, HitSoundFlags, TimingPointRow, Slider,
} from '../beatmap/types';

export interface CommandApplyResult {
  applied: boolean;
  skippedConflicts?: number;
  conflictLabels?: string[];
}

export interface EditorCommand {
  readonly label: string;
  readonly changesGeometry?: boolean;
  readonly conflictKeys?: readonly string[];
  readonly referencedTimingIds?: ReadonlySet<string>;
  /** Drop only affected members when a command has independent targets. */
  retainUnconflicted?(conflicts: (key: string) => boolean): boolean;
  do(bm: EditorBeatmap): CommandApplyResult | void;
  undo(bm: EditorBeatmap): CommandApplyResult | void;
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every(k => sameValue(left[k], right[k]));
}

export function outcome(applied: boolean, skippedConflicts = 0): CommandApplyResult {
  return { applied, skippedConflicts };
}

export function checked(matches: boolean, write: () => void): CommandApplyResult {
  if (!matches) return outcome(false, 1);
  write();
  return outcome(true);
}

/** Only successful parts may travel to the opposite stack, even if skipped values later match. */
export class CommandGroup implements EditorCommand {
  readonly label: string;
  commands: EditorCommand[];
  constructor(label: string, commands: EditorCommand[]) {
    this.label = label;
    this.commands = commands;
  }
  get referencedTimingIds(): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const command of this.commands) command.referencedTimingIds?.forEach(id => ids.add(id));
    return ids;
  }
  get changesGeometry() { return this.commands.some(c => c.changesGeometry); }
  get conflictKeys() { return this.commands.flatMap(c => c.conflictKeys ?? []); }
  do(bm: EditorBeatmap) { return this.run(bm, false); }
  undo(bm: EditorBeatmap) { return this.run(bm, true); }
  private run(bm: EditorBeatmap, reverse: boolean) {
    let skipped = 0;
    const kept: EditorCommand[] = [];
    for (const c of reverse ? [...this.commands].reverse() : this.commands) {
      const result = reverse ? c.undo(bm) : c.do(bm);
      skipped += result?.skippedConflicts ?? 0;
      if (result?.applied !== false) kept.push(c);
    }
    this.commands = reverse ? kept.reverse() : kept;
    return outcome(!!kept.length, skipped);
  }
}

class ValueCommand<T> implements EditorCommand {
  readonly label: string;
  readonly conflictKeys: string[];
  private readonly from: T;
  private readonly to: T;
  private readonly read: (bm: EditorBeatmap) => T | undefined;
  private readonly write: (bm: EditorBeatmap, value: T) => void;

  constructor(label: string, key: string, from: T, to: T, read: (bm: EditorBeatmap) => T | undefined,
    write: (bm: EditorBeatmap, value: T) => void) {
    this.label = label;
    this.conflictKeys = [key];
    this.from = structuredClone(from);
    this.to = structuredClone(to);
    this.read = read;
    this.write = write;
  }
  do(bm: EditorBeatmap) { return this.apply(bm, this.from, this.to); }
  undo(bm: EditorBeatmap) { return this.apply(bm, this.to, this.from); }
  private apply(bm: EditorBeatmap, from: T, to: T) {
    if (sameValue(from, to)) return outcome(false);
    return checked(sameValue(this.read(bm), from), () => this.write(bm, structuredClone(to)));
  }
}

export class SetBookmarksCommand implements EditorCommand {
  readonly label: string;
  private added: number[];
  private removed: number[];
  constructor(from: readonly number[], to: readonly number[], label = '修改书签') {
    const prev = new Set(normalizeBookmarks(from)), next = new Set(normalizeBookmarks(to));
    this.added = [...next].filter(ms => !prev.has(ms));
    this.removed = [...prev].filter(ms => !next.has(ms));
    this.label = label;
  }
  retainUnconflicted(conflicts: (key: string) => boolean) {
    this.added = this.added.filter(ms => !conflicts('bookmark:' + ms));
    this.removed = this.removed.filter(ms => !conflicts('bookmark:' + ms));
    return !!(this.added.length || this.removed.length);
  }
  get conflictKeys() { return [...this.added, ...this.removed].map(ms => 'bookmark:' + ms); }
  do(bm: EditorBeatmap) { return this.apply(bm, false); }
  undo(bm: EditorBeatmap) { return this.apply(bm, true); }
  private apply(bm: EditorBeatmap, reverse: boolean) {
    const marks = new Set(bm.data.editor.bookmarks);
    const count = this.added.length + this.removed.length;
    this.added = this.added.filter(ms => marks.has(ms) === reverse);
    this.removed = this.removed.filter(ms => marks.has(ms) !== reverse);
    for (const ms of reverse ? this.removed : this.added) marks.add(ms);
    for (const ms of reverse ? this.added : this.removed) marks.delete(ms);
    return outcome(bm.setBookmarks([...marks]), count - this.added.length - this.removed.length);
  }
}

export class AddObjectCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label = '添加物件';
  private object: HitObject;
  constructor(object: HitObject) { this.object = object; }
  get conflictKeys() { return [`object:${this.object.id}:replace`]; }
  do(bm: EditorBeatmap) {
    if (!bm.addObject(this.object)) return outcome(false, 1);
    this.object = structuredClone(this.object);
    return outcome(true);
  }
  undo(bm: EditorBeatmap) {
    return checked(sameValue(bm.getObject(this.object.id), this.object), () => bm.removeObject(this.object.id));
  }
}

export class RemoveObjectsCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label = '删除物件';
  private copies: HitObject[];
  constructor(objects: readonly HitObject[]) { this.copies = objects.map(o => structuredClone(o)); }
  retainUnconflicted(conflicts: (key: string) => boolean) {
    this.copies = this.copies.filter(o => !conflicts(`object:${o.id}:replace`));
    return !!this.copies.length;
  }
  get conflictKeys() { return this.copies.map(o => `object:${o.id}:replace`); }
  do(bm: EditorBeatmap) {
    const count = this.copies.length;
    const ids = this.copies.filter(o => sameValue(bm.getObject(o.id), o)).map(o => o.id);
    this.copies = bm.removeObjects(ids).map(({ obj }) => structuredClone(obj));
    return outcome(!!this.copies.length, count - this.copies.length);
  }
  undo(bm: EditorBeatmap) {
    const count = this.copies.length;
    this.copies = this.copies.filter(o => bm.restoreObject(structuredClone(o)));
    return outcome(!!this.copies.length, count - this.copies.length);
  }
}

export interface MoveEntry {
  id: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

export class MoveObjectsCommand extends CommandGroup {
  override get changesGeometry() { return true; }
  constructor(entries: readonly MoveEntry[]) {
    super('移动物件', entries.map(({ id, from, to }) => new ValueCommand('移动物件', `object:${id}:position`, from, to, bm => {
      const o = bm.getObject(id);
      return o && { x: o.x, y: o.y };
    }, (bm, p) => bm.setObjectPosition(id, p.x, p.y))));
  }
}

export interface ObjectTimeState { time: number; endTime?: number }

/** 转盘的任一端冲突均使整个区间失效，但不影响同一指令中的其他物件或属性。 */
export function objectTimeKeys(id: string, state: ObjectTimeState): string[] {
  const keys = ['object:' + id + ':time'];
  if (state.endTime !== undefined) keys.push('object:' + id + ':endTime');
  return keys;
}

export function canApplyObjectTime(obj: HitObject, from: ObjectTimeState, to: ObjectTimeState): boolean {
  if (obj.time !== from.time || !validObjectTime(obj, to.time, to.endTime)) return false;
  return obj.kind === 'spinner'
    ? obj.endTime === from.endTime && to.endTime !== undefined
    : from.endTime === undefined && to.endTime === undefined;
}

export class SetObjectTimeCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label = '修改物件时间';
  private readonly id: string;
  private readonly from: ObjectTimeState;
  private readonly to: ObjectTimeState;
  constructor(id: string, from: number, to: number) {
    this.id = id;
    this.from = { time: from };
    this.to = { time: to };
  }
  get conflictKeys() { return objectTimeKeys(this.id, this.from); }
  do(bm: EditorBeatmap) {
    const obj = bm.getObject(this.id);
    if (obj?.kind === 'spinner' && this.from.endTime === undefined) {
      this.from.endTime = this.to.endTime = obj.endTime;
    }
    return this.apply(bm, this.from, this.to);
  }
  undo(bm: EditorBeatmap) { return this.apply(bm, this.to, this.from); }
  private apply(bm: EditorBeatmap, from: ObjectTimeState, to: ObjectTimeState) {
    if (from.time === to.time) return outcome(false);
    const obj = bm.getObject(this.id);
    return checked(!!obj && canApplyObjectTime(obj, from, to), () => bm.setObjectTime(this.id, to.time));
  }
}

export class SetNewComboCommand extends ValueCommand<boolean> {
  readonly changesGeometry = true;
  constructor(id: string, from: boolean, to: boolean) {
    super('切换 NewCombo', `object:${id}:newCombo`, from, to, bm => bm.getObject(id)?.newCombo, (bm, v) => bm.setNewCombo(id, v));
  }
}

export function getSlider(bm: EditorBeatmap, id: string) {
  const o = bm.getObject(id);
  return o?.kind === 'slider' ? o : undefined;
}

export class SetHitSoundCommand extends ValueCommand<HitSoundFlags> {
  constructor(id: string, from: HitSoundFlags, to: HitSoundFlags) {
    super('修改 HitSound', `object:${id}:hitSound`, from, to, bm => bm.getObject(id)?.hitSound, (bm, v) => bm.setHitSound(id, v));
  }
}

export class SetHitSampleCommand extends ValueCommand<HitSample> {
  constructor(id: string, from: HitSample, to: HitSample) {
    super('修改 HitSample', `object:${id}:hitSample`, from, to, bm => bm.getObject(id)?.hitSample, (bm, v) => bm.setHitSample(id, v));
  }
}

export class SetSliderEdgeSoundCommand extends ValueCommand<HitSoundFlags> {
  constructor(id: string, i: number, from: HitSoundFlags, to: HitSoundFlags) {
    super('修改节点 HitSound', `object:${id}:edgeSound:${i}`, from, to,
      bm => getSlider(bm, id)?.edgeSounds[i], (bm, v) => bm.setSliderEdgeSound(id, i, v));
  }
}

export class SetSliderEdgeSetsCommand extends ValueCommand<EdgeSets> {
  constructor(id: string, i: number, from: EdgeSets, to: EdgeSets) {
    super('修改节点 SampleSet', `object:${id}:edgeSet:${i}`, from, to,
      bm => getSlider(bm, id)?.edgeSets[i], (bm, v) => bm.setSliderEdgeSets(id, i, v));
  }
}

export class SetSampleFileCommand implements EditorCommand {
  readonly label = '修改谱面音效';
  readonly conflictKeys: string[];
  private readonly key: string;
  private readonly from: BeatmapSampleSource | null;
  private readonly to: BeatmapSampleSource | null;
  private prevUnmounted?: boolean;
  constructor(key: string, from: BeatmapSampleSource | null, to: BeatmapSampleSource | null) {
    this.key = key.toLowerCase();
    this.conflictKeys = ['sample:' + this.key];
    this.from = structuredClone(from);
    this.to = structuredClone(to);
  }
  do(bm: EditorBeatmap) { return this.apply(bm, false); }
  undo(bm: EditorBeatmap) { return this.apply(bm, true); }
  private apply(bm: EditorBeatmap, reverse: boolean) {
    const current = bm.data.sampleFiles[this.key] ?? null;
    const unmounted = !!bm.data.unmountedSampleKeys?.includes(this.key);
    this.prevUnmounted ??= unmounted;
    const nextUnmounted = !this.to && parseSampleFileKey(this.key) !== null;
    const expected = reverse ? this.to : this.from;
    const next = reverse ? this.from : this.to;
    const recordUnmounted = reverse ? this.prevUnmounted : nextUnmounted;
    if (!sameValue(current, expected) || unmounted !== (reverse ? nextUnmounted : this.prevUnmounted)) return outcome(false, 1);
    if (sameValue(current, next) && unmounted === recordUnmounted) return outcome(false);
    bm.setSampleFile(this.key, next, { recordUnmounted });
    return outcome(true);
  }
}

function timingEditKeys(before: TimingPointRow, after: TimingPointRow): string[] {
  const idKey = 'timing:' + before.id;
  const from = timingSlotKey(before), to = timingSlotKey(after);
  return from === to ? [idKey] : [idKey, from, to];
}

class TimingPresenceCommand implements EditorCommand {
  readonly label: string;
  readonly conflictKeys: string[];
  private readonly row: TimingPointRow;
  private readonly adding: boolean;
  private slot = -1;
  private removedAt?: number;
  get referencedTimingIds() { return new Set([this.row.id!]); }
  constructor(row: TimingPointRow, adding: boolean) {
    this.adding = adding;
    this.label = adding ? '添加时间轴点' : '删除时间轴点';
    if (!Object.isExtensible(row)) row = { ...row };
    this.conflictKeys = ['timing:' + ensureTimingPointId(row), timingSlotKey(row)];
    this.row = { ...row };
  }
  do(bm: EditorBeatmap) { return this.apply(bm, this.adding); }
  undo(bm: EditorBeatmap) { return this.apply(bm, !this.adding); }
  private apply(bm: EditorBeatmap, add: boolean) {
    const id = this.row.id!;
    const current = bm.getTimingPointById(id);
    if (add) {
      if (current || (this.removedAt !== undefined && this.removedAt !== bm.timingRemovalVersion(id))) return outcome(false, 1);
      return outcome(bm.addTimingPoint({ ...this.row }, this.slot));
    }
    if (!current || !sameValue(current, this.row)) return outcome(false, 1);
    this.slot = bm.controlPoints.slotIndexOf(current);
    const removed = bm.removeTimingPointById(id);
    this.removedAt = bm.timingRemovalVersion(id);
    return outcome(removed);
  }
}

export class AddTimingPointCommand extends TimingPresenceCommand {
  constructor(row: TimingPointRow) { super(row, true); }
}
export class RemoveTimingPointCommand extends TimingPresenceCommand {
  constructor(row: TimingPointRow) { super(row, false); }
}

export class UpdateTimingPointCommand implements EditorCommand {
  readonly label = '修改时间轴点';
  get referencedTimingIds() { return new Set([this.before.id!]); }
  readonly conflictKeys: string[];
  private readonly before: TimingPointRow;
  private readonly after: TimingPointRow;
  private fields: (keyof TimingPointRow)[];
  private slot?: number;
  constructor(before: TimingPointRow, after: TimingPointRow) {
    if (!Object.isExtensible(before)) before = { ...before };
    if (!Object.isExtensible(after)) after = { ...after };
    const id = ensureTimingPointId(before);
    after.id = id;
    this.before = { ...before };
    this.after = { ...after };
    this.conflictKeys = timingEditKeys(before, after);
    this.fields = (Object.keys({ ...before, ...after }) as (keyof TimingPointRow)[]).filter(k => !Object.is(before[k], after[k]));
  }
  do(bm: EditorBeatmap) { return this.apply(bm, false); }
  undo(bm: EditorBeatmap) { return this.apply(bm, true); }
  private apply(bm: EditorBeatmap, reverse: boolean) {
    const id = this.before.id!;
    const cur = bm.getTimingPointById(id);
    if (!cur) return outcome(false, 1);
    const expected = reverse ? this.after : this.before;
    const target = reverse ? this.before : this.after;
    const count = this.fields.length;
    this.fields = this.fields.filter(k => Object.is(cur[k], expected[k]));
    const next = { ...cur };
    for (const key of this.fields) {
      if (target[key] === undefined) delete next[key];
      else Object.assign(next, { [key]: target[key] });
    }
    const moved = compareTimingPoints(cur, next) !== 0;
    if (moved) this.slot ??= bm.controlPoints.slotIndexOf(cur);
    const applied = !!this.fields.length && (reverse && moved
      ? bm.restoreTimingPointById(id, next, this.slot) : bm.updateTimingPointById(id, next));
    return outcome(applied, count - this.fields.length);
  }
}

export class MoveGreenTimingCommand implements EditorCommand {
  readonly label: string;
  private moves: { before: TimingPointRow; after: TimingPointRow; slot?: number }[];
  private readonly forwardMap: ReadonlyMap<string, string>;
  private readonly reverseMap: ReadonlyMap<string, string>;
  private readonly onRemapMarks?: (keyMap: ReadonlyMap<string, string>) => void;

  constructor(
    moves: readonly { before: TimingPointRow; after: TimingPointRow }[],
    forwardMap: ReadonlyMap<string, string>,
    reverseMap: ReadonlyMap<string, string>,
    onRemapMarks?: (keyMap: ReadonlyMap<string, string>) => void,
  ) {
    const hasRed = moves.some(({ before }) => before.uninherited);
    const hasGreen = moves.some(({ before }) => !before.uninherited);
    if (hasRed && hasGreen) this.label = '移动已标记时间点';
    else if (hasRed) this.label = moves.length > 1 ? '移动已标记红线' : '移动红线';
    else this.label = moves.length > 1 ? '移动已标记绿线' : '移动绿线';
    this.moves = moves.map(({ before, after }) => {
      if (!Object.isExtensible(before)) before = { ...before };
      if (!Object.isExtensible(after)) after = { ...after };
      after.id = ensureTimingPointId(before);
      return { before: { ...before }, after: { ...after } };
    });
    this.forwardMap = forwardMap;
    this.reverseMap = reverseMap;
    this.onRemapMarks = onRemapMarks;
  }
  retainUnconflicted(conflicts: (key: string) => boolean) {
    this.moves = this.moves.filter(m => !timingEditKeys(m.before, m.after).some(conflicts));
    return !!this.moves.length;
  }
  get referencedTimingIds() { return new Set(this.moves.map(move => move.before.id!)); }
  get conflictKeys() { return this.moves.flatMap(m => timingEditKeys(m.before, m.after)); }
  do(bm: EditorBeatmap) { return this.apply(bm, false); }
  undo(bm: EditorBeatmap) { return this.apply(bm, true); }
  private apply(bm: EditorBeatmap, reverse: boolean) {
    const updates = new Map<string, { after: TimingPointRow; slot?: number }>();
    const count = this.moves.length;
    const marks = reverse ? this.reverseMap : this.forwardMap;
    const remap = new Map<string, string>();
    this.moves = this.moves.filter(({ before, after, slot }) => {
      const from = reverse ? after : before;
      const to = reverse ? before : after;
      const id = before.id!;
      if (!sameValue(bm.getTimingPointById(id), from)) return false;
      if (updates.has(id)) return false;
      updates.set(id, { after: to, slot: reverse ? slot : undefined });
      const key = (from.uninherited ? 'r|' : 'g|') + from.time;
      if (marks.has(key)) remap.set(key, marks.get(key)!);
      return true;
    });
    if (updates.size) {
      const slots = bm.updateTimingPoints(updates);
      if (!reverse) for (const move of this.moves) move.slot = slots.get(move.before.id!);
    }
    if (this.moves.length === count && count && marks.size && !remap.size && marks.size === count) this.onRemapMarks?.(marks);
    else if (remap.size) this.onRemapMarks?.(remap);
    return outcome(!!this.moves.length, count - this.moves.length);
  }
}

export class SetMetadataFieldCommand<K extends keyof BeatmapMetadata = keyof BeatmapMetadata> extends ValueCommand<BeatmapMetadata[K]> {
  constructor(key: K, from: BeatmapMetadata[K], to: BeatmapMetadata[K]) {
    super('修改元数据', 'set-metadata', from, to, bm => bm.data.metadata[key], (bm, v) => bm.setMetadataField(key, v));
  }
}

export class SetDifficultyFieldCommand extends ValueCommand<number> {
  constructor(key: keyof DifficultySettings, from: number, to: number) {
    super('修改难度', 'set-difficulty', from, DIFFICULTY_CLAMPS[key](to), bm => bm.data.difficulty[key], (bm, v) => bm.setDifficultyField(key, v));
  }
}

export class SetGeneralSettingsCommand extends CommandGroup {
  constructor(from: GeneralSettings, to: GeneralSettings, label = '修改常规设置') {
    const keys = Object.keys({ ...from, ...to }) as (keyof GeneralSettings)[];
    super(label, keys.filter(k => from[k] !== to[k]).map(k =>
      new ValueCommand(label, 'set-general', from[k], to[k], bm => bm.data.general[k], (bm, v) => bm.setGeneralSettings({ [k]: v }))));
  }
}

export class SetColoursCommand extends ValueCommand<EditorBeatmapData['colours']> {
  constructor(from: EditorBeatmapData['colours'], to: EditorBeatmapData['colours'], label = '修改配色') {
    super(label, 'set-colours', from, to, bm => bm.data.colours, (bm, v) => bm.setColours(v));
  }
}

export class SetBackgroundCommand extends ValueCommand<string | undefined> {
  constructor(from: string | undefined, to: string | undefined, label = '修改背景') {
    super(label, 'set-background', from, to, bm => bm.data.events.background, (bm, v) => bm.setBackgroundFilename(v));
  }
}

export type SpanState = Pick<Slider, 'spanCount' | 'pixelLength' | 'edgeSounds' | 'edgeSets' | 'raw'>;

/** Resize only the changed tail. Retained nodes may have been independently edited. */
export class SliderSpanEdit implements EditorCommand {
  readonly changesGeometry = true;
  readonly label = '拖动滑条尾';
  private readonly id: string;
  private readonly before: SpanState;
  private readonly after: SpanState;
  private span: boolean;
  private length: boolean;
  constructor(id: string, before: SpanState, after: SpanState) {
    this.id = id;
    this.before = structuredClone(before);
    this.after = structuredClone(after);
    this.span = before.spanCount !== after.spanCount;
    this.length = before.pixelLength !== after.pixelLength;
  }
  get conflictKeys() {
    return [...(this.span ? [`object:${this.id}:sliderSpan`] : []), ...(this.length ? [`object:${this.id}:sliderGeom`] : [])];
  }
  do(bm: EditorBeatmap) { return this.apply(bm, this.before, this.after); }
  undo(bm: EditorBeatmap) { return this.apply(bm, this.after, this.before); }
  private apply(bm: EditorBeatmap, from: SpanState, to: SpanState) {
    const cur = getSlider(bm, this.id);
    if (!cur) return outcome(false, 1);
    let skipped = 0;
    const start = Math.min(from.spanCount, to.spanCount) + 1;
    if (this.span && (cur.spanCount !== from.spanCount ||
      !sameValue(cur.edgeSounds.slice(start), from.edgeSounds.slice(start)) ||
      !sameValue(cur.edgeSets.slice(start), from.edgeSets.slice(start)))) {
      this.span = false;
      skipped++;
    }
    if (this.length && cur.pixelLength !== from.pixelLength) {
      this.length = false;
      skipped++;
    }
    if (!this.span && !this.length) return outcome(false, skipped);
    const sounds = this.span ? [...cur.edgeSounds.slice(0, start), ...to.edgeSounds.slice(start)] : cur.edgeSounds;
    const sets = this.span ? [...cur.edgeSets.slice(0, start), ...to.edgeSets.slice(start)] : cur.edgeSets;
    // 拖尾预览可能沿用了旧 raw。只在撤销回原折返数且对应的节点表也已还原时回填原串。
    const raw = this.span && to === this.before ? to.raw : undefined;
    bm.setSliderSpanState(this.id, this.span ? to.spanCount : cur.spanCount,
      this.length ? to.pixelLength : cur.pixelLength, sounds, sets, raw && {
        ...(sameValue(sounds, to.edgeSounds) && { edgeSounds: raw.edgeSounds }),
        ...(sameValue(sets, to.edgeSets) && { edgeSets: raw.edgeSets }),
      });
    return outcome(true, skipped);
  }
}

export class SetSliderSpanCountCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label = '调整滑条折返';
  readonly conflictKeys: string[];
  private readonly id: string;
  private readonly from: number;
  private readonly to: number;
  private edit?: SliderSpanEdit;
  constructor(id: string, from: number, to: number) {
    this.id = id;
    this.from = from;
    this.to = to;
    this.conflictKeys = [`object:${id}:sliderSpan`];
  }
  do(bm: EditorBeatmap) {
    if (this.edit) return this.edit.do(bm);
    const cur = getSlider(bm, this.id);
    if (!cur || cur.spanCount !== this.from) return outcome(false, 1);
    if (this.from === Math.max(1, Math.round(this.to))) return outcome(false);
    const before = structuredClone(cur);
    bm.setSliderSpanCount(this.id, this.to);
    this.edit = new SliderSpanEdit(this.id, before, cur);
    return outcome(true);
  }
  undo(bm: EditorBeatmap) { return this.edit?.undo(bm) ?? outcome(false); }
}
