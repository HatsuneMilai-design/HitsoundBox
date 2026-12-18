// 实际排程器的 DEV/生产编译和执行：诊断观测不能进入正式播放路径。
import path from 'node:path';
import vm from 'node:vm';
import { build } from 'esbuild';
import { beforeAll, describe, expect, it } from 'vitest';
import type { HitSoundScheduler } from '@/editor/hitsound/scheduler';
import type { HitSoundEvent } from '@/editor/hitsound/eventTable';

const ROOT = path.resolve(__dirname, '../..');
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function event(time: number, objectId: string, volume = 80): HitSoundEvent {
  return { time, objectId, kind: 'circle', samples: [{ name: 'hitnormal', bank: 'normal', customIndex: 0, volume, layered: false, via: 'explicit' }] };
}

async function bundleScheduler(dev: boolean): Promise<string> {
  const result = await build({
    absWorkingDir: ROOT, entryPoints: ['src/editor/hitsound/scheduler.ts'], bundle: true,
    write: false, format: 'cjs', platform: 'node', target: 'es2022', minify: true, charset: 'utf8',
    define: { 'import.meta.env.DEV': String(dev) }, logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

function setup(code: string, getBuffer = async () => ({ duration: 60 })) {
  const maps = { created: 0, writes: 0, entriesVisited: 0 };
  class ObservedMap<K, V> extends Map<K, V> {
    constructor() { super(); maps.created++; }
    override set(key: K, value: V): this { maps.writes++; return super.set(key, value); }
    override [Symbol.iterator](): MapIterator<[K, V]> {
      const iterator = super[Symbol.iterator]();
      const next = iterator.next.bind(iterator);
      iterator.next = () => { const value = next(); if (!value.done) maps.entriesVisited++; return value; };
      return iterator;
    }
  }
  const module = { exports: {} as { HitSoundScheduler: typeof HitSoundScheduler } };
  const warnings: unknown[][] = [];
  vm.runInNewContext(code, { module, exports: module.exports, Map: ObservedMap, console: { warn: (...args: unknown[]) => warnings.push(args) } });
  const calls: { volume: number; when: number }[] = [];
  const prefetched: string[] = [];
  const listeners = new Set<() => void>();
  let cancellations = 0;
  let stops = 0;
  const context = { currentTime: 10 };
  const clock = { currentTime: 0, isPlaying: false, seekSerial: 0, rate: 1, subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); } };
  const scheduler = new module.exports.HitSoundScheduler({
    clock, context: context as never, playbackRate: () => clock.rate,
    resolver: {
      resolveSpec: () => '/formal-hitnormal.wav',
      resolveSpecAll: () => ['/formal-hitnormal.wav'],
    } as never,
    cache: { prefetch: (url: string) => prefetched.push(url), get: getBuffer,
      playSample: (_buffer: unknown, options: { volume: number; when: number }) => calls.push({ ...options }),
      cancelPending: () => { cancellations++; }, stopAll: () => { stops++; } } as never,
  });
  const emit = () => { for (const listener of listeners) listener(); };
  return { scheduler, clock, context, maps, calls, prefetched, warnings, emit, cancellations: () => cancellations, stops: () => stops };
}

describe('实际排程器：生产不维护诊断状态，正式排程语义与 DEV 一致', () => {
  let production = '';
  let development = '';
  beforeAll(async () => { [production, development] = await Promise.all([bundleScheduler(false), bundleScheduler(true)]); });

  it('生产代码没有重复观测 Map，DEV 保留', () => {
    expect(production).not.toContain('recentScheduled');
    expect(development).toContain('recentScheduled');
  });

  it('同窗100个音效：生产无诊断 Map 分配/写入/遍历，DEV 原样观测', async () => {
    const results = [];
    for (const code of [production, development]) {
      const s = setup(code);
      s.scheduler.setEvents(Array.from({ length: 100 }, (_, i) => event(100, `o${i}`)));
      s.clock.isPlaying = true; s.emit(); s.scheduler.update(); await flush();
      results.push(s);
    }
    expect(results[0].calls).toEqual(results[1].calls);
    expect(results[0].calls).toHaveLength(100);
    expect(results[0].maps).toEqual({ created: 0, writes: 0, entriesVisited: 0 });
    expect(results[0].scheduler.scheduledTotal).toBe(0);
    expect(results[0].scheduler.duplicateScheduled).toBe(0);
    expect(results[1].maps).toEqual({ created: 1, writes: 100, entriesVisited: 4950 });
    expect(results[1].scheduler.scheduledTotal).toBe(100);
    expect(results[1].scheduler.duplicateScheduled).toBe(0);
  });

  it('重复事件的观测只在 DEV，声音调用在两种构建中保持一致', async () => {
    const results = [];
    for (const code of [production, development]) {
      const s = setup(code);
      s.scheduler.setEvents([event(100, 'same'), event(100, 'same')]);
      s.clock.isPlaying = true; s.emit(); s.scheduler.update(); await flush(); results.push(s);
    }
    expect(results[0].calls).toEqual(results[1].calls);
    expect(results[0].calls).toHaveLength(2);
    expect(results[0].scheduler.duplicateScheduled).toBe(0);
    expect(results[0].warnings).toEqual([]);
    expect(results[1].scheduler.duplicateScheduled).toBe(1);
    expect(results[1].warnings).toHaveLength(1);
  });

  it('播放/同帧双驱动/变速/暂停/seek/回跳/销毁的参数和声音次数一致', async () => {
    const reports = [];
    for (const code of [production, development]) {
      const s = setup(code);
      s.scheduler.setEvents([1000, 1100, 1200, 1300, 1400].map((t, i) => event(t, `o${t}`, 20 + i * 10)));
      s.clock.currentTime = 950; s.clock.seekSerial++; s.clock.isPlaying = true; s.emit();
      s.scheduler.update(); s.scheduler.update(); await flush();
      s.clock.rate = 0.5; s.context.currentTime = 10.02; s.emit(); s.scheduler.update(); await flush();
      s.clock.isPlaying = false; s.emit(); s.scheduler.update(); await flush();
      s.clock.currentTime = 1200; s.clock.seekSerial++; s.context.currentTime = 10.03; s.emit();
      s.clock.isPlaying = true; s.emit(); s.scheduler.update(); await flush();
      s.clock.currentTime = 1300; s.context.currentTime = 10.23; s.scheduler.update(); await flush();
      // 无时钟事件的回跳保险必须仍执行真实重锚和待播取消。
      s.clock.currentTime = 1200; s.context.currentTime = 10.25; s.scheduler.update(); await flush();
      s.scheduler.dispose(); s.scheduler.update(); await flush();
      reports.push({ calls: s.calls, prefetched: s.prefetched, cancellations: s.cancellations(), stops: s.stops() });
    }
    expect(reports[0]).toEqual(reports[1]);
    expect(reports[0].calls).toHaveLength(9);
    expect(reports[0].calls.slice(0, 3)).toEqual([{ volume: 20, when: 10.05 }, { volume: 30, when: 10.15 }, { volume: 40, when: 10.25 }]);
    expect(reports[0].cancellations).toBe(6);
    expect(reports[0].stops).toBe(1);
  });

  it('异步取音晚到时，生产仍按代际取消而不发声', async () => {
    for (const code of [production, development]) {
      let resolve!: (buffer: { duration: number }) => void;
      const pending = new Promise<{ duration: number }>((done) => { resolve = done; });
      const s = setup(code, () => pending);
      s.scheduler.setEvents([event(100, 'o100')]);
      s.clock.isPlaying = true; s.emit(); s.scheduler.update();
      s.clock.currentTime = 500; s.clock.seekSerial++; s.emit(); resolve({ duration: 60 }); await flush();
      expect(s.calls).toEqual([]);
    }
  });
});
