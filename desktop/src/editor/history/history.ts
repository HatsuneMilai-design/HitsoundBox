// undo/redo 栈 + 事务（拖拽折叠）+ 容量上限 + dirty 标记。
// 事务内命令照常立即执行（拖动实时预览），只是不入栈；
// 最外层 end() 把缓冲折叠为一步；缓冲为空（无实际变化）则不入栈。

import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import type { EditorCommand } from './commands';

export class EditorHistory {
  private undoStack: EditorCommand[] = [];
  private redoStack: EditorCommand[] = [];
  private transactionDepth = 0;
  private transactionBuffer: EditorCommand[] = [];
  private transactionLabel: string | undefined;
  private dirtyFlag = false;
  private editRevision = 0;
  // A synchronous change listener may replace the model before the command returns.
  private replacementGeneration = 0;
  private objectEditingEnabled = true;
  private readOnlyFlag = false;
  private liveReadOnly = false;
  private readonly listeners = new Set<() => void>();

  private readonly model: EditorBeatmap;
  readonly capacity: number;

  constructor(model: EditorBeatmap, capacity = 100) {
    this.model = model;
    this.capacity = capacity;
  }

  /**
   * 操作落定订阅（execute/undo/redo/事务 end 后通知，读到的均为最终栈态）。
   * UI 的 canUndo/canRedo 必须走这里——模型事件在事务中间触发，读到的是中间态。
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  get dirty(): boolean {
    return this.dirtyFlag;
  }

  /** 数据编辑／模型替换版本；选择和模式变化不推进。 */
  get revision(): number { return this.editRevision; }

  markSaved(revision = this.editRevision): boolean {
    if (revision !== this.editRevision) return false;
    this.dirtyFlag = false;
    return true;
  }

  /** 置脏并通知（2026-10-08 云端保存：切换难度清栈后，上一难度还没显式保存的改动仍算未保存）。 */
  markUnsaved(): void {
    this.dirtyFlag = true;
    this.editRevision++;
    this.notify();
  }

  get canUndo(): boolean {
    const command = this.undoStack.at(-1);
    return !!command && this.canExecute(command);
  }

  get canRedo(): boolean {
    const command = this.redoStack.at(-1);
    return !!command && this.canExecute(command);
  }

  /** 模式切换保留历史；专注模式不跳过几何步骤，也不能借撤销／重做修改物件。 */
  setObjectEditingEnabled(enabled: boolean): void {
    if (this.objectEditingEnabled === enabled) return;
    this.objectEditingEnabled = enabled;
    this.notify();
  }

  /** Releasing the Live lock must not change local project permissions. */
  setReadOnly(readOnly: boolean, source: 'project' | 'live' = 'project'): void {
    const flag = source === 'live' ? 'liveReadOnly' : 'readOnlyFlag';
    if (this[flag] === readOnly) return;
    this[flag] = readOnly;
    this.notify();
  }

  get readOnly(): boolean {
    return this.readOnlyFlag || this.liveReadOnly;
  }

  private canExecute(command: EditorCommand): boolean {
    if (this.readOnly) return false;
    return this.objectEditingEnabled || !command.changesGeometry;
  }

  get undoLabel(): string | undefined {
    return this.undoStack[this.undoStack.length - 1]?.label;
  }

  get redoLabel(): string | undefined {
    return this.redoStack[this.redoStack.length - 1]?.label;
  }

  execute(command: EditorCommand): void {
    if (!this.canExecute(command)) return;
    const gen = this.replacementGeneration;
    command.do(this.model);
    if (this.replacementGeneration !== gen) return;
    this.recordExecuted(command);
    this.notify();
  }

  private recordExecuted(command: EditorCommand): void {
    this.redoStack = [];
    this.dirtyFlag = true;
    this.editRevision++;
    if (this.transactionDepth > 0) this.transactionBuffer.push(command);
    else this.pushUndo(command);
  }

  /**
   * 同步执行一批命令（2026-10-08 性能整改）：模型事件合并为一次派发（EditorBeatmap.beginBatch），
   * 派生状态只重算一次；入栈语义同逐条 execute（事务内进缓冲、事务外各自一步）。
   */
  executeBatch(commands: readonly EditorCommand[]): void {
    const gen = this.replacementGeneration;
    const completed: EditorCommand[] = [];
    let rolledBack = false;
    this.model.beginBatch();
    try {
      // Stage history until every command succeeds, including inside an outer transaction.
      try {
        for (const command of commands) {
          if (!this.canExecute(command)) continue;
          command.do(this.model);
          if (this.replacementGeneration !== gen) return;
          completed.push(command);
        }
      } catch (error) {
        for (let i = completed.length - 1; i >= 0 && this.replacementGeneration === gen; i--) {
          completed[i].undo(this.model);
        }
        rolledBack = this.replacementGeneration === gen;
        throw error;
      }
      for (const command of completed) this.recordExecuted(command);
      if (completed.length) this.notify();
    } finally {
      this.model.endBatch(rolledBack);
    }
  }

  undo(): void {
    if (this.transactionDepth > 0) throw new Error('事务进行中不能 undo');
    if (!this.canUndo) return;
    const command = this.undoStack.pop();
    if (!command) return;
    // 复合步（事务折叠）撤销 = 逐条反向回放，事件合并派发。
    const gen = this.replacementGeneration;
    this.model.beginBatch();
    try {
      command.undo(this.model);
    } finally {
      this.model.endBatch();
    }
    if (this.replacementGeneration !== gen) return;
    this.redoStack.push(command);
    this.dirtyFlag = true;
    this.editRevision++;
    this.notify();
  }

  redo(): void {
    if (this.transactionDepth > 0) throw new Error('事务进行中不能 redo');
    if (!this.canRedo) return;
    const command = this.redoStack.pop();
    if (!command) return;
    const gen = this.replacementGeneration;
    this.model.beginBatch();
    try {
      command.do(this.model);
    } finally {
      this.model.endBatch();
    }
    if (this.replacementGeneration !== gen) return;
    this.pushUndo(command);
    this.dirtyFlag = true;
    this.editRevision++;
    this.notify();
  }

  begin(label?: string): void {
    if (this.transactionDepth === 0) {
      this.transactionBuffer = [];
      this.transactionLabel = label;
    }
    this.transactionDepth++;
  }

  /** 清空双栈与 dirty（导入/恢复工程 = 新基线）。事务进行中调用会抛错。 */
  clear(): void {
    if (this.transactionDepth > 0) throw new Error('事务进行中不能 clear');
    this.replacementGeneration++;
    this.undoStack = [];
    this.redoStack = [];
    this.transactionBuffer = [];
    this.transactionLabel = undefined;
    this.dirtyFlag = false;
    this.editRevision++;
    this.notify();
  }

  end(): void {
    if (this.transactionDepth === 0) throw new Error('end() 没有匹配的 begin()');
    this.transactionDepth--;
    if (this.transactionDepth > 0) return;
    if (this.transactionBuffer.length === 0) return;

    const commands = this.transactionBuffer;
    this.transactionBuffer = [];
    const label = this.transactionLabel ?? commands[0].label;
    this.transactionLabel = undefined;

    this.pushUndo({
      label,
      changesGeometry: commands.some((command) => command.changesGeometry),
      do(bm) {
        for (const c of commands) c.do(bm);
      },
      undo(bm) {
        for (let i = commands.length - 1; i >= 0; i--) commands[i].undo(bm);
      },
    });
    this.notify();
  }

  private pushUndo(command: EditorCommand): void {
    this.undoStack.push(command);
    if (this.undoStack.length > this.capacity) this.undoStack.shift();
  }

  /** A server correction invalidates commands bound to the old model, even during a drag. */
  discardReplacedModelCommands(): void {
    this.replacementGeneration++;
    this.undoStack = [];
    this.redoStack = [];
    this.transactionBuffer = [];
    this.markUnsaved();
  }
}
