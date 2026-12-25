// hitsound/audition.ts 测试（Sound Editor Phase 7）。
// 背景（Phase 6 遗留试听问题）：多选/单选把 addition toggle 到全关时，调试行
// `last:` 不更新、`aud` 不增——命令与落盘正常，即试听反馈链路失灵。
// 本测试固定两条契约：
// 1. 样本选择正确性：toggle 至全关后试听请求 = hitnormal（bank/index/volume 经
//    控制点继承解析），turning-on 时 = 对应 addition（addition 侧 bank）。
// 2. 反馈可观测性：每次试听（含连续两次解析到同一 URL）都必须推进序号并触发
//    onPlayed——UI 依序号刷新，杜绝「同一 URL 被去重后无反馈」的假死。

import { describe, expect, it, vi } from 'vitest';
import { musicDucking } from '@/lib/audio/musicDucking';
import type {
  AudioBufferLike,
  AudioContextLike,
  BufferSourceLike,
  GainNodeLike,
  WaveShaperLike,
} from '@/editor/audio/trackPlayer';
import type { SamplePointInfo } from '@/editor/beatmap/controlPoints';
import { buildAuditionSpec, EditorAuditioner, type AuditionPreviewSpec, type AuditionSampleName } from '@/editor/hitsound/audition';
import { SampleCache, VOICE_STOP_DELAY_S } from '@/editor/hitsound/sampleCache';
import { SampleResolver } from '@/editor/hitsound/sampleResolver';
import { STABLE_BASE_URL } from '@/lib/officialStable';
import { defaultHitSample } from '@/editor/objects/hitObject';
import type { HitSample, SampleRef } from '@/editor/beatmap/types';

class FakeParam {
  value = 1;
  setTargetAtTime(): void {}
}

class FakeSource implements BufferSourceLike {
  buffer: AudioBufferLike | null = null;
  loop?: boolean;
  playbackRate = new FakeParam();
  onended: (() => void) | null = null;
  connect(): void {}
  disconnect(): void {}
  startAt: number | null = null;
  stopArgs: number[] = [];
  start(when: number): void { this.startAt = when; }
  stop(when = 0): void {
    this.stopArgs.push(when);
  }
}

class FakeGain implements GainNodeLike {
  gain = new FakeParam();
  connect(): void {}
}

class FakeShaper implements WaveShaperLike {
  curve: Float32Array | null = null;
  oversample = 'none';
  connect(): void {}
}

class FakeContext implements AudioContextLike {
  currentTime = 10;
  state: 'running' | 'suspended' | 'interrupted' = 'running';
  resumed = 0;
  readonly sources: FakeSource[] = [];
  readonly destination = { kind: 'dest' };
  resume(): Promise<unknown> {
    this.resumed++;
    this.state = 'running';
    return Promise.resolve();
  }
  createBufferSource(): BufferSourceLike {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }
  createGain(): GainNodeLike {
    return new FakeGain();
  }
  createWaveShaper(): WaveShaperLike {
    return new FakeShaper();
  }
  decodeAudioData(): Promise<AudioBufferLike> {
    return Promise.resolve({
      duration: 0.5,
      sampleRate: 44100,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(4),
    });
  }
}

const POINT: SamplePointInfo = { sampleSet: 'soft', sampleIndex: 3, volume: 64 };

function setup(options: {
  exists?: (k: string) => 'yes' | 'no' | 'unknown';
  fetcher?: (url: string) => Promise<ArrayBuffer>;
  maxVoices?: number;
} = {}) {
  const ctx = new FakeContext();
  const cache = new SampleCache({ context: ctx, maxVoices: options.maxVoices, fetcher: options.fetcher ?? (() => Promise.resolve(new ArrayBuffer(8))) });
  const resolver = new SampleResolver({ exists: options.exists });
  const played: { url: string; seq: number }[] = [];
  const notices: string[] = [];
  const auditioner = new EditorAuditioner({
    resolver,
    cache,
    samplePointAt: () => POINT,
    onPlayed: (url, seq) => played.push({ url, seq }),
    onNotice: (msg) => notices.push(msg),
  });
  return { ctx, cache, resolver, played, notices, auditioner };
}

/** 等所有微任务/已 resolve 的 Promise 链落定（cache.get → then 播放回调）。 */
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function deferredFetch() {
  const pending = new Map<string, { resolve: (buffer: ArrayBuffer) => void; reject: (error: Error) => void }>();
  const fetcher = (url: string) => new Promise<ArrayBuffer>((resolve, reject) => {
    pending.set(url, { resolve, reject });
  });
  return { pending, fetcher };
}

const PREVIEW_GROUP: readonly AuditionPreviewSpec[] = [
  { name: 'hitnormal', bank: 'soft', customIndex: 0, volume: 80, layered: true, via: 'explicit' },
  { name: 'hitwhistle', bank: 'drum', customIndex: 0, volume: 65, layered: false, via: 'explicit' },
];
const NORMAL_URL = `${STABLE_BASE_URL}/soft/hitnormal.wav`;
const WHISTLE_URL = `${STABLE_BASE_URL}/drum/hitwhistle.wav`;

describe('EditorAuditioner：音效库试听互斥', () => {
  it('试听被声道上限淘汰后，下一条仍等待被淘汰声音的淡出结束', async () => {
    const { ctx, cache, auditioner } = setup({ maxVoices: 1 });
    auditioner.auditionUrl('/a.wav');
    await settle();
    const other = await cache.get('/other.wav');
    ctx.currentTime = 10.1;
    cache.playSample(other);
    const firstStop = ctx.sources[0].stopArgs[0];
    expect(firstStop).toBe(10.1 + VOICE_STOP_DELAY_S);
    ctx.currentTime = 10.105;
    auditioner.auditionUrl('/b.wav');
    await settle();
    expect(ctx.sources[2].startAt).toBeGreaterThanOrEqual(firstStop);
    expect(ctx.sources[0].stopArgs).toEqual([firstStop]);
  });

  it('点击新条目立即淡出当前条目，等待下载期间旧条目不继续播放', async () => {
    const { pending, fetcher } = deferredFetch();
    const { ctx, auditioner, played } = setup({ fetcher });
    auditioner.auditionUrl('/a.wav');
    pending.get('/a.wav')!.resolve(new ArrayBuffer(8));
    await settle();
    ctx.currentTime = 10.1;
    auditioner.auditionUrl('/b.wav');
    expect(ctx.sources[0].stopArgs).toEqual([10.1 + VOICE_STOP_DELAY_S]);
    expect(played.map(p => p.url)).toEqual(['/a.wav']);
    ctx.currentTime = 11;
    pending.get('/b.wav')!.resolve(new ArrayBuffer(8));
    await settle();
    expect(ctx.sources[1].startAt).toBe(11);
    expect(played.map(p => p.url)).toEqual(['/a.wav', '/b.wav']);
  });

  it('缓存命中切换在旧条目淡出后开始，同 URL 点击也重新播放并推进反馈', async () => {
    const { ctx, auditioner, played, cache } = setup();
    auditioner.auditionUrl('/a.wav', 35);
    await settle();
    ctx.currentTime = 10.1;
    auditioner.auditionUrl('/a.wav', 35);
    await settle();
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources[0].stopArgs).toEqual([10.1 + VOICE_STOP_DELAY_S]);
    expect(ctx.sources[1].startAt).toBeGreaterThanOrEqual(ctx.sources[0].stopArgs[0]);
    expect(played).toEqual([{ url: '/a.wav', seq: 1 }, { url: '/a.wav', seq: 2 }]);
    expect(cache.fetchedCount).toBe(1);
  });

  it('极快第三次点击取消尚未开始的第二条目，保留第一条目的淡出边界', async () => {
    const { ctx, auditioner } = setup();
    auditioner.auditionUrl('/a.wav');
    await settle();
    ctx.currentTime = 10.1;
    auditioner.auditionUrl('/b.wav');
    await settle();
    const firstStop = ctx.sources[0].stopArgs[0];
    ctx.currentTime = 10.105;
    auditioner.auditionUrl('/c.wav');
    await settle();
    expect(ctx.sources[1].stopArgs).toEqual([10.105]);
    expect(ctx.sources[1].stopArgs[0]).toBeLessThan(ctx.sources[1].startAt!);
    expect(ctx.sources[2].startAt).toBeGreaterThanOrEqual(firstStop);
    expect(ctx.sources[2].stopArgs).toEqual([]);
  });

  it('暂停或 seek 先取消预排试听后再点击，旧条目不短响且新条目仍等待原淡出', async () => {
    const { ctx, cache, auditioner } = setup();
    auditioner.auditionUrl('/a.wav');
    await settle();
    ctx.currentTime = 10.1;
    auditioner.auditionUrl('/b.wav');
    await settle();
    const firstStop = ctx.sources[0].stopArgs[0];
    expect(ctx.sources[1].startAt).toBeGreaterThanOrEqual(firstStop);
    ctx.currentTime = 10.103;
    cache.cancelPending(); // 时钟暂停 / seek：共享 cache 已移除 B。
    expect(ctx.sources[1].stopArgs).toEqual([10.103]);
    expect(ctx.sources[1].stopArgs[0]).toBeLessThan(ctx.sources[1].startAt!);
    ctx.currentTime = 10.105;
    auditioner.auditionUrl('/c.wav');
    await settle();
    expect(ctx.sources[2].startAt).toBeGreaterThanOrEqual(firstStop);
    expect(ctx.sources[1].stopArgs).toEqual([10.103]);
    expect(ctx.sources[2].stopArgs).toEqual([]);
  });

  it('加载乱序只播放最后点击，迟到成功不发声也不推进反馈', async () => {
    const { pending, fetcher } = deferredFetch();
    const { ctx, auditioner, played } = setup({ fetcher });
    auditioner.auditionUrl('/slow.wav');
    auditioner.auditionUrl('/fast.wav');
    pending.get('/fast.wav')!.resolve(new ArrayBuffer(8));
    await settle();
    pending.get('/slow.wav')!.resolve(new ArrayBuffer(8));
    await settle();
    expect(ctx.sources).toHaveLength(1);
    expect(played).toEqual([{ url: '/fast.wav', seq: 1 }]);
    expect(auditioner.playedTotal).toBe(1);
  });

  it('同 URL 尚在加载时重复点击，缓存请求共享但只启动最新一次', async () => {
    const { pending, fetcher } = deferredFetch();
    const { ctx, cache, auditioner, played } = setup({ fetcher });
    auditioner.auditionUrl('/same.wav');
    auditioner.auditionUrl('/same.wav');
    pending.get('/same.wav')!.resolve(new ArrayBuffer(8));
    await settle();
    expect(cache.fetchedCount).toBe(1);
    expect(ctx.sources).toHaveLength(1);
    expect(played).toEqual([{ url: '/same.wav', seq: 1 }]);
  });

  it('过期加载失败不提示，最新加载失败仍明确通知并允许重试', async () => {
    const { pending, fetcher } = deferredFetch();
    const { ctx, auditioner, notices, played } = setup({ fetcher });
    auditioner.auditionUrl('/old.wav');
    auditioner.auditionUrl('/new.wav');
    pending.get('/old.wav')!.reject(new Error('old failure'));
    await settle();
    expect(notices).toEqual([]);
    pending.get('/new.wav')!.reject(new Error('current failure'));
    await settle();
    expect(notices).toEqual(['样本加载失败：/new.wav']);
    expect(ctx.sources).toHaveLength(0);
    auditioner.auditionUrl('/new.wav');
    pending.get('/new.wav')!.resolve(new ArrayBuffer(8));
    await settle();
    expect(played).toEqual([{ url: '/new.wav', seq: 1 }]);
  });

  it('卸载取消当前播放和待加载项，重复清理安全且同实例可重新使用', async () => {
    const { pending, fetcher } = deferredFetch();
    const { ctx, auditioner, played, notices } = setup({ fetcher });
    auditioner.auditionUrl('/playing.wav');
    pending.get('/playing.wav')!.resolve(new ArrayBuffer(8));
    await settle();
    auditioner.stopUrl();
    auditioner.stopUrl();
    expect(ctx.sources[0].stopArgs).toEqual([10 + VOICE_STOP_DELAY_S]);
    auditioner.auditionUrl('/late.wav');
    auditioner.stopUrl();
    pending.get('/late.wav')!.resolve(new ArrayBuffer(8));
    await settle();
    expect(ctx.sources).toHaveLength(1);
    expect(played).toHaveLength(1);
    expect(notices).toEqual([]);
    ctx.currentTime = 11;
    auditioner.auditionUrl('/playing.wav');
    await settle();
    expect(ctx.sources).toHaveLength(2);
    expect(played[1]).toEqual({ url: '/playing.wav', seq: 2 });
  });

  it('卸载后的加载失败不再通知', async () => {
    const { pending, fetcher } = deferredFetch();
    const { auditioner, notices } = setup({ fetcher });
    auditioner.auditionUrl('/late-error.wav');
    auditioner.stopUrl();
    pending.get('/late-error.wav')!.reject(new Error('late failure'));
    await settle();
    expect(notices).toEqual([]);
  });

  it('只停止库试听，不停止物件组合、正常排程或循环音，组合反馈仍逐个推进', async () => {
    const { ctx, cache, auditioner, played } = setup();
    const buffer = await cache.get('/scheduled.wav');
    cache.playSample(buffer, { when: 11 });
    const loop = cache.playLoop(buffer);
    auditioner.auditionSpecs([
      { name: 'hitnormal', bank: 'soft', customIndex: 0, volume: 80, layered: true, via: 'explicit' },
      { name: 'hitwhistle', bank: 'drum', customIndex: 0, volume: 80, layered: false, via: 'explicit' },
    ]);
    await settle();
    auditioner.auditionUrl('/library.wav');
    await settle();
    auditioner.stopUrl();
    expect(ctx.sources.slice(0, 4).map(s => s.stopArgs)).toEqual([[], [], [], []]);
    expect(loop.ended).toBe(false);
    expect(cache.activeVoices).toBe(4);
    expect(played.map(p => p.seq)).toEqual([1, 2, 3]);
  });

  it('自然播放结束后清理幂等，下一条目立即开始', async () => {
    const { ctx, auditioner } = setup();
    auditioner.auditionUrl('/ended.wav');
    await settle();
    ctx.sources[0].onended?.();
    ctx.currentTime = 11;
    auditioner.stopUrl();
    auditioner.stopUrl();
    auditioner.auditionUrl('/next.wav');
    await settle();
    expect(ctx.sources[0].stopArgs).toEqual([]);
    expect(ctx.sources[1].startAt).toBe(11);
  });
});

describe('EditorAuditioner：控件组合试听与文件试听互斥', () => {
  it('各层都加载后使用同一起播时刻，加载乱序不会拆开组合', async () => {
    const { pending, fetcher } = deferredFetch();
    const { ctx, auditioner, played } = setup({ fetcher });
    auditioner.auditionPreviewSpecs(PREVIEW_GROUP);
    pending.get(WHISTLE_URL)!.resolve(new ArrayBuffer(8));
    await settle();
    expect(ctx.sources).toHaveLength(0);
    ctx.currentTime = 11;
    pending.get(NORMAL_URL)!.resolve(new ArrayBuffer(8));
    await settle();
    expect(ctx.sources.map((source) => source.startAt)).toEqual([11, 11]);
    expect(ctx.sources.every((source) => !source.loop)).toBe(true);
    expect(played).toEqual([{ url: NORMAL_URL, seq: 1 }, { url: WHISTLE_URL, seq: 2 }]);
  });

  it('控件下一次变更停止整个旧组合，剩余组合等淡出后一起起播', async () => {
    const { ctx, auditioner, played } = setup();
    auditioner.auditionPreviewSpecs(PREVIEW_GROUP);
    await settle();
    ctx.currentTime = 10.1;
    auditioner.auditionPreviewSpecs([PREVIEW_GROUP[0]]); // Whistle 关闭，保留 hitnormal。
    await settle();
    expect(ctx.sources.slice(0, 2).map((source) => source.stopArgs)).toEqual([
      [10.1 + VOICE_STOP_DELAY_S], [10.1 + VOICE_STOP_DELAY_S],
    ]);
    expect(ctx.sources[2].startAt).toBe(10.1 + VOICE_STOP_DELAY_S);
    expect(played.map((entry) => entry.seq)).toEqual([1, 2, 3]);
  });

  it('尚未加载完的组合被新控件变更作废，旧成功或失败都不发声/提示', async () => {
    const { pending, fetcher } = deferredFetch();
    const { ctx, auditioner, notices, played } = setup({ fetcher });
    auditioner.auditionPreviewSpecs(PREVIEW_GROUP);
    pending.get(NORMAL_URL)!.resolve(new ArrayBuffer(8));
    await settle();
    auditioner.auditionPreviewSpecs([PREVIEW_GROUP[0]]);
    await settle();
    pending.get(WHISTLE_URL)!.reject(new Error('obsolete whistle failure'));
    await settle();
    expect(ctx.sources).toHaveLength(1);
    expect(played).toEqual([{ url: NORMAL_URL, seq: 1 }]);
    expect(notices).toEqual([]);
  });

  it('文件试听和组合试听互相替换，不允许旧文件加载迟到恢复发声', async () => {
    const { pending, fetcher } = deferredFetch();
    const { ctx, auditioner, played } = setup({ fetcher });
    auditioner.auditionUrl('/old-library.wav');
    auditioner.auditionPreviewSpecs(PREVIEW_GROUP);
    pending.get(NORMAL_URL)!.resolve(new ArrayBuffer(8));
    pending.get(WHISTLE_URL)!.resolve(new ArrayBuffer(8));
    await settle();
    pending.get('/old-library.wav')!.resolve(new ArrayBuffer(8));
    await settle();
    expect(ctx.sources).toHaveLength(2);
    ctx.currentTime = 10.2;
    auditioner.auditionUrl('/new-library.wav');
    expect(ctx.sources.map((source) => source.stopArgs)).toEqual([
      [10.2 + VOICE_STOP_DELAY_S], [10.2 + VOICE_STOP_DELAY_S],
    ]);
    pending.get('/new-library.wav')!.resolve(new ArrayBuffer(8));
    await settle();
    expect(ctx.sources[2].startAt).toBe(10.2 + VOICE_STOP_DELAY_S);
    expect(played.map((entry) => entry.url)).toEqual([NORMAL_URL, WHISTLE_URL, '/new-library.wav']);
  });

  it('文件取代尚未加载完的组合，晚到组合不播放', async () => {
    const { pending, fetcher } = deferredFetch();
    const { ctx, auditioner, played } = setup({ fetcher });
    auditioner.auditionPreviewSpecs(PREVIEW_GROUP);
    auditioner.auditionUrl('/library.wav');
    pending.get('/library.wav')!.resolve(new ArrayBuffer(8));
    await settle();
    pending.get(NORMAL_URL)!.resolve(new ArrayBuffer(8));
    pending.get(WHISTLE_URL)!.resolve(new ArrayBuffer(8));
    await settle();
    expect(ctx.sources).toHaveLength(1);
    expect(played).toEqual([{ url: '/library.wav', seq: 1 }]);
  });

  it('快速第三次变更取消尚未起播组合各层，同时保留第一组淡出边界', async () => {
    const { ctx, auditioner } = setup();
    auditioner.auditionPreviewSpecs(PREVIEW_GROUP);
    await settle();
    ctx.currentTime = 10.1;
    auditioner.auditionPreviewSpecs(PREVIEW_GROUP);
    await settle();
    ctx.currentTime = 10.105;
    auditioner.auditionPreviewSpecs([PREVIEW_GROUP[0]]);
    await settle();
    expect(ctx.sources.slice(2, 4).map((source) => source.stopArgs)).toEqual([[10.105], [10.105]]);
    expect(ctx.sources[4].startAt).toBeGreaterThanOrEqual(ctx.sources[0].stopArgs[0]);
  });

  it('当前一层加载失败会明确提示，成功层仍能播放；失败样本下次可重试', async () => {
    const { pending, fetcher } = deferredFetch();
    const { ctx, auditioner, notices, played } = setup({ fetcher });
    auditioner.auditionPreviewSpecs(PREVIEW_GROUP);
    pending.get(NORMAL_URL)!.resolve(new ArrayBuffer(8));
    pending.get(WHISTLE_URL)!.reject(new Error('failed whistle'));
    await settle();
    expect(ctx.sources).toHaveLength(1);
    expect(notices).toEqual([`样本加载失败：${WHISTLE_URL}`]);
    auditioner.auditionPreviewSpecs(PREVIEW_GROUP);
    pending.get(WHISTLE_URL)!.resolve(new ArrayBuffer(8));
    await settle();
    expect(played.map((entry) => entry.url)).toEqual([NORMAL_URL, NORMAL_URL, WHISTLE_URL]);
  });

  it('空组合或缺失规格停止旧试听，缺失有明确提示', async () => {
    const { ctx, auditioner, notices } = setup();
    auditioner.auditionPreviewSpecs(PREVIEW_GROUP);
    await settle();
    auditioner.auditionPreviewSpecs([{ ...PREVIEW_GROUP[0], name: 'not-a-sample' }]);
    await settle();
    expect(ctx.sources.map((source) => source.stopArgs)).toEqual([[10 + VOICE_STOP_DELAY_S], [10 + VOICE_STOP_DELAY_S]]);
    expect(notices).toEqual(['样本缺失：soft-not-a-sample']);
    auditioner.auditionPreviewSpecs([]);
    expect(ctx.sources).toHaveLength(2);
  });

  it('stopUrl 卸载取消组合及在途加载，StrictMode 清理后同实例仍可复用', async () => {
    const { pending, fetcher } = deferredFetch();
    const { ctx, auditioner, played, notices } = setup({ fetcher });
    auditioner.auditionPreviewSpecs(PREVIEW_GROUP);
    auditioner.stopUrl();
    auditioner.stopUrl();
    pending.get(NORMAL_URL)!.resolve(new ArrayBuffer(8));
    pending.get(WHISTLE_URL)!.reject(new Error('late failure'));
    await settle();
    expect(ctx.sources).toHaveLength(0);
    expect(notices).toEqual([]);
    ctx.state = 'suspended';
    auditioner.auditionPreviewSpecs([PREVIEW_GROUP[0]]);
    await settle();
    expect(ctx.resumed).toBe(1);
    expect(played).toEqual([{ url: NORMAL_URL, seq: 1 }]);
    auditioner.stopUrl();
    expect(ctx.sources[0].stopArgs).toEqual([10 + VOICE_STOP_DELAY_S]);
  });

  it('组合/文件试听的停止不触及正常排程、节点组合或循环声道', async () => {
    const { ctx, cache, auditioner } = setup();
    const buffer = await cache.get('/scheduled.wav');
    cache.playSample(buffer, { when: 11 });
    const loop = cache.playLoop(buffer);
    auditioner.auditionSpecs([
      { name: 'hitnormal', bank: 'normal', customIndex: 0, volume: 80, layered: false, via: 'explicit' },
    ]);
    await settle();
    auditioner.auditionPreviewSpecs(PREVIEW_GROUP);
    await settle();
    auditioner.stopUrl();
    expect(ctx.sources.slice(0, 3).map((source) => source.stopArgs)).toEqual([[], [], []]);
    expect(loop.ended).toBe(false);
    expect(cache.activeVoices).toBe(3);
  });

  it('身子试听解析 sliderslide/sliderwhistle 文件，使用一次性声道自然结束', async () => {
    const { ctx, cache, auditioner, played } = setup();
    auditioner.auditionPreviewSpecs([
      { ...PREVIEW_GROUP[0], name: 'sliderslide' },
      { ...PREVIEW_GROUP[1], name: 'sliderwhistle' },
    ]);
    await settle();
    expect(played.map((entry) => entry.url)).toEqual([
      `${STABLE_BASE_URL}/soft/sliderslide.wav`, `${STABLE_BASE_URL}/drum/sliderwhistle.wav`,
    ]);
    expect(ctx.sources.every((source) => !source.loop)).toBe(true);
    for (const source of ctx.sources) source.onended?.();
    expect(cache.activeVoices).toBe(0);
    auditioner.stopUrl();
    expect(ctx.sources.map((source) => source.stopArgs)).toEqual([[], []]);
  });
});

describe('buildAuditionSpec：样本选择', () => {
  it('hitnormal 取 normal 侧 bank；whistle/finish/clap 取 addition 侧 bank', () => {
    const sample: HitSample = { normalSet: 'drum', additionSet: 'soft', customIndex: 0, volume: 0 };
    expect(buildAuditionSpec('hitnormal', sample, POINT).bank).toBe('drum');
    expect(buildAuditionSpec('hitwhistle', sample, POINT).bank).toBe('soft');
    expect(buildAuditionSpec('hitfinish', sample, POINT).bank).toBe('soft');
    expect(buildAuditionSpec('hitclap', sample, POINT).bank).toBe('soft');
  });

  it('inherit 标记经控制点解析（normalSetInherit → point.sampleSet；additionSetInherit → 有效 normal）', () => {
    const sample = defaultHitSample(); // 全继承
    const normal = buildAuditionSpec('hitnormal', sample, POINT);
    expect(normal.bank).toBe('soft'); // point.sampleSet
    expect(buildAuditionSpec('hitwhistle', sample, POINT).bank).toBe('soft'); // addition 跟随有效 normal
    expect(normal.volume).toBe(64); // volume=0 → 继承控制点
    expect(normal.customIndex).toBe(3); // customIndex=0 → 继承控制点
  });

  it('物件级 volume/customIndex 显式值优先于控制点', () => {
    const sample: HitSample = { normalSet: 'normal', additionSet: 'normal', customIndex: 5, volume: 42 };
    const spec = buildAuditionSpec('hitnormal', sample, POINT);
    expect(spec.volume).toBe(42);
    expect(spec.customIndex).toBe(5);
  });
});

describe('EditorAuditioner：toggle 至全关回归（Phase 6 试听问题）', () => {
  it('全关后试听 hitnormal：播放官方 hitnormal URL 且反馈序号推进', async () => {
    const { played, auditioner } = setup();
    // 场景：单选物件 whistle 开 → toggle 关（全关）→ 期望播放 hitnormal。
    const sample = defaultHitSample();
    auditioner.auditionObject('hitnormal', sample, 1000);
    await settle();
    expect(played).toHaveLength(1);
    expect(played[0].url).toBe(`${STABLE_BASE_URL}/soft/hitnormal.wav`); // 继承控制点 bank=soft
    expect(played[0].seq).toBe(1);
    expect(auditioner.playedTotal).toBe(1);
  });

  it('连续两次解析到同一 URL（全关序列的典型情形）：两次都有反馈、序号递增不去重', async () => {
    const { played, auditioner } = setup();
    const sample = defaultHitSample();
    // 第一次 toggle-off（如 finish 关）：hitnormal。
    auditioner.auditionObject('hitnormal', sample, 1000);
    await settle();
    // 第二次 toggle-off（如 clap 关 → 全关）：同一 hitnormal URL。
    auditioner.auditionObject('hitnormal', sample, 1000);
    await settle();
    expect(played).toHaveLength(2);
    expect(played[0].url).toBe(played[1].url); // 同一 URL……
    expect(played[1].seq).toBe(2); // ……但序号必须推进（UI 依此刷新 last/aud）。
    expect(auditioner.playedTotal).toBe(2);
  });

  it('turning-on 试听对应 addition（addition 侧 bank 解析）', async () => {
    const { played, auditioner } = setup();
    const sample: HitSample = { normalSet: 'normal', additionSet: 'drum', customIndex: 0, volume: 0 };
    auditioner.auditionObject('hitwhistle', sample, 1000);
    await settle();
    expect(played[0].url).toBe(`${STABLE_BASE_URL}/drum/hitwhistle.wav`);
  });

  it('sampleRef 直通（替换音效后 on/off 都播绑定条目）', async () => {
    const ref: SampleRef = { kind: 'library', entryKey: '/sounds|dir/kick.wav' };
    const { played, auditioner } = setup();
    const sample: HitSample = { ...defaultHitSample(), sampleRef: ref };
    auditioner.auditionObject('hitwhistle' as AuditionSampleName, sample, 1000);
    auditioner.auditionObject('hitnormal', sample, 1000);
    await settle();
    expect(played).toHaveLength(2);
    expect(played[0].url).toBe('/sounds/dir/kick.wav');
    expect(played[1].url).toBe('/sounds/dir/kick.wav');
    expect(played[1].seq).toBe(2); // 同 URL 也有独立反馈
  });

  it('解析缺失（ref 已删且官方清单外）→ onNotice，不播放、不计数', async () => {
    const { played, notices, auditioner } = setup({ exists: () => 'no' });
    const ref: SampleRef = { kind: 'library', entryKey: '/sounds|gone/kick.wav' };
    const sample: HitSample = { ...defaultHitSample(), sampleRef: ref };
    // ref 被删 → 回退官方 hitnormal（仍能播）。
    auditioner.auditionObject('hitnormal', sample, 1000);
    await settle();
    expect(played).toHaveLength(1); // 回退成功
    // 直接喂一个官方清单外的规格 → 缺失提示（hitnormal 等常规名总能命中官方清单，
    // 这里用清单外名称模拟坏数据）。
    auditioner.auditionSpecs([
      { name: 'hitbogus' as unknown as 'hitnormal', bank: 'normal' as const, customIndex: 0, volume: 80, layered: false, via: 'explicit' as const },
    ]);
    await settle();
    expect(played).toHaveLength(1); // 没有新增播放
    expect(notices.some((m) => m.includes('样本缺失'))).toBe(true);
  });

  it('auditionSpecs：一组规格全部播放（节点组合），序号逐个推进', async () => {
    const { played, auditioner } = setup();
    auditioner.auditionSpecs([
      { name: 'hitnormal', bank: 'soft', customIndex: 0, volume: 80, layered: true, via: 'explicit' },
      { name: 'hitwhistle', bank: 'drum', customIndex: 0, volume: 80, layered: false, via: 'explicit' },
    ]);
    await settle();
    expect(played.map((p) => p.url)).toEqual([
      `${STABLE_BASE_URL}/soft/hitnormal.wav`,
      `${STABLE_BASE_URL}/drum/hitwhistle.wav`,
    ]);
    expect(played.map((p) => p.seq)).toEqual([1, 2]);
  });

  it('AudioContext suspended 时尝试 resume', async () => {
    const { ctx, auditioner, played } = setup();
    ctx.state = 'suspended';
    auditioner.auditionObject('hitnormal', defaultHitSample(), 1000);
    await settle();
    expect(ctx.resumed).toBeGreaterThan(0);
    expect(played).toHaveLength(1);
  });

  it('AudioContext interrupted 时同样尝试 resume（iOS WebKit）', async () => {
    const { ctx, auditioner, played } = setup();
    ctx.state = 'interrupted';
    auditioner.auditionObject('hitnormal', defaultHitSample(), 1000);
    await settle();
    expect(ctx.resumed).toBeGreaterThan(0);
    expect(played).toHaveLength(1);
  });

  it('stopUrl 在 requestDuck 挂起期间立即中止 ducking 信号，且 onPlayed 中同步 stopUrl 不遗留定时器', async () => {
    vi.useFakeTimers();
    try {
      const { ctx, cache, resolver } = setup();
      let capturedSignal: AbortSignal | undefined;
      const reqSpy = vi.spyOn(musicDucking, 'requestDuck').mockImplementation((_token, signal) => {
        capturedSignal = signal;
        return new Promise<void>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
        });
      });
      const relSpy = vi.spyOn(musicDucking, 'releaseDuck').mockImplementation(() => {});

      const auditioner = new EditorAuditioner({
        resolver,
        cache,
        samplePointAt: () => POINT,
      });
      auditioner.auditionUrl('/sounds/test.wav');
      expect(capturedSignal).toBeDefined();
      expect(capturedSignal!.aborted).toBe(false);
      auditioner.stopUrl();
      expect(capturedSignal!.aborted).toBe(true);
      expect(relSpy).toHaveBeenCalledWith('editor-audition');
      await settle();

      // Now test stopUrl called synchronously inside onPlayed
      reqSpy.mockResolvedValue();
      relSpy.mockClear();
      const innerAuditioner = new EditorAuditioner({
        resolver,
        cache,
        samplePointAt: () => POINT,
        onPlayed: () => {
          innerAuditioner.stopUrl();
        },
      });
      innerAuditioner.auditionUrl('/sounds/test2.wav');
      await settle();
      expect(relSpy).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(5000);
      expect(relSpy).toHaveBeenCalledTimes(1);
      expect(ctx.sources.length).toBeGreaterThan(0);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});
