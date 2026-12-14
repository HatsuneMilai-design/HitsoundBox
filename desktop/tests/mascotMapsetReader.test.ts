import { describe, expect, it } from 'vitest';
import { createEmptyBeatmapData, type EditorBeatmapData } from '@/editor/beatmap/types';
import type { DifficultySet } from '@/editor/beatmap/difficultySet';
import { createSlider } from '@/editor/objects/hitObject';
import {
  buildEditorMapsetSnapshot,
  estimateAudioBitrateKbps,
  inspectImageDimensions,
  inspectWavSample,
} from '@/editor/beatmap/mascotMapsetReader';
import { createMemoryBackend, ProjectAssetStore } from '@/editor/persistence/localStore';

function makePngHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(b.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return b;
}

function makeJpegHeader(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
}

function makePcm16Wav(sampleRate: number, samples: number[]): Uint8Array {
  const dataBytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 36 + dataBytes, true);
  bytes.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  bytes.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set([0x64, 0x61, 0x74, 0x61], 36); // data
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(44 + i * 2, samples[i], true);
  }
  return bytes;
}

describe('mascotMapsetReader 编辑器全文件读取与轻量媒体分析', () => {
  it('正确解析 PNG / JPEG 分辨率、音频码率与 WAV 静音检测', () => {
    expect(inspectImageDimensions(makePngHeader(1920, 1080))).toEqual({
      width: 1920,
      height: 1080,
      format: 'png',
    });
    expect(inspectImageDimensions(makeJpegHeader(2560, 1440))).toEqual({
      width: 2560,
      height: 1440,
      format: 'jpeg',
    });

    expect(estimateAudioBitrateKbps(4_800_000, 120)).toBe(320);

    const silentWav = inspectWavSample(makePcm16Wav(44100, new Array(4410).fill(0)));
    expect(silentWav).toMatchObject({ sampleRate: 44100, channels: 1, bitsPerSample: 16, isSilent: true });

    const loudWav = inspectWavSample(makePcm16Wav(44100, [0, 12000, -14000, 8000]));
    expect(loudWav).toMatchObject({ sampleRate: 44100, channels: 1, bitsPerSample: 16, isSilent: false });
  });

  it('读取全难度快照、媒体资产、未使用文件标记与 .osu/.osb 按需摘录', async () => {
    const assetStore = new ProjectAssetStore(createMemoryBackend());
    const pid = 'proj-1';

    const cur: EditorBeatmapData = createEmptyBeatmapData();
    cur.metadata = {
      artist: 'Camellia',
      artistUnicode: 'かめりあ',
      title: 'Test Track',
      titleUnicode: 'Test Track',
      creator: 'MapperA',
      version: 'Insane',
      source: '',
      tags: 'electronic',
      beatmapId: 101,
      beatmapSetId: 202,
    };
    cur.general.audioFilename = 'audio.mp3';
    cur.events.background = 'bg.png';
    cur.timingPoints.push({
      time: 1000,
      beatLength: 500,
      meter: 4,
      sampleSet: 'soft',
      sampleIndex: 2,
      volume: 70,
      uninherited: true,
      effects: 0,
    });
    cur.hitObjects.push({
      id: 'h1',
      kind: 'circle',
      x: 256,
      y: 192,
      time: 1000,
      newCombo: true,
      comboOffset: 0,
      hitSound: { whistle: false, finish: false, clap: true },
      hitSample: { normalSet: 'soft', additionSet: 'soft', customIndex: 2, volume: 0 },
    });

    const blobFrom = (bytes: Uint8Array) => {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return new Blob([copy]);
    };

    await assetStore.saveAudio(pid, 'audio.mp3', new Blob([new Uint8Array(4_800_000)]));
    await assetStore.saveBackground(pid, 'bg.png', blobFrom(makePngHeader(3840, 2160)));
    await assetStore.saveEmbeddedSample(pid, 'soft-hitclap2.wav', blobFrom(makePcm16Wav(44100, [0, 9000])));
    await assetStore.saveEmbeddedSample(pid, 'unused-silent.wav', blobFrom(makePcm16Wav(44100, [0, 0, 0, 0])));
    await assetStore.saveExtraFile(pid, 'song.osb', new Blob(['[Events]\nSprite,Background,Centre,"sb/flash.png",320,240\n']));
    await assetStore.saveExtraFile(pid, 'sb/flash.png', blobFrom(makePngHeader(640, 480)));

    const normalDiff: EditorBeatmapData = {
      ...createEmptyBeatmapData(),
      metadata: { ...cur.metadata, version: 'Normal', tags: 'different_tag' },
      general: { ...cur.general, previewTime: 30000 },
    };
    await assetStore.saveDifficulty(pid, 'd2', {
      kind: 'beatmap',
      beatmap: normalDiff,
      formatVersion: 14,
      sampleMap: {},
    });

    const snap = await buildEditorMapsetSnapshot({
      beatmap: cur,
      difficultySet: {
        currentId: 'd1',
        entries: [
          { id: 'd1', version: 'Insane', mode: 0, objectCount: 1, filename: 'Camellia - Test Track (MapperA) [Insane].osu' },
          { id: 'd2', version: 'Normal', mode: 0, objectCount: 0, filename: 'Camellia - Test Track (MapperA) [Normal].osu' },
        ],
      },
      projectId: pid,
      assetStore,
      extraFiles: ['song.osb', 'sb/flash.png'],
      audioDurationSec: 120,
      query: '看下 song.osb 的内容',
    });

    expect(snap.difficultyCount).toBe(2);
    expect(snap.files.some((f) => f.filename === 'audio.mp3' && f.bitrateKbps === 320)).toBe(true);
    expect(snap.files.some((f) => f.filename === 'bg.png' && f.width === 3840 && f.height === 2160)).toBe(true);
    expect(snap.files.some((f) => f.filename === 'unused-silent.wav' && f.isSilent === true && f.unused === true)).toBe(true);
    expect(snap.files.some((f) => f.filename === 'sb/flash.png' && f.unused === false)).toBe(true);
    expect(snap.observations.some((o) => o.includes('320 kbps'))).toBe(true);
    expect(snap.observations.some((o) => o.includes('3840×2160'))).toBe(true);
    expect(snap.observations.some((o) => o.includes('Tags'))).toBe(true);
    expect(snap.fileExcerpts.some((ex) => ex.filename === 'song.osb' && ex.excerpt.includes('sb/flash.png'))).toBe(true);
  });

  it('采集 comboColours 与编辑器 editState 上下文', async () => {
    const assetStore = new ProjectAssetStore(createMemoryBackend());
    const beatmap = createEmptyBeatmapData();
    beatmap.colours.combo = [
      [255, 102, 171],
      [64, 196, 255],
    ];
    beatmap.colours.custom['SliderBorder'] = '255,255,255';
    beatmap.timingPoints.push({
      time: 0,
      beatLength: 500,
      meter: 4,
      sampleSet: 'soft',
      sampleIndex: 1,
      volume: 85,
      uninherited: true,
      effects: 0,
    });
    beatmap.hitObjects.push(
      {
        id: 'obj-1',
        kind: 'circle',
        x: 120,
        y: 180,
        time: 1000,
        newCombo: true,
        comboOffset: 0,
        hitSound: { whistle: false, finish: false, clap: false },
        hitSample: { normalSet: 'soft', additionSet: 'soft', customIndex: 0, volume: 0 },
      },
      {
        id: 'obj-2',
        kind: 'slider',
        x: 200,
        y: 180,
        time: 1500,
        newCombo: false,
        comboOffset: 0,
        curvePoints: [
          { x: 200, y: 180, type: 'P' },
          { x: 260, y: 120 },
          { x: 320, y: 180 },
        ],
        spanCount: 1,
        pixelLength: 140,
        hitSound: { whistle: false, finish: false, clap: false },
        hitSample: { normalSet: 'soft', additionSet: 'soft', customIndex: 0, volume: 0 },
        edgeSounds: [
          { whistle: false, finish: false, clap: false },
          { whistle: false, finish: false, clap: false },
        ],
        edgeSets: [
          { normalSet: 'soft', additionSet: 'soft' },
          { normalSet: 'soft', additionSet: 'soft' },
        ],
      },
    );

    const snap = await buildEditorMapsetSnapshot({
      beatmap,
      difficultySet: null,
      projectId: null,
      assetStore,
      extraFiles: [],
      audioDurationSec: 60,
      selectionIds: ['obj-1'],
      playheadMs: 1000,
      editMode: 'objects',
      beatDivisor: 4,
    });
    expect(snap.difficulties[0].comboColours).toEqual(['#ff66ab', '#40c4ff']);
    expect(snap.difficulties[0].sliderBorder).toBe('#ffffff');
    expect(snap.editState).toEqual({
      editMode: 'objects',
      liveReadOnly: false,
      playheadMs: 1000,
      beatDivisor: 4,
      selectedIds: ['obj-1'],
    });
  });

  it('大尺寸 WAV 深处仅单个非零采样点时不再因抽样跳步误判为静音', () => {
    const samples = new Array<number>(70000).fill(0);
    samples[54321] = 2400;
    const wav = makePcm16Wav(44100, samples);
    const info = inspectWavSample(wav);
    expect(info).not.toBeNull();
    expect(info!.isSilent).toBe(false);
  });

  it('将滑条尾时长计入 drainTimeSec 与 totalTimeSec，且不可读难度不伪造参数并抑制 unused 误报', async () => {
    const base = createEmptyBeatmapData();
    base.metadata.title = 'Slider Drain';
    base.metadata.artist = 'Artist';
    base.metadata.creator = 'Mapper';
    base.metadata.version = 'Normal';
    base.general.audioFilename = 'audio.mp3';
    base.difficulty.sliderMultiplier = 1.4;
    base.timingPoints.push({
      time: 1000,
      beatLength: 500,
      meter: 4,
      sampleSet: 'normal',
      sampleIndex: 0,
      volume: 100,
      uninherited: true,
      effects: 0,
    });
    base.hitObjects.push(
      createSlider({
        id: 'sl-tail',
        x: 100,
        y: 100,
        time: 1000,
        curvePoints: [{ x: 100, y: 100 }, { x: 240, y: 100 }],
        spanCount: 4,
        pixelLength: 140,
      }),
    );

    const store = new ProjectAssetStore(createMemoryBackend());
    const diffSet: DifficultySet = {
      currentId: 'd-cur',
      entries: [
        { id: 'd-cur', filename: 'Normal.osu', version: 'Normal', mode: 0, objectCount: 1 },
        { id: 'd-bad', filename: 'Broken.osu', version: 'Broken', mode: 0, objectCount: 1 },
      ],
    };
    const extraFiles = ['unused-looking.png'];

    const snap = await buildEditorMapsetSnapshot({
      beatmap: base,
      difficultySet: diffSet,
      projectId: 'proj-unreadable',
      assetStore: store,
      extraFiles,
      audioDurationSec: null,
    });

    // 140px / (100 * 1.4) * 500ms * 4 spans = 2000ms => lastTime = 3000ms, drain = 2s, total = 3s
    expect(snap.difficulties[0].drainTimeSec).toBe(2);
    expect(snap.difficulties[0].totalTimeSec).toBe(3);
    expect(snap.difficultyCount).toBe(2);
    expect(snap.difficulties).toHaveLength(1);
    expect(snap.files.some((f) => f.filename === 'Broken.osu' && f.kind === 'osu')).toBe(true);
    expect(snap.observations.some((o) => o.includes('Broken.osu'))).toBe(true);
    const extraEntry = snap.files.find((f) => f.filename === 'unused-looking.png');
    expect(extraEntry?.unused).toBeUndefined();
    expect(snap.observations.some((o) => o.includes('unused-looking.png'))).toBe(false);
  });
});
