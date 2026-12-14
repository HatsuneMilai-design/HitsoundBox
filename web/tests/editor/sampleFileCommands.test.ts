// 谱面音效文件表命令测试（2026-10-08 自定义音效重做 阶段 1b；取代旧「自定义样本槽」）。
// EditorBeatmap.setSampleFile：写 / 删 data.sampleFiles[查找键]，发 sample-files-changed；
// SetSampleFileCommand：undo / redo 完整恢复（含「新增」与「替换来源」两种情形）。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type BeatmapSampleSource } from '@/editor/beatmap/types';
import { SetSampleFileCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';

const emb = (filename: string): BeatmapSampleSource => ({ kind: 'embedded', filename });
const lib = (entryKey: string): BeatmapSampleSource => ({ kind: 'library', entryKey });

function setup() {
  const bm = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(bm);
  return { bm, history };
}

describe('EditorBeatmap.setSampleFile', () => {
  it('新空谱面 = 空表；写入 / 删除并发事件', () => {
    const { bm } = setup();
    expect(bm.data.sampleFiles).toEqual({});
    const events: string[] = [];
    bm.subscribe((e) => events.push(e.type));
    bm.setSampleFile('soft-hitclap2', emb('soft-hitclap2.wav'));
    expect(bm.data.sampleFiles).toEqual({ 'soft-hitclap2': emb('soft-hitclap2.wav') });
    expect(events).toContain('sample-files-changed');
    bm.setSampleFile('soft-hitclap2', null);
    expect(bm.data.sampleFiles).toEqual({});
  });

  it('写入拷贝来源（外部改动不影响表内）', () => {
    const { bm } = setup();
    const src = lib('/community/1|kick.wav');
    bm.setSampleFile('normal-hitnormal2', src);
    (src as { entryKey: string }).entryKey = 'changed';
    expect(bm.data.sampleFiles['normal-hitnormal2']).toEqual(lib('/community/1|kick.wav'));
  });
});

describe('SetSampleFileCommand', () => {
  it('新增 → undo 删除 → redo 恢复', () => {
    const { bm, history } = setup();
    history.execute(new SetSampleFileCommand('drum-hitwhistle3', null, lib('|w.wav')));
    expect(bm.data.sampleFiles['drum-hitwhistle3']).toEqual(lib('|w.wav'));
    history.undo();
    expect(bm.data.sampleFiles['drum-hitwhistle3']).toBeUndefined();
    history.redo();
    expect(bm.data.sampleFiles['drum-hitwhistle3']).toEqual(lib('|w.wav'));
  });

  it('替换来源（内嵌 → 音效库）→ undo 恢复内嵌', () => {
    const { bm, history } = setup();
    bm.setSampleFile('soft-hitclap', emb('soft-hitclap.wav'));
    history.execute(new SetSampleFileCommand('soft-hitclap', emb('soft-hitclap.wav'), lib('|clap.wav')));
    expect(bm.data.sampleFiles['soft-hitclap']).toEqual(lib('|clap.wav'));
    history.undo();
    expect(bm.data.sampleFiles['soft-hitclap']).toEqual(emb('soft-hitclap.wav'));
  });
});
