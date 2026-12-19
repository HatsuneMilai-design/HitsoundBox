import { renderPatchKey } from '@shared/workshop/trackRender';
import { createStandalonePeakLimiterBus, type LimiterBus, type LimiterContextLike } from '@/lib/audio/peakLimiterBus';
import { claimAudition, releaseAudition, type AuditionOwner } from '@/lib/audio/auditionGate';
import { musicDucking } from '@/lib/audio/musicDucking';
import { DEFAULT_PATCH, type Patch } from './model';
import { renderPatch } from './render';

interface RenderTask { key: string; epoch: number; note: number; onlyWhileHeld: boolean; run: () => Promise<AudioBuffer>; resolve: (buffer: AudioBuffer) => void; reject: (error: unknown) => void }
const RENDER_CONCURRENCY = 2;
const PCM_CACHE_BYTES = 24 * 1024 * 1024;
// 短音松手后尾音自然结束；循环预设按住发声、松手淡出。失焦／停止取消全部。
export class WorkshopPlayer {
  private context: AudioContext | null = null;
  private output: GainNode | null = null;
  private limiterBus: LimiterBus | null = null;
  private patch: Patch = DEFAULT_PATCH;
  private sample: AudioBuffer | null = null;
  private epoch = 0;
  private disposed = false;
  private volume = .5;
  private serial = 0;
  private held = new Map<string, { note: number; serial: number }>();
  private voices = new Map<number, { source: AudioBufferSourceNode; gain: GainNode; velocity?: number }>();
  private cache = new Map<string, AudioBuffer>();
  private pending = new Map<string, Promise<AudioBuffer>>();
  private renderQueue: RenderTask[] = [];
  private activeRenders = 0;
  private mixedPending = false;
  private mixedSerial: number | null = null;
  private changed: (notes: number[]) => void;
  private render: typeof renderPatch;
  private createContext: () => AudioContext;
  private owner: AuditionOwner;
  constructor(
    changed: (notes: number[]) => void = () => {},
    render = renderPatch,
    createContext = () => new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' }),
    owner: AuditionOwner = 'workshop',
  ) { this.changed = changed; this.render = render; this.createContext = createContext; this.owner = owner; }
  audioContext(): AudioContext {
    if (this.disposed) throw new Error('音效工坊已关闭');
    if (!this.context || this.context.state === 'closed') {
      this.context = this.createContext(); this.output = this.context.createGain();
      this.output.gain.value = this.volume * .7;
      if (typeof this.context.createWaveShaper === 'function') {
        this.limiterBus = createStandalonePeakLimiterBus(this.context as unknown as LimiterContextLike);
        this.output.connect(this.limiterBus.input as unknown as AudioNode);
      } else {
        this.limiterBus = null;
        const limiter = this.context.createDynamicsCompressor();
        limiter.threshold.value = -1; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = .002; limiter.release.value = .1;
        this.output.connect(limiter).connect(this.context.destination);
      }
    }
    return this.context;
  }
  configure(patch: Patch, sample: AudioBuffer | null): void {
    if (sample === this.sample && renderPatchKey(this.patch) === renderPatchKey(patch)) {
      this.stopPrefix('preview:mix');
      this.patch = patch;
      this.setTrackGain(patch.gain ?? 1);
      return;
    }
    this.stopAll(); this.patch = patch; this.sample = sample; this.cache.clear();
  }
  setTrackGain(value: number): void {
    const level = Math.max(0, Math.min(2, value));
    this.patch = { ...this.patch, gain: level };
    if (!this.context) return;
    for (const { gain, velocity } of this.voices.values()) {
      if (velocity !== undefined) gain.gain.setTargetAtTime(velocity * level, this.context.currentTime, .01);
    }
  }
  setVolume(volume: number): void {
    this.volume = volume;
    if (this.context && this.output) this.output.gain.setTargetAtTime(volume * .7, this.context.currentTime, .01);
  }
  renderNote(note: number, bypass = false, onlyWhileHeld = false): Promise<AudioBuffer> {
    if (this.disposed) return Promise.reject(new DOMException('工坊已关闭', 'AbortError'));
    const key = `${note}:${bypass}`, cached = this.cache.get(key);
    if (cached) return Promise.resolve(cached);
    const existing = this.pending.get(key); if (existing) return existing;
    const epoch = this.epoch, patch = this.patch, sample = this.sample, pending = this.pending;
    const promise = new Promise<AudioBuffer>((resolve, reject) => {
      this.renderQueue.push({ key, epoch, note, onlyWhileHeld, run: () => this.render(patch, sample, note, bypass), resolve, reject });
    });
    pending.set(key, promise);
    void promise.then(buffer => {
      if (epoch !== this.epoch || this.disposed) return;
      this.cache.set(key, buffer);
      const bytes = () => [...this.cache.values()].reduce((total, b) => total + b.length * b.numberOfChannels * 4, 0);
      while (this.cache.size > 4 || bytes() > PCM_CACHE_BYTES) this.cache.delete(this.cache.keys().next().value!);
    }, () => {}).finally(() => { if (pending.get(key) === promise) pending.delete(key); });
    this.drainRenders();
    return promise;
  }
  private drainRenders(): void {
    while (this.activeRenders < RENDER_CONCURRENCY && this.renderQueue.length) {
      const task = this.renderQueue.shift()!;
      if (this.disposed || task.epoch !== this.epoch || task.onlyWhileHeld && ![...this.held.values()].some(value => value.note === task.note)) {
        task.reject(new DOMException('琴键请求已取消', 'AbortError')); continue;
      }
      this.activeRenders++;
      void Promise.resolve().then(task.run).then(task.resolve, task.reject).finally(() => { this.activeRenders--; this.drainRenders(); });
    }
  }
  async noteOn(id: string, note: number, velocity = .8, bypass = false): Promise<void> {
    if (this.disposed || this.held.has(id)) return;
    // 保留MIDI完整0–127音域，不把88键钢琴两端夹成同一音高。
    if (!Number.isInteger(note) || note < 0 || note > 127) return;
    if (this.mixedPending || this.mixedSerial !== null) this.stopAll();
    if (this.held.size >= 12) this.noteOff(this.held.keys().next().value!);
    const token = { note, serial: ++this.serial }, epoch = this.epoch;
    this.held.set(id, token); this.notify();
    claimAudition(this.owner, () => this.stopAll());
    try {
      const context = this.audioContext();
      const resumeAndDuck = async () => {
        await context.resume();
        if (this.limiterBus) await this.limiterBus.ready;
        if (this.disposed || this.epoch !== epoch || this.held.get(id) !== token) return;
        await musicDucking.requestDuck(this.owner);
      };
      const [, buffer] = await Promise.all([
        resumeAndDuck(),
        this.renderNote(note, bypass, true),
      ]);
      if (this.disposed || this.epoch !== epoch || this.held.get(id) !== token) {
        this.releaseIfIdle();
        return;
      }
      if (this.voices.size >= 12) this.stopVoice(this.voices.keys().next().value!);
      const source = context.createBufferSource(), gain = context.createGain();
      source.buffer = buffer; source.loop = this.patch.mode === 'synth' && this.patch.loop === true;
      gain.gain.value = Math.max(0, Math.min(1, velocity)) * Math.max(0, Math.min(2, this.patch.gain ?? 1));
      source.connect(gain).connect(this.output!);
      this.voices.set(token.serial, { source, gain, velocity: Math.max(0, Math.min(1, velocity)) });
      source.onended = () => {
        source.disconnect(); gain.disconnect(); this.voices.delete(token.serial);
        if (id.startsWith('preview:') && this.held.get(id) === token) { this.held.delete(id); this.notify(); }
        this.releaseIfIdle();
      };
      source.start();
    } catch (error) {
      if (this.held.get(id) === token) { this.held.delete(id); this.notify(); }
      this.releaseIfIdle();
      if (this.epoch !== epoch) return;
      throw error;
    }
  }
  /** A completed combination already contains every sound's gain; apply only the master volume. */
  async playBuffer(buffer: AudioBuffer): Promise<void> {
    if (this.disposed) return;
    this.stopAll();
    const epoch = this.epoch, serial = ++this.serial;
    this.mixedPending = true;
    claimAudition(this.owner, () => this.stopAll());
    try {
      const context = this.audioContext();
      await context.resume();
      if (this.limiterBus) await this.limiterBus.ready;
      if (this.disposed || this.epoch !== epoch) { this.releaseIfIdle(); return; }
      await musicDucking.requestDuck(this.owner);
      if (this.disposed || this.epoch !== epoch) { this.releaseIfIdle(); return; }
      this.mixedPending = false;
      const source = context.createBufferSource(), gain = context.createGain();
      source.buffer = buffer; source.loop = false; gain.gain.value = 1;
      source.connect(gain).connect(this.output!);
      this.mixedSerial = serial;
      this.voices.set(serial, { source, gain });
      source.onended = () => {
        source.disconnect(); gain.disconnect(); this.voices.delete(serial);
        if (this.mixedSerial === serial) this.mixedSerial = null;
        this.releaseIfIdle();
      };
      source.start();
    } catch (error) {
      if (this.epoch !== epoch) { this.releaseIfIdle(); return; }
      this.stopAll();
      throw error;
    }
  }
  noteOff(id: string): void {
    const token = this.held.get(id); this.held.delete(id);
    if (token && this.voices.get(token.serial)?.source.loop) this.stopVoice(token.serial);
    this.notify(); this.releaseIfIdle();
  }
  stopPrefix(prefix: string): void {
    if ([...this.held.keys()].some(id => id.startsWith(prefix)) || ((this.mixedPending || this.mixedSerial !== null) && 'preview:mix'.startsWith(prefix))) this.stopAll();
  }
  private stopVoice(key: number): void {
    const voice = this.voices.get(key), context = this.context;
    if (!voice || !context) return;
    voice.gain.gain.cancelScheduledValues(context.currentTime);
    voice.gain.gain.setTargetAtTime(0, context.currentTime, .003);
    voice.source.stop(context.currentTime + .015);
    this.voices.delete(key);
  }
  stopAll(): void {
    this.epoch++; this.held.clear(); this.mixedPending = false; this.mixedSerial = null;
    for (const task of this.renderQueue.splice(0)) task.reject(new DOMException('琴键请求已取消', 'AbortError'));
    this.pending = new Map();
    for (const key of this.voices.keys()) this.stopVoice(key);
    this.notify(); releaseAudition(this.owner); musicDucking.releaseDuck(this.owner);
  }
  private releaseIfIdle(): void { if (!this.voices.size && !this.held.size && !this.mixedPending) { releaseAudition(this.owner); musicDucking.releaseDuck(this.owner); } }
  private notify(): void { this.changed([...this.held.values()].map(value => value.note)); }
  dispose(): void {
    this.stopAll(); this.disposed = true; this.cache.clear();
    this.limiterBus = null;
    if (this.context) void this.context.close().catch(() => {});
    this.output?.disconnect();
  }
}
