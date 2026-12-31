import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkshopPlayer } from '@/workshop/player';
import { DEFAULT_PATCH } from '@/workshop/model';
import { renderCombination, renderTrack, type CollectionInput } from '@/workshop/combination';
import { CombinationRenderCache } from '@/workshop/combinationCache';

const render = vi.hoisted(() => vi.fn());
vi.mock('@shared/workshop/render', async original => ({ ...await original<object>(), renderPatch: render }));
class BufferStub {
  readonly sampleRate = 44100;
  readonly numberOfChannels = 1;
  readonly length = 2;
  readonly data = new Float32Array([.4, -.2]);
  getChannelData() { return this.data; }
  copyToChannel(data: Float32Array) { this.data.set(data); }
}
const input = (gain: number): CollectionInput => ({
  id: 'a', patch: { ...DEFAULT_PATCH, gain }, note: 60, gain, sample: null, asset: null, included: true,
});
beforeEach(() => {
  vi.stubGlobal('AudioBuffer', BufferStub);
  render.mockReset().mockImplementation(async () => new BufferStub());
});
afterEach(() => vi.unstubAllGlobals());

it('reuses pending and completed notes across gain changes but invalidates pulse gain', async () => {
  const player = new WorkshopPlayer();
  const pulse = { at: 0, length: 1, tune: 0, gain: 1 };
  const patch = { ...DEFAULT_PATCH, sequence: [pulse] };
  player.configure(patch, null);
  const first = player.renderNote(60);
  player.configure({ ...patch, gain: 0 }, null);
  expect(await player.renderNote(60)).toBe(await first);
  player.configure({ ...patch, gain: 2 }, null);
  expect(await player.renderNote(60)).toBe(await first);
  player.configure({ ...patch, sequence: [{ ...pulse, gain: .5 }] }, null);
  expect(await player.renderNote(60)).not.toBe(await first);
  expect(render).toHaveBeenCalledTimes(2);
  player.dispose();
});

it('reuses dry PCM while recomputing gain-sensitive mix and track output', async () => {
  const cache = new CombinationRenderCache();
  const a = await renderCombination([input(1)], { cache });
  expect((await renderCombination([input(0)], { cache })).rawPeak).toBe(0);
  expect((await renderCombination([input(.5)], { cache })).rawPeak).toBeCloseTo(.2);
  expect((await renderTrack(input(2), { cache })).getChannelData(0)[0]).toBeCloseTo(.8);
  expect(a.buffer.getChannelData(0)[0]).toBeCloseTo(.4);
  expect(render).toHaveBeenCalledOnce();
  cache.clear();
  await renderTrack(input(1), { cache });
  expect(render).toHaveBeenCalledTimes(2);
});

it('never caches a cancelled track or returns a cached track to an aborted request', async () => {
  const cache = new CombinationRenderCache();
  const controller = new AbortController();
  render.mockImplementationOnce(async () => { controller.abort(); return new BufferStub(); });
  const options = { cache, signal: controller.signal };
  await expect(renderTrack(input(1), options)).rejects.toMatchObject({ name: 'AbortError' });
  await renderTrack(input(.5), { cache });
  await expect(renderTrack(input(0), options)).rejects.toMatchObject({ name: 'AbortError' });
  expect(render).toHaveBeenCalledTimes(2);
});
