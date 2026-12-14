import { baseName } from './fileNames';

export const OSU_BG_ALLOWED_EXTS = new Set(['jpg', 'jpeg']);
export const OSU_BG_MAX_BYTES = Math.floor(2.5 * 1024 * 1024);
export const OSU_BG_MIN_WIDTH = 160;
export const OSU_BG_MIN_HEIGHT = 120;
export const OSU_BG_MAX_WIDTH = 2560;
export const OSU_BG_MAX_HEIGHT = 1440;

const bitmapExtensions = new Set([...OSU_BG_ALLOWED_EXTS, 'png', 'webp', 'bmp', 'gif']);

function extension(filename: string): string {
  const name = baseName(filename);
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

export function isOsuBackgroundImageFilename(filename: string): boolean {
  return OSU_BG_ALLOWED_EXTS.has(extension(filename));
}

export function isBitmapImageFilename(filename: string): boolean {
  return bitmapExtensions.has(extension(filename));
}

export function parseJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0 || marker === 1 || (marker >= 0xd0 && marker <= 0xd8)) continue;

    // The length includes its two bytes, but excludes the marker and its padding.
    if (offset + 2 > bytes.length) return null;
    const length = bytes[offset] * 256 + bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 7) return null;
      const height = bytes[offset + 3] * 256 + bytes[offset + 4];
      const width = bytes[offset + 5] * 256 + bytes[offset + 6];
      return width && height ? { width, height } : null;
    }
    offset += length;
  }
  return null;
}

export function validateOsuBackgroundImage(input: { name: string; size: number; bytes: Uint8Array }):
  { ok: true; width: number; height: number } | { ok: false; reason: string } {
  const { name, size, bytes } = input;
  if (!isOsuBackgroundImageFilename(name)) {
    return { ok: false, reason: '背景图片仅支持 .jpg / .jpeg 格式（osu! 官方要求）' };
  }
  const largerSize = Math.max(size, bytes.byteLength);
  if (largerSize > OSU_BG_MAX_BYTES) {
    return { ok: false, reason: `背景图片大小超出 osu! 官方 2.5 MB 限制（当前 ${(size / (1024 * 1024)).toFixed(2)} MB）` };
  }
  if (size === 0 || bytes.byteLength === 0) return { ok: false, reason: '背景图片文件为空' };
  if (size !== bytes.byteLength) return { ok: false, reason: '背景图片文件大小与实际字节数不一致' };

  const dimensions = parseJpegDimensions(bytes);
  if (!dimensions) return { ok: false, reason: '背景图片不是有效的 JPG 文件' };
  const { width, height } = dimensions;
  if (width < OSU_BG_MIN_WIDTH || height < OSU_BG_MIN_HEIGHT || width > OSU_BG_MAX_WIDTH || height > OSU_BG_MAX_HEIGHT) {
    return { ok: false, reason: `背景图片分辨率为 ${width}×${height}，不符合 osu! 官方要求（需在 160×120 至 2560×1440 之间）` };
  }
  return { ok: true, width, height };
}

export function parseAudioFilenameMetadata(rawFilename: string) {
  // eslint-disable-next-line no-control-regex
  const name = baseName(rawFilename).replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim();
  const stem = name.replace(/\.[^.]*$/, '').trim();
  const separator = /\s+[-–—]\s+/.exec(stem);
  const artist = separator ? stem.slice(0, separator.index).trim() : '';
  const title = separator ? stem.slice(separator.index + separator[0].length).trim() : stem;
  return { artist, title, artistUnicode: artist, titleUnicode: title };
}

export function createBeatmapDataFromAudio(options: {
  audioFilename: string;
  backgroundFilename?: string;
  creator?: string;
  artist?: string;
  title?: string;
  version?: string;
  bpm?: number;
}) {
  const parsed = parseAudioFilenameMetadata(options.audioFilename);
  const artist = options.artist ?? parsed.artist;
  const title = options.title ?? parsed.title;
  const bpm = options.bpm ?? 120;
  return {
    general: {
      audioFilename: options.audioFilename, audioLeadIn: 0, previewTime: -1,
      sampleSet: 'normal' as const, sampleVolume: 100, stackLeniency: 0.7, countdown: 0,
    },
    editor: { bookmarks: [], distanceSpacing: 1, beatDivisor: 4, gridSize: 4, timelineZoom: 1 },
    metadata: {
      artist, artistUnicode: artist, title, titleUnicode: title,
      creator: options.creator ?? '', version: options.version ?? 'Normal',
      source: '', tags: '', beatmapId: 0, beatmapSetId: 0,
    },
    difficulty: { hp: 5, cs: 5, od: 5, ar: 5, sliderMultiplier: 1.4, sliderTickRate: 1 },
    timingPoints: [{
      time: 0, beatLength: 60000 / (bpm > 0 ? bpm : 120), meter: 4, sampleSet: 'normal' as const,
      sampleIndex: 0, volume: 100, uninherited: true, effects: 0,
    }],
    hitObjects: [],
    colours: { combo: [], custom: {} },
    events: {
      ...(options.backgroundFilename ? { background: options.backgroundFilename } : {}),
      videos: [], breaks: [],
    },
    sampleFiles: {},
  };
}

export type EditorDroppedFiles<T> =
  | { kind: 'hsb'; file: T }
  | { kind: 'osz'; file: T }
  | { kind: 'osu'; file: T }
  | { kind: 'new-beatmap-audio'; audioFile: T; imageFile?: T; rejectedImageFile?: T }
  | { kind: 'background-image'; imageFile: T }
  | { kind: 'unsupported-background-image'; file: T }
  | { kind: 'local-sample'; sampleFile: T }
  | { kind: 'skin'; skinFile: T }
  | { kind: 'unsupported' };

export function classifyEditorDroppedFiles<T extends { name: string }>(files: readonly T[]): EditorDroppedFiles<T> {
  const firstWith = (ext: string) => files.find(file => extension(file.name) === ext);
  for (const kind of ['hsb', 'osz', 'osu'] as const) {
    const file = firstWith(kind);
    if (file) return { kind, file };
  }
  const audioFile = firstWith('mp3');
  const imageFile = files.find(file => isOsuBackgroundImageFilename(file.name));
  if (imageFile) {
    return audioFile ? { kind: 'new-beatmap-audio', audioFile, imageFile } : { kind: 'background-image', imageFile };
  }
  const rejectedImageFile = files.find(file => isBitmapImageFilename(file.name));
  if (audioFile) return { kind: 'new-beatmap-audio', audioFile, ...(rejectedImageFile ? { rejectedImageFile } : {}) };
  if (rejectedImageFile) return { kind: 'unsupported-background-image', file: rejectedImageFile };

  const sampleFile = files.find(file => ['wav', 'ogg'].includes(extension(file.name)));
  if (sampleFile) return { kind: 'local-sample', sampleFile };
  const skinFile = firstWith('osk');
  return skinFile ? { kind: 'skin', skinFile } : { kind: 'unsupported' };
}
