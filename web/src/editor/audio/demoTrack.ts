// 演示音轨：OfflineAudioContext 程序化渲染 2 分钟 120 BPM 节拍器点击轨
// （正弦短促音，mosu AudioEngine.playClick 参数模式：重拍 1600Hz / 普通 1050Hz，
// 50ms 指数衰减）。产出 AudioBuffer → TrackPlayer.loadBuffer（不经 decodeAudioData）。

import type { AudioBufferLike } from './trackPlayer';

export interface DemoTrackOptions {
  bpm?: number;
  durationSec?: number;
  meter?: number;
  sampleRate?: number;
}

/** 渲染演示音轨（仅浏览器；node 测试不覆盖）。 */
export async function renderMetronomeTrack(options: DemoTrackOptions = {}): Promise<AudioBufferLike> {
  const bpm = options.bpm ?? 120;
  const durationSec = options.durationSec ?? 120;
  const meter = options.meter ?? 4;
  const sampleRate = options.sampleRate ?? 44100;

  const ctx = new OfflineAudioContext(1, Math.ceil(sampleRate * durationSec), sampleRate);
  const beatSec = 60 / bpm;
  const beats = Math.floor(durationSec / beatSec);

  for (let i = 0; i < beats; i++) {
    const t = i * beatSec;
    const accent = i % meter === 0;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = accent ? 1600 : 1050;
    gain.gain.setValueAtTime(accent ? 0.5 : 0.4, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.06);
  }

  return ctx.startRendering();
}
