import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import { DEFAULT_PATCH, type Patch } from '@/workshop/model';
import { encodeWav } from '@/workshop/pcm';
import { readWavMetadata } from '@/workshop/wavMetadata';
import { buildCombinationWav, buildCombinationZip, buildTrackWav, decodedCollectionBytes, gainAudio, MAX_COMBINATION_DECODED_BYTES, MAX_COMBINATION_SECONDS, renderCombination, renderTrack, uniqueTrackFilenames, type CollectionInput } from '@/workshop/combination';

const { render } = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock('@shared/workshop/render', async importOriginal => ({ ...await importOriginal<typeof import('@shared/workshop/render')>(), renderPatch: render }));
class FakeAudioBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  private channels: Float32Array[];
  constructor(options: AudioBufferOptions) {
    this.numberOfChannels = options.numberOfChannels ?? 1; this.length = options.length; this.sampleRate = options.sampleRate;
    this.channels = Array.from({ length: this.numberOfChannels }, () => new Float32Array(this.length));
  }
  get duration() { return this.length / this.sampleRate; }
  getChannelData(ch: number) { return this.channels[ch]; }
  copyToChannel(data: Float32Array, ch: number) { this.channels[ch].set(data); }
}
function audio(channels: number[][]): AudioBuffer {
  const buffer = new AudioBuffer({ numberOfChannels: channels.length, length: channels[0].length, sampleRate: 44100 });
  channels.forEach((channel, ch) => buffer.copyToChannel(new Float32Array(channel), ch)); return buffer;
}
function input(name = 'Sound', gain = 1, included = true): CollectionInput {
  return { id: name, patch: { ...structuredClone(DEFAULT_PATCH), name }, sample: null, asset: null, note: 60, gain, included };
}
const pcm = (buffer: AudioBuffer, ch = 0) => [...buffer.getChannelData(ch)];
const text = async (blob: Blob) => new TextDecoder().decode(await blob.arrayBuffer());
beforeEach(() => { vi.stubGlobal('AudioBuffer', FakeAudioBuffer); render.mockReset(); });
afterEach(() => vi.unstubAllGlobals());

describe('多音效独立音量与输出', () => {
  it('音量在线性振幅上独立相乘，0保持静音，小音量不向上归一化，也不修改源缓存', () => {
    const source = audio([[.2, -.4, 0], [.1, .3, -.2]]);
    expect(pcm(gainAudio(source, 0))).toEqual([0, -0, 0]);
    const quiet = gainAudio(source, .25);
    expect(pcm(quiet)[0]).toBeCloseTo(.05, 7); expect(pcm(quiet)[1]).toBeCloseTo(-.1, 7);
    expect(pcm(quiet, 1)[1]).toBeCloseTo(.075, 7); expect(pcm(source)[1]).toBeCloseTo(-.4, 7);
    expect(pcm(gainAudio(audio([[.8]]), 2))[0]).toBeCloseTo(1.6, 6);
    for (const invalid of [-.1, 2.01, NaN, Infinity]) expect(() => gainAudio(source, invalid)).toThrow('0% 至 200%');
  });
  it('组合从0对齐，加到最长完整尾音，只包含勾选音效并保留单独音量', async () => {
    const buffers = new Map([['first', audio([[.1, .2]])], ['second', audio([[.4, -.2, .1, .2], [.2, .4, 0, -.2]])]]);
    render.mockImplementation(async (patch: Patch) => buffers.get(patch.name));
    const result = await renderCombination([input('first', .5), input('second', .25), input('ignored', 2, false)]);
    expect(result.buffer.length).toBe(4); expect(result.buffer.numberOfChannels).toBe(2); expect(result.attenuation).toBe(1);
    expect(pcm(result.buffer)[0]).toBeCloseTo(.15, 7); expect(pcm(result.buffer)[1]).toBeCloseTo(.05, 7);
    expect(pcm(result.buffer)[2]).toBeCloseTo(.025, 7); expect(pcm(result.buffer)[3]).toBeCloseTo(.05, 7);
    expect(pcm(result.buffer, 1)[0]).toBeCloseTo(.1, 7); expect(pcm(result.buffer, 1)[1]).toBeCloseTo(.2, 7);
    expect(pcm(result.buffer, 1)[3]).toBeCloseTo(-.05, 7); expect(render).toHaveBeenCalledTimes(2);
  });
  it('所有音效合完后统一衰减，轨道增益不会各自限峰而改变混音比例', async () => {
    render.mockImplementation(async (patch: Patch) => patch.name === 'loud' ? audio([[.9, .45, 0]]) : audio([[.3, 0, .3]]));
    const result = await renderCombination([input('loud', 2), input('quiet')]);
    expect(result.attenuation).toBeCloseTo(.95 / 2.1, 6); expect(result.peak).toBeCloseTo(.95, 6); expect(result.rawPeak).toBeCloseTo(2.1, 6);
    expect(pcm(result.buffer)[1]).toBeCloseTo(.9 * .95 / 2.1, 6);
    expect(pcm(result.buffer)[2]).toBeCloseTo(.3 * .95 / 2.1, 6);
  });
  it('单项导出含自己的音量，仅超限时衰减，静音导出的PCM仍全零', async () => {
    render.mockImplementation(async () => audio([[.8, -.4, 0]]));
    const zero = await buildTrackWav(input('zero', 0));
    expect(zero.peak).toBe(0); expect(zero.attenuation).toBe(1); expect(pcm(zero.buffer).every(value => value === 0)).toBe(true);
    const quiet = await buildTrackWav(input('quiet', .25)); expect(quiet.peak).toBeCloseTo(.2); expect(quiet.attenuation).toBe(1);
    const loud = await buildTrackWav(input('loud', 2)); expect(loud.peak).toBeCloseTo(.95); expect(loud.attenuation).toBeCloseTo(.95 / 1.6);
    expect(readWavMetadata(new Uint8Array(await quiet.blob.arrayBuffer()))).toMatchObject({ frames: 3, channels: 1, sampleRate: 44100, bits: 16 });
  });
  it('异步渲染开始前固定全部参数、音量、来源及文件名，后续编辑不泄漏到本次输出', async () => {
    const first = input('first', .5), second = input('second', .25);
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    render.mockImplementationOnce(async () => { await gate; return audio([[.2]]); }).mockImplementationOnce(async () => audio([[.4]]));
    const pending = buildCombinationZip([first, second]);
    second.patch.name = 'changed'; second.patch.tune = 12; second.gain = 0; second.included = false;
    release(); const result = await pending, entries = unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
    expect(Object.keys(entries)).toEqual(['first-C4.wav', 'second-C4.wav', 'SOURCES.txt']);
    expect(render.mock.calls[1][0]).toMatchObject({ name: 'second', tune: 0 });
    expect(new TextDecoder().decode(entries['SOURCES.txt'])).toContain('25%');
  });
  it('无选中、超过16组、超过128MiB解码预算或完整尾音越界会明确拒绝，不截尾', async () => {
    await expect(renderCombination([input('excluded', 1, false)])).rejects.toThrow('至少勾选');
    await expect(renderCombination(Array.from({ length: 17 }, (_, i) => input(String(i))))).rejects.toThrow('16');
    const tooLarge = input(); tooLarge.sample = { length: MAX_COMBINATION_DECODED_BYTES / 4 + 1, numberOfChannels: 1 } as AudioBuffer;
    await expect(renderTrack(tooLarge)).rejects.toThrow('128 MiB');
    const source = audio([[.1]]), a = { ...input(), sample: source }, b = { ...input('same-source'), sample: source };
    expect(decodedCollectionBytes([a, b])).toBe(4);
    render.mockResolvedValue(new AudioBuffer({ numberOfChannels: 1, length: MAX_COMBINATION_SECONDS * 44100 + 1, sampleRate: 44100 }));
    await expect(renderCombination([input()])).rejects.toThrow('不能超过 56 秒');
    expect(render).toHaveBeenCalledTimes(1);
  });
  it('取消在昂贵阶段之间生效，预先取消不渲染；中途失败不会返回部分组合包', async () => {
    const before = new AbortController(); before.abort();
    await expect(buildCombinationZip([input()], { signal: before.signal })).rejects.toThrow(); expect(render).not.toHaveBeenCalled();
    const during = new AbortController(); render.mockImplementation(async () => { during.abort(); return audio([[.1]]); });
    await expect(buildCombinationZip([input('first'), input('second')], { signal: during.signal })).rejects.toThrow(); expect(render).toHaveBeenCalledTimes(1);
    render.mockReset().mockResolvedValueOnce(audio([[.1]])).mockRejectedValueOnce(new Error('second failed'));
    await expect(buildCombinationZip([input('first'), input('second')])).rejects.toThrow('second failed');
  });
});

describe('多音效文件名、来源与许可保留', () => {
  it('文件名安全且大小写不敏感去重，已有(2)后缀也不互相覆盖', () => {
    const names = ['Clap', 'clap', 'CLAP', '../Clap', 'Clap-C4 (2)'].map(name => input(name));
    names[4].patch.target = 'clap-C4 (2).wav';
    expect(uniqueTrackFilenames(names)).toEqual(['Clap-C4.wav', 'clap-C4 (2).wav', 'CLAP-C4 (3).wav', '.._Clap-C4.wav', 'clap-C4 (2) (2).wav']);
  });
  it('组合包逐个WAV保留音量与原有全部INFO字段，SOURCES.txt准确列出每个来源和修改说明', async () => {
    const first = input('same', .5), second = input('SAME', .25), ignored = input('ignored', 1, false);
    first.patch.mode = second.patch.mode = 'sample';
    first.asset = { name: 'original.wav', blob: new Blob([encodeWav([new Float32Array([.1])], 44100, { IART: 'Original artist', ICOP: 'Custom permission', ICMT: 'Original comment', INAM: 'Original title' } as Record<string, string>)]) };
    second.asset = { name: '38-Snare.wav', blob: new Blob([encodeWav([new Float32Array([.1])], 44100)]), origin: { kind: 'drum', packId: 'black-pearl', file: '38-Snare.wav' } };
    render.mockImplementation(async () => audio([[.4, -.2]]));
    const result = await buildCombinationZip([first, second, ignored], { name: 'Mix.zip' }), files = unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
    expect(result.filename).toBe('Mix.zip'); expect(Object.keys(files)).toEqual(['same-C4.wav', 'SAME-C4 (2).wav', 'SOURCES.txt']);
    const firstText = new TextDecoder().decode(files['same-C4.wav']), secondText = new TextDecoder().decode(files['SAME-C4 (2).wav']), sources = new TextDecoder().decode(files['SOURCES.txt']);
    for (const value of ['Original artist', 'Custom permission', 'Original comment', 'INAM', 'Original title', '50%']) { expect(firstText).toContain(value); expect(sources).toContain(value); }
    for (const value of ['Glen MacArthur', 'CC-BY-SA-3.0', '38-Snare.wav', '25%', 'Modified']) { expect(secondText).toContain(value); expect(sources).toContain(value); }
    expect(sources).not.toContain('ignored');
    const value1 = new DataView(files['same-C4.wav'].buffer).getInt16(44, true) / 32767, value2 = new DataView(files['SAME-C4 (2).wav'].buffer).getInt16(44, true) / 32767;
    expect(value1).toBeCloseTo(.2, 4); expect(value2).toBeCloseTo(.1, 4);
  });
  it('混合文件逐来源署名，不把CC0套给整个创作或给未知材料伪造作者与许可', async () => {
    const known = input('Gogodze'), unknown = input('Local'); known.patch.mode = unknown.patch.mode = 'sample';
    known.asset = { name: 'kick.wav', blob: new Blob([encodeWav([new Float32Array([.1])], 44100)]), origin: { kind: 'drum', packId: 'gogodze', file: 'front_mic/ks_vl1_rr1.wav' } };
    unknown.asset = { name: 'local.wav', blob: new Blob([encodeWav([new Float32Array([.1])], 44100, { IART: 'Local artist', ICOP: 'Permission retained' })]) };
    render.mockImplementation(async () => audio([[.1, -.1]]));
    const output = await buildCombinationWav([known, unknown], { name: 'Merged' }), metadata = await text(output.blob);
    expect(output.filename).toBe('Merged.wav');
    for (const value of ['Sound 1: Gogodze-C4.wav', 'Sound 2: Local-C4.wav', 'Karoryfer', 'Original sample: CC0-1.0', 'Local artist', 'Permission retained', 'no new overall license', 'not declared by the workshop']) expect(metadata).toContain(value);
    expect(readWavMetadata(new Uint8Array(await output.blob.arrayBuffer())).frames).toBe(2);
  });
});
