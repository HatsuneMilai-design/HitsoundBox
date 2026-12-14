import { describe, expect, it, vi } from 'vitest';
import { TimeStretcher, type StretchNodeLike } from '@/editor/audio/timeStretch';
import {
  TrackPlayer,
  type AudioBufferLike,
  type AudioContextLike,
  type BufferSourceLike,
  type GainNodeLike,
  type WaveShaperLike,
} from '@/editor/audio/trackPlayer';

class FakeParam {
  value = 1;
  setTargetAtTime(): void {}
}

class FakeBufferSource implements BufferSourceLike {
  buffer: AudioBufferLike | null = null;
  playbackRate = new FakeParam();
  loop?: boolean;
  onended: (() => void) | null = null;
  connect(): void {}
  disconnect(): void {}
  start(): void {}
  stop(): void {}
}

class FakeGain implements GainNodeLike {
  gain = new FakeParam();
  disconnected = false;
  connect(): void {}
  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeShaper implements WaveShaperLike {
  curve: Float32Array | null = null;
  oversample = 'none';
  connect(): void {}
}

function makeFakeBuffer(durationSec: number, sampleRate = 44100, channels = 2): AudioBufferLike {
  const len = Math.max(1, Math.round(durationSec * sampleRate));
  const data = Array.from({ length: channels }, () => new Float32Array(len));
  return {
    duration: durationSec,
    sampleRate,
    numberOfChannels: channels,
    getChannelData: (c) => data[c],
  };
}

class FakeAudioContext implements AudioContextLike {
  currentTime = 0;
  state = 'running';
  readonly destination = { kind: 'destination' };
  readonly sources: FakeBufferSource[] = [];
  nextBuffer: AudioBufferLike | null = null;

  resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  createBufferSource(): FakeBufferSource {
    const src = new FakeBufferSource();
    this.sources.push(src);
    return src;
  }

  createGain(): FakeGain {
    return new FakeGain();
  }

  createWaveShaper(): FakeShaper {
    return new FakeShaper();
  }

  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike {
    return makeFakeBuffer(length / sampleRate, sampleRate, channels);
  }

  decodeAudioData(): Promise<AudioBufferLike> {
    return Promise.resolve(this.nextBuffer ?? makeFakeBuffer(60));
  }
}

class FakeStretchNode implements StretchNodeLike {
  disconnected = false;
  readonly startCalls: { when: number; offset: number; duration: undefined; rate: number }[] = [];
  readonly stopCalls: number[] = [];
  dropBuffersCalls = 0;

  connect(): void {}
  disconnect(): void {
    this.disconnected = true;
  }
  start(when: number, offset: number, duration: undefined, rate: number): void {
    this.startCalls.push({ when, offset, duration, rate });
  }
  stop(when: number): void {
    this.stopCalls.push(when);
  }
  addBuffers(): Promise<number> {
    return Promise.resolve(0);
  }
  dropBuffers(): Promise<unknown> {
    this.dropBuffersCalls++;
    return Promise.resolve({});
  }
}

const flush = async (times = 5) => {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('TrackPlayer time-stretch recovery and diagnostics', () => {
  it('defers TimeStretcher initialization until rate !== 1 and rebuilds after releaseAudioNodes()', async () => {
    const ctx = new FakeAudioContext();
    const nodes: FakeStretchNode[] = [];
    const stretchFactory = vi.fn(async () => {
      const node = new FakeStretchNode();
      nodes.push(node);
      return node;
    });
    const player = new TrackPlayer({
      context: ctx,
      stretchFactory,
    });

    await player.load(new ArrayBuffer(8));
    await flush();
    expect(player.timeStretchState).toBe('idle');
    expect(stretchFactory).not.toHaveBeenCalled();

    player.play();
    await flush();
    expect(player.timeStretchState).toBe('idle');
    expect(stretchFactory).not.toHaveBeenCalled();
    player.pause();

    player.setRate(0.75);
    await flush();
    expect(player.timeStretchState).toBe('ready');
    expect(stretchFactory).toHaveBeenCalledTimes(1);

    player.play();
    expect(nodes[0].startCalls).toHaveLength(1);
    expect(nodes[0].startCalls[0].rate).toBe(0.75);

    player.releaseAudioNodes();
    expect(player.timeStretchState).toBe('idle');
    expect(nodes[0].disconnected).toBe(true);

    player.play();
    await flush();
    expect(player.timeStretchState).toBe('ready');
    expect(nodes).toHaveLength(2);
    expect(nodes[1].startCalls.length).toBeGreaterThanOrEqual(1);
    expect(nodes[1].startCalls.at(-1)?.rate).toBe(0.75);
    player.dispose();
  });

  it('prepares TimeStretcher immediately on load when playbackRate is already non-1x', async () => {
    const ctx = new FakeAudioContext();
    const stretchFactory = vi.fn(async () => new FakeStretchNode());
    const player = new TrackPlayer({
      context: ctx,
      stretchFactory,
    });

    player.setRate(1.25);
    await player.load(new ArrayBuffer(8));
    await flush();
    expect(player.timeStretchState).toBe('ready');
    expect(stretchFactory).toHaveBeenCalledTimes(1);
    player.dispose();
  });

  it('prepares TimeStretcher when rate is changed directly via player.clock.setRate while paused or playing', async () => {
    const ctx = new FakeAudioContext();
    const nodes: FakeStretchNode[] = [];
    const stretchFactory = vi.fn(async () => {
      const node = new FakeStretchNode();
      nodes.push(node);
      return node;
    });
    const player = new TrackPlayer({
      context: ctx,
      stretchFactory,
    });

    await player.load(new ArrayBuffer(8));
    expect(player.timeStretchState).toBe('idle');

    // Simulate EditorView calling clock.setRate while paused
    player.clock.setRate(0.75);
    await flush();
    expect(player.timeStretchState).toBe('ready');
    expect(stretchFactory).toHaveBeenCalledTimes(1);
    player.dispose();

    // Simulate EditorView calling clock.setRate while playing at 1x
    const ctx2 = new FakeAudioContext();
    const nodes2: FakeStretchNode[] = [];
    const stretchFactory2 = vi.fn(async () => {
      const node = new FakeStretchNode();
      nodes2.push(node);
      return node;
    });
    const player2 = new TrackPlayer({
      context: ctx2,
      stretchFactory: stretchFactory2,
    });
    await player2.load(new ArrayBuffer(8));
    player2.play();
    expect(player2.timeStretchState).toBe('idle');
    player2.clock.setRate(0.75);
    await flush();
    expect(player2.timeStretchState).toBe('ready');
    expect(stretchFactory2).toHaveBeenCalledTimes(1);
    expect(nodes2[0].startCalls.length).toBeGreaterThanOrEqual(1);
    expect(nodes2[0].startCalls.at(-1)?.rate).toBe(0.75);
    player2.dispose();
  });

  it('logs a console warning when TimeStretcher initialization fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const ctx = new FakeAudioContext();
      const stretcher = new TimeStretcher({
        context: ctx,
        output: new FakeGain(),
        factory: async () => {
          throw new Error('CSP blocked blob AudioWorklet');
        },
      });
      const ok = await stretcher.prepare(makeFakeBuffer(5));
      expect(ok).toBe(false);
      expect(stretcher.getState()).toBe('failed');
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
