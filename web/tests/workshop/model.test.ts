import { describe, expect, it } from 'vitest';
import { DEFAULT_PATCH, parseRecipe, midiFrequency, noteName, pitchRatio, effectTail, historyReducer, newHistory } from '@/workshop/model';
import { keyboardNote, midiMessage, isTypingTarget } from '@/workshop/input';
import { encodeWav, peakOf, finishPcm } from '@/workshop/pcm';

 describe('音效工坊配方与历史', () => {
  it('未命名默认配方可完整导入导出，不附带采样或外部地址', () => {
    expect(DEFAULT_PATCH.name).toBe('未命名音效');
    expect(parseRecipe(JSON.stringify(DEFAULT_PATCH))).toEqual(DEFAULT_PATCH);
    expect(JSON.stringify(DEFAULT_PATCH)).not.toMatch(/https?:|\.wav|\.mp3/);
  });
  it('不接受错误版本、超范围、NaN、重复效果器、未知类型及超大配方', () => {
    for (const patch of [{ ...DEFAULT_PATCH, version: 2 }, { ...DEFAULT_PATCH, duration: 80 }, { ...DEFAULT_PATCH, note: '60' }, { ...DEFAULT_PATCH, effects: [...DEFAULT_PATCH.effects, DEFAULT_PATCH.effects[0]] }, { ...DEFAULT_PATCH, layers: [{ wave: 'evil', level: 1, tune: 0 }] }]) {
      expect(() => parseRecipe(JSON.stringify(patch))).toThrow();
    }
    expect(() => parseRecipe(' '.repeat(65537))).toThrow();
    expect(() => parseRecipe('{"version":1,"duration":NaN}')).toThrow();
    const clean = parseRecipe(JSON.stringify({ ...DEFAULT_PATCH, url: 'https://evil.test', __proto__: { bad: true } }));
    expect(clean).not.toHaveProperty('url');
    expect(Object.hasOwn(clean, '__proto__')).toBe(false);
  });
  it('半音、音名和采样移调基准一致', () => {
    expect(midiFrequency(69)).toBe(440);
    expect(midiFrequency(81)).toBe(880);
    expect(noteName(60)).toBe('C4');
    expect(noteName(61)).toBe('C♯4');
    expect(pitchRatio(72, 60, 0, 0)).toBe(2);
    expect(pitchRatio(60, 60, 12, 0)).toBe(2);
    expect(pitchRatio(60, 60, 0, 100)).toBeCloseTo(2 ** (1 / 12));
  });
  it('尾音按实际开启的效果计算，延迟反馈有界，串联尾音相加', () => {
    expect(effectTail(DEFAULT_PATCH.effects)).toBe(0);
    const fx = DEFAULT_PATCH.effects.map(e => ({ ...e, enabled: true }));
    expect(effectTail(fx)).toBeGreaterThan(1);
    expect(effectTail(fx)).toBeLessThan(10);
  });
  it('一次滑块手势只产生一步撤销；取消恢复，重做与新分支正确', () => {
    let h = newHistory(DEFAULT_PATCH);
    h = historyReducer(h, { type: 'begin' });
    for (let i = 1; i <= 10; i++) h = historyReducer(h, { type: 'set', patch: { ...h.present, tune: i } });
    h = historyReducer(h, { type: 'end' });
    expect(h.past).toHaveLength(1);
    h = historyReducer(h, { type: 'undo' }); expect(h.present.tune).toBe(0);
    h = historyReducer(h, { type: 'redo' }); expect(h.present.tune).toBe(10);
    h = historyReducer(h, { type: 'begin' });
    h = historyReducer(h, { type: 'set', patch: { ...h.present, tune: 5 } });
    h = historyReducer(h, { type: 'cancel' }); expect(h.present.tune).toBe(10);
    h = historyReducer(h, { type: 'undo' });
    h = historyReducer(h, { type: 'set', patch: { ...h.present, tune: -2 } });
    expect(h.future).toHaveLength(0);
  });
  it('无变化不记历史，参数撤销有界', () => {
    let h = newHistory(DEFAULT_PATCH);
    expect(historyReducer(h, { type: 'set', patch: { ...DEFAULT_PATCH } }).past).toHaveLength(0);
    for (let i = 0; i < 100; i++) h = historyReducer(h, { type: 'set', patch: { ...h.present, fine: i } });
    expect(h.past.length).toBeLessThanOrEqual(50);
  });
});

describe('琴键与MIDI输入', () => {
  it('电脑物理键映射及八度调整正确，不处理浏览器组合键／连发／输入框', () => {
    expect(keyboardNote({ code: 'KeyA' }, 60)).toBe(60);
    expect(keyboardNote({ code: 'KeyW' }, 60)).toBe(61);
    expect(keyboardNote({ code: 'KeyK' }, 48)).toBe(60);
    expect(keyboardNote({ code: 'KeyA', ctrlKey: true }, 60)).toBeNull();
    expect(keyboardNote({ code: 'KeyA', repeat: true }, 60)).toBeNull();
    expect(isTypingTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isTypingTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
  });
  it('MIDI各通道note-on／off、零力度off、all-notes-off均正确', () => {
    expect(midiMessage([0x92, 60, 100])).toEqual({ kind: 'on', channel: 2, note: 60, velocity: 100 / 127 });
    expect(midiMessage([0x92, 60, 0])).toEqual({ kind: 'off', channel: 2, note: 60 });
    expect(midiMessage([0x82, 60, 64])).toEqual({ kind: 'off', channel: 2, note: 60 });
    expect(midiMessage([0xb2, 123, 0])).toEqual({ kind: 'stop', channel: 2 });
    expect(midiMessage([0xb2, 120, 0])).toEqual({ kind: 'stop', channel: 2 });
    for (const data of [[], [0x90, 60], [0x90, 200, 100], [0xc0, 60, 100], [0xf0, 1, 2]]) expect(midiMessage(data)).toBeNull();
  });
});

describe('成品PCM与WAV', () => {
  it('无损保留静音；只降低超标峰值，不把微小尾噪放大', () => {
    const data = [new Float32Array([0, 2, -2, .2])];
    const fixed = finishPcm(data);
    expect(peakOf(fixed)).toBeCloseTo(.95);
    expect(data[0][1]).toBe(2);
    expect(finishPcm([new Float32Array([0, .1])])[0][1]).toBeCloseTo(.1);
    expect(peakOf(finishPcm([new Float32Array(4)]))).toBe(0);
    expect(() => finishPcm([new Float32Array([NaN])])).toThrow();
  });
  it('PCM16 WAV头、交错声道、采样率、长度与负满幅正确', () => {
    const wav = encodeWav([new Float32Array([1, -1]), new Float32Array([.5, -.5])], 44100);
    const v = new DataView(wav);
    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe('RIFF');
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(44100);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(8);
    expect(v.getInt16(44, true)).toBe(32767);
    expect(v.getInt16(46, true)).toBe(16384);
    expect(v.getInt16(48, true)).toBe(-32768);
  });
});
