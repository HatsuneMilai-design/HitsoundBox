import { buildStoredZip } from './zip';
import { MAX_TRACK_OFFSET, noteName, parseRecipe, type Patch } from './model';
import { BUILTIN_SOURCES, parseSampleOrigin, sampleWavInfo } from './drumSources';
import { encodeWav, peakOf } from './pcm';
import { channelsOf, renderPatch, SAMPLE_RATE } from './render';
import type { SampleAsset } from './storage';
import type { CombinationRenderCache } from './combinationCache';

export const MAX_COMBINATION_TRACKS = 16;
export const MAX_COMBINATION_DECODED_BYTES = 128 * 1024 * 1024;
// Existing sample rendering allows 45.615s with full effect tails, plus the chosen mix placement.
export const MAX_RENDERED_TRACK_SECONDS = 46;
export const MAX_COMBINATION_SECONDS = MAX_RENDERED_TRACK_SECONDS + MAX_TRACK_OFFSET;
const MAX_INFO_BYTES = 256 * 1024;

export interface CollectionInput {
  id: string;
  patch: Patch;
  sample: AudioBuffer | null;
  asset: SampleAsset | null;
  note: number;
  /** Linear amplitude. Applied after the track's effects and before the shared mix limiter. */
  gain: number;
  included: boolean;
}
export interface RenderOptions {
  signal?: AbortSignal;
  cache?: CombinationRenderCache;
  tracks?: CombinationRenderCache['tracks'];
  bypass?: boolean;
  progress?(label: string, done: number, total: number): void;
}
export interface CombinationOptions extends RenderOptions { name?: string }
export interface RenderedCombination { buffer: AudioBuffer; rawPeak: number; peak: number; attenuation: number }
export interface AudioExport { blob: Blob; filename: string }
export interface TrackExport extends AudioExport, RenderedCombination {}
export interface CombinationExport extends AudioExport, RenderedCombination {}
type WavInfo = Record<string, string>;

const check = (options: RenderOptions) => options.signal?.throwIfAborted();
const gainValue = (gain: number): number => {
  if (!Number.isFinite(gain) || gain < 0 || gain > 2) throw new Error('音效音量需在 0% 至 200% 之间');
  return gain;
};
function safeName(name: string): string {
  return Array.from(name, char => char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char) ? '_' : char).join('').trim().replace(/[. ]+$/, '').slice(0, 80) || '我的音效';
}
export function trackFilename(input: Pick<CollectionInput, 'patch' | 'note'>): string {
  return input.patch.target ?? `${safeName(input.patch.name)}-${noteName(input.note).replace('♯', 's')}.wav`;
}
function outputFilename(name: string | undefined, extension: string): string {
  return `${safeName((name ?? '音效组合').replace(/\.(?:wav|zip)$/i, ''))}.${extension}`;
}
/** Reserve names after adding each suffix, including existing names that already end in (2). */
export function uniqueTrackFilenames(inputs: readonly Pick<CollectionInput, 'patch' | 'note'>[]): string[] {
  const used = new Set<string>();
  return inputs.map(input => {
    const original = trackFilename(input), stem = original.replace(/\.wav$/i, '');
    let filename = original, suffix = 2;
    while (used.has(filename.toLocaleLowerCase('en-US'))) filename = `${stem} (${suffix++}).wav`;
    used.add(filename.toLocaleLowerCase('en-US'));
    return filename;
  });
}
/** Count shared decoded buffers once; a duplicated track does not duplicate its source PCM. */
export function decodedCollectionBytes(inputs: readonly Pick<CollectionInput, 'sample'>[]): number {
  const seen = new Set<AudioBuffer>(); let bytes = 0;
  for (const { sample } of inputs) if (sample && !seen.has(sample)) { seen.add(sample); bytes += sample.length * sample.numberOfChannels * 4; }
  return bytes;
}
function snapshot(inputs: readonly CollectionInput[], options: RenderOptions): CollectionInput[] {
  check(options);
  if (inputs.length > MAX_COMBINATION_TRACKS) throw new Error(`最多可添加 ${MAX_COMBINATION_TRACKS} 组音效`);
  if (decodedCollectionBytes(inputs) > MAX_COMBINATION_DECODED_BYTES) throw new Error('音效组合解码后的素材不能超过 128 MiB，请移除一些素材');
  return inputs.map(input => {
    gainValue(input.gain);
    if (!Number.isInteger(input.note) || input.note < 0 || input.note > 127) throw new Error('音高无效');
    const patch = parseRecipe(JSON.stringify(input.patch)), origin = parseSampleOrigin(input.asset?.origin);
    // Blob and decoded PCM are immutable source references; parameters and provenance are copied now.
    const asset = input.asset ? { name: input.asset.name, blob: input.asset.blob, ...(origin ? { origin } : {}) } : null;
    return { ...input, patch, asset };
  });
}
function validateBuffer(buffer: AudioBuffer): void {
  if (buffer.sampleRate !== SAMPLE_RATE || buffer.numberOfChannels < 1 || buffer.numberOfChannels > 2 || !buffer.length) throw new Error('组合音效需为 44.1 kHz 单声道或双声道');
}
function copyBuffer(channels: readonly Float32Array[], sampleRate: number): AudioBuffer {
  const buffer = new AudioBuffer({ numberOfChannels: channels.length, length: channels[0].length, sampleRate });
  channels.forEach((channel, index) => buffer.copyToChannel(new Float32Array(channel), index));
  return buffer;
}
/** No normalization or clipping here: low levels and exact silence stay low and silent. */
export function gainAudio(buffer: AudioBuffer, gain: number): AudioBuffer {
  gainValue(gain);
  const channels = channelsOf(buffer); peakOf(channels);
  const gained = channels.map(channel => Float32Array.from(channel, value => value * gain));
  peakOf(gained);
  return copyBuffer(gained, buffer.sampleRate);
}
function attenuate(buffer: AudioBuffer): RenderedCombination {
  const channels = channelsOf(buffer), originalPeak = peakOf(channels), attenuation = originalPeak > .95 ? .95 / originalPeak : 1;
  if (attenuation < 1) for (const channel of channels) for (let frame = 0; frame < channel.length; frame++) channel[frame] *= attenuation;
  return { buffer, rawPeak: originalPeak, peak: peakOf(channels), attenuation };
}
async function renderSnapshot(input: CollectionInput, options: RenderOptions): Promise<AudioBuffer> {
  check(options);
  const work = async () => {
    const buffer = await renderPatch(input.patch, input.sample, input.note, options.bypass);
    check(options);
    validateBuffer(buffer);
    peakOf(channelsOf(buffer));
    return buffer;
  };
  const tracks = options.tracks ?? options.cache?.tracks;
  const rendered = tracks && !options.bypass ? await tracks.render(input, options.signal, work) : await work();
  check(options);
  const result = gainAudio(rendered, input.gain);
  check(options);
  return result;
}
/** The result may exceed .95; exports and a combined mix apply their final attenuation once. */
export async function renderTrack(input: CollectionInput, options: RenderOptions = {}): Promise<AudioBuffer> {
  return renderSnapshot(snapshot([input], options)[0], options);
}

/** Preserve every textual RIFF INFO field, including fields the workshop did not author. */
async function originalInfo(asset: SampleAsset | null, options: RenderOptions): Promise<WavInfo> {
  if (!asset) return {};
  check(options);
  const bytes = new Uint8Array(await asset.blob.arrayBuffer()); check(options);
  if (bytes.length < 12) return {};
  const text = (at: number, size: number) => String.fromCharCode(...bytes.subarray(at, at + size));
  if (text(0, 4) !== 'RIFF' || text(8, 4) !== 'WAVE') return {};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), info: WavInfo = {};
  let infoBytes = 0;
  const append = (key: string, value: string) => { if (value) info[key] = info[key] && info[key] !== value ? `${info[key]}\n${value}` : value; };
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true), end = at + 8 + size;
    if (end > bytes.length) throw new Error('原素材 WAV 元数据块损坏，请重新导入');
    if (text(at, 4) === 'LIST' && size >= 4 && text(at + 8, 4) === 'INFO') {
      for (let field = at + 12; field + 8 <= end;) {
        const length = view.getUint32(field + 4, true), fieldEnd = field + 8 + length;
        if (fieldEnd > end) throw new Error('原素材 WAV 署名信息损坏，请重新导入');
        infoBytes += length;
        if (infoBytes > MAX_INFO_BYTES) throw new Error('原素材 WAV 署名信息超过 256 KiB，请整理后重新导入');
        const key = text(field, 4);
        if (/^[A-Z0-9 ]{4}$/.test(key)) append(key, new TextDecoder().decode(bytes.subarray(field + 8, fieldEnd)).replace(/\0+$/, ''));
        field = fieldEnd + length % 2;
      }
    }
    at = end + size % 2;
  }
  return info;
}
function sourceDescription(input: CollectionInput): string {
  if (input.patch.mode === 'synth') return 'Synthesized in osu! Sound Library audio workshop. No imported sample.';
  const origin = input.asset?.origin;
  if (origin?.kind === 'drum') {
    const source = BUILTIN_SOURCES.find(item => item.id === origin.packId)!;
    return `Source: ${source.name} / ${origin.file}; Author: ${source.author}; ${source.website}; Original sample license: ${source.license} ${source.licenseUrl}.`;
  }
  if (origin?.kind === 'library') return `Source: site sound library / ${origin.name}; Library reference: ${origin.key}; Original author and license: not declared by the workshop; preserved embedded metadata applies.`;
  return `Source: imported file / ${input.asset?.name ?? 'unknown'}; Original author and license: not declared by the workshop; preserved embedded metadata applies.`;
}
async function trackInfo(input: CollectionInput, options: RenderOptions): Promise<WavInfo> {
  const info = input.patch.mode === 'sample' ? await originalInfo(input.asset, options) : {};
  const canonical = input.patch.mode === 'sample' ? sampleWavInfo(input.asset?.origin) : undefined;
  for (const [key, value] of Object.entries(canonical ?? {})) if (value) info[key] = info[key] && info[key] !== value ? `${info[key]}\n${value}` : value;
  const modification = `${sourceDescription(input)}\nModified with osu! Sound Library audio workshop: pitch ${noteName(input.note)}, per-sound volume ${Math.round(input.gain * 10000) / 100}%, stereo pan ${input.patch.pan ?? 0}, combination start offset ${input.patch.offset ?? 0} s (individual export starts at zero), trim/envelope/effects from this sound's recipe. Existing source licenses are retained; the workshop does not assign a license to the user's entire creation.`;
  info.ICMT = [info.ICMT, modification].filter(Boolean).join('\n');
  return info;
}
async function exportSnapshot(input: CollectionInput, options: RenderOptions): Promise<TrackExport & { info: WavInfo }> {
  const rendered = attenuate(await renderSnapshot(input, options)); check(options);
  const info = await trackInfo(input, options); check(options);
  const blob = new Blob([encodeWav(channelsOf(rendered.buffer), SAMPLE_RATE, info)], { type: 'audio/wav' }); check(options);
  return { ...rendered, blob, filename: trackFilename(input), info };
}
export async function buildTrackWav(input: CollectionInput, options: RenderOptions = {}): Promise<TrackExport> {
  const fixed = snapshot([input], options)[0];
  options.progress?.('正在生成当前音效', 0, 1);
  const result = await exportSnapshot(fixed, options); check(options);
  options.progress?.('当前音效已生成', 1, 1);
  return result;
}
async function mixSnapshots(inputs: readonly CollectionInput[], options: RenderOptions): Promise<RenderedCombination> {
  if (!inputs.length) throw new Error('请至少勾选一组音效');
  let channels: Float32Array[] = [], frames = 0;
  for (const [index, input] of inputs.entries()) {
    check(options); options.progress?.(`正在合成音效 ${index + 1}/${inputs.length}…`, index, inputs.length);
    const rendered = await renderSnapshot(input, options); check(options);
    const offsetFrames = Math.round((input.patch.offset ?? 0) * SAMPLE_RATE), endFrame = offsetFrames + rendered.length;
    if (rendered.length > MAX_RENDERED_TRACK_SECONDS * SAMPLE_RATE || endFrame > MAX_COMBINATION_SECONDS * SAMPLE_RATE) throw new Error('合成后的完整音效不能超过 56 秒，请缩短素材、起始位置或效果尾音');
    const nextFrames = Math.max(frames, endFrame), count = Math.max(channels.length, rendered.numberOfChannels);
    if (nextFrames !== frames || count !== channels.length) {
      channels = Array.from({ length: count }, (_, ch) => {
        const output = new Float32Array(nextFrames);
        // Mono sources are centered when a stereo contributor is added later.
        if (channels.length) output.set(channels[Math.min(ch, channels.length - 1)]);
        return output;
      });
      frames = nextFrames;
    }
    for (let ch = 0; ch < channels.length; ch++) {
      const source = rendered.getChannelData(Math.min(ch, rendered.numberOfChannels - 1)), output = channels[ch];
      for (let frame = 0; frame < source.length; frame++) output[offsetFrames + frame] += source[frame];
    }
    check(options);
  }
  options.progress?.('音效合成完成', inputs.length, inputs.length);
  check(options);
  return attenuate(copyBuffer(channels, SAMPLE_RATE));
}
export async function renderCombination(inputs: readonly CollectionInput[], options: RenderOptions = {}): Promise<RenderedCombination> {
  const fixed = snapshot(inputs, options).filter(input => input.included);
  return options.cache ? options.cache.render(fixed, options) : mixSnapshots(fixed, options);
}
export async function buildCombinationWav(inputs: readonly CollectionInput[], options: CombinationOptions = {}): Promise<CombinationExport> {
  const fixed = snapshot(inputs, options).filter(input => input.included);
  const rendered = await (options.cache ? options.cache.render(fixed, options) : mixSnapshots(fixed, options));
  const info: WavInfo = {};
  for (const [index, input] of fixed.entries()) {
    const source = await trackInfo(input, options); check(options);
    for (const [key, value] of Object.entries(source)) info[key] = [info[key], `[Sound ${index + 1}: ${trackFilename(input)}]\n${value}`].filter(Boolean).join('\n\n');
  }
  info.ICMT += '\n\nCombined at each sound\'s declared start offset. Shared output attenuation only when peak exceeds 0.95; original relative sound volumes retained. All contributor licenses above concern their respective source material; no new overall license is assigned by the workshop.';
  const blob = new Blob([encodeWav(channelsOf(rendered.buffer), SAMPLE_RATE, info)], { type: 'audio/wav' }); check(options);
  return { ...rendered, blob, filename: outputFilename(options.name, 'wav') };
}
export async function buildCombinationZip(inputs: readonly CollectionInput[], options: CombinationOptions = {}): Promise<AudioExport> {
  const fixed = snapshot(inputs, options).filter(input => input.included);
  if (!fixed.length) throw new Error('请至少勾选一组音效');
  const filenames = uniqueTrackFilenames(fixed), files: { name: string; data: Blob | Uint8Array }[] = [], sources = ['osu! Sound Library audio workshop — individual sound export', 'Each WAV preserves its source RIFF INFO fields. Licenses apply to their respective source material; the workshop does not assign an overall license to your creation.'];
  for (const [index, input] of fixed.entries()) {
    check(options); options.progress?.(`正在打包音效 ${index + 1}/${fixed.length}…`, index, fixed.length);
    const output = await exportSnapshot(input, options); check(options);
    files.push({ name: filenames[index], data: output.blob });
    sources.push(`\n[${filenames[index]}]\n${Object.entries(output.info).map(([key, value]) => `${key}: ${value}`).join('\n')}`);
  }
  files.push({ name: 'SOURCES.txt', data: new TextEncoder().encode(sources.join('\n\n')) });
  check(options);
  const blob = await buildStoredZip(files, { signal: options.signal }); check(options);
  options.progress?.('音效打包完成', fixed.length, fixed.length);
  check(options);
  return { blob, filename: outputFilename(options.name, 'zip') };
}
