// hitsound/addSample.ts 测试（2026-10-08 自定义音效重做 阶段 3a）：拖入音效浮窗的纯逻辑——
// 默认序号（该组该子音效第一个空位，从 1 起递进）、已用序号快捷项、自动命名预览
// （{key}.{条目扩展名}）、加入命令（新增 / 替换并可撤销）、拖拽数据编解码。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { applyOpsAsTransaction } from '@/editor/hitsound/soundEditOps';
import {
  SOUND_ENTRY_DRAG_TYPE,
  addSampleFileOps,
  addEmbeddedSampleFileOps,
  decodeSoundEntryDrag,
  encodeSoundEntryDrag,
  guessSampleTarget,
  previewSampleFileName,
  suggestSampleIndex,
  usedSampleIndices,
} from '@/editor/hitsound/addSample';

const emb = (filename: string) => ({ kind: 'embedded' as const, filename });

describe('suggestSampleIndex：默认序号 = 该组该子音效第一个空位（从 1 起递进）', () => {
  it('空表 → 1', () => {
    expect(suggestSampleIndex({}, 'soft', 'hitclap')).toBe(1);
  });

  it('已有 soft-hitclap、soft-hitclap2 → 3；其他组 / 子音效互不影响', () => {
    const files = { 'soft-hitclap': emb('a.wav'), 'soft-hitclap2': emb('b.wav'), 'drum-hitclap': emb('c.wav') };
    expect(suggestSampleIndex(files, 'soft', 'hitclap')).toBe(3);
    expect(suggestSampleIndex(files, 'drum', 'hitclap')).toBe(2);
    expect(suggestSampleIndex(files, 'soft', 'hitwhistle')).toBe(1);
  });

  it('中间有空位 → 填空位', () => {
    expect(suggestSampleIndex({ 'soft-hitclap': emb('a.wav'), 'soft-hitclap3': emb('c.wav') }, 'soft', 'hitclap')).toBe(2);
  });
});

describe('usedSampleIndices：谱面里已有的序号（快捷项，升序去重）', () => {
  it('只收合法谱面音效名', () => {
    expect(usedSampleIndices({ 'soft-hitclap3': emb('a'), 'normal-hitnormal': emb('b'), 'drum-hitwhistle3': emb('c'), kick: emb('k') })).toEqual([1, 3]);
  });
});

describe('previewSampleFileName：自动命名预览', () => {
  it('序号 1 无后缀；扩展名取条目路径（小写），无扩展名 → .wav', () => {
    expect(previewSampleFileName('soft', 'hitclap', 1, '/community/3|packs/Clap.OGG')).toBe('soft-hitclap.ogg');
    expect(previewSampleFileName('drum', 'sliderslide', 4, '|x/slide')).toBe('drum-sliderslide4.wav');
  });
});

describe('addSampleFileOps：加入谱面音效组', () => {
  function setup() {
    const bm = new EditorBeatmap(createEmptyBeatmapData());
    return { bm, history: new EditorHistory(bm) };
  }

  it('新增：写音效库来源；一步撤销', () => {
    const { bm, history } = setup();
    const { key, replaces, ops } = addSampleFileOps(bm.data, 'soft', 'hitclap', 2, '/community/3|clap.wav');
    expect(key).toBe('soft-hitclap2');
    expect(replaces).toBeNull();
    applyOpsAsTransaction(history, '加入谱面音效', ops);
    expect(bm.data.sampleFiles['soft-hitclap2']).toEqual({ kind: 'library', entryKey: '/community/3|clap.wav' });
    history.undo();
    expect(bm.data.sampleFiles['soft-hitclap2']).toBeUndefined();
  });

  it('本机文件：写内嵌来源与文件名，撤销恢复原文件', () => {
    const { bm, history } = setup();
    const { key, ops } = addEmbeddedSampleFileOps(bm.data, 'normal', 'hitnormal', 3, 'normal-hitnormal3.wav');
    expect(key).toBe('normal-hitnormal3');
    applyOpsAsTransaction(history, '导入本机音效', ops);
    expect(bm.data.sampleFiles['normal-hitnormal3']).toEqual({ kind: 'embedded', filename: 'normal-hitnormal3.wav' });
    history.undo();
    expect(bm.data.sampleFiles['normal-hitnormal3']).toBeUndefined();
  });

  it('同名已存在 → 报告被替换的来源；撤销恢复原文件', () => {
    const { bm, history } = setup();
    bm.setSampleFile('soft-hitclap2', emb('soft-hitclap2.wav'));
    const { replaces, ops } = addSampleFileOps(bm.data, 'soft', 'hitclap', 2, '|new.wav');
    expect(replaces).toEqual(emb('soft-hitclap2.wav'));
    applyOpsAsTransaction(history, '加入谱面音效', ops);
    expect(bm.data.sampleFiles['soft-hitclap2']).toEqual({ kind: 'library', entryKey: '|new.wav' });
    history.undo();
    expect(bm.data.sampleFiles['soft-hitclap2']).toEqual(emb('soft-hitclap2.wav'));
  });
});

describe('拖拽数据编解码', () => {
  it('往返一致；异类 / 畸形数据 → null', () => {
    const payload = { entryKey: '/community/3|clap.wav', name: 'clap.wav' };
    expect(SOUND_ENTRY_DRAG_TYPE).toMatch(/^application\//);
    expect(decodeSoundEntryDrag(encodeSoundEntryDrag(payload))).toEqual(payload);
    expect(decodeSoundEntryDrag('not json')).toBeNull();
    expect(decodeSoundEntryDrag(JSON.stringify({ name: 'x' }))).toBeNull();
  });
});

describe('guessSampleTarget：按拖入文件名预填组与子音效（可改）', () => {
  it('本身就是谱面音效名 → 直接取其组与子音效', () => {
    expect(guessSampleTarget('soft-hitclap3.wav')).toEqual({ bank: 'soft', name: 'hitclap' });
    expect(guessSampleTarget('Drum-SliderSlide.ogg')).toEqual({ bank: 'drum', name: 'sliderslide' });
  });

  it('关键词猜子音效：clap/snare → hitclap，finish/crash/cymbal → hitfinish，whistle → hitwhistle，tick → slidertick，其余 → hitnormal', () => {
    expect(guessSampleTarget('Big Snare 02.wav').name).toBe('hitclap');
    expect(guessSampleTarget('crash_long.wav').name).toBe('hitfinish');
    expect(guessSampleTarget('my-whistle.wav').name).toBe('hitwhistle');
    expect(guessSampleTarget('slider-whistle.wav').name).toBe('sliderwhistle');
    expect(guessSampleTarget('tick.wav').name).toBe('slidertick');
    expect(guessSampleTarget('kick.wav').name).toBe('hitnormal');
  });

  it('组：名字含 soft / drum / normal 取之，否则 normal', () => {
    expect(guessSampleTarget('soft kick.wav').bank).toBe('soft');
    expect(guessSampleTarget('drum_clap.wav').bank).toBe('drum');
    expect(guessSampleTarget('kick.wav').bank).toBe('normal');
  });
});
