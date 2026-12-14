import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateAudioCache } from '@/lib/audioCache';
import {
  clearDecodedAuditionCacheForTests,
  startSoundCardPlayback,
} from '@/lib/audio/audition';

class FakeGainNode {
  gain = {
    value: 1,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
  };
  connect = vi.fn(() => this);
}

class FakeBufferSource {
  buffer: AudioBuffer | null = null;
  onended: (() => void) | null = null;
  connect = vi.fn(() => new FakeGainNode());
  start = vi.fn();
  stop = vi.fn();
}

function installFakeAudioGlobals(decodeMock: ReturnType<typeof vi.fn>, fetchMock: ReturnType<typeof vi.fn>) {
  const createdSources: FakeBufferSource[] = [];
  const createdGains: FakeGainNode[] = [];
  class FakeAudioContext {
    state = 'running';
    currentTime = 0;
    destination = {};
    resume = vi.fn(async () => {});
    decodeAudioData = decodeMock;
    createBufferSource = () => {
      const s = new FakeBufferSource();
      createdSources.push(s);
      return s;
    };
    createGain = () => {
      const g = new FakeGainNode();
      createdGains.push(g);
      return g;
    };
  }

  vi.stubGlobal('window', {
    location: { href: 'http://127.0.0.1:18473/', origin: 'http://127.0.0.1:18473' },
    AudioContext: FakeAudioContext,
  });
  vi.stubGlobal('fetch', fetchMock);
  return { createdSources, createdGains };
}

afterEach(() => {
  clearDecodedAuditionCacheForTests();
  invalidateAudioCache();
  vi.restoreAllMocks();
});

describe('audition Web Audio LRU playback', () => {
  it('decodes once, plays synchronously on cache hit, adjusts volume live, and clears on invalidation', async () => {
    const fakeBuffer = {
      duration: 0.25,
      length: 11025,
      numberOfChannels: 1,
      sampleRate: 44100,
      getChannelData: () => new Float32Array([0.5, -0.5, 0.25, 0]),
    } as unknown as AudioBuffer;

    const decodeMock = vi.fn(async () => fakeBuffer);
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4])));
    const { createdSources, createdGains } = installFakeAudioGlobals(decodeMock, fetchMock);

    // First play: fetches & decodes once
    let started1 = false;
    await new Promise<void>((resolve) => {
      startSoundCardPlayback({
        url: '/community/7/kick.wav',
        volume: 0.8,
        duckToken: 't1',
        onPlayStart: () => {
          started1 = true;
          resolve();
        },
      });
    });
    expect(started1).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(decodeMock).toHaveBeenCalledTimes(1);

    // Second play: hits decoded LRU cache synchronously (0ms, no fetch, no decode)
    let started2 = false;
    const handle2 = startSoundCardPlayback({
      url: '/community/7/kick.wav',
      volume: 0.5,
      duckToken: 't2',
      onPlayStart: () => {
        started2 = true;
      },
    });
    expect(started2).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(decodeMock).toHaveBeenCalledTimes(1);
    expect(createdSources).toHaveLength(2);

    // Live volume update updates volGain without stopping playback
    const volGain2 = createdGains[createdGains.length - 1];
    handle2.setVolume(0.25);
    expect(volGain2.gain.value).toBeCloseTo(0.25, 3);
    handle2.stop();

    // Cache invalidation evicts decoded entry so next play re-fetches
    invalidateAudioCache('/community/7/');
    await new Promise<void>((resolve) => {
      startSoundCardPlayback({
        url: '/community/7/kick.wav',
        volume: 0.8,
        duckToken: 't3',
        onPlayStart: resolve,
      });
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(decodeMock).toHaveBeenCalledTimes(2);
  });
});
