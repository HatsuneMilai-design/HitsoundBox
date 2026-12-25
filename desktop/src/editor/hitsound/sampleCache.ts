// hitsound AudioBuffer 缓存与发声（EDITOR_MIGRATION_PLAN §L）。
// get(url)：fetch → decodeAudioData 一次常驻（Map + inflight 去重；失败清除可重试）。
// playSample(buffer, {volume, when?})：共享 AudioContext 上 BufferSource → 独立 Gain
// → 预增益总线（0.8 headroom）→ 主总线 limiter → destination（不串 TrackPlayer 主
// 音量；limiter 防爆音见 audio/outputBus.ts）；voice 上限（默认 32）超出淘汰最旧。
// 停止统一走淡出路径（爆音根因②：裸 stop 在非零样本处瞬断 → click/pop，实测
// maxDelta=0.5）：gain 指数淡出（τ=2ms）+ stop 延迟 10ms，淘汰/stopAll 一致。
// AudioContext 与 TrackPlayer 共用（getSharedAudioContext），保证 hitsound 排程与
// 歌曲时钟同一时间线。

import { onAudioCacheInvalidate } from '../../lib/audioCache';
import { getMasterBus } from '../audio/outputBus';
import { audioDebug } from '../audio/debugAudio';
import { decodeAudioDataWithFallback } from '../../lib/audio/wavFallback';
import {
  getSharedAudioContext,
  type AudioBufferLike,
  type AudioContextLike,
  type BufferSourceLike,
  type GainNodeLike,
} from '../audio/trackPlayer';

const MAX_PREFETCH_ACTIVE = 4;
const MAX_PREFETCH_QUEUE = 60;
const isLibrarySample = (url: string) => !url.startsWith('blob:') && !url.startsWith('/samples/');
export const DEFAULT_MAX_VOICES = 32;
export const DEFAULT_MAX_CACHED_ENTRIES = 128;
export const DEFAULT_MAX_CACHED_PCM_BYTES = 32 * 1024 * 1024;
/** 样本总线预增益（headroom；limiter 阈值下的线性余量，不响度语义）。 */
export const SAMPLE_BUS_GAIN = 0.8;
/** 停止淡出时间常数（setTargetAtTime τ；约 3–5ms 可闻淡出）。 */
export const VOICE_FADE_TIME_CONSTANT_S = 0.002;
/** 淡出不裸停：stop 延迟（淡出完成后再切断）。 */
export const VOICE_STOP_DELAY_S = 0.01;

export interface PlaySampleOptions {
  /** 0–100（osu! 样本音量语义），缺省 100。 */
  volume?: number;
  /** AudioContext 时间线（秒）；缺省 = 立即。 */
  when?: number;
}

/** playLoop 专用选项（2026-10-07 spinnerspin：lazer VolumeTo(1, 300) + Frequency 变频）。 */
export interface PlayLoopOptions extends PlaySampleOptions {
  /** 线性淡入时长（ms）；缺省/0 = 立即全音量（sliderslide/sliderwhistle 原行为）。 */
  fadeInMs?: number;
  /** 初始播放速率（变调；缺省 1）。 */
  rate?: number;
}

/**
 * 循环音句柄（循环声道 slideLoop.ts：sliderslide / sliderwhistle / spinnerspin）。
 * ended：自然结束/被 voice 上限淘汰/主动停止后为 true（淘汰检测 = voice 已离列）。
 */
export interface LoopHandle {
  readonly ended: boolean;
  /** 就地调音量（0–100；volume 参数变更不重启循环）。 */
  setVolume(volume: number): void;
  /** 替换从当前时刻起的音量自动化；when 为绝对 AudioContext 秒数，volume 为 0–100。 */
  setVolumeSchedule(points: readonly { volume: number; when: number }[]): void;
  /** 就地调播放速率（变调；spinnerspin 逐帧跟随 autoplay 进度）。 */
  setRate(rate: number): void;
  /**
   * 停止（幂等）。缺省 = 既有快速淡出路径（τ=2ms + 10ms 延迟，与 stopAll/voice 淘汰同一
   * stopVoice）；fadeOutMs > 0 = 线性淡出该时长后切断（spinnerspin 自然结束 240ms）。
   */
  stop(fadeOutMs?: number): void;
  /**
   * 预排停止（2026-10-08 循环声道前瞻排程）：在 context 时刻 when 起淡出并切断（fadeOutMs 同 stop）；
   * when ≤ 现在 = 立即 stop。voice 保留到真正结束（计入上限，ended 到点才为 true）；之后仍可 stop() 立即停。
   */
  stopAt(when: number, fadeOutMs?: number): void;
}

export interface SampleCacheOptions {
  /** 缺省 = getSharedAudioContext() 惰性单例。 */
  context?: AudioContextLike;
  /** 缺省 = fetch(url).arrayBuffer()（带 ok 校验）。 */
  fetcher?: (url: string) => Promise<ArrayBuffer>;
  maxVoices?: number;
  maxCachedEntries?: number;
  maxCachedPcmBytes?: number;
}

interface Voice {
  source: BufferSourceLike;
  gain: GainNodeLike;
  volumeGain?: GainNodeLike;
  /** 开始出声的 context 时间（秒；排程 voice = when）。 */
  startAt: number;
  /** 循环 voice（循环声道管理生命周期）。 */
  loop: boolean;
  /** 循环独立包络的已知曲线，供不支持 cancelAndHoldAtTime 的实现保留淡入/淡出进度。 */
  envelopeValueAt?: (when: number) => number;
  envelopeRampEnd?: number;
}

async function defaultFetch(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url, isLibrarySample(url) ? { cache: 'no-cache' } : undefined);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.arrayBuffer();
}

export class SampleCache {
  private readonly context: AudioContextLike;
  private readonly fetcher: (url: string) => Promise<ArrayBuffer>;
  private readonly maxVoices: number;
  private readonly maxCachedEntries: number;
  private readonly maxCachedPcmBytes: number;

  private readonly buffers = new Map<string, Promise<AudioBufferLike>>();
  private readonly prefetchQueue = new Map<string, object>();
  private prefetchActive = 0;
  private unsubscribeLibrary?: () => void;
  private readonly invalidated = new WeakSet<Promise<AudioBufferLike>>();
  private readonly libraryUrls = new WeakMap<AudioBufferLike, string>();
  private readonly pinned = new Set<string>();
  private readonly unpinnedBytes = new Map<string, number>();
  private totalUnpinnedBytes = 0;
  private readonly voices: Voice[] = [];
  /** 已被上限淘汰/全停的声音也可能仍在淡出；弱引用保留其真正静音时刻。 */
  private readonly stoppedAt = new WeakMap<BufferSourceLike, number>();
  /** 样本预增益总线（惰性创建；全部 voice gain 汇入，出主总线 limiter）。 */
  private bus: GainNodeLike | null = null;
  /** 音效音量（2026-10-08 Alt+滚轮音量条，0–1）：总线增益 = SAMPLE_BUS_GAIN × 此值。 */
  private busVolume = 1;
  /** 切页场景静音倍率（客户端离开编辑器时渐隐为 0、切回时渐显为 1，不动用户音效音量）。 */
  private sceneMultiplier = 1;
  /** 实际 fetch 次数（缓存命中不计；验收「无解码重复请求」断言用）。 */
  private fetchCount = 0;

  constructor(options: SampleCacheOptions = {}) {
    this.context = options.context ?? getSharedAudioContext();
    this.fetcher = options.fetcher ?? defaultFetch;
    this.maxVoices = options.maxVoices ?? DEFAULT_MAX_VOICES;
    this.maxCachedEntries = options.maxCachedEntries ?? DEFAULT_MAX_CACHED_ENTRIES;
    this.maxCachedPcmBytes = options.maxCachedPcmBytes ?? DEFAULT_MAX_CACHED_PCM_BYTES;
  }

  get audioContext(): AudioContextLike {
    return this.context;
  }

  /** 音效音量（0–1；hitsound / 循环声道 / 试听共用总线）：已建总线立即生效，未建则建时套用。 */
  setBusVolume(volume: number): void {
    this.busVolume = Math.min(1, Math.max(0, volume));
    this.applyBusGain(0);
  }

  /** 切页场景倍率（0–1，独立于用户音效音量，支持平滑渐隐/渐显）。 */
  setSceneMultiplier(multiplier: number, rampMs = 0): void {
    const next = Number.isFinite(multiplier) ? Math.min(1, Math.max(0, multiplier)) : 1;
    if (next === this.sceneMultiplier) return;
    this.sceneMultiplier = next;
    this.applyBusGain(rampMs);
  }

  private applyBusGain(rampMs: number): void {
    if (!this.bus) return;
    const target = SAMPLE_BUS_GAIN * this.busVolume * this.sceneMultiplier;
    const param = this.bus.gain;
    const canRamp = rampMs > 0 && !!param.cancelScheduledValues && !!param.setValueAtTime && !!param.linearRampToValueAtTime;
    if (canRamp) {
      const now = this.context.currentTime;
      const hold = (param as { cancelAndHoldAtTime?: (t: number) => void }).cancelAndHoldAtTime;
      if (typeof hold === 'function') {
        hold.call(param, now);
      } else {
        const cur = Number.isFinite(param.value) ? param.value : target;
        param.cancelScheduledValues!(now);
        param.setValueAtTime!(cur, now);
      }
      param.linearRampToValueAtTime!(target, now + rampMs / 1000);
    } else {
      if (param.cancelScheduledValues) param.cancelScheduledValues(this.context.currentTime);
      param.value = target;
    }
  }

  get activeVoices(): number {
    return this.voices.length;
  }

  get fetchedCount(): number {
    return this.fetchCount;
  }

  get cachedCount(): number { return this.buffers.size; }

  private isPinned(url: string): boolean {
    return this.pinned.has(url) || url.startsWith('blob:');
  }

  private releaseUnpinnedAccounting(url: string): void {
    const prev = this.unpinnedBytes.get(url);
    if (prev !== undefined) {
      this.totalUnpinnedBytes -= prev;
      this.unpinnedBytes.delete(url);
    }
  }

  private recordUnpinned(url: string, buffer: AudioBufferLike): void {
    this.releaseUnpinnedAccounting(url);
    const channels = buffer.numberOfChannels;
    const frames =
      channels > 0 && typeof buffer.getChannelData === 'function'
        ? buffer.getChannelData(0).length
        : Math.max(0, Math.round((buffer.duration || 0) * (buffer.sampleRate || 44100)));
    const bytes = frames * channels * 4;
    if (bytes > this.maxCachedPcmBytes || this.maxCachedEntries <= 0) {
      this.buffers.delete(url);
      return;
    }
    this.unpinnedBytes.set(url, bytes);
    this.totalUnpinnedBytes += bytes;
    while (
      this.unpinnedBytes.size > this.maxCachedEntries ||
      this.totalUnpinnedBytes > this.maxCachedPcmBytes
    ) {
      const oldest = this.unpinnedBytes.keys().next().value;
      if (oldest === undefined || oldest === url) break;
      this.releaseUnpinnedAccounting(oldest);
      this.buffers.delete(oldest);
    }
  }

  pin(url: string): void {
    this.pinned.add(url);
    this.releaseUnpinnedAccounting(url);
  }

  unpin(url: string): void {
    this.pinned.delete(url);
    const p = this.buffers.get(url);
    if (p && !this.isPinned(url)) {
      void p.then((buffer) => {
        if (this.buffers.get(url) === p && !this.isPinned(url)) {
          this.recordUnpinned(url, buffer);
        }
      }).catch(() => {});
    }
  }

  /** 物件/谱面切换撤销 ObjectURL 时释放解码缓存；已起播 source 自己持有 buffer，照常播完。 */
  forget(url: string): void {
    this.prefetchQueue.delete(url);
    this.buffers.delete(url);
    this.pinned.delete(url);
    this.releaseUnpinnedAccounting(url);
  }

  /** Reuse a validated skin decode while preserving the shared output bus readiness contract. */
  prime(url: string, buffer: AudioBufferLike): void {
    this.pinned.add(url);
    this.releaseUnpinnedAccounting(url);
    this.buffers.set(url, getMasterBus(this.context).ready.then(() => buffer));
  }

  private invalidateLibrary = (prefix?: string): void => {
    const matches = (url: string) => isLibrarySample(url) && (!prefix || url.startsWith(prefix));
    for (const url of this.prefetchQueue.keys()) if (matches(url)) this.prefetchQueue.delete(url);
    for (const [url, pending] of this.buffers) {
      if (!matches(url)) continue;
      this.invalidated.add(pending);
      this.forget(url);
    }
    // Voices can outlive their LRU entries. Stop only the affected library.
    for (let i = this.voices.length - 1; i >= 0; i--) {
      const buffer = this.voices[i].source.buffer;
      const url = buffer && this.libraryUrls.get(buffer);
      if (url && matches(url)) {
        this.stopVoice(this.voices[i]);
        this.voices.splice(i, 1);
      }
    }
  };

  /** 解码缓存（inflight 去重；未固定样本受 PCM LRU 上限约束）。失败清除缓存并向上抛。 */
  get(url: string): Promise<AudioBufferLike> {
    this.prefetchQueue.delete(url); // Direct playback takes priority over background work.
    if (isLibrarySample(url)) this.unsubscribeLibrary ??= onAudioCacheInvalidate(this.invalidateLibrary);
    let p = this.buffers.get(url);
    if (p) {
      this.buffers.delete(url);
      this.buffers.set(url, p);
      const bytes = this.unpinnedBytes.get(url);
      if (bytes !== undefined) {
        this.unpinnedBytes.delete(url);
        this.unpinnedBytes.set(url, bytes);
      }
      return p;
    }
    this.fetchCount++;
    const ready = getMasterBus(this.context).ready;
    p = this.fetcher(url).then(async data => {
      if (this.invalidated.has(p!)) throw new Error('音效库缓存已失效');
      const [buffer] = await Promise.all([
        decodeAudioDataWithFallback(this.context, data, { allowSilentEmpty: true }),
        ready,
      ]);
      if (this.invalidated.has(p!)) throw new Error('音效库缓存已失效');
      if (isLibrarySample(url)) this.libraryUrls.set(buffer, url);
      if (this.buffers.get(url) === p && !this.isPinned(url)) {
        this.recordUnpinned(url, buffer);
      }
      return buffer;
    });
    p.catch(() => {
      // 只清掉自己这代（避免竞态清掉重试后的新 Promise）。
      if (this.buffers.get(url) === p) {
        this.buffers.delete(url);
        this.releaseUnpinnedAccounting(url);
      }
    });
    this.buffers.set(url, p);
    return p;
  }

  /** 预热（失败静默——缺失由 SampleResolver 清单呈现）。 */
  prefetch(url: string, owner: object = this): void {
    if (this.buffers.has(url) || this.prefetchQueue.size >= MAX_PREFETCH_QUEUE) return;
    if (isLibrarySample(url)) this.unsubscribeLibrary ??= onAudioCacheInvalidate(this.invalidateLibrary);
    this.prefetchQueue.set(url, owner);
    this.pumpPrefetch();
  }

  cancelPrefetch(owner: object): void {
    for (const [url, source] of this.prefetchQueue) if (source === owner) this.prefetchQueue.delete(url);
  }

  private pumpPrefetch(): void {
    while (this.prefetchActive < MAX_PREFETCH_ACTIVE && this.prefetchQueue.size) {
      const url = this.prefetchQueue.keys().next().value!;
      this.prefetchQueue.delete(url);
      this.prefetchActive++;
      void this.get(url).catch(() => {}).finally(() => {
        this.prefetchActive--;
        this.pumpPrefetch();
      });
    }
  }

  /**
   * 立即/排程播放一个样本。返回 source 句柄（测试断言用）；
   * 超出 voice 上限时淡出淘汰最旧 voice。
   */
  playSample(buffer: AudioBufferLike, options: PlaySampleOptions = {}): BufferSourceLike {
    const ctx = this.context;
    const bus = this.ensureBus();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    const volume = Math.min(1, Math.max(0, (options.volume ?? 100) / 100));
    gain.gain.value = volume;
    source.connect(gain);
    gain.connect(bus);

    const startAt = options.when ?? ctx.currentTime;
    const voice: Voice = { source, gain, startAt, loop: false };
    source.onended = () => {
      audioDebug.sampleSourceStopped();
      const i = this.voices.indexOf(voice);
      if (i >= 0) this.voices.splice(i, 1);
      try { (source as { disconnect?: () => void }).disconnect?.(); } catch { /* 已断开 */ }
      try { (gain as { disconnect?: () => void }).disconnect?.(); } catch { /* 已断开 */ }
    };
    this.voices.push(voice);
    this.evictExcessVoices();

    source.start(startAt, 0);
    audioDebug.sampleSourceStarted();
    return source;
  }

  /**
   * 启动循环 voice（loop=true source，立即开始）。与一次性样本同一 voice 列表
   * （计入 maxVoices 上限、stopAll 统一淡出）；返回句柄供 slideLoop 管理生命周期。
   */
  playLoop(buffer: AudioBufferLike, options: PlayLoopOptions = {}): LoopHandle {
    const ctx = this.context;
    const bus = this.ensureBus();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    if (options.rate !== undefined && options.rate !== 1) source.playbackRate.value = options.rate;
    // 开始时刻（前瞻排程 = 起点的精确 context 时刻；早于现在 → 立即）。
    const startAt = Math.max(options.when ?? ctx.currentTime, ctx.currentTime);
    // 控制点音量与启停包络分开：改绿线音量不能取消淡入或已预排的淡出。
    const volumeGain = ctx.createGain();
    const gain = ctx.createGain();
    const volume = Math.min(1, Math.max(0, (options.volume ?? 100) / 100));
    volumeGain.gain.value = volume;
    const fadeInS = Math.max(0, options.fadeInMs ?? 0) / 1000;
    const param = gain.gain;
    const canFadeIn = fadeInS > 0 && !!param.setValueAtTime && !!param.linearRampToValueAtTime;
    if (canFadeIn) {
      // 线性淡入（lazer VolumeTo(1, 300)，Easing.None），从开始时刻算起。
      param.value = 0;
      param.setValueAtTime!(0, startAt);
      param.linearRampToValueAtTime!(1, startAt + fadeInS);
    } else {
      // 无 ramp 能力（旧假实现）或不淡入 → 立即目标音量。
      param.value = 1;
    }
    source.connect(volumeGain);
    volumeGain.connect(gain);
    gain.connect(bus);

    const voice: Voice = {
      source, gain, volumeGain, startAt, loop: true,
      envelopeValueAt: canFadeIn
        ? (when) => Math.min(1, Math.max(0, (when - startAt) / fadeInS))
        : () => 1,
      envelopeRampEnd: canFadeIn ? startAt + fadeInS : undefined,
    };
    let stopped = false;
    source.onended = () => {
      audioDebug.sampleSourceStopped();
      const i = this.voices.indexOf(voice);
      if (i >= 0) this.voices.splice(i, 1);
      try { (source as { disconnect?: () => void }).disconnect?.(); } catch { /* 已断开 */ }
      try { (volumeGain as { disconnect?: () => void }).disconnect?.(); } catch { /* 已断开 */ }
      try { (gain as { disconnect?: () => void }).disconnect?.(); } catch { /* 已断开 */ }
    };
    this.voices.push(voice);
    this.evictExcessVoices();

    source.start(startAt, 0);
    audioDebug.sampleSourceStarted();
    const voices = this.voices;
    const stopVoice = (v: Voice, fadeOutMs?: number) => this.stopVoice(v, fadeOutMs);
    const fadeAndStop = (v: Voice, at: number, fadeOutMs?: number) => this.fadeAndStop(v, at, fadeOutMs);
    return {
      get ended() {
        return stopped || !voices.includes(voice);
      },
      setVolume(v: number) {
        this.setVolumeSchedule([{ volume: v, when: ctx.currentTime }]);
      },
      setVolumeSchedule(points) {
        if (stopped || !voices.includes(voice)) return;
        const now = ctx.currentTime;
        const volumeParam = volumeGain.gain;
        volumeParam.cancelScheduledValues?.(now);
        for (const point of points) {
          const value = Math.min(1, Math.max(0, point.volume / 100));
          if (volumeParam.setValueAtTime) {
            volumeParam.setValueAtTime(value, Math.max(now, point.when));
          } else if (point.when <= now) {
            // 旧假实现没有自动化能力；未来值不能提前影响当前音量。
            volumeParam.value = value;
          }
        }
      },
      setRate(rate: number) {
        source.playbackRate.value = rate;
      },
      stop(fadeOutMs?: number) {
        if (stopped) return;
        stopped = true;
        const i = voices.indexOf(voice);
        if (i < 0) return; // 已自然结束 / 被淘汰（不重复计停止）
        stopVoice(voice, fadeOutMs);
        voices.splice(i, 1);
      },
      stopAt(when: number, fadeOutMs?: number) {
        if (stopped) return;
        if (when <= ctx.currentTime) {
          this.stop(fadeOutMs);
          return;
        }
        // 不摘 onended：到点真正结束时 onended 照常回收 voice 并计停止。
        fadeAndStop(voice, when, fadeOutMs);
      },
    };
  }

  /**
   * 取消还没开始出声的单次 voice（开始时刻在 ctx.currentTime 之后 = lookahead 已排程、尚未出声）；
   * 已开始的单次 voice 放完（2026-10-08 用户要求「音效不随暂停停止」；ppy PausableSkinnableSound：
   * 时钟停止 / seek 时让已开始的非循环样本自然播完，比突然切断好听）。循环 voice 不动——循环声道
   * （slideLoop.ts）按时钟事件自行停止（ppy 同样停循环样本）。seek / 暂停 / 变速用。
   */
  cancelPending(): void {
    const now = this.context.currentTime;
    for (let i = this.voices.length - 1; i >= 0; i--) {
      const v = this.voices[i];
      if (v.loop || v.startAt <= now) continue;
      this.stopVoice(v);
      this.voices.splice(i, 1);
    }
  }

  /** 停掉全部 voice（组件卸载等需要立即全静音时用；统一淡出路径，不裸停）。 */
  stopAll(): void {
    for (const v of this.voices) this.stopVoice(v);
    this.voices.length = 0;
  }

  /**
   * 卸载断开样本预增益总线（StrictMode 安全）：释放挂载到共享 MasterBus.input 的节点引用，
   * 下次播放时 ensureBus() 会按需重新挂载。
   */
  disconnectBus(): void {
    this.prefetchQueue.clear();
    this.unsubscribeLibrary?.();
    this.unsubscribeLibrary = undefined;
    this.invalidateLibrary();
    this.stopAll();
    if (this.bus) {
      try { this.bus.disconnect?.(); } catch { /* ignore */ }
      this.bus = null;
    }
  }

  /** 声道超限时优先淘汰最早的非循环旧声道（绝不淘汰刚推入的队尾声道），避免密集短音误杀活跃滑条/转盘循环。 */
  private evictExcessVoices(): void {
    while (this.voices.length > this.maxVoices) {
      let evictIdx = 0;
      for (let i = 0; i < this.voices.length - 1; i++) {
        if (!this.voices[i].loop) {
          evictIdx = i;
          break;
        }
      }
      const [victim] = this.voices.splice(evictIdx, 1);
      this.stopVoice(victim);
    }
  }

  /**
   * 只停止指定的一次性样本，返回真正静音的 context 时刻。
   * 试听切换等到此时再发声，保留防爆音淡出且不重叠；不影响其他谱面音效或循环。
   */
  stopSample(source: BufferSourceLike): number {
    const now = this.context.currentTime;
    const index = this.voices.findIndex((voice) => voice.source === source && !voice.loop);
    if (index < 0) return Math.max(now, this.stoppedAt.get(source) ?? now);
    const voice = this.voices[index];
    this.voices.splice(index, 1);
    return this.stopVoice(voice);
  }

  /** 预增益总线（惰性创建）：全部样本经此汇入主总线 limiter。 */
  private ensureBus(): GainNodeLike {
    if (!this.bus) {
      this.bus = this.context.createGain();
      this.bus.gain.value = SAMPLE_BUS_GAIN * this.busVolume * this.sceneMultiplier;
      this.bus.connect(getMasterBus(this.context).input);
      audioDebug.sampleBusCreated(SAMPLE_BUS_GAIN);
    }
    return this.bus;
  }

  /**
   * 淡出停止（防爆音）：硬停在非零样本处瞬断会产生 click/pop——先 3–5ms
   * 指数淡出（τ=2ms），再延迟 10ms 切断。未开始的排程 voice（when > now）
   * 直接取消，避免取消时刻离 start 不足 10ms 时仍短暂发声。
   * fadeOutMs > 0（spinnerspin 自然结束，lazer VolumeTo(0, 240)）：从当前值线性淡到 0，
   * 淡出结束后再延迟 10ms 切断；AudioParam 无 ramp 方法时以 setTargetAtTime（τ = 时长/5，
   * 到时剩余 <1%）近似。
   */
  private disconnectVoice(v: Voice): void {
    try { (v.source as { disconnect?: () => void }).disconnect?.(); } catch { /* 已断开 */ }
    try { (v.volumeGain as { disconnect?: () => void } | undefined)?.disconnect?.(); } catch { /* 已断开 */ }
    try { (v.gain as { disconnect?: () => void }).disconnect?.(); } catch { /* 已断开 */ }
  }

  private stopVoice(v: Voice, fadeOutMs = 0): number {
    const now = this.context.currentTime;
    audioDebug.sampleSourceStopped();
    if (v.startAt > now) {
      // 包括 pause/seek 的 cancelPending：尚未开始的声音无需淡出，直接停并断连。
      v.source.onended = null;
      try { v.source.stop(now); } catch { /* 已停止 */ }
      this.disconnectVoice(v);
      this.stoppedAt.set(v.source, now);
      return now;
    }
    // 保留极简 onended 回调用于淡出结束后断连节点，不重复计 sampleSourceStopped。
    v.source.onended = () => {
      v.source.onended = null;
      this.disconnectVoice(v);
    };
    const stoppedOk = this.fadeAndStop(v, now, fadeOutMs);
    if (!stoppedOk) {
      v.source.onended = null;
      this.disconnectVoice(v);
    }
    const stoppedAt = now + Math.max(0, fadeOutMs) / 1000 + VOICE_STOP_DELAY_S;
    this.stoppedAt.set(v.source, stoppedAt);
    return stoppedAt;
  }

  /** 在 context 时刻 t 起淡出并切断（立即停止 = t 取现在；预排停止 = 未来时刻）。 */
  private fadeAndStop(v: Voice, t: number, fadeOutMs = 0): boolean {
    const param = v.gain.gain;
    const fadeS = Math.max(0, fadeOutMs) / 1000;
    const canRamp = !!param.cancelScheduledValues && !!param.setValueAtTime && !!param.linearRampToValueAtTime;
    if (v.envelopeValueAt) {
      const previousEnvelope = v.envelopeValueAt;
      const value = previousEnvelope(t);
      if (param.cancelAndHoldAtTime) {
        param.cancelAndHoldAtTime(t);
        // t 位于最后一个自动化事件之后时，hold 不一定插入 ramp 起点。
        // 明确锚定淡出起点，避免后续 linearRamp 从淡入终点提前衰减。
        if (fadeS > 0) param.setValueAtTime?.(value, t);
      } else {
        param.cancelScheduledValues?.(t);
        if (v.envelopeRampEnd !== undefined && t < v.envelopeRampEnd && t > v.startAt && param.linearRampToValueAtTime) {
          // cancelScheduledValues 会删除跨越 t 的 ramp 终点；补回截断的 ramp 才能保留 t 之前的包络。
          param.linearRampToValueAtTime(value, t);
        } else {
          param.setValueAtTime?.(value, t);
        }
      }
      v.envelopeValueAt = (when) => when < t ? previousEnvelope(when)
        : fadeS > 0 && canRamp
          ? value * Math.max(0, 1 - (when - t) / fadeS)
          : value * Math.exp(-(when - t) / (fadeS > 0 ? fadeS / 5 : VOICE_FADE_TIME_CONSTANT_S));
      v.envelopeRampEnd = fadeS > 0 && canRamp ? t + fadeS : undefined;
    }
    if (fadeS > 0) {
      if (param.cancelScheduledValues && param.setValueAtTime && param.linearRampToValueAtTime) {
        if (!v.loop) {
          param.cancelScheduledValues(t);
          param.setValueAtTime(param.value, t);
        }
        param.linearRampToValueAtTime(0, t + fadeS);
      } else {
        param.setTargetAtTime(0, t, fadeS / 5);
      }
    } else {
      param.setTargetAtTime(0, t, VOICE_FADE_TIME_CONSTANT_S);
    }
    try {
      v.source.stop(t + fadeS + VOICE_STOP_DELAY_S);
      return true;
    } catch {
      // 已停止
      return false;
    }
  }
}
