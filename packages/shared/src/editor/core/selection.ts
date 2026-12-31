// 选择模型：物件 id 集合 + 订阅事件。与 EditorBeatmap 删除联动
// （objects-removed 事件把被删物件自动移出选择集）。
// Playfield 与 Timeline 共用同一个实例，双向联动。

import type { EditorBeatmap } from '../beatmap/editorBeatmap';

export type SelectionListener = (ids: ReadonlySet<string>) => void;

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

export class EditorSelection {
  private readonly selected = new Set<string>();
  private readonly listeners = new Set<SelectionListener>();
  private _revision = 0;
  private readonly unsubscribeBeatmap: () => void;

  constructor(beatmap: EditorBeatmap) {
    this.unsubscribeBeatmap = beatmap.subscribe((event) => {
      if (event.type !== 'objects-removed') return;
      let changed = false;
      for (const obj of event.objects) changed = this.selected.delete(obj.id) || changed;
      if (changed) this.emit();
    });
  }

  /** 选择集变化计数（每次 emit +1；画布空闲跳帧签名用）。 */
  get revision(): number {
    return this._revision;
  }

  get ids(): ReadonlySet<string> {
    return this.selected;
  }

  get size(): number {
    return this.selected.size;
  }

  has(id: string): boolean {
    return this.selected.has(id);
  }

  /** 单选（替换整个选择集）。 */
  select(id: string): void {
    this.setRange([id]);
  }

  /** Ctrl 加选/取消。 */
  toggle(id: string): void {
    if (this.selected.delete(id)) this.emit();
    else {
      this.selected.add(id);
      this.emit();
    }
  }

  /** 并入多个（Ctrl+框选语义）。 */
  add(ids: Iterable<string>): void {
    let changed = false;
    for (const id of ids) {
      if (!this.selected.has(id)) {
        this.selected.add(id);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  /** 框选：整体替换选择集。无实际变化不发事件。 */
  setRange(ids: Iterable<string>): void {
    const next = new Set(ids);
    if (sameIds(this.selected, next)) return;
    this.selected.clear();
    for (const id of next) this.selected.add(id);
    this.emit();
  }

  clear(): void {
    if (this.selected.size === 0) return;
    this.selected.clear();
    this.emit();
  }

  subscribe(listener: SelectionListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.unsubscribeBeatmap();
    this.listeners.clear();
  }

  private emit(): void {
    this._revision++;
    for (const l of this.listeners) l(this.selected);
  }
}
