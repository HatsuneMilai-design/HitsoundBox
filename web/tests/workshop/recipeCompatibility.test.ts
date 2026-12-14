import { describe, expect, it } from 'vitest';
import { OFFICIAL_STABLE_SOUNDS } from '@/lib/officialStable';
import { STABLE_TARGETS } from '@/workshop/stableTargets';
import { DEFAULT_PATCH, parseRecipe, type Patch } from '@/workshop/model';
import { crossfadeLoop } from '@/workshop/pcm';

describe('已保存的旧配方兼容', () => {
  it('保留当前官方清单的45个标准用途键，旧配方可继续逐项导入', () => {
    expect(STABLE_TARGETS).toHaveLength(45);
    expect(STABLE_TARGETS.map(target => target.source)).toEqual(OFFICIAL_STABLE_SOUNDS.map(sound => sound.path));
    for (const target of STABLE_TARGETS) {
      const patch = { ...DEFAULT_PATCH, name: '已保存音效', target: target.filename };
      expect(parseRecipe(JSON.stringify(patch))).toEqual(patch);
    }
  });
  it('普通组使用stable标准前缀，太鼓和其他项保留原键名，统一WAV', () => {
    const files = STABLE_TARGETS.map(target => target.filename);
    for (const name of ['normal-hitnormal.wav', 'soft-hitclap.wav', 'drum-sliderslide.wav', 'taiko-soft-hitwhistle.wav', 'spinnerspin.wav', 'applause.wav', 'readys.wav']) expect(files).toContain(name);
    expect(files.every(name => /^[a-z0-9-]+\.wav$/.test(name))).toBe(true);
  });
  it('已保存的三种旧风格、循环及触发序列逐字段往返', () => {
    for (const presetBank of ['glass', 'wood', 'chip'] as const) {
      const loop: Patch = { ...DEFAULT_PATCH, name: '旧循环音效', target: 'spinnerspin.wav', presetBank, loop: true };
      const sequence: Patch = { ...DEFAULT_PATCH, name: '旧节拍音效', target: 'count2s.wav', presetBank, sequence: [{ at: 0, length: .4, tune: 0, gain: 1 }, { at: .5, length: .5, tune: 12, gain: .8 }] };
      expect(parseRecipe(JSON.stringify(loop))).toEqual(loop);
      expect(parseRecipe(JSON.stringify(sequence))).toEqual(sequence);
    }
  });
  it('旧v1配方不新增默认字段；拒绝非法目标、循环类型、过长或越界序列', () => {
    expect(parseRecipe(JSON.stringify(DEFAULT_PATCH))).toEqual(DEFAULT_PATCH);
    for (const changes of [{ target: '../../bad.wav' }, { target: 'not-a-stable-key.wav' }, { loop: 'yes' }, { presetBank: 'unknown' }, { sequence: [] }, { sequence: Array.from({ length: 17 }, () => ({ at: 0, length: .1, tune: 0, gain: 1 })) }, { sequence: [{ at: .9, length: .3, tune: 0, gain: 1 }] }, { loop: true, sequence: [{ at: 0, length: 1, tune: 0, gain: 1 }] }]) expect(() => parseRecipe(JSON.stringify({ ...DEFAULT_PATCH, ...changes }))).toThrow();
  });
  it('旧序列允许16次有界触发，拒绝负时间、无长度、越界音高及力度', () => {
    const pulse = { at: 0, length: .1, tune: 0, gain: 1 };
    const patch = { ...DEFAULT_PATCH, sequence: Array.from({ length: 16 }, (_, i) => ({ ...pulse, at: i / 20 })) };
    expect(parseRecipe(JSON.stringify(patch))).toEqual(patch);
    for (const changes of [{ at: -.1 }, { at: 1 }, { length: 0 }, { length: 1.1 }, { tune: 37 }, { gain: -1 }, { gain: 1.1 }]) {
      expect(() => parseRecipe(JSON.stringify({ ...DEFAULT_PATCH, sequence: [{ ...pulse, ...changes }] }))).toThrow();
    }
  });
});

describe('旧循环配方的接缝处理', () => {
  it('交叉淡化保留固定输出长度与声道，不把循环端点强制变成静音', () => {
    const raw = [new Float32Array([.1, .2, .3, .4, .5, .6, .7, .8]), new Float32Array([-.1, -.2, -.3, -.4, -.5, -.6, -.7, -.8])];
    const out = crossfadeLoop(raw, 2);
    expect(out[0]).toHaveLength(6);
    expect([...out[0].slice(0, 4)]).toEqual([...raw[0].slice(2, 6)]);
    expect(out[0].at(-1)).toBeCloseTo(.2);
    expect(out[1].at(-1)).toBeCloseTo(-.2);
    expect(raw[0][0]).toBeCloseTo(.1);
  });
});
