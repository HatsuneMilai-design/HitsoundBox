// undo/redo 栈 + 事务（拖拽折叠）+ 容量上限 + dirty 标记。
// 事务内命令照常立即执行（拖动实时预览），只是不入栈；
// 最外层 end() 把缓冲折叠为一步；缓冲为空（无实际变化）则不入栈。

import type { EditorBeatmap } from '../beatmap/editorBeatmap';
import { conflictKeysIntersect } from '../live/protocol';
import { CommandGroup, outcome, type CommandApplyResult, type EditorCommand } from './commands';

export interface EditorHistorySnapshot {
  undoStack: EditorCommand[];
  redoStack: EditorCommand[];
  removedTiming: Map<string, number>;
  dirtyFlag: boolean;
  editRevision: number;
}

export class EditorHistory {
  private undoStack: EditorCommand[] = [];
  private redoStack: EditorCommand[] = [];
  private transactionDepth = 0;
  private closedTransactions = 0;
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
    let hasError = false;
    let firstError: unknown;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        if (!hasError) {
          firstError = error;
          hasError = true;
        }
      }
    }
    if (hasError) throw firstError;
  }

  public notifyListeners(): void { this.notify(); }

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
    if (readOnly) this.finishTransactions();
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
    if (command.do(this.model)?.applied === false) return;
    if (this.replacementGeneration !== gen) return;
    this.recordExecuted([command]);
    this.notify();
  }

  private pruneTiming(): void {
    const retained = new Set<string>();
    for (const stack of [this.undoStack, this.redoStack, this.transactionBuffer]) {
      for (const command of stack) command.referencedTimingIds?.forEach(id => retained.add(id));
    }
    this.model.pruneRemovedTiming(retained);
  }

  private recordExecuted(commands: EditorCommand[]): void {
    if (!commands.length) return;
    const discarded = this.redoStack.length > 0;
    this.redoStack = [];
    this.dirtyFlag = true;
    this.editRevision += commands.length;
    const stack = this.transactionDepth ? this.transactionBuffer : this.undoStack;
    for (const command of commands) stack.push(command);
    const overflow = this.undoStack.length - this.capacity;
    if (overflow > 0) this.undoStack.splice(0, overflow);
    if (discarded || overflow > 0) this.pruneTiming();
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
          const result = command.do(this.model);
          if (this.replacementGeneration !== gen) return;
          if (result?.applied !== false) completed.push(command);
        }
      } catch (error) {
        for (let i = completed.length - 1; i >= 0 && this.replacementGeneration === gen; i--) {
          completed[i].undo(this.model);
        }
        rolledBack = this.replacementGeneration === gen;
        if (rolledBack) this.pruneTiming();
        throw error;
      }
      this.recordExecuted(completed);
      if (completed.length) this.notify();
    } finally {
      this.model.endBatch(rolledBack);
    }
  }

  undo(): CommandApplyResult { return this.replay(true); }

  redo(): CommandApplyResult { return this.replay(false); }

  private replay(reverse: boolean): CommandApplyResult {
    if (this.transactionDepth > 0) throw new Error('事务进行中不能 ' + (reverse ? 'undo' : 'redo'));
    if (reverse ? !this.canUndo : !this.canRedo) return outcome(false);
    const command = (reverse ? this.undoStack : this.redoStack).pop()!;
    const gen = this.replacementGeneration;
    this.model.beginBatch();
    let result: CommandApplyResult;
    try {
      result = (reverse ? command.undo(this.model) : command.do(this.model)) ?? outcome(true);
    } finally {
      this.model.endBatch();
    }
    if (this.replacementGeneration !== gen) return outcome(false);
    if (result.applied) {
      if (reverse) this.redoStack.push(command);
      else this.pushUndo(command);
      this.dirtyFlag = true;
      this.editRevision++;
    }
    if (!result.applied || result.skippedConflicts) this.pruneTiming();
    this.notify();
    return result;
  }

  /** A revoked gesture may still deliver its matching pointer-up after the lock. */
  finishTransactions(): void {
    if (!this.transactionDepth) return;
    this.closedTransactions += this.transactionDepth;
    this.transactionDepth = 1;
    this.end();
  }

  begin(label?: string): void {
    if (this.transactionDepth === 0) {
      this.transactionBuffer = [];
      this.transactionLabel = label;
    }
    this.transactionDepth++;
  }

  captureSnapshot(): EditorHistorySnapshot {
    if (this.transactionDepth > 0) this.finishTransactions();
    return {
      undoStack: [...this.undoStack],
      redoStack: [...this.redoStack],
      removedTiming: this.model.captureRemovedTiming(),
      dirtyFlag: this.dirtyFlag,
      editRevision: this.editRevision,
    };
  }

  restoreSnapshot(snap: EditorHistorySnapshot, options?: { silent?: boolean }): void {
    this.replacementGeneration++;
    this.undoStack = [...snap.undoStack];
    this.redoStack = [...snap.redoStack];
    this.transactionBuffer = [];
    this.transactionLabel = undefined;
    this.dirtyFlag = snap.dirtyFlag;
    this.editRevision = snap.editRevision;
    this.model.restoreRemovedTiming(snap.removedTiming);
    this.pruneTiming();
    if (!options?.silent) this.notify();
  }

  pruneRemovedTiming(): void {
    this.pruneTiming();
  }

  /** 清空双栈与 dirty（导入/恢复工程 = 新基线）。事务进行中调用会抛错。 */
  clear(options?: { skipPrune?: boolean }): void {
    if (this.transactionDepth > 0) throw new Error('事务进行中不能 clear');
    this.replacementGeneration++;
    this.undoStack = [];
    this.redoStack = [];
    this.transactionBuffer = [];
    if (!options?.skipPrune) this.pruneTiming();
    this.transactionLabel = undefined;
    this.dirtyFlag = false;
    this.editRevision++;
    this.notify();
  }

  end(): void {
    if (!this.transactionDepth && this.closedTransactions) {
      this.closedTransactions--;
      return;
    }
    if (this.transactionDepth === 0) throw new Error('end() 没有匹配的 begin()');
    this.transactionDepth--;
    if (this.transactionDepth > 0) return;
    if (this.transactionBuffer.length === 0) return;

    const commands = this.transactionBuffer;
    this.transactionBuffer = [];
    const label = this.transactionLabel ?? commands[0].label;
    this.transactionLabel = undefined;

    this.pushUndo(new CommandGroup(label, commands));
    this.notify();
  }

  private pushUndo(command: EditorCommand): void {
    this.undoStack.push(command);
    if (this.undoStack.length > this.capacity) {
      this.undoStack.shift();
      this.pruneTiming();
    }
  }

  invalidateConflictingCommands(conflictKeys: ReadonlySet<string>): void {
    if (!conflictKeys.size) return this.discardReplacedModelCommands();
    this.replacementGeneration++;
    const keep = (cmd: EditorCommand): boolean => {
      if (cmd instanceof CommandGroup) {
        cmd.commands = cmd.commands.filter(keep);
        return !!cmd.commands.length;
      }
      if (cmd.retainUnconflicted) {
        return cmd.retainUnconflicted(key => conflictKeysIntersect(new Set([key]), conflictKeys));
      }
      return !cmd.conflictKeys?.length || !conflictKeysIntersect(new Set(cmd.conflictKeys), conflictKeys);
    };
    this.undoStack = this.undoStack.filter(keep);
    this.redoStack = this.redoStack.filter(keep);
    this.transactionBuffer = this.transactionBuffer.filter(keep);
    this.pruneTiming();
    this.markUnsaved();
  }

  /** A server correction invalidates commands bound to the old model, even during a drag. */
  discardReplacedModelCommands(): void {
    this.replacementGeneration++;
    this.undoStack = [];
    this.redoStack = [];
    this.transactionBuffer = [];
    this.pruneTiming();
    this.markUnsaved();
  }
}
