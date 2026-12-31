import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PATCH, type Patch } from '@/workshop/model';
import { buildCombinationWav, renderCombination, type CollectionInput } from '@/workshop/combination';
import { CombinationRenderCache, combinationAudioKey } from '@/workshop/combinationCache';
const h = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock('@shared/workshop/render', async original => ({ ...await original<typeof import('@shared/workshop/render')>(), renderPatch: h.render }));
class TestBuffer {
  readonly length: number; readonly numberOfChannels: number; readonly sampleRate: number; private channels: Float32Array[];
  constructor(options: AudioBufferOptions) { this.length = options.length; this.numberOfChannels = options.numberOfChannels ?? 1; this.sampleRate = options.sampleRate; this.channels = Array.from({ length: this.numberOfChannels }, () => new Float32Array(this.length)); }
  get duration() { return this.length / this.sampleRate; }
  getChannelData(channel: number) { return this.channels[channel]; }
  copyToChannel(values: Float32Array, channel: number) { this.channels[channel].set(values); }
}
function audio(values = [.1, -.2, 0]) { const value = new AudioBuffer({ length: values.length, numberOfChannels: 1, sampleRate: 44100 }); value.copyToChannel(new Float32Array(values), 0); return value; }
const input = (id = 'a'): CollectionInput => ({ id, patch: structuredClone(DEFAULT_PATCH), sample: null, asset: null, note: 60, gain: 1, included: true });
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; };
const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
beforeEach(() => { vi.stubGlobal('AudioBuffer', TestBuffer); h.render.mockReset().mockImplementation(async () => audio()); });
afterEach(() => vi.unstubAllGlobals());

describe('最近一次混音在预检／试听／导出之间复用', () => {
  it('相同快照三次消费只逐条渲染一次，导出仍生成最新名称和署名', async () => {
    const cache = new CombinationRenderCache(), a = input('a'), b = input('b');
    const checked = await renderCombination([a, b], { cache }); const preview = await renderCombination([a, b], { cache });
    expect(preview.buffer).toBe(checked.buffer);
    const renamed = [a, { ...b, patch: { ...b.patch, name: '新名称' } }];
    const exported = await buildCombinationWav(renamed, { cache, name: '新组合' });
    expect(exported.buffer).toBe(checked.buffer); expect(h.render).toHaveBeenCalledTimes(2); expect(exported.filename).toBe('新组合.wav');
    expect(await exported.blob.text()).toContain('新名称-C4.wav');
  });
  it('名称和未参与条目不使混音失效，音高／音量／位置／效果／来源和旁路均隔离', async () => {
    const a = input(), ignored = { ...input('ignored'), included: false }, base = combinationAudioKey([a, ignored]);
    expect(combinationAudioKey([{ ...a, patch: { ...a.patch, name: '改名' } }])).toBe(base);
    for (const changed of [{ ...a, note: 64 }, { ...a, gain: .5 }, { ...a, patch: { ...a.patch, offset: .5 } }, { ...a, patch: { ...a.patch, pan: -.5 } }, { ...a, patch: { ...a.patch, effects: a.patch.effects.map((effect, i) => i ? effect : { ...effect, enabled: true }) } }, { ...a, sample: audio() }]) expect(combinationAudioKey([changed])).not.toBe(base);
    expect(combinationAudioKey([a], true)).not.toBe(base);
    const source = audio(); expect(combinationAudioKey([{ ...a, sample: source }])).not.toBe(combinationAudioKey([{ ...a, sample: audio() }]));
    const cache = new CombinationRenderCache(); await renderCombination([a], { cache }); await renderCombination([a], { cache, bypass: true }); await renderCombination([a], { cache }); expect(h.render).toHaveBeenCalledTimes(3);
  });
  it('同时请求合并在途工作，取消一方不误停另一方，进度也能接续', async () => {
    const gate = deferred<AudioBuffer>(); h.render.mockImplementationOnce(() => gate.promise);
    const cache = new CombinationRenderCache(), cancel = new AbortController(), firstProgress = vi.fn(), secondProgress = vi.fn();
    const first = renderCombination([input()], { cache, signal: cancel.signal, progress: firstProgress });
    const second = renderCombination([input()], { cache, progress: secondProgress }); const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await tick(); cancel.abort(); await rejected; gate.resolve(audio()); await second;
    expect(h.render).toHaveBeenCalledTimes(1); expect(firstProgress).toHaveBeenCalled(); expect(secondProgress).toHaveBeenLastCalledWith(expect.any(String), 1, 1);
  });
  it('全部取消、清理与失败不会毒化缓存，迟到旧结果不覆盖新结果', async () => {
    const gate = deferred<AudioBuffer>(); h.render.mockImplementationOnce(() => gate.promise);
    const cache = new CombinationRenderCache(), cancel = new AbortController(); const old = renderCombination([input()], { cache, signal: cancel.signal });
    const rejected = expect(old).rejects.toMatchObject({ name: 'AbortError' }); await tick(); cancel.abort(); await rejected;
    const fresh = await renderCombination([input()], { cache }); gate.resolve(audio([.8])); await tick(); expect((await renderCombination([input()], { cache })).buffer).toBe(fresh.buffer);
    cache.clear(); h.render.mockRejectedValueOnce(new Error('failed')); await expect(renderCombination([input()], { cache })).rejects.toThrow('failed');
    await renderCombination([input()], { cache }); expect(h.render).toHaveBeenCalledTimes(4);
  });
  it('旧快照导出继续完成，但较晚的新快照才有资格留在缓存中', async () => {
    const gate = deferred<AudioBuffer>(); h.render.mockImplementationOnce(() => gate.promise);
    const cache = new CombinationRenderCache(), a = input(), newer = { ...a, note: 72 };
    const old = renderCombination([a], { cache }); await tick(); const fresh = await renderCombination([newer], { cache });
    gate.resolve(audio([.8])); await old; expect((await renderCombination([newer], { cache })).buffer).toBe(fresh.buffer); expect(h.render).toHaveBeenCalledTimes(2);
  });
  it('只保留最近一份且受字节预算约束，缓存命中也不能绕过原输入限制', async () => {
    const cache = new CombinationRenderCache(4); await renderCombination([input()], { cache }); await renderCombination([input()], { cache }); expect(h.render).toHaveBeenCalledTimes(2);
    const normal = new CombinationRenderCache(); await renderCombination([input()], { cache: normal });
    await expect(renderCombination(Array.from({ length: 17 }, (_, i) => input(String(i))), { cache: normal })).rejects.toThrow('16');
    await expect(renderCombination([{ ...input(), gain: 3 }], { cache: normal })).rejects.toThrow();
    await expect(renderCombination([{ ...input(), patch: { ...DEFAULT_PATCH, pan: 5 } as Patch }], { cache: normal })).rejects.toThrow();
    const signal = AbortSignal.abort(); await expect(renderCombination([input()], { cache: normal, signal })).rejects.toThrow();
  });
  it('过载衰减只做一次，缓存导出的PCM保持原混音比例', async () => {
    h.render.mockImplementation(async () => audio([.8, -.4])); const cache = new CombinationRenderCache();
    const result = await renderCombination([input('a'), input('b')], { cache }); const exported = await buildCombinationWav([input('a'), input('b')], { cache });
    expect(result.rawPeak).toBeCloseTo(1.6); expect(result.peak).toBeCloseTo(.95); expect(exported.buffer).toBe(result.buffer); expect(exported.attenuation).toBe(result.attenuation); expect(exported.buffer.getChannelData(0)[1]).toBeCloseTo(-.475); expect(h.render).toHaveBeenCalledTimes(2);
  });
});
