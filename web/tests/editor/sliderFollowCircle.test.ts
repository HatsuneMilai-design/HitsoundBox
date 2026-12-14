import { describe, expect, it } from 'vitest';
import {
  sliderFollowCircleStateAt,
  sliderPathProgressAt,
  type SliderFollowEvent,
} from '@/editor/playfield/sliderFollowCircle';

const START = 1000;
const END = 3000;
const ease = (progress: number) => 1 - (1 - progress) ** 5;
const tick = (time: number): SliderFollowEvent => ({ type: 'tick', time });
const repeat = (time: number): SliderFollowEvent => ({ type: 'repeat', time });

describe('sliderFollowCircleStateAt：Argon autoplay 跟随圈', () => {
  it('起点前不可见；按住从 scale1／alpha0 开始，经300ms OutQuint到2.4／1', () => {
    expect(sliderFollowCircleStateAt(START - 1, START, END)).toBeNull();
    expect(sliderFollowCircleStateAt(START, START, END)).toEqual({ alpha: 0, scale: 1 });
    const halfway = sliderFollowCircleStateAt(START + 150, START, END)!;
    expect(halfway.alpha).toBeCloseTo(0.96875, 12);
    expect(halfway.scale).toBeCloseTo(1 + 1.4 * 0.96875, 12);
    expect(sliderFollowCircleStateAt(START + 300, START, END)).toEqual({ alpha: 1, scale: 2.4 });
    expect(sliderFollowCircleStateAt(END - 1, START, END)).toEqual({ alpha: 1, scale: 2.4 });
  });

  it('初始缩放尚未达到2.4的98%时，早tick不打断原淡入', () => {
    const earlyTick = [tick(START + 100)];
    for (const sinceStart of [99, 100, 120, 150, 220, 400]) {
      expect(sliderFollowCircleStateAt(START + sinceStart, START, END, earlyTick))
        .toEqual(sliderFollowCircleStateAt(START + sinceStart, START, END));
    }
  });

  it('已达到门槛但仍在300ms按住动画中时，tick从当前缩放连续放大', () => {
    const events = [tick(START + 150)];
    const atTickScale = 1 + 1.4 * ease(0.5);
    expect(atTickScale).toBeGreaterThanOrEqual(2.4 * 0.98);
    expect(sliderFollowCircleStateAt(START + 150, START, END, events)!.scale).toBeCloseTo(atTickScale, 12);
    const after = sliderFollowCircleStateAt(START + 170, START, END, events)!;
    expect(after.scale).toBeCloseTo(atTickScale + (2.4 * 1.08 - atTickScale) * ease(0.5), 12);
    expect(after.alpha).toBeCloseTo(ease(170 / 300), 12); // 脉动不重启透明度。
  });

  it.each(['tick', 'repeat'] as const)('%s 用40ms放大到1.08倍，再用200ms回到2.4', type => {
    const eventAt = START + 500, events = [{ type, time: eventAt }];
    expect(sliderFollowCircleStateAt(eventAt, START, END, events)!.scale).toBe(2.4);
    expect(sliderFollowCircleStateAt(eventAt + 20, START, END, events)!.scale)
      .toBeCloseTo(2.4 + 0.192 * ease(0.5), 12);
    expect(sliderFollowCircleStateAt(eventAt + 40, START, END, events)!.scale).toBeCloseTo(2.592, 12);
    expect(sliderFollowCircleStateAt(eventAt + 140, START, END, events)!.scale)
      .toBeCloseTo(2.592 - 0.192 * ease(0.5), 12);
    expect(sliderFollowCircleStateAt(eventAt + 240, START, END, events)).toEqual({ alpha: 1, scale: 2.4 });
  });

  it('密集事件打断上一轮回弹，从事件当时的实际缩放重新脉动，不跳变', () => {
    const firstAt = START + 500, nextAt = firstAt + 60;
    const firstOnly = [tick(firstAt)], interrupted = [tick(firstAt), repeat(nextAt)];
    const atInterruption = 2.592 - 0.192 * ease(20 / 200);
    expect(sliderFollowCircleStateAt(nextAt, START, END, firstOnly)!.scale).toBeCloseTo(atInterruption, 12);
    expect(sliderFollowCircleStateAt(nextAt, START, END, interrupted)!.scale).toBeCloseTo(atInterruption, 12);
    expect(sliderFollowCircleStateAt(nextAt + 20, START, END, interrupted)!.scale)
      .toBeCloseTo(atInterruption + (2.592 - atInterruption) * ease(0.5), 12);
    expect(sliderFollowCircleStateAt(nextAt + 20, START, END, interrupted)!.scale)
      .toBeGreaterThan(sliderFollowCircleStateAt(nextAt + 20, START, END, firstOnly)!.scale);
  });

  it('结束时松开，透明度150ms与缩放300ms并发；不是36ms提前尾判定', () => {
    const events: SliderFollowEvent[] = [{ type: 'legacyLastTick', time: END - 36 }, { type: 'tail', time: END }];
    expect(sliderFollowCircleStateAt(END - 1, START, END, events)).toEqual({ alpha: 1, scale: 2.4 });
    expect(sliderFollowCircleStateAt(END, START, END, events)).toEqual({ alpha: 1, scale: 2.4 });
    const halfway = sliderFollowCircleStateAt(END + 75, START, END, events)!;
    expect(halfway.alpha).toBeCloseTo(1 - ease(0.5), 12);
    expect(halfway.scale).toBeCloseTo(2.4 - 1.4 * ease(0.25), 12);
    expect(sliderFollowCircleStateAt(END + 149.999, START, END)!.alpha).toBeGreaterThanOrEqual(0);
    expect(sliderFollowCircleStateAt(END + 150, START, END)).toBeNull();
    expect(sliderFollowCircleStateAt(END + 300, START, END)).toBeNull();
  });

  it('短滑条在按住淡入中结束，从当时alpha和scale结束，无满幅闪现', () => {
    const end = START + 100;
    const endAlpha = ease(1 / 3), endScale = 1 + 1.4 * endAlpha;
    const atEnd = sliderFollowCircleStateAt(end, START, end)!;
    expect(atEnd.alpha).toBeCloseTo(endAlpha, 12);
    expect(atEnd.scale).toBeCloseTo(endScale, 12);
    const after = sliderFollowCircleStateAt(end + 75, START, end)!;
    expect(after.alpha).toBeCloseTo(endAlpha * (1 - ease(0.5)), 12);
    expect(after.scale).toBeCloseTo(endScale + (1 - endScale) * ease(0.25), 12);
  });

  it('滑条在脉动放大中结束，松开缩放从该帧连续起算', () => {
    const end = START + 520, events = [tick(START + 500)];
    const endScale = 2.4 + 0.192 * ease(0.5);
    expect(sliderFollowCircleStateAt(end, START, end, events)!.scale).toBeCloseTo(endScale, 12);
    const after = sliderFollowCircleStateAt(end + 75, START, end, events)!;
    expect(after.alpha).toBeCloseTo(1 - ease(0.5), 12);
    expect(after.scale).toBeCloseTo(endScale + (1 - endScale) * ease(0.25), 12);
  });

  it('向后跳转不继承未来事件，事件表不改变；非法和范围外事件无影响', () => {
    const events = Object.freeze([
      Object.freeze(tick(START + 100)), Object.freeze(tick(START + 500)), Object.freeze(repeat(START + 700)),
    ]);
    const earlier = sliderFollowCircleStateAt(START + 520, START, END, events);
    sliderFollowCircleStateAt(END + 60, START, END, events);
    sliderFollowCircleStateAt(START + 800, START, END, events);
    expect(sliderFollowCircleStateAt(START + 520, START, END, events)).toEqual(earlier);
    const ignored: SliderFollowEvent[] = [tick(NaN), tick(START - 100), { type: 'head', time: START }, tick(END + 10)];
    expect(sliderFollowCircleStateAt(START + 520, START, END, ignored))
      .toEqual(sliderFollowCircleStateAt(START + 520, START, END));
  });

  it('零时长和非法时间不产生可绘制状态或NaN', () => {
    expect(sliderFollowCircleStateAt(START, START, START)).toBeNull();
    expect(sliderFollowCircleStateAt(START + 1, START, START)).toBeNull();
    expect(sliderFollowCircleStateAt(START, START, START - 1)).toBeNull();
    expect(sliderFollowCircleStateAt(NaN, START, END)).toBeNull();
    expect(sliderFollowCircleStateAt(START, START, Infinity)).toBeNull();
  });
});

describe('sliderPathProgressAt：球与跟随圈共用路径进度', () => {
  it('起点之前固定起点；每个折返边界连续，正反程位置一致', () => {
    const start = 1000, end = 4000, spans = 3;
    expect(sliderPathProgressAt(0, start, end, spans)).toBe(0);
    expect(sliderPathProgressAt(start, start, end, spans)).toBe(0);
    expect(sliderPathProgressAt(1500, start, end, spans)).toBeCloseTo(0.5, 12);
    expect(sliderPathProgressAt(2500, start, end, spans)).toBeCloseTo(0.5, 12);
    expect(sliderPathProgressAt(3500, start, end, spans)).toBeCloseTo(0.5, 12);
    for (const [time, endpoint] of [[2000, 1], [3000, 0]]) {
      expect(sliderPathProgressAt(time, start, end, spans)).toBe(endpoint);
      expect(sliderPathProgressAt(time - 1e-5, start, end, spans)).toBeCloseTo(endpoint, 6);
      expect(sliderPathProgressAt(time + 1e-5, start, end, spans)).toBeCloseTo(endpoint, 6);
    }
  });

  it.each([1, 2, 3, 4])('%i段滑条结束及结束动画期间停在正确的奇偶落点', spanCount => {
    for (const time of [END, END + 1, END + 75, END + 150, END + 10000]) {
      expect(sliderPathProgressAt(time, START, END, spanCount)).toBe(spanCount % 2);
    }
  });

  it('零时长按最终落点处理；无效输入安全退到起点', () => {
    expect(sliderPathProgressAt(START - 1, START, START, 1)).toBe(0);
    expect(sliderPathProgressAt(START, START, START, 1)).toBe(1);
    expect(sliderPathProgressAt(START, START, START, 2)).toBe(0);
    for (const spanCount of [0, -1, 1.5, NaN, Infinity]) {
      expect(sliderPathProgressAt(START + 10, START, END, spanCount)).toBe(0);
    }
    expect(sliderPathProgressAt(NaN, START, END, 2)).toBe(0);
    expect(sliderPathProgressAt(START, START, Infinity, 2)).toBe(0);
    expect(sliderPathProgressAt(START, START, START - 1, 1)).toBe(0);
    expect(sliderPathProgressAt(9e307, -1e308, 1e308, 3)).toBe(0);
  });
});
