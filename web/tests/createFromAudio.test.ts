import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '../src/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type EditorBeatmapData } from '../src/editor/beatmap/types';
import { SetBackgroundCommand } from '../src/editor/history/commands';
import { EditorHistory } from '../src/editor/history/history';
import {
  classifyEditorDroppedFiles, createBeatmapDataFromAudio, isBitmapImageFilename,
  isOsuBackgroundImageFilename, parseAudioFilenameMetadata, parseJpegDimensions,
  validateOsuBackgroundImage,
} from '../src/editor/import/createFromAudio';

describe('audio import', () => {
  it.each([
    ['Artist - Title.mp3', 'Artist', 'Title'],
    ['Solo.v2.mp3', '', 'Solo.v2'],
    ['A-B - Part 1 - Part 2.mp3', 'A-B', 'Part 1 - Part 2'],
    ['C:\\mix/歌曲\\歌手 – 歌名.MP3', '歌手', '歌名'],
    ['   Artist   —   Title  .mp3  ', 'Artist', 'Title'],
    ['Ar\r\ntist - T\u0000itle.mp3\n', 'Artist', 'Title'],
  ])('reads %j', (filename, artist, title) => {
    expect(parseAudioFilenameMetadata(filename)).toEqual({ artist, title, artistUnicode: artist, titleUnicode: title });
  });

  it('matches every empty map default except the audio import fields', () => {
    const audioFilename = 'A - B.mp3';
    const map: EditorBeatmapData = createBeatmapDataFromAudio({ audioFilename });
    const expected = createEmptyBeatmapData();
    expected.general.audioFilename = audioFilename;
    expected.general.countdown = 0;
    Object.assign(expected.metadata, { artist: 'A', artistUnicode: 'A', title: 'B', titleUnicode: 'B', version: 'Normal' });
    expected.timingPoints.push({
      time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0,
    });
    expect(map).toStrictEqual(expected);
  });

  it('applies overrides, including an explicitly empty artist', () => {
    const map = createBeatmapDataFromAudio({
      audioFilename: 'A - B.mp3', backgroundFilename: 'bg.jpg', artist: '', title: '曲名',
      creator: 'mapper', version: 'Hard', bpm: 150,
    });
    expect(map.events).toStrictEqual({ background: 'bg.jpg', videos: [], breaks: [] });
    expect(map.metadata).toMatchObject({ artist: '', artistUnicode: '', title: '曲名', titleUnicode: '曲名', creator: 'mapper', version: 'Hard' });
    expect(map.timingPoints[0].beatLength).toBe(400);
    expect(createBeatmapDataFromAudio({ audioFilename: 'a.mp3', bpm: 0 }).timingPoints[0].beatLength).toBe(500);
  });
});

// One-component SOF header. Dimensions are available before the entropy-coded scan.
function frame(width: number, height: number, marker = 0xc0) {
  return [0xff, marker, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0];
}

function jpeg(width = 1920, height = 1080, marker = 0xc0) {
  return Uint8Array.from([0xff, 0xd8, ...frame(width, height, marker), 0xff, 0xd9]);
}

function validate(bytes: Uint8Array, name = 'Background.JPEG', size = bytes.byteLength) {
  return validateOsuBackgroundImage({ name, size, bytes });
}

describe('JPEG backgrounds', () => {
  // Complete 1920×1080 grayscale JPEGs encoded by Pillow, deflated to keep the fixtures small.
  it.each([
    ['baseline', 'eNrtzjsKwkAYxPFvQbMbE/GVxpAYUUGFEHwEVFAshICeyqNZeAgfjTdZTSn2Vv/fdFMMY2/2Jc1TcSxEKRH1idinHMQ4jnaqRmvtuqbmB3Xf8/xuu9MI4jDpxWEU9UfZuD9Ih1E0WU3T2TzP82S82a0X22yZL+xFPFNZ67NSLbFXCcrlb2Xb/G0fYsorewEAAAAAAAAAAAAAAP9h7293uhir'],
    ['progressive', 'eNrt2M0KgkAUBeA7kTNjGlm5SbSyggokyoQMCheBUO8U9GzRQ/Sz6U0mhVpUUOvifLOcwx2Y3bnqqK5kbdJ1SowRseyQutCKJOeCa1IIoeuyZNpl0zDMRq1esT2n1fQc1233Rv12J+i67mA2DMaTKIpa/fkyDhejaRSqPRmyGIsdY1VSB7Lzyc/UmWT+6PsNAAAAAAAAAPyCvPFbr73+em/8TCts/Y8JnnxLsMTPEo8NgoUfBwAAAAAAAPi/DUJiZe3/dANUEy6e'],
  ])('reads a complete %s JPEG', (_, compressed) => {
    const bytes = inflateSync(Buffer.from(compressed, 'base64'));
    expect(validate(bytes)).toStrictEqual({ ok: true, width: 1920, height: 1080 });
  });

  it.each([[1920, 1080, 0xc0], [1920, 1080, 0xc2], [160, 120, 0xc0], [2560, 1440, 0xc2]])(
    'accepts %i x %i (marker %i)', (width, height, marker) => {
      const bytes = jpeg(width, height, marker);
      expect(parseJpegDimensions(bytes)).toEqual({ width, height });
      expect(validate(bytes)).toEqual({ ok: true, width, height });
    },
  );

  it('skips APP1 payload, marker fill and standalone markers before the frame', () => {
    const bytes = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe1, 0, 10, 69, 120, 105, 102, 0, 0, 0xff, 0xc0,
      0xff, 0xff, 0x01, 0xff, 0xd3, 0xff, 0x00, 0xff, ...frame(320, 240),
    ]);
    expect(parseJpegDimensions(bytes)).toEqual({ width: 320, height: 240 });
  });

  it.each([
    [], [0xff], [0xff, 0xff], [0xe1, 0], [0xe1, 0, 0], [0xe1, 0, 1], [0xe1, 0xff, 0xff],
    [0xc0, 0, 6, 8, 1, 0, 1, 0], [0xc0, 0, 11, 8, 1, 0, 1, 0],
    [0xda, ...frame(320, 240)], [0xd9, ...frame(320, 240)], [0xc4, ...frame(320, 240)],
  ].map(tail => ({ tail })))('rejects malformed or prematurely terminated header $tail', ({ tail }) => {
    const bytes = Uint8Array.from([0xff, 0xd8, 0xff, ...tail]);
    expect(parseJpegDimensions(bytes)).toBeNull();
    expect(validate(bytes)).toEqual({ ok: false, reason: '背景图片不是有效的 JPG 文件' });
  });

  it('requires SOI and positive dimensions', () => {
    for (const bytes of [Uint8Array.of(0, 0xd8, 0xff), jpeg(0, 120), jpeg(160, 0)]) {
      expect(parseJpegDimensions(bytes)).toBeNull();
    }
  });

  it.each([[159, 120], [160, 119], [2561, 1440], [1920, 1441]])('rejects %i x %i', (w, h) => {
    expect(validate(jpeg(w, h))).toEqual({
      ok: false, reason: `背景图片分辨率为 ${w}×${h}，不符合 osu! 官方要求（需在 160×120 至 2560×1440 之间）`,
    });
  });

  it('checks both byte counts and the inclusive 2.5 MiB boundary', () => {
    const over = new Uint8Array(2621441);
    over.set(jpeg());
    const limit = over.subarray(0, 2621440);
    expect(validate(limit).ok).toBe(true);
    expect(validate(over)).toEqual({ ok: false, reason: '背景图片大小超出 osu! 官方 2.5 MB 限制（当前 2.50 MB）' });
    expect(validate(over, 'a.jpg', limit.length).ok).toBe(false);
    expect(validate(limit, 'a.jpg', over.length).ok).toBe(false);
    expect(validate(jpeg(), 'a.jpg', 2).ok).toBe(false);
    expect(validate(new Uint8Array())).toEqual({ ok: false, reason: '背景图片文件为空' });
  });

  it.each(['a.PNG', 'a.webp'])('rejects non-JPEG bitmap %s', name => {
    expect(isBitmapImageFilename(name)).toBe(true);
    expect(isOsuBackgroundImageFilename(name)).toBe(false);
    expect(validate(jpeg(), name)).toEqual({ ok: false, reason: '背景图片仅支持 .jpg / .jpeg 格式（osu! 官方要求）' });
  });
});

describe('drop priority', () => {
  const groups = [
    ['a.HSB', 'hsb', 'file'], ['a.osz', 'osz', 'file'], ['a.OSU', 'osu', 'file'],
    ['a.MP3', 'new-beatmap-audio', 'audioFile'], ['a.JpG', 'background-image', 'imageFile'],
    ['a.PNG', 'unsupported-background-image', 'file'], ['a.ogg', 'local-sample', 'sampleFile'], ['a.osk', 'skin', 'skinFile'],
  ];
  it.each(groups)('%s wins over lower-priority types even when last', (name, kind, key) => {
    const index = groups.findIndex(([first]) => first === name);
    const files = groups.slice(index).reverse().map(([filename]) => ({ name: filename }));
    const expected = { kind, [key]: files.at(-1) };
    if (kind === 'new-beatmap-audio') Object.assign(expected, { imageFile: files.find(f => f.name === 'a.JpG') });
    expect(classifyEditorDroppedFiles(files)).toStrictEqual(expected);
  });

  it('pairs the first MP3 with the first JPEG or identifies the first rejected bitmap', () => {
    const [audioFile, otherAudio, rejectedImageFile, imageFile] = ['a.mp3', 'b.mp3', 'bad.GIF', 'bg.JPEG'].map(name => ({ name }));
    expect(classifyEditorDroppedFiles([audioFile, otherAudio])).toStrictEqual({ kind: 'new-beatmap-audio', audioFile });
    expect(classifyEditorDroppedFiles([rejectedImageFile, audioFile, { name: 'b.bmp' }])).toStrictEqual({ kind: 'new-beatmap-audio', audioFile, rejectedImageFile });
    expect(classifyEditorDroppedFiles([rejectedImageFile, imageFile, audioFile, { name: 'b.jpg' }])).toStrictEqual({ kind: 'new-beatmap-audio', audioFile, imageFile });
  });

  it.each(['PNG', 'webp', 'bmp', 'gif'])('identifies standalone .%s backgrounds', ext => {
    const file = { name: 'bad.' + ext };
    expect(classifyEditorDroppedFiles([file])).toStrictEqual({ kind: 'unsupported-background-image', file });
  });

  it('accepts WAV samples and handles empty or unrelated drops', () => {
    const sampleFile = { name: 'kick.WAV' };
    expect(classifyEditorDroppedFiles([sampleFile])).toStrictEqual({ kind: 'local-sample', sampleFile });
    for (const files of [[], [{ name: 'jpg' }, { name: 'bg.jpg.txt' }]]) {
      expect(classifyEditorDroppedFiles(files)).toStrictEqual({ kind: 'unsupported' });
    }
  });
});

it('tracks background replacement through execute, undo and redo', () => {
  const model = new EditorBeatmap(createBeatmapDataFromAudio({ audioFilename: 'a.mp3', backgroundFilename: 'old.jpg' }));
  const history = new EditorHistory(model);
  history.execute(new SetBackgroundCommand(model.data.events.background, 'new.jpg'));
  expect(model.data.events.background).toBe('new.jpg');
  history.undo();
  expect(model.data.events.background).toBe('old.jpg');
  history.redo();
  expect(model.data.events.background).toBe('new.jpg');
});
