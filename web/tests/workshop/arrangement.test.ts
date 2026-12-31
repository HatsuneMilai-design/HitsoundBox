import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import { DEFAULT_PATCH, MAX_TRACK_OFFSET, parseRecipe, type Patch } from '@/workshop/model';
import { panStereoPcm, peakOf } from '@/workshop/pcm';
import { buildCombinationWav, buildCombinationZip, buildTrackWav, MAX_COMBINATION_SECONDS, renderCombination, type CollectionInput } from '@/workshop/combination';
import { createTrack, duplicateTrack, MAX_WORKSPACE_DECODED_BYTES, validateTrackAddition, workspaceDraft, workspaceReducer, type RuntimeTrack, type WorkspaceState } from '@/workshop/workspace';
import { parseWorkspaceDraft } from '@/workshop/storage';
import { readWavMetadata } from '@/workshop/wavMetadata';

const { render } = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock('@shared/workshop/render', async importOriginal => ({ ...await importOriginal<typeof import('@shared/workshop/render')>(), renderPatch: render }));
class FakeAudioBuffer {
  readonly numberOfChannels: number; readonly length: number; readonly sampleRate: number; private channels: Float32Array[];
  constructor(options: AudioBufferOptions) { this.numberOfChannels = options.numberOfChannels ?? 1; this.length = options.length; this.sampleRate = options.sampleRate; this.channels = Array.from({ length: this.numberOfChannels }, () => new Float32Array(this.length)); }
  get duration() { return this.length / this.sampleRate; }
  getChannelData(ch: number) { return this.channels[ch]; }
  copyToChannel(data: Float32Array, ch: number) { this.channels[ch].set(data); }
}
function audio(channels: number[][]): AudioBuffer {
  const buffer = new AudioBuffer({ numberOfChannels: channels.length, length: channels[0].length, sampleRate: 44100 });
  channels.forEach((channel, ch) => buffer.copyToChannel(new Float32Array(channel), ch)); return buffer;
}
function input(name: string, changes: Partial<Patch> = {}): CollectionInput { return { id: name, patch: { ...structuredClone(DEFAULT_PATCH), name, ...changes }, sample: null, asset: null, note: 60, gain: 1, included: true }; }
const pcm = (buffer: AudioBuffer, ch = 0) => [...buffer.getChannelData(ch)];
const start = (track: RuntimeTrack): WorkspaceState => ({ version: 2, name: '组合', activeId: track.id, tracks: [track] });
const blobOfSize = (size: number): Blob => Object.defineProperty(new Blob(), 'size', { value: size });
beforeEach(() => { vi.stubGlobal('AudioBuffer', FakeAudioBuffer); render.mockReset(); });
afterEach(() => vi.unstubAllGlobals());

describe('声像、起始位置与完整组合', () => {
  it('旧配方不添加默认字段，新声像与起始位置完整往返并拒绝越界或错误类型', () => {
    const old = parseRecipe(JSON.stringify(DEFAULT_PATCH)); expect(old).not.toHaveProperty('offset'); expect(old).not.toHaveProperty('pan');
    for (const offset of [0, .013, MAX_TRACK_OFFSET]) for (const pan of [-1, -.5, 0, .5, 1]) {
      const patch = { ...DEFAULT_PATCH, offset, pan }; expect(parseRecipe(JSON.stringify(patch))).toEqual(patch);
    }
    for (const changes of [{ offset: -.001 }, { offset: 10.01 }, { offset: '1' }, { offset: null }, { pan: -1.01 }, { pan: 1.01 }, { pan: null }, { pan: '0' }]) expect(() => parseRecipe(JSON.stringify({ ...DEFAULT_PATCH, ...changes }))).toThrow();
  });
  it('声像中心逐样本保留原立体声，端点叠到对应声道且另一声道严格静音，不修改源PCM', () => {
    const source = [new Float32Array([.1, -.2, .4]), new Float32Array([.3, .1, -.2])];
    const center = panStereoPcm(source, 0); expect([...center[0]]).toEqual([...source[0]]); expect([...center[1]]).toEqual([...source[1]]);
    const left = panStereoPcm(source, -1), right = panStereoPcm(source, 1);
    for (let frame = 0; frame < 3; frame++) { expect(left[0][frame]).toBeCloseTo(source[0][frame] + source[1][frame], 7); expect(right[1][frame]).toBeCloseTo(left[0][frame], 7); }
    expect([...left[1]].every(value => value === 0)).toBe(true); expect([...right[0]].every(value => value === 0)).toBe(true);
    expect(source[0][0]).toBeCloseTo(.1); expect(source[1][0]).toBeCloseTo(.3);
    for (const pan of [-1.1, 1.1, NaN]) expect(() => panStereoPcm(source, pan)).toThrow();
  });
  it('单侧信号跨声像保持等功率分配，左右不交换或丢失，使用处理后的真实立体声', () => {
    const source = [new Float32Array([.4, 0]), new Float32Array([0, .2])];
    const right = panStereoPcm(source, .5), left = panStereoPcm(source, -.5);
    expect(right[0][0]).toBeCloseTo(.4 / Math.SQRT2, 7); expect(right[1][0]).toBeCloseTo(.4 / Math.SQRT2, 7);
    expect(right[0][0] ** 2 + right[1][0] ** 2).toBeCloseTo(.16, 7);
    expect(left[0][1]).toBeCloseTo(.2 / Math.SQRT2, 7); expect(left[1][1]).toBeCloseTo(.2 / Math.SQRT2, 7);
    expect(left[0][0]).toBeCloseTo(.4, 7); expect(right[1][1]).toBeCloseTo(.2, 7); expect(peakOf(source)).toBeCloseTo(.4);
  });
  it('组合起始位置按采样帧对齐，输出包含最晚一组的完整尾音，声道与相对音量保留', async () => {
    render.mockImplementation(async (patch: Patch) => patch.name === 'A' ? audio([[.1, .2, .3], [0, 0, 0]]) : audio([[0, 0], [.4, .1]]));
    const a = input('A', { offset: 1 / 44100 }), b = input('B', { offset: 4 / 44100 });
    const result = await renderCombination([a, b]);
    expect(result.buffer.length).toBe(6); expect(pcm(result.buffer).map(value => +value.toFixed(4))).toEqual([0, .1, .2, .3, 0, 0]);
    expect(pcm(result.buffer, 1).map(value => +value.toFixed(4))).toEqual([0, 0, 0, 0, .4, .1]);
    expect(result.rawPeak).toBeCloseTo(.4); expect(result.attenuation).toBe(1); expect(MAX_COMBINATION_SECONDS).toBe(56);
    const fractional = await renderCombination([input('A', { offset: 1.6 / 44100 })]); expect(fractional.buffer.length).toBe(5);
    expect(pcm(fractional.buffer)[0]).toBe(0); expect(pcm(fractional.buffer)[1]).toBe(0); expect(pcm(fractional.buffer)[2]).toBeCloseTo(.1);
  });
  it('单项和ZIP音频从自己的0开始，混音才添加起始空白，三个导出均携带声像和位置说明', async () => {
    render.mockImplementation(async () => audio([[.1, -.1, 0], [0, 0, 0]]));
    const sound = input('placed', { offset: .01, pan: -1 });
    const single = await buildTrackWav(sound), zip = await buildCombinationZip([sound]), mixed = await buildCombinationWav([sound]);
    expect(single.buffer.length).toBe(3); expect(pcm(single.buffer)[0]).toBeCloseTo(.1); expect(mixed.buffer.length).toBe(444);
    const files = unzipSync(new Uint8Array(await zip.blob.arrayBuffer())); expect(readWavMetadata(files['placed-C4.wav']).frames).toBe(3);
    for (const blob of [single.blob, mixed.blob]) { const metadata = new TextDecoder().decode(await blob.arrayBuffer()); expect(metadata).toContain('stereo pan -1'); expect(metadata).toContain('combination start offset 0.01 s'); }
    expect(new TextDecoder().decode(files['SOURCES.txt'])).toContain('individual export starts at zero');
  });
  it('加入起始位置后过载只在最终总线衰减一次，旁路参数沿每组同一路径传入', async () => {
    render.mockImplementation(async () => audio([[.6, -.6]]));
    const sounds = [input('A', { offset: 2 / 44100 }), input('B', { offset: 2 / 44100 })];
    const result = await renderCombination(sounds, { bypass: true });
    expect(result.rawPeak).toBeCloseTo(1.2); expect(result.attenuation).toBeCloseTo(.95 / 1.2); expect(result.peak).toBeCloseTo(.95);
    expect(pcm(result.buffer)[0]).toBe(0); expect(pcm(result.buffer)[1]).toBe(0); expect(pcm(result.buffer)[2]).toBeCloseTo(.95);
    expect(render.mock.calls.every(args => args[3] === true)).toBe(true);
  });
});

describe('复制音效的独立历史与共享素材预算', () => {
  it('复制保留全部调音、位置、音高与勾选，参数深拷贝，历史清空且源音频按引用共享', () => {
    let state = start(createTrack({ ...DEFAULT_PATCH, gain: .4, pan: -.5, offset: 1.5 }, 'a'));
    state = workspaceReducer(state, { type: 'edit', action: { type: 'set', patch: { ...state.tracks[0].history.present, tune: 7 } } });
    const source = { ...state.tracks[0], note: 72, included: false, sample: { name: 'raw.wav', blob: new Blob(['wave']) }, buffer: audio([[.1]]) };
    const copy = duplicateTrack(source, 'copy');
    expect(copy).toMatchObject({ id: 'copy', note: 72, included: false, history: { past: [], future: [], gesture: null, present: { gain: .4, pan: -.5, offset: 1.5, tune: 7, name: '未命名音效 副本' } } });
    expect(copy.sample).toBe(source.sample); expect(copy.buffer).toBe(source.buffer);
    expect(copy.history.present.layers).not.toBe(source.history.present.layers); expect(copy.history.present.effects).not.toBe(source.history.present.effects);
    expect(copy.history.present).not.toBe(source.history.present); expect(source.history.past).toHaveLength(1);
    expect(() => duplicateTrack(source, source.id)).toThrow(); expect(() => duplicateTrack(source, '')).toThrow();
  });
  it('复制插在原组之后并成为当前组，结束旧手势；撤销复制组的调音不修改原组', () => {
    let state = workspaceReducer(start(createTrack(DEFAULT_PATCH, 'a')), { type: 'add', track: createTrack(DEFAULT_PATCH, 'b') });
    state = workspaceReducer(state, { type: 'edit', id: 'a', action: { type: 'begin' } });
    state = workspaceReducer(state, { type: 'edit', id: 'a', action: { type: 'set', patch: { ...state.tracks[0].history.present, offset: .5, pan: .25 } } });
    const copy = duplicateTrack(state.tracks[0], 'copy'); state = workspaceReducer(state, { type: 'add', track: copy, afterId: 'a' });
    expect(state.tracks.map(track => track.id)).toEqual(['a', 'copy', 'b']); expect(state.activeId).toBe('copy'); expect(state.tracks[0].history.gesture).toBeNull();
    state = workspaceReducer(state, { type: 'edit', action: { type: 'set', patch: { ...copy.history.present, pan: -1 } } });
    state = workspaceReducer(state, { type: 'edit', action: { type: 'undo' } });
    expect(state.tracks[0].history.present.pan).toBe(.25); expect(state.tracks[1].history.present.pan).toBe(.25);
    expect(workspaceReducer(state, { type: 'add', track: createTrack(DEFAULT_PATCH, 'missing'), afterId: 'not-found' })).toBe(state);
  });
  it('共享Blob和解码音频只计算一次，独立新音频仍受128MiB限制，草稿往返也保留共享引用', () => {
    const original = { ...createTrack(DEFAULT_PATCH, 'a'), sample: { name: 'raw.wav', blob: blobOfSize(20 * 1024 * 1024) }, buffer: { length: MAX_WORKSPACE_DECODED_BYTES / 4, numberOfChannels: 1 } as AudioBuffer };
    let state = start(original); const copy = duplicateTrack(original, 'copy'); expect(() => validateTrackAddition(state, copy)).not.toThrow();
    state = workspaceReducer(state, { type: 'add', track: copy, afterId: 'a' }); expect(state.tracks).toHaveLength(2);
    expect(() => validateTrackAddition(state, { ...createTrack(DEFAULT_PATCH, 'extra'), buffer: { length: 1, numberOfChannels: 1 } as AudioBuffer })).toThrow('解码');
    for (let index = 2; index < 8; index++) state = workspaceReducer(state, { type: 'add', track: duplicateTrack(original, `copy-${index}`) });
    expect(state.tracks).toHaveLength(8); const draft = parseWorkspaceDraft(workspaceDraft(state));
    expect(draft.tracks).toHaveLength(8); expect(draft.tracks.every(track => track.sample?.blob === original.sample.blob)).toBe(true);
    const independent = { ...workspaceDraft(state), tracks: workspaceDraft(state).tracks.map(track => ({ ...track, sample: { name: 'independent.wav', blob: blobOfSize(20 * 1024 * 1024) } })) };
    expect(() => parseWorkspaceDraft(independent)).toThrow('128 MiB');
  });
  it('复制名字安全保留副本后缀且最多80字符，16组限制仍然有效', () => {
    const source = createTrack({ ...DEFAULT_PATCH, name: `bad/\\:*?"<>|${'长'.repeat(65)}` }, 'a');
    const copy = duplicateTrack(source, 'copy'); expect(copy.history.present.name).toHaveLength(80); expect(copy.history.present.name.endsWith(' 副本')).toBe(true); expect(copy.history.present.name).not.toMatch(/[<>:"/\\|?*]/);
    let state = start(source);
    for (let index = 1; index < 16; index++) state = workspaceReducer(state, { type: 'add', track: duplicateTrack(source, `copy-${index}`), afterId: 'a' });
    const extra = duplicateTrack(source, 'extra'); expect(() => validateTrackAddition(state, extra)).toThrow('16'); expect(workspaceReducer(state, { type: 'add', track: extra, afterId: 'a' })).toBe(state);
  });
});
