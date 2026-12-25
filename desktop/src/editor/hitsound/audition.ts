// hitsound 试听（Sound Editor Phase 7）：从 EditorView 抽出的可单测试听链路。
//
// 背景（Phase 6 遗留问题）：addition toggle 到全关时调试行 `last:`/`aud` 不更新——
// 根因不在样本解析（hitnormal 解析/播放一直正确），而在反馈层：
// ① 连续两次试听解析到同一 URL 时 setState 同值被 React 去重，调试行不刷新；
// ② `aud` 直读 sampleCache.fetchedCount（非 React state），且缓存命中按设计不计数。
// 本模块把「试听一次 = 播放一个样本 + 推进一个序号 + 回调一次」固化为契约：
// 序号/回调逐次推进（同一 URL 也不去重），UI 依序号刷新，反馈永不静默。
//
// 语义与 EditorView 原 audition() 一致：bank 按名称取 normal/addition 侧
// （effectiveBanks 继承解析），volume/customIndex 物件显式值 >0 优先、否则继承
// 控制点（查询点 time+5 与事件表容差一致）；sampleRef 直通；缺失不静默（onNotice）。

import type { SamplePointInfo } from '../beatmap/controlPoints';
import type { BufferSourceLike } from '../audio/trackPlayer';
import type { HitSample } from '../beatmap/types';
import { effectiveBanks, type HitSoundSampleSpec } from './eventTable';
import type { SampleCache } from './sampleCache';
import type { SampleResolver } from './sampleResolver';
import { musicDucking } from '../../lib/audio/musicDucking';

export type AuditionSampleName = 'hitnormal' | 'hitwhistle' | 'hitfinish' | 'hitclap';

/** 控件试听也可播放滑条身子的样本文件；一次性播放，不开启循环声道。 */
export type AuditionPreviewSpec = Omit<HitSoundSampleSpec, 'name'> & { name: string };

/**
 * 物件级单样本试听规格（bank/name/index/volume 继承解析后的可直接解析播放形态）。
 * layered/via 对试听无意义，置中性值（不影响 resolveSpec）。
 */
export function buildAuditionSpec(
  name: AuditionSampleName,
  sample: HitSample,
  point: SamplePointInfo,
): HitSoundSampleSpec {
  const volume = sample.volume > 0 ? sample.volume : point.volume;
  const customIndex = sample.customIndex > 0 ? sample.customIndex : point.sampleIndex;
  const banks = effectiveBanks(sample, point);
  return {
    name,
    bank: name === 'hitnormal' ? banks.normal : banks.addition,
    customIndex,
    volume,
    sampleRef: sample.sampleRef,
    rawFilename: sample.rawFilename,
    layered: false,
    via: 'explicit',
  };
}

export interface EditorAuditionerOptions {
  resolver: SampleResolver;
  cache: SampleCache;
  /** 控制点样本查询（调用方绑定 beatmap.controlPoints.samplePointAt + general）。 */
  samplePointAt: (timeMs: number) => SamplePointInfo;
  /** 每个样本实际播放后回调（url + 递增序号；UI 调试行依此刷新 last/aud）。 */
  onPlayed?: (url: string, seq: number) => void;
  /** 缺失/加载失败提示（不静默）。 */
  onNotice?: (msg: string) => void;
}

export class EditorAuditioner {
  private readonly resolver: SampleResolver;
  private readonly cache: SampleCache;
  private readonly samplePointAt: (timeMs: number) => SamplePointInfo;
  private readonly onPlayed: ((url: string, seq: number) => void) | undefined;
  private readonly onNotice: ((msg: string) => void) | undefined;
  private played = 0;
  private urlGeneration = 0;
  private urlSources: BufferSourceLike[] = [];
  private urlReadyAt = 0;
  private urlDuckTimer: ReturnType<typeof setTimeout> | null = null;
  private urlDuckActive = false;
  private urlAbortController: AbortController | null = null;

  constructor(options: EditorAuditionerOptions) {
    this.resolver = options.resolver;
    this.cache = options.cache;
    this.samplePointAt = options.samplePointAt;
    this.onPlayed = options.onPlayed;
    this.onNotice = options.onNotice;
  }

  /** 累计播放样本数（每次播放 +1，含同 URL 重复；调试行 aud 数据源）。 */
  get playedTotal(): number {
    return this.played;
  }

  /** 物件级试听（hitnormal 或某 addition；控制点查询 time+5 与事件表容差一致）。 */
  auditionObject(name: AuditionSampleName, sample: HitSample, timeMs: number): void {
    this.auditionSpecs([buildAuditionSpec(name, sample, this.samplePointAt(timeMs + 5))]);
  }

  /** 试听一组样本规格（滑条节点实际发声组合；各样本同时发声，序号逐个推进）。 */
  auditionSpecs(specs: readonly HitSoundSampleSpec[]): void {
    for (const spec of specs) this.playSpec(spec);
  }

  /** 单文件试听互斥：新点击立即停止上一段，加载乱序时只播放最后一次请求。 */
  auditionUrl(url: string, volume = 80): void {
    this.auditionUrls([url], volume);
  }

  auditionUrls(urls: readonly string[], volume = 80): void {
    this.stopUrl();
    this.playPreview(urls.map(url => ({ url, volume })), this.urlGeneration, true);
  }

  /**
   * 控件试听：新组合替换上一次控件/文件试听，组内层在全部加载后同时开始。
   * 和 auditionSpecs 的节点试听分开，正常谱面排程与循环声道不受影响。
   */
  auditionPreviewSpecs(specs: readonly AuditionPreviewSpec[]): void {
    this.stopUrl();
    const urls = specs.flatMap((spec) => {
      const layers = this.resolver.resolveAll(spec.bank, spec.name, spec.customIndex, spec.sampleRef, spec.rawFilename);
      if (!layers.length) {
        this.onNotice?.(`样本缺失：${spec.bank}-${spec.name}`);
        return [];
      }
      return layers.map(url => ({ url, volume: spec.volume }));
    });
    this.playPreview(urls, this.urlGeneration);
  }

  /** 离开编辑器时取消控件/文件试听和在途加载；实例可在 StrictMode 第二轮挂载复用。 */
  stopUrl(): void {
    this.urlGeneration++;
    if (this.urlAbortController) {
      this.urlAbortController.abort();
      this.urlAbortController = null;
    }
    if (this.urlDuckTimer !== null) {
      clearTimeout(this.urlDuckTimer);
      this.urlDuckTimer = null;
    }
    if (this.urlDuckActive) {
      this.urlDuckActive = false;
      musicDucking.releaseDuck('editor-audition');
    }
    // 保留此前声音的淡出边界：取消尚未起播的第二段不能让第三段提前响起。
    for (const source of this.urlSources) {
      this.urlReadyAt = Math.max(this.urlReadyAt, this.cache.stopSample(source));
    }
    this.urlSources = [];
  }

  private playPreview(entries: readonly { url: string; volume: number }[], generation: number, duck = false): void {
    if (entries.length === 0) return;
    const ctx = this.cache.audioContext;
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') void ctx.resume().catch(() => {});
    const controller = new AbortController();
    this.urlAbortController = controller;
    const loadPromise = Promise.all(entries.map(async (entry) => {
      try {
        return { ...entry, buffer: await this.cache.get(entry.url) };
      } catch {
        if (generation === this.urlGeneration) this.onNotice?.(`样本加载失败：${entry.url}`);
        return null;
      }
    }));
    const duckPromise = duck
      ? ((this.urlDuckActive = true), musicDucking.requestDuck('editor-audition', controller.signal))
      : Promise.resolve();
    void Promise.all([loadPromise, duckPromise]).then(([loaded]) => {
      if (this.urlAbortController === controller) this.urlAbortController = null;
      if (generation !== this.urlGeneration || controller.signal.aborted) return;
      const when = Math.max(ctx.currentTime, this.urlReadyAt);
      let maxDurationS = 0;
      let started = false;
      for (const entry of loaded) {
        if (!entry || generation !== this.urlGeneration) continue;
        this.urlSources.push(this.cache.playSample(entry.buffer, { volume: entry.volume, when }));
        maxDurationS = Math.max(maxDurationS, entry.buffer.duration ?? 0);
        started = true;
        this.played++;
        this.onPlayed?.(entry.url, this.played);
      }
      if (generation !== this.urlGeneration) return;
      if (duck) {
        if (!started) {
          this.urlDuckActive = false;
          musicDucking.releaseDuck('editor-audition');
        } else {
          const delayMs = Math.max(60, Math.ceil((Math.max(0, when - ctx.currentTime) + maxDurationS) * 1000));
          this.urlDuckTimer = setTimeout(() => {
            this.urlDuckTimer = null;
            if (generation === this.urlGeneration && this.urlDuckActive) {
              this.urlDuckActive = false;
              musicDucking.releaseDuck('editor-audition');
            }
          }, delayMs);
        }
      }
    }).catch(() => {
      if (this.urlAbortController === controller) this.urlAbortController = null;
      if (generation === this.urlGeneration && this.urlDuckActive) {
        this.urlDuckActive = false;
        musicDucking.releaseDuck('editor-audition');
      }
    });
  }

  private playSpec(spec: HitSoundSampleSpec): void {
    const urls = this.resolver.resolveSpecAll(spec);
    if (!urls.length) {
      this.onNotice?.(`样本缺失：${spec.bank}-${spec.name}`);
      return;
    }
    const ctx = this.cache.audioContext;
    if (ctx.state === 'suspended' || ctx.state === 'interrupted') void ctx.resume().catch(() => {});
    void Promise.allSettled(urls.map(url => this.cache.get(url))).then(results => {
      const when = ctx.currentTime;
      results.forEach((result, i) => {
        const url = urls[i];
        if (result.status === 'rejected') {
          this.onNotice?.(`样本加载失败：${url}`);
          return;
        }
        this.cache.playSample(result.value, { volume: spec.volume, when });
        this.played++;
        this.onPlayed?.(url, this.played);
      });
    });
  }
}
