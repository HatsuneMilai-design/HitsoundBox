import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkshopPlayer } from '@/workshop/player';
import { DEFAULT_PATCH } from '@/workshop/model';
import { claimAudition, stopAllAuditions } from '@/lib/audio/auditionGate';

const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
function fakeAudio() {
  const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; onended?: () => void; disconnect: ReturnType<typeof vi.fn>; buffer: AudioBuffer | null; loop: boolean }[] = [];
  const gains: { gain: { value: number; setTargetAtTime: ReturnType<typeof vi.fn>; cancelScheduledValues: ReturnType<typeof vi.fn> }; disconnect: ReturnType<typeof vi.fn> }[] = [];
  const context = { state: 'running', currentTime: 0, destination: {}, resume: vi.fn(async () => {}), close: vi.fn(async () => {}),
    createDynamicsCompressor: () => { const node = { threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect: () => node }; return node; },
    createGain: () => { const node = { gain: { value: 0, setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() }, connect: () => node, disconnect: vi.fn() }; gains.push(node); return node; },
    createBufferSource: () => { const node = { buffer: null, loop: false, start: vi.fn(), stop: vi.fn(), connect: () => node, disconnect: vi.fn() }; sources.push(node); return node; },
  };
  return { context: context as unknown as AudioContext, sources, gains, resume: context.resume };
}
afterEach(() => stopAllAuditions());

describe('多音效成品与琴键试听', () => {
  it('琴键每个voice只乘一次轨道音量和力度，renderNote仍返回原始离线成品', async () => {
    const fake = fakeAudio(), raw = {} as AudioBuffer, render = vi.fn(async () => raw);
    const player = new WorkshopPlayer(() => {}, render, () => fake.context);
    player.configure({ ...DEFAULT_PATCH, gain: .25 }, null);
    expect(await player.renderNote(60)).toBe(raw);
    await player.noteOn('key:1', 60, .8); expect(fake.gains[1].gain.value).toBe(.2);
    player.configure({ ...DEFAULT_PATCH, gain: 0 }, null);
    await player.noteOn('key:2', 60, 1); expect(fake.gains[2].gain.value).toBe(0);
    player.configure({ ...DEFAULT_PATCH, gain: 2 }, null);
    await player.noteOn('key:3', 60, .6); expect(fake.gains[3].gain.value).toBe(1.2);
    player.dispose();
  });
  it('合成试听不再乘当前音效音量，也不继承循环；保留主音量并自然释放归属和节点', async () => {
    const fake = fakeAudio(), buffer = {} as AudioBuffer, render = vi.fn(async () => ({} as AudioBuffer));
    const player = new WorkshopPlayer(() => {}, render, () => fake.context);
    player.configure({ ...DEFAULT_PATCH, gain: 0, loop: true }, null); player.setVolume(.4);
    await player.playBuffer(buffer);
    expect(render).not.toHaveBeenCalled(); expect(fake.sources[0]).toMatchObject({ buffer, loop: false });
    expect(fake.gains[0].gain.value).toBeCloseTo(.28); expect(fake.gains[1].gain.value).toBe(1);
    expect(fake.sources[0].start).toHaveBeenCalledTimes(1);
    const stopped = vi.spyOn(player, 'stopAll'); fake.sources[0].onended!();
    expect(fake.sources[0].disconnect).toHaveBeenCalled(); expect(fake.gains[1].disconnect).toHaveBeenCalled();
    claimAudition('sound-card', () => {}); expect(stopped).not.toHaveBeenCalled(); player.dispose();
  });
  it('组合与琴键互相替换，源库或其它站内试听仍能抢占组合声音', async () => {
    const fake = fakeAudio(), player = new WorkshopPlayer(() => {}, async () => ({} as AudioBuffer), () => fake.context);
    await player.noteOn('key:1', 60); await player.playBuffer({} as AudioBuffer);
    expect(fake.sources[0].stop).toHaveBeenCalledTimes(1); expect(fake.sources[1].stop).not.toHaveBeenCalled();
    await player.noteOn('key:2', 62); expect(fake.sources[1].stop).toHaveBeenCalledTimes(1);
    await player.playBuffer({} as AudioBuffer); expect(fake.sources[2].stop).toHaveBeenCalledTimes(1);
    claimAudition('workshop-library', () => {}); expect(fake.sources[3].stop).toHaveBeenCalledTimes(1);
    player.dispose();
  });
  it('定向清理preview:mix可停组合，普通和弦不受影响，也不会伪装成一个琴键', async () => {
    const fake = fakeAudio(), notes = vi.fn(), player = new WorkshopPlayer(notes, async () => ({} as AudioBuffer), () => fake.context);
    await player.playBuffer({} as AudioBuffer); expect(notes).toHaveBeenLastCalledWith([]);
    player.stopPrefix('preview:mix'); expect(fake.sources[0].stop).toHaveBeenCalledTimes(1);
    await player.noteOn('key:1', 60); await player.noteOn('key:2', 64); player.stopPrefix('preview:mix');
    expect(fake.sources[1].stop).not.toHaveBeenCalled(); expect(fake.sources[2].stop).not.toHaveBeenCalled();
    expect(notes).toHaveBeenLastCalledWith([60, 64]); player.dispose();
  });
  it('组合在AudioContext恢复期间被清音、切换音效、卸载或其它试听抢占都不会迟到补播', async () => {
    for (const operation of ['stop', 'configure', 'dispose', 'claim', 'note']) {
      const fake = fakeAudio(), wait = deferred(); fake.resume.mockImplementationOnce(() => wait.promise);
      const player = new WorkshopPlayer(() => {}, async () => ({} as AudioBuffer), () => fake.context);
      const pending = player.playBuffer({} as AudioBuffer); await tick();
      if (operation === 'stop') player.stopAll();
      if (operation === 'configure') player.configure({ ...DEFAULT_PATCH, gain: .5 }, null);
      if (operation === 'dispose') player.dispose();
      if (operation === 'claim') claimAudition('sound-card', () => {});
      if (operation === 'note') await player.noteOn('key', 60);
      wait.resolve(); await pending;
      expect(fake.sources).toHaveLength(operation === 'note' ? 1 : 0); player.dispose();
    }
  });
  it('旧voice的迟到onended不会解除新组合在途的试听归属', async () => {
    const fake = fakeAudio(), player = new WorkshopPlayer(() => {}, async () => ({} as AudioBuffer), () => fake.context);
    await player.playBuffer({} as AudioBuffer);
    const wait = deferred(); fake.resume.mockImplementationOnce(() => wait.promise);
    const next = player.playBuffer({} as AudioBuffer); await tick();
    fake.sources[0].onended!(); claimAudition('sound-card', () => {});
    wait.resolve(); await next;
    expect(fake.sources).toHaveLength(1); player.dispose();
  });
});
