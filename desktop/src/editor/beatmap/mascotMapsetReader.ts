import type { DifficultySet } from './difficultySet';
import { ControlPoints } from './controlPoints';
import { serializeOsu } from '../export/osuWriter';
import { parseSampleFileKey, BEATMAP_SAMPLE_NAMES } from '../hitsound/beatmapSamples';
import { baseName, embeddedSampleSlotKey } from '../import/fileNames';
import type { LiveViewerAssetsSnapshot } from '../live/liveViewerAssets';
import type { ProjectAssetStore } from '../persistence/localStore';
import type { MascotEditorEditState } from './mascotEditTypes';
import { inspectBeatmapSnap, sliderDurationFromParams } from './snapInspector';
import { rgbToHex } from './songSetup';
import type { EditorBeatmapData, SampleSetName } from './types';

export type MascotEditorFileKind = 'osu' | 'osb' | 'audio' | 'background' | 'video' | 'sample' | 'skin' | 'other';

export interface MascotEditorFileEntry {
  filename: string;
  kind: MascotEditorFileKind;
  sizeBytes?: number;
  width?: number;
  height?: number;
  format?: string;
  durationSec?: number | null;
  bitrateKbps?: number | null;
  sampleRate?: number | null;
  channels?: number | null;
  bitsPerSample?: number | null;
  isSilent?: boolean;
  source?: string;
  referencedBy?: string[];
  unused?: boolean;
}

export interface MascotEditorDifficultySnapshot {
  filename: string;
  version: string;
  mode: number;
  isCurrent: boolean;
  artist: string;
  artistUnicode: string;
  title: string;
  titleUnicode: string;
  creator: string;
  source: string;
  tags: string;
  audioFilename: string;
  audioLeadIn: number;
  previewTime: number;
  stackLeniency: number;
  background: string | null;
  cs: number;
  ar: number;
  od: number;
  hp: number;
  sliderMultiplier: number;
  sliderTickRate: number;
  objectCount: number;
  circleCount: number;
  sliderCount: number;
  spinnerCount: number;
  drainTimeSec: number;
  totalTimeSec: number;
  bpmMin: number | null;
  bpmMax: number | null;
  redLineCount: number;
  greenLineCount: number;
  breakCount: number;
  comboColorCount: number;
  comboColours: string[];
  sliderTrackOverride: string | null;
  sliderBorder: string | null;
  sampleSet: string;
  sampleVolume: number;
  unsnappedCount?: number;
  unsnappedSamples?: {
    timeMs: number;
    timestamp: string;
    part: string;
    partLabel: string;
    offsetMs: number;
    nearestDivisor: number;
  }[];
}

export interface MascotEditorFileExcerpt {
  filename: string;
  kind: 'osu' | 'osb' | 'text';
  excerpt: string;
  truncated: boolean;
}

export interface MascotEditorMapsetContext {
  projectId: string | null;
  folderName: string | null;
  isLiveViewer: boolean;
  currentDifficulty: string;
  difficultyCount: number;
  totalFileCount: number;
  difficulties: MascotEditorDifficultySnapshot[];
  files: MascotEditorFileEntry[];
  observations: string[];
  fileExcerpts: MascotEditorFileExcerpt[];
  editState?: MascotEditorEditState;
}

export interface ImageDimensionInfo {
  width: number;
  height: number;
  format: 'png' | 'jpeg' | 'webp' | 'gif' | 'bmp';
}

export interface WavSampleInfo {
  sampleRate: number | null;
  channels: number | null;
  bitsPerSample: number | null;
  durationMs: number | null;
  isSilent: boolean;
}

function u16LE(b: Uint8Array, i: number): number {
  return b[i] | (b[i + 1] << 8);
}

function u32LE(b: Uint8Array, i: number): number {
  return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
}

function u16BE(b: Uint8Array, i: number): number {
  return (b[i] << 8) | b[i + 1];
}

function u32BE(b: Uint8Array, i: number): number {
  return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
}

function readAscii(b: Uint8Array, start: number, len: number): string {
  let s = '';
  for (let i = 0; i < len && start + i < b.length; i++) {
    s += String.fromCharCode(b[start + i]);
  }
  return s;
}

/** 从 PNG / JPEG / WebP / GIF / BMP 文件头解析图像分辨率。 */
export function inspectImageDimensions(bytes: Uint8Array): ImageDimensionInfo | null {
  if (bytes.length < 10) return null;

  // PNG
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const width = u32BE(bytes, 16);
    const height = u32BE(bytes, 20);
    return width > 0 && height > 0 ? { width, height, format: 'png' } : null;
  }

  // GIF
  if (bytes.length >= 10 && (readAscii(bytes, 0, 6) === 'GIF87a' || readAscii(bytes, 0, 6) === 'GIF89a')) {
    const width = u16LE(bytes, 6);
    const height = u16LE(bytes, 8);
    return width > 0 && height > 0 ? { width, height, format: 'gif' } : null;
  }

  // BMP
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const width = u32LE(bytes, 18) | 0;
    const height = Math.abs(u32LE(bytes, 22) | 0);
    return width > 0 && height > 0 ? { width, height, format: 'bmp' } : null;
  }

  // WebP
  if (bytes.length >= 30 && readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WEBP') {
    const chunk = readAscii(bytes, 12, 4);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height, format: 'webp' };
    }
    if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = u32LE(bytes, 21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return { width, height, format: 'webp' };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = u16LE(bytes, 26) & 0x3fff;
      const height = u16LE(bytes, 28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height, format: 'webp' } : null;
    }
  }

  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2;
    while (pos + 4 < bytes.length) {
      if (bytes[pos] !== 0xff) {
        pos += 1;
        continue;
      }
      while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
      if (pos >= bytes.length) break;
      const marker = bytes[pos];
      pos += 1;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (pos + 2 > bytes.length) break;
      const segLen = u16BE(bytes, pos);
      if (segLen < 2) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && pos + 7 < bytes.length) {
        const height = u16BE(bytes, pos + 3);
        const width = u16BE(bytes, pos + 5);
        return width > 0 && height > 0 ? { width, height, format: 'jpeg' } : null;
      }
      pos += segLen;
    }
  }

  return null;
}

/** 解析 WAV 文件头的采样率、声道、位深、时长，并检测是否为空声/静音 WAV。 */
export function inspectWavSample(bytes: Uint8Array): WavSampleInfo | null {
  if (bytes.length === 0) {
    return { sampleRate: null, channels: null, bitsPerSample: null, durationMs: 0, isSilent: true };
  }
  if (bytes.length < 12 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WAVE') {
    return null;
  }

  let audioFormat = 1;
  let channels: number | null = null;
  let sampleRate: number | null = null;
  let bitsPerSample: number | null = null;
  let dataOffset = -1;
  let dataSize = 0;

  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const id = readAscii(bytes, pos, 4);
    const size = u32LE(bytes, pos + 4);
    const body = pos + 8;
    if (id === 'fmt ' && body + 16 <= bytes.length) {
      audioFormat = u16LE(bytes, body);
      channels = u16LE(bytes, body + 2);
      sampleRate = u32LE(bytes, body + 4);
      bitsPerSample = u16LE(bytes, body + 14);
    } else if (id === 'data') {
      dataOffset = body;
      dataSize = Math.min(size, Math.max(0, bytes.length - body));
    }
    pos = body + size + (size % 2);
  }

  const byteRate =
    sampleRate && channels && bitsPerSample ? (sampleRate * channels * bitsPerSample) / 8 : 0;
  const durationMs = byteRate > 0 ? Math.round((dataSize / byteRate) * 1000) : null;

  if (dataOffset < 0 || dataSize === 0) {
    return { sampleRate, channels, bitsPerSample, durationMs: 0, isSilent: true };
  }

  let isSilent = false;
  if (bitsPerSample === 8) {
    let maxDev = 0;
    const end = dataOffset + dataSize;
    const step = 1;
    for (let i = dataOffset; i < end; i += step) {
      const dev = Math.abs(bytes[i] - 128);
      if (dev > maxDev) maxDev = dev;
    }
    isSilent = maxDev <= 1;
  } else if (bitsPerSample === 16) {
    let peak = 0;
    const end = dataOffset + dataSize - 1;
    const frameStep = 2;
    for (let i = dataOffset; i < end; i += frameStep) {
      let s = bytes[i] | (bytes[i + 1] << 8);
      if (s >= 0x8000) s -= 0x10000;
      const abs = Math.abs(s);
      if (abs > peak) peak = abs;
    }
    isSilent = peak <= 1;
  } else if (bitsPerSample === 24) {
    let peak = 0;
    const end = dataOffset + dataSize - 2;
    const frameStep = 3;
    for (let i = dataOffset; i < end; i += frameStep) {
      let s = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16);
      if (s >= 0x800000) s -= 0x1000000;
      const abs = Math.abs(s);
      if (abs > peak) peak = abs;
    }
    isSilent = peak <= 16;
  } else if (bitsPerSample === 32 && audioFormat === 3) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + dataOffset, dataSize);
    let peak = 0;
    const step = 4;
    for (let off = 0; off + 4 <= dataSize; off += step) {
      const abs = Math.abs(view.getFloat32(off, true));
      if (abs > peak) peak = abs;
    }
    isSilent = peak <= 1e-4;
  } else if (bitsPerSample === 32 && audioFormat === 1) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + dataOffset, dataSize);
    let peak = 0;
    const step = 4;
    for (let off = 0; off + 4 <= dataSize; off += step) {
      const abs = Math.abs(view.getInt32(off, true)) / 0x80000000;
      if (abs > peak) peak = abs;
    }
    isSilent = peak <= 1e-4;
  }

  return { sampleRate, channels, bitsPerSample, durationMs, isSilent };
}

export function estimateAudioBitrateKbps(sizeBytes: number, durationSec: number | null): number | null {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || !durationSec || !Number.isFinite(durationSec) || durationSec <= 0) {
    return null;
  }
  return Math.round((sizeBytes * 8) / (durationSec * 1000));
}

function normRef(raw: string): string {
  return raw.trim().replace(/^"+|"+$/g, '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

function extOf(name: string): string {
  const clean = name.split('?')[0].split('#')[0];
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : '';
}

function classifyExtraFile(filename: string): MascotEditorFileKind {
  const ext = extOf(filename);
  if (ext === 'osb') return 'osb';
  if (ext === 'osu') return 'osu';
  if (['mp4', 'avi', 'flv', 'mkv', 'webm', 'mov'].includes(ext)) return 'video';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext)) return 'skin';
  if (['wav', 'ogg', 'mp3'].includes(ext)) return 'audio';
  return 'other';
}

function computeDrainAndBpm(data: EditorBeatmapData): {
  drainTimeSec: number;
  totalTimeSec: number;
  bpmMin: number | null;
  bpmMax: number | null;
  redLineCount: number;
  greenLineCount: number;
  circleCount: number;
  sliderCount: number;
  spinnerCount: number;
} {
  let circleCount = 0;
  let sliderCount = 0;
  let spinnerCount = 0;
  const controlPoints = new ControlPoints(data.timingPoints);
  let firstTime = Number.POSITIVE_INFINITY;
  let lastTime = 0;

  for (const obj of data.hitObjects) {
    if (obj.kind === 'circle') circleCount += 1;
    else if (obj.kind === 'slider') sliderCount += 1;
    else if (obj.kind === 'spinner') spinnerCount += 1;
    if (obj.time < firstTime) firstTime = obj.time;
    let end = obj.time;
    if (obj.kind === 'spinner') end = Math.max(end, obj.endTime);
    if (obj.kind === 'slider') {
      end += sliderDurationFromParams(obj, obj.time, data.difficulty.sliderMultiplier, controlPoints) ?? 0;
    }
    if (end > lastTime) lastTime = end;
  }

  let breakMs = 0;
  for (const br of data.events.breaks) {
    if (br.end > br.start) breakMs += br.end - br.start;
  }
  const spanMs = Number.isFinite(firstTime) && lastTime > firstTime ? lastTime - firstTime : 0;
  const drainTimeSec = Math.max(0, Math.round((spanMs - breakMs) / 1000));
  const totalTimeSec = Number.isFinite(firstTime) ? Math.max(0, Math.round(lastTime / 1000)) : 0;

  let redLineCount = 0;
  let greenLineCount = 0;
  let bpmMin: number | null = null;
  let bpmMax: number | null = null;
  for (const tp of data.timingPoints) {
    if (tp.uninherited && Number.isFinite(tp.beatLength) && tp.beatLength > 0) {
      redLineCount += 1;
      const bpm = Math.round((60_000 / tp.beatLength) * 100) / 100;
      if (!Number.isFinite(bpm)) continue;
      if (bpmMin === null || bpm < bpmMin) bpmMin = bpm;
      if (bpmMax === null || bpm > bpmMax) bpmMax = bpm;
    } else if (!tp.uninherited) {
      greenLineCount += 1;
    }
  }

  return {
    drainTimeSec,
    totalTimeSec,
    bpmMin,
    bpmMax,
    redLineCount,
    greenLineCount,
    circleCount,
    sliderCount,
    spinnerCount,
  };
}

function parseRawRgbToHex(raw: string | undefined): string | null {
  if (!raw) return null;
  const parts = raw.split(',').map((p) => Number(p.trim()));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return rgbToHex([parts[0], parts[1], parts[2]]);
}

function summarizeEditorBeatmapData(
  data: EditorBeatmapData,
  filename: string,
  mode: number,
  isCurrent: boolean,
): MascotEditorDifficultySnapshot {
  const stats = computeDrainAndBpm(data);
  const snapReport = inspectBeatmapSnap({
    timingPoints: data.timingPoints,
    hitObjects: data.hitObjects,
    sliderMultiplier: data.difficulty.sliderMultiplier,
  });
  return {
    filename,
    version: data.metadata.version || '(unnamed)',
    mode,
    isCurrent,
    artist: data.metadata.artist,
    artistUnicode: data.metadata.artistUnicode,
    title: data.metadata.title,
    titleUnicode: data.metadata.titleUnicode,
    creator: data.metadata.creator,
    source: data.metadata.source,
    tags: data.metadata.tags,
    audioFilename: data.general.audioFilename,
    audioLeadIn: data.general.audioLeadIn,
    previewTime: data.general.previewTime,
    stackLeniency: data.general.stackLeniency,
    background: data.events.background ?? null,
    cs: data.difficulty.cs,
    ar: data.difficulty.ar,
    od: data.difficulty.od,
    hp: data.difficulty.hp,
    sliderMultiplier: data.difficulty.sliderMultiplier,
    sliderTickRate: data.difficulty.sliderTickRate,
    objectCount: data.hitObjects.length,
    circleCount: stats.circleCount,
    sliderCount: stats.sliderCount,
    spinnerCount: stats.spinnerCount,
    drainTimeSec: stats.drainTimeSec,
    totalTimeSec: stats.totalTimeSec,
    bpmMin: stats.bpmMin,
    bpmMax: stats.bpmMax,
    redLineCount: stats.redLineCount,
    greenLineCount: stats.greenLineCount,
    breakCount: data.events.breaks.length,
    comboColorCount: data.colours.combo.length,
    comboColours: data.colours.combo.slice(0, 8).map((c) => rgbToHex(c)),
    sliderTrackOverride: parseRawRgbToHex(data.colours.custom['SliderTrackOverride']),
    sliderBorder: parseRawRgbToHex(data.colours.custom['SliderBorder']),
    sampleSet: data.general.sampleSet,
    sampleVolume: data.general.sampleVolume,
    unsnappedCount: snapReport.totalIssues,
    unsnappedSamples: snapReport.items.slice(0, 8).map((item) => ({
      timeMs: Math.round(item.timeMs),
      timestamp: item.timestamp,
      part: item.part,
      partLabel: item.partLabel,
      offsetMs: item.offsetMs,
      nearestDivisor: item.nearestDivisor,
    })),
  };
}

function collectBeatmapRefs(data: EditorBeatmapData, refMap: Map<string, Set<string>>, diffName: string): void {
  const addRef = (raw: string | undefined | null) => {
    if (!raw) return;
    const key = normRef(raw);
    if (!key) return;
    let set = refMap.get(key);
    if (!set) {
      set = new Set();
      refMap.set(key, set);
    }
    set.add(diffName);
  };

  addRef(data.general.audioFilename);
  addRef(data.events.background);
  for (const v of data.events.videos) addRef(v.filename);

  for (const sec of data.raw?.rawSections ?? []) {
    for (const line of sec.lines) extractEventLineRefs(line, addRef);
  }
  for (const arr of Object.values(data.raw?.extraLines ?? {})) {
    for (const item of arr) extractEventLineRefs(item.line, addRef);
  }

  const usedIndicesByBank = new Set<string>();
  const addBankIndex = (bank: SampleSetName, index: number) => {
    if (index > 0) usedIndicesByBank.add(`${bank}:${index}`);
  };
  for (const tp of data.timingPoints) addBankIndex(tp.sampleSet, tp.sampleIndex);
  for (const obj of data.hitObjects) {
    if (obj.hitSample.rawFilename) addRef(obj.hitSample.rawFilename);
    addBankIndex(obj.hitSample.normalSet, obj.hitSample.customIndex);
    addBankIndex(obj.hitSample.additionSet, obj.hitSample.customIndex);
    if (obj.kind === 'slider') {
      for (const edge of obj.edgeSets) {
        addBankIndex(edge.normalSet, obj.hitSample.customIndex);
        addBankIndex(edge.additionSet, obj.hitSample.customIndex);
      }
    }
  }

  for (const key of Object.keys(data.sampleFiles)) {
    const parsed = parseSampleFileKey(key);
    if (parsed && usedIndicesByBank.has(`${parsed.bank}:${parsed.index}`)) {
      addRef(key);
    } else if ((BEATMAP_SAMPLE_NAMES as readonly string[]).includes(key)) {
      addRef(key);
    }
  }
}

function extractEventLineRefs(line: string, addRef: (raw: string) => void): void {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('//')) return;
  const quoted = trimmed.match(/"([^"]+)"/g);
  if (quoted) {
    for (const q of quoted) {
      const inner = q.slice(1, -1);
      if (/\.[a-z0-9]{2,5}$/i.test(inner)) addRef(inner);
    }
  }
  if (/^(?:0|1|Sprite|Animation|Sample|Background|Video)\s*,/i.test(trimmed)) {
    for (const part of trimmed.split(',')) {
      const p = part.trim().replace(/^"+|"+$/g, '');
      if (/\.[a-z0-9]{2,5}$/i.test(p)) addRef(p);
    }
  }
}

function parseRawOsuDiff(
  text: string,
  fallbackFilename: string,
  fallbackVersion: string,
  fallbackMode: number,
  refMap: Map<string, Set<string>>,
): MascotEditorDifficultySnapshot {
  const lines = text.split(/\r?\n/);
  let section = '';
  const general: Record<string, string> = {};
  const meta: Record<string, string> = {};
  const diff: Record<string, string> = {};
  let background: string | null = null;
  let breakCount = 0;
  let breakMs = 0;
  let redLineCount = 0;
  let greenLineCount = 0;
  let bpmMin: number | null = null;
  let bpmMax: number | null = null;
  let objectCount = 0;
  let circleCount = 0;
  let sliderCount = 0;
  let spinnerCount = 0;
  let firstTime = Number.POSITIVE_INFINITY;
  let lastTime = 0;
  let comboColorCount = 0;
  const rawCombos: { idx: number; hex: string }[] = [];
  let sliderTrackOverride: string | null = null;
  let sliderBorder: string | null = null;

  const diffLabel = fallbackVersion || fallbackFilename;
  const addRef = (raw: string | undefined | null) => {
    if (!raw) return;
    const key = normRef(raw);
    if (!key) return;
    let set = refMap.get(key);
    if (!set) {
      set = new Set();
      refMap.set(key, set);
    }
    set.add(diffLabel);
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1);
      continue;
    }
    if (section === 'General' || section === 'Metadata' || section === 'Difficulty') {
      const idx = line.indexOf(':');
      if (idx > 0) {
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (section === 'General') general[k] = v;
        else if (section === 'Metadata') meta[k] = v;
        else diff[k] = v;
      }
    } else if (section === 'Events') {
      extractEventLineRefs(line, addRef);
      const parts = line.split(',');
      if ((parts[0] === '0' || parts[0] === 'Background') && parts[2] && !background) {
        background = parts[2].trim().replace(/^"+|"+$/g, '') || null;
      } else if ((parts[0] === '2' || parts[0] === 'Break') && parts.length >= 3) {
        const s = Number(parts[1]);
        const e = Number(parts[2]);
        if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
          breakCount += 1;
          breakMs += e - s;
        }
      }
    } else if (section === 'TimingPoints') {
      const parts = line.split(',');
      const beatLen = Number(parts[1]);
      const uninherited = parts[6] === undefined ? true : parts[6].trim() === '1';
      if (uninherited && Number.isFinite(beatLen) && beatLen > 0) {
        redLineCount += 1;
        const bpm = Math.round((60_000 / beatLen) * 100) / 100;
        if (!Number.isFinite(bpm)) continue;
        if (bpmMin === null || bpm < bpmMin) bpmMin = bpm;
        if (bpmMax === null || bpm > bpmMax) bpmMax = bpm;
      } else if (!uninherited) {
        greenLineCount += 1;
      }
    } else if (section === 'Colours') {
      const cm = /^Combo(\d+)\s*:\s*(.+)$/i.exec(line);
      if (cm) {
        comboColorCount += 1;
        const hex = parseRawRgbToHex(cm[2]);
        if (hex) rawCombos.push({ idx: Number(cm[1]), hex });
      } else if (/^SliderTrackOverride\s*:/i.test(line)) {
        sliderTrackOverride = parseRawRgbToHex(line.slice(line.indexOf(':') + 1));
      } else if (/^SliderBorder\s*:/i.test(line)) {
        sliderBorder = parseRawRgbToHex(line.slice(line.indexOf(':') + 1));
      }
    } else if (section === 'HitObjects') {
      const parts = line.split(',');
      const time = Number(parts[2]);
      const typeFlags = Number(parts[3]);
      if (!Number.isFinite(time) || !Number.isFinite(typeFlags)) continue;
      objectCount += 1;
      if (time < firstTime) firstTime = time;
      let end = time;
      if ((typeFlags & 1) !== 0) circleCount += 1;
      else if ((typeFlags & 2) !== 0) sliderCount += 1;
      else if ((typeFlags & 8) !== 0) {
        spinnerCount += 1;
        const e = Number(parts[5]);
        if (Number.isFinite(e) && e > end) end = e;
      } else if ((typeFlags & 128) !== 0) {
        const holdEnd = Number(String(parts[5] ?? '').split(':')[0]);
        if (Number.isFinite(holdEnd) && holdEnd > end) end = holdEnd;
      }
      if (end > lastTime) lastTime = end;
      const tail = parts[parts.length - 1] ?? '';
      const segments = tail.split(':');
      if (segments.length >= 5 && segments[4]) addRef(segments[4]);
    }
  }

  addRef(general.AudioFilename);
  addRef(background);

  const num = (val: string | undefined, fallback: number) => {
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  const spanMs = Number.isFinite(firstTime) && lastTime > firstTime ? lastTime - firstTime : 0;
  const od = num(diff.OverallDifficulty, 5);

  return {
    filename: fallbackFilename,
    version: meta.Version || fallbackVersion || '(unnamed)',
    mode: Math.round(num(general.Mode, fallbackMode)),
    isCurrent: false,
    artist: meta.Artist ?? '',
    artistUnicode: meta.ArtistUnicode ?? '',
    title: meta.Title ?? '',
    titleUnicode: meta.TitleUnicode ?? '',
    creator: meta.Creator ?? '',
    source: meta.Source ?? '',
    tags: meta.Tags ?? '',
    audioFilename: general.AudioFilename ?? '',
    audioLeadIn: Math.round(num(general.AudioLeadIn, 0)),
    previewTime: Math.round(num(general.PreviewTime, -1)),
    stackLeniency: num(general.StackLeniency, 0.7),
    background,
    cs: num(diff.CircleSize, 5),
    ar: num(diff.ApproachRate, od),
    od,
    hp: num(diff.HPDrainRate, 5),
    sliderMultiplier: num(diff.SliderMultiplier, 1.4),
    sliderTickRate: num(diff.SliderTickRate, 1),
    objectCount,
    circleCount,
    sliderCount,
    spinnerCount,
    drainTimeSec: Math.max(0, Math.round((spanMs - breakMs) / 1000)),
    totalTimeSec: Number.isFinite(firstTime) ? Math.max(0, Math.round(lastTime / 1000)) : 0,
    bpmMin,
    bpmMax,
    redLineCount,
    greenLineCount,
    breakCount,
    comboColorCount,
    comboColours: rawCombos.sort((a, b) => a.idx - b.idx).slice(0, 8).map((c) => c.hex),
    sliderTrackOverride,
    sliderBorder,
    sampleSet: (general.SampleSet || 'Normal').toLowerCase(),
    sampleVolume: Math.round(num(general.SampleVolume, 100)),
  };
}

async function readHeadBytes(blob: Blob, maxBytes = 65536): Promise<Uint8Array> {
  const slice = blob.size > maxBytes ? blob.slice(0, maxBytes) : blob;
  return new Uint8Array(await slice.arrayBuffer());
}

function buildExcerptText(fullText: string, query?: string, maxChars = 3200): { excerpt: string; truncated: boolean } {
  if (fullText.length <= maxChars) return { excerpt: fullText, truncated: false };
  const sectionMatch = query
    ? /(events|timingpoints|hitobjects|metadata|general|difficulty|colours)/i.exec(query)
    : null;
  if (sectionMatch) {
    const tag = `[${sectionMatch[1]}`;
    const lower = fullText.toLowerCase();
    const pos = lower.indexOf(tag.toLowerCase());
    if (pos >= 0) {
      const head = fullText.slice(0, Math.min(700, pos));
      const restBudget = Math.max(800, maxChars - head.length - 40);
      const secSlice = fullText.slice(pos, pos + restBudget);
      return { excerpt: `${head}\n...\n${secSlice}`, truncated: true };
    }
  }
  return { excerpt: fullText.slice(0, maxChars), truncated: true };
}

function wantsFileExcerpts(query?: string, isLiveViewer = false): boolean {
  if (!query) return false;
  const hasExplicitTarget =
    /\.(?:osu|osb|wav|mp3|ogg|png|jpg|jpeg|mp4|avi)\b/i.test(query) ||
    /(?:events|timingpoints|hitobjects|metadata|general|difficulty|colours|storyboard)/i.test(query) ||
    (/(?:原文|代码|文本|摘录|文件)/.test(query) && /(?:谱面|难度|osu|osb|rc|mv|图集)/i.test(query));
  if (isLiveViewer && !hasExplicitTarget) return false;
  return hasExplicitTarget;
}

/**
 * 读取当前编辑器已加载的完整地图集文件、全部难度快照、轻量媒体分析与按需文本摘录。
 */
export async function buildEditorMapsetSnapshot(params: {
  beatmap: EditorBeatmapData;
  difficultySet: DifficultySet | null;
  projectId: string | null;
  folderName?: string | null;
  assetStore: ProjectAssetStore;
  extraFiles: readonly string[];
  audioDurationSec: number | null;
  isLiveViewer?: boolean;
  liveViewerAssets?: LiveViewerAssetsSnapshot | null;
  query?: string;
  selectionIds?: readonly string[];
  playheadMs?: number;
  editMode?: 'sound' | 'objects';
  beatDivisor?: number;
}): Promise<MascotEditorMapsetContext> {
  const {
    beatmap,
    difficultySet,
    projectId,
    folderName = null,
    assetStore,
    extraFiles,
    audioDurationSec,
    isLiveViewer = false,
    liveViewerAssets = null,
    query,
    selectionIds = [],
    playheadMs = 0,
    editMode = 'sound',
    beatDivisor = beatmap.editor.beatDivisor ?? 4,
  } = params;

  const refMap = new Map<string, Set<string>>();
  const difficulties: MascotEditorDifficultySnapshot[] = [];
  const unreadableDifficulties: string[] = [];
  const rawTextsByFilename = new Map<string, { text: string; kind: 'osu' | 'osb' | 'text' }>();

  const currentEntry = difficultySet?.entries.find((e) => e.id === difficultySet.currentId);
  const actualCurrentFilename =
    currentEntry?.filename?.trim() || (beatmap.metadata.version ? `${beatmap.metadata.version}.osu` : 'current.osu');
  const currentDiffLabel = beatmap.metadata.version || currentEntry?.version || actualCurrentFilename;

  difficulties.push(summarizeEditorBeatmapData(beatmap, actualCurrentFilename, 0, true));
  collectBeatmapRefs(beatmap, refMap, currentDiffLabel);

  // 加载谱面集其余难度
  if (difficultySet) {
    for (const entry of difficultySet.entries) {
      if (entry.id === difficultySet.currentId) continue;
      let stored = projectId ? await assetStore.loadDifficulty(projectId, entry.id).catch(() => null) : null;
      if (!stored && isLiveViewer && liveViewerAssets) {
        stored = null;
      }
      if (stored?.kind === 'beatmap') {
        const snap = summarizeEditorBeatmapData(stored.beatmap, entry.filename, entry.mode, false);
        difficulties.push(snap);
        collectBeatmapRefs(stored.beatmap, refMap, entry.version || entry.filename);
        if (query) {
          const qLower = query.toLowerCase();
          if (
            qLower.includes(entry.filename.toLowerCase()) ||
            (entry.version && qLower.includes(entry.version.toLowerCase()))
          ) {
            rawTextsByFilename.set(entry.filename, { text: serializeOsu(stored.beatmap), kind: 'osu' });
          }
        }
      } else if (stored?.kind === 'raw') {
        difficulties.push(parseRawOsuDiff(stored.text, entry.filename, entry.version, entry.mode, refMap));
        rawTextsByFilename.set(entry.filename, { text: stored.text, kind: 'osu' });
      } else {
        unreadableDifficulties.push(entry.filename);
      }
    }
  }

  const files: MascotEditorFileEntry[] = [];

  for (const filename of unreadableDifficulties) files.push({ filename, kind: 'osu', referencedBy: ['Beatmapset'] });
  for (const d of difficulties) {
    files.push({
      filename: d.filename,
      kind: 'osu',
      referencedBy: ['Beatmapset'],
    });
  }

  // 主音频
  const storedAudio = projectId ? await assetStore.loadAudio(projectId).catch(() => null) : null;
  const audioBlobObj = storedAudio ?? liveViewerAssets?.audio ?? null;
  const declaredAudio = beatmap.general.audioFilename.trim();
  if (audioBlobObj) {
    const name = declaredAudio || audioBlobObj.filename || 'audio.mp3';
    const dur = audioDurationSec && audioDurationSec > 0 ? Math.round(audioDurationSec * 100) / 100 : null;
    const kbps = estimateAudioBitrateKbps(audioBlobObj.blob.size, dur);
    files.push({
      filename: name,
      kind: 'audio',
      sizeBytes: audioBlobObj.blob.size,
      format: extOf(name) || 'audio',
      durationSec: dur,
      bitrateKbps: kbps,
      referencedBy: [...(refMap.get(normRef(name)) ?? ['General.AudioFilename'])],
    });
  } else if (declaredAudio) {
    files.push({
      filename: declaredAudio,
      kind: 'audio',
      format: extOf(declaredAudio) || 'audio',
      referencedBy: [...(refMap.get(normRef(declaredAudio)) ?? ['General.AudioFilename'])],
    });
  }

  // 背景图（主背景 + 其余难度背景）
  const bgSeen = new Set<string>();
  const pushBgBlob = async (filename: string, blob: Blob) => {
    const clean = filename.trim();
    if (!clean || bgSeen.has(clean.toLowerCase())) return;
    bgSeen.add(clean.toLowerCase());
    let dims: ImageDimensionInfo | null = null;
    try {
      dims = inspectImageDimensions(await readHeadBytes(blob));
    } catch {
      dims = null;
    }
    const refs = refMap.get(normRef(clean)) ?? refMap.get(baseName(clean).toLowerCase());
    files.push({
      filename: clean,
      kind: 'background',
      sizeBytes: blob.size,
      width: dims?.width,
      height: dims?.height,
      format: dims?.format ?? (extOf(clean) || undefined),
      referencedBy: refs ? [...refs] : [],
      unused: !refs || refs.size === 0,
    });
  };

  const mainBg = projectId ? await assetStore.loadBackground(projectId).catch(() => null) : null;
  const fallbackBg = mainBg ?? liveViewerAssets?.background ?? null;
  if (fallbackBg) await pushBgBlob(fallbackBg.filename, fallbackBg.blob);
  if (projectId) {
    const extraBgs = await assetStore.listBackgroundFiles(projectId).catch(() => []);
    for (const bg of extraBgs) await pushBgBlob(bg.filename, bg.blob);
  }

  // 内嵌与音效库采样
  const sampleNamesSeen = new Set<string>();
  const embeddedList = projectId
    ? await assetStore.listEmbeddedSamples(projectId).catch(() => [])
    : isLiveViewer && liveViewerAssets
      ? [...refMap.keys()].filter((k) => !k.includes('|'))
      : [];
  for (const name of embeddedList) {
    const key = embeddedSampleSlotKey(name);
    sampleNamesSeen.add(name.toLowerCase());
    const blob = projectId
      ? await assetStore.loadEmbeddedSample(projectId, name).catch(() => null)
      : liveViewerAssets?.getEmbeddedSample(name) ?? null;
    let wavInfo: WavSampleInfo | null = null;
    if (blob && extOf(name) === 'wav' && blob.size <= 2 * 1024 * 1024) {
      try {
        wavInfo = inspectWavSample(new Uint8Array(await blob.arrayBuffer()));
      } catch {
        wavInfo = null;
      }
    }
    const refs = refMap.get(normRef(name)) ?? refMap.get(key);
    files.push({
      filename: name,
      kind: 'sample',
      sizeBytes: blob?.size,
      format: extOf(name) || 'audio',
      sampleRate: wavInfo?.sampleRate ?? undefined,
      channels: wavInfo?.channels ?? undefined,
      bitsPerSample: wavInfo?.bitsPerSample ?? undefined,
      durationSec: wavInfo?.durationMs !== null && wavInfo?.durationMs !== undefined ? wavInfo.durationMs / 1000 : undefined,
      isSilent: wavInfo?.isSilent,
      source: 'embedded',
      referencedBy: refs ? [...refs] : [],
      unused: !refs || refs.size === 0,
    });
  }

  for (const [sampleKey, src] of Object.entries(beatmap.sampleFiles)) {
    const expectedName = src.kind === 'embedded' ? src.filename : `${sampleKey}.wav`;
    if (sampleNamesSeen.has(expectedName.toLowerCase())) continue;
    const refs = refMap.get(sampleKey.toLowerCase()) ?? refMap.get(normRef(expectedName));
    files.push({
      filename: expectedName,
      kind: 'sample',
      source: src.kind === 'library' ? `library:${src.entryKey}` : src.kind,
      referencedBy: refs ? [...refs] : [],
      unused: !refs || refs.size === 0,
    });
  }

  // 附带文件（.osb / 视频 / 皮肤图等）
  const extraSet = new Set(extraFiles);
  for (const name of extraSet) {
    const kind = classifyExtraFile(name);
    const blob = projectId ? await assetStore.loadExtraFile(projectId, name).catch(() => null) : null;
    let dims: ImageDimensionInfo | null = null;
    if (blob && kind === 'skin') {
      try {
        dims = inspectImageDimensions(await readHeadBytes(blob));
      } catch {
        dims = null;
      }
    }
    if (blob && kind === 'osb' && blob.size <= 512 * 1024) {
      try {
        const osbText = await blob.text();
        rawTextsByFilename.set(name, { text: osbText, kind: 'osb' });
        for (const line of osbText.split(/\r?\n/)) {
          extractEventLineRefs(line, (raw) => {
            const k = normRef(raw);
            if (!k) return;
            let set = refMap.get(k);
            if (!set) {
              set = new Set();
              refMap.set(k, set);
            }
            set.add(name);
          });
        }
      } catch {
        /* ignore */
      }
    }
    const refs = refMap.get(normRef(name)) ?? refMap.get(baseName(name).toLowerCase());
    files.push({
      filename: name,
      kind,
      sizeBytes: blob?.size,
      width: dims?.width,
      height: dims?.height,
      format: dims?.format ?? (extOf(name) || undefined),
      referencedBy: kind === 'osb' ? ['Beatmapset'] : refs ? [...refs] : [],
      unused: kind !== 'osb' && (!refs || refs.size === 0),
    });
  }

  // 二次校正 unused 标记（.osb 解析后可能新增引用了皮肤贴图）
  for (const file of files) {
    if (file.unused !== undefined) {
      const refs = refMap.get(normRef(file.filename)) ?? refMap.get(baseName(file.filename).toLowerCase());
      if (refs && refs.size > 0) {
        file.referencedBy = [...refs];
        file.unused = false;
      } else if (unreadableDifficulties.length > 0) {
        delete file.unused;
      }
    }
  }

  // 事实性快速观察（供 MV/RC 对话直接核对，不擅自下主观裁决）
  const observations = unreadableDifficulties.map((filename) => `无法读取难度 ${filename}，未纳入参数检查。`);
  for (const d of difficulties) {
    if ((d.unsnappedCount ?? 0) > 0) {
      const firstTs = d.unsnappedSamples?.[0]?.timestamp;
      observations.push(
        `难度「${d.version}」检测到 ${d.unsnappedCount} 处物件或滑条尾脱拍${firstTs ? `（首个时间点：${firstTs}）` : ''}`,
      );
    }
  }
  for (const f of files) {
    if (f.kind === 'audio' && f.bitrateKbps) {
      if (f.format === 'mp3' && f.bitrateKbps > 192) {
        observations.push(`主音频 ${f.filename} 平均码率约 ${f.bitrateKbps} kbps（高于 STD RC 上限 192 kbps）`);
      } else if (f.format === 'ogg' && f.bitrateKbps > 208) {
        observations.push(`主音频 ${f.filename} 平均码率约 ${f.bitrateKbps} kbps（高于 OGG 上限 208 kbps）`);
      }
    }
    if (f.kind === 'background') {
      if (f.width && f.height && (f.width > 2560 || f.height > 1440)) {
        observations.push(`背景 ${f.filename} 分辨率 ${f.width}×${f.height} 超出 2560×1440 上限`);
      }
      if (f.sizeBytes && f.sizeBytes > 2.5 * 1024 * 1024) {
        observations.push(`背景 ${f.filename} 体积 ${(f.sizeBytes / (1024 * 1024)).toFixed(2)} MB（建议压缩到 2.5 MB 以内）`);
      }
    }
    if (f.kind === 'sample' && f.isSilent) {
      observations.push(`音效 ${f.filename} 检测到近似静音或空壳 WAV（${f.sizeBytes ?? 0} B）`);
    }
    if (unreadableDifficulties.length === 0 && f.unused) {
      observations.push(`文件 ${f.filename} 疑似未在当前任何已加载难度或 .osb 中被引用`);
    }
  }

  if (!files.some((f) => f.kind === 'background') && !beatmap.events.background) {
    observations.push(`[${currentDiffLabel}] 当前难度未检测到已设置或已加载的背景图`);
  }
  if (beatmap.general.previewTime < 0) {
    observations.push(`[${currentDiffLabel}] 当前难度 PreviewTime 为 -1（尚未设置预览时间点）`);
  }
  if (beatmap.hitObjects.length > 0) {
    const firstObjTime = beatmap.hitObjects[0].time;
    if (beatmap.general.audioLeadIn + firstObjTime < 2000) {
      observations.push(
        `[${currentDiffLabel}] 首物件在 ${Math.round(firstObjTime)} ms 且 AudioLeadIn=${beatmap.general.audioLeadIn} ms，开场准备时间不足 2000 ms`,
      );
    }
  }
  if (difficulties.length > 1) {
    const base = difficulties[0];
    const diffFields: string[] = [];
    if (difficulties.some((d) => d.artist !== base.artist)) diffFields.push('Artist');
    if (difficulties.some((d) => d.title !== base.title)) diffFields.push('Title');
    if (difficulties.some((d) => d.creator !== base.creator)) diffFields.push('Creator');
    if (difficulties.some((d) => d.source !== base.source)) diffFields.push('Source');
    if (difficulties.some((d) => d.tags !== base.tags)) diffFields.push('Tags');
    if (difficulties.some((d) => d.audioFilename && base.audioFilename && d.audioFilename !== base.audioFilename)) {
      diffFields.push('AudioFilename');
    }
    if (difficulties.some((d) => d.previewTime !== base.previewTime)) diffFields.push('PreviewTime');
    if (diffFields.length > 0) {
      observations.push(`多难度存在不一致字段：${diffFields.join('、')}`);
    }
  }

  // 按需文本摘录
  const fileExcerpts: MascotEditorFileExcerpt[] = [];
  if (wantsFileExcerpts(query, isLiveViewer)) {
    const qLower = (query ?? '').toLowerCase();
    const candidates: Array<{ filename: string; kind: 'osu' | 'osb' | 'text'; text: string; score: number }> = [];

    const currentOsuText = serializeOsu(beatmap);
    candidates.push({
      filename: actualCurrentFilename,
      kind: 'osu',
      text: currentOsuText,
      score: qLower.includes(actualCurrentFilename.toLowerCase()) || qLower.includes(currentDiffLabel.toLowerCase()) ? 10 : 3,
    });

    for (const [name, info] of rawTextsByFilename.entries()) {
      const hitName = qLower.includes(name.toLowerCase()) || qLower.includes(baseName(name).toLowerCase());
      candidates.push({
        filename: name,
        kind: info.kind,
        text: info.text,
        score: hitName ? 10 : info.kind === 'osb' && qLower.includes('osb') ? 8 : 1,
      });
    }

    candidates.sort((a, b) => b.score - a.score);
    let remainingBudget = 6_000;
    for (const cand of candidates.slice(0, 3)) {
      if (remainingBudget < 500) break;
      const sliced = buildExcerptText(cand.text, query, Math.min(2800, remainingBudget));
      fileExcerpts.push({
        filename: cand.filename,
        kind: cand.kind,
        excerpt: sliced.excerpt,
        truncated: sliced.truncated,
      });
      remainingBudget -= sliced.excerpt.length;
    }
  }

  const MAX_SNAPSHOT_FILES = 80;
  const totalFileCount = files.length;
  const boundedFiles = totalFileCount > MAX_SNAPSHOT_FILES ? files.slice(0, MAX_SNAPSHOT_FILES) : files;
  if (totalFileCount > MAX_SNAPSHOT_FILES) {
    observations.push(`图集文件较多（共 ${totalFileCount} 个），仅附带前 ${MAX_SNAPSHOT_FILES} 个文件摘要`);
  }

  return {
    projectId,
    folderName,
    isLiveViewer,
    currentDifficulty: currentDiffLabel,
    difficultyCount: difficulties.length + unreadableDifficulties.length,
    totalFileCount,
    difficulties,
    files: boundedFiles,
    observations,
    fileExcerpts,
    editState: {
      editMode,
      liveReadOnly: isLiveViewer,
      playheadMs: Math.round(playheadMs),
      beatDivisor,
      selectedIds: [...selectionIds].slice(0, 64),
    },
  };
}
