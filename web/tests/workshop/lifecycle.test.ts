import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkshopPlayer } from '@/workshop/player';
import { DEFAULT_PATCH } from '@/workshop/model';
import { DraftWriter, loadRecipes, storeRecipe, deleteRecipe, type Draft } from '@/workshop/storage';
import { claimAudition, stopAllAuditions } from '@/lib/audio/auditionGate';
import { WorkshopMidi } from '@/workshop/midi';
const deferred = <T,>() => { let resolve!: (v: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
function fakeAudio() {
  const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; buffer: AudioBuffer | null; onended?: () => void; disconnect: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn> }[] = [];
  const gains: { gain: { value: number; setTargetAtTime: ReturnType<typeof vi.fn>; cancelScheduledValues: ReturnType<typeof vi.fn> }; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
  const context = { state: 'running', currentTime: 0, destination: {}, resume: vi.fn(async () => {}), close: vi.fn(async () => {}),
    createDynamicsCompressor: () => { const node = { threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect: () => node }; return node; },
    createGain: () => { const node = { gain: { value: 0, setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn() }, connect: vi.fn(function () { return node; }), disconnect: vi.fn() }; gains.push(node); return node; },
    createBufferSource: () => { const node = { buffer: null, start: vi.fn(), stop: vi.fn(), connect: vi.fn(function () { return node; }), disconnect: vi.fn() }; sources.push(node); return node; },
  };
  return { context: context as unknown as AudioContext, sources, gains };
}
afterEach(() => { stopAllAuditions(); vi.useRealTimers(); vi.unstubAllGlobals(); });
describe('琴键异步试听生命周期', () => {
  it('循环五音高的100次请求保持在途去重且最多两份离线渲染；停止清除未启动队列', async () => {
    const wait = deferred<AudioBuffer>(), render = vi.fn(() => wait.promise), player = new WorkshopPlayer(() => {}, render);
    const jobs = Array.from({ length: 100 }, (_, i) => player.renderNote(60 + i % 5));
    const results = Promise.allSettled(jobs); await tick(); expect(render).toHaveBeenCalledTimes(2);
    player.stopAll(); wait.resolve({ length: 10, numberOfChannels: 1 } as AudioBuffer);
    const done = await results; expect(render).toHaveBeenCalledTimes(2); expect(done.filter(r => r.status === 'rejected')).toHaveLength(60);
    player.dispose();
  });
  it('松手、失焦、换配方和卸载都不会补播旧异步结果', async () => {
    for (const operation of ['off', 'stop', 'configure', 'dispose']) {
      const wait = deferred<AudioBuffer>(), fake = fakeAudio();
      const player = new WorkshopPlayer(() => {}, () => wait.promise, () => fake.context);
      const started = player.noteOn('keyboard:A', 60); await tick();
      if (operation === 'off') player.noteOff('keyboard:A');
      if (operation === 'stop') player.stopAll();
      if (operation === 'configure') player.configure({ ...DEFAULT_PATCH, tune: 12 }, null);
      if (operation === 'dispose') player.dispose();
      wait.resolve({} as AudioBuffer); await started;
      expect(fake.sources).toHaveLength(0); player.dispose();
    }
  });
  it('多指／电脑／MIDI同音键互相独立，力度不被归一化吞掉，松手后已响尾音自然结束', async () => {
    const fake = fakeAudio(), notes: number[][] = [], render = vi.fn(async () => ({} as AudioBuffer));
    const player = new WorkshopPlayer(value => notes.push(value), render, () => fake.context);
    await player.noteOn('pointer:1', 60, .25); await player.noteOn('midi:1:0:60', 60, .8);
    expect(fake.sources).toHaveLength(2); expect(render).toHaveBeenCalledTimes(1);
    expect(fake.gains[1].gain.value).toBe(.25); expect(fake.gains[2].gain.value).toBe(.8);
    player.noteOff('pointer:1'); expect(notes.at(-1)).toEqual([60]); expect(fake.sources[0].stop).not.toHaveBeenCalled();
    player.stopAll(); expect(fake.sources.every(source => source.stop.mock.calls.length === 1)).toBe(true); expect(notes.at(-1)).toEqual([]);
    player.dispose(); expect(fake.context.close).toHaveBeenCalled();
  });
  it('工坊成品与源库试听使用不同归属，互相抢占时停止旧声音', async () => {
    const main = fakeAudio(), raw = fakeAudio(), render = async () => ({} as AudioBuffer);
    const player = new WorkshopPlayer(() => {}, render, () => main.context);
    const preview = new WorkshopPlayer(() => {}, render, () => raw.context, 'workshop-library');
    await player.noteOn('main', 60); await preview.noteOn('preview:source', 60);
    expect(main.sources[0].stop).toHaveBeenCalledTimes(1);
    await player.noteOn('main-again', 60); expect(raw.sources[0].stop).toHaveBeenCalledTimes(1);
    player.dispose(); preview.dispose();
  });
  it('循环预设按住持续播放、松手定向淡出；普通短音规则保持', async () => {
    const fake = fakeAudio(), player = new WorkshopPlayer(() => {}, async () => ({} as AudioBuffer), () => fake.context);
    player.configure({ ...DEFAULT_PATCH, loop: true }, null);
    await player.noteOn('a', 60); await player.noteOn('b', 64);
    expect((fake.sources[0] as unknown as AudioBufferSourceNode).loop).toBe(true);
    player.noteOff('a'); expect(fake.sources[0].stop).toHaveBeenCalledTimes(1); expect(fake.sources[1].stop).not.toHaveBeenCalled();
    player.stopAll(); expect(fake.sources[1].stop).toHaveBeenCalledTimes(1); player.dispose();
  });
  it('实体键盘完整音域可触发，包括88键钢琴的最低和最高键', async () => {
    const fake = fakeAudio(), render = vi.fn(async () => ({} as AudioBuffer));
    const player = new WorkshopPlayer(() => {}, render, () => fake.context);
    for (const note of [0, 21, 108, 127]) await player.noteOn(`midi:${note}`, note);
    expect(fake.sources).toHaveLength(4);
    expect(render.mock.calls.map(args => args[2])).toEqual([0, 21, 108, 127]);
    player.dispose();
  });
  it('其它站内试听抢占时，工坊在途声音取消；多音上限与音符缓存有界', async () => {
    const fake = fakeAudio(), render = vi.fn(async () => ({} as AudioBuffer));
    const player = new WorkshopPlayer(() => {}, render, () => fake.context);
    for (let i = 0; i < 15; i++) await player.noteOn(`key:${i}`, 48 + i);
    expect(fake.sources.filter(source => !source.stop.mock.calls.length)).toHaveLength(12);
    claimAudition('sound-card', () => {});
    expect(fake.sources.every(source => source.stop.mock.calls.length > 0)).toBe(true);
    await player.renderNote(48); expect(render).toHaveBeenCalledTimes(16);
    player.dispose();
  });
  it('重按及渲染拒绝可重试，不能毒化缓存；非法MIDI音符不挤成同一个音', async () => {
    const fake = fakeAudio(), render = vi.fn().mockRejectedValueOnce(new Error('failed')).mockResolvedValue({});
    const player = new WorkshopPlayer(() => {}, render, () => fake.context);
    await expect(player.noteOn('a', 60)).rejects.toThrow('failed');
    await player.noteOn('a', 60); await player.noteOn('a', 60); await player.noteOn('invalid', -1);
    expect(render).toHaveBeenCalledTimes(2); expect(fake.sources).toHaveLength(1); player.dispose();
  });
});
describe('本机配方和有序草稿', () => {
  const memory = () => { const values = new Map<string, string>(); return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } }; };
  it('同名覆盖、本机容量限制和删除可达；JSON不带音频或远端URL', () => {
    const store = memory();
    storeRecipe(DEFAULT_PATCH, store); storeRecipe({ ...DEFAULT_PATCH, tune: 12 }, store);
    expect(loadRecipes(store)).toHaveLength(1); expect(loadRecipes(store)[0].patch.tune).toBe(12);
    for (let i = 0; i < 19; i++) storeRecipe({ ...DEFAULT_PATCH, name: String(i) }, store);
    expect(() => storeRecipe({ ...DEFAULT_PATCH, name: 'extra' }, store)).toThrow('20');
    expect(deleteRecipe(loadRecipes(store)[0].id, store)).toHaveLength(19);
  });
  it('存储失败不得虚报保存成功，已有配方不被清空', () => {
    const store = memory(); storeRecipe(DEFAULT_PATCH, store);
    expect(() => storeRecipe(DEFAULT_PATCH, { ...store, setItem: () => { throw new Error('quota'); } })).toThrow('quota');
    expect(loadRecipes(store)).toHaveLength(1);
  });
  it('旧草稿写入结束后才写新草稿；旧失败不能重新排入队列覆盖新值', async () => {
    const old = deferred<void>(), writes: Draft[] = [], report = vi.fn();
    const writer = new DraftWriter(async draft => { writes.push(draft); if (writes.length === 1) await old.promise; }, report);
    const a = { patch: DEFAULT_PATCH, sample: null }, b = { patch: { ...DEFAULT_PATCH, tune: 12 }, sample: null };
    writer.schedule(a); const first = writer.flush(); const swallowed = first.catch(() => {}); await tick();
    writer.schedule(b); const second = writer.flush(); await tick(); expect(writes).toHaveLength(1);
    old.reject(new Error('old failed')); await swallowed; await second; await writer.flush();
    expect(writes).toEqual([a, b]); expect(report.mock.calls.at(-1)).toEqual([null]);
  });
  it('快速修改只写最后一份；当前失败保留以供重试', async () => {
    vi.useFakeTimers(); const write = vi.fn().mockRejectedValueOnce(new Error('quota')).mockResolvedValue(undefined), report = vi.fn();
    const writer = new DraftWriter(write, report);
    writer.schedule({ patch: DEFAULT_PATCH, sample: null }); writer.schedule({ patch: { ...DEFAULT_PATCH, fine: 10 }, sample: null });
    await vi.advanceTimersByTimeAsync(400); expect(write).toHaveBeenCalledTimes(1); expect(report).toHaveBeenLastCalledWith(expect.any(Error));
    await writer.flush(); expect(write).toHaveBeenCalledTimes(2); expect(write.mock.calls[1][0].patch.fine).toBe(10);
  });
});
describe('外接MIDI连接与取消', () => {
  it('只申请非sysex权限，设备切换与断开清音；卸载解除监听', async () => {
    vi.stubGlobal('navigator', {}); vi.stubGlobal('document', { hidden: false });
    const input = { id: 'piano', name: 'Local MIDI', state: 'connected', onmidimessage: null as ((e: { data: number[] }) => void) | null, close: vi.fn(async () => {}), open: vi.fn(async () => {}) };
    const access = { inputs: new Map([['piano', input]]), onstatechange: null as (() => void) | null };
    const notify = vi.fn(), on = vi.fn(), off = vi.fn(), stop = vi.fn();
    const midi = new WorkshopMidi(notify, on, off, stop); await midi.connect(async () => access as unknown as MIDIAccess);
    input.onmidimessage!({ data: [0x91, 60, 100] }); expect(on).toHaveBeenCalledWith('midi:piano:1:60', 60, 100 / 127);
    input.onmidimessage!({ data: [0x81, 60, 0] }); expect(off).toHaveBeenCalledWith('midi:piano:1:60');
    input.state = 'disconnected'; access.onstatechange!(); expect(input.onmidimessage).toBeNull(); expect(stop.mock.calls.length).toBeGreaterThan(1);
    midi.dispose(); expect(access.onstatechange).toBeNull();
  });
  it('拒绝后可重试；卸载后的迟到授权不安装输入监听', async () => {
    vi.stubGlobal('navigator', {});
    const notify = vi.fn(), wait = deferred<MIDIAccess>(), midi = new WorkshopMidi(notify, vi.fn(), vi.fn(), vi.fn());
    await midi.connect(async () => { throw new Error('denied'); }); expect(notify.mock.calls.at(-1)?.[0].status).toContain('未成功');
    const pending = midi.connect(() => wait.promise); midi.dispose(); const count = notify.mock.calls.length;
    wait.resolve({ inputs: new Map() } as unknown as MIDIAccess); await pending; expect(notify).toHaveBeenCalledTimes(count);
  });
});
