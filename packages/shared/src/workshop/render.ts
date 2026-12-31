import { getAudioBlob } from '../lib/audioCache';
import { decodeAudioDataWithFallback } from '../lib/audio/wavFallback';
import { effectTail, midiFrequency, pitchRatio, type Patch, type Effect } from './model';
import { crossfadeLoop, finishPcm, panStereoPcm, seededNoise } from './pcm';

export const SAMPLE_RATE = 44100;
export const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 15;
export const channelsOf = (buffer: AudioBuffer): Float32Array<ArrayBuffer>[] => Array.from({ length: buffer.numberOfChannels }, (_, ch) => buffer.getChannelData(ch));

const resampledStretchCache = new WeakMap<AudioBuffer, Promise<Float32Array[]>>();

async function resampleToWorkshopRate(sample: AudioBuffer): Promise<Float32Array[]> {
  if (sample.sampleRate === SAMPLE_RATE) return channelsOf(sample);
  const cached = resampledStretchCache.get(sample);
  if (cached) return cached;
  const task = (async () => {
    const length = Math.max(1, Math.ceil(sample.duration * SAMPLE_RATE));
    const resample = new OfflineAudioContext(sample.numberOfChannels, length, SAMPLE_RATE);
    const source = resample.createBufferSource();
    source.buffer = sample;
    source.connect(resample.destination);
    source.start();
    return channelsOf(await resample.startRendering());
  })();
  resampledStretchCache.set(sample, task);
  task.catch(() => {
    if (resampledStretchCache.get(sample) === task) resampledStretchCache.delete(sample);
  });
  return task;
}

function timeout<T>(task: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([task, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(timer));
}
export async function decodeSample(context: BaseAudioContext, file: Blob, maxSeconds = MAX_AUDIO_SECONDS): Promise<AudioBuffer> {
  if (!file.size || file.size > MAX_AUDIO_BYTES) throw new Error('音频需大于 0 字节，且不超过 20 MiB');
  let buffer: AudioBuffer;
  try { buffer = await decodeAudioDataWithFallback(context, await file.arrayBuffer(), { allowSilentEmpty: false }); }
  catch { throw new Error('无法读取此音频，请使用浏览器支持的 WAV、OGG 或 MP3'); }
  if (buffer.duration > maxSeconds || buffer.numberOfChannels > 2 || buffer.duration < .005) throw new Error(`请选择 5 毫秒至 ${maxSeconds} 秒、单声道或双声道的短音效`);
  return buffer;
}
export async function fetchSample(url: string, signal: AbortSignal): Promise<Blob> {
  const target = new URL(url, window.location.href);
  if (target.origin !== window.location.origin) throw new Error('只支持读取站内可访问的音效');
  try {
    return await getAudioBlob(target.href, { signal, maxBytes: MAX_AUDIO_BYTES });
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status) throw new Error(`音效读取失败（${status}），可能已删除或无权访问`);
    throw error;
  }
}

function mixed(context: BaseAudioContext, input: AudioNode, wet: AudioNode, mix: number): AudioNode {
  const output = context.createGain(), dryGain = context.createGain(), wetGain = context.createGain();
  dryGain.gain.value = 1 - mix; wetGain.gain.value = mix;
  input.connect(dryGain).connect(output); wet.connect(wetGain).connect(output);
  return output;
}
function effect(context: BaseAudioContext, input: AudioNode, e: Effect): AudioNode {
  if (!e.enabled) return input;
  if (e.kind === 'filter') {
    const filter = context.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = e.a; filter.Q.value = e.b;
    return input.connect(filter);
  }
  if (e.kind === 'eq') {
    const low = context.createBiquadFilter(), high = context.createBiquadFilter();
    low.type = 'lowshelf'; low.frequency.value = 250; low.gain.value = e.a;
    high.type = 'highshelf'; high.frequency.value = 4000; high.gain.value = e.b;
    input.connect(low).connect(high); return high;
  }
  if (e.mix === 0) return input;
  if (e.kind === 'distortion' || e.kind === 'crusher') {
    const shape = context.createWaveShaper(), curve = new Float32Array(65537);
    const drive = 1 + e.a / 4, steps = 2 ** (e.a - 1);
    for (let i = 0; i < curve.length; i++) {
      const x = i * 2 / (curve.length - 1) - 1;
      curve[i] = e.kind === 'crusher' ? Math.round(x * steps) / steps : Math.tanh(x * drive) / Math.tanh(drive);
    }
    shape.curve = curve; shape.oversample = e.kind === 'distortion' ? '2x' : 'none';
    input.connect(shape); return mixed(context, input, shape, e.mix);
  }
  if (e.kind === 'delay') {
    const delay = context.createDelay(1), feedback = context.createGain();
    delay.delayTime.value = e.a; feedback.gain.value = e.b;
    input.connect(delay); delay.connect(feedback).connect(delay);
    return mixed(context, input, delay, e.mix);
  }
  const reverb = context.createConvolver(), length = Math.ceil(context.sampleRate * e.a);
  const impulse = context.createBuffer(2, length, context.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const noise = seededNoise(length, 1729 + ch * 1009);
    for (let i = 0; i < length; i++) noise[i] *= (1 - i / length) ** 3;
    impulse.copyToChannel(noise, ch);
  }
  reverb.buffer = impulse;
  input.connect(reverb); return mixed(context, input, reverb, e.mix);
}
function envelope(context: BaseAudioContext, p: Patch, gate: number, at = 0, level = 1): GainNode {
  // 采样在实际结束前释音，不能在文件读完后只追加一段无声的release。
  const releaseStart = p.mode === 'sample' ? Math.max(gate * .4, gate - p.release) : gate;
  const releaseEnd = p.mode === 'sample' ? gate : gate + p.release;
  const node = context.createGain(), a = Math.min(p.attack, releaseStart * .3), d = Math.min(p.decay, Math.max(.001, releaseStart - a));
  node.gain.setValueAtTime(0, 0);
  node.gain.setValueAtTime(0, at);
  node.gain.linearRampToValueAtTime(level, at + a);
  node.gain.linearRampToValueAtTime(p.sustain * level, at + Math.min(releaseStart, a + d));
  node.gain.setValueAtTime(p.sustain * level, at + releaseStart);
  node.gain.linearRampToValueAtTime(0, at + releaseEnd);
  return node;
}

interface StretchNode extends AudioWorkletNode {
  addBuffers(channels: Float32Array[]): Promise<unknown>;
  schedule(options: { active: boolean; output: number; input: number; rate: number; semitones: number }): Promise<unknown>;
}

/** 试听和WAV使用同一离线渲染图；不使用谱面主总线或编辑器时钟。 */
export async function renderPatch(p: Patch, sample: AudioBuffer | null, note = p.note, bypass = false): Promise<AudioBuffer> {
  if (p.mode === 'sample' && !sample) throw new Error('请先导入音效，或切换到合成声源');
  const ratio = pitchRatio(note, p.root, p.tune, p.fine);
  const start = sample ? Math.min(p.start, sample.duration) : 0, end = sample ? Math.min(p.end, sample.duration) : 0;
  if (p.mode === 'sample' && end - start < .005) throw new Error('裁剪终点需比起点至少晚 5 毫秒');
  const preserve = p.mode === 'sample' && p.pitchMode === 'stretch' && Math.abs(ratio - 1) > .00001;
  const gate = p.mode === 'synth' ? p.duration : (end - start) / (preserve ? 1 : ratio);
  // 极低音跨多个八度时，防止一个短音效膨胀为分钟级渲染。
  if (gate > 30) throw new Error('此音高会使素材超过 30 秒，请提高音高、缩短裁剪范围或选择保持时长');
  const loop = p.mode === 'synth' && p.loop === true;
  const overlap = Math.min(441, Math.floor(gate * SAMPLE_RATE / 4));
  const warmupFrames = loop ? Math.ceil(((bypass ? 0 : effectTail(p.effects)) + .12) * SAMPLE_RATE) : 0;
  const loopFrames = Math.round(gate * SAMPLE_RATE);
  const duration = loop ? (warmupFrames + loopFrames + overlap) / SAMPLE_RATE : gate + (p.mode === 'synth' ? p.release : 0) + (bypass ? 0 : effectTail(p.effects)) + .015;
  const context = new OfflineAudioContext(2, Math.ceil(duration * SAMPLE_RATE), SAMPLE_RATE);
  const env = p.mode === 'sample' ? envelope(context, p, gate) : context.createGain();
  let output: AudioNode = env;
  if (!bypass) for (const e of p.effects) output = effect(context, output, e);
  output.connect(context.destination);
  let stretch: StretchNode | null = null;
  try {
    if (p.mode === 'synth') {
      const sequence = loop ? [{ at: 0, length: 1, tune: 0, gain: 1 }] : p.sequence ?? [{ at: 0, length: 1, tune: 0, gain: 1 }];
      for (const [pulseIndex, pulse] of sequence.entries()) {
        const at = pulse.at * gate, pulseGate = loop ? duration : pulse.length * gate;
        const voice = loop ? context.createGain() : envelope(context, p, pulseGate, at, pulse.gain);
        if (loop) voice.gain.value = p.sustain;
        voice.connect(env);
        for (const [index, layer] of p.layers.entries()) {
          if (layer.level === 0) continue;
          const gain = context.createGain(); gain.gain.value = layer.level * .6; gain.connect(voice);
          if (layer.wave === 'noise') {
            const source = context.createBufferSource(), buffer = context.createBuffer(1, Math.ceil((pulseGate + (loop ? 0 : p.release)) * SAMPLE_RATE), SAMPLE_RATE);
            buffer.copyToChannel(seededNoise(buffer.length, 9001 + index + pulseIndex * 991), 0); source.buffer = buffer; source.connect(gain); source.start(at);
          } else {
            const source = context.createOscillator(); source.type = layer.wave;
            const frequency = midiFrequency(note + p.tune + p.fine / 100 + layer.tune + pulse.tune);
            source.frequency.setValueAtTime(Math.min(SAMPLE_RATE * .45, frequency * 2 ** ((loop ? 0 : p.sweep) / 12)), at);
            source.frequency.exponentialRampToValueAtTime(Math.min(SAMPLE_RATE * .45, frequency), at + Math.max(.005, pulseGate));
            source.connect(gain); source.start(at); source.stop(at + pulseGate + (loop ? 0 : p.release));
          }
        }
      }
    } else if (preserve) {
      if (!context.audioWorklet) throw new Error('当前浏览器不支持保持时长移调，请改用跟随变速');
      const create = (await import('signalsmith-stretch')).default;
      stretch = await timeout(create(context, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [sample!.numberOfChannels] }) as Promise<StretchNode>, 10000, '移调引擎准备超时，请重试或改用跟随变速');
      // 缓存整段样本 44.1k 重采样结果，连续移调/多音符渲染不再重复创建 OfflineAudioContext。
      const resampled = await resampleToWorkshopRate(sample!);
      const buffers = resampled.map((channel) => {
        const startFrame = Math.min(channel.length, Math.max(0, Math.floor(start * SAMPLE_RATE)));
        const endFrame = Math.min(channel.length, Math.max(startFrame + 1, Math.floor(end * SAMPLE_RATE)));
        return channel.slice(startFrame, endFrame);
      });
      await timeout(stretch.addBuffers(buffers), 10000, '移调引擎无法读取素材');
      await timeout(stretch.schedule({ active: true, output: 0, input: 0, rate: 1, semitones: Math.log2(ratio) * 12 }), 10000, '移调引擎无法启动');
      stretch.connect(env);
    } else {
      const source = context.createBufferSource(); source.buffer = sample; source.playbackRate.value = ratio;
      source.connect(env); source.start(0, start, end - start);
    }
    const rendered = await timeout(context.startRendering(), 15000, '音频渲染超时，请减少效果器或缩短素材');
    if (loop) {
      const channels = crossfadeLoop(channelsOf(rendered).map(channel => channel.slice(warmupFrames, warmupFrames + loopFrames + overlap)), overlap);
      const result = context.createBuffer(2, loopFrames, SAMPLE_RATE);
      finishPcm(panStereoPcm(channels, p.pan ?? 0)).forEach((channel, ch) => result.copyToChannel(new Float32Array(channel), ch));
      return result;
    }
    finishPcm(panStereoPcm(channelsOf(rendered), p.pan ?? 0)).forEach((channel, ch) => rendered.copyToChannel(new Float32Array(channel), ch));
    // 最后5ms平滑归零（完整尾音预算之后），避免导出文件末端断点。
    const fade = Math.min(221, rendered.length);
    for (const channel of channelsOf(rendered)) for (let i = 0; i < fade; i++) channel[rendered.length - fade + i] *= 1 - i / (fade - 1);
    return rendered;
  } finally { stretch?.disconnect(); stretch?.port.close(); }
}
