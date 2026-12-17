// 2026-10-08 可闻时钟（物件比音频快几十 ms 的修复）：audio/heardClock.ts。
// 画面层跟随「此刻听到的位置」= 原始时钟 − 输出延迟 × rate（仅播放中）；起播 / seek 后先停住等声音出来（不回跳）；
// 暂停停在可闻位置（不前跳）；变速连续。延迟 = getOutputTimestamp 实测（EMA 平滑）优先，回退 base + output；
// 另加主总线图内延迟。音频与音效排程不经过本时钟（仍走原始时钟）。

import { describe, expect, it, vi } from 'vitest';
import type { ClockListener } from '@/editor/core/editorClock';
import { HeardClock, OutputLatencyTracker, type HeardClockSource } from '@/editor/audio/heardClock';

/** 假原始时钟：手动推进墙钟（ms），语义同 AudioClock（rate 缩放、暂停冻结、变更发事件）。 */
class FakeRawClock implements HeardClockSource {
  wall = 0;
  private playing = false;
  private anchorPos = 0;
  private anchorWall = 0;
  private pausedAt = 0;
  private rate = 1;
  private readonly listeners = new Set<ClockListener>();
  get isPlaying() {
    return this.playing;
  }
  get playbackRate() {
    return this.rate;
  }
  get currentTime() {
    return this.playing ? this.anchorPos + (this.wall - this.anchorWall) * this.rate : this.pausedAt;
  }
  play() {
    if (this.playing) return;
    this.anchorPos = this.pausedAt;
    this.anchorWall = this.wall;
    this.playing = true;
    this.emit();
  }
  pause() {
    if (!this.playing) return;
    this.pausedAt = this.currentTime;
    this.playing = false;
    this.emit();
  }
  seek(t: number) {
    if (this.playing) {
      this.anchorPos = t;
      this.anchorWall = this.wall;
    } else this.pausedAt = t;
    this.emit();
  }
  setRate(r: number) {
    if (this.playing) {
      this.anchorPos = this.currentTime;
      this.anchorWall = this.wall;
    }
    this.rate = r;
    this.emit();
  }
  subscribe(l: ClockListener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  private emit() {
    for (const l of this.listeners) l();
  }
}

const L = 60; // 输出延迟（ms，墙钟）

function setup(latency = L) {
  const raw = new FakeRawClock();
  const heard = new HeardClock(raw, () => latency);
  return { raw, heard };
}

describe('HeardClock：暂停中 ≡ 原始时钟', () => {
  it('暂停 / seek 时与原始时钟完全一致（编辑位置精确）', () => {
    const { raw, heard } = setup();
    expect(heard.currentTime).toBe(0);
    heard.seek(1234);
    expect(heard.currentTime).toBe(1234);
    expect(raw.currentTime).toBe(1234);
    expect(heard.isPlaying).toBe(false);
  });
});

describe('HeardClock：播放中跟随可闻位置', () => {
  it('起播后先停在起点等声音出来（不回跳），之后 = raw − 延迟', () => {
    const { raw, heard } = setup();
    heard.seek(1000);
    raw.play();
    expect(heard.isPlaying).toBe(true);
    raw.wall = 30;
    expect(heard.currentTime).toBe(1000); // raw 1030 − 60 = 970 < 起点 → 停在 1000
    raw.wall = 60;
    expect(heard.currentTime).toBe(1000);
    raw.wall = 500;
    expect(heard.currentTime).toBe(1500 - L);
  });

  it('播放中 seek：停在目标处等声音出来，再跟随', () => {
    const { raw, heard } = setup();
    raw.play();
    raw.wall = 1000;
    expect(heard.currentTime).toBe(1000 - L);
    heard.seek(5000);
    raw.wall = 1020;
    expect(heard.currentTime).toBe(5000);
    raw.wall = 1200;
    expect(heard.currentTime).toBe(5200 - L);
  });

  it('延迟按播放速率换算成谱面毫秒（rate 0.5 → 延迟 × 0.5）', () => {
    const { raw, heard } = setup();
    raw.setRate(0.5);
    raw.play();
    raw.wall = 1000;
    expect(heard.currentTime).toBe(500 - L * 0.5);
  });

  it('延迟实时读取（设备切换后立即生效）', () => {
    let lat = 60;
    const raw = new FakeRawClock();
    const heard = new HeardClock(raw, () => lat);
    raw.play();
    raw.wall = 1000;
    expect(heard.currentTime).toBe(940);
    lat = 150; // 例如换成蓝牙耳机
    expect(heard.currentTime).toBe(850);
  });
});

describe('HeardClock：暂停停在可闻位置（不前跳）', () => {
  it('pause → 原始时钟回拨到暂停瞬间的可闻位置，两者一致', () => {
    const { raw, heard } = setup();
    raw.play();
    raw.wall = 2000;
    const seen = heard.currentTime; // 1940
    heard.pause();
    expect(heard.isPlaying).toBe(false);
    expect(heard.currentTime).toBe(seen);
    expect(raw.currentTime).toBe(seen);
  });

  it('起播后立刻暂停（声音还没出来）→ 停回起点', () => {
    const { raw, heard } = setup();
    heard.seek(3000);
    raw.play();
    raw.wall = 20;
    heard.pause();
    expect(raw.currentTime).toBe(3000);
  });

  it('未在播放时 pause 无副作用', () => {
    const { raw, heard } = setup();
    heard.seek(800);
    heard.pause();
    expect(raw.currentTime).toBe(800);
  });
});

describe('HeardClock：变速时画面连续', () => {
  it('setRate 前后可闻位置连续（不前跳），之后按新速率跟随', () => {
    const { raw, heard } = setup();
    raw.play();
    raw.wall = 2000;
    const before = heard.currentTime; // 1940
    heard.setRate(0.5);
    expect(heard.currentTime).toBe(before);
    expect(heard.playbackRate).toBe(0.5);
    raw.wall = 2200; // raw = 2000 + 200×0.5 = 2100；2100 − 60×0.5 = 2070 > 1940
    expect(heard.currentTime).toBe(2100 - L * 0.5);
  });

  it('暂停中 setRate 只改速率', () => {
    const { raw, heard } = setup();
    heard.seek(500);
    heard.setRate(2);
    expect(raw.playbackRate).toBe(2);
    expect(heard.currentTime).toBe(500);
  });
});

describe('HeardClock：转发', () => {
  it('play / subscribe 转发到原始时钟', () => {
    const { raw, heard } = setup();
    let n = 0;
    const off = heard.subscribe(() => n++);
    heard.play();
    expect(raw.isPlaying).toBe(true);
    expect(n).toBe(1);
    off();
    heard.seek(10);
    expect(n).toBe(1);
  });
});

// ---------------------------------------------------------------------------

interface FakeCtx {
  currentTime: number;
  baseLatency?: number;
  outputLatency?: number;
  getOutputTimestamp?: () => { contextTime?: number; performanceTime?: number };
}

describe('OutputLatencyTracker', () => {
  function sampler(reported = 0, graph = 0) {
    let now = 1000;
    let ctx: FakeCtx = {
      currentTime: 1, outputLatency: reported / 1000,
      getOutputTimestamp: () => ({ contextTime: 1, performanceTime: now }),
    };
    const tracker = new OutputLatencyTracker(() => ctx, { now: () => now, graphLatencyMs: () => graph });
    return (lag: number, replaceContext = false) => {
      if (replaceContext) ctx = { ...ctx };
      now += 50;
      ctx.currentTime = 1 + lag / 1000;
      return tracker.read();
    };
  }

  it('上报偏差过大：冷启动直接回退并叠加一次图延迟', () => {
    expect(sampler(50, 4)(500)).toBeCloseTo(54);
  });

  it('上报偏差过大：单次保留 EMA，连续异常回退并叠加一次图延迟', () => {
    const read = sampler(50, 4);
    expect(read(60)).toBeCloseTo(64);
    expect(read(500)).toBeCloseTo(64);
    expect(read(80)).toBeCloseTo(66);
    expect(read(500)).toBeCloseTo(66);
    for (let i = 0; i < 5; i++) expect(read(500)).toBeCloseTo(54);
    expect(read(90)).toBeCloseTo(94);
  });

  it('差值恰好 40ms 仍走 EMA，候选聚簇含 40ms 边界', () => {
    const read = sampler();
    read(60);
    expect(read(100)).toBeCloseTo(64);
    expect(read(150)).toBeCloseTo(64);
    expect(read(190)).toBeCloseTo(64);
    expect(read(170)).toBeCloseTo(170);
  });

  it('滑动窗口保留仍可成簇的最近两次尖峰', () => {
    const read = sampler();
    for (const lag of [60, 150, 180, 210]) expect(read(lag)).toBeCloseTo(60);
    expect(read(195)).toBeCloseTo(195);
  });

  it('高延迟设备按上报值的 1.5 倍放宽偏差，超限仍拒绝', () => {
    expect(sampler(200)(500)).toBeCloseTo(500);
    expect(sampler(200)(501)).toBeCloseTo(200);
  });

  it('无上报时也隔离尖峰，升降阶跃各需连续三次同向聚簇', () => {
    const read = sampler();
    expect(read(60)).toBeCloseTo(60);
    for (const lag of [500, 510, 60, 300, 310]) expect(read(lag)).toBeCloseTo(60);
    expect(read(305)).toBeCloseTo(305);
    expect(read(60)).toBeCloseTo(305);
    expect(read(60)).toBeCloseTo(305);
    expect(read(60)).toBeCloseTo(60);
    expect(read(80)).toBeCloseTo(62);
  });

  it('反向尖峰打断确认，恢复到 EMA 附近也清空候选', () => {
    const read = sampler();
    for (const lag of [150, 60, 60, 210, 210, 150, 210, 210]) expect(read(lag)).toBeCloseTo(150);
    expect(read(210)).toBeCloseTo(210);
  });

  it('上报偏差异常打断设备切换，合法尖峰也打断连续偏差', () => {
    const read = sampler(60);
    for (const lag of [70, 140, 140, 500, 140, 500, 140, 140]) expect(read(lag)).toBeCloseTo(70);
    expect(read(140)).toBeCloseTo(140);
  });

  it.each([0, -1, NaN, Infinity, 1001])('非法 lag %s 清空 EMA 和待确认的尖峰', lag => {
    const read = sampler();
    read(60); read(150); read(150);
    expect(read(lag)).toBe(0);
    expect(read(70)).toBeCloseTo(70);
    expect(read(150)).toBeCloseTo(70);
  });

  it('更换 context 后不继承旧设备的采样和确认计数', () => {
    const read = sampler(50);
    read(70); read(140); read(140);
    expect(read(80, true)).toBeCloseTo(80);
    expect(read(140)).toBeCloseTo(80);
    read(500);
    expect(read(90, true)).toBeCloseTo(90);
    expect(read(500)).toBeCloseTo(90);
  });

  it('无 getOutputTimestamp → 浏览器上报 base + output（秒 → 毫秒）', () => {
    const ctx: FakeCtx = { currentTime: 1, baseLatency: 0.01, outputLatency: 0.05 };
    const t = new OutputLatencyTracker(() => ctx, { now: () => 0 });
    expect(t.read()).toBeCloseTo(60, 6);
  });

  it('无 context / 字段缺失 / 非法值 → 0', () => {
    expect(new OutputLatencyTracker(() => null, { now: () => 0 }).read()).toBe(0);
    const ctx: FakeCtx = { currentTime: 1, baseLatency: Number.NaN, outputLatency: -1 };
    expect(new OutputLatencyTracker(() => ctx, { now: () => 0 }).read()).toBe(0);
  });

  it('getOutputTimestamp 实测：可闻滞后 = 渲染头 − 正在出声的 context 时间（按 performance 时间外推）', () => {
    let perf = 1000;
    // 正在出声的是 context 时间 9.950s（perf 990 时），此刻 perf 1000 → 外推 9.960s；渲染头 10.020s → 滞后 60ms。
    const ctx: FakeCtx = {
      get currentTime() { return 10.02 + (perf - 1000) / 1000; },
      baseLatency: 0.01,
      outputLatency: 0.02,
      getOutputTimestamp: () => ({ contextTime: 9.95 + (perf - 1000) / 1000, performanceTime: perf - 10 }),
    };
    const t = new OutputLatencyTracker(() => ctx, { now: () => perf });
    expect(t.read()).toBeCloseTo(60, 6);
    perf += 1000;
    expect(t.read()).toBeCloseTo(60, 0); // 稳定
  });

  it('实测值 EMA 平滑（单次抖动不会让画面跳）', () => {
    let perf = 1000;
    let lagMs = 60;
    const ctx: FakeCtx = {
      get currentTime() {
        return 10 + lagMs / 1000;
      },
      getOutputTimestamp: () => ({ contextTime: 10, performanceTime: perf }),
    };
    const t = new OutputLatencyTracker(() => ctx, { now: () => perf });
    expect(t.read()).toBeCloseTo(60, 6);
    perf += 100;
    lagMs = 80; // 单帧跳到 80
    const v = t.read();
    expect(v).toBeGreaterThan(60);
    expect(v).toBeLessThan(70);
  });

  it('getOutputTimestamp 未就绪（contextTime 0）或结果不合理 → 回退上报值', () => {
    const ctx: FakeCtx = {
      currentTime: 5,
      baseLatency: 0.01,
      outputLatency: 0.04,
      getOutputTimestamp: () => ({ contextTime: 0, performanceTime: 0 }),
    };
    expect(new OutputLatencyTracker(() => ctx, { now: () => 100 }).read()).toBeCloseTo(50, 6);
    const bad: FakeCtx = { ...ctx, getOutputTimestamp: () => ({ contextTime: 9, performanceTime: 100 }) }; // 出声时间在渲染头之后（负滞后）
    expect(new OutputLatencyTracker(() => bad, { now: () => 100 }).read()).toBeCloseTo(50, 6);
  });

  it('采样节流：50ms 内重复读取不重新采样', () => {
    let calls = 0;
    const ctx: FakeCtx = {
      currentTime: 10.06,
      getOutputTimestamp: () => {
        calls++;
        return { contextTime: 10, performanceTime: 0 };
      },
    };
    let perf = 0;
    const t = new OutputLatencyTracker(() => ctx, { now: () => perf });
    t.read();
    perf = 10;
    t.read();
    perf = 49;
    t.read();
    expect(calls).toBe(1);
    perf = 60;
    t.read();
    expect(calls).toBe(2);
  });

  it('实际主总线路由切换后立即更新图内延迟，回退时清零', () => {
    const ctx: FakeCtx = { currentTime: 1, baseLatency: .01, outputLatency: .05 };
    let graphMs = 0;
    const tracker = new OutputLatencyTracker(() => ctx, { now: () => 0, graphLatencyMs: () => graphMs });
    expect(tracker.read()).toBeCloseTo(60);
    graphMs = 256000 / 48000;
    expect(tracker.read()).toBeCloseTo(65.333333);
    graphMs = 0;
    expect(tracker.read()).toBeCloseTo(60);
  });

  it('叠加图内延迟（主总线）：异步测得后加到总延迟上', async () => {
    const ctx: FakeCtx & { sampleRate: number } = { currentTime: 1, baseLatency: 0.01, outputLatency: 0.05, sampleRate: 48000 };
    let resolve: (v: number) => void = () => {};
    const t = new OutputLatencyTracker(() => ctx, {
      now: () => 0,
      measureGraphLatencyMs: () => new Promise<number>((r) => (resolve = r)),
    });
    expect(t.read()).toBeCloseTo(60, 6); // 测量未完成前不加
    resolve(4);
    await Promise.resolve();
    await Promise.resolve();
    expect(t.read()).toBeCloseTo(64, 6);
  });
});

// ---------------------------------------------------------------------------
// 滚轮平滑跳转：播放与暂停均过渡300ms；播放目标继续按可闻时间推进，大于5秒保留直接跳转。
// ---------------------------------------------------------------------------

describe('HeardClock.seekSmoothly', () => {
  const outQuint = (t: number) => 1 - Math.pow(1 - t, 5);
  function setupSmooth(latency = 0) {
    const raw = new FakeRawClock();
    let perf = 1000;
    const heard = new HeardClock(raw, () => latency, () => perf);
    return { raw, heard, advance: (ms: number) => { perf += ms; raw.wall += ms; } };
  }

  function setupPlayingSmooth(rate = 1) {
    const setup = setupSmooth(60);
    setup.raw.seek(1000);
    setup.raw.setRate(rate);
    setup.raw.play();
    setup.advance(1000); // 输出延迟已过，进入稳定的可闻时钟区间。
    return setup;
  }

  it('暂停中：原始时钟立即到目标；画面 300ms OutQuint 滑过去；targetTime 恒为目标', () => {
    const { raw, heard, advance } = setupSmooth();
    heard.seek(1000);
    heard.seekSmoothly(2000);
    expect(raw.currentTime).toBe(2000);
    expect(heard.targetTime).toBe(2000);
    expect(heard.currentTime).toBe(1000);
    expect(heard.seekAnimating).toBe(true);
    advance(150);
    expect(heard.currentTime).toBeCloseTo(1000 + 1000 * outQuint(0.5), 6);
    expect(heard.targetTime).toBe(2000);
    advance(150);
    expect(heard.currentTime).toBe(2000);
  });

  it('连续滚动：新动画从当前动画位置出发，目标按 targetTime 累加（调用方用 targetTime 算下一格）', () => {
    const { heard, advance } = setupSmooth();
    heard.seekSmoothly(500);
    advance(100);
    const mid = heard.currentTime;
    heard.seekSmoothly(heard.targetTime + 500);
    expect(heard.targetTime).toBe(1000);
    expect(heard.currentTime).toBeCloseTo(mid, 6);
    advance(300);
    expect(heard.currentTime).toBe(1000);
  });

  it('播放中向前滚动保留当前画面，原音频立即定位并持续播放；不逐帧重建音频', () => {
    const { raw, heard, advance } = setupPlayingSmooth();
    const from = heard.currentTime;
    expect(from).toBe(1940); // raw2000，扣除60ms输出延迟。
    const seek = vi.spyOn(raw, 'seek');
    heard.seekSmoothly(3000);
    expect(raw.currentTime).toBe(3000);
    expect(raw.isPlaying).toBe(true);
    expect(heard.isPlaying).toBe(true);
    expect(heard.currentTime).toBeCloseTo(from, 9);
    expect(heard.seekAnimating).toBe(true);
    advance(30);
    expect(heard.currentTime).toBeGreaterThan(from);
    expect(heard.currentTime).toBeLessThan(heard.targetTime);
    advance(70);
    expect(raw.currentTime).toBe(3100);
    expect(heard.currentTime).toBeGreaterThan(from);
    expect(heard.currentTime).toBeLessThan(heard.targetTime);
    advance(250);
    expect(raw.currentTime).toBe(3350);
    expect(raw.isPlaying).toBe(true);
    expect(seek).toHaveBeenCalledExactlyOnceWith(3000);
  });

  it('播放中向后滚动也从当前画面连续退回，动画中可以高于实际音频位置', () => {
    const { raw, heard, advance } = setupPlayingSmooth();
    const from = heard.currentTime;
    heard.seekSmoothly(1000);
    expect(raw.currentTime).toBe(1000);
    expect(heard.currentTime).toBeCloseTo(from, 9);
    advance(75);
    expect(heard.currentTime).toBeLessThan(from);
    expect(heard.currentTime).toBeGreaterThan(heard.targetTime);
    expect(raw.currentTime).toBe(1075);
    advance(225);
    expect(heard.currentTime).toBeCloseTo(1240, 9); // 1000 +300 −60。
    expect(raw.isPlaying).toBe(true);
  });

  it('播放中的targetTime按准确可闻时间推进，连续滚轮不能按动画中间值少走', () => {
    const { raw, heard, advance } = setupPlayingSmooth();
    heard.seekSmoothly(3000);
    advance(100);
    expect(raw.currentTime).toBe(3100);
    expect(heard.targetTime).toBe(3040);
    expect(heard.currentTime).toBeLessThan(heard.targetTime);
    const beforeRetarget = heard.currentTime;
    heard.seekSmoothly(heard.targetTime + 500);
    expect(raw.currentTime).toBe(3540);
    expect(heard.targetTime).toBe(3540);
    expect(heard.currentTime).toBeCloseTo(beforeRetarget, 9);
    advance(100);
    expect(heard.targetTime).toBe(3580);
    expect(heard.currentTime).toBeGreaterThan(beforeRetarget);
    advance(200);
    expect(heard.currentTime).toBe(3780);
  });

  it('300ms结束时接上移动的可闻时钟，跟随宽限结束也不回到静态目标', () => {
    const { raw, heard, advance } = setupPlayingSmooth();
    heard.seekSmoothly(3000);
    advance(299);
    const beforeFinish = heard.currentTime;
    advance(1);
    expect(heard.currentTime).toBe(3240);
    expect(heard.currentTime - beforeFinish).toBeCloseTo(1, 5);
    expect(heard.seekAnimating).toBe(true);
    advance(50);
    expect(heard.currentTime).toBe(3290);
    expect(heard.seekAnimating).toBe(true);
    advance(20);
    expect(heard.seekAnimating).toBe(false);
    expect(heard.currentTime).toBe(raw.currentTime - 60);
    expect(heard.targetTime).toBe(raw.currentTime - 60);
  });

  it('后台整段动画没有采样帧，下一次读取仍接上实际播放进度', () => {
    const { raw, heard, advance } = setupPlayingSmooth();
    heard.seekSmoothly(3000);
    advance(1000); // 不读取currentTime或seekAnimating。
    expect(heard.targetTime).toBe(3940);
    expect(heard.currentTime).toBe(raw.currentTime - 60);
    expect(heard.seekAnimating).toBe(false);
  });

  it('向后过渡中暂停停在当前看到的位置，即使视觉位置晚于原音频位置', () => {
    const { raw, heard, advance } = setupPlayingSmooth();
    heard.seekSmoothly(1000);
    advance(75);
    const visual = heard.currentTime;
    expect(visual).toBeGreaterThan(raw.currentTime);
    heard.pause();
    expect(raw.isPlaying).toBe(false);
    expect(heard.seekAnimating).toBe(false);
    expect(raw.currentTime).toBeCloseTo(visual, 9);
    expect(heard.currentTime).toBeCloseTo(visual, 9);
    advance(1000);
    expect(heard.currentTime).toBeCloseTo(visual, 9);
    expect(heard.targetTime).toBeCloseTo(visual, 9);
  });

  it('向前过渡中暂停同样冻结当前画面，不跳到已提前定位的音频目标', () => {
    const { raw, heard, advance } = setupPlayingSmooth();
    heard.seekSmoothly(3000);
    advance(75);
    const visual = heard.currentTime;
    expect(visual).toBeLessThan(raw.currentTime);
    heard.pause();
    expect(raw.isPlaying).toBe(false);
    expect(heard.seekAnimating).toBe(false);
    expect(raw.currentTime).toBeCloseTo(visual, 9);
    advance(300);
    expect(heard.currentTime).toBeCloseTo(visual, 9);
  });

  it('过渡中变速保持当前画面连续，不重复叠加跳转偏移，仍在原300ms边界结束', () => {
    const { raw, heard, advance } = setupPlayingSmooth();
    heard.seekSmoothly(3000);
    advance(100);
    const visual = heard.currentTime;
    expect(heard.targetTime).toBe(3040);
    heard.setRate(0.5);
    expect(heard.currentTime).toBeCloseTo(visual, 9);
    expect(heard.seekAnimating).toBe(true);
    expect(raw.playbackRate).toBe(0.5);
    advance(30);
    expect(heard.targetTime).toBe(3070); // 管线中尚有旧1x速内容。
    expect(heard.currentTime).toBeGreaterThan(visual);
    advance(30);
    expect(heard.targetTime).toBe(3100); // 60ms后接上新0.5x速内容。
    advance(140);
    expect(raw.currentTime).toBe(3200);
    expect(heard.currentTime).toBe(3170);
    expect(heard.currentTime).toBe(heard.targetTime);
    expect(raw.isPlaying).toBe(true);
  });

  it('播放中的普通直接seek取消过渡，保留原即时定位语义', () => {
    const { raw, heard, advance } = setupPlayingSmooth();
    heard.seekSmoothly(3000);
    advance(70);
    expect(heard.seekAnimating).toBe(true);
    heard.seek(5000);
    expect(heard.seekAnimating).toBe(false);
    expect(heard.currentTime).toBe(5000);
    expect(raw.isPlaying).toBe(true);
    advance(100);
    expect(heard.currentTime).toBe(5040);
  });

  it('播放中超过5秒的距离保留直接跳，不产生残留过渡', () => {
    const { raw, heard, advance } = setupPlayingSmooth();
    heard.seekSmoothly(9000);
    expect(heard.seekAnimating).toBe(false);
    expect(heard.currentTime).toBe(9000);
    expect(raw.isPlaying).toBe(true);
    advance(100);
    expect(heard.currentTime).toBe(9040);
  });

  it.each([0.5, 2])('固定%ix速播放时，300ms是墙钟时长，结束按对应速率和延迟接回音频', rate => {
    const { raw, heard, advance } = setupPlayingSmooth(rate);
    const from = heard.currentTime;
    heard.seekSmoothly(4000);
    expect(heard.currentTime).toBeCloseTo(from, 9);
    advance(50);
    expect(heard.currentTime).toBeGreaterThan(from);
    expect(heard.currentTime).toBeLessThan(heard.targetTime);
    expect(heard.targetTime).toBe(4000); // 60ms输出延迟的起播等待尚未结束。
    advance(250);
    expect(raw.currentTime).toBe(4000 + 300 * rate);
    expect(heard.currentTime).toBe(4000 + (300 - 60) * rate);
    expect(heard.targetTime).toBe(heard.currentTime);
    expect(raw.isPlaying).toBe(true);
  });

  it('距离 > 5000ms → 直接跳（lazer smooth_seek_max_proximity）', () => {
    const { heard } = setupSmooth();
    heard.seekSmoothly(8000);
    expect(heard.currentTime).toBe(8000);
    expect(heard.seekAnimating).toBe(false);
  });

  it('其他时钟事件（普通 seek / 播放）→ 立即结束动画', () => {
    const { raw, heard, advance } = setupSmooth();
    heard.seekSmoothly(1000);
    advance(50);
    heard.seek(4000);
    expect(heard.currentTime).toBe(4000);
    expect(heard.seekAnimating).toBe(false);
    heard.seekSmoothly(4500);
    advance(50);
    raw.play();
    expect(heard.seekAnimating).toBe(false);
  });

  it('seekSerial：每次 seekSmoothly 递增（含直接跳的分支；时间轴据此补帧落到目标）', () => {
    const { raw, heard } = setupSmooth();
    expect(heard.seekSerial).toBe(0);
    heard.seekSmoothly(1000);
    expect(heard.seekSerial).toBe(1);
    heard.seekSmoothly(9000);
    expect(heard.seekSerial).toBe(2);
    raw.play();
    heard.seekSmoothly(9500);
    expect(heard.seekSerial).toBe(3);
    heard.seek(100);
    expect(heard.seekSerial).toBe(3);
  });

  it('动画结束后再保持一小段「跟随」窗口（时间轴最后一帧对齐到精确目标）', () => {
    const { heard, advance } = setupSmooth();
    heard.seekSmoothly(1000);
    advance(310);
    expect(heard.currentTime).toBe(1000);
    expect(heard.seekAnimating).toBe(true);
    advance(100);
    expect(heard.seekAnimating).toBe(false);
  });
});
