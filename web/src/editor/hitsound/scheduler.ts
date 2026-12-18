// hitsound 排程器（EDITOR_MIGRATION_PLAN §L）：播放中每帧（EditorView 渲染循环驱动
// update()）把未来 lookahead 窗口内的事件经 source.start(when) 排到 AudioContext 时间线。
//
// - when 换算：when = ctx.currentTime + (eventTime − clock.currentTime) / rate / 1000。
//   生产环境 clock（TrackPlayer.clock）与 ctx 共享同一时间基，逐帧采样即精确；
//   rate 变化时 TrackPlayer 重锚时钟并发事件 → 本类 reset 重排。
// - seek/pause/scrub：clock 任何状态事件 → 取消未出声的已排程 voice + 游标重锚到当前位置；已出声的
//   音效放完（2026-10-08，ppy PausableSkinnableSound 同规则）。scrub 期间时钟不播 → update 不排程。
// - 代际守卫：reset 递增 generation；异步 decode 完成时校验，过期请求直接丢弃。

import type { AudioContextLike } from '../audio/trackPlayer';
import { audioDebug } from '../audio/debugAudio';
import type { EditorClockLike } from '../core/editorClock';
import type { HitSoundEvent } from './eventTable';
import type { SampleCache } from './sampleCache';
import type { SampleResolver } from './sampleResolver';

export const DEFAULT_LOOKAHEAD_MS = 250;
/** reset 后游标回退量：保证恰好在当前位置的物件在 play/seek 后仍能发声。 */
const CURSOR_EPSILON_MS = 1;
/** decode 完成时事件已过期超过该值 → 丢弃（不补放）。 */
const STALE_TOLERANCE_S = 0.05;

export interface HitSoundSchedulerOptions {
  clock: EditorClockLike;
  cache: SampleCache;
  resolver: SampleResolver;
  /** AudioContext 时间源；通常 = cache.audioContext（与 TrackPlayer 共享）。 */
  context: AudioContextLike;
  /** 播放速率（mapTime→ctxTime 换算）；缺省 1。 */
  playbackRate?: () => number;
  lookaheadMs?: number;
}

export class HitSoundScheduler {
  private readonly clock: EditorClockLike;
  private readonly cache: SampleCache;
  private readonly resolver: SampleResolver;
  private readonly context: AudioContextLike;
  private readonly playbackRate: () => number;
  private readonly lookaheadMs: number;
  private readonly unsubscribeClock: () => void;

  private events: readonly HitSoundEvent[] = [];
  private eventSignature = '';
  /** 高水位游标：(cursor, horizon] 内的事件已排程。 */
  private cursor = 0;
  /** 事件表顺序扫描游标，避免每帧从 0 扫描全部历史事件。 */
  private scanIndex = 0;
  private prefetchIndex = 0;
  /** 上一次 update 采样的时钟位置（回跳保险用；与采样值直接比较，不做浮点反推）。 */
  private lastNow = 0;
  /** 上次 reset 时的 seek 代际（时钟只在真正 seek 时递增）。 */
  private lastSeekSerial: number;
  /** 上次 reset 时的播放状态（用于区分 resume 与普通状态事件）。 */
  private lastPlaying: boolean;
  /** 暂停期间发生过 seek：恢复时需回退 1ms，让 seek 目标时刻的事件仍能发声。 */
  private pendingPausedSeek = false;
  /** 暂停期间换表/新增事件：恢复时需回退 1ms，让恰在当前时刻的新事件仍能排程。 */
  private pendingPausedEvents = false;
  /** 刚发生 seek、尚未经过一次 update：即使中途 pause/变速也要保留回退。 */
  private pendingSeek = false;
  private generation = 0;
  private disposed = false;
  /**
   * 重复排程侦测（叠层金丝雀）：event key → 该 voice 预定发声结束的 ctx 时刻（秒）。
   * 同一 key 在上一 voice 仍存活期内再次 playSample = 同一音效叠播多层 → 计数 + DEV 警告。
   * reset 清空（旧 voice 已停，之后的重排是合法的新一轮发声）。
   */
  // 只用于本机观测，不承担游标、代际守卫或真实音效防重；正式构建剔除整个状态。
  private readonly diagnostics = import.meta.env.DEV ? {
    recentScheduled: new Map<string, number>(),
    scheduled: 0,
    duplicates: 0,
  } : null;

  constructor(options: HitSoundSchedulerOptions) {
    this.clock = options.clock;
    this.cache = options.cache;
    this.resolver = options.resolver;
    this.context = options.context;
    this.playbackRate = options.playbackRate ?? (() => 1);
    this.lookaheadMs = options.lookaheadMs ?? DEFAULT_LOOKAHEAD_MS;
    this.lastSeekSerial = this.clock.seekSerial ?? 0;
    this.lastPlaying = this.clock.isPlaying;
    this.unsubscribeClock = this.clock.subscribe(() => this.reset());
  }

  /** 累计排程样本数（测试/调试断言用；生产不观测，返回 0）。 */
  get scheduledTotal(): number {
    return import.meta.env.DEV ? this.diagnostics!.scheduled : 0;
  }

  /** 累计侦测到的重复排程数（同一事件上一 voice 存活期内再次发声；生产不观测，返回 0）。 */
  get duplicateScheduled(): number {
    return import.meta.env.DEV ? this.diagnostics!.duplicates : 0;
  }

  private firstEventAt(time: number): number {
    let lo = 0, hi = this.events.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.events[mid].time < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private prefetchWindow(now: number, rate: number, restart = false): void {
    if (restart) {
      this.cache.cancelPrefetch?.(this);
      this.prefetchIndex = this.firstEventAt(now - CURSOR_EPSILON_MS);
    }
    const horizon = now + Math.max(5000, this.lookaheadMs) * Math.max(rate, 0.0001);
    while (this.prefetchIndex < this.events.length && this.events[this.prefetchIndex].time <= horizon) {
      const event = this.events[this.prefetchIndex++];
      if (event.time < now - CURSOR_EPSILON_MS) continue;
      for (const sample of event.samples) {
        for (const url of this.resolver.resolveSpecAll(sample)) this.cache.prefetch(url, this);
      }
    }
  }

  /** 换表只预热播放头附近的样本。相同规格解析到新 URL 仍需重新排程。 */
  setEvents(events: readonly HitSoundEvent[]): void {
    const next = [...events].sort((a, b) => a.time - b.time);
    const signature = JSON.stringify(next.map(event => [event, event.samples.map(sample => this.resolver.resolveSpecAll(sample))]));
    if (this.disposed || signature === this.eventSignature) return;
    const previous = this.events;
    const now = this.clock.currentTime;
    const atCurrent = (e: HitSoundEvent) => e.time >= now - CURSOR_EPSILON_MS && e.time <= now + CURSOR_EPSILON_MS;
    const hadCurrent = previous.some(atCurrent), hasCurrent = next.some(atCurrent);
    if (previous.length) this.reset(); // 声音变化才取消尚未出声的计划及旧解码。
    // seek 后同帧换表：保留目标时刻的回退；新增当前时刻事件也要能排程，已有事件不重放。
    const includeCurrent = this.pendingSeek || (hasCurrent && !hadCurrent);
    this.cursor = includeCurrent ? now - CURSOR_EPSILON_MS : now;
    // 只有“新增了当前时刻事件”才在恢复时回退；已有事件已发声，不能再叠一层。
    if (!this.clock.isPlaying) this.pendingPausedEvents = this.pendingPausedEvents || (hasCurrent && !hadCurrent);
    this.events = next; this.eventSignature = signature;
    this.scanIndex = this.firstEventAt(this.cursor);
    this.prefetchWindow(now, this.playbackRate(), true);
  }

  /** 每帧调用（rAF 驱动）。逐帧采样 clock.currentTime。 */
  update(): void {
    if (this.disposed || !this.clock.isPlaying || this.events.length === 0) return;

    const now = this.clock.currentTime;
    const rate = this.playbackRate();
    // 时钟回跳保险（理论上 clock 事件已覆盖；事件丢失的假想路径防御）：
    // 与上一帧采样值直接比较。不可用 cursor 反推（(now+L)−L 浮点舍入会在
    // 双驱动同帧第二次 update 时误判回跳；lookahead 未按 rate 缩放则 rate>1 阈值
    // 虚高逐帧误触）——误触/真触都执行完整 reset 语义（停 voice+代际失效+游标重锚），
    // 否则旧 voice 与新排程叠加 = 多层。
    if (now < this.lastNow) this.reset(true); // 防御回跳：强制回退游标
    this.lastNow = now;
    this.prefetchWindow(now, rate);
    this.pendingSeek = false; // 本次 update 已使用过 seek 回退窗口
    const horizon = now + this.lookaheadMs * Math.max(rate, 0.0001);
    if (horizon <= this.cursor) return;

    const gen = this.generation;
    const ctxNow = this.context.currentTime;

    while (this.scanIndex < this.events.length && this.events[this.scanIndex].time <= this.cursor) {
      this.scanIndex++;
    }
    for (let idx = this.scanIndex; idx < this.events.length; idx++) {
      const e = this.events[idx];
      if (e.time > horizon) break;
      this.scanIndex = idx + 1;
      const when = ctxNow + (e.time - now) / rate / 1000;
      for (const s of e.samples) {
        for (const [layerIndex, url] of this.resolver.resolveSpecAll(s).entries()) {
          const volume = s.volume;
          const dupKey = import.meta.env.DEV ? `${e.objectId}|${e.time}|${s.name}|${s.bank}|${s.customIndex}|${s.sampleRef?.entryKey ?? ''}|${s.rawFilename ?? ''}|${layerIndex}` : '';
          void this.cache
            .get(url)
            .then((buffer) => {
              if (this.disposed || this.generation !== gen) return;
              if (!this.clock.isPlaying) return;
              const whenClamped = Math.max(when, this.context.currentTime);
              if (when - this.context.currentTime < -STALE_TOLERANCE_S) return; // 已过期不补放
              if (import.meta.env.DEV) {
                // 叠层侦测：同 key 上一 voice 尚未结束又发声 = 多层叠加（正常路径不应出现）。
                const diagnostics = this.diagnostics!;
                const ctxNowCb = this.context.currentTime;
                for (const [k, exp] of diagnostics.recentScheduled) {
                  if (exp <= ctxNowCb) diagnostics.recentScheduled.delete(k);
                }
                const prev = diagnostics.recentScheduled.get(dupKey);
                if (prev !== undefined && prev > ctxNowCb) {
                  diagnostics.duplicates++;
                  audioDebug.schedulerDuplicate(dupKey);
                }
                diagnostics.recentScheduled.set(dupKey, whenClamped + buffer.duration + 0.02);
              }
              this.cache.playSample(buffer, { volume, when: whenClamped });
              if (import.meta.env.DEV) this.diagnostics!.scheduled++;
            })
            .catch(() => {
              // 取音失败（网络/decode）：静默跳过，缺失清单在 resolver。
            });
        }
      }
    }
    this.cursor = horizon;
    if (import.meta.env.DEV) audioDebug.schedulerUpdate(this.cursor);
  }

  /**
   * 取消未出声的已排程 voice + 游标重锚（seek/pause/play/rate 变更均由 clock 事件驱动到此）。
   * 已开始出声的音效放完（2026-10-08，ppy PausableSkinnableSound 同规则，见 SampleCache.cancelPending）。
   */
  reset(forceRewind = false): void {
    const serial = this.clock.seekSerial ?? 0;
    const playing = this.clock.isPlaying;
    const seeked = serial !== this.lastSeekSerial;
    const resumed = playing && !this.lastPlaying;
    if (seeked) this.pendingSeek = true;
    if (!playing && seeked) this.pendingPausedSeek = true;
    // 只有真正跳转（或暂停中跳转/换表后恢复）才回退 1ms；单纯 pause/resume 从当前位置继续，
    // 避免恰在当前时刻、已开始出声的同一事件被再次排程。
    const rewind = forceRewind || seeked || this.pendingSeek || (resumed && (this.pendingPausedSeek || this.pendingPausedEvents));
    this.lastSeekSerial = serial;
    this.lastPlaying = playing;
    if (playing) {
      this.pendingPausedSeek = false;
      this.pendingPausedEvents = false;
    }
    this.generation++;
    this.cache.cancelPending();
    const now = this.clock.currentTime;
    this.cursor = rewind ? now - CURSOR_EPSILON_MS : now;
    this.scanIndex = this.firstEventAt(this.cursor);
    if (seeked || forceRewind) this.prefetchWindow(now, this.playbackRate(), true);
    this.lastNow = now;
    if (import.meta.env.DEV) this.diagnostics!.recentScheduled.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.cache.cancelPrefetch?.(this);
    this.cache.stopAll();
    this.unsubscribeClock();
  }
}
