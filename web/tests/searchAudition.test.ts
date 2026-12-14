import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const raw = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/audioCache', () => ({ getAudioBlob: raw.get }));
vi.mock('@/lib/api', () => ({ resolveSoundFetchUrl: (path: string) => path }));
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
function audio() {
  const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; onended: (() => void) | null }[] = [];
  const decode = vi.fn(async () => ({ length: 44, duration: .01, numberOfChannels: 1, getChannelData: () => new Float32Array(44) }));
  const gain = () => ({ gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect: () => ({}) });
  const context = { state: 'running', currentTime: 0, destination: {}, resume: vi.fn(async () => {}), decodeAudioData: decode, createGain: gain,
    createBufferSource: () => { const s = { start: vi.fn(), stop: vi.fn(), onended: null, connect: () => ({ connect() {} }) }; sources.push(s); return s; } };
  vi.stubGlobal('window', { AudioContext: class { constructor() { return context; } } }); return { sources, decode };
}
beforeEach(() => { vi.resetModules(); raw.get.mockReset(); });
afterEach(() => vi.unstubAllGlobals());
it('旧A晚到不能替换B；离页停止也取消尚未加载的声音', async () => {
  const fake = audio(), a = deferred<Blob>(), c = deferred<Blob>(); raw.get.mockReturnValueOnce(a.promise).mockResolvedValueOnce(new Blob(['B'])).mockReturnValueOnce(c.promise);
  const { auditionLibrarySound: play, stopLibraryAudition: stop } = await import('@/lib/audio/audition');
  const first = play('A', .8); await play('B', .8); a.resolve(new Blob(['A'])); await first;
  expect(fake.sources).toHaveLength(1); expect(fake.sources[0].stop).not.toHaveBeenCalled();
  const pending = play('C', .8); stop(); c.resolve(new Blob(['C'])); await pending;
  expect(fake.sources).toHaveLength(1); expect(fake.sources[0].stop).toHaveBeenCalledOnce();
});
it('按Blob身份更新PCM，只留最近一份，而不是永久按URL复用旧音频', async () => {
  const fake = audio(), a = new Blob(['old']), b = new Blob(['new']);
  raw.get.mockResolvedValueOnce(a).mockResolvedValueOnce(a).mockResolvedValueOnce(b).mockResolvedValueOnce(a);
  const { getAuditionBuffer: get } = await import('@/lib/audio/audition');
  await get('/community/1/a.wav'); await get('/community/1/a.wav'); expect(fake.decode).toHaveBeenCalledTimes(1);
  await get('/community/1/a.wav'); expect(fake.decode).toHaveBeenCalledTimes(2);
  await get('/community/1/a.wav'); expect(fake.decode).toHaveBeenCalledTimes(3);
});
it('单份超16MiB PCM不常驻缓存', async () => {
  const fake = audio(), blob = new Blob(['long']); raw.get.mockResolvedValue(blob);
  fake.decode.mockResolvedValue({ length: 5 * 1024 * 1024, duration: 120, numberOfChannels: 1, getChannelData: () => new Float32Array(1) });
  const { getAuditionBuffer: get } = await import('@/lib/audio/audition'); await get('long'); await get('long'); expect(fake.decode).toHaveBeenCalledTimes(2);
});
