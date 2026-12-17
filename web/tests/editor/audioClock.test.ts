// audio/audioClock.ts 的锚点数学测试（全注入：假时钟 + 假音频图源）。
// 主时钟公式：positionMs = anchorOffset + (now() − anchorNow) × rate。

import { describe, expect, it, vi } from 'vitest';
import { HeardClock } from '@/editor/audio/heardClock';
import { AudioClock, type AudioSourceHandle } from '@/editor/audio/audioClock';

class FakeSource implements AudioSourceHandle {
  startedAt: number | null = null;
  stopped = false;
  private onEnded: (() => void) | null = null;

  start(offsetMs: number): void {
    this.startedAt = offsetMs;
  }

  stop(): void {
    this.stopped = true;
  }

  setOnEnded(listener: (() => void) | null): void {
    this.onEnded = listener;
  }

  /** 模拟自然播完（stop() 不触发，与真实 AudioBufferSourceNode 的 onended=null 处理对应）。 */
  simulateEnded(): void {
    this.onEnded?.();
  }
}

function setup(trackLength = 60000) {
  let now = 0;
  const sources: FakeSource[] = [];
  let endedCount = 0;
  const clock = new AudioClock({
    now: () => now,
    createSource: () => {
      const s = new FakeSource();
      sources.push(s);
      return s;
    },
    getTrackLength: () => trackLength,
    onEnded: () => {
      endedCount++;
    },
  });
  return {
    clock,
    sources,
    setNow: (t: number) => {
      now = t;
    },
    getEndedCount: () => endedCount,
  };
}

describe('AudioClock 锚点数学', () => {
  it.each([[500, 0], [0, 500], [200, 300]])('创建耗时 %ims，start 耗时 %ims，均不算入播放进度', (createMs, startMs) => {
    let now = 1000;
    const start = vi.fn(() => { now += startMs; });
    const clock = new AudioClock({
      now: () => now, getTrackLength: () => 60000,
      createSource: () => {
        now += createMs;
        return { start, stop: vi.fn(), setOnEnded: vi.fn() };
      },
    });
    clock.setRate(1.5);
    clock.seek(250);
    clock.play();
    expect(clock.currentTime).toBe(250);
    expect(start).toHaveBeenCalledWith(250, 1000 + createMs);
    now += 100;
    expect(clock.currentTime).toBe(400);
  });

  it('原位重锚保留偏移、速率和可闻进度，摘除旧源回调，不发事件也不变更 seekSerial', () => {
    const { clock, setNow, sources, getEndedCount } = setup();
    const heard = new HeardClock(clock, () => 60);
    clock.setAudioOffset(21);
    clock.setRate(0.5);
    clock.seek(-21);
    clock.play();
    setNow(200);
    const serial = clock.seekSerial;
    const listener = vi.fn();
    clock.subscribe(listener);
    expect(heard.currentTime).toBe(49);
    clock.reanchorSource();
    expect(sources[0].stopped).toBe(true);
    sources[0].simulateEnded();
    expect(getEndedCount()).toBe(0);
    expect(sources[1].startedAt).toBe(100);
    expect(clock.currentTime).toBe(79);
    expect(heard.currentTime).toBe(49);
    setNow(220);
    expect(heard.currentTime).toBe(59);
    expect(clock.seekSerial).toBe(serial);
    expect(listener).not.toHaveBeenCalled();
  });

  it('暂停和自然结束后重锚均无效，保留下一次从头重播语义', () => {
    const { clock, setNow, sources } = setup(1000);
    const listener = vi.fn();
    clock.subscribe(listener);
    clock.reanchorSource();
    expect(sources).toHaveLength(0);
    expect(listener).not.toHaveBeenCalled();
    clock.play();
    setNow(1000);
    sources[0].simulateEnded();
    listener.mockClear();
    clock.reanchorSource();
    expect(listener).not.toHaveBeenCalled();
    expect(sources).toHaveLength(1);
    expect(clock.currentTime).toBe(1000);
    expect(clock.seekSerial).toBe(0);
    clock.play();
    expect(clock.currentTime).toBe(0);
    expect(clock.seekSerial).toBe(1);
  });

  it('无轨静默走字也可连续重锚', () => {
    let now = 0;
    const clock = new AudioClock({ now: () => now, createSource: () => null, getTrackLength: () => 0 });
    clock.play();
    now = 200;
    clock.reanchorSource();
    clock.reanchorSource();
    now += 50;
    expect(clock.currentTime).toBe(250);
    expect(clock.seekSerial).toBe(0);
  });

  it('初始：停在 0', () => {
    const { clock } = setup();
    expect(clock.isPlaying).toBe(false);
    expect(clock.currentTime).toBe(0);
  });

  it('play 后随 now 前进；source 从 pausedAt 启动', () => {
    const { clock, sources, setNow } = setup();
    setNow(1000);
    clock.play();
    expect(clock.isPlaying).toBe(true);
    expect(clock.currentTime).toBe(0);
    expect(sources).toHaveLength(1);
    expect(sources[0].startedAt).toBe(0);

    setNow(2000);
    expect(clock.currentTime).toBe(1000);
  });

  it('seek（暂停中）→ play 从该处继续', () => {
    const { clock, sources, setNow } = setup();
    clock.seek(5000);
    expect(clock.currentTime).toBe(5000);
    clock.play();
    expect(sources[0].startedAt).toBe(5000);
    setNow(1500);
    expect(clock.currentTime).toBe(6500);
  });

  it('pause 冻结并停掉 source；再 play 无缝续播（新 source）', () => {
    const { clock, sources, setNow } = setup();
    clock.play();
    setNow(2000);
    clock.pause();
    expect(clock.isPlaying).toBe(false);
    expect(clock.currentTime).toBe(2000);
    expect(sources[0].stopped).toBe(true);

    setNow(9000); // 暂停中时间不走
    expect(clock.currentTime).toBe(2000);

    clock.play();
    expect(sources).toHaveLength(2);
    expect(sources[1].startedAt).toBe(2000);
    setNow(9500);
    expect(clock.currentTime).toBe(2500);
  });

  it('播放中 seek：旧 source 停、新 source 从目标点无缝启动', () => {
    const { clock, sources, setNow } = setup();
    clock.play();
    setNow(1000);
    expect(clock.currentTime).toBe(1000);

    clock.seek(10000);
    expect(clock.isPlaying).toBe(true);
    expect(sources[0].stopped).toBe(true);
    expect(sources[1].startedAt).toBe(10000);
    expect(clock.currentTime).toBe(10000);

    setNow(1500);
    expect(clock.currentTime).toBe(10500);
  });

  it('seek clamp 到 [0, trackLength]（暂停与播放中一致）', () => {
    const { clock, sources } = setup(60000);
    clock.seek(-100);
    expect(clock.currentTime).toBe(0);
    clock.seek(999999);
    expect(clock.currentTime).toBe(60000);

    clock.seek(0);
    clock.play();
    clock.seek(-100);
    expect(clock.currentTime).toBe(0);
    expect(sources[1].startedAt).toBe(0);
    clock.seek(999999);
    expect(clock.currentTime).toBe(60000);
    expect(sources[2].startedAt).toBe(60000);
  });

  it('rate：暂停时设置，播放时按倍速走', () => {
    const { clock, setNow } = setup();
    clock.setRate(0.5);
    expect(clock.playbackRate).toBe(0.5);
    clock.play();
    setNow(1000);
    expect(clock.currentTime).toBe(500);
  });

  it('播放中 setRate：位置连续（重锚），之后按新速率走', () => {
    const { clock, sources, setNow } = setup();
    clock.play();
    setNow(1000);
    expect(clock.currentTime).toBe(1000);

    clock.setRate(2);
    expect(clock.currentTime).toBe(1000); // 重锚瞬间位置不变
    expect(sources[0].stopped).toBe(true);
    expect(sources[1].startedAt).toBe(1000); // 新 source 从当前位置起

    setNow(1500);
    expect(clock.currentTime).toBe(2000); // +500ms × 2
  });

  it('rate clamp 到 [0.25, 2]；非法值忽略', () => {
    const { clock } = setup();
    clock.setRate(0.1);
    expect(clock.playbackRate).toBe(0.25);
    clock.setRate(5);
    expect(clock.playbackRate).toBe(2);
    clock.setRate(Number.NaN);
    expect(clock.playbackRate).toBe(2);
  });

  it('currentTime 播放中 clamp 到轨长（onended 到达前不超界）', () => {
    const { clock, setNow } = setup(10000);
    clock.seek(9000);
    clock.play();
    setNow(5000); // 理论 14000
    expect(clock.currentTime).toBe(10000);
  });

  it('自然播完：自动暂停在轨尾并发 onEnded', () => {
    const { clock, sources, setNow, getEndedCount } = setup(10000);
    clock.seek(9000);
    clock.play();
    setNow(1100); // 越过末尾
    sources[0].simulateEnded();
    expect(clock.isPlaying).toBe(false);
    expect(clock.currentTime).toBe(10000);
    expect(getEndedCount()).toBe(1);

    // 结束后 seek 回中段可以再播（锚点 now=1100，走 1000ms → 2000+1000）
    clock.seek(2000);
    clock.play();
    expect(clock.isPlaying).toBe(true);
    setNow(2100);
    expect(clock.currentTime).toBe(3000);
  });

  it('手动 stop 的 source 不触发 ended（onended 已摘除）', () => {
    const { clock, sources, setNow, getEndedCount } = setup();
    clock.play();
    setNow(1000);
    clock.pause();
    sources[0].simulateEnded(); // 已停源的迟到回调应被忽略
    expect(getEndedCount()).toBe(0);
    expect(clock.isPlaying).toBe(false);
    expect(clock.currentTime).toBe(1000);
  });

  it('无轨（trackLength = 0）：时钟自由走、不 clamp（演示模式）', () => {
    const { clock, setNow } = setup(0);
    clock.seek(12345);
    expect(clock.currentTime).toBe(12345);
    clock.play();
    setNow(1000);
    expect(clock.currentTime).toBe(13345);
  });

  it('无音源（createSource → null）：时钟仍走（静默播放）', () => {
    let now = 0;
    const clock = new AudioClock({
      now: () => now,
      createSource: () => null,
      getTrackLength: () => 60000,
    });
    clock.play();
    now = 800;
    expect(clock.currentTime).toBe(800);
    expect(clock.isPlaying).toBe(true);
  });

  it('subscribe：play/pause/seek/setRate/ended 各发一次', () => {
    const { clock, sources, setNow } = setup(10000);
    let calls = 0;
    clock.subscribe(() => calls++);

    clock.play();
    clock.pause();
    clock.seek(100);
    clock.setRate(1.5);
    expect(calls).toBe(4);

    clock.seek(9000);
    expect(calls).toBe(5);
    clock.play();
    expect(calls).toBe(6);
    setNow(2000);
    sources[sources.length - 1].simulateEnded();
    expect(calls).toBe(7);
  });

  it('重复 play / pause 幂等（不重建 source、不重复发事件）', () => {
    const { clock, sources } = setup();
    let calls = 0;
    clock.subscribe(() => calls++);
    clock.play();
    clock.play();
    expect(sources).toHaveLength(1);
    clock.pause();
    clock.pause();
    expect(calls).toBe(2);
  });
});

describe('audioOffsetMs（ppy「Audio offset」语义：beatmap 时间 = 音频位置 − offset）', () => {
  it('默认 0：与原行为一致（play 从 0 起播）', () => {
    const { clock, sources, setNow } = setup();
    expect(clock.audioOffsetMs).toBe(0);
    setNow(1000);
    clock.play();
    expect(sources[0].startedAt).toBe(0);
    setNow(1500);
    expect(clock.currentTime).toBe(500);
  });

  it('暂停中设 +21：beatmap 时间不变；play 后 source 从音频 21ms 起播、时间从 0 前进', () => {
    const { clock, sources, setNow } = setup();
    clock.setAudioOffset(21);
    expect(clock.audioOffsetMs).toBe(21);
    expect(clock.currentTime).toBe(0); // 暂停中只改映射，beatmap 时间不动
    setNow(1000);
    clock.play();
    expect(sources[0].startedAt).toBe(21); // 音频位置 = beatmap 0 + offset
    setNow(1500);
    expect(clock.currentTime).toBe(500); // beatmap 时间 = 音频位置 − offset，从 0 起走
  });

  it('播放中设 +21：原位重锚（beatmap 时间连续、source 跳到新音频位置）', () => {
    const { clock, sources, setNow } = setup();
    setNow(1000);
    clock.play();
    setNow(2000);
    expect(clock.currentTime).toBe(1000);
    clock.setAudioOffset(21);
    expect(sources).toHaveLength(2); // 旧 source 停、新 source 重建
    expect(sources[0].stopped).toBe(true);
    expect(sources[1].startedAt).toBe(1021); // 新音频位置 = beatmap 1000 + 21
    expect(clock.currentTime).toBe(1000); // beatmap 时间连续
    setNow(2500);
    expect(clock.currentTime).toBe(1500);
  });

  it('seek 映射：offset=21 时 seek(1000) → source 从音频 1021ms 起播、beatmap = 1000', () => {
    const { clock, sources, setNow } = setup();
    clock.setAudioOffset(21);
    setNow(500);
    clock.play();
    clock.seek(1000);
    expect(sources[sources.length - 1].startedAt).toBe(1021);
    expect(clock.currentTime).toBe(1000);
  });

  it('clamp 下界 = −offset：beatmap 负段（音频前静音区）允许，向上 clamp 不变', () => {
    const { clock } = setup(60000);
    clock.setAudioOffset(21);
    clock.seek(-50);
    expect(clock.currentTime).toBe(-21); // beatmap 下界 −21（= 音频 0 处）
    clock.seek(-10);
    expect(clock.currentTime).toBe(-10);
    clock.seek(70000);
    expect(clock.currentTime).toBe(60000);
  });

  it('自然播完：音频播到轨尾 → beatmap 停在 trackLength − offset（末段无音频可播）', () => {
    const { clock, sources, setNow, getEndedCount } = setup(60000);
    clock.setAudioOffset(21);
    setNow(1000);
    clock.play(); // 音频从 21ms 起播
    setNow(1000 + 59979); // 音频播到轨尾 60000（墙钟 60979 = 起锚 1000 + 可播 59979）
    expect(clock.currentTime).toBe(59979);
    sources[sources.length - 1].simulateEnded(); // 音频自然播完
    expect(clock.isPlaying).toBe(false);
    expect(clock.currentTime).toBe(59979); // beatmap = 音频轨尾 60000 − offset 21
    expect(getEndedCount()).toBe(1);
  });

  it('重复设同值：不重建 source、不发事件', () => {
    const { clock, sources, setNow } = setup();
    let calls = 0;
    clock.subscribe(() => calls++);
    setNow(1000);
    clock.play();
    clock.setAudioOffset(21);
    expect(calls).toBe(2); // play + setAudioOffset
    clock.setAudioOffset(21);
    expect(calls).toBe(2);
    expect(sources).toHaveLength(2);
  });

  it('offset 随 rate 变化保持映射：@0.5 时 beatmap 时间 = 音频位置 − offset', () => {
    const { clock, sources, setNow } = setup();
    clock.setAudioOffset(20);
    setNow(1000);
    clock.play();
    clock.setRate(0.5);
    expect(sources[sources.length - 1].startedAt).toBe(20);
    setNow(2000);
    expect(clock.currentTime).toBe(500); // 音频位置 520 → beatmap 500
  });
});
