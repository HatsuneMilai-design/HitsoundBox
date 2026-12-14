// hitsound/libraryBinding.ts 测试（Phase 7）：绑定反查索引、缺失引用扫描、
// 重绑命令批（对象级 + 槽位级，一步 undo）。

import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type SampleRef } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import {
  buildBindingUsageIndex,
  buildRebindCommands,
  collectReferencedEntryKeys,
  findMissingRefs,
} from '@/editor/hitsound/libraryBinding';
import { createCircle, createSlider } from '@/editor/objects/hitObject';

const ref = (entryKey: string): SampleRef => ({ kind: 'library', entryKey });

const KEY_A = '|HitSounds/a.wav';
const KEY_B = '/community/5|hits/kick.wav';
const KEY_C = '/samples/official/v2|drum/hitclap.wav';

function setup() {
  const bm = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(bm);
  return { bm, history };
}

describe('buildBindingUsageIndex（已绑定 N 物件反查）', () => {
  it('只计物件级直接 sampleRef（谱面音效文件不算物件绑定）', () => {
    const { bm } = setup();
    bm.data.sampleFiles = { 'soft-hitclap2': { kind: 'library', entryKey: KEY_B } };
    bm.addObject(createCircle({ x: 0, y: 0, time: 100, hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0, sampleRef: ref(KEY_A) } }));
    bm.addObject(createCircle({ x: 0, y: 0, time: 200, hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0, sampleRef: ref(KEY_A) } }));
    bm.addObject(createCircle({ x: 0, y: 0, time: 300, hitSample: { normalSet: 'soft', additionSet: 'soft', customIndex: 2, volume: 0 } }));
    bm.addObject(createCircle({ x: 0, y: 0, time: 500 })); // 无引用

    const idx = buildBindingUsageIndex(bm.data);
    expect(idx.get(KEY_A)).toBe(2);
    expect(idx.has(KEY_B)).toBe(false);
  });
});

describe('collectReferencedEntryKeys', () => {
  it('物件引用 + 音效库来源的谱面音效文件，去重；内嵌文件不算', () => {
    const { bm } = setup();
    bm.data.sampleFiles = {
      'soft-hitclap2': { kind: 'library', entryKey: KEY_B },
      'drum-hitclap2': { kind: 'library', entryKey: KEY_B },
      'normal-hitnormal': { kind: 'embedded', filename: 'normal-hitnormal.wav' },
    };
    bm.addObject(createCircle({ x: 0, y: 0, time: 100, hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0, sampleRef: ref(KEY_A) } }));
    bm.addObject(createCircle({ x: 0, y: 0, time: 200, hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0, sampleRef: ref(KEY_A) } }));
    expect(collectReferencedEntryKeys(bm.data).sort()).toEqual([KEY_A, KEY_B].sort());
  });
});

describe('findMissingRefs（exists 注入扫描）', () => {
  it('exists=no 的引用进清单（含物件数与谱面音效文件），yes/unknown 不进', () => {
    const { bm } = setup();
    bm.data.sampleFiles = { 'soft-hitclap2': { kind: 'library', entryKey: KEY_B } };
    bm.addObject(createCircle({ x: 0, y: 0, time: 100, hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0, sampleRef: ref(KEY_A) } }));

    const missing = findMissingRefs(bm.data, (key) => (key === KEY_B ? 'no' : key === KEY_A ? 'unknown' : 'yes'));
    expect(missing).toHaveLength(1);
    expect(missing[0].entryKey).toBe(KEY_B);
    expect(missing[0].objects).toBe(0);
    expect(missing[0].files).toEqual(['soft-hitclap2']);
  });

  it('无任何引用 → 空清单', () => {
    const { bm } = setup();
    bm.addObject(createCircle({ x: 0, y: 0, time: 100 }));
    expect(findMissingRefs(bm.data, () => 'no')).toEqual([]);
  });
});

describe('buildRebindCommands（缺失重绑）', () => {
  it('对象级 + 谱面音效文件一并改写，事务内一步 undo 全恢复', () => {
    const { bm, history } = setup();
    bm.data.sampleFiles = { 'soft-hitclap2': { kind: 'library', entryKey: KEY_A } };
    const c1 = createCircle({ x: 0, y: 0, time: 100, hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0, sampleRef: ref(KEY_A) } });
    const c3 = createCircle({ x: 0, y: 0, time: 300, hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 0, volume: 0, sampleRef: ref(KEY_B) } });
    bm.addObject(c1);
    bm.addObject(c3);

    const cmds = buildRebindCommands(bm.data, KEY_A, ref(KEY_C));
    expect(cmds).toHaveLength(2); // c1 直接引用 + 文件 soft-hitclap2
    history.begin('重绑缺失样本');
    for (const c of cmds) history.execute(c);
    history.end();

    expect(bm.getObject(c1.id)!.hitSample.sampleRef?.entryKey).toBe(KEY_C);
    expect(bm.data.sampleFiles['soft-hitclap2']).toEqual({ kind: 'library', entryKey: KEY_C });
    expect(bm.getObject(c3.id)!.hitSample.sampleRef?.entryKey).toBe(KEY_B); // 不受影响

    history.undo(); // 一步撤销全部
    expect(bm.getObject(c1.id)!.hitSample.sampleRef?.entryKey).toBe(KEY_A);
    expect(bm.data.sampleFiles['soft-hitclap2']).toEqual({ kind: 'library', entryKey: KEY_A });
    expect(history.canUndo).toBe(false);

    history.redo();
    expect(bm.getObject(c1.id)!.hitSample.sampleRef?.entryKey).toBe(KEY_C);
  });

  it('无匹配引用 → 空命令批', () => {
    const { bm } = setup();
    bm.addObject(createCircle({ x: 0, y: 0, time: 100 }));
    expect(buildRebindCommands(bm.data, KEY_A, ref(KEY_C))).toEqual([]);
  });
});

// 2026-10-08 ppy 对齐：滑条行尾 customIndex / 文件名不被 ppy 读取（banksOnly）→ 滑条上的
// sampleRef / 槽引用不发声，不计入「已绑定 N」，也不算缺失引用。
describe('ppy 对齐：滑条上的库引用不生效', () => {
  it('buildBindingUsageIndex / findMissingRefs 不计滑条', () => {
    const { bm } = setup();
    bm.addObject(
      createSlider({
        x: 0,
        y: 0,
        time: 100,
        curvePoints: [
          { x: 0, y: 0, type: 'L' },
          { x: 200, y: 0 },
        ],
        pixelLength: 200,
        hitSample: { normalSet: 'normal', additionSet: 'normal', customIndex: 2, volume: 0, sampleRef: ref(KEY_A) },
      }),
    );
    const idx = buildBindingUsageIndex(bm.data);
    expect(idx.get(KEY_A)).toBeUndefined();
    expect(idx.get(KEY_B)).toBeUndefined();
    expect(findMissingRefs(bm.data, () => 'no').some((m) => m.entryKey === KEY_A)).toBe(false);
  });
});
