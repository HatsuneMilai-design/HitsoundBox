import { describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type HitObject } from '@/editor/beatmap/types';
import { defaultHitSample, defaultHitSound } from '@/editor/objects/hitObject';
import { collectSampleSpecs, type HitSoundEvent } from '@/editor/hitsound/eventTable';
import { SampleCache } from '@/editor/hitsound/sampleCache';
import { parseOsu } from '@/editor/import/osuParser';
import { pickPassthroughFiles } from '@/editor/import/oszImport';
import { kiaiIntervals } from '@/editor/timeline/lanes';
import type { AudioBufferLike, AudioContextLike } from '@/editor/audio/trackPlayer';

function makeCircle(id: string, time: number): HitObject {
  return {
    id,
    kind: 'circle',
    time,
    x: 256,
    y: 192,
    newCombo: false,
    comboSkip: 0,
    hitSound: defaultHitSound(),
    hitSample: defaultHitSample(),
  };
}

function fakeContext() {
  const sources: { stop: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn>; loop: boolean; onended: (() => void) | null }[] = [];
  const gains: { gain: { value: number }; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
  const ctx: AudioContextLike = {
    currentTime: 0,
    sampleRate: 48000,
    state: 'running',
    destination: {},
    resume: vi.fn(async () => {}),
    decodeAudioData: vi.fn(async () => ({ duration: 0.2, sampleRate: 48000, numberOfChannels: 1, length: 9600, getChannelData: () => new Float32Array(9600) })),
    createGain: () => {
      const g = {
        gain: { value: 1, setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(g);
      return g;
    },
    createWaveShaper: () => ({ curve: null, oversample: 'none', connect: vi.fn(), disconnect: vi.fn() }),
    createBufferSource: () => {
      const s = {
        buffer: null as AudioBufferLike | null,
        loop: false,
        playbackRate: { value: 1 },
        onended: null as (() => void) | null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      sources.push(s);
      return s;
    },
  };
  return { ctx, sources, gains };
}

describe('编辑器核心审计回归测试', () => {
  it('EditorBeatmap.getObject 索引同步且 removeObjects 单遍原地删除并保留数组引用与原下标', () => {
    const data = createEmptyBeatmapData();
    const a = makeCircle('a', 100);
    const b = makeCircle('b', 200);
    const c = makeCircle('c', 300);
    const d = makeCircle('d', 400);
    data.hitObjects.push(a, b, c, d);
    const beatmap = new EditorBeatmap(data);
    const arrayRef = beatmap.data.hitObjects;

    expect(beatmap.getObject('c')).toBe(c);
    const removed = beatmap.removeObjects(['b', 'd']);
    expect(beatmap.data.hitObjects).toBe(arrayRef);
    expect(beatmap.data.hitObjects.map((o) => o.id)).toEqual(['a', 'c']);
    expect(removed).toEqual([
      { obj: b, index: 1 },
      { obj: d, index: 3 },
    ]);
    expect(beatmap.getObject('b')).toBeUndefined();
    expect(beatmap.getObject('d')).toBeUndefined();

    beatmap.restoreObject(b, 1);
    expect(beatmap.getObject('b')).toBe(b);
    expect(beatmap.data.hitObjects.map((o) => o.id)).toEqual(['a', 'b', 'c']);
  });

  it('collectSampleSpecs 去重键包含 rawFilename，不吞掉不同自定义文件名样本', () => {
    const events: HitSoundEvent[] = [
      {
        objectId: 'o1',
        time: 100,
        samples: [
          { bank: 'normal', name: 'hitnormal', customIndex: 0, volume: 100, rawFilename: 'kick.wav' },
          { bank: 'normal', name: 'hitnormal', customIndex: 0, volume: 100, rawFilename: 'snare.wav' },
          { bank: 'normal', name: 'hitnormal', customIndex: 0, volume: 100, rawFilename: 'kick.wav' },
        ],
      },
    ];
    const specs = collectSampleSpecs(events);
    expect(specs.map((s) => s.rawFilename)).toEqual(['kick.wav', 'snare.wav']);
  });

  it('SampleCache 声道满载时优先淘汰短音而非误杀活跃循环，且 disconnectBus 后可再次播放', () => {
    const { ctx, sources, gains } = fakeContext();
    const cache = new SampleCache({ context: ctx, maxVoices: 3 });
    const buf: AudioBufferLike = { duration: 0.2, sampleRate: 48000, numberOfChannels: 1, length: 9600, getChannelData: () => new Float32Array(9600) };

    const loop = cache.playLoop(buf, { volume: 100 });
    cache.playSample(buf, { volume: 100 });
    cache.playSample(buf, { volume: 100 });
    // 第 4 个声道触发淘汰：应淘汰第 1 个短音，活跃 loop 不得被终止
    cache.playSample(buf, { volume: 100 });
    expect(loop.ended).toBe(false);
    expect(sources[0].stop).not.toHaveBeenCalled();
    expect(sources[1].stop).toHaveBeenCalledTimes(1);

    const busCountBefore = gains.length;
    cache.disconnectBus();
    expect(loop.ended).toBe(true);
    // StrictMode 重挂后再次发声可惰性重建 bus
    cache.playSample(buf, { volume: 100 });
    expect(gains.length).toBeGreaterThan(busCountBefore);
  });

  it('osuParser 正确处理带逗号的引号背景名、乱序 Break 与带空格红线标志', () => {
    const osu = [
      'osu file format v14',
      '[General]',
      'AudioFilename: song.mp3',
      '[Events]',
      '0,0,"bg,with,comma.jpg",0,0',
      '2,5000,6000',
      '2,1000,2000',
      '[TimingPoints]',
      '0,500,4,1,0,100, 1,0',
      '[HitObjects]',
      '256,192,500,1,0,0:0:0:0:',
      '256,192,2500,1,0,0:0:0:0:',
      '256,192,6500,1,0,0:0:0:0:',
    ].join('\n');
    const parsed = parseOsu(osu);
    expect(parsed.data.events.background).toBe('bg,with,comma.jpg');
    expect(parsed.data.timingPoints[0].uninherited).toBe(true);
    expect(parsed.data.hitObjects.map((o) => o.newCombo)).toEqual([true, true, true]);
  });

  it('pickPassthroughFiles 严格匹配带点扩展名，不误收 backuppng 等非图片文件', () => {
    const entries = {
      'skin.png': new Uint8Array(4),
      'backuppng': new Uint8Array(4),
      'testosb': new Uint8Array(4),
      'story.osb': new Uint8Array(4),
    };
    const res = pickPassthroughFiles(entries, Object.keys(entries));
    expect(res.kept.map((f) => f.filename)).toEqual(['skin.png', 'story.osb']);
    expect(res.ignored.map((f) => f.filename)).toEqual(['backuppng', 'testosb']);
  });

  it('kiaiIntervals 在有序与乱序输入下输出一致且同刻绿线优先于红线', () => {
    const rows = [
      { time: 0, beatLength: 500, meter: 4, sampleSet: 'normal' as const, sampleIndex: 0, volume: 100, uninherited: true, effects: 0 },
      { time: 1000, beatLength: 500, meter: 4, sampleSet: 'normal' as const, sampleIndex: 0, volume: 100, uninherited: true, effects: 0 },
      { time: 1000, beatLength: -100, meter: 4, sampleSet: 'normal' as const, sampleIndex: 0, volume: 100, uninherited: false, effects: 1 },
      { time: 2000, beatLength: -100, meter: 4, sampleSet: 'normal' as const, sampleIndex: 0, volume: 100, uninherited: false, effects: 0 },
    ];
    expect(kiaiIntervals(rows, 0, 3000)).toEqual([{ start: 1000, end: 2000 }]);
    expect(kiaiIntervals([rows[2], rows[1], rows[3], rows[0]], 0, 3000)).toEqual([{ start: 1000, end: 2000 }]);
  });
});
