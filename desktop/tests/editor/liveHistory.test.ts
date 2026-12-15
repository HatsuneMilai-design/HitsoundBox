import { expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';

it.each(['execute', 'transaction', 'batch', 'undo', 'redo', 'clear'])(
  'does not reinsert a command after synchronous model replacement during %s', stage => {
    const history = new EditorHistory(new EditorBeatmap(createEmptyBeatmapData()));
    const command = { label: 'rejected', do: vi.fn(), undo: vi.fn() };
    if (stage === 'undo' || stage === 'redo') history.execute(command);
    if (stage === 'redo') history.undo();
    const revision = history.revision;
    const reject = () => stage === 'clear' ? history.clear() : history.discardReplacedModelCommands();
    command.do.mockImplementation(reject);
    command.undo.mockImplementation(reject);
    if (stage === 'undo') history.undo();
    else if (stage === 'redo') history.redo();
    else if (stage === 'transaction' || stage === 'batch') {
      history.begin();
      const next = { ...command, do: vi.fn() };
      if (stage === 'batch') history.executeBatch([command, next]);
      else history.execute(command);
      history.end();
      expect(next.do).not.toHaveBeenCalled();
    } else history.execute(command);
    expect(history.canUndo).toBe(false);
    expect(history.canRedo).toBe(false);
    expect(history.dirty).toBe(stage !== 'clear');
    expect(history.revision).toBe(revision + 1);
  },
);
