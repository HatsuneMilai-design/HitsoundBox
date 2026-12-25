import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getAudioBlob: vi.fn(),
}));

vi.mock('@/lib/audioCache', () => ({
  getAudioBlob: mocks.getAudioBlob,
  onAudioCacheInvalidate: () => () => {},
}));

describe('lib/audio/audition iOS WebKit interrupted AudioContext resume', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('calls resume() when AudioContext.state is interrupted', async () => {
    const resume = vi.fn().mockResolvedValue(undefined);
    const fakeBuffer = {
      duration: 0.1,
      length: 4410,
      sampleRate: 44100,
      numberOfChannels: 1,
      getChannelData: () => new Float32Array(4410),
    };
    const fakeCtx = {
      state: 'interrupted',
      currentTime: 0,
      destination: {},
      resume,
      decodeAudioData: vi.fn().mockResolvedValue(fakeBuffer),
      createBufferSource: vi.fn(() => ({
        buffer: null,
        onended: null as (() => void) | null,
        connect: vi.fn().mockReturnThis(),
        start: vi.fn(),
        stop: vi.fn(),
      })),
      createGain: vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn().mockReturnThis(),
      })),
    };
    function MockAudioContext() {
      return fakeCtx;
    }
    vi.stubGlobal('window', { AudioContext: MockAudioContext, location: { href: 'http://localhost/' } });
    mocks.getAudioBlob.mockResolvedValue(new Blob([new Uint8Array([1, 2, 3, 4])]));

    const mod = await import('@/lib/audio/audition');
    await mod.auditionLibrarySound('/sounds/test.wav', 0.8);
    expect(resume).toHaveBeenCalled();
    mod.stopLibraryAudition();
  });
});
