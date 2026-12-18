// 命令集：每条命令自带逆数据（删除携带被删深拷贝、移动携带前后坐标）。
// 命令只通过 EditorBeatmap 的公开方法改模型，保证事件与 combo 重算一致触发。
// 约定：TimingPointRow 是值对象，入图后归模型所有；Remove/Update 必须传入
// controlPoints.rows 中的活动实例（按引用移除），UI 侧不要持有后改。
// 注意：tsconfig 开启 erasableSyntaxOnly，禁止构造器参数属性，字段一律显式声明。

import type { EditorBeatmap, EdgeSets } from '../beatmap/editorBeatmap';
import type {
  BeatmapMetadata,
  BeatmapSampleSource,
  DifficultySettings,
  EditorBeatmapData,
  GeneralSettings,
  HitObject,
  HitSample,
  HitSoundFlags,
  TimingPointRow,
} from '../beatmap/types';

export interface EditorCommand {
  readonly label: string;
  /** 物件数量、位置、时间或路径变更；音效专注模式禁止执行及回放。 */
  readonly changesGeometry?: boolean;
  do(bm: EditorBeatmap): void;
  undo(bm: EditorBeatmap): void;
}

/** 仅处理标准书签的本机撤销；调用方负责云端记录的持久化与失败处理。 */
export class SetBookmarksCommand implements EditorCommand {
  readonly label: string;
  private readonly from: number[];
  private readonly to: number[];

  constructor(from: readonly number[], to: readonly number[], label = '修改书签') {
    this.from = [...from];
    this.to = [...to];
    this.label = label;
  }

  do(bm: EditorBeatmap): void {
    bm.setBookmarks(this.to);
  }

  undo(bm: EditorBeatmap): void {
    bm.setBookmarks(this.from);
  }
}

export class AddObjectCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label = '添加物件';
  private readonly object: HitObject;
  constructor(object: HitObject) {
    this.object = object;
  }
  do(bm: EditorBeatmap): void {
    bm.addObject(this.object);
  }
  undo(bm: EditorBeatmap): void {
    bm.removeObject(this.object.id);
  }
}

export class RemoveObjectsCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label = '删除物件';
  /** 构造时深拷贝，之后对原物件的任何改动都不影响恢复内容。 */
  private readonly copies: HitObject[];
  private removedIndices: number[] = [];

  constructor(objects: readonly HitObject[]) {
    this.copies = objects.map((o) => structuredClone(o));
  }

  do(bm: EditorBeatmap): void {
    this.removedIndices = bm.removeObjects(this.copies.map((c) => c.id)).map((r) => r.index);
  }

  undo(bm: EditorBeatmap): void {
    // 按下标升序恢复，保证等时物件的原始相对顺序。
    const order = this.copies.map((copy, i) => ({ copy, index: this.removedIndices[i] ?? i }));
    order.sort((a, b) => a.index - b.index);
    for (const { copy, index } of order) bm.restoreObject(structuredClone(copy), index);
  }
}

export interface MoveEntry {
  id: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

export class MoveObjectsCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label = '移动物件';
  private readonly entries: readonly MoveEntry[];
  constructor(entries: readonly MoveEntry[]) {
    this.entries = entries;
  }
  do(bm: EditorBeatmap): void {
    for (const e of this.entries) bm.setObjectPosition(e.id, e.to.x, e.to.y);
  }
  undo(bm: EditorBeatmap): void {
    for (const e of this.entries) bm.setObjectPosition(e.id, e.from.x, e.from.y);
  }
}

export class SetObjectTimeCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label = '修改物件时间';
  private readonly id: string;
  private readonly from: number;
  private readonly to: number;
  constructor(id: string, from: number, to: number) {
    this.id = id;
    this.from = from;
    this.to = to;
  }
  do(bm: EditorBeatmap): void {
    bm.setObjectTime(this.id, this.to);
  }
  undo(bm: EditorBeatmap): void {
    bm.setObjectTime(this.id, this.from);
  }
}

export class SetNewComboCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label = '切换 NewCombo';
  private readonly id: string;
  private readonly from: boolean;
  private readonly to: boolean;
  constructor(id: string, from: boolean, to: boolean) {
    this.id = id;
    this.from = from;
    this.to = to;
  }
  do(bm: EditorBeatmap): void {
    bm.setNewCombo(this.id, this.to);
  }
  undo(bm: EditorBeatmap): void {
    bm.setNewCombo(this.id, this.from);
  }
}

/** 拖滑条尾改 spanCount。edgeSounds/edgeSets 由模型层跟随 spanCount 调整。 */
export class SetSliderSpanCountCommand implements EditorCommand {
  readonly changesGeometry = true;
  readonly label = '调整滑条折返';
  private readonly id: string;
  private readonly from: number;
  private readonly to: number;
  constructor(id: string, from: number, to: number) {
    this.id = id;
    this.from = from;
    this.to = to;
  }
  do(bm: EditorBeatmap): void {
    bm.setSliderSpanCount(this.id, this.to);
  }
  undo(bm: EditorBeatmap): void {
    bm.setSliderSpanCount(this.id, this.from);
  }
}

export class SetHitSoundCommand implements EditorCommand {
  readonly label = '修改 HitSound';
  private readonly id: string;
  private readonly fromFlags: HitSoundFlags;
  private readonly toFlags: HitSoundFlags;
  constructor(id: string, from: HitSoundFlags, to: HitSoundFlags) {
    this.id = id;
    this.fromFlags = { ...from };
    this.toFlags = { ...to };
  }
  do(bm: EditorBeatmap): void {
    bm.setHitSound(this.id, this.toFlags);
  }
  undo(bm: EditorBeatmap): void {
    bm.setHitSound(this.id, this.fromFlags);
  }
}

export class SetHitSampleCommand implements EditorCommand {
  readonly label = '修改 HitSample';
  private readonly id: string;
  private readonly fromSample: HitSample;
  private readonly toSample: HitSample;
  constructor(id: string, from: HitSample, to: HitSample) {
    this.id = id;
    this.fromSample = structuredClone(from);
    this.toSample = structuredClone(to);
  }
  do(bm: EditorBeatmap): void {
    bm.setHitSample(this.id, structuredClone(this.toSample));
  }
  undo(bm: EditorBeatmap): void {
    bm.setHitSample(this.id, structuredClone(this.fromSample));
  }
}

/** 谱面音效文件表写入 / 替换 / 删除（2026-10-08；from/to = null 表示不存在）。 */
export class SetSampleFileCommand implements EditorCommand {
  readonly label = '修改谱面音效';
  private readonly key: string;
  private readonly from: BeatmapSampleSource | null;
  private readonly to: BeatmapSampleSource | null;
  constructor(key: string, from: BeatmapSampleSource | null, to: BeatmapSampleSource | null) {
    this.key = key;
    this.from = structuredClone(from);
    this.to = structuredClone(to);
  }
  do(bm: EditorBeatmap): void {
    bm.setSampleFile(this.key, this.to);
  }
  undo(bm: EditorBeatmap): void {
    bm.setSampleFile(this.key, this.from);
  }
}

/** 滑条节点级 hitSound（edgeSounds[nodeIndex]）。 */
export class SetSliderEdgeSoundCommand implements EditorCommand {
  readonly label = '修改节点 HitSound';
  private readonly id: string;
  private readonly nodeIndex: number;
  private readonly fromFlags: HitSoundFlags;
  private readonly toFlags: HitSoundFlags;
  constructor(id: string, nodeIndex: number, from: HitSoundFlags, to: HitSoundFlags) {
    this.id = id;
    this.nodeIndex = nodeIndex;
    this.fromFlags = { ...from };
    this.toFlags = { ...to };
  }
  do(bm: EditorBeatmap): void {
    bm.setSliderEdgeSound(this.id, this.nodeIndex, this.toFlags);
  }
  undo(bm: EditorBeatmap): void {
    bm.setSliderEdgeSound(this.id, this.nodeIndex, this.fromFlags);
  }
}

/** 滑条节点级 bank 组（edgeSets[nodeIndex]）。 */
export class SetSliderEdgeSetsCommand implements EditorCommand {
  readonly label = '修改节点 SampleSet';
  private readonly id: string;
  private readonly nodeIndex: number;
  private readonly fromSets: EdgeSets;
  private readonly toSets: EdgeSets;
  constructor(id: string, nodeIndex: number, from: EdgeSets, to: EdgeSets) {
    this.id = id;
    this.nodeIndex = nodeIndex;
    this.fromSets = { ...from };
    this.toSets = { ...to };
  }
  do(bm: EditorBeatmap): void {
    bm.setSliderEdgeSets(this.id, this.nodeIndex, this.toSets);
  }
  undo(bm: EditorBeatmap): void {
    bm.setSliderEdgeSets(this.id, this.nodeIndex, this.fromSets);
  }
}

export class AddTimingPointCommand implements EditorCommand {
  readonly label = '添加时间轴点';
  private readonly row: TimingPointRow;
  private generation?: number;
  constructor(row: TimingPointRow) {
    this.row = row;
  }
  do(bm: EditorBeatmap): void {
    this.generation ??= bm.timingPointGeneration;
    if (this.generation === bm.timingPointGeneration) bm.addTimingPoint(this.row);
  }
  undo(bm: EditorBeatmap): void {
    bm.removeTimingPoint(this.row);
  }
}

export class RemoveTimingPointCommand implements EditorCommand {
  readonly label = '删除时间轴点';
  private readonly row: TimingPointRow;
  private generation?: number;
  constructor(row: TimingPointRow) {
    this.row = row;
  }
  do(bm: EditorBeatmap): void {
    this.generation = bm.removeTimingPoint(this.row) ? bm.timingPointGeneration : undefined;
  }
  undo(bm: EditorBeatmap): void {
    if (this.generation === bm.timingPointGeneration) bm.addTimingPoint(this.row);
  }
}

export class UpdateTimingPointCommand implements EditorCommand {
  readonly label = '修改时间轴点';
  private readonly before: TimingPointRow;
  private readonly after: TimingPointRow;
  constructor(before: TimingPointRow, after: TimingPointRow) {
    this.before = before;
    this.after = after;
  }
  do(bm: EditorBeatmap): void {
    bm.updateTimingPoint(this.before, this.after);
  }
  undo(bm: EditorBeatmap): void {
    bm.updateTimingPoint(this.after, this.before);
  }
}

export class MoveGreenTimingCommand implements EditorCommand {
  readonly label: string;
  private readonly moves: readonly { before: TimingPointRow; after: TimingPointRow }[];
  private slots: number[] | null = null;
  private readonly forwardMap: ReadonlyMap<string, string>;
  private readonly reverseMap: ReadonlyMap<string, string>;
  private readonly onRemapMarks?: (keyMap: ReadonlyMap<string, string>) => void;

  constructor(
    moves: readonly { before: TimingPointRow; after: TimingPointRow }[],
    forwardMap: ReadonlyMap<string, string>,
    reverseMap: ReadonlyMap<string, string>,
    onRemapMarks?: (keyMap: ReadonlyMap<string, string>) => void,
  ) {
    this.label = moves.length > 1 ? '移动已标记绿线' : '移动绿线';
    this.moves = moves;
    this.forwardMap = forwardMap;
    this.reverseMap = reverseMap;
    this.onRemapMarks = onRemapMarks;
  }

  do(bm: EditorBeatmap): void {
    if (!this.slots) {
      this.slots = this.moves.map(({ before }) => bm.controlPoints.slotIndexOf(before));
    }
    for (const { before, after } of this.moves) {
      bm.updateTimingPoint(before, after);
    }
    if (this.forwardMap.size > 0) this.onRemapMarks?.(this.forwardMap);
  }

  undo(bm: EditorBeatmap): void {
    const slots = this.slots;
    const ordered = this.moves
      .map((m, i) => ({ ...m, slot: slots?.[i] ?? -1 }))
      .sort((a, b) => a.before.time - b.before.time || a.slot - b.slot);
    for (const { before, after, slot } of ordered) {
      bm.restoreTimingPointAtSlot(after, before, slot);
    }
    if (this.reverseMap.size > 0) this.onRemapMarks?.(this.reverseMap);
  }
}

export class SetMetadataFieldCommand<K extends keyof BeatmapMetadata = keyof BeatmapMetadata>
  implements EditorCommand
{
  readonly label = '修改元数据';
  private readonly key: K;
  private readonly from: BeatmapMetadata[K];
  private readonly to: BeatmapMetadata[K];
  constructor(key: K, from: BeatmapMetadata[K], to: BeatmapMetadata[K]) {
    this.key = key;
    this.from = from;
    this.to = to;
  }
  do(bm: EditorBeatmap): void {
    bm.setMetadataField(this.key, this.to);
  }
  undo(bm: EditorBeatmap): void {
    bm.setMetadataField(this.key, this.from);
  }
}

export class SetDifficultyFieldCommand implements EditorCommand {
  readonly label = '修改难度';
  private readonly key: keyof DifficultySettings;
  private readonly from: number;
  private readonly to: number;
  constructor(key: keyof DifficultySettings, from: number, to: number) {
    this.key = key;
    this.from = from;
    this.to = to;
  }
  do(bm: EditorBeatmap): void {
    bm.setDifficultyField(this.key, this.to);
  }
  undo(bm: EditorBeatmap): void {
    bm.setDifficultyField(this.key, this.from);
  }
}

export class SetGeneralSettingsCommand implements EditorCommand {
  readonly label: string;
  private readonly from: GeneralSettings;
  private readonly to: GeneralSettings;

  constructor(from: GeneralSettings, to: GeneralSettings, label = '修改常规设置') {
    this.from = structuredClone(from);
    this.to = structuredClone(to);
    this.label = label;
  }

  do(bm: EditorBeatmap): void {
    bm.setGeneralSettings(structuredClone(this.to));
  }

  undo(bm: EditorBeatmap): void {
    bm.setGeneralSettings(structuredClone(this.from));
  }
}

export class SetColoursCommand implements EditorCommand {
  readonly label: string;
  private readonly from: EditorBeatmapData['colours'];
  private readonly to: EditorBeatmapData['colours'];

  constructor(from: EditorBeatmapData['colours'], to: EditorBeatmapData['colours'], label = '修改配色') {
    this.from = SetColoursCommand.cloneColours(from);
    this.to = SetColoursCommand.cloneColours(to);
    this.label = label;
  }

  private static cloneColours(src: EditorBeatmapData['colours']): EditorBeatmapData['colours'] {
    const custom = Object.create(null) as Record<string, string>;
    for (const [k, v] of Object.entries(src.custom)) {
      if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') {
        custom[k] = v;
      }
    }
    return {
      combo: src.combo.map(([r, g, b]) => [r, g, b]),
      custom,
    };
  }

  do(bm: EditorBeatmap): void {
    bm.setColours(SetColoursCommand.cloneColours(this.to));
  }

  undo(bm: EditorBeatmap): void {
    bm.setColours(SetColoursCommand.cloneColours(this.from));
  }
}

export class SetBackgroundCommand implements EditorCommand {
  readonly label: string;
  private readonly from: string | undefined;
  private readonly to: string | undefined;

  constructor(from: string | undefined, to: string | undefined, label = '修改背景') {
    this.from = from;
    this.to = to;
    this.label = label;
  }

  do(bm: EditorBeatmap): void {
    bm.setBackgroundFilename(this.to);
  }

  undo(bm: EditorBeatmap): void {
    bm.setBackgroundFilename(this.from);
  }
}
