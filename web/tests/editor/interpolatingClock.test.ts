// 2026-10-08 插值时钟（修「播放时时间轴定位线 / 细分线有残影」）：audio/interpolatingClock.ts。
// 根因：AudioContext.currentTime 按音频回调成块更新（Chrome / Windows 实测每跳 10.67ms），画面每帧（16.67ms）推进
// 忽大忽小（6.7–21.6ms）→ 时间轴内容顿挫、竖线出现残影。对照 osu-framework InterpolatingFramedClock：
// 播放中按高精度计时器连续推进（墙钟 × rate），以 DriftRecoveryHalfLife = 50ms 连续阻尼拉向源时钟；
// 偏差 > AllowableErrorMilliseconds（1000/60×2 ≈ 33.3ms，× rate）→ 直接对齐源；读数不倒退；暂停 ≡ 源。

import { describe, expect, it } from 'vitest';
import type { ClockListener } from '@/editor/core/editorClock';
import {
  ALLOWABLE_ERROR_MS,
  DRIFT_RECOVERY_HALF_LIFE_MS,
  InterpolatingClock,
} from '@/editor/audio/interpolatingClock';
import type { HeardClockSource } from '@/editor/audio/heardClock';

/** 假源时钟：按「音频回调块」阶梯推进（每 quantumMs 墙钟跳一次 quantumMs × rate）。 */
class SteppedSource implements HeardClockSource {
  wall = 0;
  quantumMs = 10.67;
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
    if (!this.playing) return this.pausedAt;
    const elapsed = Math.floor((this.wall - this.anchorWall) / this.quantumMs) * this.quantumMs;
    return this.anchorPos + elapsed * this.rate;
  }
  play() {
    this.anchorPos = this.pausedAt;
    this.anchorWall = this.wall;
    this.playing = true;
    this.emit();
  }
  pause() {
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

function setup() {
  const src = new SteppedSource();
  const clock = new InterpolatingClock(src, () => src.wall);
  return { src, clock };
}

/** 按 60fps 推进 n 帧，返回每帧读数增量。 */
function frames(src: SteppedSource, clock: InterpolatingClock, n: number, frameMs = 1000 / 60): number[] {
  const out: number[] = [];
  let prev = clock.currentTime;
  for (let i = 0; i < n; i++) {
    src.wall += frameMs;
    const t = clock.currentTime;
    out.push(t - prev);
    prev = t;
  }
  return out;
}

describe('InterpolatingClock：常量对照 osu-framework', () => {
  it('AllowableErrorMilliseconds = 1000/60×2；DriftRecoveryHalfLife = 50', () => {
    expect(ALLOWABLE_ERROR_MS).toBeCloseTo((1000 / 60) * 2, 9);
    expect(DRIFT_RECOVERY_HALF_LIFE_MS).toBe(50);
  });
});

describe('InterpolatingClock：暂停 ≡ 源', () => {
  it('未播放时读数与源完全一致（seek 立即反映）', () => {
    const { src, clock } = setup();
    expect(clock.currentTime).toBe(0);
    clock.seek(1234);
    expect(clock.currentTime).toBe(1234);
    expect(src.currentTime).toBe(1234);
  });
});

describe('InterpolatingClock：播放中平滑', () => {
  it('源按 10.67ms 阶梯跳动 → 每帧增量稳定在 ~16.67ms（源本身 6–22ms 忽大忽小）', () => {
    const { src, clock } = setup();
    clock.play();
    frames(src, clock, 30); // 预热（进入插值）
    const d = frames(src, clock, 60);
    for (const x of d) {
      expect(x).toBeGreaterThan(14);
      expect(x).toBeLessThan(19.5);
    }
  });

  it('始终贴着源（偏差不超过一个音频块 + 阻尼余量）', () => {
    const { src, clock } = setup();
    clock.play();
    for (let i = 0; i < 120; i++) {
      src.wall += 1000 / 60;
      expect(Math.abs(clock.currentTime - src.currentTime)).toBeLessThan(src.quantumMs + 2);
    }
  });

  it('变速：按 rate 推进（rate 2 → 每帧 ~33ms）', () => {
    const { src, clock } = setup();
    clock.setRate(2);
    clock.play();
    frames(src, clock, 30);
    const d = frames(src, clock, 30);
    const avg = d.reduce((a, b) => a + b, 0) / d.length;
    expect(avg).toBeCloseTo((1000 / 60) * 2, 0);
  });

  it('读数不倒退（源回落少量时保持）', () => {
    const { src, clock } = setup();
    clock.play();
    frames(src, clock, 20);
    const before = clock.currentTime;
    src.wall -= 5; // 源回落（墙钟回拨模拟）
    expect(clock.currentTime).toBeGreaterThanOrEqual(before);
  });

  it('漂移恢复：源持续比插值快（音频设备时钟偏差）→ 读数被拉回源附近', () => {
    const { src, clock } = setup();
    clock.play();
    frames(src, clock, 10);
    // 源突然整体前移 20ms（< 允许误差，不触发直接对齐；无时钟事件）
    const s = src as unknown as { anchorPos: number };
    s.anchorPos += 20;
    for (let i = 0; i < 30; i++) src.wall += 1000 / 60;
    expect(Math.abs(clock.currentTime - src.currentTime)).toBeLessThan(src.quantumMs + 2);
  });
});

describe('InterpolatingClock：对齐（snap）', () => {
  it('时钟事件（seek / play / pause / 变速）→ 立即等于源', () => {
    const { src, clock } = setup();
    clock.play();
    frames(src, clock, 20);
    clock.seek(50000);
    expect(clock.currentTime).toBe(src.currentTime);
    frames(src, clock, 5);
    clock.pause();
    expect(clock.currentTime).toBe(src.currentTime);
  });

  it('无事件的大跳变（> 允许误差）→ 直接对齐源', () => {
    const { src, clock } = setup();
    clock.play();
    frames(src, clock, 20);
    const s = src as unknown as { anchorPos: number };
    s.anchorPos += 500;
    src.wall += 1000 / 60;
    expect(clock.currentTime).toBe(src.currentTime);
  });
});

describe('InterpolatingClock：转发', () => {
  it('isPlaying / playbackRate / subscribe 转发源', () => {
    const { src, clock } = setup();
    let n = 0;
    clock.subscribe(() => n++);
    clock.play();
    expect(clock.isPlaying).toBe(true);
    clock.setRate(0.5);
    expect(clock.playbackRate).toBe(0.5);
    expect(src.playbackRate).toBe(0.5);
    expect(n).toBe(2);
  });
});
