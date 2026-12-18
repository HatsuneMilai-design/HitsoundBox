import { describe, expect, it } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { appendStashedSample, buildSampleGroups } from '@/editor/hitsound/sampleGroups';

const emb = (filename: string) => ({ kind: 'embedded' as const, filename });

describe('未挂载音效', () => {
  it('深拷贝来源，同组跨格去重且不消耗 ID，跨组保留', () => {
    let seq = 0;
    const nextId = () => String(++seq);
    const source = { kind: 'composite' as const, layers: [emb('a.wav'), emb('b.wav')] };
    const item = { groupIndex: 3, originKey: 'soft-hitclap3', source };
    const list = appendStashedSample([], item, nextId);
    expect(list[0].source).not.toBe(source);
    expect(appendStashedSample(list, { ...item, originKey: 'drum-hitclap3', source: structuredClone(source) }, nextId)).toBe(list);
    const both = appendStashedSample(list, { ...item, groupIndex: 4, originKey: 'soft-hitclap4' }, nextId);
    expect(both.map(entry => entry.id)).toEqual(['1', '2']);
    source.layers.pop();
    expect(list[0].source).toEqual({ kind: 'composite', layers: [emb('a.wav'), emb('b.wav')] });
  });

  it('最后一格卸下后仍显示整组，撤销或同组异格挂回后隐藏，重做后再次显示', () => {
    const data = createEmptyBeatmapData();
    data.timingPoints = [];
    const source = emb('kick.wav');
    const item = { id: 's', groupIndex: 3, originKey: 'soft-hitclap3', source };
    const other = { ...item, id: 'o', groupIndex: null, originKey: 'kick' };
    const view = () => buildSampleGroups(data, [item, other]);
    data.sampleFiles['soft-hitclap4'] = source;
    const initial = view();
    expect(initial.groups.map(g => g.index)).toEqual([3, 4]);
    expect(initial.groups[0].cells).toHaveLength(21);
    expect(initial.groups[0]).toMatchObject({ files: [], stashedFiles: [item] });
    expect(initial.groups[1].stashedFiles).toEqual([]);
    expect(initial.othersStashed).toEqual([other]);
    for (const key of [item.originKey, 'drum-hitnormal3']) {
      data.sampleFiles[key] = structuredClone(source);
      expect(view().groups[0].stashedFiles).toEqual([]);
      expect(view().othersStashed).toEqual([other]);
      delete data.sampleFiles[key];
      expect(view().groups[0].stashedFiles).toEqual([item]);
    }
    data.sampleFiles.kick = structuredClone(source);
    expect(view().othersStashed).toEqual([]);
    expect(view().groups[0].stashedFiles).toEqual([item]);
  });
});
